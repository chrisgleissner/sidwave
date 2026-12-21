// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// SID-Wizard export: a SIDWave score becomes a `.swm` module for the subset that the module format expresses:
// up to three pitched voices, notes with gate-off, instruments with waveform, ADSR, wave, pulse and filter tables, and the
// tempo of the score (a row length in player calls, and tempo-change effects). Everything else is listed in the result's
// `losses`. Mapping: doc/interchange.md.

import type { ParsedSidwave } from "../sidwave.js";
import { InterchangeLimitError } from "./errors.js";
import { exportEvents, type ExportedInstrument, type ExportedScore, type ExportedWaveStep } from "./events.js";
import { filterTable, perCall, programOf, pulseTable, uniqueLosses, vibratoInSemitones, waveSteps, type ExportLoss, type FlatTable, type FlatWave } from "./exportPrograms.js";
import { LossCode, loss } from "./loss.js";
import { planRowGrid } from "./rowGrid.js";
import type { FilterStep, InstrumentProgram, ProgramVibrato, PulseStep } from "./program/model.js";
import { SWM_WRITE_MAX_INSTRUMENTS, SWM_WRITE_MAX_PATTERNS, defaultSwmHeader, SwmError, SWM_NOTEFX, writeSwm, writeSwi, type SwmInstrument, type SwmModule, type SwmPattern, type SwmRow } from "./swm.js";

export interface SwmExportOptions {
  /** Song of a document with `songs` (0-based). */
  song?: number;
  /** Rows per pattern: 16, 32 or 64. Default 32. */
  patternRows?: number;
  /** Voices chosen by the convert hub's ScorePlan, and its event export of the song. */
  voiceIds?: readonly number[];
  source?: ExportedScore;
}

export interface SwmExportResult {
  bytes: Uint8Array;
  report: {
    speed: number;
    callsPerRow: number;
    rows: number;
    patterns: number;
    instruments: Array<{ number: number; name: string; scoreInstrument: number }>;
    tracks: Array<{ voice: number; id: number; notes: number }>;
    /** Tempo segments of the module: the row length in calls from each row on. */
    tempo: Array<{ row: number; callsPerRow: number }>;
    losses: ExportLoss[];
  };
}

const gcd = (a: number, b: number): number => { while (b) [a, b] = [b, a % b]; return a; };
const WAVE_BITS: Array<[string, number]> = [["tri", 0x10], ["saw", 0x20], ["pulse", 0x40], ["noise", 0x80]];
const waveBitsOf = (name: string): number => { let wave = 0; for (const [part, bit] of WAVE_BITS) if (name.includes(part)) wave |= bit; return wave; };

/** What the instrument writer could not keep exactly, counted per kind. */
export interface SwmInstrumentNotes {
  /** Wave table steps with a pitch or glide the table cannot hold, or a loop it cannot reach. */
  wave: number;
  /** Pulse or filter steps whose add per call was rounded or whose hold the player and importer count differently. */
  steps: number;
  /** Pulse or filter tables left out because the instrument would exceed the 255 bytes its table pointers address. */
  tablesDropped: number;
  /** Instruments with a vibrato; its depth and rate are rounded to nibbles. */
  vibratoApprox?: number;
  /** Slides written as wave table pitch steps of whole semitones. */
  slideApprox?: number;
  /** Jump steps inside a table. */
  jumps: number;
}

/** Table rows of one instrument: `a`, `b`, `c` per row. */
type Rows = number[][];

/**
 * Instrument bytes 5 and 6: the vibrato (amplitude in the high nibble, rate in the low nibble) and its delay in calls. The player adds a step of
 * the frequency of the note `4 x amplitude - 108` semitones from the played note on each call, `2 x rate` calls per period, so the swing is
 * about `2^((4 x amplitude - 108) / 12) x rate / 2` of the note frequency on each side and does not depend on the note. The amplitude is
 * chosen for the depth of the vibrato; a fade is not kept.
 */
function swmVibrato(vibrato: ProgramVibrato | undefined, callRate: number, notes: SwmInstrumentNotes): { control: number; delay: number } {
  if (!vibrato) return { control: 0, delay: 0 };
  const v = vibratoInSemitones(vibrato, callRate);
  const rate = Math.max(1, Math.min(15, Math.round(callRate / (2 * Math.max(0.05, v.rateHz)))));
  const ratio = Math.max(1e-6, (2 ** (v.depth / 12) - 1) * 2 / rate);
  const amplitude = Math.max(1, Math.min(15, Math.round((12 * Math.log2(ratio) + 108) / 4)));
  notes.vibratoApprox = (notes.vibratoApprox ?? 0) + 1;
  return { control: (amplitude << 4) | rate, delay: Math.min(0x7f, Math.max(0, Math.round(v.delayCalls))) };
}

/** Table rows that a wave step takes: its own row and delay rows of up to 15 calls. */
const waveRowCount = (step: ExportedWaveStep): number => 1 + Math.ceil((Math.max(1, step.calls) - 1) / 15);
/** Rows of the wave table that a loop can jump to, and the rows of a table that leave room for the pulse and filter tables. */
const WAVE_LOOP_ROWS = 16;
const WAVE_ROWS = 48;

/** The wave steps with the slide of the instrument when the wave table holds them with their loop, else without it. */
function waveFor(program: InstrumentProgram): FlatWave | undefined {
  const flat = waveSteps(program);
  if (!program.wave || !flat?.slide) return flat;
  const rowsTo = (step: number): number => flat.steps.slice(0, step).reduce((sum, x) => sum + waveRowCount(x), 0);
  const fits = rowsTo(flat.steps.length) <= WAVE_ROWS && (flat.loop === undefined || flat.loop === flat.steps.length - 1 || rowsTo(flat.loop) <= WAVE_LOOP_ROWS) && flat.steps.every((step) => (step.offset ?? 0) >= -32);
  return fits ? flat : waveSteps(program, { slide: false });
}

/** Wave table rows: one row per step followed by delay rows (`a` of 1 to 15 calls), and a jump (`$FE`) to loop. */
function waveRows(program: InstrumentProgram, notes: SwmInstrumentNotes): Rows {
  const base = waveBitsOf(program.waveform) || 0x10;
  const flat = waveFor(program);
  const plain = [(base | (program.ring ? 4 : 0) | (program.sync ? 2 : 0)) | 1, 0, 0];
  if (!flat) return [plain];
  notes.wave += flat.approximated;
  if (flat.slide) notes.slideApprox = (notes.slideApprox ?? 0) + 1;
  const rows: Rows = [];
  const startOf: number[] = [];
  for (const step of flat.steps as ExportedWaveStep[]) {
    startOf.push(rows.length);
    let wave = step.waveform ? waveBitsOf(step.waveform) : 0;
    if (wave === 0) wave = base;
    if (step.ring ?? (!step.waveform && program.ring)) wave |= 4;
    if (step.sync ?? (!step.waveform && program.sync)) wave |= 2;
    if (step.test) wave |= 8;
    if (step.gate) wave |= 1;
    const pitch = step.absolute !== undefined ? 0x80 + Math.max(1, Math.min(0x5f, step.absolute - 11)) : (step.offset ?? 0) < 0 ? 256 - Math.min(32, -(step.offset ?? 0)) : Math.min(0x5f, step.offset ?? 0);
    rows.push([wave, pitch, 0]);
    let remaining = Math.max(1, step.calls) - 1;
    while (remaining > 0) { const n = Math.min(15, remaining); rows.push([n, 0, 0]); remaining -= n; }
  }
  if (flat.loop !== undefined) {
    const target = startOf[flat.loop]!;
    // The table stays on its last row without a jump, so a loop on the last step needs none.
    if (16 + target * 3 <= 0x40) rows.push([0xfe, 16 + target * 3, 0]); else if (flat.loop !== flat.steps.length - 1) notes.wave++;
  }
  return rows;
}

/**
 * Pulse table rows: `$8X YY` sets the width and takes one call; a row `a`, `b` adds the signed `b` on each of `a` calls and takes one
 * call more to advance (player.asm, SETPWID); `$FE`, offset jumps to the byte offset of a row of the instrument.
 */
function pulseRows(program: InstrumentProgram, table: FlatTable<PulseStep>, tableAt: number, notes: SwmInstrumentNotes): Rows {
  const rows: Rows = [];
  const startOf: number[] = [];
  table.steps.forEach((step, i) => {
    startOf.push(rows.length);
    let remaining = Math.max(1, step.calls);
    if (step.set !== undefined) {
      const width = Math.max(0, Math.min(4095, step.set));
      rows.push([0x80 | (width >> 8), width & 0xff, 0]);
      remaining -= 1;
      // A held width: a row that adds 0 for `a` calls and takes one call more.
      while (remaining > 0) { const n = Math.min(128, remaining); rows.push([n - 1, 0, 0]); remaining -= n; }
      return;
    }
    if (i === 0) {
      const width = Math.max(0, Math.min(4095, program.pulseWidth));
      rows.push([0x80 | (width >> 8), width & 0xff, 0]);
    }
    // `calls` calls are `calls - 1` adds and the advancing call, so the add is raised to keep the change of the step.
    const per = perCall(step);
    while (remaining > 0) {
      const n = Math.min(128, remaining);
      const scaled = n > 1 ? (per * n) / (n - 1) : 0;
      let add = Math.max(-127, Math.min(127, Math.round(scaled)));
      if (add === 0 && scaled !== 0) add = scaled < 0 ? -1 : 1;
      if (n === 1 && per !== 0 || Math.abs(add - scaled) > Math.max(0.5, Math.abs(scaled) * 0.1) || (step.cadence ?? 1) > 1) notes.steps++;
      rows.push([n - 1, add & 0xff, 0]);
      remaining -= n;
    }
  });
  if (table.loop !== undefined) rows.push([0xfe, tableAt + startOf[table.loop]! * 3, 0]);
  return rows;
}

/**
 * Filter table rows: `$8X..` sets passband (bits 4 to 6), resonance (low nibble) and the cutoff's top eight bits, and the voices routed
 * (`$80` and the voice mask in the third column); it takes one call. A row `a`, `b` adds `b` x 8 on each of `a` calls and takes one
 * call more to advance; `$FE` jumps.
 */
function filterRows(table: FlatTable<FilterStep>, mask: number, tableAt: number, notes: SwmInstrumentNotes): Rows {
  const rows: Rows = [];
  const startOf: number[] = [];
  let type = 0x10, resonance = 0;
  table.steps.forEach((step, i) => {
    startOf.push(rows.length);
    let remaining = Math.max(1, step.calls);
    if (step.cutoff !== undefined || i === 0) {
      if (step.type !== undefined) type = step.type & 0x70;
      if (step.resonance !== undefined) resonance = step.resonance & 15;
      rows.push([0x80 | type | resonance, Math.max(0, Math.min(255, (step.cutoff ?? 0) >> 3)), 0x80 | (mask & 7)]);
      remaining -= 1;
      while (remaining > 0) { const n = Math.min(128, remaining); rows.push([n - 1, 0, 0]); remaining -= n; }
      return;
    }
    const per = perCall(step) / 8;
    while (remaining > 0) {
      const n = Math.min(128, remaining);
      const scaled = n > 1 ? (per * n) / (n - 1) : 0;
      let add = Math.max(-127, Math.min(127, Math.round(scaled)));
      if (add === 0 && scaled !== 0) add = scaled < 0 ? -1 : 1;
      if (n === 1 && per !== 0 || Math.abs(add - scaled) > Math.max(0.5, Math.abs(scaled) * 0.1) || (step.cadence ?? 1) > 1) notes.steps++;
      rows.push([n - 1, add & 0xff, 0]);
      remaining -= n;
    }
  });
  if (table.loop !== undefined) rows.push([0xfe, tableAt + startOf[table.loop]! * 3, 0]);
  return rows;
}

/**
 * The SWM instrument for a score instrument: waveform, ADSR, the wave, pulse and filter tables of its program, and the first-frame test
 * waveform and hard restart as in the editor's default.
 */
export function swmInstrumentFor(inst: ExportedInstrument, name: string, options: { callRate?: number; notes?: SwmInstrumentNotes; /** Voices that play the instrument (bit 0 is the first track); the filter table routes them. */ mask?: number } = {}): SwmInstrument {
  const notes = options.notes ?? { wave: 0, steps: 0, tablesDropped: 0, jumps: 0 };
  const program = programOf(inst);
  let wave = waveBitsOf(program.waveform);
  if (wave === 0) wave = 0x10;
  if (program.ring) wave |= 4;
  if (program.sync) wave |= 2;
  const wfRows = waveRows(program, notes);
  const vib = swmVibrato(program.vibrato, options.callRate ?? 50, notes);
  const flatPulse = pulseTable(program), flatFilter = filterTable(program);
  const pulseAt = 16 + wfRows.length * 3 + 1;
  let pwRows: Rows = [];
  if (flatPulse) pwRows = pulseRows(program, flatPulse, pulseAt, notes);
  else if (wave & 0x40) pwRows = [[0x80 | ((program.pulseWidth >> 8) & 0x0f), program.pulseWidth & 0xff, 0]];
  if (flatPulse) notes.jumps += flatPulse.droppedJumps;
  const filterAt = pulseAt + pwRows.length * 3 + 1;
  let ftRows: Rows = [];
  if (flatFilter) { ftRows = filterRows(flatFilter, options.mask ?? 1, filterAt, notes); notes.jumps += flatFilter.droppedJumps; }
  // The table pointers and loop targets are single bytes.
  if (filterAt + ftRows.length * 3 + 1 > 255 && ftRows.length) { ftRows = []; notes.tablesDropped++; }
  if (pulseAt + pwRows.length * 3 + 1 > 255 && flatPulse) {
    pwRows = wave & 0x40 ? [[0x80 | ((program.pulseWidth >> 8) & 0x0f), program.pulseWidth & 0xff, 0]] : [];
    notes.tablesDropped++;
  }
  const flat = (rows: Rows): number[] => [...rows.flat(), 0xff];
  const wf = flat(wfRows);
  const pw = pwRows.length ? flat(pwRows) : [0xff];
  const ft = ftRows.length ? flat(ftRows) : [];
  const data = new Uint8Array(16 + wf.length + pw.length + ft.length);
  data.set([0x1a, 0x0f, 0x00, (program.adsr[0] << 4) | program.adsr[1], (program.adsr[2] << 4) | program.adsr[3], vib.control, vib.delay, 0, 1, 0, 16 + wf.length, 16 + wf.length + pw.length, 0, 0, 0, 0x09], 0);
  data.set(wf, 16);
  data.set(pw, 16 + wf.length);
  data.set(ft, 16 + wf.length + pw.length);
  return { name: name.toUpperCase().replace(/[^\x20-\x7e]/g, "?").slice(0, 8), data };
}

/** The row grid: the module's player speed, the calls per row of each tempo segment, and how call positions map to rows. */
interface Grid {
  speed: number;
  segments: Array<{ startCall: number; startRow: number; callsPerRow: number; /** Row lengths of a segment whose beat is not a whole number of calls. */ chain?: number[] }>;
  rowOf: (call: number) => number;
  rows: number;
  /** Row lengths of a tempo program that repeats from the first row (more than one entry when the beat is not a whole number of calls). */
  chain?: number[];
  /** True when the row length is the exact tempo; false for the finest grid that holds every note start. */
  tempoKept: boolean;
}

/** Orderlist command that sets the tempo of its track: `$B0` plus the calls per row, up to `$EF`. */
const ORDER_TEMPO = 0xb0;
const ORDER_TEMPO_MAX = 0x3f;
/** Pattern effect that sets the tempo program of its track. */
const TRACK_TEMPO_PROGRAM = 0x15;
/** Longest tempo program of the format, and the bytes of its tempo table that programs can use beside the main and track tempos. */
const MAX_TEMPO_PROGRAM = 32;
const MAX_TEMPO_TABLE = 128 - 8;

/**
 * The grid of a score with tempo changes: every tempo has rows of a sixteenth note, of a whole number of frames or with a repeating
 * list of row lengths of the exact mean. Undefined when a tempo change, a note start or a note end is more than one call from a row line,
 * or a row is shorter than three frames or longer than an orderlist tempo holds.
 */
function segmentGrid(tempos: Array<{ startCall: number; beatCalls: number }>, times: number[], total: number, speed: number): Grid | undefined {
  interface Part { startCall: number; startRow: number; callsPerRow: number; mean: number; chain?: number[] }
  const parts: Part[] = [];
  const at = (part: Part, row: number): number => speed * Math.round((row * part.mean) / speed);
  const rowIn = (part: Part, call: number): number => {
    const near = Math.round((call - part.startCall) / part.mean);
    return [near, near - 1, near + 1].filter((k) => k >= 0).reduce((best, k) => (Math.abs(at(part, k) - (call - part.startCall)) < Math.abs(at(part, best) - (call - part.startCall)) ? k : best), Math.max(0, near));
  };
  const onRow = (part: Part, call: number): boolean => Math.abs(part.startCall + at(part, rowIn(part, call)) - call) <= 1;
  for (const { startCall, beatCalls } of tempos) {
    if (startCall >= total) break;
    const frames = beatCalls / 4 / speed;
    let list = 1;
    if (Math.abs(Math.round(frames) / frames - 1) > 0.0035) {
      // The shortest list within 0.05 % of the tempo, else the closest one.
      const miss = (d: number): number => Math.abs(Math.round(frames * d) / (frames * d) - 1);
      const lengths = Array.from({ length: MAX_TEMPO_PROGRAM - 1 }, (_, k) => k + 2);
      list = lengths.find((d) => miss(d) <= 0.0005) ?? lengths.reduce((best, d) => (miss(d) < miss(best) ? d : best));
    }
    const mean = (speed * Math.round(frames * list)) / list;
    if (Math.floor(mean / speed) < 3 || Math.ceil(mean / speed) * speed > ORDER_TEMPO_MAX) return undefined;
    const before = parts[parts.length - 1];
    if (before && !onRow(before, startCall)) return undefined;
    const part: Part = { startCall, startRow: before ? before.startRow + rowIn(before, startCall) : 0, callsPerRow: 0, mean };
    const chain = Array.from({ length: list }, (_, k) => at(part, k + 1) - at(part, k));
    part.callsPerRow = chain[0]!;
    if (list > 1) part.chain = chain;
    parts.push(part);
  }
  const partOf = (call: number): Part => parts.reduce((found, part) => (part.startCall <= call ? part : found));
  if (!times.every((t) => onRow(partOf(t), t))) return undefined;
  const lists = new Map(parts.flatMap((part) => (part.chain ? [[part.chain.join(), part.chain.length] as const] : [])));
  if ([...lists.values()].reduce((sum, length) => sum + length, 0) > MAX_TEMPO_TABLE) return undefined;
  const rowOf = (call: number): number => { const part = partOf(call); return part.startRow + rowIn(part, call); };
  return { speed, segments: parts.map(({ startCall, startRow, callsPerRow, chain }) => ({ startCall, startRow, callsPerRow, ...(chain ? { chain } : {}) })), rowOf, rows: Math.max(1, rowOf(total)), tempoKept: true };
}

export function exportSwm(doc: ParsedSidwave, options: SwmExportOptions = {}): SwmExportResult {
  const ev = exportEvents(doc, { ...(options.song === undefined ? {} : { song: options.song }), ...(options.voiceIds ? { voiceIds: options.voiceIds } : {}), ...(options.source ? { source: options.source } : {}) });
  const losses: ExportLoss[] = [];
  const frameRate = ev.mode === "PAL" ? 985_248 / 19_656 : 1_022_727 / 17_095;
  const speed = Math.round(ev.callRate / frameRate);
  if (speed < 1 || speed > 8 || Math.abs(ev.callRate - speed * frameRate) > 1e-6 * frameRate) throw new SwmError(`the score's player speed (${ev.callRate.toFixed(3)} calls per second) is not a whole number of calls per frame from 1 to 8`);
  const pitched = ev.voices.filter((v) => v.kind === "pitched" && v.notes.length > 0);
  const dropped = ev.voices.filter((v) => v.kind === "drums" && v.notes.length > 0);
  if (dropped.length) losses.push(loss(LossCode.NOTES_DRUMS, "lost", `Drum voices (${dropped.map((v) => `v${v.id}`).join(", ")}) are not exported: SID-Wizard drums are instruments, which this export does not build from SIDWave kits.`, { count: dropped.length }));
  const voices = options.voiceIds ? pitched.slice(0, 3) : pitched.filter((v) => v.sid === 0).slice(0, 3);
  const others = pitched.filter((v) => !voices.includes(v));
  if (others.length) losses.push(loss(LossCode.VOICES_DROPPED, "lost", `Voices ${others.map((v) => `v${v.id}`).join(", ")} are not exported: an SWM module has three tracks (one SID).`, { count: others.length }));
  if (voices.length === 0) throw new SwmError("the score has no pitched voice on the first SID to export");

  // Row grid. The module's player speed is the score's. A row of a whole number of calls has the length of a sixteenth note
  // when the beat is a multiple of four calls to 0.35 %; else a tempo program gives the exact mean (below). The
  // tempo is kept when every note start and end is within one score call of that grid; otherwise the grid is the greatest common
  // divisor of the note times, which is exact for the notes and keeps the tempo only when the divisor is large enough.
  const calls = (seconds: number): number => Math.round(seconds * ev.callRate);
  const total0 = calls(ev.durationSeconds);
  const times0: number[] = [total0];
  for (const v of voices) for (const n of v.notes) times0.push(calls(n.on.time), calls(n.off.time));
  const segmentsOf = (): Array<{ startCall: number; callsPerRow: number; bpm: number }> => ev.tempoMap.map((t) => ({
    startCall: calls(t.time), bpm: t.bpm, callsPerRow: Math.round((60 / t.bpm) * ev.callRate / 4),
  }));
  let grid: Grid | undefined;
  const segs = segmentsOf();
  const tooShort = segs.some((x) => x.callsPerRow < 3 * speed || x.callsPerRow > 127);
  const error = Math.max(...segs.map((x) => Math.abs((4 * x.callsPerRow) / ((60 / x.bpm) * ev.callRate) - 1)));
  if (!tooShort && error <= 0.0035 && segs.length === 1) {
    const { callsPerRow } = segs[0]!;
    const rowOf = (call: number): number => Math.round(call / callsPerRow);
    // The tempo is kept only when every note start and end lies within one call of a row line.
    if (times0.every((t) => Math.abs(t - rowOf(t) * callsPerRow) <= 1)) grid = { speed, segments: [{ startCall: 0, startRow: 0, callsPerRow }], rowOf, rows: Math.max(1, rowOf(total0)), tempoKept: true };
  }
  if (segs.length > 1) grid = segmentGrid(ev.tempoMap.map((t) => ({ startCall: calls(t.time), beatCalls: (60 / t.bpm) * ev.callRate })), times0, total0, speed);
  if (!grid) {
    // A repeating list of row lengths (a tempo program) with the exact mean, as for the other trackers; the importer reads the mean.
    const beatCalls = (60 / (ev.tempoMap[0]?.bpm ?? 120)) * ev.callRate;
    const planned = ev.tempoMap.length === 1 ? planRowGrid(ev, times0, { minRow: 3 * speed, maxRow: 127, maxChain: MAX_TEMPO_PROGRAM, frameRate: ev.callRate }) : undefined;
    if (planned && planned.error <= 1 && planned.chain.length > 1 && Math.abs((4 * planned.rowFrames) / beatCalls - 1) <= 0.0035) {
      grid = {
        speed, segments: [{ startCall: 0, startRow: 0, callsPerRow: planned.chain[0]! }], rowOf: planned.rowOf, rows: planned.totalRows, chain: planned.chain, tempoKept: true,
      };
      losses.push(loss(LossCode.TEMPO_QUANTISED, "info", `The beat is not a whole number of rows of whole player calls: the module has a tempo program of ${planned.chain.length} row lengths (${planned.chain.join(", ")} calls) with the mean ${Math.round(planned.rowFrames * 1000) / 1000} calls per row.`, { count: planned.chain.length }));
    }
  }
  if (!grid) {
    let g = 0;
    for (const t of times0) g = gcd(g, t);
    if (g === 0) g = 1;
    let rowCalls = g;
    if (rowCalls > 127) { rowCalls = 127; while (g % rowCalls) rowCalls--; }
    grid = { speed, segments: [{ startCall: 0, startRow: 0, callsPerRow: rowCalls }], rowOf: (c) => Math.round(c / rowCalls), rows: Math.max(1, Math.ceil(total0 / rowCalls)), tempoKept: false };
    if (rowCalls < 2) losses.push(loss(LossCode.ROWS_ONE_CALL, "info", "Rows are one player call long (note starts and ends fall on odd calls): the module is correct but large and uses the fastest tempo."));
    if (ev.tempoMap.length > 1) losses.push(loss(LossCode.TEMPO_FOLDED, "approx", `${ev.tempoMap.length - 1} tempo changes are not exported; the module has one tempo (the beat is not a whole number of rows and the note times do not fit a finer grid).`, { count: ev.tempoMap.length - 1 }));
    losses.push(loss(LossCode.TEMPO_QUANTISED, "approx", "The tempo of the score does not fit a row of a whole number of player calls with every note start on a row line, so the module's rows follow the note times and its tempo differs from the score's."));
  }
  const rowCount = grid.rows;
  const rowOf = grid.rowOf;
  if (grid.tempoKept && grid.segments.length > 1) losses.push(loss(LossCode.TEMPO_QUANTISED, "info", `${grid.segments.length - 1} tempo change(s) are written as tempo commands at the start of a pattern on every track.`, { count: grid.segments.length - 1 }));

  // Instruments.
  const voiceMask = new Map<number, number>();
  voices.forEach((voice, v) => { for (const n of voice.notes) voiceMask.set(n.instrument, (voiceMask.get(n.instrument) ?? 0) | (1 << v)); });
  const instrumentIndex = new Map<number, number>();
  const instruments: SwmInstrument[] = [];
  const instReport: SwmExportResult["report"]["instruments"] = [];
  const unexpressible = new Map<string, LossCode>();
  const notes: SwmInstrumentNotes = { wave: 0, steps: 0, tablesDropped: 0, jumps: 0 };
  for (const v of voices) for (const n of v.notes) {
    if (instrumentIndex.has(n.instrument)) continue;
    const src = ev.instruments.find((i) => i.index === n.instrument);
    if (!src) throw new SwmError(`note refers to unknown instrument ${n.instrument}`);
    if (instruments.length >= SWM_WRITE_MAX_INSTRUMENTS) throw new InterchangeLimitError(`the score uses more than ${SWM_WRITE_MAX_INSTRUMENTS} instruments`);
    const label = src.name ?? `inst ${instruments.length + 1}`;
    const name = label.replace(/^lib:/, "").replace(/_/g, " ");
    const program = programOf(src);
    if (program.arpeggio) unexpressible.set(`${label}: arpeggio`, LossCode.COMMAND_DROPPED);
    if (program.slide && !waveFor(program)?.slide) unexpressible.set(`${label}: slide`, LossCode.SLIDE_DROPPED);
    if (program.filterRoute.filtered && !program.filter) unexpressible.set(`${label}: filter`, LossCode.FILTER_DROPPED);
    instruments.push(swmInstrumentFor(src, name, { callRate: ev.callRate, notes, mask: voiceMask.get(n.instrument) ?? 1 }));
    instrumentIndex.set(n.instrument, instruments.length);
    instReport.push({ number: instruments.length, name: instruments[instruments.length - 1]!.name, scoreInstrument: n.instrument });
  }
  for (const [u, code] of unexpressible) losses.push(loss(code, "lost", `Instrument ${u} is not exported.`));
  if (notes.wave) losses.push(loss(LossCode.WAVETABLE_DROPPED, "approx", `${notes.wave} wavetable step(s) use a register pitch, a hold, a glide or a loop beyond the first 16 table rows, which the instrument's wave table cannot hold; they play the note's pitch or end without the loop.`, { count: notes.wave }));
  if (notes.vibratoApprox) losses.push(loss(LossCode.BEND_APPROXIMATED, "approx", `${notes.vibratoApprox} vibrato(s) are written with the depth and rate rounded to the two nibbles of the instrument (a vibrato in register units is converted at middle C; a fade is not kept; the delay is at most 127 calls).`, { count: notes.vibratoApprox }));
  if (notes.slideApprox) losses.push(loss(LossCode.BEND_APPROXIMATED, "approx", `${notes.slideApprox} slide(s) are written as wave table pitch steps of whole semitones (a slide in register units is written for a note near middle C and held after 24 semitones).`, { count: notes.slideApprox }));
  if (notes.steps) losses.push(loss(LossCode.PULSE_MODULATION, "approx", `${notes.steps} pulse or filter step(s) are rounded: an add per call is a whole number of register units (pulse) or of eight cutoff units (filter), a cadence is averaged, and a held value takes the table rows of the player.`, { count: notes.steps }));
  if (notes.tablesDropped) losses.push(loss(LossCode.PULSE_MODULATION, "lost", `${notes.tablesDropped} pulse or filter table(s) do not fit the 255 bytes an instrument can address and are not exported.`, { count: notes.tablesDropped }));
  if (notes.jumps) losses.push(loss(LossCode.PULSE_MODULATION, "lost", `${notes.jumps} jump step(s) inside a pulse or filter table are not exported; only a jump at the end (a loop) is.`, { count: notes.jumps }));

  // Rows per track.
  const trackRows: SwmRow[][] = [0, 1, 2].map(() => Array.from({ length: rowCount }, () => ({ note: 0 })));
  const trackReport: SwmExportResult["report"]["tracks"] = [];
  let folded = 0, effectsLost = 0, collided = 0;
  voices.forEach((v, t) => {
    const rows = trackRows[t]!;
    const sorted = [...v.notes].sort((a, b) => a.on.time - b.on.time);
    sorted.forEach((n, k) => {
      const on = rowOf(calls(n.on.time)), off = rowOf(calls(n.off.time));
      let pitch = n.pitch;
      while (pitch < 12) { pitch += 12; folded++; }
      while (pitch > 106) { pitch -= 12; folded++; }
      if (n.effects && (n.effects.bend || n.effects.chord || n.effects.legato || n.effects.gateOffSeconds !== undefined)) effectsLost++;
      if (on < rowCount) {
        if (rows[on]!.note !== 0) { collided++; return; }
        rows[on] = { note: pitch - 11, inst: instrumentIndex.get(n.instrument)! };
      }
      const next = sorted[k + 1] ? rowOf(calls(sorted[k + 1]!.on.time)) : Infinity;
      if (off < next && off < rowCount && off > on && rows[off]!.note === 0) rows[off] = { note: SWM_NOTEFX.gateOff };
    });
    trackReport.push({ voice: v.index + 1, id: v.id, notes: v.notes.length });
  });
  // A tempo program: the effect "use tempo program" ($12) with program 1 on the first row of the first track sets it for every track.
  if (grid.chain) { const row = trackRows[0]![0]!; trackRows[0]![0] = { note: row.note, inst: row.inst ?? 0, fx: 0x12, value: 1 }; }
  if (collided) losses.push(loss(LossCode.NOTES_POLYPHONY, "lost", `${collided} notes dropped because they sound together on one row of a track.`, { count: collided }));
  if (folded) losses.push(loss(LossCode.PITCH_OCTAVE, "approx", `${folded} notes lie outside the SID-Wizard range C-0 to A#7 (MIDI 12 to 106) and were moved by octaves.`, { count: folded }));
  if (effectsLost) losses.push(loss(LossCode.GLIDE_DROPPED, "lost", `${effectsLost} notes carry bends, chord arpeggios, legato or an early gate-off that SID-Wizard rows of this export do not express.`, { count: effectsLost }));
  // Each part of what the module cannot hold is reported only when the score uses it.
  const velocities = new Set(voices.flatMap((v) => v.notes.map((n) => n.velocity))).size;
  if (velocities > 1) losses.push(loss(LossCode.EXPRESSION_DROPPED, "approx", `Note velocities (${velocities} distinct values) are not exported; the module plays at full volume.`));
  const copies = doc.voices.filter((v) => (v as { echo?: unknown; unison?: unknown; follow?: unknown }).echo || (v as { unison?: unknown }).unison || (v as { follow?: unknown }).follow).length;
  if (copies) losses.push(loss(LossCode.VOICES_COPIES, "lost", `${copies} voices are echo, unison or follow copies of another voice; the copies are not exported.`, { count: copies }));
  if (doc.swing) losses.push(loss(LossCode.SWING_DROPPED, "approx", "Swing is not exported."));
  if (doc.sids.some((sid) => sid.filter) || doc.song.global_fx.filter_env || doc.globalTable) losses.push(loss(LossCode.FILTER_DROPPED, "lost", "The SID filter settings of the score are not exported."));

  // Patterns and orderlists.
  const P = options.patternRows ?? 32;
  if (![16, 32, 64].includes(P)) throw new RangeError("patternRows must be 16, 32 or 64");
  // A tempo change stands in the orderlist before a pattern, so a pattern starts at every tempo change. The patterns of a score with one
  // tempo have one length.
  const changes = grid.segments.length > 1 ? grid.segments : [];
  const cutsOf = (chained: number): number[] => {
    const all: Array<{ startRow: number; chain?: number[] }> = changes.length ? changes : [{ startRow: 0 }];
    return all.flatMap((segment, i) => {
      const end = all[i + 1]?.startRow ?? rowCount, step = segment.chain ? Math.min(P, chained) : P;
      return Array.from({ length: Math.max(0, Math.ceil((end - segment.startRow) / step)) }, (_, k) => segment.startRow + k * step);
    });
  };
  // A SIDWave section holds up to 16 row lengths, so the patterns under a tempo program have 16 rows if the orderlist holds them.
  const short = cutsOf(16);
  const cuts = short.length + changes.length <= 124 ? short : cutsOf(P);
  const chunks = cuts.length;
  const programs: number[][] = grid.chain ? [grid.chain] : [];
  const programNumber = (chain: number[]): number => {
    let n = programs.findIndex((p) => p.join() === chain.join());
    if (n < 0) n = programs.push(chain) - 1;
    return n + 1;
  };
  if (chunks + changes.length > 124) throw new InterchangeLimitError(`the song needs ${chunks} patterns${changes.length ? ` and ${changes.length} tempo commands` : ""} per track; an SWM orderlist holds 124. Use patternRows 64 or a shorter score`);
  const patterns: SwmPattern[] = [];
  const byKey = new Map<string, number>();
  const sequences: Uint8Array[] = [];
  // A track without a voice plays empty patterns: the player reads a pattern even when an orderlist starts with the end mark, and
  // then plays whatever lies in memory, including tempo effects that change every track.
  for (let t = 0; t < 3; t++) {
    const order: number[] = [];
    for (let c = 0; c < chunks; c++) {
      const from = cuts[c]!, to = changes.length ? cuts[c + 1] ?? rowCount : from + P;
      const rows = trackRows[t]!.slice(from, to);
      while (rows.length < to - from) rows.push({ note: 0 });
      const change = changes.find((segment) => segment.startRow === from);
      if (change?.chain) rows[0] = { note: rows[0]!.note, inst: rows[0]!.inst ?? 0, fx: TRACK_TEMPO_PROGRAM, value: programNumber(change.chain) };
      else if (change) order.push(ORDER_TEMPO + change.callsPerRow);
      const key = JSON.stringify(rows);
      let n = byKey.get(key);
      if (n === undefined) {
        if (patterns.length >= SWM_WRITE_MAX_PATTERNS) throw new InterchangeLimitError(`the song needs more than ${SWM_WRITE_MAX_PATTERNS} distinct patterns`);
        patterns.push({ length: rows.length, rows });
        n = patterns.length;
        byKey.set(key, n);
      }
      order.push(n);
    }
    order.push(0xff, 0x00);
    sequences.push(Uint8Array.from(order));
  }
  const header = doc.song.title ? `${(ev.author ?? "").slice(0, 16)}:${ev.title.slice(0, 22)}` : ev.author ?? "";
  const rowCalls = grid.segments[0]!.callsPerRow;
  const module: SwmModule = {
    kind: "swm", loadAddress: 0x3333, speed: grid.speed, defaultPatternLength: P, driver: 0, tuning: 0, author: header.slice(0, 40),
    sequences, patterns, instruments, chordTable: Uint8Array.of(0x00, 0x7f), tempoTable: Uint8Array.from(programs.flatMap((chain) => chain.map((c, i) => (i === chain.length - 1 ? c | 0x80 : c)))),
    subtuneTempos: [[rowCalls | 0x80, rowCalls | 0x80]], header: defaultSwmHeader(),
  };
  const bytes = writeSwm(module);
  return { bytes, report: { speed: grid.speed, callsPerRow: rowCalls, rows: rowCount, patterns: patterns.length, instruments: instReport, tracks: trackReport, tempo: grid.segments.map((s) => ({ row: s.startRow, callsPerRow: s.callsPerRow })), losses: uniqueLosses(losses) } };
}

/** Writes one score instrument as an `.swi` file. */
export function exportSwi(doc: ParsedSidwave, which: string | number, options: { song?: number } = {}): { bytes: Uint8Array; losses: string[] } {
  const ev = exportEvents(doc, { ...(options.song === undefined ? {} : { song: options.song }) });
  const src = ev.instruments.find((i) => (typeof which === "number" ? i.index === which : i.name === which || i.name === `lib:${which}`));
  if (!src) throw new SwmError(`the score has no instrument "${which}"; instruments used by notes: ${ev.instruments.map((i) => i.name ?? `#${i.index}`).join(", ") || "none"}`);
  const losses: string[] = [];
  const program = programOf(src);
  if (program.arpeggio) losses.push("arpeggio"); if (program.slide && !waveFor(program)?.slide) losses.push("slide");
  if (program.filterRoute.filtered && !program.filter) losses.push("filter");
  return { bytes: writeSwi(swmInstrumentFor(src, (src.name ?? "inst").replace(/^lib:/, "").replace(/_/g, " "))), losses: losses.map((l) => `${l} is not exported`) };
}
