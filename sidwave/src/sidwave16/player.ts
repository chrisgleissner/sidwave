// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// SIDWave 1.6 compile: `set`, register-unit modulation and `note: hold` (spec §3.1, §3.4, §3.7). Owner: WP9.

import type { ParsedSidwave, Sidwave16Feature } from "../sidwave.js";
import { rejectUncompiled } from "./notCompiled.js";

/** The 1.6 constructs that the player code compiles. */
export const PLAYER_FEATURES: readonly Sidwave16Feature[] = ["set", "depthReg", "portamentoAdd", "slideAdd", "noteHold"];

/**
 * Seam P. Called by `arrangeAll` in sidwaveCompiler.ts right after seam T, once per arrangement pass.
 *
 * Contract: returns the document the arrangement uses. It is the place for the compile-time checks that need the
 * whole document (the `depth_reg` quarter period, `set` on a tie at the start of a pattern, `set.volume` on a digi SID)
 * and any normalisation; the SET opcode, the event bytes and the player code are added in the compiler where WP9's
 * plan places them. It must return `doc` itself when the document uses none of PLAYER_FEATURES (rule A).
 *
 * Per-note vibrato: `mergeNoteVibrato` in sidwaveCompiler.ts merges a note's vibrato over the instrument's or
 * pattern's. A depth field of the note replaces the other depth field of the base (`depth_reg` removes `depth`, `depth`
 * removes `depth_reg`), so the merged vibrato has exactly one depth field.
 *
 * Stub: throws "<construct> is not compiled yet" at the first use of any PLAYER_FEATURES construct.
 */
export function preparePlayerFeatures(doc: ParsedSidwave): ParsedSidwave {
  rejectUncompiled(doc, PLAYER_FEATURES);
  return doc;
}
