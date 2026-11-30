// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// SIDWave 1.6 compile: exact frame-grid tempo (spec §3.5). Owner: WP8.

import type { ParsedSidwave, Sidwave16Feature } from "../sidwave.js";
import type { TimelineClock } from "../sidwaveForm.js";
import { rejectUncompiled } from "./notCompiled.js";

/** The 1.6 constructs that `frameGridClock` compiles. */
export const CLOCK_FEATURES: readonly Sidwave16Feature[] = ["tempoGrid"];

/**
 * Seam C. Called by `arrangeAll` in sidwaveCompiler.ts where the timeline clock is built, for modern documents only:
 * `frameGridClock(doc, makeTimelineClock(doc, fps), fps)`, with `fps` the player calls per second
 * (`sidwaveFrameRate(mode) * speed`).
 *
 * Contract: returns a clock whose `frameAt` places row k of every entry with a grid (`doc.tempoGrid`,
 * `section.tempoGrid`) at the exact frame of the grid (§3.5). It must return `clock` itself when the document has no
 * grid (rule A).
 *
 * Stub: throws "tempo.frames is not compiled yet" at the first grid.
 */
export function frameGridClock(doc: ParsedSidwave, clock: TimelineClock, _fps: number): TimelineClock {
  rejectUncompiled(doc, CLOCK_FEATURES);
  return clock;
}
