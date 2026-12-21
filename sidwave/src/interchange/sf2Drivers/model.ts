// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// What the SID Factory II drivers 12 to 16 have in common for the import: the description of a driver, and the
// translation of driver tables, which are read once per frame, into the steps of the shared instrument model.
//
// The table layouts come from the header blocks of the .sf2 files and the driver notes of SID Factory II
// (dist/documentation/notes_driver12.txt to notes_driver16.txt, GPL-2.0). The timing of each driver was read from its
// behaviour on the SID and is described in the modules of the drivers. No code is copied.

import { canonicalWaveform, type Adsr, type InstrumentProgram, type PulseStep, type TableProgram, type WavePitch, type WaveStep } from "../program/model.js";
import type { TypedLoss } from "../loss.js";
import { cell, tableOf, Sf2Error, type Sf2Song, type Sf2Table } from "../sf2.js";

/** A command of a sequence as the import uses it. */
export interface Sf2Command {
  /** A pitch effect. It replaces the running one. */
  effect?: Sf2PitchEffect;
  /** Continues the wave program at this row of the wave table. */
  waveRow?: number;
}
/** The pitch effect that a track holds: a slide or a vibrato, never both. */
export type Sf2PitchEffect =
  /** Frequency register units added in every frame. */
  | { kind: "slide"; add: number }
  /**
   * A triangle that moves `period` frames in each direction. Each frame moves the pitch by `units` register units, or by
   * the distance to the next semitone divided by 2^`shift`.
   */
  | { kind: "vibrato"; period: number; units?: number; shift?: number };

/** How an instrument is played by a note: everything beside the instrument number that changes its program. */
export interface Sf2InstrumentUse {
  /** Register units per frame that a slide command of the note adds. */
  slide?: number;
  /** First wave table row, from a command of the note, instead of the row of the instrument. */
  waveRow?: number;
  /** Frame counter of the driver in the first frame of the note, modulo `framePeriod` of the instrument. */
  phase?: number;
}

export interface Sf2DriverDescription {
  major: number;
  /** Text for messages, such as `12`. */
  name: string;
  /** Columns that the import reads, by table id. */
  columns: ReadonlyArray<readonly [id: number, columns: number]>;
  /** Table ids of the wave, pulse, filter and tempo tables and of the init table (songs), when the driver has them. */
  tables: { tempo: number; init?: number; wave?: number; pulse?: number; filter?: number };
  /** Reads row `index` of the command table; undefined for a command number that the driver ignores. */
  command?(song: Sf2Song, index: number): Sf2Command | undefined;
  /** Instrument `number` as `use` plays it. Losses are sentences without the instrument name. */
  instrument(song: Sf2Song, number: number, use: Sf2InstrumentUse): { program: InstrumentProgram; losses: TypedLoss[] };
  /** Slide that the instrument itself adds to every note, in register units per frame. */
  ownSlide?(song: Sf2Song, number: number): number;
  /** True when notes of the instrument ignore the transposition of the order list. */
  untransposed?(song: Sf2Song, number: number): boolean;
  /** The period in frames of the song-wide frame counter that the instrument reads; 1 when it does not read the counter. */
  framePeriod?(song: Sf2Song, number: number): number;
  /** True when a note that does not name its instrument keeps the running pulse program. */
  keepsPulse?: boolean;
}

/** The table `id` of the song; the layout check of the importer ensures that it exists. */
export function requiredTable(song: Sf2Song, id: number): Sf2Table {
  const table = tableOf(song, id);
  if (!table) throw new Sf2Error(`the driver defines no table ${id}`);
  return table;
}

/** The cells of one table row. */
export function tableRow(song: Sf2Song, id: number, row: number): number[] {
  const table = requiredTable(song, id);
  if (row >= table.rows) throw new Sf2Error(`table ${id} (${table.name}) has ${table.rows} rows; the song uses row ${row}`);
  return Array.from({ length: table.columns }, (_, column) => cell(song, table, row, column));
}

export const adsrOf = (ad: number, sr: number): Adsr => [ad >> 4, ad & 15, sr >> 4, sr & 15];

/** Pulse width of a byte that holds the middle four bits in its high nibble and the top four bits in its low nibble. */
export const swappedPulse = (byte: number): number => ((byte & 0x0f) << 8) | (byte & 0xf0);

/** A 12-bit value as the signed add of a pulse or filter step. */
export const signed12 = (value: number): number => (value & 0x800 ? (value & 0xfff) - 0x1000 : value & 0xfff);

/** What one frame of a wave program writes: the control register and the pitch (undefined: the note with its effects). */
export interface WaveFrame { control: number; pitch?: WavePitch }

/** Frames simulated at most until a wave program repeats its state. */
const MAX_FRAMES = 1024;

/**
 * Turns a wave program into table steps. `frame(n)` gives frame `n` of the note and a key of the state that decides all
 * later frames; the program loops where a key returns.
 */
export function waveProgram(frame: (n: number) => WaveFrame & { state?: string }): TableProgram<WaveStep> {
  const steps: WaveStep[] = [];
  const stepOf: number[] = [];
  const frames: string[] = [];
  const seen = new Map<string, number>();
  let loopFrame: number | undefined;
  const all: WaveFrame[] = [];
  for (let n = 0; n < MAX_FRAMES; n++) {
    const { state, ...f } = frame(n);
    if (state !== undefined) {
      loopFrame = seen.get(state);
      if (loopFrame !== undefined) break;
      seen.set(state, n);
    }
    all.push(f);
  }
  all.forEach((f, n) => {
    const text = JSON.stringify(f);
    if (n > 0 && frames[n - 1] === text && n !== loopFrame) steps[steps.length - 1]!.calls++;
    else steps.push(waveStep(f));
    frames.push(text);
    stepOf.push(steps.length - 1);
  });
  // A loop over one step only holds it, and SIDWave holds the last step of a table without a loop.
  const loop = loopFrame === undefined ? undefined : stepOf[loopFrame]!;
  if (loop === undefined || loop === steps.length - 1) {
    steps[steps.length - 1]!.calls = 1;
    const previous = steps[steps.length - 2];
    if (previous && JSON.stringify({ ...previous, calls: 1 }) === JSON.stringify(steps[steps.length - 1])) { steps.pop(); steps[steps.length - 1]!.calls = 1; }
    return { steps, reset: true };
  }
  return { steps, loop, reset: true };
}

function waveStep(f: WaveFrame): WaveStep {
  const c = f.control;
  return {
    waveform: canonicalWaveform(c & 0xf0), gate: (c & 1) !== 0, ring: (c & 4) !== 0, sync: (c & 2) !== 0,
    ...(c & 8 ? { test: true } : {}), ...(f.pitch === undefined ? {} : { pitch: f.pitch }), calls: 1,
  };
}

/**
 * The wave program of a table with rows of waveform and semitones, one row per frame (drivers 14 to 16). Semitones 0 plays
 * the note with its effects, 1 to 127 adds to the note and 128 and above is an absolute note. Waveform $7F jumps.
 */
export function waveTableFrames(song: Sf2Song, id: number, start: number): (n: number) => WaveFrame & { state: string } {
  let row = start;
  return () => {
    let [control, semitones] = tableRow(song, id, row & 0xff) as [number, number];
    for (let guard = 0; control === 0x7f && guard < 16; guard++) { row = semitones; [control, semitones] = tableRow(song, id, row) as [number, number]; }
    const state = String(row);
    row = (row + 1) & 0xff;
    const pitch: WavePitch | undefined = semitones === 0 ? undefined : semitones === 0x80 ? { rel: 0 } : semitones > 0x80 ? { abs: 12 + (semitones & 0x7f) } : { rel: semitones };
    return { control: control!, ...(pitch === undefined ? {} : { pitch }), state };
  };
}

/** Waveform and wave table of an instrument program; a table that only holds the plain waveform is left out. */
export function waveFields(table: TableProgram<WaveStep>): Pick<InstrumentProgram, "waveform" | "ring" | "sync" | "wave"> {
  const played = table.steps as WaveStep[];
  const named = played.find((s) => s.waveform !== "none");
  const waveform = named?.waveform ?? "pulse";
  const only = played.length === 1 ? played[0]! : undefined;
  if (only && named && only.gate && !only.test && only.pitch === undefined) return { waveform, ring: only.ring!, sync: only.sync! };
  return { waveform, ring: false, sync: false, wave: table };
}

/** Pulse steps that start at `start` and add `add` in every later frame, with the 12-bit wrap of the register. */
export function linearSweep(start: number, add: number): TableProgram<PulseStep> | undefined {
  if (signed12(add) === 0) return undefined;
  return { steps: [{ set: start, calls: 1 }, { add: signed12(add), calls: 255 }], loop: 1, reset: true, wrap: true };
}
