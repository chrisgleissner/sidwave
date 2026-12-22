// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// A long `global_table` in the player. Filter movements repeat with the notes they belong to, so each different step is
// stored once and the table becomes a list of two-byte step addresses, in which a repeated passage refers to its first
// occurrence. Short tables keep the plain list of steps and its bytes.
//
// List entries, low byte first: a step address (high byte 2 or more); `count, 1, address`: the `count` entries at
// `address`, which are all step addresses; `0, 0`: the end.

import type { GlobalTable, ParsedSidwave } from "../sidwave.js";

/** Limit of a `global_table` in a 1.8 score. The memory usually ends a table earlier. */
export const PACKED_GLOBAL_TABLE_MAX_STEPS = 8192;
/** Cycles that the packed list adds to the load of a step. */
export const PACKED_GLOBAL_TABLE_CYCLES = 170;

const MAX_COUNT = 255;
/** A reference takes four bytes, so it saves memory from three entries on. */
const MIN_COUNT = 3;

export interface PackedGlobalTable {
  /** Different steps, all of the same length. */
  steps: number[][];
  /** Entries of the list: a step, or a reference to `count` entries from byte offset `at` of the list. */
  list: Array<{ step: number } | { count: number; at: number }>;
  /** Byte offset in the list where the loop continues. */
  loopAt?: number;
  bytes: number;
}

export function packGlobalTable(rows: readonly number[][], loop?: number): PackedGlobalTable {
  const steps: number[][] = [];
  const known = new Map<string, number>();
  const ids = rows.map((row) => {
    const key = row.join();
    let id = known.get(key);
    if (id === undefined) { id = steps.length; known.set(key, id); steps.push(row); }
    return id;
  });
  const list: PackedGlobalTable["list"] = [];
  // The entries written so far that are steps. Entries of one `run` are neighbours: a reference must not contain another one.
  const written: Array<{ id: number; at: number; run: number }> = [];
  const starts = new Map<string, number[]>();
  let offset = 0;
  let run = 0;
  let loopAt: number | undefined;
  for (let i = 0; i < ids.length;) {
    if (i === loop) loopAt = offset;
    const limit = Math.min(MAX_COUNT, (loop !== undefined && loop > i ? loop : ids.length) - i);
    let best = { count: 0, from: 0 };
    if (limit >= MIN_COUNT) {
      for (const from of starts.get(ids.slice(i, i + MIN_COUNT).join()) ?? []) {
        let count = 0;
        while (count < limit && written[from + count]?.run === written[from]!.run && written[from + count]!.id === ids[i + count]) count += 1;
        if (count > best.count) best = { count, from };
      }
    }
    if (best.count >= MIN_COUNT) {
      list.push({ count: best.count, at: written[best.from]!.at });
      offset += 4;
      i += best.count;
      run += 1;
      continue;
    }
    written.push({ id: ids[i]!, at: offset, run });
    list.push({ step: ids[i]! });
    offset += 2;
    const first = written.length - MIN_COUNT;
    if (first >= 0 && written[first]!.run === run) {
      const key = written.slice(first).map(({ id }) => id).join();
      const at = starts.get(key);
      if (at) at.push(first);
      else starts.set(key, [first]);
    }
    i += 1;
  }
  return { steps, list, ...(loopAt === undefined ? {} : { loopAt }), bytes: offset + 2 + steps.reduce((sum, row) => sum + row.length, 0) };
}

/** The assembler expressions of the list bytes; the steps lie at `gt_steps`, the list at `gt_data`. */
export function packedListBytes(packed: PackedGlobalTable, stepBytes: number): string[] {
  const out: string[] = [];
  for (const entry of packed.list) {
    if ("step" in entry) out.push(`<(gt_steps+${entry.step * stepBytes})`, `>(gt_steps+${entry.step * stepBytes})`);
    else out.push(String(entry.count), "1", `<(gt_data+${entry.at})`, `>(gt_data+${entry.at})`);
  }
  out.push("0", "0");
  return out;
}

/** Player code that takes the next step from the list: it leaves the step address in `ptr`, its call count in A, and moves `gt_pos` on. */
export const PACKED_LOAD = `gt_load:
  ldy #1
  lda (ptr),y
  cmp #2
  bcs gt_have
  lsr
  bcs gt_repeat
  jmp gt_end
gt_repeat:
  dey
  lda (ptr),y
  sta gt_rep
  clc
  lda ptr
  adc #4
  sta gt_retl
  lda ptr+1
  adc #0
  sta gt_reth
  ldy #2
  lda (ptr),y
  pha
  iny
  lda (ptr),y
  sta ptr+1
  pla
  sta ptr
  ldy #1
  lda (ptr),y
gt_have:
  pha
  dey
  lda (ptr),y
  pha
  lda gt_rep
  beq gt_next
  dec gt_rep
  bne gt_next
  lda gt_retl
  sta gt_posl
  lda gt_reth
  sta gt_posh
  jmp gt_fetch
gt_next:
  clc
  lda ptr
  adc #2
  sta gt_posl
  lda ptr+1
  adc #0
  sta gt_posh
gt_fetch:
  pla
  sta ptr
  pla
  sta ptr+1
  ldy #0
  lda (ptr),y
`;

/** The table of one SID; `chip` is its position in the SID map. */
export interface ChipGlobalTable { chip: number; table: GlobalTable }

/** The tables of a score: the one of the score itself, for its only SID, or the ones of its `sids`. */
export function globalTablesOf(doc: ParsedSidwave): { globalTables?: ChipGlobalTable[] } {
  const tables = doc.globalTable ? [{ chip: 0, table: doc.globalTable }] : doc.sids.flatMap((sid, chip) => (sid.globalTable ? [{ chip, table: sid.globalTable }] : []));
  return tables.length ? { globalTables: tables } : {};
}
