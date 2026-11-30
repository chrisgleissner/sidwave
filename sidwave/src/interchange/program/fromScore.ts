// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// Reads InstrumentPrograms from a parsed score (the written instrument definition) and from compiled instruments.
// Every duration is converted to player calls with the compiler's rules, so a program plays as the score does.

import { isModern, noteNameToMidi, type ParsedSidwave, type SidwaveRegisterTable } from "../../sidwave.js";
import { sidwaveFrameRate, type Instrument } from "../../sidwaveCompiler.js";
import { resolveCutoff } from "../../sidwaveFilterModel.js";
import {
  canonicalWaveform, waveformBits,
  type Adsr, type FilterStep, type InstrumentProgram, type ProgramSlide, type ProgramVibrato, type PulseStep, type TableProgram, type WaveStep,
} from "./model.js";

/** Optional context for {@link programFromScore}. */
export interface ProgramSource {
  /**
   * The compiled instrument of a note that plays this instrument. It supplies what the definition does not state and
   * the note inherits from its voice and pattern: waveform, ADSR and pulse width, a pattern vibrato or slide, and a
   * chord arpeggio. Without it these fields take the SIDWave defaults or stay absent.
   */
  compiled?: Instrument;
  /** Zero-based SID whose model resolves filter cutoffs written in Hz. Default 0. */
  sid?: number;
}

const DEFAULT_ADSR: Adsr = [2, 2, 10, 3];
const round6 = (value: number): number => Math.round(value * 1e6) / 1e6;

function waveName(raw: unknown): string {
  const bits = waveformBits(String(raw));
  // The parser accepts only known names, so an unknown name cannot reach here; keep the text as the fallback.
  return bits === undefined ? String(raw) : canonicalWaveform(bits);
}

function tablePitch(text: string): { rel: number } | { abs: number } {
  return /^[+-]/.test(text) ? { rel: Number(text) } : { abs: noteNameToMidi(text)! };
}

function adsrOf(inst: Instrument): Adsr {
  return [inst.ad >> 4, inst.ad & 15, inst.sr >> 4, inst.sr & 15];
}

/** The 12-bit pulse width register the player writes for `pw` (the compiler stores a legacy fraction unchanged). */
function pulseRegister(pw: number): number {
  return Math.trunc(pw) & 0xfff;
}

/**
 * The program of instrument `name` of a parsed score, from its written definition. Durations are in player calls:
 * `frames` are multiplied by the score's `speed` (SIDWave 1.2 and later), cutoffs in Hz are resolved for the SID
 * model, and pulse widths are register values.
 *
 * `name` may also be a built-in library instrument (`lib:kick`) or a name the score does not define when
 * `source.compiled` is given; the program is then read from the compiled instrument ({@link programFromCompiled}).
 *
 * @throws Error when the score does not define `name` and no compiled instrument is given.
 */
export function programFromScore(doc: ParsedSidwave, name: string, source: ProgramSource = {}): InstrumentProgram {
  const def = Object.prototype.hasOwnProperty.call(doc.instruments, name) ? doc.instruments[name] : undefined;
  const callRate = sidwaveFrameRate(doc.song.mode) * doc.speed;
  const compiled = source.compiled;
  if (!def) {
    if (!compiled) throw new Error(`instrument ${JSON.stringify(name)} is not defined in the score`);
    return programFromCompiled(compiled, callRate, name);
  }
  const modern = isModern(doc);
  // Durations of SIDWave 1.0 and 1.1 instruments are not scaled by speed.
  const factor = modern ? doc.speed : 1;
  const model = doc.sids[source.sid ?? 0]?.model;

  const waveform = def.waveform ?? def.wave;
  const program: InstrumentProgram = {
    name,
    adsr: def.adsr ? [...def.adsr] as Adsr : compiled ? adsrOf(compiled) : [...DEFAULT_ADSR],
    waveform: waveform !== undefined ? waveName(waveform) : compiled ? canonicalWaveform(compiled.wave & 0xf0) : "pulse",
    ring: def.ring === true,
    sync: def.sync === true,
  };
  if (modern && def.hard_restart) {
    const restart = def.hard_restart as { frames: number; adsr: number[]; test: boolean; wave?: "none" };
    program.hardRestart = restart.frames === 0 ? "none" : {
      calls: restart.frames * factor, adsr: [...restart.adsr] as Adsr, test: restart.test, ...(restart.wave === "none" ? { wave: "none" } : {}),
    };
  }
  if (def.pulse_width !== undefined) {
    const pw = Number(def.pulse_width);
    // As the compiler: a fraction becomes a register value only together with a pulse table (always in 1.2 and later,
    // where the parser has already converted it).
    const width = def.pulsetable && pw > 0 && (modern ? pw < 1 : pw <= 1) ? Math.min(4094, Math.max(1, Math.round(pw * 4095))) : pw;
    program.pulseWidth = pulseRegister(width);
  } else if (compiled) {
    program.pulseWidth = pulseRegister(compiled.pw);
  }
  if (Array.isArray(def.wavetable)) {
    program.wave = {
      steps: def.wavetable.map((step: Record<string, any>) => waveStep(step, step.calls ?? step.frames * factor)),
      ...(def.loop !== undefined ? { loop: def.loop as number } : {}),
      reset: true,
    };
  }
  if (def.pulsetable) program.pulse = registerTable(def.pulsetable as SidwaveRegisterTable, modern ? doc.speed : 1, (_step, value) => ({ set: value }), model, false);
  if (def.filtertable) program.filter = registerTable(def.filtertable as SidwaveRegisterTable, modern ? doc.speed : 1, (step, value) => filterFields(step, value), model, true);
  if (def.vibrato) {
    const vib = def.vibrato as Record<string, number>;
    program.vibrato = {
      kind: "semitone", depth: Number(vib.depth), rateHz: Number(vib.rate), delayCalls: Math.min(255, Number(vib.delay ?? 0) * factor),
      ...(vib.fade ? { fadeCalls: Number(vib.fade) * factor } : {}),
    };
  } else if (compiled?.vibRate) {
    program.vibrato = compiledVibrato(compiled, callRate);
  }
  if (def.slide) {
    program.slide = { kind: "semitone", semitones: Number(def.slide.depth), calls: Math.min(255, Number(def.slide.speed) * factor) };
  } else if (compiled?.slideSemis) {
    program.slide = compiledSlide(compiled);
  }
  if (def.portamento) program.portamento = { kind: "calls", calls: modern ? Math.min(255, def.portamento * doc.speed) : def.portamento };
  if (compiled?.arp.length) program.arpeggio = { offsets: [...compiled.arp], callsPerStep: compiled.arpSpeed };
  if (def.legato === true) program.legato = true;
  if (modern && def.source_note !== undefined) program.sourceNote = tablePitch(String(def.source_note));
  return program;
}

function waveStep(step: Record<string, any>, calls: number): WaveStep {
  return {
    ...(step.wave !== undefined ? { waveform: waveName(step.wave) } : {}),
    gate: step.gate !== false,
    ...(step.ring !== undefined ? { ring: step.ring as boolean } : {}),
    ...(step.sync !== undefined ? { sync: step.sync as boolean } : {}),
    ...(step.test !== undefined ? { test: step.test as boolean } : {}),
    ...(step.reg !== undefined ? { pitch: { reg: step.reg as number } } : step.note !== undefined ? { pitch: tablePitch(String(step.note)) } : {}),
    ...(step.slide_to !== undefined ? { slideTo: tablePitch(String(step.slide_to)) } : {}),
    calls,
  };
}

function filterFields(step: SidwaveRegisterTable["steps"][number], cutoff?: number): Partial<FilterStep> {
  return {
    ...(cutoff !== undefined ? { cutoff } : {}),
    ...(step.resonance !== undefined ? { resonance: step.resonance } : {}),
    ...(step.type !== undefined ? { type: step.type } : {}),
  };
}

/**
 * A pulse or filter table of a definition in calls. As the compiler's scaleRegisterTable: a `frames` step lasts
 * frames x speed calls, and its add is spread over the calls when speed divides it, or applied once every `speed` calls.
 */
function registerTable<S extends PulseStep | FilterStep>(
  table: SidwaveRegisterTable, speed: number, setFields: (step: SidwaveRegisterTable["steps"][number], value: number) => Partial<S>,
  model: ParsedSidwave["sids"][number]["model"], filter: boolean,
): TableProgram<S> {
  const steps = table.steps.map((step): S => {
    const factor = step.calls ? 1 : speed;
    const calls = step.calls ?? step.frames * factor;
    if (!step.add) {
      const value = step.hz ? resolveCutoff(step.hz, model, "$.instruments.filtertable.cutoff") : step.value;
      return { ...setFields(step, value), calls } as S;
    }
    const cadence = step.value % factor !== 0 ? factor : 1;
    return { add: cadence === 1 ? step.value / factor : step.value, ...(cadence > 1 ? { cadence } : {}), ...(filter ? filterFields(step) : {}), calls } as S;
  });
  return {
    steps,
    ...(table.loop !== undefined ? { loop: table.loop } : {}),
    reset: table.reset !== false,
    ...(table.wrap ? { wrap: true } : {}),
  };
}

function compiledVibrato(inst: Instrument, callRate: number): ProgramVibrato {
  // amplitude factor k = mantissa / 2^(8 + shift), scaled down by the player's triangle peak of 126/128.
  const k = (inst.vibUp[0] / 2 ** (8 + inst.vibUp[1])) * (126 / 128);
  return {
    kind: "semitone", depth: round6(12 * Math.log2(1 + k)), rateHz: round6(inst.vibRate * callRate / 256), delayCalls: inst.vibDelay,
    ...(inst.vibFade ? { fadeCalls: Math.round(65536 / inst.vibFade) } : {}),
  };
}

function compiledSlide(inst: Instrument): ProgramSlide {
  return { kind: "semitone", semitones: inst.slideSemis, calls: inst.slideSpeed };
}

/** Joins consecutive steps with the same key (the compiler splits long steps into runs of equal steps), not across `loop`. */
function joinRuns<S extends { calls: number }>(rows: Array<{ key: string; step: S }>, loop: number | undefined): { steps: S[]; loop?: number } {
  const steps: S[] = [];
  let newLoop: number | undefined;
  let lastKey: string | undefined;
  rows.forEach(({ key, step }, i) => {
    if (i === loop) newLoop = steps.length;
    if (key === lastKey && i !== loop) steps[steps.length - 1]!.calls += step.calls;
    else steps.push({ ...step });
    lastKey = key;
  });
  return { steps, ...(newLoop !== undefined ? { loop: newLoop } : {}) };
}

/**
 * The program of a compiled instrument, for an instrument without a written definition (the voice's own sound, or a
 * built-in library instrument). The compiled tables are already in calls; runs of equal steps that the compiler split
 * at 255 calls are joined again.
 *
 * Approximations: the vibrato depth and rate are read back from the quantised player values, and a fade from its
 * per-call increment. A wavetable `slide_to` step, which the compiler expands to one step per call, is joined back
 * into one step with its written pitch and target.
 *
 * @param callRate Player calls per second (frame rate x speed), used for the vibrato rate.
 */
export function programFromCompiled(inst: Instrument, callRate: number, name?: string): InstrumentProgram {
  const program: InstrumentProgram = {
    ...(name !== undefined ? { name } : {}),
    adsr: adsrOf(inst),
    waveform: canonicalWaveform(inst.wave & 0xf0),
    pulseWidth: pulseRegister(inst.pw),
    ring: (inst.wave & 0x04) !== 0,
    sync: (inst.wave & 0x02) !== 0,
  };
  if (inst.restart) {
    const r = inst.restart;
    program.hardRestart = r.frames === 0 ? "none" : { calls: r.frames, adsr: [r.ad >> 4, r.ad & 15, r.sr >> 4, r.sr & 15], test: r.test, ...(r.silent ? { wave: "none" } : {}) };
  }
  if (inst.wavetable?.length) {
    const rows = inst.wavetable.map((row) => {
      const { frames, hz, calls, ...rest } = row as Record<string, any>;
      void hz; void calls;
      return { key: JSON.stringify(rest), step: waveStep(rest, frames ?? 1) };
    });
    program.wave = { ...joinRuns(rows, inst.waveloop), reset: true };
  }
  const table = <S extends PulseStep | FilterStep>(source: SidwaveRegisterTable | undefined, filter: boolean): TableProgram<S> | undefined => {
    if (!source?.steps.length) return undefined;
    const rows = source.steps.map((step) => {
      const fields: Record<string, number> = step.add ? { add: step.value } : { [filter ? "cutoff" : "set"]: step.value };
      if (step.add && step.cadence && step.cadence > 1) fields.cadence = step.cadence;
      if (filter && step.resonance !== undefined) fields.resonance = step.resonance;
      if (filter && step.type !== undefined) fields.type = step.type;
      return { key: JSON.stringify(fields), step: { ...fields, calls: step.frames } as unknown as S };
    });
    return { ...joinRuns(rows, source.loop), reset: source.reset !== false, ...(source.wrap ? { wrap: true } : {}) };
  };
  const pulse = table<PulseStep>(inst.pulsetable, false);
  if (pulse) program.pulse = pulse;
  const filter = table<FilterStep>(inst.filtertable, true);
  if (filter) program.filter = filter;
  if (inst.vibRate) program.vibrato = compiledVibrato(inst, callRate);
  if (inst.slideSemis) program.slide = compiledSlide(inst);
  if (inst.arp.length) program.arpeggio = { offsets: [...inst.arp], callsPerStep: inst.arpSpeed };
  if (inst.sourceNote !== undefined) program.sourceNote = tablePitch(inst.sourceNote);
  return program;
}
