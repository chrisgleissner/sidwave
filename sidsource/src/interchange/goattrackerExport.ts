// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDSource Player Exception.
// GoatTracker export: the first three voices of a score as a GTS5 song file (GoatTracker 2.77, gt2reloc). Instruments
// are built from the instrument programs (program/model.ts): wave, pulse and filter tables, speed-table vibrato, gate
// timer and first-frame waveform. The row lengths follow the score's own call times, so the beat is kept.
//
// The player behaviour this file relies on is that of player.s in GoatTracker 2.77 (GPL-2.0-or-later; only facts are
// used): a row of tempo value T lasts T calls; a note is fetched `gatetimer` calls before the row starts, when the gate
// is cleared and the global hard-restart ADSR is written; the row's first call (tick 0) loads the instrument and writes
// the first-frame waveform; the wavetable runs from the next call on, one row per call; a delay row `0x01-0x0F` waits
// that many calls before it applies its note column; a command F on a row sets the tempo from that row on.

import { setLosses, trackerLosses, unheldLosses, writesLevels } from "./unheld.js";
import type { SidSourceSetFields } from "../sidsource.js";
import type { ParsedSidSource } from "../sidsource.js";
import { sidSourceFrameRate } from "../sidSourceCompiler.js";
import { exportEvents, type EventExportOptions, type ExportedInstrument, type ExportedNote, type ExportedScore } from "./events.js";
import { GT, writeGoatTracker, type GtInstrument } from "./goattracker.js";
import { InterchangeLimitError } from "./errors.js";
import { firstFrameProgram, waveSteps } from "./exportPrograms.js";
import { trackerVoices } from "./trackerVoices.js";
import { LossCode, loss, type LossSeverity, type TypedLoss } from "./loss.js";
import { isJump, waveformBits, type FilterStep, type InstrumentProgram, type PulseStep, type TableProgram, type WaveStep } from "./program/index.js";

export interface GoatTrackerExportResult {
  bytes: Uint8Array;
  /** The most common row length in player calls (GoatTracker tempo value). */
  ticksPerRow: number;
  /** Mean row length in seconds (the row grid of the export). */
  rowSeconds: number;
  /**
   * The row grid and how GoatTracker plays it: `rowsPerBeat` rows per beat; row lengths in calls from `min` to `max`;
   * `funk` when the lengths alternate between two values (one funk-tempo command); `commands` tempo commands written;
   * `bpm` the mean tempo as GoatTracker plays it.
   */
  tempo: { rowsPerBeat: number; min: number; max: number; mean: number; funk: boolean; commands: number; bpm: number };
  /**
   * Player calls per video frame. GoatTracker keeps the speed multiplier outside the song file: play the file with
   * `goattrk2 -S<n>` or `gt2reloc -S<n>` and import it with `--speed <n>`.
   */
  multiplier: number;
  /**
   * The hard-restart ADSR of the song as `$ADSR` (attack, decay, sustain, release nibbles). GoatTracker stores one value
   * for all instruments outside the song file: pass it as `-A<value>` (hex) to goattrk2 and gt2reloc.
   */
  hardRestartAdsr: number;
  /** Largest distance, in player calls, between a note start or end and its row. */
  maxTimingErrorCalls: number;
  rows: number;
  patterns: number;
  instruments: number;
  voices: number;
  losses: Array<string | TypedLoss>;
  warnings: string[];
}

/** GoatTracker's default hard-restart ADSR (`-A0F00`). */
export const GT_DEFAULT_HARD_RESTART_ADSR = 0x0f00;
/** Rows per beat in order of preference: 4 first, because the importer assumes it when the tempo allows. */
const ROWS_PER_BEAT = [4, 1, 2, 3, 6, 8, 12, 16, 24, 32];
/** Shortest and longest row a tempo command can set (values 0-2 select funk tempo). */
const MIN_ROW = 3, MAX_ROW = 127;
/** Upper bound of the packed bytes of one pattern (the relocator allows 256). */
const MAX_PACKED = 250;
const CLOCK = { PAL: 985248, NTSC: 1022727 } as const;

type Row = [number, number];
type LossSink = (code: (typeof LossCode)[keyof typeof LossCode], severity: LossSeverity, detail: string) => void;

/** One GoatTracker table (255 rows of left and right bytes); identical row programs are stored once. */
class Table {
  readonly l = new Uint8Array(GT.MAX_TABLELEN);
  readonly r = new Uint8Array(GT.MAX_TABLELEN);
  length = 0;
  private readonly seen = new Map<string, number>();
  constructor(private readonly name: string) {}
  /**
   * Adds a program and returns the 1-based position of its first row. A jump row (left 0xFF) names its target as the
   * 1-based row of the same program, or 0 to stop.
   */
  /** True when the program is stored already or fits the free rows. */
  fits(rows: Row[]): boolean {
    return this.seen.has(rows.map(([a, b]) => `${a},${b}`).join(" ")) || this.length + rows.length <= GT.MAX_TABLELEN;
  }
  add(rows: Row[]): number {
    const key = rows.map(([a, b]) => `${a},${b}`).join(" ");
    const known = this.seen.get(key);
    if (known !== undefined) return known;
    if (this.length + rows.length > GT.MAX_TABLELEN) throw new InterchangeLimitError(`the ${this.name} tables of the instruments do not fit the ${GT.MAX_TABLELEN} entries of a GoatTracker table`);
    const start = this.length + 1;
    for (const [a, b] of rows) {
      this.l[this.length] = a;
      this.r[this.length] = a === 0xff && b ? b + start - 1 : b;
      this.length++;
    }
    this.seen.set(key, start);
    return start;
  }
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
/** Rounds halves away from zero, so a rising and a falling modulation of the same size stay symmetric. */
const roundAway = (v: number): number => Math.sign(v) * Math.round(Math.abs(v));
const hz = (midi: number): number => 440 * 2 ** ((midi - 69) / 12);
const midiOfHz = (f: number): number => 69 + 12 * Math.log2(f / 440);

/** Time rows of at most `max` calls each for a duration (pulse and filter modulation steps hold 1..127 calls). */
function timed(calls: number, max: number): number[] {
  const out: number[] = [];
  for (let left = calls; left > 0; left -= max) out.push(Math.min(max, left));
  return out;
}

/** Jump target of a table: the 1-based row of `step`, or 0. */
function finish(rows: Row[], starts: number[], table: TableProgram<unknown>, jumps: Array<[number, number]>): Row[] {
  for (const [row, step] of jumps) rows[row]![1] = starts[step]! + 1;
  const last = table.steps[table.steps.length - 1];
  if (!(last !== undefined && isJump(last))) rows.push([0xff, table.loop === undefined ? 0 : starts[table.loop]! + 1]);
  return rows;
}

/** The wave program with the slide of the instrument added to its pitch steps; undefined when a step has no pitch the slide can be added to. */
function slidingWave(p: InstrumentProgram): TableProgram<WaveStep> | undefined {
  const flat = waveSteps(p);
  if (!flat?.slide || flat.approximated > 0 || !p.wave?.reset || p.wave.start || p.wave.steps.slice(0, -1).some(isJump)) return undefined;
  return {
    steps: flat.steps.map(({ offset, absolute, ...step }): WaveStep => ({ ...step, ...(absolute !== undefined ? { pitch: { abs: absolute } } : offset ? { pitch: { rel: offset } } : {}) })),
    ...(flat.loop === undefined ? {} : { loop: flat.loop }), reset: true,
  };
}

/**
 * The wavetable rows of a program. `starts[i]` is the row of step i. `speed` stores a 16-bit value in the speed table; a slide in register
 * units is a wavetable command (portamento up or down) that repeats on every call after the steps of the table.
 */
function waveRows(p: InstrumentProgram, lose: LossSink, mode: "PAL" | "NTSC", speed: (value: number) => number): { rows: Row[]; start: number } {
  let table: TableProgram<WaveStep>;
  let slide: Row | undefined;
  const commandOf = (add: number): Row => [add > 0 ? 0xf0 | GT.CMD_PORTAUP : 0xf0 | GT.CMD_PORTADOWN, speed(Math.min(0x7fff, Math.abs(Math.round(add))))];
  if (p.wave) {
    table = p.wave;
    const final = p.wave.steps[p.wave.steps.length - 1];
    if (p.slide?.kind === "register" && p.slide.add !== 0 && p.wave.loop === undefined && !(final && isJump(final))) {
      slide = commandOf(p.slide.add);
      lose(LossCode.SLIDE_APPROXIMATED, "approx", "An instrument slide in frequency register units starts after the wavetable steps of the instrument, because a GoatTracker wavetable does one thing per call.");
    } else if (p.slide) {
      const merged = slidingWave(p);
      if (merged) { table = merged; lose(LossCode.SLIDE_APPROXIMATED, "approx", "An instrument slide is exported as wavetable steps of whole semitones, one per call."); }
      else lose(LossCode.SLIDE_DROPPED, "lost", "An instrument slide together with a wavetable whose steps cannot be combined with it (jumps, register pitches, glides or no restart at the note) is not exported.");
    }
  } else if (p.arpeggio && p.arpeggio.offsets.length > 1) {
    const calls = p.arpeggio.callsPerStep;
    table = { steps: p.arpeggio.offsets.map((rel) => ({ gate: true, pitch: { rel }, calls })), loop: 0, reset: true };
  } else if (p.slide?.kind === "semitone") {
    // The note starts `semitones` below its pitch and glides to it: per-call semitone steps, then the played note.
    table = { steps: [{ gate: true, pitch: { rel: -p.slide.semitones }, slideTo: { rel: 0 }, calls: Math.max(1, p.slide.calls) }, { gate: true, pitch: { rel: 0 }, calls: 1 }], reset: true };
    lose(LossCode.SLIDE_APPROXIMATED, "approx", "An instrument slide is exported as wavetable steps of whole semitones, one per call.");
  } else {
    if (p.slide && p.slide.add !== 0) slide = commandOf(p.slide.add);
    table = { steps: [{ gate: true, calls: 1 }], reset: true };
  }
  if (!table.reset) lose(LossCode.WAVETABLE_APPROXIMATED, "approx", "GoatTracker restarts the tables of an instrument at every note; a table that keeps running across notes (reset: false) restarts.");
  const rows: Row[] = [];
  const starts: number[] = [];
  const jumps: Array<[number, number]> = [];
  let atNote = false;
  const note = (pitch: WaveStep["pitch"], first: boolean): number => {
    if (pitch === undefined) { const byte = first || !atNote ? 0x00 : 0x80; atNote = true; return byte; }
    if (pitch === "hold") return 0x80;
    if ("rel" in pitch) {
      const rel = clamp(pitch.rel, -32, 95);
      if (rel !== pitch.rel) lose(LossCode.WAVETABLE_APPROXIMATED, "approx", "A wavetable offset outside -32..+95 semitones is limited to that range.");
      atNote = rel === 0;
      return (rel + 128) & 0x7f;
    }
    atNote = false;
    let abs: number;
    if ("abs" in pitch) abs = pitch.abs;
    else {
      abs = Math.round(midiOfHz(Math.max(1, pitch.reg) * CLOCK[mode] / 16777216));
      lose(LossCode.WAVETABLE_APPROXIMATED, "approx", "A wavetable step with an exact frequency register value (reg) plays the nearest note.");
    }
    const n = clamp(abs - 12, 1, 95);
    if (n !== abs - 12) lose(LossCode.WAVETABLE_APPROXIMATED, "approx", "An absolute wavetable note outside C#0..B-7 is limited to that range.");
    return 0x80 | n;
  };
  for (const [index, step] of table.steps.entries()) {
    starts.push(rows.length);
    if (isJump(step)) { jumps.push([rows.length, step.jump]); rows.push([0xff, 0]); continue; }
    let byte = (waveformBits(step.waveform ?? p.waveform) ?? 0x40) | (step.gate ? 0x01 : 0) | ((step.sync ?? p.sync) ? 0x02 : 0) | ((step.ring ?? p.ring) ? 0x04 : 0) | (step.test ? 0x08 : 0);
    if (byte >= 0xe0) {
      byte &= ~0x20;
      lose(LossCode.WAVETABLE_APPROXIMATED, "approx", "Noise combined with saw and pulse has no GoatTracker wavetable value; the saw bit is left out.");
    }
    const left = byte < 0x10 ? 0xe0 | byte : byte;
    if (step.slideTo) {
      // GoatTracker has no glide in the wavetable: one row per call at the nearest semitone of the linear glide.
      const relative = !(step.pitch && typeof step.pitch === "object" && "abs" in step.pitch && "abs" in step.slideTo);
      const pitchOf = (x: WaveStep["pitch"] | WaveStep["slideTo"]): number =>
        x === undefined || x === "hold" ? 60 : "rel" in x ? 60 + x.rel : "abs" in x ? x.abs : 60;
      const from = hz(pitchOf(step.pitch)), to = hz(pitchOf(step.slideTo));
      for (let c = 0; c < step.calls; c++) {
        const m = Math.round(midiOfHz(from + (to - from) * (step.calls === 1 ? 1 : c / (step.calls - 1))));
        rows.push([left, note(relative ? { rel: m - 60 } : { abs: m }, rows.length === 0)]);
      }
      lose(LossCode.WAVETABLE_APPROXIMATED, "approx", "A wavetable glide (slide_to) is exported as one row per call at the nearest semitone.");
      continue;
    }
    rows.push([left, note(step.pitch, index === 0)]);
    for (const d of timed(step.calls - 1, 16)) rows.push([d - 1, 0x80]);
  }
  const start = table.start ? starts[table.start] ?? 0 : 0;
  if (slide) { rows.push(slide, [0xff, rows.length + 1]); return { rows, start }; }
  return { rows: finish(rows, starts, table, jumps), start };
}

/** Pulse table rows: `set` with a hold, modulation steps of at most 127 calls, then a jump or stop. */
function pulseRows(p: InstrumentProgram, lose: LossSink): Row[] | undefined {
  const set = (value: number): Row => { const v = clamp(Math.round(value), 0, 4095); return [0x80 | (v >> 8), v & 0xff]; };
  const add = (rows: Row[], calls: number, speed: number) => { for (const t of timed(calls, 127)) rows.push([t, speed & 0xff]); };
  const speedOf = (perCall: number): number => {
    const s = clamp(roundAway(perCall), -128, 127);
    if (s !== perCall) lose(LossCode.PULSE_APPROXIMATED, "approx", "A pulse modulation speed that is not a whole number of register units per call, or beyond ±127, is rounded or limited.");
    return s;
  };
  if (p.pulse) {
    const rows: Row[] = [];
    const starts: number[] = [];
    const jumps: Array<[number, number]> = [];
    const table = p.pulse;
    if (!table.reset) lose(LossCode.PULSE_APPROXIMATED, "approx", "GoatTracker restarts the pulse table at every note; a table that keeps running across notes (reset: false) restarts.");
    if (table.wrap) lose(LossCode.PULSE_APPROXIMATED, "approx", "GoatTracker pulse modulation wraps at the 16-bit pulse value; a SIDSource wrap of the 12-bit value can differ.");
    for (const [index, step] of table.steps.entries()) {
      if (isJump(step)) { starts.push(rows.length); jumps.push([rows.length, step.jump]); rows.push([0xff, 0]); continue; }
      const s = step as PulseStep;
      if (s.set !== undefined) {
        starts.push(rows.length);
        rows.push(set(s.set));
        add(rows, s.calls - 1, 0);
      } else {
        // The first modulation step starts from the instrument's pulse width, set by a row before it. A loop or jump
        // to this step names the row after that set row, so the width is not reset on every pass.
        const setsWidth = index === 0 && !table.continue;
        if (setsWidth) rows.push(set(p.pulseWidth));
        starts.push(rows.length);
        add(rows, s.calls - (setsWidth ? 1 : 0), speedOf((s.add ?? 0) / (s.cadence ?? 1)));
      }
    }
    return finish(rows, starts, table, jumps);
  }
  if (p.pwmSweep) {
    const { step, min, max } = p.pwmSweep;
    const speed = speedOf(step);
    const per = Math.max(1, Math.abs(speed));
    const rows: Row[] = [set(p.pulseWidth)];
    add(rows, Math.max(1, Math.round((max - p.pulseWidth) / per)), speed);
    const down = rows.length;
    add(rows, Math.max(1, Math.round((max - min) / per)), -speed);
    add(rows, Math.max(1, Math.round((max - min) / per)), speed);
    rows.push([0xff, down + 1]);
    return rows;
  }
  const bits = waveformBits(p.waveform) ?? 0;
  const pulseSteps = p.wave?.steps.some((s) => !isJump(s) && ((waveformBits(s.waveform ?? p.waveform) ?? 0) & 0x40)) ?? false;
  if (!(bits & 0x40) && !pulseSteps) return undefined;
  return [set(p.pulseWidth), [0xff, 0]];
}

/** Filter table rows: parameters (type, resonance, routing) and cutoff in one call, holds and modulation steps. */
function filterRows(table: TableProgram<FilterStep>, baseMask: number, lose: LossSink): Row[] {
  const rows: Row[] = [];
  const starts: number[] = [];
  const jumps: Array<[number, number]> = [];
  let type = 0x10, resonance = 0, route = baseMask;
  let first = true;
  // A step that a loop or jump returns to starts with its own parameter row: the type, resonance and routing may
  // have been changed by the steps after it.
  const targets = new Set<number>([...(table.loop === undefined ? [] : [table.loop]), ...table.steps.flatMap((s) => (isJump(s) ? [s.jump] : []))]);
  if (!table.reset) lose(LossCode.FILTER_APPROXIMATED, "approx", "GoatTracker restarts the filter table at every note of the instrument; a table that keeps running across notes (reset: false) restarts.");
  for (const [stepIndex, step] of table.steps.entries()) {
    starts.push(rows.length);
    if (isJump(step)) { jumps.push([rows.length, step.jump]); rows.push([0xff, 0]); continue; }
    if (step.voice3Off) lose(LossCode.FILTER_APPROXIMATED, "approx", "A filter step that mutes voice 3 (voice3_off) has no GoatTracker filter-table form; voice 3 keeps playing.");
    const changed = first || targets.has(stepIndex) || (step.type !== undefined && step.type !== type) || (step.resonance !== undefined && step.resonance !== resonance) || (step.route !== undefined && step.route !== route);
    type = step.type ?? type; resonance = step.resonance ?? resonance; route = step.route ?? route;
    let calls = step.calls;
    if (changed) rows.push([0x80 | (type & 0x70), ((resonance & 0x0f) << 4) | (route & 0x0f)]);
    if (step.cutoff !== undefined) {
      if (step.cutoff & 7) lose(LossCode.FILTER_APPROXIMATED, "approx", "GoatTracker sets the cutoff in steps of 8 register units (the high byte); cutoffs in between are rounded down.");
      rows.push([0x00, clamp(step.cutoff >> 3, 0, 255)]);
      calls -= 1;
      for (const t of timed(calls, 127)) rows.push([t, 0]);
    } else {
      // A parameter row takes no player call of its own: the modulation row after it runs in the same call (measured
      // with gt2reloc: the cutoff of the timbre fixture agrees with the compiled score at 0.92 with this timing, 0.66 with
      // one call for the parameter row).
      const perCall = (step.add ?? 0) / (step.cadence ?? 1) / 8;
      const speed = clamp(roundAway(perCall), -128, 127);
      if (speed !== perCall) lose(LossCode.FILTER_APPROXIMATED, "approx", "GoatTracker moves the cutoff in steps of 8 register units per call; a filter modulation speed in between is rounded.");
      for (const t of timed(calls, 127)) rows.push([t, speed & 0xff]);
    }
    first = false;
  }
  return finish(rows, starts, table, jumps);
}

/**
 * Speed-table vibrato of a program: `[left, right]` and the delay in calls. A semitone vibrato uses the
 * note-independent form (left bit 7 set): the pitch moves by one semitone >> right per call, and turns every
 * left/2 + 1 calls, so the swing is (left/2 + 1) / 2^right semitones and the rate callRate / (4 x (left/2 + 1)).
 */
export function gtVibrato(vibrato: NonNullable<InstrumentProgram["vibrato"]>, callRate: number): { entry: Row; depth: number; rateHz: number } {
  if (vibrato.kind === "register") {
    const half = clamp(vibrato.quarterCalls, 1, 64);
    const step = clamp(Math.round(vibrato.depth / half), 1, 255);
    return { entry: [2 * (half - 1), step], depth: step * half, rateHz: callRate / (4 * half) };
  }
  let best = { cost: Infinity, half: 1, shift: 0 };
  for (let half = 1; half <= 64; half++) {
    for (let shift = 0; shift <= 7; shift++) {
      const cost = Math.abs(Math.log(callRate / (4 * half) / vibrato.rateHz)) + Math.abs(Math.log(half / 2 ** shift / vibrato.depth));
      if (cost < best.cost) best = { cost, half, shift };
    }
  }
  return { entry: [0x80 | (2 * (best.half - 1)), best.shift], depth: best.half / 2 ** best.shift, rateHz: callRate / (4 * best.half) };
}

/** Rows per beat, row start calls and the largest onset error of a row grid; undefined when a row is outside 3..127 calls. */
function rowGrid(score: ExportedScore, rowsPerBeat: number, callAt: (tick: number) => number): { starts: number[]; rowTicks: number } | undefined {
  const rowTicks = score.ppq / rowsPerBeat;
  if (!Number.isInteger(rowTicks)) return undefined;
  const rows = Math.max(1, Math.ceil(score.totalTicks / rowTicks));
  const starts: number[] = [];
  for (let k = 0; k <= rows; k++) starts.push(callAt(k * rowTicks));
  for (let k = 0; k < rows; k++) { const len = starts[k + 1]! - starts[k]!; if (len < MIN_ROW || len > MAX_ROW) return undefined; }
  return { starts, rowTicks };
}

/** The program of an instrument without one (the export reports this); built from the summary fields. */
function fallbackProgram(inst: ExportedInstrument | undefined, multiplier: number): InstrumentProgram {
  return {
    adsr: inst?.adsr ?? [0, 9, 10, 4], hardRestart: { calls: 2 * multiplier, adsr: [0, 0, 0, 0], test: false }, waveform: inst?.waveform ?? "pulse",
    pulseWidth: inst?.pulseWidth ?? 2048, filterRoute: { filtered: inst?.filterRouted ?? false }, ring: inst?.ring ?? false, sync: inst?.sync ?? false,
    ...(inst?.arpeggio ? { arpeggio: inst.arpeggio } : {}),
  };
}

/** Exports one song of a score as GTS5. See doc/interchange.md for the mapping and losses. */
export function exportGoatTracker(doc: ParsedSidSource, options: EventExportOptions = {}): GoatTrackerExportResult {
  // When the wave tables of all instruments do not fit the 255 rows, the instruments with the longest wavetables are
  // simplified first (limit on the rows of one wavetable), then more of them, until the song fits.
  for (const waveRowLimit of [Infinity, 64, 32, 16, 8, 4, 0]) {
    try { return exportGoatTrackerWith(doc, options, waveRowLimit); } catch (error) {
      if (!(error instanceof InterchangeLimitError) || !/wave tables/.test(error.message) || waveRowLimit === 0) throw error;
    }
  }
  throw new InterchangeLimitError("unreachable");
}

function exportGoatTrackerWith(doc: ParsedSidSource, options: EventExportOptions, waveRowLimit: number): GoatTrackerExportResult {
  const score = exportEvents(doc, options);
  // The event export describes what its note stream leaves out; this exporter writes filter and pulse tables, vibrato
  // and wavetables itself and reports its own losses for them.
  const losses: Array<string | TypedLoss> = [...trackerLosses(score.losses), ...unheldLosses(doc, "goattracker", score)];
  const typed = new Map<string, TypedLoss>();
  const lose: LossSink = (code, severity, detail) => { if (!typed.has(detail)) typed.set(detail, loss(code, severity, detail)); };
  const warnings: string[] = [];
  const fps = sidSourceFrameRate(score.mode);
  const callRate = score.callRate;
  const multiplier = Math.max(1, Math.round(callRate / fps));
  if (multiplier > 1) lose(LossCode.TIMING_MULTISPEED, "info", `The score calls its player ${multiplier} times per frame; a GoatTracker song file has no speed multiplier, so play it with goattrk2 -S${multiplier} or gt2reloc -S${multiplier} and import it with --speed ${multiplier}.`);
  const { voices, slots, channels, losses: voiceLosses } = trackerVoices(score.voices, { chosen: options.voiceIds !== undefined, capacity: 6, mono: "a mono song has three channels." });
  losses.push(...voiceLosses);
  if (voices.length === 0) throw new RangeError("the score has no voice to export");
  if (channels === 6) warnings.push("The song has six channels: open it with GoatTracker Stereo or GTUltra, or export at most three voices for GoatTracker 2.");

  // Calls of ticks: the note times of the score are exact calls; other ticks follow the tempo map.
  const callOf = (seconds: number): number => Math.round(seconds * callRate);
  const known = new Map<number, number>();
  for (const v of score.voices) for (const n of v.notes) { known.set(n.on.tick, callOf(n.on.time)); known.set(n.off.tick, callOf(n.off.time)); if (n.release) known.set(n.release.tick, callOf(n.release.time)); }
  const secondsAt = (tick: number): number => {
    let e = score.tempoMap[0] ?? { tick: 0, time: 0, bpm: 120 };
    for (const x of score.tempoMap) if (x.tick <= tick) e = x;
    return e.time + ((tick - e.tick) / score.ppq) * (60 / e.bpm);
  };
  const callAt = (tick: number): number => known.get(tick) ?? callOf(secondsAt(tick));
  const onTicks: number[] = [], offTicks: number[] = [];
  for (const v of voices) for (const n of v.notes) { onTicks.push(n.on.tick); offTicks.push(n.off.tick); }

  // Row grid: 4 rows per beat when every note start and end is on a row, else the first of ROWS_PER_BEAT that is, then
  // the first on which every note start is, then the first on which every note start and end is within one call of a
  // row start (notes the compiler moved to whole frames).
  let grid: { starts: number[]; rowTicks: number } | undefined;
  let rowsPerBeat = 4;
  const noteCalls = voices.flatMap((v) => v.notes.flatMap((n) => [callOf(n.on.time), callOf(n.off.time)]));
  const near = (starts: number[]) => noteCalls.every((c) => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid]! <= c) lo = mid; else hi = mid - 1; }
    return c - starts[lo]! <= 1 || (lo + 1 < starts.length && starts[lo + 1]! - c <= 1);
  });
  for (const pass of [[...onTicks, ...offTicks], onTicks, undefined]) {
    for (const r of ROWS_PER_BEAT) {
      if (grid) break;
      if (!Number.isInteger(score.ppq / r) || (pass && !pass.every((t) => t % (score.ppq / r) === 0))) continue;
      const g = rowGrid(score, r, callAt);
      if (g && (pass || near(g.starts))) {
        grid = g; rowsPerBeat = r;
        if (!pass) lose(LossCode.TIMING_ROW_GRID, "approx", `Some note starts or ends are not on a row of ${r} rows per beat; they move by up to one call.`);
      }
    }
  }
  if (!grid) {
    // Without a beat grid (a traced or reconstructed score, or a tempo outside the row lengths), rows of a constant
    // length: the longest from 12 down to 3 calls on which every note start and end is within one call of a row. Rows of
    // 3 calls always meet this.
    let len = 12;
    while (len > MIN_ROW && !noteCalls.every((c) => Math.abs(c - len * Math.round(c / len)) <= 1)) len--;
    const rows = Math.max(1, Math.ceil(callAt(score.totalTicks) / len));
    grid = { starts: Array.from({ length: rows + 1 }, (_, k) => k * len), rowTicks: 0 };
    rowsPerBeat = Math.round(((callAt(score.ppq) - callAt(0)) / len) * 1000) / 1000;
    lose(LossCode.TIMING_ROW_GRID, "approx", `The note starts do not fall on a grid of 1 to 32 rows per beat; rows of ${len} calls are used (${rowsPerBeat} rows per beat), and note starts and ends move by up to one call.`);
  }
  const { starts } = grid;
  const rows = starts.length - 1;
  if (rows > GT.MAX_SONGLEN * 64) throw new InterchangeLimitError(`the score has ${rows} rows; a GoatTracker order list holds at most ${GT.MAX_SONGLEN * 64}`);
  const lengths = starts.slice(1).map((s, k) => s - starts[k]!);
  const minRow = Math.min(...lengths), maxRow = Math.max(...lengths);
  /** The row nearest to a call, from 0 to `last` (`rows` for a note end: the end of the song). */
  const rowOf = (call: number, last = rows - 1): number => {
    let lo = 0, hi = last;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid]! <= call) lo = mid; else hi = mid - 1; }
    return lo < last && starts[lo + 1]! - call < call - starts[lo]! ? lo + 1 : lo;
  };

  // Tempo: one funk-tempo command when the rows alternate between two lengths, else a tempo command on row 0 and on
  // every row whose length differs from the row before (all on channel 1, which carries no other command).
  const commands = new Map<number, Row>();
  const speedTable = new Table("speed");
  const funk = rows >= 2 && lengths[0] !== lengths[1] && lengths.every((x, k) => x === lengths[k % 2]);
  if (funk) commands.set(0, [GT.CMD_FUNKTEMPO, speedTable.add([[lengths[0]!, lengths[1]!]])]);
  else lengths.forEach((len, k) => { if (k === 0 || len !== lengths[k - 1]) commands.set(k, [GT.CMD_SETTEMPO, len]); });
  // The first row starts after one row of the player's default tempo (6 calls per multiplier), during which the first
  // notes are fetched; the gate timer must be shorter than that row and than every row of the song.
  const maxGate = Math.min(minRow, 6 * multiplier) - 1;

  // Instruments.
  const instMap = new Map<string, number>();
  const instruments: GtInstrument[] = Array.from({ length: GT.MAX_INSTR }, () => ({ ad: 0, sr: 0, ptr: [0, 0, 0, 0] as GtInstrument["ptr"], vibdelay: 0, gatetimer: 0, firstwave: 0, name: "" }));
  const tables = [new Table("wave"), new Table("pulse"), new Table("filter")] as const;
  const exported = new Map(score.instruments.map((i) => [i.index, i]));
  const restartAdsr = new Map<string, number>();
  let staticFilter = false;
  /** Instruments with a portamento that no exported note glides with. */
  const unglided = new Set<number>();
  const instrumentFor = (note: ExportedNote, channel: number): number => {
    const inst = exported.get(note.instrument);
    let program = inst?.program;
    if (!program) {
      lose(LossCode.INSTRUMENT_SIMPLIFIED, "approx", "An instrument without a readable program is exported from its waveform, ADSR and pulse width only.");
      program = fallbackProgram(inst, multiplier);
    }
    const key = program.filter ? `${note.instrument}@${channel}` : `${note.instrument}`;
    let id = instMap.get(key);
    if (id !== undefined) return id;
    id = instMap.size + 1;
    if (id >= GT.MAX_INSTR) throw new InterchangeLimitError(`the score uses more than ${GT.MAX_INSTR - 1} instruments`);
    instMap.set(key, id);
    const out = instruments[id]!;
    const p = firstFrameProgram(program);
    out.ad = (p.adsr[0] << 4) | p.adsr[1];
    out.sr = (p.adsr[2] << 4) | p.adsr[3];
    out.name = (p.name ?? inst?.name ?? `inst ${note.instrument}`).replace(/^lib:/, "").slice(0, GT.MAX_INSTRNAMELEN - 1);
    const speedOf = (value: number): number => speedTable.add([[value >> 8, value & 255]]);
    let wave = waveRows(p, lose, score.mode, speedOf);
    if (wave.rows.length > waveRowLimit || !tables[GT.WTBL].fits(wave.rows)) {
      // The wavetable steps do not fit the remaining 255 rows: the instrument keeps its waveform and plays the note.
      lose(LossCode.INSTRUMENT_SIMPLIFIED, "approx", "The wavetables of the instruments do not fit the 255 rows of a GoatTracker table; the instruments with the longest wavetables play their waveform on the note, without wavetable steps.");
      wave = waveRows({ ...p, wave: undefined, arpeggio: undefined, slide: undefined }, () => undefined, score.mode, speedOf);
    }
    out.ptr[GT.WTBL] = tables[GT.WTBL].add(wave.rows) + wave.start;
    const pulse = pulseRows(p, lose);
    if (pulse) out.ptr[GT.PTBL] = tables[GT.PTBL].add(pulse);
    if (p.filter) out.ptr[GT.FTBL] = tables[GT.FTBL].add(filterRows(p.filter, (p.filterRoute.mask ?? 0) | (1 << channel % 3), lose));
    else if (p.filterRoute.filtered) staticFilter = true;
    if (p.vibrato) {
      const vib = gtVibrato(p.vibrato, callRate);
      out.ptr[GT.STBL] = speedTable.add([vib.entry]);
      out.vibdelay = clamp(p.vibrato.delayCalls, 1, 255);
      if (p.vibrato.kind === "semitone" && (Math.abs(vib.depth / p.vibrato.depth - 1) > 0.05 || Math.abs(vib.rateHz / p.vibrato.rateHz - 1) > 0.05)) {
        lose(LossCode.VIBRATO_APPROXIMATED, "approx", `A vibrato of ±${p.vibrato.depth} semitones at ${p.vibrato.rateHz} Hz plays as ±${Math.round(vib.depth * 1000) / 1000} semitones at ${Math.round(vib.rateHz * 100) / 100} Hz (GoatTracker vibrato turns after a whole number of calls and moves by a power-of-two fraction of a semitone).`);
      }
      if (p.vibrato.kind === "register") lose(LossCode.VIBRATO_APPROXIMATED, "approx", "A vibrato in frequency register units moves by a whole number of units per call in GoatTracker.");
      if (p.vibrato.kind === "semitone" && p.vibrato.fadeCalls) lose(LossCode.VIBRATO_APPROXIMATED, "approx", "GoatTracker vibrato has no fade-in; it starts at full depth after its delay.");
      if (p.vibrato.delayCalls > 255) lose(LossCode.VIBRATO_APPROXIMATED, "approx", "A vibrato delay above 255 calls is limited to 255.");
    }
    // Hard restart: the gate timer is the restart length; the first-frame waveform holds TEST when the restart does.
    const hr = p.hardRestart;
    if (hr === "none") { out.gatetimer = 0x80 | 1; out.firstwave = 0xff; } else {
      const calls = clamp(hr.calls, 1, Math.max(1, Math.min(0x3f, maxGate)));
      if (calls !== hr.calls) lose(LossCode.HARD_RESTART_APPROXIMATED, "approx", `A hard restart of ${hr.calls} calls is longer than GoatTracker allows here (the shortest row is ${minRow} calls); ${calls} calls are used.`);
      out.gatetimer = calls;
      out.firstwave = hr.test ? 0x09 : 0x01;
      if (hr.wave === "none") lose(LossCode.HARD_RESTART_APPROXIMATED, "approx", "GoatTracker keeps the waveform during a hard restart; a restart that clears it (wave: none) keeps it.");
      else if (hr.wave) lose(LossCode.HARD_RESTART_APPROXIMATED, "approx", `GoatTracker keeps the waveform during a hard restart; a restart with a waveform of its own (wave: ${hr.wave}) keeps it too.`);
      const adsr = (hr.adsr[0] << 12) | (hr.adsr[1] << 8) | (hr.adsr[2] << 4) | hr.adsr[3];
      restartAdsr.set(String(adsr), (restartAdsr.get(String(adsr)) ?? 0) + 1);
    }
    if (p.legato) { out.gatetimer |= 0x40; out.firstwave = 0xff; lose(LossCode.WAVETABLE_APPROXIMATED, "approx", "A legato instrument restarts its tables on every GoatTracker note; the gate stays on."); }
    if (p.portamento) unglided.add(note.instrument);
    return id;
  };

  // Rows per voice.
  const maxMidi = GT.LASTNOTE - GT.FIRSTNOTE + 12;
  let shifted = 0, glides = 0, slid = 0, dropped = 0, maxError = 0;
  const registerOf = (midi: number): number => Math.min(0xffff, Math.round(440 * 2 ** ((midi - 69) / 12) * 16777216 / CLOCK[score.mode]));
  /** Portamento commands of `add` register units per call on rows `from` to `to`; false when a tempo command has the column. */
  const slideRows = (data: Uint8Array, channel: number, from: number, to: number, command: number, add: number): boolean => {
    const value = Math.max(1, Math.min(0x7fff, Math.round(add)));
    const index = speedTable.add([[value >> 8, value & 255]]);
    let complete = true;
    for (let r = from; r < to; r++) {
      if (channel === 0 && commands.has(r)) { complete = false; continue; }
      data[r * 4 + 2] = command; data[r * 4 + 3] = index;
    }
    return complete;
  };
  const unwrittenSets: Array<keyof SidSourceSetFields> = [];
  let setRows = 0, gateLost = 0, legatoLost = 0;
  /** The command of each field of a `set`; undefined when GoatTracker has no command for it. */
  const setCommands = (fields: SidSourceSetFields, instrument: number): Array<[keyof SidSourceSetFields, [number, number] | undefined]> => {
    const inst = exported.get(instrument)?.program;
    const out: Array<[keyof SidSourceSetFields, [number, number] | undefined]> = [];
    let control = false;
    for (const field of Object.keys(fields) as Array<keyof SidSourceSetFields>) {
      if (field === "adsr") {
        const [a, d, s, r] = fields.adsr!;
        out.push([field, [GT.CMD_SETAD, (a << 4) | d]], [field, [GT.CMD_SETSR, (s << 4) | r]]);
      } else if (field === "wave" || field === "gate" || field === "ring" || field === "sync" || field === "test") {
        // One command writes the whole control register, so these fields share it.
        if (control) continue;
        control = true;
        const wave = fields.wave === "none" ? 0 : waveformBits(fields.wave ?? inst?.waveform ?? "pulse") ?? 0x40;
        const value = wave | ((fields.gate ?? true) ? 1 : 0) | ((fields.sync ?? inst?.sync) ? 2 : 0) | ((fields.ring ?? inst?.ring) ? 4 : 0) | (fields.test ? 8 : 0);
        out.push([field, [GT.CMD_SETWAVE, value]]);
      } else if (field === "pulse_width") {
        const w = Math.max(0, Math.min(4095, Math.round(fields.pulse_width!)));
        out.push([field, [GT.CMD_SETPULSEPTR, tables[GT.PTBL].add([[0x80 | (w >> 8), w & 0xff], [0xff, 0]])]]);
      } else if (field === "cutoff" && typeof fields.cutoff === "number") out.push([field, [GT.CMD_SETFILTERCUTOFF, fields.cutoff >> 3]]);
      else if (field === "volume") out.push([field, [GT.CMD_SETMASTERVOL, fields.volume!]]);
      else out.push([field, undefined]);
    }
    return out;
  };
  const channelRows: Uint8Array[] = [];
  const emptyRows = () => { const d = new Uint8Array(rows * 4); for (let r = 0; r < rows; r++) d[r * 4] = GT.REST; return d; };
  for (const [index, voice] of voices.entries()) {
    const channel = slots[index]!;
    const data = emptyRows();
    const notes = [...voice.notes].sort((a, b) => a.on.tick - b.on.tick || a.id - b.id);
    for (const [ni, note] of notes.entries()) {
      const onCall = callOf(note.on.time), offCall = callOf((note.release ?? note.off).time);
      const row = rowOf(onCall);
      let pitch = note.pitch;
      const original = pitch;
      while (pitch < 12) pitch += 12;
      while (pitch > maxMidi) pitch -= 12;
      if (pitch !== original) shifted++;
      if (data[row * 4] !== GT.REST) { dropped++; warnings.push(`Voice ${channel + 1}: two notes fall on row ${row}; the later one is dropped.`); continue; }
      data[row * 4] = pitch - 12 + GT.FIRSTNOTE;
      data[row * 4 + 1] = instrumentFor(note, channel);
      const next = notes[ni + 1];
      const offRow = Math.max(row + 1, rowOf(offCall, rows));
      const nextRow = next ? rowOf(callOf(next.on.time)) : rows;
      maxError = Math.max(maxError, Math.abs(starts[row]! - onCall), Math.abs(starts[offRow]! - offCall));
      if (offRow < nextRow && offRow < rows && data[offRow * 4] === GT.REST) data[offRow * 4] = GT.KEYOFF;
      if (note.release && (offRow >= nextRow || offRow === Math.max(row + 1, rowOf(callOf(note.off.time), rows)))) gateLost++;
      const end = Math.min(nextRow, rows);
      const bend = note.effects?.bend;
      // A legato note is a tie note: tone portamento with speed 0 changes the pitch without a new envelope.
      if (note.effects?.legato && !bend && ni > 0) {
        if (channel === 0 && commands.has(row)) legatoLost++; else data[row * 4 + 2] = GT.CMD_TONEPORTA;
      }
      if (bend && bend.from !== bend.to) {
        // A legato glide from the sounding note is a tone portamento. A note with an attack of its own keeps its row: a glide of
        // that kind has no exact GoatTracker form.
        const tied = note.effects?.legato === true && notes[ni - 1]?.pitch === bend.from;
        const calls = Math.max(1, Math.round(bend.seconds * callRate));
        const until = Math.min(end, Math.max(row + 1, rowOf(onCall + calls, rows)));
        // GoatTracker moves the frequency on every call of a row except the first.
        let moving = 0;
        for (let r = row; r < until; r++) moving += Math.max(0, (starts[r + 1] ?? starts[r]! + minRow) - starts[r]! - 1);
        const distance = Math.abs(registerOf(bend.to - original + pitch) - registerOf(bend.from - original + pitch));
        if (tied && moving > 0 && slideRows(data, channel, row, until, GT.CMD_TONEPORTA, Math.ceil(distance / moving))) { slid++; unglided.delete(note.instrument); } else glides++;
      }
      // `set` on a tie: each field is a command on a free row from the start of the entry to the end of the note.
      for (const set of note.effects?.sets ?? []) {
        let at = rowOf(onCall + Math.round(set.seconds * callRate), rows);
        for (const [field, command] of setCommands(set.fields, note.instrument)) {
          while (at < end && (data[at * 4 + 2] !== 0 || (channel === 0 && commands.has(at)))) at++;
          if (command === undefined || at >= end) { unwrittenSets.push(field); continue; }
          data[at * 4 + 2] = command[0]; data[at * 4 + 3] = command[1];
          setRows++;
          at++;
        }
      }
      const slides = note.effects?.slides ?? [];
      for (const [k, slide] of slides.entries()) {
        if (slide.add === 0) continue;
        const from = rowOf(onCall + Math.round(slide.seconds * callRate), rows);
        const after = slides[k + 1];
        const until = after ? Math.min(end, rowOf(onCall + Math.round(after.seconds * callRate), rows)) : Math.min(end, offRow);
        if (slideRows(data, channel, from, until, slide.add > 0 ? GT.CMD_PORTAUP : GT.CMD_PORTADOWN, Math.abs(slide.add))) slid++; else glides++;
      }
    }
    channelRows[channel] = data;
  }
  for (let c = 0; c < channels; c++) channelRows[c] ??= emptyRows();
  for (const [row, [cmd, value]] of commands) { channelRows[0]![row * 4 + 2] = cmd; channelRows[0]![row * 4 + 3] = value; }
  if (maxError > 1) warnings.push(`Some note starts or ends are up to ${maxError} calls away from their row.`);
  losses.push(...setLosses(unwrittenSets, "goattracker"));
  if (setRows) lose(LossCode.TIMING_ROW_GRID, "approx", "A set on a tie is written as one command per row, so its fields apply on successive rows.");
  if (gateLost) losses.push(loss(LossCode.GATE_OFF_DROPPED, "lost", `The gate_off of ${gateLost} note(s) does not fall on a row of its own and is not written.`, { count: gateLost }));
  if (legatoLost) losses.push(loss(LossCode.EFFECTS_LEGATO, "lost", `${legatoLost} legato note(s) start on a row that holds a tempo command and play with a new envelope.`, { count: legatoLost }));
  if (dropped) losses.push(loss(LossCode.NOTES_DROPPED, "lost", `${dropped} notes share a row with an earlier note of the same voice and are dropped.`, { count: dropped }));
  if (shifted) losses.push(`${shifted} notes are outside the GoatTracker range C0 to G#7 and were moved by octaves.`);
  if (unglided.size) lose(LossCode.GLIDE_DROPPED, "lost", "Instrument portamento without a note to glide from is not exported (GoatTracker glides with pattern commands).");
  if (slid) lose(LossCode.BEND_APPROXIMATED, "approx", "Glides, portamento and pitch slides are exported as portamento commands over whole rows.");
  if (glides) losses.push(`${glides} glides and portamento notes are exported in part or as plain notes: a glide of a note with an attack of its own, or rows that hold a tempo command.`);
  if (staticFilter) lose(LossCode.FILTER_DROPPED, "lost", "The static filter of the score (filter owner, global or section filter settings) is not exported; GoatTracker filters only through instrument filter tables, which keep their routing until another one runs.");

  // The global hard-restart ADSR: the one most instruments use.
  let hardRestartAdsr = GT_DEFAULT_HARD_RESTART_ADSR;
  if (restartAdsr.size) {
    const ranked = [...restartAdsr].sort((a, b) => b[1] - a[1] || Number(a[0]) - Number(b[0]));
    hardRestartAdsr = Number(ranked[0]![0]);
    const hex = hardRestartAdsr.toString(16).toUpperCase().padStart(4, "0");
    lose(LossCode.HARD_RESTART_APPROXIMATED, "info", `GoatTracker uses one hard-restart ADSR for all instruments and stores it outside the song file: play the file with goattrk2 -A${hex} or gt2reloc -A${hex}.`);
    if (ranked.length > 1) lose(LossCode.HARD_RESTART_APPROXIMATED, "approx", `${ranked.slice(1).reduce((n, [, c]) => n + c, 0)} instruments with another hard-restart ADSR use $${hex}.`);
  }
  if (writesLevels(doc)) lose(LossCode.VOLUME_DROPPED, "lost", "Voice levels, accents and chip volume changes are not exported; notes play at their instrument's sustain level and full volume.");

  // Patterns and order lists (identical chunks share one pattern). Patterns hold whole bars when they fit.
  const bar = score.timeSignatures[0] ? Math.round(rowsPerBeat * 4 * score.timeSignatures[0].numerator / score.timeSignatures[0].denominator) : 4 * rowsPerBeat;
  let patternRows = bar > 0 && bar <= 64 ? Math.floor(64 / bar) * bar : 64;
  const packed = (from: number, to: number): number => {
    let bytes = 1;
    for (const data of channelRows) {
      let n = 1, fx = -1;
      for (let r = from; r < to; r++) {
        n += 1 + (data[r * 4 + 1] ? 1 : 0);
        const cmd = (data[r * 4 + 2]! << 8) | data[r * 4 + 3]!;
        if (cmd !== fx) { n += data[r * 4 + 2] ? 2 : 1; fx = cmd; }
      }
      bytes = Math.max(bytes, n);
    }
    return bytes;
  };
  const fitsPacked = (size: number): boolean => { for (let from = 0; from < rows; from += size) if (packed(from, Math.min(rows, from + size)) > MAX_PACKED) return false; return true; };
  while (patternRows > 8 && !fitsPacked(patternRows)) patternRows = Math.ceil(patternRows / 2);
  // The voices continue at the loop point, so a pattern starts there.
  const loopRow = score.loop ? rowOf(callOf(score.loop.time)) : 0;
  const froms = [...new Set([...Array.from({ length: Math.ceil(rows / patternRows) }, (_, k) => k * patternRows), loopRow])].sort((a, b) => a - b);
  const patterns: Uint8Array[] = [];
  const seen = new Map<string, number>();
  const lists: Uint8Array[] = [];
  for (const data of channelRows) {
    const order: number[] = [];
    for (const [k, from] of froms.entries()) {
      const to = Math.min(rows, froms[k + 1] ?? rows);
      const chunk = new Uint8Array((to - from + 1) * 4);
      chunk.set(data.subarray(from * 4, to * 4));
      chunk[(to - from) * 4] = GT.ENDPATT;
      const key = Buffer.from(chunk).toString("latin1");
      let id = seen.get(key);
      if (id === undefined) {
        id = patterns.length;
        if (id >= GT.MAX_PATT) throw new InterchangeLimitError(`the score needs more than ${GT.MAX_PATT} patterns`);
        patterns.push(chunk);
        seen.set(key, id);
      }
      order.push(id);
    }
    if (order.length > GT.MAX_SONGLEN) throw new InterchangeLimitError("the order list is longer than GoatTracker allows");
    lists.push(Uint8Array.from([...order, GT.LOOPSONG, froms.indexOf(loopRow)]));
  }
  const ltable = [...tables.map((t) => t.l), speedTable.l];
  const rtable = [...tables.map((t) => t.r), speedTable.r];
  if (score.copyright !== undefined && (score.copyright.length > 31 || /[^\x20-\x7e\xa0-\xff]/.test(score.copyright))) {
    losses.push(loss(LossCode.METADATA_COPYRIGHT, "lost", "GoatTracker stores up to 31 Latin-1 characters of copyright text.", { where: "$.copyright" }));
  }
  const bytes = writeGoatTracker({ name: score.title, author: score.author ?? "", copyright: score.copyright ?? "", songs: [lists], instruments, ltable, rtable, patterns });
  const counts = new Map<number, number>();
  for (const len of lengths) counts.set(len, (counts.get(len) ?? 0) + 1);
  const ticksPerRow = [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]![0];
  const mean = (starts[rows]! - starts[0]!) / rows;
  const beatCalls = mean * rowsPerBeat;
  return {
    bytes, ticksPerRow, rowSeconds: mean / callRate,
    tempo: { rowsPerBeat, min: minRow, max: maxRow, mean: Math.round(mean * 1000) / 1000, funk, commands: commands.size, bpm: Math.round(60 * callRate / beatCalls * 1000) / 1000 },
    multiplier, hardRestartAdsr, maxTimingErrorCalls: maxError, rows, patterns: patterns.length, instruments: instMap.size, voices: voices.length,
    losses: [...new Set(losses), ...typed.values()], warnings: [...new Set(warnings)],
  };
}
