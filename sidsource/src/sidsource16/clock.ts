// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDSource Player Exception.
// SIDSource 1.6 compile: exact frame-grid tempo (spec "Exact frame-grid tempo").

import type { ParsedSidSource, SidSource16Feature, SidSourceTempoGrid } from "../sidsource.js";
import type { TimelineClock } from "../sidSourceForm.js";

/** The 1.6 constructs that `frameGridClock` compiles. */
export const CLOCK_FEATURES: readonly SidSource16Feature[] = ["tempoGrid"];

const EPSILON = 1e-9;

/**
 * The player call, counted from the start of an entry, at which the position `beat` (beats from the entry start) of a
 * frame grid sounds. Row k starts at `frames[0] + ... + frames[k-1]` (the list is used cyclically) video frames, each
 * `speed` player calls. A position inside a row is interpolated linearly within the row and rounded down to a call.
 */
export function gridCall(grid: SidSourceTempoGrid, beat: number, speed: number): number {
  const rows = Math.max(0, beat) / grid.row;
  const row = Math.floor(rows + EPSILON);
  const fraction = Math.max(0, rows - row);
  const count = grid.frames.length;
  const cycle = grid.frames.reduce((sum, frames) => sum + frames, 0);
  const within = row % count;
  let frames = Math.floor(row / count) * cycle;
  for (let i = 0; i < within; i++) frames += grid.frames[i]!;
  return Math.round(frames * speed) + Math.floor(fraction * Math.round(grid.frames[within]! * speed) + EPSILON);
}

/** The grid an entry plays on: its own, or the document's (or song's) grid when the entry sets no tempo of its own. */
export function entryGrid(doc: ParsedSidSource, section: TimelineClock["sections"][number]["section"]): SidSourceTempoGrid | undefined {
  return section.tempoGrid ?? (section.tempo === undefined ? doc.tempoGrid : undefined);
}

/**
 * Seam C. Called by `arrangeAll` in sidSourceCompiler.ts where the timeline clock is built, for modern documents only:
 * `frameGridClock(doc, makeTimelineClock(doc, fps), fps)`, with `fps` the player calls per second
 * (`sidSourceFrameRate(mode) * speed`).
 *
 * Returns `clock` itself when no entry plays on a frame grid, so a document without a grid keeps its bytes. Otherwise
 * every entry starts where the previous one ended. An entry on a grid places its rows with `gridCall`; the program
 * restarts at the start of every entry, and so at the loop target. An entry with a number tempo or a tempo ramp keeps
 * the frames of `clock` (including swing), shifted by the difference between its new start and its start in `clock`.
 * Positions after the last entry (the hold of `end`) continue the last entry's grid or tempo.
 */
export function frameGridClock(doc: ParsedSidSource, clock: TimelineClock, fps: number): TimelineClock {
  if (!doc.tempoGrid && !doc.timeline.some((section) => section.tempoGrid)) return clock;
  const grids = clock.sections.map((entry) => entryGrid(doc, entry.section));
  if (!grids.some(Boolean)) return clock;
  const speed = doc.speed;
  const starts: number[] = [];
  const frameIn = (index: number, beat: number, swing: boolean): number => {
    const entry = clock.sections[index]!;
    const grid = grids[index];
    if (grid) return starts[index]! + gridCall(grid, beat - entry.startBeat, speed);
    return starts[index]! + clock.frameAt(beat, swing) - clock.frameAt(entry.startBeat);
  };
  clock.sections.forEach((entry, index) => {
    starts.push(index === 0 ? clock.frameAt(entry.startBeat) : frameIn(index - 1, entry.startBeat, false));
  });
  const find = (beat: number): number => {
    let lo = 0;
    let hi = clock.sections.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (beat < clock.sections[mid]!.endBeat - EPSILON) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  };
  const frameAt = (beat: number, swing = false): number => frameIn(find(beat), beat, swing);
  const sections = clock.sections.map((entry, index) => {
    const startTime = starts[index]! / fps;
    return { ...entry, startTime, endTime: frameIn(index, entry.endBeat, false) / fps, at: (beat: number) => frameIn(index, beat, false) / fps };
  });
  const last = clock.sections[clock.sections.length - 1]!;
  return {
    ...clock,
    sections,
    frameAt,
    totalFrames: frameAt(last.endBeat),
    loopFrame: doc.loopTo === undefined ? undefined : frameAt(clock.sections[doc.loopTo]!.startBeat),
  };
}

/**
 * Seam C for `tracks`. Applies one frame grid to the clock of a single track (a clock from `makeTimelineClock` of the
 * track's synthetic timeline, one entry per `play` item). The grid program runs continuously over the items, so an
 * item with an odd number of rows does not restart it. It restarts once more at the loop target, which is where the
 * stream continues on every later pass; `loopIndex` is the zero-based item that the track loops to. A track that does
 * not loop passes `undefined` and has no loop frame.
 */
export function trackGridClock(clock: TimelineClock, grid: SidSourceTempoGrid, speed: number, fps: number, loopIndex: number | undefined): TimelineClock {
  const restart = loopIndex === undefined || loopIndex === 0 ? undefined : clock.sections[loopIndex]!.startBeat;
  const call = (beat: number): number => restart === undefined || beat < restart - EPSILON
    ? gridCall(grid, beat, speed)
    : gridCall(grid, restart, speed) + gridCall(grid, beat - restart, speed);
  const sections = clock.sections.map((entry) => ({
    ...entry, startTime: call(entry.startBeat) / fps, endTime: call(entry.endBeat) / fps, at: (beat: number) => call(beat) / fps,
  }));
  const last = clock.sections[clock.sections.length - 1]!;
  return {
    ...clock,
    sections,
    frameAt: (beat: number) => call(beat),
    totalFrames: call(last.endBeat),
    loopFrame: loopIndex === undefined ? undefined : call(clock.sections[loopIndex]!.startBeat),
  };
}
