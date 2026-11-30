// SPDX-License-Identifier: MIT
// Copyright (c) 2025-2026 Christian Gleissner

import type { ListingEntry } from "./assembler.js";
import { OPCODE_CYCLES } from "./opcodeInventory.js";

/** Cycles of one labelled run of instructions, from {@link analyzeCycles}. */
export interface CycleBlock {
  /** The first label of the block; absent for instructions that follow no label. */
  readonly name?: string;
  /** Every label that stands at the start of the block, as written (a local label keeps its leading dot). */
  readonly labels: readonly string[];
  readonly file: string;
  /** Source line of the first listing entry of the block. */
  readonly line: number;
  /** Address of the first instruction or data byte of the block. */
  readonly start: number;
  /** Address of the last byte of the block (inclusive). */
  readonly end: number;
  readonly instructions: number;
  /** Bytes produced by data directives inside the block. */
  readonly dataBytes: number;
  /** Every instruction once: base cycles, no page crossing, every branch not taken. */
  readonly minCycles: number;
  /**
   * Every instruction once with all penalties: one extra cycle for each indexed or `(zp),Y` read that can cross a
   * page, and for each branch the cycles of a taken branch (one extra, two when the target is on another page).
   */
  readonly maxCycles: number;
  /** Instructions that take one extra cycle when the index carries into the high byte. */
  readonly pageCrossReads: number;
  readonly branches: number;
  /** Branches whose target is on a different page than the next instruction. */
  readonly pageCrossingBranches: number;
}

/** A relative branch whose target is on a different page than the instruction after it. */
export interface PageCrossBranch {
  readonly address: number;
  readonly target: number;
  /** The block the branch belongs to (its `name` or first label), when it has one. */
  readonly block?: string;
  readonly file: string;
  readonly line: number;
  readonly text: string;
  /** Cycles when the branch is not taken. */
  readonly notTakenCycles: number;
  /** Cycles when the branch is taken: not taken plus 2. */
  readonly takenCycles: number;
}

export interface CycleAnalysis {
  /** Blocks in listing order. Only blocks with at least one instruction are listed. */
  readonly blocks: readonly CycleBlock[];
  readonly pageCrossBranches: readonly PageCrossBranch[];
}

interface OpenBlock {
  name?: string;
  labels: string[];
  file: string;
  line: number;
  start: number;
  end: number;
  instructions: number;
  dataBytes: number;
  minCycles: number;
  maxCycles: number;
  pageCrossReads: number;
  branches: number;
  pageCrossingBranches: number;
}

/**
 * Cycle counts per labelled block of an assembled listing (`listing` of `assembleWithDiagnostics`), and the branches
 * that cross a page.
 *
 * A block starts at an entry that defines a label (a local label also starts one) and ends before the next label or
 * where the addresses stop being contiguous, for example after a `.org` or a `.res`. Instructions before the first
 * label form a block without a name. Each instruction counts once, so a loop is one pass through its text, not its
 * iterations; `minCycles` and `maxCycles` bound that single pass. A block without instructions (only data) is left
 * out.
 *
 * A branch is taken for `maxCycles`, with its exact cost: 3 cycles, or 4 when the target is on another page than the
 * address after the branch. The listing holds the bytes of every instruction, so the target is exact.
 */
export function analyzeCycles(listing: readonly ListingEntry[]): CycleAnalysis {
  const blocks: CycleBlock[] = [];
  const pageCrossBranches: PageCrossBranch[] = [];
  let open: OpenBlock | undefined;
  let next = -1;

  const close = (): void => {
    if (open && open.instructions > 0) blocks.push(open);
    open = undefined;
  };

  for (const entry of listing) {
    if (entry.line === 0) continue; // the automatic BASIC stub belongs to no block
    const labels = entry.labels ?? [];
    if (labels.length > 0 && open && open.instructions === 0 && open.dataBytes === 0 && open.start === entry.address) {
      // Stacked labels: the open block has no bytes yet, so these labels name the same block.
      open.labels.push(...labels);
    } else if (labels.length > 0 || !open || entry.address !== next) {
      close();
      open = {
        labels: [...labels],
        file: entry.file,
        line: entry.line,
        start: entry.address,
        end: entry.address - 1,
        instructions: 0,
        dataBytes: 0,
        minCycles: 0,
        maxCycles: 0,
        pageCrossReads: 0,
        branches: 0,
        pageCrossingBranches: 0,
        ...(labels.length > 0 ? { name: labels[0]! } : {}),
      };
    }
    const block = open!;
    next = entry.address + entry.byteCount;
    if (entry.byteCount > 0) block.end = entry.address + entry.byteCount - 1;
    if (entry.cycles === undefined || entry.bytes.length === 0) {
      block.dataBytes += entry.byteCount;
      continue;
    }
    const timing = OPCODE_CYCLES[entry.bytes[0]!]!;
    block.instructions += 1;
    block.minCycles += timing.base;
    if (timing.branch) {
      const after = entry.address + 2;
      const offset = (entry.bytes[1]! << 24) >> 24;
      const target = (after + offset) & 0xffff;
      const crosses = after >> 8 !== target >> 8;
      block.branches += 1;
      block.maxCycles += timing.base + 1 + (crosses ? 1 : 0);
      if (crosses) {
        block.pageCrossingBranches += 1;
        pageCrossBranches.push({
          address: entry.address,
          target,
          ...(block.name !== undefined ? { block: block.name } : {}),
          file: entry.file,
          line: entry.line,
          text: entry.text,
          notTakenCycles: timing.base,
          takenCycles: timing.base + 2,
        });
      }
    } else {
      block.maxCycles += timing.base + (timing.pageCross ? 1 : 0);
      if (timing.pageCross) block.pageCrossReads += 1;
    }
  }
  close();
  return { blocks, pageCrossBranches };
}
