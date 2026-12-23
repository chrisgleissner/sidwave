// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// How far the samples of a recovered score are from those of the tune. A sample starts with a player call, and the time
// within the call depends on the work of the player before it. Samples and notes that sound together then add up in another way.
import type { SampleStream } from "./oscillatorSamples.js";

/** Largest distance that is looked for and the step of the search, in cycles. */
const FARTHEST = 5_000, STEP = 40;
/** Samples that are compared, and samples at the start of a piece that are not: the piece before can still sound there. */
const COMPARED = 256, SKIPPED = 48;
/** Least correlation of two pieces that are the same sound. */
const SAME_SOUND = 0.6;
/** Starts of a piece that are measured. */
const MEASURED_STARTS = 12;

/** Cycles that `score` plays the samples from `from` on earlier than `tune`; `lag` is the start of the score's notes against the tune's. */
function earlier(tune: SampleStream, score: SampleStream, from: number, lag: number): number | undefined {
  // The values are compared in the middle of the time for which the tune holds them.
  const middle = lag + tune.period / 2, first = from + SKIPPED, n = Math.min(COMPARED, tune.values.length - first), { cycles, values } = score;
  if (n < COMPARED / 2) return undefined;
  let mean = 0;
  for (let i = 0; i < n; i += 1) mean += tune.values[first + i]! / n;
  // Between two writes the value is held, so several distances in a row fit equally well. The middle one is taken.
  let best = SAME_SOUND, found: number | undefined, last = 0;
  for (let by = -FARTHEST; by <= FARTHEST; by += STEP) {
    const start = tune.cycles[first]! + middle - by;
    let low = 0, high = cycles.length;
    while (low < high) { const mid = (low + high) >> 1; if (cycles[mid]! <= start) low = mid + 1; else high = mid; }
    let at = low - 1, sum = 0, squares = 0, own = 0, both = 0;
    if (at < 0) continue;
    for (let i = 0; i < n; i += 1) {
      const time = tune.cycles[first + i]! + middle - by, a = tune.values[first + i]! - mean;
      while (at + 1 < cycles.length && cycles[at + 1]! <= time) at += 1;
      const b = values[at]!;
      sum += b; squares += b * b; own += a * a; both += a * b;
    }
    const spread = squares - sum * sum / n, alike = spread > 0 && own > 0 ? both / Math.sqrt(spread * own) : 0;
    if (alike > best + 1e-9) { best = alike; found = last = by; }
    else if (found !== undefined && by === last + STEP && alike > best - 1e-9) last = by;
  }
  return found === undefined ? undefined : (found + last) / 2;
}

/** For each definition, the samples of the tune by which it has to start earlier in the recording, and the mean distance in cycles. */
export function sampleShifts(tune: SampleStream, score: SampleStream, starts: ReadonlyArray<{ name: string; from: number }>, lag: number): { shifts: Map<string, number>; distance: number } {
  const measured = new Map<string, number[]>();
  for (const { name, from } of starts) {
    const list = measured.get(name) ?? [];
    measured.set(name, list);
    if (list.length >= MEASURED_STARTS) continue;
    const by = earlier(tune, score, from, lag);
    if (by !== undefined) list.push(by);
  }
  const shifts = new Map<string, number>();
  let sum = 0, n = 0;
  for (const [name, list] of measured) {
    if (!list.length) continue;
    for (const by of list) { sum += Math.abs(by); n += 1; }
    const usual = [...list].sort((a, b) => a - b)[list.length >> 1]!, samples = Math.round(usual / tune.period);
    if (samples) shifts.set(name, samples);
  }
  return { shifts, distance: n ? sum / n : 0 };
}
