// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// What the tracker exporters read from the instrument program (program/model.ts): wave, pulse and filter tables as flat step
// lists, and a minimal program for an instrument whose program could not be read.

import type { ExportedInstrument, ExportedWaveStep } from "./events.js";
import { lossText, type TypedLoss } from "./loss.js";
import { isJump, waveformBits, type FilterStep, type InstrumentProgram, type ProgramVibrato, type PulseStep, type TableProgram, type WaveStep } from "./program/model.js";

/** The program of an instrument; a minimal one (waveform, ADSR, pulse width, vibrato and routing) when it could not be read. */
export function programOf(inst: ExportedInstrument): InstrumentProgram {
  if (inst.program) return inst.program;
  return {
    adsr: inst.adsr, hardRestart: { calls: 2, adsr: [0, 0, 0, 0], test: false }, waveform: inst.waveform, pulseWidth: inst.pulseWidth ?? 2048,
    filterRoute: { filtered: inst.filterRouted }, ring: inst.ring, sync: inst.sync,
    ...(inst.arpeggio ? { arpeggio: inst.arpeggio } : {}),
    ...(inst.vibrato ? { vibrato: { kind: "semitone" as const, depth: inst.vibrato.depthSemitones, rateHz: inst.vibrato.rateHz, delayCalls: inst.vibrato.delayCalls } } : {}),
    ...(inst.slide ? { slide: { kind: "semitone" as const, semitones: inst.slide.semitones, calls: inst.slide.speed } } : {}),
  };
}

/** A table without jump steps: playback continues at step `loop` after the last step, or stays on it. */
export interface FlatTable<S> {
  steps: S[];
  loop?: number;
  /** Jump steps that were not at the end of the table; they are left out. */
  droppedJumps: number;
  reset: boolean;
  /** A pulse table that starts from the current width of the voice. */
  continue?: boolean;
}

/** The steps of a table program. A jump step at the end becomes the loop target; other jump steps are counted and left out. */
export function flatTable<S extends object>(table: TableProgram<S> | undefined): FlatTable<S> | undefined {
  if (!table || table.steps.length === 0) return undefined;
  const steps: S[] = [];
  let loop = table.loop;
  let dropped = 0;
  const remap: number[] = [];
  table.steps.forEach((step, i) => {
    remap[i] = steps.length;
    if (!isJump(step)) { steps.push(step); return; }
    if (i === table.steps.length - 1) loop = step.jump; else dropped++;
  });
  if (steps.length === 0) return undefined;
  const mapped = loop === undefined ? undefined : Math.min(remap[loop] ?? steps.length - 1, steps.length - 1);
  return { steps, ...(mapped === undefined ? {} : { loop: mapped }), droppedJumps: dropped, reset: table.reset, ...(table.continue ? { continue: true } : {}) };
}

/** A pulse step per call of an add step that has a cadence: the add per call is `add / cadence`. */
export function perCall(step: { add?: number; cadence?: number }): number {
  const add = step.add ?? 0;
  const cadence = step.cadence ?? 1;
  return cadence > 1 ? add / cadence : add;
}

/** A pulse table as flat steps with the add of every call; true in `approximate` when a cadence or an add had to be rounded. */
export function pulseTable(program: InstrumentProgram): FlatTable<PulseStep> | undefined {
  return flatTable(program.pulse);
}

/** A filter table as flat steps. */
export function filterTable(program: InstrumentProgram): FlatTable<FilterStep> | undefined {
  return flatTable(program.filter);
}

export interface FlatWave {
  steps: ExportedWaveStep[];
  loop?: number;
  /** Steps whose pitch cannot be written as an offset or absolute note (`reg`, `hold`) or that glide (`slideTo`). */
  approximated: number;
  /** Set when the steps carry the instrument's slide: `exact` for a slide in whole semitones, `approx` for a slide in register units. */
  slide?: "exact" | "approx";
}

export interface WaveStepOptions {
  /** False: the wave program without the slide of the instrument, for a table that cannot hold the program with the slide. */
  slide?: boolean;
}

/**
 * The wave program in the step form the wave table writers use, with the slide of the instrument added to its pitch steps. Undefined when
 * the instrument has neither.
 */
export function waveSteps(program: InstrumentProgram, options: WaveStepOptions = {}): FlatWave | undefined {
  const wave = ownSteps(program);
  const slide = options.slide === false ? undefined : slideSteps(program);
  return wave && slide ? addSlide(wave, slide) ?? wave : wave ?? slide;
}

/** The wave program of the instrument alone. */
function ownSteps(program: InstrumentProgram): FlatWave | undefined {
  const flat = flatTable<WaveStep>(program.wave);
  if (!flat) return undefined;
  let approximated = 0;
  const steps = flat.steps.map((step): ExportedWaveStep => {
    const out: ExportedWaveStep = { gate: step.gate, calls: step.calls };
    if (step.waveform !== undefined) { const bits = waveformBits(step.waveform); if (bits) out.waveform = step.waveform; }
    if (step.ring !== undefined) out.ring = step.ring;
    if (step.sync !== undefined) out.sync = step.sync;
    if (step.test) out.test = true;
    if (step.pitch && typeof step.pitch === "object") {
      if ("rel" in step.pitch) { if (step.pitch.rel !== 0) out.offset = step.pitch.rel; } else if ("abs" in step.pitch) out.absolute = step.pitch.abs; else approximated++;
    } else if (step.pitch === "hold") approximated++;
    if (step.slideTo) approximated++;
    return out;
  });
  // A single step that only restates the instrument's own waveform and flags is not a table (the same rule as `ExportedInstrument.tables.wave`).
  const only = steps.length === 1 ? steps[0]! : undefined;
  const restates = only && only.gate && !only.test && only.offset === undefined && only.absolute === undefined
    && (only.waveform === undefined || waveformBits(only.waveform) === waveformBits(program.waveform))
    && (only.ring === undefined || only.ring === program.ring) && (only.sync === undefined || only.sync === program.sync) && approximated === 0;
  if (restates) return undefined;
  return { steps, ...(flat.loop === undefined ? {} : { loop: flat.loop }), approximated };
}

/**
 * The frequency register units per call of a slide that a format with a slide command (one command per row) writes on the row of the
 * note, exactly as it is; undefined for a slide in semitones and for an instrument whose arpeggio or vibrato takes the command.
 */
export function slideCommand(program: InstrumentProgram): number | undefined {
  if (program.slide?.kind !== "register" || program.slide.add === 0 || program.vibrato || (program.arpeggio && program.arpeggio.offsets.length > 1)) return undefined;
  return Math.max(-0x7fff, Math.min(0x7fff, Math.round(program.slide.add)));
}

/** Longest slide, in calls, that is written into the steps of a wave program. */
const MAX_SLIDE_CALLS = 512;

/**
 * The wave program with a slide added to it. The player adds the slide to the pitch of the running wave step, so the steps that play during
 * the slide are unrolled call by call and carry its offset; after the slide the program goes on where it is. Undefined for a slide that is
 * too long to unroll.
 */
function addSlide(wave: FlatWave, slide: FlatWave): FlatWave | undefined {
  const offsets = slide.steps.slice(0, -1).flatMap((step) => Array.from({ length: step.calls }, () => step.offset ?? 0));
  const end = slide.steps[slide.steps.length - 1]!.offset ?? 0;
  if (offsets.length > MAX_SLIDE_CALLS) return undefined;
  const moved = (step: ExportedWaveStep, by: number, calls: number): ExportedWaveStep => {
    const { offset, absolute, ...rest } = step;
    if (absolute !== undefined) return { ...rest, absolute: absolute + by, calls };
    const sum = (offset ?? 0) + by;
    return { ...rest, ...(sum === 0 ? {} : { offset: sum }), calls };
  };
  const last = wave.steps.length - 1;
  const steps: ExportedWaveStep[] = [];
  let index = 0, played = 0, before = "";
  for (const by of offsets) {
    const key = `${index}:${by}`;
    if (key === before && played > 0) steps[steps.length - 1]!.calls++; else steps.push(moved(wave.steps[index]!, by, 1));
    before = key;
    if (++played < wave.steps[index]!.calls) continue;
    if (index === last && wave.loop === undefined) { played = 1; continue; }
    played = 0;
    index = index === last ? wave.loop! : index + 1;
  }
  let loop: number | undefined;
  const add = (from: number, skip: number): void => {
    for (let i = from; i <= last; i++) {
      if (i === wave.loop && (i !== from || skip === 0)) loop = steps.length;
      steps.push(moved(wave.steps[i]!, end, wave.steps[i]!.calls - (i === from ? skip : 0)));
    }
  };
  add(index, Math.min(played, wave.steps[index]!.calls - 1));
  if (wave.loop !== undefined && loop === undefined) add(wave.loop, 0);
  return { steps, ...(loop === undefined ? {} : { loop }), approximated: wave.approximated, slide: slide.slide! };
}

/** A sentence, or a loss typed by the exporter (loss.ts). */
export type ExportLoss = string | TypedLoss;

/** The losses without repeats: two entries with the same sentence are one. */
export function uniqueLosses(losses: readonly ExportLoss[]): ExportLoss[] {
  const seen = new Set<string>();
  return losses.filter((entry) => { const key = lossText(entry); if (seen.has(key)) return false; seen.add(key); return true; });
}

/** Semitone steps within which a slide in register units is written. */
const SLIDE_RANGE = 24;

/**
 * The slide of an instrument without a wave program as wave steps with a pitch offset: a slide in semitones starts `semitones` below the
 * note and reaches it after `calls` (SIDWave `slide: { depth, speed }`), one step per semitone. A slide in register units (SIDWave
 * `slide: { add }`) adds `add` to the frequency register on every call; its pitch change depends on the note, so it is written for a
 * note near C4 and held after 24 semitones. Undefined when there is no slide, or when the slide has no steps.
 */
function slideSteps(program: InstrumentProgram): FlatWave | undefined {
  const slide = program.slide;
  if (!slide) return undefined;
  const steps: ExportedWaveStep[] = [];
  if (slide.kind === "semitone") {
    const distance = Math.abs(Math.round(slide.semitones));
    if (distance === 0 || slide.calls < 1) return undefined;
    const direction = Math.sign(slide.semitones);
    const per = Math.max(1, Math.round(slide.calls / distance));
    for (let k = 0; k < distance; k++) steps.push({ gate: true, offset: -direction * (distance - k), calls: per });
    steps.push({ gate: true, calls: 1 });
    return { steps, loop: steps.length - 1, approximated: 0, slide: "exact" };
  }
  const referenceRegister = (261.6256 * 16_777_216) / 985_248;
  const semitonesPerCall = 12 * Math.log2((referenceRegister + Math.abs(slide.add)) / referenceRegister);
  if (slide.add === 0 || semitonesPerCall <= 0) return undefined;
  const callsPerSemitone = Math.max(1, Math.round(1 / semitonesPerCall));
  const direction = Math.sign(slide.add);
  const stepCount = Math.min(SLIDE_RANGE, Math.max(1, Math.round(255 / callsPerSemitone)));
  steps.push({ gate: true, calls: callsPerSemitone });
  for (let k = 1; k <= stepCount; k++) steps.push({ gate: true, offset: direction * k, calls: callsPerSemitone });
  return { steps, loop: steps.length - 1, approximated: 0, slide: "approx" };
}

/** A vibrato in semitones and hertz, the form the tracker formats hold. */
export interface SemitoneVibrato { depth: number; rateHz: number; delayCalls: number; fadeCalls?: number }

/**
 * The vibrato in semitones. A vibrato in register units (SIDWave `depth_reg`) swings the frequency register by +-`depth` with a quarter period
 * of `quarterCalls`; its depth in semitones depends on the note, so it is computed at `midi` (middle C when the format applies one vibrato
 * to every note, as SID-Wizard does with a pitch-compensated amplitude).
 */
export function vibratoInSemitones(vibrato: ProgramVibrato, callRate: number, midi = 60): SemitoneVibrato {
  if (vibrato.kind === "semitone") return { depth: vibrato.depth, rateHz: vibrato.rateHz, delayCalls: vibrato.delayCalls, ...(vibrato.fadeCalls ? { fadeCalls: vibrato.fadeCalls } : {}) };
  const register = (440 * 2 ** ((midi - 69) / 12) * 16_777_216) / 985_248;
  return { depth: 12 * Math.log2(1 + vibrato.depth / register), rateHz: callRate / (4 * Math.max(1, vibrato.quarterCalls)), delayCalls: vibrato.delayCalls };
}
