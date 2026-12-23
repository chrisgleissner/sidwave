// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// The row clock of a SID Factory II song: the tempo table as an exact frame grid.

import { Sf2Error, cell, type Sf2Song, type Sf2Table } from "../sf2.js";
import { bestFrameGrid, type TrackerTempo } from "../trackerScore.js";

/** Rows per beat of every imported song. */
export const ROWS_PER_BEAT = 4;

export interface Sf2RowClock {
  /** The tempo values of the table; a row lasts one frame more than its value. */
  values: number[];
  tempo: TrackerTempo;
  /** Frames of row `k` of a pattern. */
  framesOfRow(k: number): number;
  range: [number, number];
  /** Values that the frame grid of at most 16 counts does not reproduce. */
  mismatches: number;
}

/** Reads the tempo chain that starts at `row`: the values run until $7F, then the chain repeats. */
export function readRowClock(song: Sf2Song, table: Sf2Table, row: number): Sf2RowClock {
  const values: number[] = [];
  for (let r = row; r < table.rows && values.length < 64; r++) { const v = cell(song, table, r, 0); if (v === 0x7f) break; values.push(v); }
  if (values.length === 0) throw new Sf2Error(`the init table points to tempo row ${row}, which holds no tempo value`);
  // The chain repeats; up to 16 values it is the frame grid, a longer one is approximated over four of its periods.
  const chain = values.map((v) => v + 1);
  const grid = chain.length <= 16 ? { frames: chain, mismatches: 0 } : bestFrameGrid(Array.from({ length: chain.length * 4 }, (_, k) => chain[k % chain.length]!));
  const frames = grid.frames;
  return {
    values, tempo: { framesPerRow: frames, rowBeats: 1 / ROWS_PER_BEAT }, framesOfRow: (k) => frames[k % frames.length]!,
    range: [Math.min(...frames), Math.max(...frames)], mismatches: grid.mismatches,
  };
}
