// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDSource Player Exception.
// SIDSource 1.8 compile: more than 255 instruments. The player reads every property of an instrument with an 8-bit index
// from its columns (`i_ad`, `i_sr`, ...). The instruments from DIRECT_INSTRUMENTS on are kept in columns of their own.
// The INSTF command copies one of them into the slot of its voice at the end of the 256 columns, and the voice then
// plays that slot like any other instrument.

import { SidSourceValidationError } from "../sidsource.js";
import { CARRIER_BYTE, SET_BIT } from "../sidsource16/player.js";

/** A program has at most thirty voices (ten SIDs); each has one slot. */
export const RECORD_SLOTS = 30;
/** Instruments below this index are selected directly; the slots 226 to 255 follow them. */
export const DIRECT_INSTRUMENTS = 256 - RECORD_SLOTS;
export const INSTF_OPCODE = 0xf2;
/** Cycles of INSTF without the columns, and of one copied column. */
export const INSTF_CYCLES = 150;
export const INSTF_COLUMN_CYCLES = 10;
/** Upper bound of the columns of one instrument. */
export const INSTF_MAX_COLUMNS = 48;

type PlayerInstrument = { pulsetable?: { reset?: boolean }; filtertable?: { reset?: boolean }; restart?: unknown; carrier?: true };

/**
 * What the player stores of an instrument. The hard restart is part of the note stream, so instruments that differ only
 * in it are one instrument for the player. Tables with `reset: false` tell instruments apart, so those stay separate.
 */
export function playerInstrumentKey(instrument: PlayerInstrument): string {
  if (instrument.pulsetable?.reset === false || instrument.filtertable?.reset === false) return JSON.stringify(instrument);
  const { restart: _, ...stored } = instrument;
  return JSON.stringify(stored);
}

/**
 * The instruments of the player in the order of their first appearance, behind the carriers of a `set`, which are selected
 * directly, and the number of each arranged instrument among them. */
export function playerInstruments<T extends PlayerInstrument>(instruments: readonly T[]): { stored: T[]; numbers: number[] } {
  const known = new Map<string, number>();
  const stored: T[] = [];
  const numberOf = (instrument: T) => {
    const key = playerInstrumentKey(instrument);
    let number = known.get(key);
    if (number === undefined) { number = stored.length; known.set(key, number); stored.push(instrument); }
    return number;
  };
  instruments.forEach((instrument, index) => { if (!index || instrument.carrier) numberOf(instrument); });
  return { stored, numbers: instruments.map(numberOf) };
}

/** The slots of a column and, unless all records agree in it, the records that INSTF copies from. */
export function recordColumn(values: readonly number[]): { slots: number[]; records?: number[] } {
  const records = values.slice(DIRECT_INSTRUMENTS);
  const slots = [...values.slice(0, DIRECT_INSTRUMENTS), ...Array.from({ length: RECORD_SLOTS }, () => records[0]!)];
  return records.some((value) => value !== records[0]) ? { slots, records } : { slots };
}

/**
 * The number that a table with `reset: false` compares with the one of the last note: 1 to 255 for the instruments with
 * such a table, 0 for all others, whose tables start again in any case.
 */
export function tableIdentities(instruments: ReadonlyArray<{ pulsetable?: { reset?: boolean }; filtertable?: { reset?: boolean } }>): number[] {
  let last = 0;
  const identities = instruments.map(({ pulsetable, filtertable }) => pulsetable?.reset === false || filtertable?.reset === false ? last += 1 : 0);
  if (last > 255) throw new SidSourceValidationError("$.instruments", `${last} instruments have a table with reset: false; a score with more than ${DIRECT_INSTRUMENTS - 1} instruments can have 255 of them`);
  return identities;
}

/** The bytes of a SET without the instrument that it selects, or nothing when it does nothing else. INSTF selects the instrument before it. */
export function setWithoutInstrument(bytes: readonly number[]): number[] | undefined {
  const [opcode, mask, , ...rest] = bytes;
  return mask === SET_BIT.inst ? undefined : [opcode!, mask! & ~SET_BIT.inst, ...rest];
}

/** The bytes of a SET that selects an instrument, with the number of that instrument in the player. */
export function setWithInstrument(bytes: readonly number[], number: number): number[] {
  return [bytes[0]!, bytes[1]!, number, ...bytes.slice(3)];
}

/** A stream command that names an arranged instrument: a selection, or a SET with the INSTF that may precede it. */
export type InstrumentSelection = { instrument: number } & ({ part: "select" | "record" } | { part: "set" | "carrier"; set: readonly number[] });

interface SelectingEvent { bytes: number[]; select?: InstrumentSelection; omitted?: boolean }

/**
 * Writes the numbers of the player into the commands that name an instrument. This is the only place where an arranged
 * instrument gets its number in the note stream, and it runs after every step that changes an instrument: the columns of
 * the player are laid out from the same instruments. Every run starts from `select`, so it can be repeated.
 */
export function numberInstruments(parts: ReadonlyArray<{ voices: ReadonlyArray<{ events: SelectingEvent[] }> }>,
  instruments: readonly PlayerInstrument[], direct: (number: number) => number[]): void {
  const { numbers } = playerInstruments(instruments);
  for (const { voices } of parts) for (const { events } of voices) for (const event of events) {
    const { select } = event;
    if (!select) continue;
    const number = numbers[select.instrument]!, record = number >= DIRECT_INSTRUMENTS;
    if (select.part === "carrier") {
      if (record) throw new SidSourceValidationError("$.voices", `set starts ${number} different filter tables on new notes and rests; the player supports at most ${DIRECT_INSTRUMENTS - 1}`);
      event.bytes = select.set.map((byte, i) => i === CARRIER_BYTE ? number : byte);
      continue;
    }
    const bytes = select.part === "set" ? record ? setWithoutInstrument(select.set) : setWithInstrument(select.set, number)
      : record ? [INSTF_OPCODE, number - DIRECT_INSTRUMENTS] : select.part === "select" ? direct(number) : undefined;
    event.bytes = bytes ?? [];
    event.omitted = !bytes;
  }
}

/** The INSTF handler; the operand is the number of the record. `columns` are the labels of the copied columns. */
export function instrumentRecordCode(columns: readonly string[]): string {
  return [
    "c_instf:",
    "  jsr fetch",
    "  tay",
    ...columns.flatMap((label) => [`  lda x${label},y`, `  sta ${label}+${DIRECT_INSTRUMENTS},x`]),
    "  txa",
    "  clc",
    `  adc #${DIRECT_INSTRUMENTS}`,
    "  sta v_inst,x",
    "  jmp v_read",
  ].join("\n");
}
