// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// What the tracker exporters read from the instrument program (program/model.ts): wave, pulse and filter tables as flat step
// lists, and a minimal program for an instrument whose program could not be read.

import type { ExportedInstrument, ExportedWaveStep } from "./events.js";
import { lossText, type TypedLoss } from "./loss.js";
import { isJump, waveformBits, type FilterStep, type InstrumentProgram, type PulseStep, type TableProgram, type WaveStep } from "./program/model.js";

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
  return { steps, ...(mapped === undefined ? {} : { loop: mapped }), droppedJumps: dropped, reset: table.reset };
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
}

/** The wave program in the step form the wave table writers use. Undefined when the instrument has no wave program. */
export function waveSteps(program: InstrumentProgram): FlatWave | undefined {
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

/** A sentence, or a loss typed by the exporter (loss.ts). */
export type ExportLoss = string | TypedLoss;

/** The losses without repeats: two entries with the same sentence are one. */
export function uniqueLosses(losses: readonly ExportLoss[]): ExportLoss[] {
  const seen = new Set<string>();
  return losses.filter((entry) => { const key = lossText(entry); if (seen.has(key)) return false; seen.add(key); return true; });
}
