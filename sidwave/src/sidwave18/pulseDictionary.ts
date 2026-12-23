// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// SIDWave 1.8 compile: a dictionary for pulse table steps. Scores with many instruments repeat few different steps, but a
// step takes four to seven bytes, and with more than 255 steps the player selects a page for each of them. With a
// dictionary the table keeps one byte per step, the number of its content. The contents, with their length, are stored
// once and lie in one page.

const MOST_CONTENTS = 255;
/** Bytes that a dictionary has to save before it is used. */
const LEAST_SAVING = 32;

export interface PulseDictionary<R> { contents: R[]; numbers: number[][] }

/** Numbers the different rows of all tables; `columns` is the number of bytes of a row. Returns nothing when it would not save memory. */
export function buildPulseDictionary<R>(tables: ReadonlyArray<readonly R[]>, columns: number): PulseDictionary<R> | undefined {
  const known = new Map<string, number>();
  const contents: R[] = [];
  const numbers = tables.map((table) => table.map((row) => {
    const key = JSON.stringify(row);
    let number = known.get(key);
    if (number === undefined) { known.set(key, number = contents.length); contents.push(row); }
    return number;
  }));
  // Equal tables are stored once.
  const steps = [...new Map(numbers.map((list) => [list.join(), list.length])).values()].reduce((sum, length) => sum + length, 0);
  return contents.length <= MOST_CONTENTS && steps * (columns - 1) - contents.length * columns >= LEAST_SAVING ? { contents, numbers } : undefined;
}

/** Lets the player go from the step to its content. The columns of the contents keep the names of the columns of the steps. */
export function pulseDictionaryCode(asm: string): string {
  const next = "  adc i_ptst,y\n  tay\n", current = "  lda i_ptst,y\n  clc\n  adc v_ptpos,x\n  tay\n", read = "  lda pt_number,y\n  tay\n";
  // The space tells the column from `xi_ptst`, which init copies when a score has more instruments than the player has columns for.
  if (asm.split(next).length !== 2 || asm.split(current).length !== 2 || asm.split(" i_ptst,y").length !== 3) throw new Error("SIDWAVE player code changed: the pulse table step is no longer read in two places");
  return asm.replace(next, next + read).replace(current, current + read);
}
