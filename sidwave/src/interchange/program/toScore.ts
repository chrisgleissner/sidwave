// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// Writes an InstrumentProgram as a SIDWave instrument definition in the lowest version that expresses it.

import { midiToNoteName, SIDWAVE_NOTE_RANGE } from "../../sidwave.js";
import {
  isJump, waveformBits,
  type FilterStep, type InstrumentProgram, type NoteChange, type ProgramLoss, type ProgramVersion, type PulseStep, type TableProgram, type WaveStep,
} from "./model.js";

/** Options of {@link programToScore}. */
export interface ProgramToScoreOptions {
  /**
   * The highest version the output may need. Parts that need a later version are written in the closest older form,
   * or left out, with a loss of kind `version`. Default `1.5`.
   */
  maxVersion?: ProgramVersion;
  /** `speed` (player calls per frame) of the score the definition goes into; it converts calls to `frames`. Default 1. */
  speed?: number;
  /** Video frames per second of the score (50 PAL, 60 NTSC); converts a register-unit vibrato period to `rate`. Default 50. */
  fps?: number;
}

/** The table kinds of a SIDWave 1.6 `tables` mapping. */
export type SharedTableKind = "wavetable" | "pulsetable" | "filtertable";

/** Result of {@link programToScore}. */
export interface ProgramScore {
  /** The instrument definition, as the value of one entry of a score's `instruments` mapping. */
  def: Record<string, unknown>;
  /** The lowest SIDWave version (1.2 or later) that parses `def` as it is written. */
  version: ProgramVersion;
  losses: ProgramLoss[];
  /**
   * SIDWave 1.6 named tables that `def` references with `{ use, step }`: one entry per shared table of the program
   * (`TableProgram.sharedName`), keyed by kind and name, to be merged into the score's top-level `tables`. Absent when
   * the program has no shared table or `maxVersion` is below 1.6.
   */
  tables?: Partial<Record<SharedTableKind, Record<string, Record<string, unknown>>>>;
  /**
   * For each written table, the written step index of every source step index (undefined when the source step is not
   * written, for example a step that a linearised table never reaches). `own` holds the instrument's own tables,
   * `shared` the named tables. A `set` jump into a table maps its step through this index (see `noteChangeToSet`).
   */
  stepIndex: StepIndex;
}

/** See `ProgramScore.stepIndex`. */
export interface StepIndex {
  own: Partial<Record<SharedTableKind, Array<number | undefined>>>;
  shared: Partial<Record<SharedTableKind, Record<string, number[]>>>;
}

const VERSIONS: readonly ProgramVersion[] = ["1.2", "1.3", "1.4", "1.5", "1.6"];
const FILTER_TYPES: Record<number, string> = {
  0x10: "lowpass", 0x20: "bandpass", 0x40: "highpass", 0x50: "lowpass+highpass", 0x60: "bandpass+highpass", 0x70: "all",
};
const INSTRUMENT_WAVES: Record<number, string> = {
  0x10: "tri", 0x20: "saw", 0x40: "pulse", 0x80: "noise", 0x30: "tri+saw", 0x50: "tri+pulse", 0x60: "saw+pulse", 0x70: "tri+saw+pulse",
};
/** The parser reads a pulse width of 1 as the fraction 100 %; this fraction is register value 1 (round(0.0002 x 4095)). */
const REGISTER_ONE = 0.0002;

/** Collects the needed version and the losses while one program is written. */
class Writer {
  version: ProgramVersion = "1.2";
  readonly losses: ProgramLoss[] = [];
  tables?: ProgramScore["tables"];
  readonly stepIndex: StepIndex = { own: {}, shared: {} };
  constructor(readonly maxVersion: ProgramVersion, readonly speed: number, readonly fps: number) {}

  /** True when `version` is allowed; raises the needed version. Otherwise records a `version` loss. */
  need(version: ProgramVersion, field: string, what: string, fallback: string): boolean {
    if (VERSIONS.indexOf(version) > VERSIONS.indexOf(this.maxVersion)) {
      this.losses.push({ kind: "version", field, requires: version, message: `${what} requires sidwave: ${version}; ${fallback}` });
      return false;
    }
    if (VERSIONS.indexOf(version) > VERSIONS.indexOf(this.version)) this.version = version;
    return true;
  }

  lose(kind: "value" | "timing", field: string, message: string): void {
    this.losses.push({ kind, field, message });
  }

  /** A duration as `{ frames }` when speed divides it into at most 255 frames, else `{ calls }` up to 255; undefined when neither fits. */
  duration(calls: number): { frames: number } | { calls: number } | undefined {
    if (calls % this.speed === 0 && calls / this.speed >= 1 && calls / this.speed <= 255) return { frames: calls / this.speed };
    if (calls >= 1 && calls <= 255) return { calls };
    return undefined;
  }

  /** The smallest frame count n in 0..255 with min(255, n x speed) = calls (the compiler caps these values at 255 calls). */
  cappedFrames(calls: number): number | undefined {
    for (let n = 0; n <= 255; n++) if (Math.min(255, n * this.speed) === calls) return n;
    return undefined;
  }
}

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/**
 * Writes `program` as a SIDWave instrument definition and returns the lowest version that parses it. Durations are
 * written as `frames` when the score's speed divides them, else as `calls`. Pulse and filter tables are written in the
 * mapping form. A table with jump steps is linearised into steps and one `loop`, which plays the same.
 *
 * The hard restart is left out when it is the default of a 1.2 instrument at `speed`. `filterRoute` and `pwmSweep`
 * belong to the score's voice and pattern settings, so they are reported as losses when set.
 *
 * Every program read by name with `programFromScore` from a 1.0-1.5 score is written without losses, and compiling the
 * output gives a program equal to the input, provided the score speed is the same and no step lasts more than 255
 * calls that the speed does not divide into at most 255 frames (such a step is split into equal steps).
 *
 * SIDWave 1.6 forms (`depth_reg`, `slide: { add }`, `portamento: { add }`, `note: hold`, `lowpass+bandpass`, `route`,
 * `voice3_off` and shared tables) are written when `maxVersion` is 1.6. Below 1.6 each one gives a `version` loss and
 * the closest older form. A shared table (`sharedName`) becomes a `{ use, step }` reference plus an entry of `tables`,
 * and its jump steps are kept. A table that only the instrument uses is always linearised: that plays the same steps
 * and needs no 1.6 construct.
 */
export function programToScore(program: InstrumentProgram, options: ProgramToScoreOptions = {}): ProgramScore {
  const speed = options.speed ?? 1;
  if (!Number.isInteger(speed) || speed < 1 || speed > 8) throw new RangeError("speed must be an integer from 1 to 8");
  const w = new Writer(options.maxVersion ?? "1.5", speed, options.fps ?? 50);
  const def: Record<string, unknown> = {};

  def.waveform = instrumentWaveform(program.waveform, w);
  def.adsr = program.adsr.map((value, i) => nibble(value, `adsr[${i}]`, w));
  def.pulse_width = pulseValue(program.pulseWidth, "pulseWidth", w, false);
  if (program.ring) def.ring = true;
  if (program.sync) def.sync = true;
  if (program.legato) def.legato = true;
  if (program.sourceNote) def.source_note = pitchText(program.sourceNote, "sourceNote", w);
  if (!isDefaultRestart(program.hardRestart, speed)) def.hard_restart = hardRestart(program.hardRestart, w);
  if (program.pwmSweep) w.lose("value", "pwmSweep", "a pulse sweep is a pattern effect (fx.pwm_sweep), not an instrument field; it is left out");
  if (program.filterRoute.filtered || program.filterRoute.mask !== undefined) {
    w.lose("value", "filterRoute", "static filter routing is set by the score (global_fx.filter_env, filter_mod, sids[].filter), not by an instrument; it is left out");
  }
  writeVibrato(program, def, w);
  writeSlide(program, def, w);
  writePortamento(program, def, w);

  let wave = program.wave;
  if (program.arpeggio && program.arpeggio.offsets.length) {
    if (wave) {
      w.lose("value", "arpeggio", "a SIDWave instrument has no arpeggio besides its wavetable; the arpeggio is left out");
    } else {
      // A chord arpeggio compiles to this looping wavetable (as a chord entry of a groove).
      wave = { steps: program.arpeggio.offsets.map((rel) => ({ gate: true, pitch: { rel }, calls: program.arpeggio!.callsPerStep })), loop: 0, reset: true };
      w.lose("value", "arpeggio", "a SIDWave instrument has no arpeggio; it is written as a looping wavetable");
    }
  }
  if (wave) {
    if (!wave.reset) w.lose("value", "wave.reset", "a SIDWave wavetable restarts at every attack; reset: false is left out");
    const write = (step: WaveStep, field: string) => waveStep(step, field, w);
    const shared = sharedTable(wave, "wave", "wavetable", w, write, (steps, loop) => ({ steps, ...(loop !== undefined ? { loop } : {}) }));
    if (shared) def.wavetable = shared;
    else {
      const { steps, loop } = ownTable(wave, "wave", "wavetable", w, write);
      def.wavetable = steps;
      if (loop !== undefined) def.loop = loop;
    }
  }
  if (program.pulse) def.pulsetable = registerTable(program.pulse, "pulse", w);
  if (program.filter) def.filtertable = registerTable(program.filter, "filter", w);
  return { def, version: w.version, losses: w.losses, ...(w.tables ? { tables: w.tables } : {}), stepIndex: w.stepIndex };
}

function nibble(value: number, field: string, w: Writer): number {
  const out = clamp(Math.round(value), 0, 15);
  if (out !== value) w.lose("value", field, `${value} is outside 0..15; ${out} is written`);
  return out;
}

function instrumentWaveform(name: string, w: Writer): string {
  const bits = waveformBits(name);
  if (bits !== undefined && INSTRUMENT_WAVES[bits]) return INSTRUMENT_WAVES[bits];
  const withoutNoise = bits === undefined ? 0 : bits & 0x70;
  const out = INSTRUMENT_WAVES[withoutNoise] ?? "pulse";
  w.lose("value", "waveform", `the instrument waveform ${JSON.stringify(name)} has no SIDWave form; ${out} is written`);
  return out;
}

function stepWaveform(name: string, field: string, w: Writer): string | undefined {
  const bits = waveformBits(name);
  if (bits === 0) return w.need("1.5", field, "the waveform none", "the step uses the instrument's waveform") ? "none" : undefined;
  if (bits !== undefined && INSTRUMENT_WAVES[bits]) return INSTRUMENT_WAVES[bits];
  const out = bits !== undefined && bits & 0x70 ? INSTRUMENT_WAVES[bits & 0x70] : undefined;
  w.lose("value", field, `the step waveform ${JSON.stringify(name)} has no SIDWave form; ${out ?? "the instrument's waveform"} is written`);
  return out;
}

/** A pulse width register value as SIDWave writes it: 2..4094 as is, 1 as a fraction, 0 only in a 1.5 pulse table. */
function pulseValue(value: number, field: string, w: Writer, tableStep: boolean): number {
  let register = Math.round(value);
  if (register !== value) w.lose("value", field, `the pulse width ${value} is not a register value; ${register} is written`);
  if (register === 0 && (!tableStep || !w.need("1.5", field, "a pulse width of 0", "1 is written"))) {
    if (!tableStep) w.lose("value", field, "an instrument pulse width of 0 has no SIDWave form; 1 is written");
    register = 1;
  }
  if (register < 0 || register > 4094) {
    const out = clamp(register, 1, 4094);
    w.lose("value", field, `the pulse width ${register} is outside 1..4094; ${out} is written`);
    register = out;
  }
  return register === 1 ? REGISTER_ONE : register;
}

function pitchText(pitch: { rel: number } | { abs: number }, field: string, w: Writer): string {
  if ("rel" in pitch) return pitch.rel < 0 ? String(pitch.rel) : `+${pitch.rel}`;
  const midi = clamp(pitch.abs, SIDWAVE_NOTE_RANGE.min, SIDWAVE_NOTE_RANGE.max);
  if (midi !== pitch.abs) w.lose("value", field, `MIDI note ${pitch.abs} is outside C0..B7; ${midiToNoteName(midi)} is written`);
  return midiToNoteName(midi);
}

/** True for the restart a SIDWave 1.2+ instrument without `hard_restart` gets at `speed`: 2 frames, ADSR 0, no TEST. */
function isDefaultRestart(restart: InstrumentProgram["hardRestart"], speed: number): boolean {
  return restart !== "none" && restart.calls === 2 * speed && restart.adsr.every((value) => value === 0) && !restart.test && restart.wave === undefined;
}

function hardRestart(restart: InstrumentProgram["hardRestart"], w: Writer): Record<string, unknown> {
  if (restart === "none" || restart.calls === 0) return { frames: 0 };
  let frames = restart.calls / w.speed;
  if (!Number.isInteger(frames) || frames > 255) {
    frames = clamp(Math.round(frames), 1, 255);
    w.lose("timing", "hardRestart.calls", `a hard restart of ${restart.calls} calls has no frame count at speed ${w.speed}; ${frames} frames are written`);
  }
  const out: Record<string, unknown> = { frames };
  if (restart.adsr.some((value) => value !== 0)) out.adsr = restart.adsr.map((value, i) => nibble(value, `hardRestart.adsr[${i}]`, w));
  if (restart.test) out.test = true;
  if (restart.wave === "none" && w.need("1.5", "hardRestart.wave", "hard_restart.wave: none", "the waveform is kept during the restart")) out.wave = "none";
  return out;
}

/** A capped duration (vibrato delay, slide speed, portamento) in frames; records a timing loss when it has none. */
function cappedFrames(calls: number, field: string, min: number, w: Writer): number {
  const exact = w.cappedFrames(calls);
  if (exact !== undefined && exact >= min) return exact;
  const out = clamp(Math.round(calls / w.speed), min, 255);
  w.lose("timing", field, `${calls} calls have no frame count at speed ${w.speed}; ${out} frames are written`);
  return out;
}

function writeVibrato(program: InstrumentProgram, def: Record<string, unknown>, w: Writer): void {
  const vib = program.vibrato;
  if (!vib) return;
  if (vib.kind === "register") {
    if (!w.need("1.6", "vibrato", "a vibrato in register units (depth_reg)", "the vibrato is left out")) return;
    const depth = clamp(Math.round(vib.depth), 1, 4095);
    if (depth !== vib.depth) w.lose("value", "vibrato.depth", `a depth of ${vib.depth} register units is outside 1..4095 or not whole; ${depth} is written`);
    // The compiler derives the quarter period as round(calls per second / (4 x rate)); six decimals recover it exactly.
    const callsPerSecond = w.fps * w.speed;
    const rate = Number(clamp(callsPerSecond / (4 * vib.quarterCalls), 0.2, 12).toFixed(6));
    if (Math.round(callsPerSecond / (4 * rate)) !== vib.quarterCalls) {
      w.lose("timing", "vibrato.quarterCalls", `a quarter period of ${vib.quarterCalls} calls is outside the rate range 0.2..12 Hz; ${rate} Hz is written`);
    }
    const out: Record<string, number> = { depth_reg: depth, rate };
    if (vib.delayCalls) out.delay = cappedFrames(vib.delayCalls, "vibrato.delayCalls", 0, w);
    def.vibrato = out;
    return;
  }
  const depth = clamp(vib.depth, 0.03, 6);
  const rate = clamp(vib.rateHz, 0.2, 12);
  if (depth !== vib.depth) w.lose("value", "vibrato.depth", `a depth of ${vib.depth} semitones is outside 0.03..6; ${depth} is written`);
  if (rate !== vib.rateHz) w.lose("value", "vibrato.rateHz", `a rate of ${vib.rateHz} Hz is outside 0.2..12; ${rate} is written`);
  const out: Record<string, number> = { depth, rate };
  if (vib.delayCalls) out.delay = cappedFrames(vib.delayCalls, "vibrato.delayCalls", 0, w);
  if (vib.fadeCalls && w.need("1.3", "vibrato.fadeCalls", "a vibrato fade", "the vibrato starts at full depth")) {
    let fade = vib.fadeCalls / w.speed;
    if (!Number.isInteger(fade) || fade < 1 || fade > 255) {
      fade = clamp(Math.round(fade), 1, 255);
      w.lose("timing", "vibrato.fadeCalls", `a fade of ${vib.fadeCalls} calls has no frame count at speed ${w.speed}; ${fade} frames are written`);
    }
    out.fade = fade;
  }
  def.vibrato = out;
}

function writeSlide(program: InstrumentProgram, def: Record<string, unknown>, w: Writer): void {
  const slide = program.slide;
  if (!slide) return;
  if (slide.kind === "register") {
    if (!w.need("1.6", "slide", "a slide in register units (slide: { add })", "the slide is left out")) return;
    const add = clamp(Math.round(slide.add), -32768, 32767);
    if (add === 0) {
      w.lose("value", "slide.add", `a slide of ${slide.add} register units per frame has no SIDWave form; the slide is left out`);
      return;
    }
    if (add !== slide.add) w.lose("value", "slide.add", `a slide of ${slide.add} register units is outside -32768..32767 or not whole; ${add} is written`);
    def.slide = { add, ...(slide.wrap ? { wrap: true } : {}) };
    return;
  }
  const depth = clamp(Math.round(slide.semitones), -24, 24);
  if (depth === 0) {
    w.lose("value", "slide.semitones", `a slide of ${slide.semitones} semitones has no SIDWave form; the slide is left out`);
    return;
  }
  if (depth !== slide.semitones) w.lose("value", "slide.semitones", `a slide of ${slide.semitones} semitones is outside -24..24 or not whole; ${depth} is written`);
  def.slide = { depth, speed: cappedFrames(slide.calls, "slide.calls", 1, w) };
}

function writePortamento(program: InstrumentProgram, def: Record<string, unknown>, w: Writer): void {
  const glide = program.portamento;
  if (!glide) return;
  if (glide.kind === "register") {
    if (!w.need("1.6", "portamento", "a portamento in register units (portamento: { add })", "the portamento is left out")) return;
    const add = clamp(Math.round(glide.add), 1, 65535);
    if (add !== glide.add) w.lose("value", "portamento.add", `a portamento of ${glide.add} register units is outside 1..65535 or not whole; ${add} is written`);
    def.portamento = { add };
    return;
  }
  if (glide.calls > 0) def.portamento = cappedFrames(glide.calls, "portamento.calls", 1, w);
}

/**
 * The table without jump steps and without a start offset: the steps in playing order from `start`, and `loop` at the
 * first step that playback reaches a second time. The result plays the same steps in the same order.
 */
function linearise<S extends { calls: number }>(table: TableProgram<S>, field: string, w: Writer, position = new Map<number, number>()): TableProgram<S> {
  const { sharedName: _shared, start, loop: written, ...rest } = table;
  const jumps = table.steps.some((step) => isJump(step));
  if (!jumps && !start) {
    table.steps.forEach((_, i) => position.set(i, i));
    return { ...rest, ...(written !== undefined ? { loop: written } : {}) };
  }
  const steps: S[] = [];
  let index = start ?? 0;
  let hops = 0;
  let loop: number | undefined;
  for (;;) {
    if (index >= table.steps.length) {
      if (table.loop === undefined) break;
      index = table.loop;
    }
    const step = table.steps[index]!;
    if (isJump(step)) {
      if (!Number.isInteger(step.jump) || step.jump < 0 || step.jump >= table.steps.length) {
        w.lose("value", `${field}.steps`, `a jump to step ${step.jump} is past the last step; the table ends there`);
        break;
      }
      if (++hops > table.steps.length) {
        w.lose("value", `${field}.steps`, "a jump cycle has no timed step; the table ends there");
        break;
      }
      index = step.jump;
      continue;
    }
    if (position.has(index)) {
      loop = position.get(index);
      break;
    }
    hops = 0;
    position.set(index, steps.length);
    steps.push(step);
    index += 1;
  }
  return { ...rest, steps, ...(loop !== undefined ? { loop } : {}) };
}

/** Writes the steps of a table without jumps; a step that needs more than one output step moves the later indices. */
function writeSteps<S extends { calls: number }>(
  table: TableProgram<S>, field: string, w: Writer, write: (step: S, field: string) => Array<Record<string, unknown>>,
): { steps: Array<Record<string, unknown>>; loop?: number; offsets: number[] } {
  const out: Array<Record<string, unknown>> = [];
  const offsets: number[] = [];
  let loop: number | undefined;
  table.steps.forEach((step, i) => {
    if (i === table.loop) loop = out.length;
    offsets.push(out.length);
    out.push(...write(step as S, `${field}.steps[${i}]`));
  });
  if (out.length > 255) w.lose("value", `${field}.steps`, `the table needs ${out.length} steps; SIDWave holds 255, and the steps after 255 are left out`);
  return { steps: out.slice(0, 255), ...(loop !== undefined && loop < 255 ? { loop } : {}), offsets };
}

/**
 * Writes a table that only the instrument uses: linearised, then written step by step. Records in `w.stepIndex.own`
 * where each source step ends up, so that a `set` jump into the table can be mapped.
 */
function ownTable<S extends { calls: number }>(
  table: TableProgram<S>, field: string, kind: SharedTableKind, w: Writer, write: (step: S, field: string) => Array<Record<string, unknown>>,
): { steps: Array<Record<string, unknown>>; loop?: number } {
  const position = new Map<number, number>();
  const { offsets, ...written } = writeSteps(linearise(table, field, w, position), field, w, write);
  w.stepIndex.own[kind] = table.steps.map((_, i) => {
    const p = position.get(i);
    return p === undefined || offsets[p]! >= 255 ? undefined : offsets[p];
  });
  return written;
}

/** `{ frames }` or `{ calls }` pieces for a duration: one piece when it fits, else equal-valued pieces of at most 255. */
function pieces(calls: number, w: Writer): Array<{ frames: number } | { calls: number }> {
  const whole = w.duration(calls);
  if (whole) return [whole];
  const out: Array<{ frames: number } | { calls: number }> = [];
  // Split in whole frames when speed divides the duration, so a per-frame add keeps its cadence.
  if (calls % w.speed === 0) {
    for (let left = calls / w.speed; left > 0; left -= 255) out.push({ frames: Math.min(255, left) });
  } else {
    for (let left = calls; left > 0; left -= 255) out.push({ calls: Math.min(255, left) });
  }
  return out;
}

function waveStep(step: WaveStep, field: string, w: Writer): Array<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  if (step.waveform !== undefined) {
    const wave = stepWaveform(step.waveform, `${field}.waveform`, w);
    if (wave !== undefined) out.wave = wave;
  }
  if (step.gate === false) out.gate = false;
  if (step.ring !== undefined) out.ring = step.ring;
  if (step.sync !== undefined) out.sync = step.sync;
  if (step.test !== undefined) out.test = step.test;
  let reg = false;
  if (step.pitch === "hold") {
    if (w.need("1.6", `${field}.pitch`, "note: hold", "the step plays the note's pitch")) out.note = "hold";
  } else if (step.pitch && "reg" in step.pitch) {
    const value = clamp(Math.round(step.pitch.reg), 0, 0xffff);
    if (value !== step.pitch.reg) w.lose("value", `${field}.pitch`, `${step.pitch.reg} is not a 16-bit register value; ${value} is written`);
    if (w.need("1.5", `${field}.pitch`, "an exact frequency register (reg)", "the step plays the note's pitch")) {
      out.reg = value;
      reg = true;
    }
  } else if (step.pitch) {
    out.note = pitchText(step.pitch, `${field}.pitch`, w);
  }
  if (step.slideTo) {
    if (reg) w.lose("value", `${field}.slideTo`, "reg cannot be combined with slide_to; the glide is left out");
    else out.slide_to = pitchText(step.slideTo, `${field}.slideTo`, w);
  }
  const parts = pieces(step.calls, w);
  if (parts.length > 1 && step.slideTo && !reg) {
    w.lose("timing", `${field}.calls`, `a glide of ${step.calls} calls is longer than one step; it is split into glides of equal targets`);
  }
  return parts.map((part) => ({ ...out, ...part }));
}

function registerTable<S extends PulseStep | FilterStep>(table: TableProgram<S>, kind: "pulse" | "filter", w: Writer): Record<string, unknown> {
  const write = (step: S, field: string) => registerStep(step, kind, field, w);
  const mapping = (steps: Array<Record<string, unknown>>, loop: number | undefined): Record<string, unknown> => {
    const out: Record<string, unknown> = { steps };
    if (loop !== undefined) out.loop = loop;
    if (!table.reset) out.reset = false;
    if (table.wrap) {
      if (kind !== "pulse") w.lose("value", `${kind}.wrap`, "only pulse tables wrap; wrap is left out");
      else if (w.need("1.5", "pulse.wrap", "a wrapping pulse table", "adds clamp to 1..4094")) out.wrap = true;
    }
    return out;
  };
  const shared = sharedTable(table, kind, kind === "pulse" ? "pulsetable" : "filtertable", w, write, mapping);
  if (shared) return shared;
  const { steps, loop } = ownTable(table, kind, kind === "pulse" ? "pulsetable" : "filtertable", w, write);
  return mapping(steps, loop);
}

/**
 * A shared table as a SIDWave 1.6 named table: records the table under its name in `w.tables` and returns the
 * instrument's `{ use, step }` reference. Jump steps are kept, with their targets moved to the written step indices
 * (a step longer than 255 calls is written as several steps). Undefined when the table is not shared or `maxVersion`
 * is below 1.6; the caller then writes a linearised copy.
 */
function sharedTable<S extends { calls: number }>(
  table: TableProgram<S>, field: string, kind: SharedTableKind, w: Writer,
  write: (step: S, field: string) => Array<Record<string, unknown>>,
  mapping: (steps: Array<Record<string, unknown>>, loop: number | undefined) => Record<string, unknown>,
): Record<string, unknown> | undefined {
  const name = table.sharedName;
  if (name === undefined) return undefined;
  if (!w.need("1.6", `${field}.sharedName`, `the shared table ${JSON.stringify(name)} (tables:)`, "the instrument holds a copy")) return undefined;
  const valid = (jump: number) => Number.isInteger(jump) && jump >= 0 && jump < table.steps.length;
  const written = table.steps.map((step, i) => (isJump(step) ? (valid(step.jump) ? [{ jump: step.jump }] : []) : write(step as S, `${field}.steps[${i}]`)));
  // offset[i] is the written index of source step i; a jump past the last step is left out and takes no index.
  const offset: number[] = [];
  let count = 0;
  for (const [i, pieces] of written.entries()) {
    offset[i] = count;
    count += pieces.length;
  }
  const steps = table.steps.flatMap((step, i) => {
    if (!isJump(step)) return written[i]!;
    if (!valid(step.jump)) {
      w.lose("value", `${field}.steps[${i}]`, `a jump to step ${step.jump} is past the last step; the table ends there`);
      return [];
    }
    return [{ jump: offset[step.jump]! }];
  });
  const loop = table.loop === undefined ? undefined : offset[table.loop];
  ((w.tables ??= {})[kind] ??= {})[name] = mapping(steps, loop);
  (w.stepIndex.shared[kind] ??= {})[name] = offset;
  return { use: name, ...(table.start ? { step: offset[table.start] } : {}) };
}

/** The resonance, type, route and voice3_off fields of a filter step or a `set`. */
function filterFields(f: Partial<FilterStep>, field: string, w: Writer): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  if (f.resonance !== undefined) fields.resonance = nibble(f.resonance, `${field}.resonance`, w);
  if (f.type !== undefined) {
    const name = FILTER_TYPES[f.type & 0x70];
    if (name) fields.type = name;
    else if ((f.type & 0x70) === 0x30) {
      fields.type = w.need("1.6", `${field}.type`, "the filter type lowpass+bandpass", "lowpass is written") ? "lowpass+bandpass" : "lowpass";
    } else w.lose("value", `${field}.type`, `filter type ${f.type} has no SIDWave form; the type is left out`);
  }
  if (f.route !== undefined && w.need("1.6", `${field}.route`, "filter routing in a filter table (route)", "the routing is left out")) {
    if (f.route & ~7) w.lose("value", `${field}.route`, `routing mask ${f.route} routes more than channels 1 to 3; the other bits are left out`);
    fields.route = [1, 2, 3].filter((channel) => f.route! & (1 << (channel - 1)));
  }
  if (f.voice3Off !== undefined && w.need("1.6", `${field}.voice3Off`, "voice3_off", "voice 3 stays on")) fields.voice3_off = f.voice3Off;
  return fields;
}

/** Result of {@link noteChangeToSet}. */
export interface NoteChangeSet {
  /** The `set` mapping of a groove entry `{ note: "~", set }`; undefined when nothing could be written. */
  set?: Record<string, unknown>;
  version: ProgramVersion;
  losses: ProgramLoss[];
}

/**
 * Writes a mid-note change as the `set` mapping of a SIDWave 1.6 groove entry. `change.call` is not written: the groove
 * entry that carries the mapping gives the time. With `maxVersion` below 1.6 the change is left out with a `version`
 * loss. A semitone slide has no `set` form (a `set` slide is `{ add }` in register units) and is left out with a loss.
 * Loss fields start with `set`.
 *
 * A table jump names a source step. `stepIndex` gives the written step index of each source step of the named table
 * (`ProgramScore.stepIndex`); without one the step is written as it is. A step that the written table does not hold
 * leaves the jump out with a loss.
 */
export function noteChangeToSet(
  change: NoteChange, options: ProgramToScoreOptions & { stepIndex?: (kind: SharedTableKind, table: string) => ReadonlyArray<number | undefined> | undefined } = {},
): NoteChangeSet {
  const w = new Writer(options.maxVersion ?? "1.5", options.speed ?? 1, options.fps ?? 50);
  if (!w.need("1.6", "set", "a mid-note change (set)", "the change is left out")) return { version: w.version, losses: w.losses };
  const set: Record<string, unknown> = {};
  if (change.adsr) set.adsr = change.adsr.map((value, i) => nibble(value, `set.adsr[${i}]`, w));
  if (change.wave !== undefined) {
    const wave = stepWaveform(change.wave, "set.wave", w);
    if (wave !== undefined) set.wave = wave;
  }
  if (change.gate !== undefined) set.gate = change.gate;
  if (change.pulseWidth !== undefined) set.pulse_width = pulseValue(change.pulseWidth, "set.pulseWidth", w, true);
  const modulation: Record<string, unknown> = {};
  if (change.vibrato === false) set.vibrato = false;
  else if (change.vibrato) writeVibrato({ vibrato: change.vibrato } as InstrumentProgram, modulation, w);
  if (change.slide === false) set.slide = false;
  else if (change.slide?.kind === "semitone") w.lose("value", "set.slide", "a semitone slide has no set form (set.slide is { add } in register units); it is left out");
  else if (change.slide) writeSlide({ slide: change.slide } as InstrumentProgram, modulation, w);
  Object.assign(set, modulation);
  if (change.table) {
    const kind = `${change.table.kind}table` as SharedTableKind;
    const index = options.stepIndex?.(kind, change.table.table);
    const step = index ? index[change.table.step] : change.table.step;
    if (step === undefined) {
      w.lose("value", `set.${kind}.step`, `step ${change.table.step} of ${JSON.stringify(change.table.table)} is not in the written table; the jump is left out`);
    } else set[kind] = { use: change.table.table, step };
  }
  if (change.filter) {
    if (change.filter.cutoff !== undefined) set.cutoff = cutoffValue(change.filter.cutoff, "set.cutoff", w);
    Object.assign(set, filterFields(change.filter, "set", w));
  }
  if (change.volume !== undefined) set.volume = nibble(change.volume, "set.volume", w);
  if (!Object.keys(set).length) {
    w.lose("value", "set", "the change sets no field that SIDWave writes; it is left out");
    return { version: w.version, losses: w.losses };
  }
  return { set, version: w.version, losses: w.losses };
}

function registerStep(step: PulseStep | FilterStep, kind: "pulse" | "filter", field: string, w: Writer): Array<Record<string, unknown>> {
  const fields = kind === "filter" ? filterFields(step as FilterStep, field, w) : {};
  if (step.add === undefined) {
    const value = kind === "pulse" ? pulseValue((step as PulseStep).set ?? 0x800, `${field}.set`, w, true) : cutoffValue((step as FilterStep).cutoff ?? 0, `${field}.cutoff`, w);
    return pieces(step.calls, w).map((part) => ({ [kind === "pulse" ? "set" : "cutoff"]: value, ...fields, ...part }));
  }
  return addPieces(step, field, w).map((piece) => ({ ...piece, ...fields }));
}

function cutoffValue(value: number, field: string, w: Writer): number {
  const out = clamp(value, 0, 2047);
  if (out !== value) w.lose("value", field, `a cutoff of ${value} is outside 0..2047; ${out} is written`);
  return out;
}

/**
 * An add step as SIDWave steps. With cadence 1 the add applies every call: `{ add: add x speed, frames }` (the compiler
 * divides it by speed again) or `{ add, calls }`. With cadence equal to speed and an add that speed does not divide,
 * `{ add, frames }` reproduces it.
 */
function addPieces(step: PulseStep | FilterStep, field: string, w: Writer): Array<Record<string, unknown>> {
  const s = w.speed;
  const cadence = step.cadence ?? 1;
  let add = step.add!;
  const inRange = (value: number) => Number.isInteger(value) && value >= -2048 && value <= 2047;
  if (cadence === 1 && step.calls % s === 0 && inRange(add * s)) {
    return framesPieces(step.calls / s, add * s);
  }
  if (cadence === 1 && inRange(add)) return callsPieces(step.calls, add);
  if (cadence === s && s > 1 && step.calls % s === 0 && inRange(add) && add % s !== 0) return framesPieces(step.calls / s, add);
  // No exact form: spread the change over the calls of each application.
  const perCall = clamp(Math.round(add / cadence), -2048, 2047);
  w.lose(cadence === 1 ? "value" : "timing", `${field}.add`, `an add of ${add} every ${cadence} call(s) has no SIDWave form at speed ${s}; ${perCall} per call is written`);
  add = perCall;
  return callsPieces(step.calls, add);

  function framesPieces(frames: number, value: number): Array<Record<string, unknown>> {
    const out: Array<Record<string, unknown>> = [];
    for (let left = frames; left > 0; left -= 255) out.push({ add: value, frames: Math.min(255, left) });
    return out;
  }
  function callsPieces(calls: number, value: number): Array<Record<string, unknown>> {
    // At speed 1 a frame is a call; `frames` keeps the output readable by SIDWave 1.0-style tools.
    const out: Array<Record<string, unknown>> = [];
    for (let left = calls; left > 0; left -= 255) out.push({ add: value, [s === 1 ? "frames" : "calls"]: Math.min(255, left) });
    return out;
  }
}
