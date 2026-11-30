// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// MusicXML repeat signs and endings: the order in which the measures of a part are played.

/** Repeat structure of one measure: `forward`, `backward` (total plays, from `times`) and the endings that start or stop in it. */
export interface RepeatMarks { forward: boolean; backward?: number; endingStart?: number[]; endingStop?: boolean }

export type PlayOrder = { order: number[] } | { reason: string };

interface Frame { start: number; pass: number }

/**
 * Indexes of the measures in playing order.
 *
 * Every forward repeat opens a frame on a stack, and a backward repeat returns to the start of the innermost open frame.
 * It plays `times` passes in total (2 by default). A frame closes after its last pass, so repeats nest: an inner repeat
 * plays all of its passes in every pass of the outer repeat. A backward repeat without an open frame returns to the start
 * of the piece, or to the measure after the previous repeat or volta group that was completed.
 *
 * A measure that starts an ending is played only in a pass that is listed in the ending's numbers; an ending ends at the
 * measure with the stop (or discontinue) bracket. A played ending that has no backward repeat completes the repeat.
 * D.C., D.S. and Coda jumps are not handled.
 *
 * Returns a reason instead when the structure cannot be followed exactly: an ending that is never closed, or more than
 * `maxMeasures` measures in the result.
 */
export function playOrder(marks: readonly RepeatMarks[], maxMeasures: number): PlayOrder {
  const order: number[] = [];
  const open: Frame[] = [];
  let loose: Frame = { start: 0, pass: 1 };
  let i = 0;
  let jumped = false;
  let steps = 0;
  const complete = (next: number): void => {
    open.pop();
    loose = { start: next, pass: 1 };
  };
  while (i < marks.length) {
    if (++steps > 10 * maxMeasures + 1000 || order.length > maxMeasures) return { reason: `the repeats would play more than ${maxMeasures} measures` };
    const m = marks[i]!;
    if (m.forward && !jumped) open.push({ start: i, pass: 1 });
    jumped = false;
    const frame = open[open.length - 1] ?? loose;
    if (m.endingStart && !m.endingStart.includes(frame.pass)) {
      let stop = i;
      while (stop < marks.length && !marks[stop]!.endingStop) stop++;
      if (stop >= marks.length) return { reason: `the ending that starts in measure ${i + 1} has no closing bracket` };
      i = stop + 1;
      continue;
    }
    order.push(i);
    if (m.backward !== undefined) {
      if (frame.pass < m.backward) { frame.pass++; i = frame.start; jumped = true; continue; }
      complete(i + 1);
    } else if (m.endingStop) complete(i + 1);
    i++;
  }
  return { order };
}
