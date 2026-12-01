// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// The row grid of a tracker export: how many video frames each row lasts. A score whose beat is not a whole number of rows
// of whole frames (140 BPM on PAL is 21.48 frames per beat) is written with a repeating list of row lengths, the tempo table
// of SID Factory II and the speed list of CheeseCutter, so that the song keeps its tempo and every note start stays within one frame.

import type { ExportedScore } from "./events.js";

export interface RowGridOptions {
  /** Shortest and longest row, in frames, that the format's tempo value can hold. */
  minRow: number;
  maxRow: number;
  /** Longest repeating list of row lengths the format holds. */
  maxChain: number;
  /** Shortest single row of a repeating list, when it may be shorter than `minRow` (a list with a mean of at least this length). Default: `minRow`. */
  minListRow?: number;
  /** Try every list of 2 or 3 row lengths when the score's tempo changes and no list from the bar tempo fits (SID Factory II, whose songs use uneven lists). */
  listSearch?: boolean;
  /** Frames per second of the video standard (the player runs once per frame). */
  frameRate: number;
}

export interface RowGrid {
  /** Frames of each row of the repeating list; one entry for a constant row length. */
  chain: number[];
  /** Mean frames per row. */
  rowFrames: number;
  /** Largest distance, in frames, from a note start or end to its nearest row line. */
  error: number;
  /** Row start frames when the chain has more than one entry; undefined for a constant row length. */
  starts?: number[];
  totalRows: number;
  /** The row whose start is nearest to `frame`. */
  rowOf: (frame: number) => number;
}

/** Start of every bar of the score, in video frames, from its tempo map and time signatures. */
export function barStartFrames(score: ExportedScore, frameRate: number): number[] {
  const starts: number[] = [];
  const secondsAt = (tick: number): number => {
    let entry = score.tempoMap[0]!;
    for (const x of score.tempoMap) if (x.tick <= tick) entry = x;
    return entry.time + ((tick - entry.tick) / score.ppq) * (60 / entry.bpm);
  };
  let tick = 0;
  while (starts.length < 100_000) {
    const seconds = secondsAt(tick);
    if (seconds >= score.durationSeconds - 1e-6) break;
    starts.push(seconds * frameRate);
    let sig = score.timeSignatures[0] ?? { numerator: 4, denominator: 4, tick: 0 };
    for (const x of score.timeSignatures) if (x.tick <= tick) sig = x;
    tick += Math.round((score.ppq * 4 * sig.numerator) / sig.denominator);
  }
  return starts;
}

/** Mean of the beat in frames at tempo `bpm`. */
const beatFrames = (bpm: number, frameRate: number): number => (60 / bpm) * frameRate;

/**
 * Chooses the row lengths. A constant row length is used when the rows per beat that the importers assume (the first of 4, 2, 8 and 1 that gives 30 to 220 BPM)
 * reproduce the beat to 0.2 % (the tempo is read back as `60 * fps / (rows per beat * frames per row)`) and every note start and end is within one
 * frame of a row line; the largest such length wins, as before. Otherwise a repeating list of row lengths with the exact mean is
 * tried for 16, 8, 32 ... rows per bar. The last resort is the constant length with the smallest timing error, which changes the tempo.
 *
 * `frames` are the note starts and ends and the end of the song, in whole frames.
 */
export function planRowGrid(score: ExportedScore, frames: number[], options: RowGridOptions): RowGrid {
  const { minRow, maxRow, maxChain, frameRate } = options;
  const minListRow = options.minListRow ?? minRow;
  const durationFrames = Math.round(score.durationSeconds * frameRate);
  const errorOf = (t: number): number => { let m = 0; for (const f of frames) m = Math.max(m, Math.abs(f - t * Math.round(f / t))); return m; };
  const bpm = score.tempoMap[0]?.bpm ?? 120;
  const beat = beatFrames(bpm, frameRate);
  // The importers read the tempo back with the first of 4, 2, 8 and 1 rows per beat that gives 30 to 220 BPM.
  const keepsTempo = (t: number): boolean => {
    const rows = [4, 2, 8, 1].find((r) => (60 * frameRate) / (r * t) <= 220 && (60 * frameRate) / (r * t) >= 30);
    return rows !== undefined && Math.abs((rows * t) / beat - 1) <= 0.002;
  };
  const constant = (t: number, error: number): RowGrid => ({
    chain: [t], rowFrames: t, error, totalRows: Math.max(1, Math.ceil(durationFrames / t)), rowOf: (frame) => Math.round(frame / t),
  });

  let fallback: { t: number; error: number } = { t: minRow, error: Infinity };
  for (let t = maxRow; t >= minRow; t--) {
    const error = errorOf(t);
    if (error <= 1 && keepsTempo(t)) return constant(t, error);
    if (error < fallback.error) fallback = { t, error };
  }

  const barStarts = barStartFrames(score, frameRate);
  const candidates: RowGrid[] = [];
  // A looser tolerance on the mean is tried only when no list at the first tolerance places every note on a row line.
  for (const tolerance of options.listSearch ? [0.003, 0.0075, 0.015] : [0.003, 0.0075]) {
  if (candidates.length) break;
  if (barStarts.length >= 2) {
    // With `listSearch` the mean bar length is used: a score that was read from a song with an uneven row list has bars of slightly different lengths.
    const barFrames = options.listSearch ? (barStarts[barStarts.length - 1]! - barStarts[0]!) / (barStarts.length - 1) : barStarts[1]! - barStarts[0]!;
    for (const rowsPerBar of [16, 8, 32, 12, 24, 4, 64, 6, 48, 20, 10, 40]) {
      const f = barFrames / rowsPerBar;
      if (f < minListRow || f > maxRow) continue;
      // The importers read the tempo of a bar from the frames its rows take, so a bar of `rowsPerBar` rows should last as long
      // as the bar: every list length is scored by how far its bars (over its whole cycle) are from the true bar length.
      let best: { d: number; m: number; starts: number[]; error: number; deviation: number } | undefined;
      for (let d = 1; d <= maxChain; d++) {
        const m = Math.round(f * d);
        if (Math.abs(f * d - m) > tolerance * f * d + 1e-9 || (d > 1 && m % d === 0)) continue;
        const startsOf = (): number[] => Array.from({ length: Math.ceil(durationFrames / (m / d)) + rowsPerBar + 2 }, (_, k) => Math.round((k * m) / d));
        const errorOfStarts = (starts: number[]): number => {
          let e = 0;
          for (const fr of frames) {
            let lo = 0, hi = starts.length - 1;
            while (lo < hi) { const mid = (lo + hi) >> 1; if (starts[mid]! < fr) lo = mid + 1; else hi = mid; }
            e = Math.max(e, Math.min(Math.abs(starts[lo]! - fr), lo > 0 ? Math.abs(starts[lo - 1]! - fr) : Infinity));
          }
          return e;
        };
        let starts = startsOf();
        let error = errorOfStarts(starts);
        // With `listSearch`, a short list (up to 4 lengths) with a rounded start pattern that misses a note is replaced by the list of the same
        // sum with the smallest timing error: a song can use an uneven list such as 3, 2, 3, 3.
        if (options.listSearch && error > 0 && d > 1 && d <= 4) {
          const startsOfChain = (c: number[]): number[] => {
            const out = [0];
            const n = Math.ceil(durationFrames / (m / d)) + rowsPerBar + 2;
            for (let k = 0; k < n; k++) out.push(out[k]! + c[k % d]!);
            return out;
          };
          const walk = (c: number[], left: number): void => {
            if (error === 0) return;
            if (c.length === d - 1) {
              if (left < minListRow || left > maxRow) return;
              const candidate = startsOfChain([...c, left]), e = errorOfStarts(candidate);
              if (e < error) { starts = candidate; error = e; }
              return;
            }
            for (let v = minListRow; v <= maxRow && v <= left; v++) walk([...c, v], left - v);
          };
          walk([], m);
        }
        if (error > (options.listSearch ? 2 : 1)) continue;
        // A row shorter than `minRow` holds no note of its own: such a list is used only when it places every note on a row line.
        if (error > 0 && starts.slice(1, d + 1).some((x, k) => x - starts[k]! < minRow)) continue;
        if (starts.slice(1, d + 1).some((x, k) => x - starts[k]! < minListRow || x - starts[k]! > maxRow)) continue;
        let deviation = 0;
        for (let bar = 0; bar < d && (bar + 1) * rowsPerBar < starts.length; bar++) deviation = Math.max(deviation, Math.abs(starts[(bar + 1) * rowsPerBar]! - starts[bar * rowsPerBar]! - barFrames) / barFrames);
        const better = options.listSearch && best ? error < best.error || (error === best.error && deviation < best.deviation - 1e-4) : !best || deviation < best.deviation - 1e-4;
        if (better) best = { d, m, starts, error, deviation };
      }
      if (!best || best.deviation > 2 * tolerance) continue;
      const { d, m, starts, error } = best;
      const chain = Array.from({ length: d }, (_, k) => starts[k + 1]! - starts[k]!);
      // The importers read bars of 4 x (the first of 4, 2, 8, 1 rows per beat that gives 30 to 220 BPM) rows; a list planned for another number of rows per bar would be read at another tempo.
      if (options.listSearch) {
        const rpb = [4, 2, 8, 1].find((r) => (60 * frameRate) / (r * Math.min(...chain)) <= 220 && (60 * frameRate) / (r * Math.max(...chain)) >= 30);
        if (rpb !== undefined && rpb * 4 !== rowsPerBar) continue;
      }
      const rowOf = (frame: number): number => {
        let lo = 0, hi = starts.length - 1;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (starts[mid]! < frame) lo = mid + 1; else hi = mid; }
        return lo > 0 && frame - starts[lo - 1]! <= starts[lo]! - frame ? lo - 1 : lo;
      };
      const end = rowOf(durationFrames);
      const totalRows = Math.max(1, end + (starts[end]! < durationFrames - 1 ? 1 : 0));
      candidates.push({ chain, rowFrames: m / d, error, starts, totalRows, rowOf });
      // The first rows-per-bar value that gives a list within one frame is used.
      break;
    }
  }
  }
  // A score whose tempo changes from bar to bar (read from a song with an uneven row list) has no list whose mean matches every bar.
  // Every list of 2 or 3 row lengths is then tried; the one with the smallest timing error (within one frame) wins over the bar tempo.
  if (options.listSearch && score.tempoMap.length > 1 && candidates.length === 0) {
    const lowest = options.minListRow ?? minRow;
    const sortedFrames = [...frames].sort((a, b) => a - b);
    // How far a list is from a whole number of rows per beat at the mean tempo of the score (0 when its mean row divides the mean beat).
    const meanBeat = (60 * frameRate) / (score.tempoMap.reduce((a, b) => a + b.bpm, 0) / score.tempoMap.length);
    const tempoMiss = (g: RowGrid): number => Math.min(...[1, 2, 3, 4, 5, 6, 8].map((r) => Math.abs((r * g.rowFrames) / meanBeat - 1)));
    const scan = (list: number[]): RowGrid | undefined => {
      const d = list.length;
      const mean = list.reduce((a, b) => a + b, 0) / d;
      const within = (limit: number, subset: number[]): { starts: number[]; error: number } => {
        const starts = [0];
        const n = Math.ceil(limit / mean) + 4;
        for (let k = 0; k < n; k++) starts.push(starts[k]! + list[k % d]!);
        let error = 0;
        for (const fr of subset) {
          let lo = 0, hi = starts.length - 1;
          while (lo < hi) { const mid = (lo + hi) >> 1; if (starts[mid]! < fr) lo = mid + 1; else hi = mid; }
          error = Math.max(error, Math.min(Math.abs(starts[lo]! - fr), lo > 0 ? Math.abs(starts[lo - 1]! - fr) : Infinity));
          if (error > 1) break;
        }
        return { starts, error };
      };
      // A cheap test on the first 64 note times rejects almost every list before the whole song is laid out.
      if (within(sortedFrames[Math.min(63, sortedFrames.length - 1)] ?? 0, sortedFrames.slice(0, 64)).error > 1) return undefined;
      const { starts, error } = within(durationFrames, frames);
      if (error > 1) return undefined;
      const rowOf = (frame: number): number => {
        let lo = 0, hi = starts.length - 1;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (starts[mid]! < frame) lo = mid + 1; else hi = mid; }
        return lo > 0 && frame - starts[lo - 1]! <= starts[lo]! - frame ? lo - 1 : lo;
      };
      const end = rowOf(durationFrames);
      return { chain: list, rowFrames: mean, error, starts, totalRows: Math.max(1, end + (starts[end]! < durationFrames - 1 ? 1 : 0)), rowOf };
    };
    search: for (let d = 2; d <= Math.min(3, maxChain); d++) {
      const walk = (list: number[]): RowGrid | undefined => {
        if (list.length === d) { if (!list.every((v) => v === list[0])) { const r = scan(list); if (r && (!bestList || r.error < bestList.error || (r.error === bestList.error && tempoMiss(r) < tempoMiss(bestList)))) bestList = r; } return undefined; }
        for (let v = lowest; v <= maxRow; v++) walk([...list, v]);
        return undefined;
      };
      let bestList: RowGrid | undefined;
      walk([]);
      if (bestList) { candidates.unshift(bestList); break search; }
    }
  }
  // The first list of the smallest timing error wins.
  if (candidates.length) return candidates.reduce((a, b) => (b.error < a.error ? b : a));
  return constant(fallback.t, fallback.error);
}

/**
 * True when an importer that reads bars of 4 x (the first of 4, 2, 8, 1 rows per beat that gives 30 to 220 BPM) rows gets the mean beat of the
 * score back from the grid to 1 %.
 */
export function gridKeepsTempo(score: ExportedScore, grid: RowGrid, frameRate: number): boolean {
  const barStarts = barStartFrames(score, frameRate);
  if (barStarts.length < 2) return true;
  const beat = (barStarts[barStarts.length - 1]! - barStarts[0]!) / (barStarts.length - 1) / 4;
  const lo = Math.min(...grid.chain), hi = Math.max(...grid.chain);
  const rows = [4, 2, 8, 1].find((r) => (60 * frameRate) / (r * lo) <= 220 && (60 * frameRate) / (r * hi) >= 30);
  return rows !== undefined && Math.abs((rows * grid.rowFrames) / beat - 1) <= 0.01;
}

/**
 * The row grid of a document with a frame grid (`tempo: { frames: [...] }`, SIDWave 1.6): the row lengths are the document's own. Undefined when a
 * length lies outside `minRow` to `maxRow` or a note start or end is more than one frame from a row line.
 */
export function gridFromFrames(chain: readonly number[], frames: number[], durationFrames: number, minRow: number, maxRow: number): RowGrid | undefined {
  if (chain.length === 0 || chain.some((c) => c < minRow || c > maxRow)) return undefined;
  const mean = chain.reduce((a, b) => a + b, 0) / chain.length;
  const starts = [0];
  const n = Math.ceil(durationFrames / mean) + 2;
  for (let k = 0; k < n; k++) starts.push(starts[k]! + chain[k % chain.length]!);
  const nearest = (frame: number): number => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (starts[mid]! < frame) lo = mid + 1; else hi = mid; }
    return lo > 0 && frame - starts[lo - 1]! <= starts[lo]! - frame ? lo - 1 : lo;
  };
  let error = 0;
  for (const frame of frames) error = Math.max(error, Math.abs(starts[nearest(frame)]! - frame));
  if (error > 1) return undefined;
  const end = nearest(durationFrames);
  return { chain: [...chain], rowFrames: mean, error, starts, totalRows: Math.max(1, end + (starts[end]! < durationFrames - 1 ? 1 : 0)), rowOf: nearest };
}
