// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// SIDWave 1.6 compile: named tables, references, jumps and the filter extensions (spec §3.2, §3.3). Owner: WP8.

import type { ParsedSidwave, Sidwave16Feature } from "../sidwave.js";
import { rejectUncompiled } from "./notCompiled.js";

/** The 1.6 constructs that `linearizeTables` compiles. */
export const TABLE_FEATURES: readonly Sidwave16Feature[] = ["tables", "tableRef", "jump", "lowpassBandpass", "route", "voice3Off"];

/**
 * Seam T. Called by `arrangeAll` in sidwaveCompiler.ts before anything is arranged, once per arrangement pass.
 *
 * Contract: returns a document whose instruments hold only 1.5-shaped tables (no `{ use, step }` references, no jump
 * steps; `doc.tables` may stay), so the rest of the compiler needs no change for §3.2. It must return `doc` itself when
 * the document uses none of TABLE_FEATURES (rule A), and it must not mutate `doc`.
 *
 * Stub: throws "<construct> is not compiled yet" at the first use of any TABLE_FEATURES construct.
 */
export function linearizeTables(doc: ParsedSidwave): ParsedSidwave {
  rejectUncompiled(doc, TABLE_FEATURES);
  return doc;
}
