// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// The player is assembled from the parts a score uses, so the distance of a branch depends on the score. A branch whose
// target is out of reach is replaced by the opposite branch over a JMP.

import { assemblyToPrgDetailed } from "6502-toolkit/assembler";

const OPPOSITE: Record<string, string> = { beq: "bne", bne: "beq", bcc: "bcs", bcs: "bcc", bmi: "bpl", bpl: "bmi", bvc: "bvs", bvs: "bvc" };
const MAX_REPLACED = 200;

type Options = Parameters<typeof assemblyToPrgDetailed>[1];

/** Assembles the player; the result is unchanged for a source whose branches all reach. */
export function assemblePlayer(source: string, options: Options): ReturnType<typeof assemblyToPrgDetailed> {
  let lines: string[] | undefined;
  for (let n = 0; ; n += 1) {
    try {
      return assemblyToPrgDetailed(lines ? lines.join("\n") : source, options);
    } catch (error) {
      const at = error instanceof Error ? /:(\d+): Branch target out of range/.exec(error.message) : null;
      if (!at || n >= MAX_REPLACED) throw error;
      lines ??= source.split("\n");
      // Replacements add lines inside one array entry, so the reported line is counted through the entries.
      let entry = 0;
      for (let left = Number(at[1]); entry < lines.length; entry += 1) {
        left -= lines[entry]!.split("\n").length;
        if (left <= 0) break;
      }
      const branch = /^(\s+)(b\w\w)\s+(\w+)\s*(;.*)?$/.exec(lines[entry] ?? "");
      if (!branch || !OPPOSITE[branch[2]!]) throw error;
      lines[entry] = `${branch[1]}${OPPOSITE[branch[2]!]} long_branch_${n}\n${branch[1]}jmp ${branch[3]}\nlong_branch_${n}:`;
    }
  }
}
