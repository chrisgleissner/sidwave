// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// SIDWave 1.6 compile: more than 63 instruments (spec "More than 63 instruments").

import { isV16, type ParsedSidwave } from "../sidwave.js";

/**
 * The highest index of the compiled instrument table. Index 0 is the player's neutral placeholder. Before 1.6 the INST
 * opcode ($60 + index) carries the index in six bits, so the limit is 63. In 1.6 the indices 64 to 255 are selected by
 * the two-byte INSTX opcode ($EF nn), so the limit is 255 and a score with at most 63 entries keeps its bytes.
 */
export function instrumentLimit(doc: Pick<ParsedSidwave, "version">): number {
  return isV16(doc) ? 255 : 63;
}

/** The INSTX opcode's position in the player's command table (`cmd_tab`, indexed by opcode - $E0). */
export const INSTX_COMMAND_INDEX = 0xef - 0xe0;

/** The INSTX handler: the operand byte is the instrument index. Assembled only when a stream uses INSTX. */
export const INSTX_CODE = `
c_instx:
  jsr fetch
  sta v_inst,x
  jmp v_read
`;

/**
 * Adds `c_instx` at INSTX_COMMAND_INDEX of the command list, filling the opcodes between with `c_loop` (never emitted,
 * as for the other gaps of the table).
 */
export function addInstxCommand(commands: string[]): void {
  while (commands.length < INSTX_COMMAND_INDEX) commands.push("c_loop");
  commands.push("c_instx");
}
