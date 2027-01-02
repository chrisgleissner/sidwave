// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDSource Player Exception.
// SIDSource 1.6 compile: more than 63 instruments (spec "More than 63 instruments").

import type { ParsedSidSource } from "../sidsource.js";
import { DIRECT_INSTRUMENTS } from "../sidsource18/instrumentRecords.js";

/**
 * The highest index of the compiled instrument table: 255. Index 0 is the player's neutral placeholder. The INST opcode
 * ($60 + index) carries indices up to 63 in six bits; the indices 64 to 255 are selected by the two-byte INSTX opcode
 * ($EF nn), which the player includes only when a stream uses it. Since 1.8 the highest index is 481, see
 * `sidsource18/instrumentRecords.ts`.
 */
export function instrumentLimit(doc?: Pick<ParsedSidSource, "version">): number {
  return (doc?.version === "1.8" || doc?.version === "1.9") ? DIRECT_INSTRUMENTS + 255 : 255;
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
