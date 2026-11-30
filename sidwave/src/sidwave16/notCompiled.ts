// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// SIDWave 1.6: the shared check of the seam stubs.

import { SIDWAVE16_CONSTRUCTS, SidwaveValidationError, type ParsedSidwave, type Sidwave16Feature } from "../sidwave.js";

/**
 * Throws `SidwaveValidationError(path, "<construct> is not compiled yet")` for the first of `owned` that the document
 * uses (in the order given), with the path of its first use. Returns when the document uses none of them.
 */
export function rejectUncompiled(doc: Pick<ParsedSidwave, "features16">, owned: readonly Sidwave16Feature[]): void {
  for (const feature of owned) {
    const path = doc.features16?.[feature];
    if (path !== undefined) throw new SidwaveValidationError(path, `${SIDWAVE16_CONSTRUCTS[feature]} is not compiled yet`);
  }
}
