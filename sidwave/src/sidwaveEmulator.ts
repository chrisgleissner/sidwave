// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.

/**
 * The 6502 interpreter the game build uses to run a compiled score and report the cycles of each play call. The
 * interpreter itself is `Cpu6502` in the `6502-toolkit` package; this module re-exports it, so that callers inside
 * `sidwave` import it from one place, and derives the table of official opcodes that `compose/trace.ts` uses.
 */

import { OPCODE_CYCLES, OPCODE_INVENTORY, OpcodeAddressingMode as M } from "6502-toolkit/opcodeInventory";

export { Cpu6502, type CpuHooks, type BusCallback } from "6502-toolkit/cpu6502";

const SHORT_MODE: Record<string, string> = {
  [M.Imp]: "imp", [M.Acc]: "acc", [M.Imm]: "imm", [M.Rel]: "rel", [M.Zp]: "zp", [M.ZpX]: "zpx", [M.ZpY]: "zpy",
  [M.Abs]: "abs", [M.AbsX]: "abx", [M.AbsY]: "aby", [M.IndX]: "izx", [M.IndY]: "izy", [M.Ind]: "ind",
};

const READ_MODIFY_WRITE = new Set(["ASL", "LSR", "ROL", "ROR", "INC", "DEC"]);

/**
 * Mnemonic, addressing mode, base cycles and read-penalty flag of every official opcode, for other interpreters that
 * share this cycle model. Undocumented opcodes have no entry. The penalty flag is true for every instruction that is
 * not a store (STA, STX, STY) and not ASL, LSR, ROL, ROR, INC or DEC, including their accumulator forms.
 */
export const OP_TABLE: Array<{ name: string; mode: string; cost: number; penalty: boolean } | undefined> = [];
for (const entry of OPCODE_INVENTORY) {
  if (entry.illegal) continue;
  OP_TABLE[entry.opcode] = {
    name: entry.mnemonic,
    mode: SHORT_MODE[entry.mode]!,
    cost: OPCODE_CYCLES[entry.opcode]!.base,
    penalty: !entry.mnemonic.startsWith("ST") && !READ_MODIFY_WRITE.has(entry.mnemonic),
  };
}
