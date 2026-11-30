// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
/**
 * SIDWave 1.6 compile seams.
 *
 * The parser (src/sidwave.ts) accepts and validates every 1.6 construct and records each one it meets in
 * `ParsedSidwave.features16` (construct → JSON path of its first use). The compiler calls four seams, each in its own
 * module, so that WP8, WP9 and WP10 can work in parallel. Every seam is a no-op that returns its input unchanged when
 * the document uses none of the constructs it owns; that is how a `sidwave: 1.6` document without 1.6 constructs
 * compiles to the same bytes as the same text declared as 1.5 (spec §2, rule A). Until a seam is implemented it throws
 * `SidwaveValidationError(<path of first use>, "<construct> is not compiled yet")`.
 *
 * All four calls are in `arrangeAll` (sidwaveCompiler.ts), the one function that every compile path passes through
 * (PRG, PSID, game image, stems, songs through `songDoc`, the cycle estimate, and the event exporters through
 * `arrangeSidwave`). `arrangeAll` runs more than once for a document with `end` (a probe and the final pass) and once per
 * song, so every seam must be idempotent and must not mutate its input. The order is:
 *
 * ```ts
 * const tracked = arrangeTracks(doc, { endTail, onPart, pool: sharedPool });   // seam R, WP10
 * if (tracked) return tracked;
 * doc = linearizeTables(doc);                                                  // seam T, WP8
 * doc = preparePlayerFeatures(doc);                                            // seam P, WP9
 * ...
 * const clock = isModern(doc) ? frameGridClock(doc, makeTimelineClock(doc, fps), fps) : undefined;  // seam C, WP8
 * ```
 *
 * Seam R  `arrangeTracks(doc: ParsedSidwave, context: TrackArrangeContext): Arrangement | undefined`  (tracks.ts)
 *   Owns: `tracks`. Returns undefined for a document without `doc.tracks`.
 * Seam T  `linearizeTables(doc: ParsedSidwave): ParsedSidwave`  (tables.ts)
 *   Owns: `tables`, `tableRef`, `jump`, `lowpassBandpass`, `route`, `voice3Off`. Returns a document whose instrument
 *   tables are plain 1.5 tables.
 * Seam P  `preparePlayerFeatures(doc: ParsedSidwave): ParsedSidwave`  (player.ts), returns `doc`
 *   Owns: `set`, `depthReg`, `portamentoAdd`, `slideAdd`, `noteHold`.
 * Seam C  `frameGridClock(doc: ParsedSidwave, clock: TimelineClock, fps: number): TimelineClock`  (clock.ts)
 *   Owns: `tempoGrid`. `fps` is player calls per second.
 *
 * Besides the seams, WP1 changed two places in the compiler: `patternEntries` maps `{ note: "~", set }` to
 * `{ kind: "tie", set }` and passes `set` of a legato note through, and the emulator cycle measurement includes 1.6
 * (`isV15`). The 255-instrument limit and `INSTX` (WP8) and the SET opcode (WP9) change the compiler directly.
 *
 * Seams T, P and C are implemented (P compiles in the arrangement and the player, see player.ts). Besides them, the compiler uses `instrumentLimit`, `INSTX_CODE` and `addInstxCommand`
 * (instruments.ts) for more than 63 instruments, and `filterStepExtensions` and `addFilterStepExtensions` (tables.ts)
 * for the filter-table `route` and `voice3_off`. `linearizeReference` (tables.ts) linearises one `{ use, step }`, for
 * the table references of `set`.
 *
 * Parsed forms (all exported from src/sidwave.ts):
 * - `ParsedSidwave.tables?: SidwaveTables`; instrument table fields may be `SidwaveTableRef`; wavetable and
 *   register-table steps may be `SidwaveTableJump`; filtertable steps may carry `route` (channels) and `voice3Off`;
 *   filter type `lowpass+bandpass` is the bits $30.
 * - Groove entries: `{ note: "~", set: SidwaveSetFields }` or a legato note with `set`.
 * - `vibrato.depth_reg`, `portamento: SidwavePortamentoAdd`, `slide: SidwaveSlideAdd` stay in the instrument, pattern
 *   fx and per-note fields where they are written.
 * - Wavetable step `note: "hold"`.
 * - `ParsedSidwave.tempoGrid`, `SidwaveTimelineSection.tempoGrid`, `ParsedSong.tempoGrid`, `SidwaveTrack.tempoGrid`
 *   (`SidwaveTempoGrid`); the matching `tempo` holds the BPM the grid implies (`sidwaveGridBpm`).
 * - `ParsedSidwave.tracks` and `ParsedSong.tracks` (`SidwaveTrack`); `timeline` is then empty and `length_bars` is 0.
 */

export { arrangeTracks, TRACK_FEATURES, type TrackArrangeContext } from "./tracks.js";
export { linearizeReference, linearizeTables, TABLE_FEATURES } from "./tables.js";
export { preparePlayerFeatures, PLAYER_FEATURES } from "./player.js";
export { frameGridClock, gridCall, trackGridClock, CLOCK_FEATURES } from "./clock.js";
export { instrumentLimit } from "./instruments.js";
export { rejectUncompiled } from "./notCompiled.js";
