// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// Reads InstrumentPrograms from compiled instruments, which is what plays. The written definition supplies only what
// the compiled form does not keep: the instrument name, the step boundaries of the authored tables, the written
// vibrato depth and rate when they compile to the player values, portamento and legato.

import { isModern, noteNameToMidi, parseSidwave, type ParsedSidwave, type SidwaveRegisterTable } from "../../sidwave.js";
import {
  arrangeSidwave, mantissaShift, SIDWAVE_HARD_RESTART_FRAMES, SIDWAVE_INSTRUMENT_LIBRARY,
  type Arrangement, type Instrument,
} from "../../sidwaveCompiler.js";
import { resolveCutoff } from "../../sidwaveFilterModel.js";
import { linearizeTables } from "../../sidwave16/tables.js";
import { songDoc } from "../../sidwaveSongs.js";
import {
  canonicalWaveform, waveformBits,
  type FilterStep, type InstrumentProgram, type ProgramVibrato, type PulseStep, type TableProgram, type WaveStep,
} from "./model.js";

type SidModel = ParsedSidwave["sids"][number]["model"];
type Definition = Record<string, any>;
type CompiledRegisterStep = SidwaveRegisterTable["steps"][number];

/** What {@link programFromCompiled} needs besides the compiled instrument. */
export interface CompiledContext {
  /** Player calls per second (frame rate x speed); converts the vibrato rate to Hz. */
  callRate: number;
  /** The score's `speed`. */
  speed: number;
  /** True for SIDWave 1.2 and later (durations of 1.0 and 1.1 instruments are not scaled by speed). */
  modern: boolean;
  /** Score name of the instrument. */
  name?: string;
  /**
   * The parsed definition of `name`. It is used only where it compiles to the given instrument: for the step
   * boundaries of the tables, the written vibrato depth and rate, and for portamento and legato, which the compiled
   * instrument does not hold.
   */
  def?: Definition;
  /** SID model of the voice; resolves the definition's cutoffs in Hz when its tables are matched. */
  model?: SidModel;
  /** The chip's static `$D417` routing nibble when the score names a filter owner. */
  ownerRoute?: number;
}

/** Options of {@link programFromScore}. */
export interface ProgramFromScoreOptions {
  /** Song of a document with `songs` (0-based) for an instrument index. Default 0. */
  song?: number;
  /** The arrangement of that song, when the caller already has it; an instrument index refers to its instrument table. */
  arrangement?: Arrangement;
  /** For an instrument name: the zero-based SID whose model and voice the instrument is compiled for. Default 0. */
  sid?: number;
}

const round6 = (value: number): number => Math.round(value * 1e6) / 1e6;
/** Steps of the compiled wavetable that the compiler splits a long step into hold at most this many calls. */
const WAVE_CHUNK = 255;

function tablePitch(text: string): { rel: number } | { abs: number } {
  return /^[+-]/.test(text) ? { rel: Number(text) } : { abs: noteNameToMidi(text)! };
}

function waveName(raw: unknown): string {
  const bits = waveformBits(String(raw));
  return bits === undefined ? String(raw) : canonicalWaveform(bits);
}

/** The parsed definition of `name`: a score instrument, or a 1.0/1.1 library recipe (the 1.2 library is not exported). */
function definitionOf(doc: ParsedSidwave, name: string | undefined): Definition | undefined {
  if (name === undefined) return undefined;
  if (Object.prototype.hasOwnProperty.call(doc.instruments, name)) return doc.instruments[name];
  const key = name.startsWith("lib:") ? name.slice(4) : undefined;
  return key !== undefined && !isModern(doc) && Object.prototype.hasOwnProperty.call(SIDWAVE_INSTRUMENT_LIBRARY, key) ? SIDWAVE_INSTRUMENT_LIBRARY[key] : undefined;
}

/**
 * The program of instrument `ref` of a parsed score.
 *
 * - A number is an index of the compiled instrument table of the song's arrangement: the program describes that
 *   compiled variant, which is what the notes using it play (a per-note vibrato, a chord, a centred voice or the
 *   filter owner may make it differ from the written instrument).
 * - A name compiles the instrument on its own: one note on a voice that sets nothing, on SID `options.sid`.
 *
 * @throws RangeError for an index outside the instrument table; Error for an unknown name.
 */
export function programFromScore(doc: ParsedSidwave, ref: number | string, options: ProgramFromScoreOptions = {}): InstrumentProgram {
  if (typeof ref === "string") {
    const { arrangement, probe } = compileProbe(doc, ref, options.sid ?? 0);
    return programFromArrangement(probe, arrangement, probeIndex(arrangement), { name: ref, sid: 0, definitions: doc });
  }
  const arrangement = options.arrangement ?? arrangeSidwave(doc.songs ? songDoc(doc, options.song ?? 0) : doc);
  if (!Number.isInteger(ref) || ref < 1 || ref >= arrangement.instruments.length) {
    throw new RangeError(`instrument index ${ref} is outside the compiled instrument table (1..${arrangement.instruments.length - 1})`);
  }
  let name: string | undefined;
  let sid = 0;
  arrangement.voices.some((voice, slot) => voice.notes.some((note) => {
    if (note.inst !== ref) return false;
    name = note.instrumentName;
    sid = Math.floor(slot / 3);
    return true;
  }));
  return programFromArrangement(doc, arrangement, ref, { name, sid });
}

/**
 * The program of compiled instrument `index` of an arrangement of `doc`. The event export uses it with the name and
 * SID of the first note that plays the instrument.
 */
export function programFromArrangement(
  doc: ParsedSidwave, arrangement: Arrangement, index: number, at: { name?: string; sid?: number; definitions?: ParsedSidwave } = {},
): InstrumentProgram {
  const sid = at.sid ?? 0;
  const chip = arrangement.chips?.[sid];
  return programFromCompiled(arrangement.instruments[index]!, {
    callRate: arrangement.fps, speed: doc.speed, modern: isModern(doc), name: at.name,
    // The definition as the compiler sees it: SIDWave 1.6 references and jumps linearised into plain tables.
    def: definitionOf(linearizeTables(at.definitions ?? doc), at.name), model: doc.sids[sid]?.model,
    ...(chip?.owner !== undefined && chip.route !== undefined ? { ownerRoute: chip.route } : {}),
  });
}

/** The compiled instrument of `name` on its own, as {@link programFromScore} compiles it for a name. */
export function compileInstrument(doc: ParsedSidwave, name: string, sid = 0): Instrument {
  const { arrangement } = compileProbe(doc, name, sid);
  return arrangement.instruments[probeIndex(arrangement)]!;
}

/**
 * A one-voice score of the document's version, speed and mode that plays `name` once for 4 beats at 30 BPM, long
 * enough for any hard restart; it has the document's instruments and the model of SID `sid`.
 */
function compileProbe(doc: ParsedSidwave, name: string, sid: number): { probe: ParsedSidwave; arrangement: Arrangement } {
  if (!definitionOf(doc, name) && !name.startsWith("lib:")) throw new Error(`instrument ${JSON.stringify(name)} is not defined in the score`);
  const template = parseSidwave({
    sidwave: doc.version, tempo: 30, mode: doc.song.mode, ...(doc.speed !== 1 ? { speed: doc.speed } : {}),
    instruments: { probe: { waveform: "pulse" } },
    voices: [{ id: 1, instrument: "probe", patterns: { p: { length: 4, groove: ["C4"] } } }],
    timeline: [{ bars: 1, layers: { v1: "p" } }],
  });
  const model = doc.sids[sid]?.model;
  const probe: ParsedSidwave = {
    ...template,
    // SIDWave 1.6 table references and jumps are resolved against the document's own tables before the probe is built.
    instruments: linearizeTables(doc).instruments,
    voices: template.voices.map((voice) => ({ ...voice, instrument: name })),
    sids: template.sids.map((entry) => ({ ...entry, ...(model ? { model } : {}) })),
  };
  return { probe, arrangement: arrangeSidwave(probe) };
}

function probeIndex(arrangement: Arrangement): number {
  return arrangement.voices[0]!.notes[0]!.inst;
}

/**
 * The program of a compiled instrument. Tables, vibrato, slide, arpeggio, hard restart, pulse width, pulse sweep and
 * filter routing come from the compiled values. See {@link CompiledContext.def} for what the definition adds.
 *
 * Without a matching definition, the step boundaries are recovered from the compiled tables: equal neighbouring steps
 * are joined only where the compiler splits one step (a wavetable step after a step of 255 calls, a pulse or filter
 * step after a full chunk) and a glide is joined while its frequency keeps moving by the same amount per call; the
 * vibrato depth, rate and fade are read back from the player values in `exact`.
 */
export function programFromCompiled(inst: Instrument, ctx: CompiledContext): InstrumentProgram {
  const def = ctx.def;
  const factor = ctx.modern ? ctx.speed : 1;
  const program: InstrumentProgram = {
    ...(ctx.name !== undefined ? { name: ctx.name } : {}),
    adsr: [inst.ad >> 4, inst.ad & 15, inst.sr >> 4, inst.sr & 15],
    hardRestart: hardRestartOf(inst),
    waveform: canonicalWaveform(inst.wave & 0xf0),
    pulseWidth: Math.trunc(inst.pw) & 0xfff,
    filterRoute: { filtered: inst.filter !== 0, ...(ctx.ownerRoute !== undefined ? { mask: ctx.ownerRoute } : {}) },
    ring: (inst.wave & 0x04) !== 0,
    sync: (inst.wave & 0x02) !== 0,
  };
  if (inst.pwStep) program.pwmSweep = { step: inst.pwStep, min: inst.pwMin, max: inst.pwMax };
  if (inst.wavetable?.length) program.wave = waveTable(inst, def, factor, ctx.modern);
  const pulse = registerTable(inst.pulsetable, def?.pulsetable, false, ctx);
  if (pulse) program.pulse = pulse as TableProgram<PulseStep>;
  const filter = registerTable(inst.filtertable, def?.filtertable, true, ctx);
  if (filter) program.filter = filter as TableProgram<FilterStep>;
  if (inst.vibRegDepth && inst.vibRegQuarter) program.vibrato = { kind: "register", depth: inst.vibRegDepth, quarterCalls: inst.vibRegQuarter, delayCalls: inst.vibDelay };
  else if (inst.vibRate) program.vibrato = vibratoOf(inst, def?.vibrato, factor, ctx.callRate);
  if (inst.slideAdd) program.slide = { kind: "register", add: inst.slideAdd, wrap: inst.slideWrap === true };
  else if (inst.slideSemis) program.slide = { kind: "semitone", semitones: inst.slideSemis, calls: inst.slideSpeed };
  if (def?.portamento) program.portamento = { kind: "calls", calls: ctx.modern ? Math.min(255, def.portamento * ctx.speed) : def.portamento };
  if (inst.arp.length) program.arpeggio = { offsets: [...inst.arp], callsPerStep: inst.arpSpeed };
  if (def?.legato === true) program.legato = true;
  if (inst.sourceNote !== undefined) program.sourceNote = tablePitch(inst.sourceNote);
  return program;
}

function hardRestartOf(inst: Instrument): InstrumentProgram["hardRestart"] {
  const r = inst.restart;
  // Without a restart entry the stream uses OP.HARDRESTART: SIDWAVE_HARD_RESTART_FRAMES calls of gate-off with ADSR 0.
  if (!r) return { calls: SIDWAVE_HARD_RESTART_FRAMES, adsr: [0, 0, 0, 0], test: false };
  if (!r.frames) return "none";
  return { calls: r.frames, adsr: [r.ad >> 4, r.ad & 15, r.sr >> 4, r.sr & 15], test: r.test, ...(r.silent ? { wave: "none" } : {}) };
}

function waveStep(row: Definition, calls: number): WaveStep {
  return {
    ...(row.wave !== undefined ? { waveform: waveName(row.wave) } : {}),
    gate: row.gate !== false,
    ...(row.ring !== undefined ? { ring: row.ring as boolean } : {}),
    ...(row.sync !== undefined ? { sync: row.sync as boolean } : {}),
    ...(row.test !== undefined ? { test: row.test as boolean } : {}),
    ...(row.reg !== undefined ? { pitch: { reg: row.reg as number } } : row.note !== undefined ? { pitch: tablePitch(String(row.note)) } : {}),
    ...(row.slide_to !== undefined ? { slideTo: tablePitch(String(row.slide_to)) } : {}),
    calls,
  };
}

/** Text of a wavetable step without its timing; equal texts mean equal steps. */
function waveKey(step: Definition): string {
  const { frames, hz, ...rest } = step;
  void frames; void hz;
  return JSON.stringify(rest);
}

/** Groups of compiled steps (index ranges) that form one authored step, or undefined when `def` does not compile to them. */
type Groups = Array<{ from: number; to: number }>;

function waveTable(inst: Instrument, def: Definition | undefined, factor: number, modern: boolean): TableProgram<WaveStep> {
  const compiled = inst.wavetable!;
  const rows = Array.isArray(def?.wavetable) ? def!.wavetable as Definition[] : undefined;
  const groups = (rows && authoredWaveGroups(compiled, inst.waveloop, rows, def!.loop, factor, modern)) ?? recoveredWaveGroups(compiled, inst.waveloop);
  const loopGroup = inst.waveloop === undefined ? undefined : groups.findIndex((g) => g.from === inst.waveloop);
  return {
    steps: groups.map((g) => {
      let calls = 0;
      for (let i = g.from; i < g.to; i++) calls += Number(compiled[i]!.frames ?? 1);
      return waveStep(compiled[g.from]!, calls);
    }),
    ...(loopGroup !== undefined && loopGroup >= 0 ? { loop: loopGroup } : {}),
    reset: true,
  };
}

/** The compiled steps of each authored row, following the compiler's scaleWaveTable; undefined when they differ. */
function authoredWaveGroups(compiled: Definition[], compiledLoop: number | undefined, rows: Definition[], loop: number | undefined, factor: number, modern: boolean): Groups | undefined {
  const groups: Groups = [];
  let at = 0;
  let expectedLoop: number | undefined;
  for (const [r, row] of rows.entries()) {
    if (r === loop) expectedLoop = at;
    const calls = modern ? row.calls ?? (row.frames ?? 1) * factor : row.frames ?? 1;
    const count = !modern ? 1 : row.slide_to !== undefined ? calls : Math.ceil(calls / WAVE_CHUNK);
    let total = 0;
    for (let i = at; i < at + count; i++) {
      const step = compiled[i];
      if (!step || waveKey(step) !== waveKey(row)) return undefined;
      total += Number(step.frames ?? 1);
    }
    if (total !== calls) return undefined;
    groups.push({ from: at, to: at + count });
    at += count;
  }
  return at === compiled.length && expectedLoop === compiledLoop ? groups : undefined;
}

/** Step boundaries without a definition: see programFromCompiled. */
function recoveredWaveGroups(compiled: Definition[], loop: number | undefined): Groups {
  const groups: Groups = [];
  for (let i = 0; i < compiled.length;) {
    const step = compiled[i]!;
    let j = i + 1;
    const same = (k: number) => k < compiled.length && k !== loop && waveKey(compiled[k]!) === waveKey(step);
    if (step.hz !== undefined) {
      // A glide: one step per call, the frequency moving by the same non-zero amount each call.
      const delta = same(j) ? compiled[j]!.hz - step.hz : 0;
      const close = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
      if (delta !== 0) while (same(j) && close(compiled[j]!.hz - compiled[j - 1]!.hz, delta)) j += 1;
    } else {
      while (Number(compiled[j - 1]!.frames ?? 1) === WAVE_CHUNK && same(j)) j += 1;
    }
    groups.push({ from: i, to: j });
    i = j;
  }
  return groups;
}

/** The compiled steps of a pulse or filter table, as the compiler's scaleRegisterTable writes them. */
function expectedRegisterSteps(table: SidwaveRegisterTable, ctx: CompiledContext): Array<{ value: number; add: boolean; frames: number; cadence: number; row: number }> | undefined {
  const out: Array<{ value: number; add: boolean; frames: number; cadence: number; row: number }> = [];
  for (const [row, step] of table.steps.entries()) {
    if (!ctx.modern) {
      out.push({ value: step.value, add: step.add, frames: step.frames, cadence: 1, row });
      continue;
    }
    const factor = step.calls ? 1 : ctx.speed;
    const calls = step.calls ?? step.frames * factor;
    let value: number;
    try {
      value = step.hz ? resolveCutoff(step.hz, ctx.model, "$.instruments.filtertable.cutoff") : step.value;
    } catch {
      return undefined;
    }
    const cadence = step.add && value % factor !== 0 ? factor : 1;
    if (step.add && cadence === 1) value /= factor;
    const chunk = Math.floor(255 / cadence) * cadence;
    for (let left = calls; left > 0; left -= chunk) out.push({ value, add: step.add, frames: Math.min(left, chunk), cadence, row });
  }
  return out;
}

function registerTable(
  table: SidwaveRegisterTable | undefined, authored: SidwaveRegisterTable | undefined, filter: boolean, ctx: CompiledContext,
): TableProgram<PulseStep | FilterStep> | undefined {
  if (!table?.steps.length) return undefined;
  const steps = table.steps;
  const key = (s: CompiledRegisterStep) => JSON.stringify([s.value, s.add, s.cadence ?? 1, filter ? s.resonance : 0, filter ? s.type : 0,
    filter ? s.route : undefined, filter ? s.voice3Off : undefined]);
  let groups: Groups | undefined;
  const expected = authored ? expectedRegisterSteps(authored, ctx) : undefined;
  if (expected && expected.length === steps.length && expected.every((e, i) => {
    const s = steps[i]!;
    return e.value === s.value && e.add === s.add && e.frames === s.frames && e.cadence === (s.cadence ?? 1);
  })) {
    groups = [];
    expected.forEach((e, i) => {
      if (i > 0 && expected[i - 1]!.row === e.row) groups![groups!.length - 1]!.to = i + 1;
      else groups!.push({ from: i, to: i + 1 });
    });
    // One group per authored row, so the authored loop row is the group of the same index.
    if (table.loop !== (authored!.loop === undefined ? undefined : groups[authored!.loop]?.from)) groups = undefined;
  }
  if (!groups) {
    groups = [];
    for (let i = 0; i < steps.length;) {
      let j = i + 1;
      const chunk = Math.floor(255 / (steps[i]!.cadence ?? 1)) * (steps[i]!.cadence ?? 1);
      while (j < steps.length && j !== table.loop && steps[j - 1]!.frames === chunk && key(steps[j]!) === key(steps[i]!)) j += 1;
      groups.push({ from: i, to: j });
      i = j;
    }
  }
  const loopGroup = table.loop === undefined ? -1 : groups.findIndex((g) => g.from === table.loop);
  return {
    steps: groups.map((g) => {
      const s = steps[g.from]!;
      let calls = 0;
      for (let i = g.from; i < g.to; i++) calls += steps[i]!.frames;
      const extra: Partial<FilterStep> = filter ? {
        ...(s.resonance !== undefined ? { resonance: s.resonance } : {}), ...(s.type !== undefined ? { type: s.type } : {}),
        // SIDWave 1.6: the routing as the $D417 mask (channel n is bit n-1) and the voice-3 mute bit.
        ...(s.route !== undefined ? { route: s.route.reduce((bits, channel) => bits | (1 << (channel - 1)), 0) } : {}),
        ...(s.voice3Off !== undefined ? { voice3Off: s.voice3Off } : {}),
      } : {};
      if (s.add) return { add: s.value, ...(s.cadence && s.cadence > 1 ? { cadence: s.cadence } : {}), ...extra, calls };
      return { [filter ? "cutoff" : "set"]: s.value, ...extra, calls } as PulseStep | FilterStep;
    }),
    ...(loopGroup >= 0 ? { loop: loopGroup } : {}),
    reset: table.reset !== false,
    ...(table.wrap ? { wrap: true } : {}),
  };
}

function vibratoOf(inst: Instrument, written: Definition | undefined, factor: number, callRate: number): ProgramVibrato {
  const exact = {
    up: [...inst.vibUp] as [number, number], down: [...inst.vibDown] as [number, number], rate: inst.vibRate,
    ...(inst.vibFade ? { fade: inst.vibFade } : {}),
  };
  if (written) {
    // The written vibrato, if it compiles to exactly these player values (as buildInstrument).
    const depth = Number(written.depth);
    const fadeCalls = written.fade ? Number(written.fade) * factor : undefined;
    const same = JSON.stringify(mantissaShift((128 / 126) * (Math.pow(2, depth / 12) - 1))) === JSON.stringify(inst.vibUp)
      && JSON.stringify(mantissaShift((128 / 126) * (1 - Math.pow(2, -depth / 12)))) === JSON.stringify(inst.vibDown)
      && Math.max(1, Math.min(255, Math.round((256 * Number(written.rate)) / callRate))) === inst.vibRate
      && Math.min(255, Number(written.delay ?? 0) * factor) === inst.vibDelay
      && (fadeCalls === undefined ? !inst.vibFade : Math.ceil(65536 / fadeCalls) === inst.vibFade);
    if (same) {
      return { kind: "semitone", depth, rateHz: Number(written.rate), delayCalls: inst.vibDelay, ...(fadeCalls ? { fadeCalls } : {}), exact };
    }
  }
  // Read back: amplitude factor k = mantissa / 2^(8 + shift), scaled down by the triangle peak of 126/128.
  const k = (inst.vibUp[0] / 2 ** (8 + inst.vibUp[1])) * (126 / 128);
  let fadeCalls: number | undefined;
  if (inst.vibFade) {
    // The smallest call count whose increment is vibFade.
    fadeCalls = Math.max(1, Math.ceil(65536 / inst.vibFade));
    while (fadeCalls > 1 && Math.ceil(65536 / (fadeCalls - 1)) === inst.vibFade) fadeCalls -= 1;
  }
  return {
    kind: "semitone", depth: round6(12 * Math.log2(1 + k)), rateHz: round6(inst.vibRate * callRate / 256), delayCalls: inst.vibDelay,
    ...(fadeCalls ? { fadeCalls } : {}), exact,
  };
}
