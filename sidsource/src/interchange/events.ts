// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDSource Player Exception.
// Structured event export: a parsed score as a JSON event list. The MIDI and MusicXML exporters build on it.

import { noteNameToMidi, type ParsedSidSource, type SidSourceSetFields } from "../sidsource.js";
import { songDoc } from "../sidSourceSongs.js";
import { arrangeSidSource, type ArrangedNote, type Arrangement, type Instrument } from "../sidSourceCompiler.js";
import { programFromArrangement } from "./program/fromScore.js";
import type { InstrumentProgram } from "./program/model.js";

export const EVENT_SCHEMA = "sidsource.events/1";
export const DEFAULT_PPQ = 480;

export interface ExportedTempo { tick: number; time: number; bpm: number }
export interface ExportedTimeSignature { tick: number; time: number; bar: number; numerator: number; denominator: number }
export interface ExportedSection { index: number; name?: string; bar: number; bars: number; tick: number; time: number }

export interface ExportedInstrument {
  /** Index in the compiled instrument table; notes refer to it. Instrument 0 is the neutral placeholder and is not exported. */
  index: number;
  /** Score name of the instrument, `lib:` prefix for the built-in library, when a note names one. */
  name?: string;
  waveform: string;
  adsr: [number, number, number, number];
  pulseWidth?: number;
  vibrato?: { depthSemitones: number; rateHz: number; delayCalls: number };
  arpeggio?: { offsets: number[]; callsPerStep: number };
  slide?: { semitones: number; speed: number };
  ring: boolean;
  sync: boolean;
  filterRouted: boolean;
  /** True when a wavetable (more than one step, or a step that changes pitch, ring or sync; a single step that only restates the waveform is not), pulse table or filter table changes the sound after the note starts. */
  tables: { wave: boolean; pulse: boolean; filter: boolean };
  /** The wavetable program, when `tables.wave` is true: one entry per step, in player calls (a step holds its values for `calls` calls; the last step, or the step `waveLoop`, repeats). */
  wavetable?: ExportedWaveStep[];
  /** Index of the step the program loops back to; the program stays on its last step when absent. */
  waveLoop?: number;
  /**
   * The complete program of this compiled instrument (`index`), as it plays: tables, vibrato, slide, portamento, hard
   * restart and routing in player calls. The written definition supplies only names, step boundaries and written
   * units; see `program/model.ts`. Absent only when the program could not be read; the export then reports a loss.
   */
  program?: InstrumentProgram;
}
export interface ExportedWaveStep {
  /** Waveform name as in `ExportedInstrument.waveform`; absent: the instrument's own waveform. */
  waveform?: string;
  ring?: boolean;
  sync?: boolean;
  test?: boolean;
  gate: boolean;
  /** Semitones added to the note. */
  offset?: number;
  /** Absolute MIDI note. */
  absolute?: number;
  calls: number;
}

export interface ExportedNoteEffects {
  legato?: boolean;
  accented?: boolean;
  /** Pitch glide: the note starts at `from` and reaches its pitch after `seconds`. */
  bend?: { from: number; to: number; seconds: number };
  /** Frames after the note start at which the gate closes early (SIDSource `gate_off`), in seconds. */
  gateOffSeconds?: number;
  chord?: { offsets: number[]; callsPerStep: number };
  /** `set.slide` changes on the note's ties: from `seconds` after the note start, `add` frequency register units per call (0 stops). */
  slides?: Array<{ seconds: number; add: number }>;
  /** `set` on the note's ties: the written fields and their start, in seconds after the note start. */
  sets?: Array<{ seconds: number; fields: SidSourceSetFields }>;
}

export interface ExportedNote {
  id: number;
  /** Index into `voices`. */
  voice: number;
  pitch: number;
  /** MIDI velocity 1..127 derived from the sustain level and the SID volume; see doc/interchange.md. */
  velocity: number;
  velocityBasis: "sustain" | "default";
  instrument: number;
  on: { tick: number; time: number };
  off: { tick: number; time: number };
  durationTicks: number;
  /** Offset of the sounding pitch from the equal-tempered `pitch` in cents (tuning, detune, note cents). */
  cents?: number;
  /** Where the gate closes when `gate_off` closes it before `off`. */
  release?: { tick: number; time: number };
  percussion?: boolean;
  /** Name of the percussion instrument when the note is a drum hit. */
  drum?: string;
  effects?: ExportedNoteEffects;
}

export type ExportedEvent =
  | { type: "noteOn"; tick: number; time: number; voice: number; note: number; pitch: number; velocity: number }
  | { type: "noteOff"; tick: number; time: number; voice: number; note: number; pitch: number }
  | { type: "tempo"; tick: number; time: number; bpm: number }
  | { type: "timeSignature"; tick: number; time: number; numerator: number; denominator: number };

export interface ExportedVoice {
  index: number;
  /** Declared voice id of the score. */
  id: number;
  name?: string;
  role?: string;
  /** Zero-based SID and channel (1..3) the voice plays on. */
  sid: number;
  channel: number;
  kind: "pitched" | "drums";
  notes: ExportedNote[];
  /**
   * Only for a score with `tracks`, where every voice repeats on its own: the times, in seconds, of the end of the first pass
   * and of the point where the voice continues. With `once` the voice stays silent from `start`, which equals `end`.
   */
  loop?: { start: number; end: number; once?: true };
}

export interface ExportedScore {
  schema: typeof EVENT_SCHEMA;
  title: string;
  author?: string;
  copyright?: string;
  mode: "PAL" | "NTSC";
  song: number;
  ppq: number;
  /** Player calls per second. Times are exact multiples of one call at this rate. */
  callRate: number;
  durationSeconds: number;
  totalTicks: number;
  tempoMap: ExportedTempo[];
  timeSignatures: ExportedTimeSignature[];
  sections: ExportedSection[];
  instruments: ExportedInstrument[];
  voices: ExportedVoice[];
  /** The loop point, for a score whose `loop_to` names a later section than the first. */
  loop?: { tick: number; time: number };
  /** All note and meta events in time order (note-offs before note-ons at the same tick). */
  events: ExportedEvent[];
  /** What the export leaves out or approximates for this score. */
  losses: string[];
}

export interface EventExportOptions {
  /** Song of a document with `songs` (0-based). Default 0. */
  song?: number;
  /** Ticks per quarter note, 24..9600. Default 480. */
  ppq?: number;
  /**
   * Declared voice ids to export; the other voices are left out. Set by the convert hub's ScorePlan after it has
   * ranked the voices for a target with a voice limit. Default: all voices.
   */
  voiceIds?: readonly number[];
  /**
   * The event export of this song at the same `ppq`, already computed by the caller (the convert hub computes it once
   * for the plan and the exporter). It is returned instead of a new export, restricted to `voiceIds` when given.
   */
  source?: ExportedScore;
}

const round6 = (value: number): number => Math.round(value * 1e6) / 1e6;
/** Beat grid used to snap derived tick positions: 1/24 beat covers 32nd notes, 16th notes and triplets. */
const GRID = 24;

export function waveformName(wave: number): string {
  const names: string[] = [];
  if (wave & 0x10) names.push("triangle");
  if (wave & 0x20) names.push("saw");
  if (wave & 0x40) names.push("pulse");
  if (wave & 0x80) names.push("noise");
  return names.length ? names.join("+") : "none";
}

function vibratoDepth(mantissa: number, shift: number): number {
  const k = (mantissa / 2 ** (8 + shift)) * (126 / 128);
  return round6(12 * Math.log2(1 + k));
}

function describeInstrument(inst: Instrument, index: number, fps: number, name: string | undefined, speedOf = 1): ExportedInstrument {
  const out: ExportedInstrument = {
    index,
    ...(name ? { name } : {}),
    waveform: waveformName(inst.wave),
    adsr: [inst.ad >> 4, inst.ad & 15, inst.sr >> 4, inst.sr & 15],
    ring: !!(inst.wave & 0x04),
    sync: !!(inst.wave & 0x02),
    filterRouted: !!inst.filter,
    tables: { wave: (inst.wavetable?.length ?? 0) > 1 || !!inst.wavetable?.some((step) => step.note !== undefined || step.ring !== undefined || step.sync !== undefined), pulse: !!inst.pulsetable?.steps.length, filter: !!inst.filtertable?.steps.length },
  };
  if (inst.wave & 0x40) out.pulseWidth = inst.pw;
  if (out.tables.wave && inst.wavetable) {
    out.wavetable = inst.wavetable.map((step): ExportedWaveStep => {
      const text = step.note === undefined ? undefined : String(step.note);
      return {
        ...(step.wave === undefined ? {} : { waveform: String(step.wave) }), ...(step.ring ? { ring: true } : {}), ...(step.sync ? { sync: true } : {}), ...(step.test ? { test: true } : {}),
        gate: step.gate !== false,
        ...(text === undefined ? {} : /^[+-]/.test(text) ? { offset: Number(text) } : { absolute: noteNameToMidi(text)! }),
        calls: step.calls ?? (step.frames ?? 1) * speedOf,
      };
    });
    if (inst.waveloop !== undefined) out.waveLoop = inst.waveloop;
  }
  if (inst.vibRate) {
    out.vibrato = { depthSemitones: vibratoDepth(inst.vibUp[0], inst.vibUp[1]), rateHz: round6(inst.vibRate * fps / 256), delayCalls: inst.vibDelay };
  }
  if (inst.arp.length) out.arpeggio = { offsets: inst.arp, callsPerStep: inst.arpSpeed };
  if (inst.slideSemis) out.slide = { semitones: inst.slideSemis, speed: inst.slideSpeed };
  return out;
}

/** Converts seconds to quarter-note beats against the arrangement's tempo curve. */
export function makeBeatMapper(arr: Arrangement, songTempo: number): { beatAt: (seconds: number) => number; fps: number } {
  const clock = arr.clock;
  const fps = arr.fps;
  if (!clock) return { fps, beatAt: (seconds) => seconds * songTempo / 60 };
  const sections = clock.sections;
  const beatAt = (seconds: number): number => {
    let item = sections[sections.length - 1]!;
    for (const candidate of sections) if (seconds < candidate.endTime) { item = candidate; break; }
    const tempo = typeof item.section.tempo === "number" ? item.section.tempo : songTempo;
    const length = item.endBeat - item.startBeat;
    const slope = typeof item.section.tempo === "object" ? (item.section.tempo.to - tempo) / length : 0;
    const t = seconds - item.startTime;
    if (!slope) return item.startBeat + t * tempo / 60;
    // Inverse of seconds = 60 * ln(1 + slope * beats / tempo) / slope.
    return item.startBeat + tempo * (Math.exp(t * slope / 60) - 1) / slope;
  };
  return { fps, beatAt };
}

function parseSig(sig: string | undefined, beats: number): { numerator: number; denominator: number } {
  const match = sig === undefined ? null : /^(\d+)\/(\d+)$/.exec(sig);
  if (match) return { numerator: Number(match[1]), denominator: Number(match[2]) };
  return Number.isInteger(beats) ? { numerator: beats, denominator: 4 } : { numerator: Math.round(beats * 2), denominator: 8 };
}

/** How far the pitch that the player writes for `midi` is from equal temperament at A4 = 440 Hz, in cents. */
function tuningCents(doc: ParsedSidSource, midi: number): number {
  const tuning = doc.tuning;
  if (!tuning) return 0;
  const exact = tuning.registers.find(([note]) => note === midi)?.[1];
  if (exact === undefined) return tuning.cents + (tuning.classes?.[midi % 12] ?? 0);
  const even = 440 * 2 ** ((midi - 69) / 12) * 16_777_216 / (doc.song.mode === "NTSC" ? 1_022_727 : 985_248);
  return 1200 * Math.log2(exact / even);
}

function velocityOf(note: ArrangedNote, inst: Instrument): { velocity: number; basis: "sustain" | "default" } {
  const sustain = note.sustain ?? (inst.sr >> 4);
  const volume = note.volume === undefined ? 1 : Math.max(0, Math.min(15, note.volume)) / 15;
  if (sustain > 0) return { velocity: Math.max(1, Math.min(127, Math.round(127 * sustain / 15 * volume))), basis: "sustain" };
  return { velocity: Math.max(1, Math.min(127, Math.round(100 * volume))), basis: "default" };
}

/** Exports one song of a parsed score as a structured event list. */
export function exportEvents(doc: ParsedSidSource, options: EventExportOptions = {}): ExportedScore {
  const { source, voiceIds, ...rest } = options;
  const base = source && (rest.ppq === undefined || rest.ppq === source.ppq) ? source : buildEvents(doc, rest);
  return voiceIds === undefined ? base : selectVoices(base, voiceIds);
}

/** The export restricted to the listed declared voice ids; voices and notes are renumbered, the other fields are shared. */
export function selectVoices(score: ExportedScore, voiceIds: readonly number[]): ExportedScore {
  const keep = new Set(voiceIds);
  const remap = new Map<number, number>();
  const voices = score.voices.filter((v) => keep.has(v.id)).map((v, i) => {
    remap.set(v.index, i);
    return { ...v, index: i, notes: v.notes.map((n) => ({ ...n, voice: i })) };
  });
  const events = score.events.filter((e) => !("voice" in e) || remap.has(e.voice)).map((e) => ("voice" in e ? { ...e, voice: remap.get(e.voice)! } : e));
  const used = new Set(voices.flatMap((v) => v.notes.map((n) => n.instrument)));
  return { ...score, voices, events, instruments: score.instruments.filter((i) => used.has(i.index)) };
}

function buildEvents(doc: ParsedSidSource, options: EventExportOptions): ExportedScore {
  const ppq = options.ppq ?? DEFAULT_PPQ;
  if (!Number.isInteger(ppq) || ppq < 24 || ppq > 9600) throw new RangeError("ppq must be an integer from 24 to 9600");
  const song = options.song ?? 0;
  if (doc.songs ? !Number.isInteger(song) || song < 0 || song >= doc.songs.length : song !== 0) {
    throw new RangeError(`song ${song} does not exist; the score has ${doc.songs?.length ?? 1}`);
  }
  const view = doc.songs ? songDoc(doc, song) : doc;
  const arr = arrangeSidSource(view);
  const songTempo = view.song.tempo;
  const timeline = view.timeline;
  const { beatAt, fps } = makeBeatMapper(arr, songTempo);
  const peakTempo = Math.max(songTempo, ...(arr.clock?.sections.map((item) => Math.max(
    typeof item.section.tempo === "number" ? item.section.tempo : songTempo, item.endTempo)) ?? []));
  const halfFrame = 0.5 * peakTempo / (fps * 60) + 1e-9; // half a player call in beats at the fastest tempo
  const snap = (beat: number, toleranceBeats: number): number => {
    const grid = Math.round(beat * GRID) / GRID;
    return Math.abs(grid - beat) <= toleranceBeats ? grid : beat;
  };
  const tickOf = (frame: number): number => {
    const beat = beatAt(frame / fps);
    return Math.round(snap(beat, halfFrame) * ppq);
  };
  const losses: string[] = [];
  if (arr.globalTables) losses.push("The global_table (per-call values of the filter and volume registers) is not exported.");
  if (arr.instruments.some((inst) => inst.wavetable?.some((step) => step.wave === "none"))) {
    losses.push("Tracker formats do not write wavetable steps without a waveform (wave: none); such a step uses the instrument's waveform there.");
  }

  // Tempo map and time signatures.
  const tempoMap: ExportedTempo[] = [];
  const timeSignatures: ExportedTimeSignature[] = [];
  const sections: ExportedSection[] = [];
  const ramps: Array<{ start: number; end: number; tempo: number; slope: number }> = [];
  const pushTempo = (beat: number, seconds: number, bpm: number) => {
    const value = round6(bpm);
    const last = tempoMap[tempoMap.length - 1];
    if (last && last.bpm === value) return;
    tempoMap.push({ tick: Math.round(beat * ppq), time: round6(seconds), bpm: value });
  };
  const legacyMeter = doc.song.meterSig;
  if (arr.clock) {
    let bar = 1;
    for (const item of arr.clock.sections) {
      const tempo = typeof item.section.tempo === "number" ? item.section.tempo : songTempo;
      const length = item.endBeat - item.startBeat;
      if (typeof item.section.tempo === "object") {
        const slope = (item.section.tempo.to - tempo) / length;
        for (let beat = item.startBeat; beat < item.endBeat - 1e-9; beat += 1) pushTempo(beat, item.at(beat), tempo + slope * (beat - item.startBeat));
        ramps.push({ start: item.startBeat, end: item.endBeat, tempo, slope });
        losses.push("Tempo ramps are exported as one tempo change per beat and one per note start inside the ramp; between two entries the tempo is constant.");
      } else pushTempo(item.startBeat, item.startTime, tempo);
      const meter = item.section.meter ?? legacyMeter;
      const beatsPerBar = meter?.beats ?? doc.song.meter;
      const sig = parseSig(meter?.sig, beatsPerBar);
      const last = timeSignatures[timeSignatures.length - 1];
      if (!last || last.numerator !== sig.numerator || last.denominator !== sig.denominator) {
        timeSignatures.push({ tick: Math.round(item.startBeat * ppq), time: round6(item.startTime), bar, ...sig });
      }
      const sectionBars = Math.round(length / beatsPerBar);
      const rawIndex = item.index;
      sections.push({ index: rawIndex, ...(item.section.section ? { name: item.section.section } : {}), bar, bars: sectionBars,
        tick: Math.round(item.startBeat * ppq), time: round6(item.startTime) });
      bar += sectionBars;
    }
  } else {
    pushTempo(0, 0, songTempo);
    timeSignatures.push({ tick: 0, time: 0, bar: 1, ...parseSig(legacyMeter?.sig, doc.song.meter) });
    let bar = 1;
    for (const [index, section] of timeline.entries()) {
      sections.push({ index, ...(section.section ? { name: section.section } : {}), bar, bars: section.bars, tick: 0, time: 0 });
      bar += section.bars;
    }
    // Legacy timelines repeat or cut at length_bars; list the sections once with their ticks.
    let beat = 0;
    for (const entry of sections) { entry.tick = Math.round(beat * ppq); entry.time = round6(beat * 60 / songTempo); beat += entry.bars * doc.song.meter; }
  }
  if (doc.songs === undefined && arr.clock === undefined) losses.push("Legacy (pre-1.2) scores have a constant tempo and metre.");

  // Voices and notes.
  const instrumentNames = new Map<number, string>();
  /** Zero-based SID of the first note of each instrument; its model resolves cutoffs in Hz. */
  const instrumentSids = new Map<number, number>();
  const used = new Set<number>();
  const voices: ExportedVoice[] = [];
  const notesOut: ExportedNote[] = [];
  let hidden = 0;
  let nextId = 0;
  const mirrorTargets = new Set((arr.mirrors ?? []).map(([, target]) => target));
  // `reverb_sim` writes its echo to a channel of the first SID that no voice declares.
  const declared = new Set(doc.voices.map((voice) => doc.voiceSlots.get(voice.id)!));
  const echoes = view.song.global_fx.reverb_sim
    ? [0, 1, 2].filter((slot) => !declared.has(slot) && arr.voices[slot]?.notes.some((note) => !note.hidden))
      .map((slot) => ({ id: Math.max(0, ...doc.voices.map((v) => v.id)) + slot + 1, name: "reverb", role: undefined as string | undefined, slot }))
    : [];
  for (const voice of [...doc.voices.map((v) => ({ id: v.id, name: v.name, role: v.role, slot: doc.voiceSlots.get(v.id)! })), ...echoes]) {
    const slot = voice.slot;
    if (mirrorTargets.has(slot)) continue;
    const arranged = arr.voices[slot];
    if (!arranged) continue;
    const entries: ExportedNote[] = [];
    let previous: ArrangedNote | undefined;
    for (const note of arranged.notes) {
      if (note.hidden) { hidden += 1; continue; }
      const inst = arr.instruments[note.inst]!;
      if (note.instrumentName && !instrumentNames.has(note.inst)) instrumentNames.set(note.inst, note.instrumentName);
      if (!used.has(note.inst)) instrumentSids.set(note.inst, Math.floor(slot / 3));
      used.add(note.inst);
      const { velocity, basis } = velocityOf(note, inst);
      const on = tickOf(note.start);
      const off = Math.max(on + 1, tickOf(note.end));
      const effects: ExportedNoteEffects = {};
      if (note.legato) effects.legato = true;
      if (note.accented) effects.accented = true;
      if (note.portamento && (note.glideFrom !== undefined || previous)) {
        effects.bend = { from: note.glideFrom ?? previous!.midi, to: note.midi, seconds: round6(note.portamento / fps) };
      }
      let add = inst.slideAdd ?? 0;
      for (const set of note.sets ?? []) {
        const next = set.inst === undefined ? add : arr.instruments[set.inst]!.slideAdd ?? 0;
        if (next !== add) (effects.slides ??= []).push({ seconds: round6((set.frame - note.start) / fps), add: add = next });
      }
      if (note.gateOff !== undefined) effects.gateOffSeconds = round6(note.gateOff / fps);
      if (note.setFields?.length) effects.sets = note.setFields.map((set) => ({ seconds: round6(Math.max(0, set.frame - note.start) / fps), fields: set.fields }));
      const cents = Math.round(((arr.tuning?.[slot] ?? 0) + (note.cents ?? 0) + tuningCents(view, note.midi)) * 100) / 100;
      const release = note.gateOff ? Math.max(note.start + 1, note.end - note.gateOff) : undefined;
      if (note.chord) effects.chord = { offsets: note.chord.offsets, callsPerStep: note.chord.speed };
      const percussion = !!note.percussion;
      entries.push({
        id: nextId++, voice: voices.length, pitch: note.midi, velocity, velocityBasis: basis, instrument: note.inst,
        on: { tick: on, time: round6(note.start / fps) }, off: { tick: off, time: round6(note.end / fps) }, durationTicks: off - on,
        ...(cents ? { cents } : {}),
        ...(release === undefined ? {} : { release: { tick: Math.max(on + 1, tickOf(release)), time: round6(release / fps) } }),
        ...(percussion ? { percussion: true, ...(note.instrumentName ? { drum: note.instrumentName.replace(/^lib:/, "") } : {}) } : {}),
        ...(Object.keys(effects).length ? { effects } : {}),
      });
      previous = note;
    }
    const kind = voice.role === "drums" || (entries.length > 0 && entries.every((entry) => entry.percussion)) ? "drums" : "pitched";
    voices.push({
      index: voices.length, id: voice.id, ...(voice.name ? { name: voice.name } : {}), ...(voice.role ? { role: voice.role } : {}),
      sid: Math.floor(slot / 3), channel: slot % 3 + 1, kind, notes: entries,
      ...(arr.perVoiceLoops && arranged.loop ? { loop: arranged.loop.once
        ? { start: round6(arranged.loop.frame / fps), end: round6(arranged.loop.frame / fps), once: true as const }
        : { start: round6(arranged.loop.frame / fps), end: round6(arranged.loop.total / fps) } } : {}),
    });
    notesOut.push(...entries);
  }
  if (hidden) losses.push(`${hidden} silent notes that only drive a sync or ring source oscillator are not exported.`);
  if (doc.samples || doc.digiVoices?.length) losses.push("Digi sample playback (CIA2 NMI samples) is not exported.");
  if (doc.effects?.length) losses.push("Sound effects (sfx) are not exported; they are triggered by the host program.");
  if (doc.sids.some((sid) => sid.filter) || doc.song.global_fx.filter_env || [...used].some((i) => arr.instruments[i]!.filtertable)) {
    losses.push("Filter settings, cutoff sweeps and resonance are not exported.");
  }
  if ([...used].some((i) => arr.instruments[i]!.pulsetable || arr.instruments[i]!.pwStep)) losses.push("Pulse width modulation is described per instrument but not exported as events.");
  losses.push("Pitches are the written notes; vibrato, arpeggio wavetables and slides are described per instrument.");

  // A ramp is linear in beats, a stepped tempo map is constant between entries: add an entry at every note start inside
  // a ramp, so a note's tick and its time agree to within the tempo change between two neighbouring notes.
  if (ramps.length) {
    const have = new Set(tempoMap.map((t) => t.tick));
    for (const note of notesOut) {
      const beat = note.on.tick / ppq;
      const ramp = ramps.find((r) => beat >= r.start && beat < r.end);
      if (!ramp || have.has(note.on.tick)) continue;
      have.add(note.on.tick);
      tempoMap.push({ tick: note.on.tick, time: note.on.time, bpm: round6(ramp.tempo + ramp.slope * (beat - ramp.start)) });
    }
    tempoMap.sort((a, b) => a.tick - b.tick);
    // Inside a ramp, set each entry's tempo to the mean tempo up to the next entry, so the stepped map reproduces the
    // exact time of every entry (the error between entries is the deviation of the ramp from its mean, not accumulated).
    for (let i = 0; i + 1 < tempoMap.length; i++) {
      const here = tempoMap[i]!, next = tempoMap[i + 1]!;
      if (!ramps.some((r) => here.tick / ppq >= r.start && here.tick / ppq < r.end) || next.time <= here.time) continue;
      here.bpm = round6((next.tick - here.tick) / ppq * 60 / (next.time - here.time));
    }
    for (let i = tempoMap.length - 1; i > 0; i--) if (tempoMap[i]!.bpm === tempoMap[i - 1]!.bpm) tempoMap.splice(i, 1);
  }

  const instruments = [...used].sort((a, b) => a - b).map((index) => {
    const inst = arr.instruments[index]!;
    const name = instrumentNames.get(index);
    const out = describeInstrument(inst, index, fps, name, doc.speed);
    try {
      out.program = programFromArrangement(view, arr, index, { name, sid: instrumentSids.get(index) });
    } catch (error) {
      // The program is additive: a failure must not stop the export, which worked before the program existed.
      losses.push(`The instrument program of instrument ${index} could not be read: ${error instanceof Error ? error.message : String(error)}`);
    }
    return out;
  });

  // Flat event list.
  const events: ExportedEvent[] = [];
  for (const tempo of tempoMap) events.push({ type: "tempo", tick: tempo.tick, time: tempo.time, bpm: tempo.bpm });
  for (const sig of timeSignatures) events.push({ type: "timeSignature", tick: sig.tick, time: sig.time, numerator: sig.numerator, denominator: sig.denominator });
  for (const note of notesOut) {
    events.push({ type: "noteOn", tick: note.on.tick, time: note.on.time, voice: note.voice, note: note.id, pitch: note.pitch, velocity: note.velocity });
    events.push({ type: "noteOff", tick: note.off.tick, time: note.off.time, voice: note.voice, note: note.id, pitch: note.pitch });
  }
  const rank = (e: ExportedEvent) => e.type === "tempo" ? 0 : e.type === "timeSignature" ? 1 : e.type === "noteOff" ? 2 : 3;
  events.sort((a, b) => a.tick - b.tick || rank(a) - rank(b) || ((a as { voice?: number }).voice ?? 0) - ((b as { voice?: number }).voice ?? 0));

  const loopFrame = arr.clock?.loopFrame;
  const loopPoint = loopFrame ? { loop: { tick: tickOf(loopFrame), time: round6(loopFrame / fps) } } : {};
  const totalTicks = Math.round(snap(beatAt(arr.totalFrames / fps), halfFrame) * ppq);
  return {
    schema: EVENT_SCHEMA,
    title: doc.song.title, ...(doc.song.author ? { author: doc.song.author } : {}),
    ...(doc.song.copyright === undefined ? {} : { copyright: doc.song.copyright }), mode: doc.song.mode, song, ppq,
    callRate: round6(fps), durationSeconds: round6(arr.totalFrames / fps), totalTicks,
    tempoMap, timeSignatures, sections, instruments, voices, ...loopPoint, events, losses: [...new Set(losses)],
  };
}
