// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// MusicXML repeat signs and endings: the order in which the measures of a part are played.

/** Repeat structure of one measure: `forward`, `backward` (total plays, from `times`) and the endings that start or stop in it. */
export interface RepeatMarks { forward: boolean; backward?: number; endingStart?: number[]; endingStop?: boolean }

export type PlayOrder = { order: number[] } | { reason: string };

/**
 * Indexes of the measures in playing order. A backward repeat returns to the closest forward repeat before it, or to the
 * start of the piece or to the measure after the previous completed backward repeat. It plays `times` passes (2 by default).
 * A measure that starts an ending is played only in a pass that is listed in the ending's numbers; an ending ends at the
 * measure with the stop (or discontinue) bracket. D.C., D.S. and Coda jumps are not handled.
 * Returns a reason instead when the structure cannot be followed exactly: an ending that is never closed, or more than
 * `maxMeasures` measures in the result.
 */
export function playOrder(marks: readonly RepeatMarks[], maxMeasures: number): PlayOrder {
  const order: number[] = [];
  let i = 0;
  let start = 0;
  let pass = 1;
  let jumped = false;
  let steps = 0;
  while (i < marks.length) {
    if (++steps > 10 * maxMeasures + 1000 || order.length > maxMeasures) return { reason: `the repeats would play more than ${maxMeasures} measures` };
    const m = marks[i]!;
    if (m.forward && !jumped) { start = i; pass = 1; }
    jumped = false;
    if (m.endingStart && !m.endingStart.includes(pass)) {
      let stop = i;
      while (stop < marks.length && !marks[stop]!.endingStop) stop++;
      if (stop >= marks.length) return { reason: `the ending that starts in measure ${i + 1} has no closing bracket` };
      i = stop + 1;
      continue;
    }
    order.push(i);
    if (m.backward !== undefined && pass < m.backward) { pass++; i = start; jumped = true; continue; }
    if (m.backward !== undefined) { pass = 1; start = i + 1; }
    i++;
  }
  return { order };
}
