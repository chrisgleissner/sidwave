// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// SIDWave 1.8 compile: instrument columns that carry no information. The player keeps about thirty bytes per instrument,
// one in each column `i_...`. A column that no code reads is left out. A column with one value for all instruments is
// left out as well, and the code reads the value as an immediate operand.

const IMMEDIATE = /^( {2}(?:lda|ora|and|eor|adc|sbc|cmp)) (i_\w+),y(.*)$/;

/** Removes the columns `i_...` that no code needs, together with their records and the code that copies those. */
export function compactInstrumentColumns(asm: string): string {
  const lines = asm.split("\n");
  // The lines and the values of each column. A column is a label and the `.byte` lines behind it.
  const columns = new Map<string, { from: number; to: number; values: Set<string> }>();
  for (let i = 0; i < lines.length; i += 1) {
    const label = /^(x?i_\w+):$/.exec(lines[i]!)?.[1];
    if (!label) continue;
    const values = new Set<string>();
    let to = i + 1;
    for (; to < lines.length && lines[to]!.startsWith("  .byte "); to += 1) for (const value of lines[to]!.slice(8).split(",")) values.add(value.trim());
    if (values.size) columns.set(label, { from: i, to, values });
  }
  const read = new Set<string>();
  // Columns with a reader that has no immediate form.
  const indexed = new Set<string>();
  for (const line of lines) {
    if (/^\s*(?:;|\.byte)/.test(line)) continue;
    for (const [, label] of line.matchAll(/\b(i_\w+)\b(?!:)/g)) {
      if (/^ {2}sta /.test(line)) continue;
      read.add(label!);
      if (IMMEDIATE.exec(line)?.[2] !== label) indexed.add(label!);
    }
  }
  const constant = new Map<string, string>();
  const dropped = new Set<string>();
  for (const [label, { values }] of columns) {
    if (label.startsWith("x")) continue;
    if (!read.has(label)) dropped.add(label);
    else if (values.size === 1 && !indexed.has(label) && !columns.has(`x${label}`)) { dropped.add(label); constant.set(label, [...values][0]!); }
  }
  const skip = new Uint8Array(lines.length);
  for (const label of dropped) for (const name of [label, `x${label}`]) {
    const column = columns.get(name);
    if (column) skip.fill(1, column.from, column.to);
  }
  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (skip[i]) continue;
    const line = lines[i]!;
    // The copy of a record's value: `lda xi_name,y` and `sta i_name+slot,x`.
    const copied = /^ {2}lda x(i_\w+),y$/.exec(line)?.[1];
    if (copied && dropped.has(copied)) { i += 1; continue; }
    const operand = IMMEDIATE.exec(line);
    const value = operand && constant.get(operand[2]!);
    out.push(value ? `${operand[1]} #${value}${operand[3]}` : line);
  }
  return out.join("\n");
}
