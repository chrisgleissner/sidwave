// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDSource Player Exception.

// Recovery pipeline (S5c): frame-state IR to SIDSource score.
//
// Steps (design "Recovery pipeline"):
//   2 tuning        histogram of the residual of every frequency register against equal temperament, in cents
//   3 segmentation  a note starts at a gate-on edge; its hard restart is the run of gate-off calls with changed ADSR before it
//   4 programs      per note the per-call waveform bits, gate, semitone offset and pulse width over note-relative calls;
//                   notes with identical programs (or a program that is a prefix of another one) share an instrument
//   5 global state  filter and volume registers are measured; sequences that change are reported as unsupported
//   6 structure     block patterns by exact repetition, chosen by the size of the emitted score
//   7 emission      a canonical SIDSource score, formatted with the formatter
//
// Section 6 rules: no song is hard-coded, no threshold is tuned for a tune, and a register trace is never replayed
// as data. Where the language cannot express an observed behaviour the recovery keeps the closest expressible
// score and records a language-extension candidate with a minimal reproducer.

import { finishSteps } from "../cooperative.js";
import YAML from "yaml";
import { formatSidSource } from "../format/sidSourceFormat.js";
import { MAX_REGATE_CYCLES, MAX_START_LEVEL } from "../sidsource18/regate.js";
import { PACKED_GLOBAL_TABLE_MAX_STEPS } from "../sidsource18/packedGlobalTable.js";
import { type SidSourceLanguageVersion, GLOBAL_TABLE_MAX_STEPS, SIDSOURCE_MAX_SPEED_15, midiToHz, midiToNoteName, parseSidSource, type WriteOrder } from "../sidsource.js";
import { compileSidSourceBytes } from "../sidSourceOps.js";
import { mantissaShift, maxSidSourceMidi, sidSourceFrameRate } from "../sidSourceCompiler.js";
import { controlRegister, type FrameIr, type IrAttack } from "./ir.js";

// ---- named constants -----------------------------------------------------------------------------------------------

/** Largest number of steps of a wavetable or register table in the language. */
export const MAX_TABLE_STEPS = 255;
/** Call timing is reported as irregular when more than this share of the call spacings lies outside the IR jitter tolerance (1 percent of the period): a majority of calls is off the grid. */
export const IRREGULAR_SHARE_REPORT = 0.5;
/** The tuning is reported as unsupported when fewer than this share of the note-start frequency registers match an equal-temperament pitch exactly under the measured tuning: at least nine in ten notes must be expressible as note plus one voice tuning. */
export const TUNING_MATCH_MIN = 0.9;
/**
 * Legato: there is no pitch-step threshold. A note starts at a gate-on edge only. A gate-held pitch change stays inside
 * the note program and is expressed as an exact equal-temperament semitone step (wavetable `note`) or reported as
 * unsupported pitch. Legato and portamento notes of the language are therefore not recovered (see the report).
 */
/** Resolution of the tuning histogram in cents. The residual of a 16-bit register is about 0.1 cent at C5, so 0.5 cent separates real tunings. */
export const TUNING_BIN_CENTS = 0.5;
/** The tuning is refined around the histogram mode by exact register matching: span in cents on each side. */
export const TUNING_REFINE_SPAN_CENTS = 3;
/** Step of the exact refinement in cents. 0.05 cent changes a C5 register by less than 0.1, so smaller steps cannot separate candidates. */
export const TUNING_REFINE_STEP_CENTS = 0.05;
/** Voice detune range of the language in cents. */
export const MAX_DETUNE_CENTS = 100;
/** Calls per beat are 16 times the call rate per frame, which keeps the tempo near 188 BPM on PAL (the language allows 30 to 220). */
export const CALLS_PER_BEAT_PER_SPEED = 16;
/** Used instead when 16 per speed would give a tempo above the language limit (NTSC). */
export const CALLS_PER_BEAT_PER_SPEED_FAST = 18;
/** Highest tempo accepted before the finer grid is used. */
export const TEMPO_LIMIT = 215;
/** Longest pattern and longest groove entry of the language, in beats. */
export const MAX_PATTERN_BEATS = 64;
/** A note longer than this is cut (its gate then ends early) so that every pattern stays within the language limit. */
export const MAX_NOTE_BEATS = 32;
/** Beats per bar of the emitted score. */
export const BEATS_PER_BAR = 4;
/** Candidate block sizes in bars for the structure step; the size with the smallest emitted score wins. */
export const BLOCK_BARS = [1, 2, 4, 8, 16] as const;
/** The audible range of the compiler (MIDI note numbers). */
export const MIDI_MIN = 12;
export const MIDI_MAX = 107;
/** Number of IR calls shown in a language-extension reproducer. */
export const REPRODUCER_CALLS = 6;
/** Vibrato depth search: step in semitones and the relative span around the amplitude estimate. */
export const VIBRATO_DEPTH_STEP = 0.002;
/** Depth and rate limits of the language (parseVibrato): 0.03 to 6 semitones, 0.2 to 12 Hz. */
export const VIBRATO_MIN_DEPTH = 0.03;
export const VIBRATO_MAX_DEPTH = 6;
export const VIBRATO_MIN_RATE_HZ = 0.2;
export const VIBRATO_MAX_RATE_HZ = 12;
export const VIBRATO_DEPTH_SPAN = 0.3;
/** Largest vibrato delay searched, in calls. */
export const VIBRATO_MAX_DELAY_CALLS = 64;
/** At most this many distinct notes of an instrument are checked by every vibrato candidate. */
export const VIBRATO_MAX_MEMBERS = 24;
/** The language limits of the player, shared by all instruments of a score: distinct instrument shapes and steps per table kind. */
/** The registers of the pitches that a recovered note may have (about C0 to B7), the widest step offset and the largest change per call. */
/** Steps a part of a long note may take per table, and the envelope changes a note may have, before it is cut into parts. */
const CONTINUE_STEPS = 240;
const MAX_ADSR_CHANGES = 12;
const LOWEST_NOTE_REGISTER = 0x100;
const HIGHEST_NOTE_REGISTER = 0xf000;
const MAX_STEP_OFFSET = 36;
const MAX_STEP_ADD = 0x1000;
export const MAX_INSTRUMENT_SHAPES = 255;
/** The player holds sixteen pages of 255 steps; one page is kept free for the steps that do not fill the others exactly. */
export const MAX_TABLE_STEPS_TOTAL = 15 * 255;
/** A gate-off span with changed ADSR before a note is a hard restart only up to this many frames; a longer span is an ordinary rest. */
export const HARD_RESTART_MAX_FRAMES = 8;
/** The 1.4 player ramps the volume over its first 15 frames; a tune whose volume is 15 for this many frames has no ramp. */
export const SOFT_START_FRAMES = 20;
/** Calls after the first row at which the volume of a further SID is read. */
export const SID_VOLUME_CALLS = 8;
/** The most leading calls skipped as start-up when the init does not write every register. */
export const INIT_MAX_LEADING = 6;
/** Bit of the `written` mask of an IR call for register $18 (filter mode and volume). A first call whose mask equals exactly this bit is an init that sets only the master volume. */
const WRITTEN_VOLUME_ONLY = 1 << 24;
/** A spacing within this share of the call period counts as regular when the start-up calls are told apart (a first note call can delay the next call by a few percent). */
export const INIT_SPACING_TOLERANCE = 0.1;
/** Spacing deviation (relative) up to which the call rate counts as an integer multiple of the frame rate. */
export const CALL_RATE_TOLERANCE = 0.02;
/**
 * A call spacing of at least this many call periods, within GAP_PERIOD_TOLERANCE of a whole number, holds player calls that
 * wrote nothing (the IR only sees calls with writes). The start-up steps use the same rule.
 */
export const GAP_MIN_PERIODS = 1.8;
export const GAP_PERIOD_TOLERANCE = 0.1;

// ---- types ---------------------------------------------------------------------------------------------------------

export interface Reproducer {
  sid: number;
  voice: number;
  /** IR call indices with the seven registers of the voice as hex bytes. */
  calls: Array<{ call: number; regs: string }>;
}

export interface LanguageExtension {
  id: string;
  construct: string;
  reason: string;
  occurrences: number;
  reproducer: Reproducer;
}

export interface UnsupportedFeature {
  kind: string;
  detail: string;
  evidence: Record<string, unknown>;
}

interface Track {
  sid: number;
  voice: number;
  ctl: Uint8Array;
  /** 1 where the gate goes off and on again within the call. */
  again: Uint8Array;
  /** What shapes the attack of a call within the call. */
  attacks: Map<number, IrAttack>;
  /** Calls in which the gate goes off, with whether the release begins late. */
  releases: Map<number, boolean>;
  freq: Uint16Array;
  pw: Uint16Array;
  ad: Uint8Array;
  sr: Uint8Array;
  /** Filter cutoff (11 bit), resonance and routing ($D417) and mode and volume ($D418) of the SID after each call. */
  cutoff: Uint16Array;
  route: Uint8Array;
  mode: Uint8Array;
}

interface RestartInfo {
  /** Gate-off calls before the note whose ADSR differs from the previous note's. 0 when there is none. */
  calls: number;
  ad: number;
  sr: number;
  test: boolean;
  /** The restart calls hold no waveform bits (SIDSource 1.5 `hard_restart.wave: none`). */
  silent?: boolean;
  /** Waveform bits of the restart calls when they differ from those of the note before (SIDSource 1.8). */
  wave?: number;
  /** The gate goes off and on again in the call of the attack (SIDSource 1.8 `hard_restart.regate`). */
  regate?: boolean;
  /** Cycles that the gate stays off in that call, with `ad` and `sr` (SIDSource 1.8). */
  off?: number;
  /** Level that the attack starts from (SIDSource 1.8 `hard_restart.start_level`). */
  level?: number;
  /** The attack begins 33 ms after the gate (SIDSource 1.8 `hard_restart.late_start`). */
  late?: boolean;
}

interface NoteSegment {
  /** The segment continues the note before it without a new attack: written as a tie with `set` (new tables, new ADSR). */
  continues?: true;
  /** Envelope changes inside the note that leave its tables running, at calls from its start: written as ties with `set.adsr`. */
  envelope?: Array<{ at: number; ad: number; sr: number }>;
  /** Whether the release begins 33 ms after the gate goes off or at once (SIDSource 1.8 `release_start`). */
  release?: "late" | "at_once";
  /** The ADSR changes where this segment begins. */
  setsAdsr?: true;
  start: number;
  /** First gate-off call after the start (the track length when the gate stays on). */
  gateOff: number;
  /** End of the entry in calls (start of the next note, or the end of the track). */
  entryEnd: number;
  restart: RestartInfo;
  /** Entry length in calls; shorter than the span to the next note when a rest follows. */
  length: number;
  midi: number;
  ad: number;
  sr: number;
  program: ProgramCall[];
  /** True when the pitch could not be expressed as equal-temperament semitones. */
  pitchApprox: boolean;
  instrument: number;
  /** As in the instrument definition: `program` then holds widths relative to its first one. */
  carry?: number;
  /** The modulation of a voice before its first gate: a note with the gate off from the first row. */
  lead?: boolean;
  /** A note after the horizon that is inferred from a hard restart already visible inside the horizon. */
  phantom?: boolean;
  /** Frames before the entry end at which the gate goes off (the `gate_off` of the note); absent when the gate-off is the hard restart or a wavetable step. */
  gateOffFrames?: number;
  /** True when the gate-on part before `gateOffFrames` is long enough to be written as a note of its own followed by a rest. */
  splitGateOff?: boolean;
  /** Frequency registers from the note start to the start of the next note (gate on, release and restart). */
  freqs: number[];
  /** True when some call is not an equal-temperament pitch; a vibrato fit may explain it. */
  modulated: boolean;
}

/** State of one call of a note program. `offset` is the semitone offset from the first call. */
interface ProgramCall {
  wave: number;
  gate: number;
  offset: number;
  /** The exact frequency register when the call is not an equal-temperament pitch under the tuning (written as a wavetable `reg` step). */
  reg?: number;
  /** Register units added to the frequency of the call before (a wavetable `add` step). */
  add?: number;
  /** The pitch of the call was written by markPitchSteps: `offset`, `add` or `reg` give it exactly. */
  exact?: true;
  pw: number;
  /** The filter state while this voice is routed through the filter; absent when it is not. */
  filt?: { cutoff: number; res: number; type: number };
  /** The call belongs to a wavetable `slide_to` run: linear in Hz between two semitone offsets over `count` calls. */
  slide?: { from: number; to: number; count: number };
}

interface InstrumentDef {
  name: string;
  program: ProgramCall[];
  ad: number;
  sr: number;
  restart: RestartInfo;
  /** The change of the pulse width from the last call of the note before, for a program whose widths are relative. */
  carry?: number;
  release?: "late" | "at_once";
  yaml: Record<string, unknown>;
}

export interface RecoveredScore {
  /** `idle_writes` of a score without `steady_writes`. */
  idleWrites?: false | "control";
  /** Notes per instrument name. */
  instrumentUse: Map<string, number>;
  /** The lowest and the highest MIDI note per instrument name. */
  instrumentNotes: Map<string, [number, number]>;
  document: Record<string, unknown>;
  text: string;
  speed: number;
  tempo: number;
  callsPerBeat: number;
  /** The first IR call after the player's start-up (leadingCalls). */
  firstCall: number;
  /** The IR call that is row 0 of the score: firstCall plus the calls written out as `player.start`. */
  rowStart: number;
  /** Cycles from the first call to the start of its row. */
  startOffset: number;
  /** Row of each call of the trace from `firstCall` on, counted from `firstCall`. */
  rowOfCall: Int32Array;
  /** Rows of the score inside the horizon: player calls of the score's speed (callGrid). */
  rows: number;
  /** The call rate measured over the rows and the residual of placing the calls on the score's player calls. */
  callGrid: Omit<CallGrid, "rows" | "rowCount" | "rowCycles">;
  tuningCents: number;
  noteCount: number;
  phantomNotes: number;
  instrumentCount: number;
  patternCount: number;
  structure: { blockBars: number | "flat"; bytes: number; alternatives: Array<{ blockBars: number | "flat"; bytes: number }> };
  unsupported: UnsupportedFeature[];
  extensions: LanguageExtension[];
  tuningEvidence: { distinctRegisters: number; matched: number; histogramModeCents: number };
  /** The language version of the emitted score: 1.5 only when it uses a 1.5 construct. */
  languageVersion: SidSourceLanguageVersion;
  /** True when the original has no soft-start volume ramp, so the score sets player.soft_start to false. */
  softStartOff: boolean;
}

export interface RecoverOptions {
  /**
   * Recovers what a listener hears rather than the register writes of SIDSource 1.7: the tune's own call rate, the pitch of
   * a note from the call that first sounds one, and slides, vibrato and drum pitches as SIDSource 1.8 wavetable steps.
   */
  audible?: boolean;
  /** Title of the emitted score. */
  title?: string;
  /**
   * Address and model of each SID, in the order of the IR's SID numbers (the PSID header lists them). With an entry for every
   * SID of the IR the score declares `sids` and recovers the voices of all of them; without, only SID 1 is recovered.
   */
  sids?: Array<{ address: number; model?: "6581" | "8580" }>;
  /**
   * The play period in cycles when it is known without measuring: the frame of a PSID whose header selects VBI timing for
   * the song. Without it the period is measured from the call spacing (callGrid).
   */
  playPeriodCycles?: number;
  /** The call that the score starts with. Default: the first one behind the start-up of the player (leadingCalls). */
  firstCall?: number;
  /** The tune writes the control register of a voice before its envelope. */
  gateFirst?: boolean | "release";
  /** The tune writes the control register of a voice some time behind its envelope. */
  gateLast?: boolean;
  /** The order in which the tune writes the voices and the filter of a SID, when it is not the order of the player. */
  writeOrder?: WriteOrder;
  /** Cycles from one voice to the next in a call of the tune. */
  writeGap?: number;
}

// ---- helpers -------------------------------------------------------------------------------------------------------

const hex = (bytes: ArrayLike<number>): string => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

function gcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b];
  return a;
}

/** The note-to-register table of a recovered score: equal temperament shifted by `cents`, with exact registers for single notes (`override`, MIDI note to register; `byReg` is the inverse). */
export interface TuningSpec {
  cents: number;
  override: Map<number, number>;
  byReg: Map<number, number>;
}

const PLAIN = { cents: 0, override: new Map<number, number>(), byReg: new Map<number, number>() };
const equalTuning = (cents: number): TuningSpec => ({ cents, override: new Map(), byReg: new Map() });

/** Largest MIDI note whose equal-temperament register fits 16 bits without tuning (the compiler's playable range). */
function maxMidiOf(clockHz: number): number {
  let midi = MIDI_MAX;
  while (Math.round((midiToHz(midi) * 16_777_216) / clockHz) > 0xffff) midi--;
  return midi;
}

const etRegister = (midi: number, cents: number, clockHz: number): number => Math.round((midiToHz(midi + cents / 100) * 16_777_216) / clockHz);

/** Register value of a note under the tuning: an exact override, else equal temperament with the cents shift (the formula of the compiler's hzToSidFrequency). */
function registerOf(midi: number, tune: TuningSpec, clockHz: number): number {
  const exact = tune.override.get(midi);
  if (exact !== undefined) return exact;
  return Math.max(0, Math.min(0xffff, etRegister(midi, tune.cents, clockHz)));
}

function nearestSemitone(freq: number, cents: number, clockHz: number): number {
  const hz = (freq * clockHz) / 16_777_216;
  return Math.round(69 + 12 * Math.log2(hz / 440) - cents / 100);
}

/** The semitone whose register equals `freq` exactly under the tuning, or undefined. */
function exactSemitone(freq: number, tune: TuningSpec, clockHz: number): number | undefined {
  if (freq <= 0) return undefined;
  const overridden = tune.byReg.get(freq);
  if (overridden !== undefined) return overridden;
  const near = nearestSemitone(freq, tune.cents, clockHz);
  const top = maxMidiOf(clockHz);
  for (const midi of [near, near - 1, near + 1]) {
    // The language plays C0 (MIDI 12) up to the highest note whose register fits 16 bits, and rejects a pitch whose register under the tuning would not fit.
    if (midi < MIDI_MIN || midi > top || tune.override.has(midi)) continue;
    const reg = etRegister(midi, tune.cents, clockHz);
    if (reg === freq && reg <= 0xffff) return midi;
  }
  return undefined;
}

/**
 * Builds the exact-register overrides: every gate-on frequency register that no equal-temperament note matches under the
 * measured shift is assigned to the nearest semitone slot that is still free (not claimed, and whose equal-temperament
 * register is not itself played). A register that finds no slot within one semitone stays unmatched. Frequencies are
 * taken in order of use, most used first, so that the commonest pitches claim the nearest slot; the work is linear in the
 * number of distinct registers.
 */
function buildNoteTable(counts: Map<number, number>, cents: number, clockHz: number): TuningSpec {
  const tune = equalTuning(cents);
  const top = maxMidiOf(clockHz);
  const playedEt = new Set<number>();
  const unmatched: Array<[number, number]> = [];
  for (const [freq, n] of counts) {
    if (exactSemitone(freq, tune, clockHz) !== undefined) playedEt.add(freq);
    else unmatched.push([freq, n]);
  }
  unmatched.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  for (const [freq] of unmatched) {
    const hz = (freq * clockHz) / 16_777_216;
    const exact = 69 + 12 * Math.log2(hz / 440) - cents / 100;
    const near = Math.round(exact);
    const order = [near, exact > near ? near + 1 : near - 1, exact > near ? near - 1 : near + 1];
    for (const midi of order) {
      if (midi < MIDI_MIN || midi > top || tune.override.has(midi)) continue;
      const etReg = Math.max(0, Math.min(0xffff, etRegister(midi, cents, clockHz)));
      if (playedEt.has(etReg)) continue;
      tune.override.set(midi, freq);
      tune.byReg.set(freq, midi);
      break;
    }
  }
  return tune;
}

/**
 * True when the IR call is the player's init: every register of SID 1 is written. The init of a tune normally
 * clears all registers first and may then set up voices (pulse width, ADSR, even a gate); the first play call follows.
 */
export function isInitCall(ir: FrameIr, index: number): boolean {
  const call = ir.calls[index];
  if (!call) return false;
  const sid = call.sids[0];
  if (!sid || (sid.written & 0x1ffffff) !== 0x1ffffff) return false;
  return true;
}

/**
 * Number of calls at the start of the IR that are the player's start-up and not rows of the score: one init call that writes
 * every register, or, when the init does not (it can write only the master volume), the leading calls whose spacing to
 * the next call is irregular. At several calls per frame the first play call can follow the init by a fraction of a period,
 * and the call after it by more than a period. At most INIT_MAX_LEADING calls are skipped.
 */
export function leadingCalls(ir: FrameIr): number {
  // A call that writes every register within the first calls is the init; the calls before it are start-up too.
  for (let i = 0; i < Math.min(INIT_MAX_LEADING, ir.calls.length); i++) if (isInitCall(ir, i)) return i + 1;
  let skipped = 0;
  while (skipped < INIT_MAX_LEADING && skipped + 1 < ir.calls.length) {
    const spacing = ir.calls[skipped + 1]!.startCycle - ir.calls[skipped]!.startCycle;
    if (Math.abs(spacing - ir.periodCycles) <= INIT_SPACING_TOLERANCE * ir.periodCycles) break;
    if (skipped === 0 && ir.calls[0]!.sids[0]!.written !== WRITTEN_VOLUME_ONLY) break;
    skipped++;
  }
  return skipped;
}

/** Where the IR calls from a first row on fall on the player calls of the score (one row per player call). */
export interface CallGrid {
  /** Player calls per frame of the score. */
  speed: number;
  /** Player calls per frame of the tune: the frame length divided by the play period. */
  callsPerFrame: number;
  /** Play period in cycles: the frame of a VBI-timed PSID (`header`), else measured from the calls (`measured`). */
  playPeriodCycles: number;
  periodSource: "header" | "measured";
  /** Row of each IR call from the first row on, strictly increasing. */
  rows: Int32Array;
  /** Rows covered: the row of the last call plus one. */
  rowCount: number;
  /**
   * True when the tune's rate is not within CALL_RATE_TOLERANCE of a whole number of calls per frame: the speed is then the
   * next whole number above the rate, and a row is one player call of that speed (frame cycles divided by the speed).
   */
  retimed: boolean;
  /**
   * True on a retimed grid of a player that writes on no two calls in a row: the speed is then the next whole number above
   * the rate of the calls that write (frame cycles divided by their shortest spacing), not above the player's call rate.
   */
  sparse: boolean;
  /** Cycles of one row: the play period, or the score's call period on a retimed grid. */
  rowCycles: number;
  /** Largest distance in cycles between the start of an IR call and the start of its row. */
  maxOffsetCycles: number;
  /** Rows that no IR call starts: player calls that wrote nothing, which hold the registers of the call before. */
  filledRows: number;
  /** Calls that share the row of the call before, because the writes of one player call formed two groups. */
  joined?: number;
  /** The repeated distances between the rows, in parts of the period, when the tune calls its player at uneven distances. */
  spacing?: number[];
  /** Cycles from the first call to the start of its row, when the first call lies off the grid that most calls keep. */
  startOffset?: number;
}

/** Smallest distance of the first call from the grid of the other calls, in calls, that moves the grid. */
const LEAST_START_OFFSET = 0.2;

/**
 * The distance of the first call from the grid that most calls keep, in calls: the median of the distances of all calls from
 * a grid that starts with the first one. The first call can come at another time than the ones behind it, because the player
 * is still starting.
 */
function startOffset(calls: FrameIr["calls"], from: number, rowCycles: number): number {
  const phases = calls.slice(from).map((call) => (call.startCycle - calls[from]!.startCycle) / rowCycles).map((at) => at - Math.floor(at));
  // The phases lie on a circle, so they are measured from the place where most of them are.
  const bins = new Array<number>(20).fill(0);
  for (const phase of phases) bins[Math.min(19, Math.floor(phase * 20))]! += 1;
  const centre = (bins.indexOf(Math.max(...bins)) + 0.5) / 20;
  const near = phases.map((phase) => phase - centre - Math.round(phase - centre)).sort((a, b) => a - b);
  const offset = centre + (near[near.length >> 1] ?? 0);
  const signed = offset - Math.round(offset);
  return Math.abs(signed) < LEAST_START_OFFSET ? 0 : signed;
}

/** A spacing of at least this many median periods counts as that many player calls when the gaps are counted. */
export const GAP_COUNT_MIN_PERIODS = 1.5;

/** Largest distance of a call spacing from a whole number of periods, as a share of the period, when the common period of uneven spacings is searched. */
export const COMMON_SPACING_TOLERANCE = 0.1;
/** Share of the spacings that may be no whole number of periods when the common period is searched. */
export const COMMON_SPACING_OUTLIERS = 0.05;
/** Fewest spacings from which a common period is searched: with fewer, a period that fits by chance is too likely. */
export const COMMON_SPACING_MIN_COUNT = 8;

/**
 * The common period of call spacings that are whole multiples of one player call. For k = 2, 3, ... the shortest spacing
 * divided by k gives each spacing a whole number of calls; the period is then the sum of the spacings divided by the sum
 * of their calls, so that the jitter of the shortest spacing is not multiplied into the long ones. The first k for which
 * all but COMMON_SPACING_OUTLIERS of the spacings lie within COMMON_SPACING_TOLERANCE of a whole number of those periods
 * gives the result, so the longest period that explains the spacings is taken. The outliers allow for an init call or a
 * late first call; the shortest spacing is taken after the shortest COMMON_SPACING_OUTLIERS share. Undefined when no
 * period of at least a frame divided by the highest speed of the language explains the spacings, or with fewer than
 * COMMON_SPACING_MIN_COUNT spacings.
 */
export function commonCallSpacing(spacings: number[], frameCycles: number): number | undefined {
  if (spacings.length < COMMON_SPACING_MIN_COUNT) return undefined;
  const allowed = Math.floor(COMMON_SPACING_OUTLIERS * spacings.length);
  const base = [...spacings].sort((a, b) => a - b)[allowed]!;
  // k starts at 2: a shortest spacing of one call is the median gap count of measuredPeriod, and with k = 1 a player that
  // calls several times per frame at uneven offsets would fit a period between its short and long spacings.
  for (let k = 2; base > 0 && base / k >= frameCycles / SIDSOURCE_MAX_SPEED_15; k++) {
    let cycles = 0, calls = 0;
    for (const s of spacings) {
      const n = Math.round((s * k) / base);
      if (n >= 1) { cycles += s; calls += n; }
    }
    const period = cycles / calls;
    let misses = 0;
    for (const s of spacings) {
      const n = Math.round(s / period);
      if (n < 1 || Math.abs(s / period - n) > COMMON_SPACING_TOLERANCE) misses++;
    }
    if (misses <= allowed) return period;
  }
  return undefined;
}

/** Most player calls per frame, and how far a spacing may lie from a whole number of calls, in the search of a frame's calls. */
const FRAME_PARTS_MAX = 8;
const FRAME_PARTS_TOLERANCE = 0.2;

/**
 * The play period of a tune that calls its player once per frame for some time and several times per frame, at uneven
 * distances, for the rest. The most common spacing is then a frame, and the mean spacing is a rate that no part of the
 * tune has. The result is the largest whole part of a frame that explains all but one spacing in a hundred. Undefined
 * when the common spacing is not a frame or when hardly any spacing is shorter.
 */
export function framePartSpacing(spacings: number[], frameCycles: number): number | undefined {
  const median = [...spacings].sort((a, b) => a - b)[spacings.length >> 1] ?? 0;
  if (Math.abs(median - frameCycles) > CALL_RATE_TOLERANCE * frameCycles) return undefined;
  const short = spacings.filter((s) => s < 0.75 * frameCycles).length;
  if (short < COMMON_SPACING_MIN_COUNT || short < 0.005 * spacings.length) return undefined;
  for (let parts = 2; parts <= FRAME_PARTS_MAX; parts++) {
    const period = frameCycles / parts;
    const misses = spacings.filter((s) => Math.round(s / period) < 1 || Math.abs(s / period - Math.round(s / period)) > FRAME_PARTS_TOLERANCE).length;
    if (misses <= 0.01 * spacings.length) return period;
  }
  return undefined;
}

/**
 * Estimates the play period from the calls from `from` on. The IR has one call per group of writes, so a player call that
 * writes nothing is missing from it. Counting a spacing of at least GAP_COUNT_MIN_PERIODS median periods as that many
 * calls recovers those calls. The count is used only when the mean period it gives agrees with the median within
 * CALL_RATE_TOLERANCE: a player that calls at uneven offsets inside a frame (three short spacings and a long one) has a
 * long spacing that is not a gap, and its mean period is the span divided by the number of spacings.
 */
/** Most calls per frame, and most steps of a frame, of a tune with uneven calls. */
const UNEVEN_CALLS = 10;
const UNEVEN_STEPS = 19;

/**
 * The step of a frame on which all calls lie when a tune calls its player several times per frame at uneven distances that
 * are the same in each frame. Undefined for even distances, for calls that do not follow the frame, and when no step of at
 * least a nineteenth of a frame fits nine of ten calls.
 */
function unevenFrameStep(starts: number[], frameCycles: number): number | undefined {
  const frames = (starts[starts.length - 1]! - starts[0]!) / frameCycles, calls = Math.round((starts.length - 1) / frames);
  if (calls < 2 || calls > UNEVEN_CALLS || frames < 20) return undefined;
  const phases = starts.map((start) => (start - starts[0]!) / frameCycles % 1);
  // The place in the frame where most calls start.
  const bins = new Array<number>(100).fill(0);
  for (const phase of phases) bins[Math.floor(phase * 100)]!++;
  const top = (bins.indexOf(Math.max(...bins)) + 0.5) / 100;
  const fits = (steps: number, used: number, tolerance: number): boolean => {
    const hits = new Array<number>(steps).fill(0);
    let close = 0;
    for (const phase of phases) {
      const at = ((phase - top + 1) % 1) * steps;
      if (Math.abs(at - Math.round(at)) > tolerance) continue;
      hits[Math.round(at) % steps]!++;
      close++;
    }
    return close > 0.9 * phases.length && hits.filter((n) => n > 0.6 * frames).length === used && hits.filter((n) => n > 0.6 * frames).reduce((sum, n) => sum + n, 0) > 0.9 * phases.length;
  };
  if (fits(calls, calls, 0.15)) return undefined;
  // Samples delay some of the calls, so a coarse fit counts when there is no close one.
  for (const tolerance of [0.15, 0.3]) for (let steps = calls + 1; steps <= UNEVEN_STEPS; steps++) if (fits(steps, calls, tolerance)) return frameCycles / steps;
  return undefined;
}

function measuredPeriod(ir: FrameIr, from: number, exactRate = false): number {
  const calls = ir.calls;
  const fallback = ir.periodCycles || ir.frameCycles;
  if (calls.length - from < 2) return fallback;
  const spacings: number[] = [];
  for (let k = from + 1; k < calls.length; k++) spacings.push(calls[k]!.startCycle - calls[k - 1]!.startCycle);
  const part = exactRate ? framePartSpacing(spacings, ir.frameCycles) : undefined;
  if (part !== undefined) return part;
  const step = exactRate ? unevenFrameStep(calls.slice(from).map((call) => call.startCycle), ir.frameCycles) : undefined;
  if (step !== undefined) return step;
  const sorted = [...spacings].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)]!;
  const span = calls[calls.length - 1]!.startCycle - calls[from]!.startCycle;
  if (median <= 0 || span <= 0) return fallback;
  const gapsCounted = [0];
  for (const s of spacings) gapsCounted.push(gapsCounted[gapsCounted.length - 1]! + (s / median >= GAP_COUNT_MIN_PERIODS ? Math.round(s / median) : 1));
  let useGaps = Math.abs(span / gapsCounted[gapsCounted.length - 1]! - median) <= CALL_RATE_TOLERANCE * median;
  if (!useGaps) {
    // A player that writes on only some of its calls, at uneven intervals, has a median spacing of several calls. Its
    // period is then the common divisor of the spacings: the shortest spacing divided by the number of calls it spans.
    const divisor = commonCallSpacing(spacings, ir.frameCycles);
    if (divisor !== undefined) {
      for (let k = 0; k < spacings.length; k++) gapsCounted[k + 1] = gapsCounted[k]! + Math.max(1, Math.round(spacings[k]! / divisor));
      useGaps = true;
    }
  }
  // The period is the least-squares slope of the call starts over the call numbers, so that a part frame of uneven calls
  // at the end of the horizon does not bias it as the span divided by the number of spacings would.
  const n = gapsCounted.length;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) {
    const x = useGaps ? gapsCounted[i]! : i;
    const y = calls[from + i]!.startCycle - calls[from]!.startCycle;
    sx += x; sy += y; sxx += x * x; sxy += x * y;
  }
  const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
  return Number.isFinite(slope) && slope > 0 ? slope : span / (n - 1);
}

/** The shortest spacing of the IR calls from `from` on, ignoring the shortest COMMON_SPACING_OUTLIERS share (0 with fewer than two calls). */
function writtenSpacing(ir: FrameIr, from: number): number {
  const spacings: number[] = [];
  for (let k = from + 1; k < ir.calls.length; k++) spacings.push(ir.calls[k]!.startCycle - ir.calls[k - 1]!.startCycle);
  spacings.sort((a, b) => a - b);
  return spacings[Math.floor(COMMON_SPACING_OUTLIERS * spacings.length)] ?? 0;
}

const sameGates = (a: FrameIr["calls"][number], b: FrameIr["calls"][number]): boolean =>
  a.sids.every((sid, i) => [4, 11, 18].every((reg) => (sid.regs[reg]! & 1) === (b.sids[i]!.regs[reg]! & 1)) && b.sids[i]!.control.every((list) => list.every((c) => (c & 1) === (list[0]! & 1))));

/** Most rows after which the distances between the calls repeat. */
const SPACING_ROWS = 24;

/**
 * The distances between the calls of a tune that calls its player at uneven but regular distances, for example two and
 * five sevenths of a frame. `rows` then has the same gaps in every repetition. Undefined when the calls fill the rows,
 * when more than one call in a hundred lies elsewhere, or when the calls fill less than half of the rows that they would
 * use: a tune that seldom writes leaves some rows of a repetition free by chance.
 */
export function unevenSpacing(rows: Int32Array): number[] | undefined {
  const count = rows.length ? rows[rows.length - 1]! + 1 : 0;
  if (rows.length < 4 * COMMON_SPACING_MIN_COUNT || rows.length > 0.85 * count) return undefined;
  for (let size = 2; size <= SPACING_ROWS; size++) {
    const hits = new Array<number>(size).fill(0);
    for (const row of rows) hits[row % size]!++;
    const used = hits.flatMap((n, i) => n > rows.length / size / 4 ? [i] : []);
    const outside = hits.reduce((sum, n, i) => used.includes(i) ? sum : sum + n, 0);
    if (used[0] !== 0 || used.length < 2 || used.length === size || outside > 0.01 * rows.length || rows.length < 0.5 * count * used.length / size) continue;
    const gaps = used.map((at, i) => (used[i + 1] ?? size) - at);
    // Equal distances are a slower steady rate.
    return gaps.every((gap) => gap === gaps[0]) ? undefined : gaps;
  }
  return undefined;
}

/** The repeated distances with another one first: the one at `by`, which can be negative. */
export const turned = (spacing: number[], by: number): number[] => spacing.map((_, i) => spacing[(((i + by) % spacing.length) + spacing.length) % spacing.length]!);

/** The numbers of the calls at uneven distances. A call elsewhere takes the next free one, or the last one behind its time. */
function onSpacing(rows: Int32Array, spacing: number[]): Int32Array {
  const size = spacing.reduce((sum, gap) => sum + gap, 0);
  const starts = spacing.map((_, i) => spacing.slice(0, i).reduce((sum, gap) => sum + gap, 0));
  const placed = new Int32Array(rows.length);
  rows.forEach((row, k) => {
    const at = Math.floor(row / size) * spacing.length + starts.filter((start) => start <= row % size).length - 1;
    placed[k] = !k ? 0 : row === rows[k - 1] ? placed[k - 1]! : Math.max(placed[k - 1]! + 1, at);
  });
  return placed;
}

/**
 * Places the IR calls from `from` on the player calls of the score. Every row is anchored to absolute time: a call takes
 * the row after the previous call while that row lies within half a row of its start time, and otherwise the row nearest
 * to its start time, but never the row of the previous call, so no call and no gate change is dropped. Jitter and uneven
 * offsets inside a frame keep one row per call; a late call or a gap of write-less calls moves the row to the call's time,
 * so a long horizon does not accumulate drift.
 *
 * The play period is `playPeriodCycles` when the caller knows it (the frame of a VBI-timed PSID), else measuredPeriod.
 * When the rate is a whole number of calls per frame within CALL_RATE_TOLERANCE, a row is one play period. Otherwise the
 * speed is the next whole number above the rate, so that the score's calls are never further apart than the tune's.
 */
export function callGrid(ir: FrameIr, from: number, playPeriodCycles?: number, exactRate = false): CallGrid {
  const calls = ir.calls;
  const n = Math.max(0, calls.length - from);
  const measured = playPeriodCycles ?? measuredPeriod(ir, from, exactRate);
  // A tune whose registers change less than once per frame has several player calls between two changes.
  const period = exactRate && playPeriodCycles === undefined ? measured / Math.ceil(measured / ir.frameCycles * 0.99) : measured;
  const rate = ir.frameCycles / period;
  const nearest = Math.max(1, Math.round(rate));
  const offGrid = n >= 2 && Math.abs(rate - nearest) > CALL_RATE_TOLERANCE * nearest;
  // A player that never writes on two calls in a row needs a row for each call that writes, not for each player call: the
  // speed of a retimed grid then follows the shortest spacing of those calls (all but COMMON_SPACING_OUTLIERS of them).
  const written = writtenSpacing(ir, from);
  const sparse = offGrid && period === measured && written >= GAP_COUNT_MIN_PERIODS * period;
  // With `call_rate` the score calls the player at the tune's own rate.
  const retimed = offGrid && (!exactRate || sparse);
  const speed = retimed ? Math.max(1, Math.ceil(ir.frameCycles / (sparse ? written : period))) : nearest;
  const rowCycles = retimed ? ir.frameCycles / speed : period;
  const rows = new Int32Array(n);
  let maxOffsetCycles = 0;
  let joined = 0;
  const offset = exactRate && !retimed && n > 1 ? startOffset(calls, from, rowCycles) : 0;
  for (let k = 1; k < n; k++) {
    const at = (calls[from + k]!.startCycle - calls[from]!.startCycle) / rowCycles - offset;
    const next = rows[k - 1]! + 1;
    // A player call whose writes form two groups makes two IR calls, and all rows after it would stay one too late. With
    // the exact rate such a call joins the row before it, unless a gate changes there.
    const joins = exactRate && !retimed && next - at >= 1 && sameGates(calls[from + k - 1]!, calls[from + k]!);
    if (joins) joined++;
    rows[k] = joins ? rows[k - 1]! : Math.abs(next - at) <= 0.5 ? next : Math.max(next, Math.round(at));
    maxOffsetCycles = Math.max(maxOffsetCycles, Math.abs(rows[k]! - at) * rowCycles);
  }
  // A player that runs once per frame and leaves free rows has calls that write nothing. Which ones depends on the notes, so
  // their distances repeat only for a while.
  const spacing = exactRate && !retimed && rate > 1 + CALL_RATE_TOLERANCE ? unevenSpacing(rows) : undefined;
  if (spacing) {
    const uneven = onSpacing(rows, spacing);
    const ticks = spacing.reduce((sum, gap) => sum + gap, 0);
    const rowCount = uneven[n - 1]! + 1;
    return {
      speed, callsPerFrame: rate * spacing.length / ticks, playPeriodCycles: period, periodSource: playPeriodCycles === undefined ? "measured" : "header",
      rows: uneven, rowCount, retimed, sparse, rowCycles: rowCycles * ticks / spacing.length, maxOffsetCycles: Math.round(maxOffsetCycles),
      filledRows: rowCount - (n - joined), spacing, ...(joined ? { joined } : {}), ...(offset ? { startOffset: offset * rowCycles } : {}),
    };
  }
  const rowCount = n ? rows[n - 1]! + 1 : 0;
  return {
    speed, callsPerFrame: rate, playPeriodCycles: period, periodSource: playPeriodCycles === undefined ? "measured" : "header",
    rows, rowCount, retimed, sparse, rowCycles, maxOffsetCycles: Math.round(maxOffsetCycles), filledRows: rowCount - (n - joined), ...(joined ? { joined } : {}), ...(offset ? { startOffset: offset * rowCycles } : {}),
  };
}

/**
 * The IR with the calls from `from` on replaced by one call per row of the grid: the calls before `from` are kept, a row
 * with an IR call takes that call, and a row without one holds the registers of the row before and writes nothing.
 * Returns the IR itself when every row has exactly one call.
 */
export function onCallGrid(ir: FrameIr, from: number, grid: CallGrid): FrameIr {
  return finishSteps(onCallGridSteps(ir, from, grid));
}

function* onCallGridSteps(ir: FrameIr, from: number, grid: CallGrid): Generator<void, FrameIr> {
  if (grid.rowCount === grid.rows.length && !grid.joined) return ir;
  const calls = ir.calls.slice(0, from);
  const base = ir.calls[from]!.startCycle + Math.round(grid.startOffset ?? 0);
  let k = 0;
  for (let row = 0; row < grid.rowCount; row++) {
    if (row % 1024 === 0) yield;
    const startCycle = base + Math.round(row * grid.rowCycles);
    if (k < grid.rows.length && grid.rows[k] === row) {
      let call = ir.calls[from + k++]!;
      while (k < grid.rows.length && grid.rows[k] === row) {
        const more = ir.calls[from + k++]!;
        call = { ...more, startCycle: call.startCycle, writes: call.writes + more.writes, sids: more.sids.map((sid, i) => {
          const before = call.sids[i]!;
          return { regs: sid.regs, written: before.written | sid.written, control: sid.control.map((list, v) => [...before.control[v]!, ...list]) as [number[], number[], number[]] };
        }) };
      }
      calls.push({ ...call, index: calls.length, startCycle, endCycle: startCycle + (call.endCycle - call.startCycle) });
    } else {
      const held = calls[calls.length - 1]!;
      calls.push({
        index: calls.length, startCycle, endCycle: startCycle, writes: 0,
        sids: held.sids.map((sid) => ({ regs: sid.regs, written: 0, control: [[], [], []] as [number[], number[], number[]] })),
      });
    }
  }
  return { ...ir, calls, periodCycles: grid.rowCycles, callsPerFrame: grid.speed, callsPerFrameExact: grid.speed };
}

function reproducer(ir: FrameIr, sid: number, voice: number, call: number): Reproducer {
  const from = Math.max(0, call - 1);
  const calls: Reproducer["calls"] = [];
  for (let i = from; i < Math.min(ir.calls.length, from + REPRODUCER_CALLS); i++) {
    calls.push({ call: i, regs: hex(ir.calls[i]!.sids[sid]!.regs.subarray(voice * 7, voice * 7 + 7)) });
  }
  return { sid, voice, calls };
}

// ---- step 2: tuning ------------------------------------------------------------------------------------------------

/** True when a voice sounds a pitch at a call: a waveform other than noise, no test bit, and a register inside the note range. */
function soundsPitch(track: Track, k: number): boolean {
  const c = track.ctl[k]!;
  return (c & 0x70) !== 0 && (c & 0x88) === 0 && track.freq[k]! >= LOWEST_NOTE_REGISTER && track.freq[k]! < HIGHEST_NOTE_REGISTER;
}

/** The call that gives a note its pitch: the first one that sounds a pitch before the gate goes off, else the first call. */
function pitchCall(track: Track, start: number): number {
  for (let k = start; k < track.ctl.length && track.ctl[k]! & 1; k++) if (soundsPitch(track, k)) return k;
  return start;
}

function estimateTuning(tracks: Track[], clockHz: number, audible = false): { cents: number; distinct: number; matched: number; mode: number; counts: Map<number, number> } {
  const counts = new Map<number, number>();
  for (const t of tracks) {
    // Only the frequency at a gate-on edge is a note pitch; later calls of a note may be modulated.
    for (let k = 0; k < t.freq.length; k++) {
      if (t.ctl[k]! & 1 && (k === 0 || !(t.ctl[k - 1]! & 1)) && t.freq[k]! > 0) {
        const freq = t.freq[audible ? pitchCall(t, k) : k]!;
        if (freq > 0) counts.set(freq, (counts.get(freq) ?? 0) + 1);
      }
    }
  }
  if (!counts.size) return { cents: 0, distinct: 0, matched: 0, mode: 0, counts };
  const bins = new Map<number, number>();
  for (const [freq, n] of counts) {
    const hz = (freq * clockHz) / 16_777_216;
    const midi = 69 + 12 * Math.log2(hz / 440);
    const residual = (midi - Math.round(midi)) * 100;
    const bin = Math.round(residual / TUNING_BIN_CENTS) * TUNING_BIN_CENTS;
    // Weight by register size: a large register has a small rounding error.
    bins.set(bin, (bins.get(bin) ?? 0) + n * Math.min(freq, 4096));
  }
  let mode = 0;
  let best = -1;
  for (const [bin, weight] of [...bins].sort((a, b) => Math.abs(a[0]) - Math.abs(b[0]))) {
    if (weight > best) {
      best = weight;
      mode = bin;
    }
  }
  const candidates: number[] = [];
  const steps = Math.round(TUNING_REFINE_SPAN_CENTS / TUNING_REFINE_STEP_CENTS);
  for (let i = -steps; i <= steps; i++) {
    const c = Math.round((mode + i * TUNING_REFINE_STEP_CENTS) * 100) / 100;
    if (Math.abs(c) <= MAX_DETUNE_CENTS) candidates.push(c);
  }
  if (!candidates.includes(0)) candidates.push(0);
  candidates.sort((a, b) => Math.abs(a) - Math.abs(b));
  let bestCents = 0;
  let bestMatched = -1;
  for (const c of candidates) {
    let matched = 0;
    const trial = equalTuning(c);
    for (const [freq, n] of counts) if (exactSemitone(freq, trial, clockHz) !== undefined) matched += n;
    if (matched > bestMatched) {
      bestMatched = matched;
      bestCents = c;
    }
  }
  let total = 0;
  for (const n of counts.values()) total += n;
  return { cents: bestCents, distinct: counts.size, matched: bestMatched / Math.max(1, total), mode, counts };
}

/** The calls in which the pitch has to leave the range of small movements to count as a sweep. */
const SWEEP_CALLS = 64;

/**
 * Replaces register values that nobody can hear: the frequency while the test bit holds the oscillator or no waveform is
 * selected, and the pulse width while no pulse sounds. A player leaves the values of the note before in them, and equal notes would then become
 * different instruments. With the gate on, a call takes the value of the next one of its note that sounds, otherwise the
 * last value that sounded.
 */
export function settleInaudible(track: Pick<Track, "ctl" | "freq" | "pw" | "sr">): void {
  const { ctl, sr } = track;
  // With the gate off and a release of 0 (the usual hard restart) the envelope falls to zero within the call, but the rate
  // counter of the SID can delay that by up to 33 ms. So only small movements are held: a large one can still be heard.
  // Small steps of the pitch that together leave this range are a sweep, and holding would leave out some of its steps.
  const falls = (k: number): boolean => !(ctl[k]! & 1) && (sr[k]! & 15) === 0;
  const settle = (values: Uint16Array, sounds: (control: number) => boolean, small: (value: number, held: number) => boolean, unused?: number, sweeps = false): void => {
    let last: number | undefined, sweep = false;
    for (let k = 0; k < ctl.length; k++) {
      if (!falls(k)) sweep = false;
      else if (sweeps && !sweep && last !== undefined && values[k] !== last) {
        for (let i = k, before = last; !sweep && i < Math.min(ctl.length, k + SWEEP_CALLS) && falls(i) && sounds(ctl[i]!) && small(values[i]!, before); i++) {
          before = values[i]!;
          sweep = !small(before, last);
        }
      }
      if (falls(k) && !sweep && last !== undefined && small(values[k]!, last)) { values[k] = last; continue; }
      // Behind a large step the pitch is followed: the step back can be a small one, seen from the other side.
      if (falls(k) && sweeps && last !== undefined) sweep = true;
      if (sounds(ctl[k]!)) { last = values[k]!; continue; }
      let next = k;
      if (ctl[k]! & 1) while (next < ctl.length && ctl[next]! & 1 && !sounds(ctl[next]!)) next++;
      const found = next < ctl.length && ctl[next]! & 1 && sounds(ctl[next]!);
      const value = found ? values[next]! : last ?? unused;
      if (value !== undefined) values[k] = last = value;
    }
  };
  settle(track.freq, (control) => !(control & 0x08) && (control & 0xf0) !== 0, (value, held) => Math.abs(value - held) * 17 < held, undefined, true);
  settle(track.pw, (control) => (control & 0x48) === 0x40, (value, held) => Math.abs(value - held) < 200, 0x800);
}

// ---- step 3 and 4: segmentation and programs -----------------------------------------------------------------------

function* extractTracks(ir: FrameIr, first: number): Generator<void, Track[]> {
  const tracks: Track[] = [];
  const n = ir.calls.length - first;
  for (let sid = 0; sid < ir.sidCount; sid++) {
    for (let voice = 0; voice < 3; voice++) {
      const t: Track = {
        sid, voice,
        ctl: new Uint8Array(n), again: new Uint8Array(n), attacks: new Map(), releases: new Map(), freq: new Uint16Array(n), pw: new Uint16Array(n), ad: new Uint8Array(n), sr: new Uint8Array(n),
        cutoff: new Uint16Array(n), route: new Uint8Array(n), mode: new Uint8Array(n),
      };
      const o = voice * 7;
      for (let k = 0; k < n; k++) {
        if (k % 1024 === 0) yield;
        const { regs: r, control, attacks, releases } = ir.calls[first + k]!.sids[sid]!;
        const attack = attacks?.[voice as 0 | 1 | 2];
        if (attack) t.attacks.set(k, attack);
        const release = releases?.[voice as 0 | 1 | 2];
        if (release !== undefined) t.releases.set(k, release);
        const off = control[voice]!.findIndex((value) => !(value & 1));
        if (off >= 0 && r[o + 4]! & 1 && k && t.ctl[k - 1]! & 1) t.again[k] = 1;
        t.ctl[k] = r[o + 4]!;
        t.freq[k] = r[o]! | (r[o + 1]! << 8);
        t.pw[k] = r[o + 2]! | ((r[o + 3]! & 15) << 8);
        t.ad[k] = r[o + 5]!;
        t.sr[k] = r[o + 6]!;
        t.cutoff[k] = (r[0x15]! & 7) | (r[0x16]! << 3);
        t.route[k] = r[0x17]!;
        t.mode[k] = r[0x18]!;
      }
      tracks.push(t);
    }
  }
  return tracks;
}

/**
 * Attack rates that the counter of the envelope can have passed before the gate goes on, 220 cycles and less. A slower attack
 * always begins at once, and a gate in front of its envelope would lift the start of it by a few levels that are heard.
 */
const FASTEST_RATES = 5;

function* segmentTrack(track: Track, tune: TuningSpec, clockHz: number, speed: number, maxMidi: number, notes: { unsupported: Array<{ call: number; kind: string; detail: string }> },
  lead: boolean, audible = false, restartUnit = speed, ended = false): Generator<void, NoteSegment[]> {
  const n = track.ctl.length;
  const starts: number[] = [];
  for (let k = 0; k < n; k++) if (track.ctl[k]! & 1 && (k === 0 || !(track.ctl[k - 1]! & 1) || (audible && track.again[k]))) starts.push(k);
  if (lead) starts.unshift(0);
  const segs: NoteSegment[] = [];
  const mute = (k: number): boolean => (track.ctl[k]! & 8) !== 0 || (track.ctl[k]! & 0xf0) === 0;
  for (let i = 0; i < starts.length; i++) {
    if (i % 32 === 0) yield;
    const start = starts[i]!;
    let gateOff = start;
    while (gateOff < n && track.ctl[gateOff]! & 1 && gateOff !== starts[i + 1]) gateOff++;
    // Hard restart: the gate-off calls just before the start whose ADSR differs from the previous note's.
    let restart: RestartInfo = { calls: 0, ad: 0, sr: 0, test: false };
    const shaped = audible ? track.attacks.get(start) : undefined;
    // Steps of four levels, so that notes with nearly the same start share an instrument.
    if (shaped?.level && shaped.level >= 255) {
      // The faster attack was complete, so it is the attack of the note.
      const slow = track.ad[start]!;
      for (let k = start; k < n && track.ad[k] === slow && track.ctl[k]! & 1 && (k === start || !starts.includes(k)); k++) track.ad[k] = shaped.rate! << 4 | (slow & 15);
    } else if (shaped?.level) restart.level = Math.min(MAX_START_LEVEL, Math.max(4, 4 * Math.round(shaped.level / 4)));
    // A gate that goes on with the fastest attack, before the envelope is written, starts at once when the counter of the
    // envelope is below 9. It is after the fastest release. After a slower one, the fastest attack would miss it more often.
    if (shaped?.late) restart.late = true;
    else if (shaped?.late === false && !shaped.level && track.ad[start]! >> 4 <= FASTEST_RATES && start > 0 && !(track.sr[start - 1]! & 15)) restart.level = 1;
    if (i > 0 && audible && track.again[start]) {
      restart.regate = true;
      if (shaped?.off && !shaped.late) Object.assign(restart, { off: Math.min(MAX_REGATE_CYCLES, 100 * Math.round(shaped.off.cycles / 100)), ad: shaped.off.ad, sr: shaped.off.sr });
    }
    else if (i > 0) {
      const prev = segs[i - 1]!;
      const tailStart = prev.gateOff;
      let r = start;
      const rAd = track.ad[start - 1]!;
      const rSr = track.sr[start - 1]!;
      // The envelope of the note before can change while it sounds; what it had last counts when the restart silences the
      // oscillator. One that lets the note ring on stays part of the note before, whose table keeps its pitch.
      const held = audible && (track.ctl[start - 1]! & 8 || !(track.ctl[start - 1]! & 0xf0)) ? Math.max(prev.start, tailStart - 1) : prev.start;
      if (start - 1 >= tailStart && !(rAd === track.ad[held] && rSr === track.sr[held])) {
        while (r - 1 >= tailStart && track.ad[r - 1] === rAd && track.sr[r - 1] === rSr) r--;
        let test = false;
        for (let k = r; k < start; k++) if (track.ctl[k]! & 8) test = true;
        const silent = track.ctl.subarray(r, start).every((c) => (c & 0xf0) === 0) && (track.ctl[prev.start]! & 0xf0) !== 0;
        if (start - r <= HARD_RESTART_MAX_FRAMES * restartUnit) restart = { ...restart, calls: start - r, ad: rAd, sr: rSr, test, ...(silent ? { silent } : audible ? givenWave(track, r, start) : {}) };
      } else if (audible && start - 1 >= tailStart && mute(start - 1)) {
        // A restart can silence the oscillator and leave the envelope as it is. One whose envelope changes on the way does not.
        while (r - 1 >= tailStart && mute(r - 1) && track.ad[r - 1] === rAd && track.sr[r - 1] === rSr) r--;
        const sounded = !mute(Math.max(prev.start, r - 1));
        const bare = track.ctl.subarray(r, start).every((c) => (c & 0xf0) === 0);
        if (sounded && start - r <= HARD_RESTART_MAX_FRAMES * restartUnit) restart = { ...restart, calls: start - r, ad: rAd, sr: rSr, test: (track.ctl[start - 1]! & 8) !== 0, ...(bare ? { silent: true } : givenWave(track, r, start)) };
      }
    }
    const seg: NoteSegment = {
      start, gateOff, entryEnd: n, restart, length: 0, midi: 60, ad: track.ad[start]!, sr: track.sr[start]!,
      program: [], pitchApprox: false, instrument: -1, freqs: [], modulated: false, ...(lead && i === 0 ? { lead: true } : {}),
    };
    const release = audible ? track.releases.get(gateOff) : undefined;
    if (release !== undefined) seg.release = release ? "late" : "at_once";
    segs.push(seg);
  }
  // A hard restart that is already running at the end of the trace belongs to a note after the horizon. The note is
  // inferred (it is not observed) so that the restart inside the horizon is reproduced; it starts after the horizon.
  // A tune that has ended silences its voices instead, and no note follows.
  const lastSeg = segs[segs.length - 1];
  if (lastSeg && !ended && lastSeg.gateOff < n) {
    const ad = track.ad[n - 1]!;
    const sr = track.sr[n - 1]!;
    if (!(ad === lastSeg.ad && sr === lastSeg.sr)) {
      let r = 1;
      while (n - 1 - r >= lastSeg.gateOff && track.ad[n - 1 - r] === ad && track.sr[n - 1 - r] === sr) r++;
      let test = false;
      for (let k = n - r; k < n; k++) if (track.ctl[k]! & 8) test = true;
      const known = segs.slice(1).map((x) => x.restart.calls).filter((c) => c >= r);
      const total = known.length ? known.sort((a, b) => a - b)[Math.floor(known.length / 2)]! : Math.max(r, 2 * speed);
      // A release with its own envelope that lasts longer than any restart is not the start of the next note.
      if (!audible || r <= HARD_RESTART_MAX_FRAMES * restartUnit) segs.push({
        start: n - r + total, gateOff: n - r + total + 1, entryEnd: n - r + total + speed, restart: { calls: total, ad, sr, test, ...(track.ctl.subarray(n - r).every((c) => (c & 0xf0) === 0) && (track.ctl[lastSeg.start]! & 0xf0) !== 0 ? { silent: true } : {}) }, length: total + speed,
        midi: lastSeg.midi, ad: lastSeg.ad, sr: lastSeg.sr, program: [], pitchApprox: false, instrument: -1, phantom: true, freqs: [], modulated: false,
      });
    }
  }
  // The player stops the tables of a note during the restart of the next one. When the pitch, the pulse width or the waveform moves on in
  // these calls, they become part of the note before, with their envelope, and the next note has no restart.
  const movesOn = new Set<NoteSegment>();
  if (audible) for (const next of segs.slice(1)) {
    // The last call before a note cannot set an envelope of its own, so a change there stays a restart.
    const before = next.start - 1;
    if (next.phantom || next.restart.regate || before < 1 || track.ad[before] !== track.ad[before - 1] || track.sr[before] !== track.sr[before - 1]) continue;
    for (let k = next.start - Math.max(1, next.restart.calls); k < next.start; k++) {
      if (k > 0 && (track.freq[k] !== track.freq[k - 1] || (track.ctl[k]! & 0x40 && track.pw[k] !== track.pw[k - 1])
        || (!mute(k) && (track.ctl[k]! ^ track.ctl[k - 1]!) & 0xf6))) movesOn.add(next);
    }
    // With `regate` the player sends no gate-off of its own in the call before the attack, which would stop the tables.
    if (movesOn.has(next)) next.restart = { calls: 0, ad: 0, sr: 0, test: false, regate: true, ...(next.restart.level ? { level: next.restart.level } : {}), ...(next.restart.late ? { late: true } : {}) };
  }
  // The window of a note ends where the next note's restart begins.
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i]!;
    if (seg.phantom) {
      const before = segs[i - 1]!;
      // The inferred note uses the program of the note before it, so that every table offset stays in the playable range.
      seg.program = before.program.map((c) => ({ ...c }));
      seg.midi = before.midi;
      continue;
    }
    const next = segs[i + 1];
    const windowEnd = next ? next.start - (movesOn.has(next) || next.restart.regate ? 0 : Math.max(1, next.restart.calls)) : n;
    const end = Math.max(seg.start + 1, windowEnd);
    // Is the part after the gate-off a plain release (no change of waveform or pulse)? The frequency is not checked here: arpeggio
    // steps and a vibrato continue in the release, and the instrument's tables and the vibrato fit reproduce them; the F-diff checks the result.
    let plainTail = true;
    for (let k = seg.gateOff; k < end; k++) {
      if (k > 0 && (track.pw[k] !== track.pw[k - 1] || (track.ctl[k]! & ~1) !== (track.ctl[k - 1]! & ~1))) plainTail = false;
    }
    if (audible) {
      // The player stops a wavetable when the gate goes off, so a release that keeps moving, or that ends on another pitch
      // than the note's, is part of the note program. So is a change of the envelope.
      // A finished table keeps the pitch of its last step.
      const pitch = track.freq[Math.min(end - 1, pitchCall(track, seg.start))]!;
      if (seg.gateOff < end && track.freq[seg.gateOff - 1] !== pitch) plainTail = false;
      for (let k = seg.gateOff; k < end; k++) if (track.freq[k] !== pitch || track.ad[k] !== track.ad[k - 1] || track.sr[k] !== track.sr[k - 1]) plainTail = false;
    }
    // With a plain release the entry runs to the next note and the note's `gate_off` (frames before the end) switches the
    // gate off at the observed call, so the note program covers the gate-on calls only and notes of different duration
    // share one instrument. This needs the distance to the entry end to be a multiple of the call rate per frame.
    seg.entryEnd = next ? next.start : n;
    const releaseCalls = seg.entryEnd - seg.gateOff;
    const holdHr = next ? seg.gateOff >= end : false;
    // Otherwise a short gate-on part is written as a wavetable that switches the gate off.
    const minEntry = (i === 0 ? 2 * speed : seg.restart.calls) + speed;
    const viaGateOff = seg.gateOff < end && plainTail && !holdHr && releaseCalls % speed === 0 && releaseCalls / speed <= 255
      && seg.entryEnd - seg.start > releaseCalls;
    if (viaGateOff) seg.gateOffFrames = releaseCalls / speed;
    // A gate-on part long enough to be a note of its own can also be written as that note and a rest (see voiceEntries).
    if (viaGateOff && seg.gateOff - seg.start >= minEntry) seg.splitGateOff = true;
    const useGateEnd = viaGateOff || (seg.gateOff < end && plainTail && seg.gateOff - seg.start >= minEntry);
    seg.length = useGateEnd && !viaGateOff ? seg.gateOff - seg.start : seg.entryEnd - seg.start;
    const progEnd = useGateEnd ? seg.gateOff : end;
    // A note that starts with a frequency of zero (a test bit call) takes its pitch from the first call that sounds.
    let pitched = seg.start;
    while (pitched + 1 < progEnd && track.freq[pitched] === 0) pitched++;
    if (audible) pitched = Math.min(progEnd - 1, pitchCall(track, seg.start));
    const base = exactSemitone(track.freq[pitched]!, tune, clockHz);
    seg.pitchApprox = base === undefined;
    seg.midi = base ?? Math.max(MIDI_MIN, Math.min(maxMidi, track.freq[pitched] ? nearestSemitone(track.freq[pitched]!, tune.cents, clockHz) : 60));
    // The vibrato continues through the release and the restart calls, so the whole span up to the next note is checked.
    for (let k = seg.start; k < (next ? next.start : n); k++) seg.freqs.push(track.freq[k]!);
    seg.modulated = !audible && seg.freqs.some((f) => exactSemitone(f, tune, clockHz) === undefined);
    if (seg.modulated) notes.unsupported.push({ call: seg.start, kind: "pitch", detail: "frequency register is not an equal-temperament semitone under the measured tuning" });
    for (let k = seg.start; k < progEnd; k++) {
      const m = exactSemitone(track.freq[k]!, tune, clockHz);
      if (m === undefined) {
        seg.pitchApprox = true;
      }
      seg.program.push({
        wave: track.ctl[k]! & 0xfe, gate: track.ctl[k]! & 1,
        offset: m === undefined ? 0 : m - seg.midi, ...(m === undefined ? { reg: track.freq[k]! } : {}), pw: track.pw[k]!,
        ...(!audible && track.route[k]! & (1 << track.voice) ? { filt: { cutoff: track.cutoff[k]!, res: track.route[k]! >> 4, type: track.mode[k]! & 0x70 } } : {}),
      });
    }
    if (audible) markPitchSteps(seg, track, tune, clockHz);
    else markSlides(seg, track, progEnd, clockHz);
    // Pitch that is approximated keeps the semitone offset of the first call.
    if (seg.length < 1) seg.length = 1;
  }
  return segs;
}

/**
 * The wavetable of a note runs on during the restart of the next one. When the pitch of a note moves until the restart and
 * goes on moving in it, the program of the note gets these steps too. A pitch that changes in the restart alone is usually
 * that of the next note, and would make a new instrument for every interval.
 */
function movesInRestart(segs: NoteSegment[], track: Track, tune: TuningSpec, clockHz: number): void {
  for (const [i, seg] of segs.entries()) {
    const next = segs[i + 1], calls = seg.program.length, end = seg.start + calls;
    if (!next || seg.phantom || seg.lead || next.phantom || calls < 2 || !next.restart.calls || end !== next.start - next.restart.calls) continue;
    const { add: _add, ...last } = seg.program[calls - 1]!;
    if (last.slide || track.freq[end - 1] === track.freq[end - 2]) continue;
    for (let k = end; k < next.start && !(track.ctl[k]! & 9) && (track.ctl[k]! & 0xf6) === (track.ctl[end - 1]! & 0xf6) && track.freq[k] !== track.freq[k - 1]; k++) {
      seg.program.push({ ...last });
    }
    if (seg.program.length > calls) markPitchSteps(seg, track, tune, clockHz, calls);
  }
}

/**
 * Cuts the notes of a voice where one instrument cannot play on: at a change of ADSR inside the note, where a table would
 * need more than its 255 steps, and at the longest note of the language. The parts after the first continue the note.
 * `grid` is a length in calls that the parts keep to where the place is free, so that the rows of a pattern stay long.
 */
function continueNotes(segs: NoteSegment[], track: Track, grid: number, longest: number): NoteSegment[] {
  const fits = (program: ProgramCall[]): boolean => program.length <= CONTINUE_STEPS
    || [wavetableSteps(program, true), pulseSteps(program)?.steps].every((steps) => !steps || foldLoop(steps).steps.length <= CONTINUE_STEPS);
  const out: NoteSegment[] = [];
  for (const seg of segs) {
    if (seg.phantom || seg.lead) { out.push(seg); continue; }
    const total = seg.program.length;
    const cuts: Array<{ at: number; adsr: boolean }> = [];
    for (let k = 1; k < total; k++) {
      const at = seg.start + k;
      if (track.ad[at] !== track.ad[at - 1] || track.sr[at] !== track.sr[at - 1]) cuts.push({ at: k, adsr: true });
    }
    // With few changes each part gets its own instrument. A note that shapes its volume with many of them keeps its tables.
    const changes = cuts.length > MAX_ADSR_CHANGES ? cuts.splice(0).map(({ at }) => at) : [];
    const envelope = (from: number, to: number): Pick<NoteSegment, "envelope"> => {
      const inside = changes.filter((at) => at > from && at < to).map((at) => ({ at: at - from, ad: track.ad[seg.start + at]!, sr: track.sr[seg.start + at]! }));
      return inside.length ? { envelope: inside } : {};
    };
    const parts: Array<{ from: number; to: number; adsr: boolean }> = [];
    const bounds = [{ at: 0, adsr: false }, ...cuts, { at: total, adsr: false }];
    for (let i = 0; i + 1 < bounds.length; i++) {
      let from = bounds[i]!.at;
      let adsr = bounds[i]!.adsr;
      const to = bounds[i + 1]!.at;
      while (from < to) {
        let size = to - from;
        const program = seg.program.slice(from, to);
        if (size > longest || !fits(program)) {
          let calls = Math.max(1, Math.floor(CONTINUE_STEPS / grid)) * grid;
          while (calls * 2 < Math.min(size, longest) && fits(program.slice(0, calls * 2))) calls *= 2;
          size = Math.min(size, calls);
        }
        parts.push({ from, to: from + size, adsr });
        from += size;
        adsr = false;
      }
    }
    if (parts.length < 2) { out.push({ ...seg, ...envelope(0, total) }); continue; }
    // The part after the program (a plain release) belongs to the last part.
    for (const [i, part] of parts.entries()) {
      const last = i === parts.length - 1;
      const { splitGateOff: _split, gateOffFrames, ...base } = seg;
      out.push({
        ...base, start: seg.start + part.from, length: (last ? seg.length : part.to) - part.from, program: seg.program.slice(part.from, part.to),
        ad: track.ad[seg.start + part.from]!, sr: track.sr[seg.start + part.from]!,
        ...(i ? { continues: true as const, restart: { calls: 0, ad: 0, sr: 0, test: false }, ...(part.adsr || changes.includes(part.from) ? { setsAdsr: true as const } : {}) } : {}),
        ...(last && gateOffFrames ? { gateOffFrames } : {}),
        ...envelope(part.from, part.to),
      });
    }
  }
  return out;
}


// ---- vibrato fit ---------------------------------------------------------------------------------------------------

export interface VibratoFit {
  depth: number;
  rate: number;
  delayCalls: number;
}

/**
 * The frequency registers of a note under a vibrato, as the SIDSource player computes them: the base register `ft`,
 * a triangle of phase `ph` (increment `rateStep` per call after `delay` calls) scaled by the amplitudes
 * ft * mantissa / 2^(8 + shift), rounded half up, above and below the note.
 */
export function simulateVibrato(ft: number, up: [number, number], down: [number, number], rateStep: number, delay: number, length: number): number[] {
  // shr_p shifts the 24-bit product right by the shift, then rounds the upper two bytes by the top bit of the low byte.
  const amplitude = (mantissa: number, shift: number): number => {
    const q = Math.floor((ft * mantissa) / 2 ** shift);
    return (q >> 8) + ((q & 0xff) >= 0x80 ? 1 : 0);
  };
  const ampUp = amplitude(up[0], up[1]);
  const ampDown = amplitude(down[0], down[1]);
  const out: number[] = [];
  let phase = 0;
  let wait = delay;
  for (let k = 0; k < length; k++) {
    let f = ft;
    if ((ampUp || ampDown) && wait === 0) {
      let t = phase & 0x7f;
      if (t >= 0x40) t ^= 0x7f;
      const scale = t * 2;
      const down2 = phase & 0x80;
      const product = ((down2 ? ampDown : ampUp) * scale) * 2;
      const delta = Math.floor(product / 256) + ((product & 0xff) >= 0x80 ? 1 : 0);
      f = down2 ? Math.max(0, ft - delta) : Math.min(0xffff, ft + delta);
    }
    out.push(f);
    if (wait > 0) wait--;
    else phase = (phase + rateStep) & 0xff;
  }
  return out;
}

/**
 * Searches depth, rate and delay that reproduce the frequency registers of every note of an instrument exactly.
 * The depth candidates come from the amplitude seen in the trace; the rate is every phase step 1 to 255 and the delay
 * every call count up to the first deviation. Returns the first exact fit, preferring a smaller delay and then a
 * depth with fewer decimals.
 */
export function fitVibrato(members: Array<{ midi: number; freqs: number[] }>, tune: TuningSpec | number, clockHz: number, speed: number, fps: number): VibratoFit | undefined {
  const sample = members.slice(0, VIBRATO_MAX_MEMBERS);
  const spec = typeof tune === "number" ? equalTuning(tune) : tune;
  const fts = sample.map((m) => registerOf(m.midi, spec, clockHz));
  let maxDev = 0;
  let firstDeviation = Infinity;
  sample.forEach((m, i) => {
    const k = m.freqs.findIndex((f) => f !== fts[i]);
    if (k >= 0) firstDeviation = Math.min(firstDeviation, k);
    for (const f of m.freqs) maxDev = Math.max(maxDev, Math.abs(f - fts[i]!) / fts[i]!);
  });
  if (!Number.isFinite(firstDeviation)) return undefined;
  const estimate = 12 * Math.log2(1 + maxDev);
  if (estimate > VIBRATO_MAX_DEPTH * (1 + VIBRATO_DEPTH_SPAN)) return undefined;
  const pairs = new Map<string, { depth: number; up: [number, number]; down: [number, number] }>();
  const decimals = (x: number): number => (String(x).split(".")[1] ?? "").length;
  const low = Math.max(VIBRATO_MIN_DEPTH, estimate * (1 - VIBRATO_DEPTH_SPAN));
  const high = Math.min(VIBRATO_MAX_DEPTH, estimate * (1 + VIBRATO_DEPTH_SPAN) + VIBRATO_DEPTH_STEP);
  for (let d = Math.ceil(low / VIBRATO_DEPTH_STEP); d * VIBRATO_DEPTH_STEP <= high; d++) {
    const depth = Math.round(d * VIBRATO_DEPTH_STEP * 1000) / 1000;
    const up = mantissaShift((128 / 126) * (2 ** (depth / 12) - 1));
    const down = mantissaShift((128 / 126) * (1 - 2 ** (-depth / 12)));
    const key = `${up}:${down}`;
    const known = pairs.get(key);
    if (!known || decimals(depth) < decimals(known.depth)) pairs.set(key, { depth, up, down });
  }
  const minRate = Math.max(1, Math.ceil((VIBRATO_MIN_RATE_HZ * 256) / fps));
  const maxRate = Math.min(255, Math.floor((VIBRATO_MAX_RATE_HZ * 256) / fps));
  // The vibrato changes the register at the earliest on the call after its delay has run out.
  const maxDelay = Math.min(VIBRATO_MAX_DELAY_CALLS, firstDeviation);
  for (let delay = 0; delay <= maxDelay; delay += speed) {
    for (let rateStep = minRate; rateStep <= maxRate; rateStep++) {
      for (const c of pairs.values()) {
        let ok = true;
        for (let i = 0; i < sample.length && ok; i++) ok = matchesVibrato(fts[i]!, c.up, c.down, rateStep, delay, sample[i]!.freqs);
        if (ok) return { depth: c.depth, rate: Math.round((rateStep * fps) / 256 * 10000) / 10000, delayCalls: delay };
      }
    }
  }
  return undefined;
}

function matchesVibrato(ft: number, up: [number, number], down: [number, number], rateStep: number, delay: number, want: number[]): boolean {
  // Same arithmetic as simulateVibrato, compared call by call so that a candidate is rejected at its first difference.
  const amplitude = (mantissa: number, shift: number): number => {
    const q = Math.floor((ft * mantissa) / 2 ** shift);
    return (q >> 8) + ((q & 0xff) >= 0x80 ? 1 : 0);
  };
  const ampUp = amplitude(up[0], up[1]);
  const ampDown = amplitude(down[0], down[1]);
  let phase = 0;
  let wait = delay;
  for (let k = 0; k < want.length; k++) {
    let f = ft;
    if ((ampUp || ampDown) && wait === 0) {
      let t = phase & 0x7f;
      if (t >= 0x40) t ^= 0x7f;
      const down2 = phase & 0x80;
      const product = (down2 ? ampDown : ampUp) * t * 4;
      const delta = Math.floor(product / 256) + ((product & 0xff) >= 0x80 ? 1 : 0);
      f = down2 ? Math.max(0, ft - delta) : Math.min(0xffff, ft + delta);
    }
    if (f !== want[k]) return false;
    if (wait > 0) wait--;
    else phase = (phase + rateStep) & 0xff;
  }
  return true;
}


/**
 * Writes the pitch of every call as a wavetable step can play it exactly: a semitone offset from the note, an absolute
 * register (drum noise, and pitches outside the note range), or register units added to the pitch of the call before
 * (slides and vibrato of any shape). The choice depends only on earlier calls, so a shorter note of the same instrument
 * gets the start of the same steps.
 */
function markPitchSteps(seg: NoteSegment, track: Track, tune: TuningSpec, clockHz: number, from = 0): void {
  let slope = from ? seg.program[from - 1]!.add ?? 0 : 0;
  for (const [i, call] of seg.program.entries()) {
    if (i < from) continue;
    const k = seg.start + i;
    const freq = track.freq[k]!;
    const change = i ? freq - track.freq[k - 1]! : 0;
    const m = exactSemitone(freq, tune, clockHz);
    const offset = m === undefined ? undefined : m - seg.midi;
    delete call.reg;
    call.exact = true;
    call.offset = 0;
    if (i && slope && change === slope) call.add = change;
    else if (offset === 0) slope = 0;
    else if (offset !== undefined && Math.abs(offset) <= MAX_STEP_OFFSET && (soundsPitch(track, k) || freq < LOWEST_NOTE_REGISTER)) { call.offset = offset; slope = 0; }
    else if (i && Math.abs(change) < MAX_STEP_ADD && soundsPitch(track, k) && soundsPitch(track, k - 1)) { call.add = change; slope = change; }
    else { call.reg = freq; slope = 0; }
  }
}

/**
 * Marks runs of calls whose frequency registers are a linear interpolation in Hz between two equal-temperament
 * pitches (the `slide_to` of a wavetable step, which the player writes as raw registers, without the voice tuning).
 * The run starts on an equal-temperament call, ends on one, and the calls between are not equal-temperament pitches.
 */
function markSlides(seg: NoteSegment, track: Track, progEnd: number, clockHz: number): void {
  const hzOf = (midi: number): number => midiToHz(midi);
  const register = (hz: number): number => Math.max(0, Math.min(0xffff, Math.round((hz * 16_777_216) / clockHz)));
  for (let k = seg.start + 1; k < progEnd; k++) {
    const call = seg.program[k - seg.start]!;
    if (call.slide || exactSemitone(track.freq[k]!, PLAIN, clockHz) !== undefined) continue;
    const k0 = k - 1;
    const from = exactSemitone(track.freq[k0]!, PLAIN, clockHz);
    if (from === undefined || seg.program[k0 - seg.start]!.slide) continue;
    for (let e = k + 1; e < progEnd && e - k0 < 255; e++) {
      const to = exactSemitone(track.freq[e]!, PLAIN, clockHz);
      if (to === undefined) continue;
      const n = e - k0 + 1;
      let ok = true;
      for (let c = 0; c < n && ok; c++) {
        const hz = hzOf(from) + (hzOf(to) - hzOf(from)) * (c / (n - 1));
        ok = register(hz) === track.freq[k0 + c];
      }
      if (!ok) continue;
      for (let c = 0; c < n; c++) {
        const target = seg.program[k0 + c - seg.start]!;
        target.slide = { from: from - seg.midi, to: to - seg.midi, count: n };
        target.offset = from - seg.midi;
      }
      k = e;
      break;
    }
  }
}

// ---- instruments ---------------------------------------------------------------------------------------------------

const WAVE_NAMES: Record<number, string> = {
  0x10: "tri", 0x20: "saw", 0x40: "pulse", 0x80: "noise", 0x30: "tri+saw", 0x50: "tri+pulse", 0x60: "saw+pulse", 0x70: "tri+saw+pulse",
};

function waveName(wave: number): string | undefined {
  return WAVE_NAMES[wave & 0xf0];
}

/**
 * The waveform of the restart calls `from` to `to` when it differs from the call before. It matters with the TEST bit too:
 * noise with another waveform changes the noise register then, and the next noise sounds different.
 */
function givenWave(track: Track, from: number, to: number): { wave?: number } {
  const wave = track.ctl[from]! & 0xf0;
  if (!wave || from < 1 || (track.ctl[from - 1]! & 0xf0) === wave) return {};
  for (let k = from; k < to; k++) if ((track.ctl[k]! & 0xf0) !== wave) return {};
  return { wave };
}

/** The name of a wavetable step's waveform; `none` (SIDSource 1.5) when no waveform bit is set. */
function stepWaveName(wave: number, audible = false): string | undefined {
  // Noise combined with other waveforms needs SIDSource 1.8, the version an audible recovery writes.
  if (audible && (wave & 0x80) && (wave & 0x70)) return `noise+${WAVE_NAMES[wave & 0x70]}`;
  return wave & 0xf0 ? waveName(wave) : "none";
}

/** The waveform that sounds in most gate-on calls of a program: the instrument's own waveform, which a first call without a usable waveform (a test bit start) does not name. */
function dominantWave(program: ProgramCall[]): number | undefined {
  const counts = new Map<number, number>();
  for (const c of program) if (waveName(c.wave)) counts.set(c.wave & 0xf0, (counts.get(c.wave & 0xf0) ?? 0) + (c.gate ? 2 : 1));
  return [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0];
}

function sameCall(a: ProgramCall, b: ProgramCall): boolean {
  return a.wave === b.wave && a.gate === b.gate && a.offset === b.offset && a.pw === b.pw && a.add === b.add && (a.exact ? a.reg === b.reg : true)
    && a.slide?.from === b.slide?.from && a.slide?.to === b.slide?.to && a.slide?.count === b.slide?.count
    && a.filt?.cutoff === b.filt?.cutoff && a.filt?.res === b.filt?.res && a.filt?.type === b.filt?.type;
}

function isPrefix(shorter: ProgramCall[], longer: ProgramCall[]): boolean {
  if (shorter.length > longer.length) return false;
  for (let i = 0; i < shorter.length; i++) if (!sameCall(shorter[i]!, longer[i]!)) return false;
  return true;
}

/** From this number of different note programs on, pulse widths that run on across notes are written relative to the note before. */
const CARRY_FROM_PROGRAMS = 200;

/**
 * A player that lets the pulse width run on across notes gives every note another first width, and equal notes would
 * become different instruments. Where notes differ only in it, their widths are made relative (`carry`): the instrument
 * then adds to the width that the note before left. A score with few instruments keeps absolute widths, because an
 * approximated note cannot move the widths of the notes after it then.
 */
function carryPulseWidths(segsByTrack: NoteSegment[][], tracks: Track[]): void {
  const relative = (value: number, by: number): number => (((value - by) % 4096) + 4096) % 4096;
  const programs = new Set<string>();
  const alike = new Map<string, { segments: Array<{ seg: NoteSegment; carry: number }>; widths: Set<number> }>();
  segsByTrack.forEach((segs, t) => segs.forEach((seg, i) => {
    const first = seg.program[0];
    if (!first) return;
    const { restart: r } = seg;
    const base = [seg.ad, seg.sr, r.calls, r.ad, r.sr, r.test, r.silent, r.wave, r.regate, r.off, r.level, r.late, seg.release, seg.continues];
    const calls = seg.program.map(({ pw, reg, ...call }) => [Object.values(call), reg, relative(pw, first.pw)]);
    const key = JSON.stringify([base, calls]);
    programs.add(`${first.pw}:${key}`);
    const { pw } = tracks[t]!;
    if (i === 0 || seg.start === 0 || first.pw !== pw[seg.start]) return;
    // The gate-off before a new attack stops the pulse table: at least one call before the note, or for its whole hard
    // restart. What the tune adds in those calls is made up at the start of the note, or the widths would drift apart.
    const stopped = seg.continues || r.regate ? 0 : Math.max(1, r.calls);
    const carry = relative(first.pw, pw[Math.max(0, seg.start - 1 - stopped)]! - 2048) - 2048;
    const group = alike.get(`${carry}:${key}`) ?? { segments: [], widths: new Set() };
    group.segments.push({ seg, carry });
    group.widths.add(first.pw);
    alike.set(`${carry}:${key}`, group);
  }));
  if (programs.size < CARRY_FROM_PROGRAMS) return;
  for (const { segments, widths } of alike.values()) {
    if (widths.size < 2) continue;
    for (const { seg, carry } of segments) {
      const by = seg.program[0]!.pw - 2048;
      seg.program = seg.program.map((call) => ({ ...call, pw: relative(call.pw, by) }));
      seg.carry = carry;
    }
  }
}

/**
 * The player takes one more table step in the call that switches the gate off. A note that ends there can use the
 * beginning of a longer program only when that step changes nothing. In a part of a note whose gate goes off by a tie the
 * table runs on for the whole release, so all these steps count.
 */
function holdsAfter(seg: NoteSegment, longer: ProgramCall[], speed: number): boolean {
  if (seg.gateOffFrames === undefined && !seg.splitGateOff) return true;
  const last = seg.program[seg.program.length - 1]!;
  const runsOn = seg.continues || seg.envelope ? Math.max(1, (seg.gateOffFrames ?? 0) * speed) : 1;
  return longer.slice(seg.program.length, seg.program.length + runsOn).every((next) =>
    next.wave === last.wave && next.pw === last.pw && !next.add && (next.add === 0 || (next.offset === last.offset && next.reg === last.reg)));
}

/** Run-length encodes the per-call wave, gate and offset into wavetable steps. */
function wavetableSteps(program: ProgramCall[], regSteps: boolean): Array<Record<string, unknown>> | undefined {
  const steps: Array<Record<string, unknown>> = [];
  let i = 0;
  while (i < program.length) {
    const c = program[i]!;
    if (c.slide) {
      const name = stepWaveName(c.wave, c.exact);
      if (!name) return undefined;
      const step: Record<string, unknown> = { wave: name };
      if (c.wave & 0x08) step.test = true;
      if (c.wave & 0x04) step.ring = true;
      if (c.wave & 0x02) step.sync = true;
      if (!c.gate) step.gate = false;
      if (c.slide.from !== 0) step.note = c.slide.from > 0 ? `+${c.slide.from}` : String(c.slide.from);
      step.slide_to = c.slide.to >= 0 ? `+${c.slide.to}` : String(c.slide.to);
      step.calls = c.slide.count;
      steps.push(step);
      i += c.slide.count;
      continue;
    }
    let j = i + 1;
    const regOf = (x: ProgramCall): string | number | undefined => (x.add !== undefined ? `+${x.add}` : regSteps ? x.reg : undefined);
    while (j < program.length && !program[j]!.slide && program[j]!.wave === c.wave && program[j]!.gate === c.gate && program[j]!.offset === c.offset && regOf(program[j]!) === regOf(c)) j++;
    const name = stepWaveName(c.wave, c.exact);
    if (!name) return undefined;
    const step: Record<string, unknown> = { wave: name };
    if (c.wave & 0x08) step.test = true;
    if (c.wave & 0x04) step.ring = true;
    if (c.wave & 0x02) step.sync = true;
    if (!c.gate) step.gate = false;
    if (c.add !== undefined) step.add = c.add;
    else if (regSteps && c.reg !== undefined) step.reg = c.reg;
    else if (c.offset !== 0) step.note = c.offset > 0 ? `+${c.offset}` : String(c.offset);
    step.calls = Math.min(255, j - i);
    steps.push(step);
    // A run longer than 255 calls continues in a further step.
    for (let left = j - i - 255; left > 0; left -= 255) steps.push({ ...step, calls: Math.min(255, left) });
    i = j;
  }
  return steps;
}

/**
 * Run-length encodes the per-call pulse width into table steps: `set` for the first call, `add` for runs of equal difference.
 * A width of 0 or 4095, or a difference that wraps modulo 4096, cannot be written with clamping adds; the table then
 * uses SIDSource 1.5 `wrap: true` (adds modulo 4096, width 0 allowed) and every step after the first is an `add`.
 */
function pulseSteps(program: ProgramCall[], relative = false): { steps: Array<Record<string, unknown>>; wrap: boolean } | undefined {
  const pw = program.map((c) => c.pw);
  if (pw.every((v) => v === pw[0])) return undefined;
  const signed = (d: number): number => ((d + 2048 + 4096 * 2) % 4096) - 2048;
  let wrap = pw.some((v, i) => (i > 0 && (v === 0 || v === 4095)) || (i > 0 && signed(v - pw[i - 1]!) !== v - pw[i - 1]!));
  const first = pw[0]!;
  if (relative || first < 1 || first > 4094) wrap = true;
  const steps: Array<Record<string, unknown>> = [];
  if (first <= 4094) steps.push({ set: first, calls: 1 });
  else steps.push({ add: signed(first - 2048), calls: 1 });
  let i = 1;
  while (i < pw.length) {
    const d = wrap ? signed(pw[i]! - pw[i - 1]!) : pw[i]! - pw[i - 1]!;
    let j = i + 1;
    while (j < pw.length && (wrap ? signed(pw[j]! - pw[j - 1]!) : pw[j]! - pw[j - 1]!) === d) j++;
    if (!wrap && (d < -2048 || d > 2047)) {
      steps.push({ set: pw[i], calls: 1 });
      j = i + 1;
    } else {
      steps.push({ add: d, calls: Math.min(255, j - i) });
      for (let left = j - i - 255; left > 0; left -= 255) steps.push({ add: d, calls: Math.min(255, left) });
    }
    i = j;
  }
  return { steps, wrap };
}

/**
 * The steps of `pulseSteps` with fractions: a sweep whose differences alternate between neighbouring values becomes one
 * step. `first` is a `set`, which gives the fraction its start.
 */
function fractionalPulseSteps(program: ProgramCall[], wrap: boolean): Array<Record<string, unknown>> | undefined {
  const first = program[0]!.pw;
  if (first < 2 || first > 4094) return undefined;
  // The widths without the wrap at 4096, in units of 1/256.
  const at = [first * 256];
  for (let i = 1; i < program.length; i += 1) {
    const d = program[i]!.pw - program[i - 1]!.pw;
    if (!wrap && Math.abs(d) > 2047) return undefined;
    at.push(at[i - 1]! + 256 * (wrap ? ((d + 2048 + 8192) % 4096) - 2048 : d));
  }
  /** The longest run behind call `i` with one speed, when the player is at `exact` there. */
  const run = (i: number, exact: number): { calls: number; speed: number } => {
    let low = -Infinity, high = Infinity, calls = 0, speed = 0;
    while (i + calls + 1 < at.length) {
      const n = calls + 1, least = at[i + n]! - exact;
      low = Math.max(low, Math.ceil(least / n));
      high = Math.min(high, Math.floor((least + 255) / n));
      if (low > high) break;
      calls = n;
      // The roundest speed reads best, and other instruments are more likely to have the same one.
      let unit = 256;
      while (Math.ceil(low / unit) * unit > high) unit /= 2;
      speed = Math.ceil(low / unit) * unit;
    }
    return { calls, speed };
  };
  // The start fraction that makes the first sweep longest.
  let exact = at[0]!, longest = run(0, exact).calls;
  for (let start = 16; start < 256; start += 16) {
    const { calls } = run(0, at[0]! + start);
    if (calls > longest) { longest = calls; exact = at[0]! + start; }
  }
  const steps: Array<Record<string, unknown>> = [{ set: exact / 256, calls: 1 }];
  for (let i = 0; i + 1 < at.length;) {
    const { calls, speed } = run(i, exact);
    for (let left = calls; left > 0; left -= 255) steps.push({ add: speed / 256, calls: Math.min(255, left) });
    exact += speed * calls;
    i += calls;
  }
  return steps;
}

const FILTER_TYPE_NAMES: Record<number, string> = {
  0x10: "lowpass", 0x20: "bandpass", 0x40: "highpass", 0x50: "lowpass+highpass", 0x60: "bandpass+highpass", 0x70: "all",
};

/** Filter table steps of a note: a `cutoff` step for the first call, then `add` runs of equal cutoff difference. */
function filterSteps(program: ProgramCall[]): Array<Record<string, unknown>> | undefined {
  const f = [];
  for (const c of program) {
    if (!c.filt) break;
    f.push(c.filt);
  }
  if (!f.length) return undefined;
  if (!FILTER_TYPE_NAMES[f[0]!.type]) return undefined;
  const steps: Array<Record<string, unknown>> = [{ cutoff: f[0]!.cutoff, resonance: f[0]!.res, type: FILTER_TYPE_NAMES[f[0]!.type], calls: 1 }];
  let i = 1;
  while (i < f.length) {
    const changed = f[i]!.res !== f[i - 1]!.res || f[i]!.type !== f[i - 1]!.type;
    const d = f[i]!.cutoff - f[i - 1]!.cutoff;
    if (changed) {
      if (!FILTER_TYPE_NAMES[f[i]!.type] || d < -2048 || d > 2047) return undefined;
      steps.push({ add: d, resonance: f[i]!.res, type: FILTER_TYPE_NAMES[f[i]!.type], calls: 1 });
      i++;
      continue;
    }
    let j = i + 1;
    while (j < f.length && f[j]!.res === f[j - 1]!.res && f[j]!.type === f[j - 1]!.type && f[j]!.cutoff - f[j - 1]!.cutoff === d) j++;
    if (d < -2048 || d > 2047) return undefined;
    steps.push({ add: d, calls: Math.min(255, j - i) });
    for (let left = j - i - 255; left > 0; left -= 255) steps.push({ add: d, calls: Math.min(255, left) });
    i = j;
  }
  return steps;
}

/** Z-function: z[i] is the length of the longest common prefix of a and a[i..]. */
function zFunction(a: number[]): number[] {
  const n = a.length;
  const z = new Array<number>(n).fill(0);
  for (let i = 1, l = 0, r = 0; i < n; i++) {
    if (i < r) z[i] = Math.min(r - i, z[i - l]!);
    while (i + z[i]! < n && a[z[i]!] === a[i + z[i]!]) z[i]!++;
    if (i + z[i]! > r) {
      l = i;
      r = i + z[i]!;
    }
  }
  return z;
}

/**
 * Folds a step list whose tail repeats into a shorter list with a loop index; a shorter last step still matches.
 * Returns the smallest loop start and, for that start, the smallest period, in time linear in the number of steps:
 * the steps are numbered by (key, calls), reversed, and the Z-function gives for every period the length of the
 * matching tail. The last step may match with fewer calls, which is checked with a second Z-function of the list without it.
 */
export function foldLoop(steps: Array<Record<string, unknown>>): { steps: Array<Record<string, unknown>>; loop?: number } {
  const n = steps.length;
  const ids = new Map<string, number>();
  const idOf = (key: string): number => {
    let id = ids.get(key);
    if (id === undefined) ids.set(key, (id = ids.size));
    return id;
  };
  const keys = steps.map((s) => idOf(JSON.stringify({ ...s, calls: undefined })));
  const calls = steps.map((s) => Number(s.calls));
  const symbols = steps.map((_, i) => idOf(`${keys[i]}/${calls[i]}`));
  const r = symbols.slice().reverse();
  const z = zFunction(r);
  const z1 = zFunction(r.slice(1));
  let bestStart = Infinity;
  let bestPeriod = 0;
  for (let period = 1; 2 * period <= n; period++) {
    let len = z[period]!;
    // Step n-1 (r[0]) may match with fewer calls than the step one period before it.
    if (r[0] !== r[period] && keys[n - 1] === keys[n - 1 - period] && calls[n - 1]! <= calls[n - 1 - period]!) len = 1 + (period < z1.length ? z1[period]! : 0);
    const t0 = n - len;
    const first = Math.max(t0, period);
    if (n - first < period) continue;
    const start = Math.max(0, t0 - period);
    if (start < bestStart) {
      bestStart = start;
      bestPeriod = period;
    }
  }
  if (bestPeriod === 0) return { steps };
  return { steps: steps.slice(0, bestStart + bestPeriod), loop: bestStart };
}

/** Appends a step after the last one, or puts it in the place of the last one of a full table. */
function holdEnd(steps: Array<Record<string, unknown>>, step: (last: Record<string, unknown>) => Record<string, unknown>): void {
  const held = step(steps[steps.length - 1]!);
  if (steps.length >= MAX_TABLE_STEPS) steps[steps.length - 1] = held;
  else steps.push(held);
}

/** Ends a table that is longer than the player holds: it plays its start and then keeps the last step. */
function cutTable(table: { steps: unknown[]; loop?: number }): void {
  table.steps.length = MAX_TABLE_STEPS;
  if (table.loop !== undefined && table.loop >= MAX_TABLE_STEPS) delete table.loop;
}

/** Pulse tables up to this length stay in whole units. */
const FRACTION_STEPS = 6;

/** The duty cycle that gives the pulse width register the value 1. */
const PULSE_WIDTH_ONE = 0.00025;

function buildInstrumentYaml(program: ProgramCall[], ad: number, sr: number, restart: RestartInfo, speed: number,
  gap: { unsupported: Array<{ kind: string; detail: string }>; filterRecovered?: boolean }, vibrato?: VibratoFit, regSteps = false, carry?: number, release?: "late" | "at_once"): Record<string, unknown> {
  const first = program[0]!;
  const inst: Record<string, unknown> = {};
  const name = waveName(first.wave);
  inst.waveform = name ?? WAVE_NAMES[dominantWave(program) ?? 0x40]!;
  const unnamed = program.find((c) => !stepWaveName(c.wave, c.exact));
  if (unnamed) gap.unsupported.push({ kind: "waveform", detail: `control value $${unnamed.wave.toString(16)} combines noise with another waveform` });
  if (first.wave & 0x04) inst.ring = true;
  if (first.wave & 0x02) inst.sync = true;
  inst.adsr = [ad >> 4, ad & 15, sr >> 4, sr & 15];
  const pulseResult = pulseSteps(program, carry !== undefined);
  const pulse = pulseResult?.steps;
  if (pulse) {
    let folded = foldLoop(pulse);
    if (first.exact && carry === undefined && folded.steps.length > FRACTION_STEPS) {
      const steps = fractionalPulseSteps(program, pulseResult!.wrap);
      if (steps && steps.length < folded.steps.length) folded = { steps };
    }
    if (folded.steps.length > MAX_TABLE_STEPS && first.exact) cutTable(folded);
    const table: Record<string, unknown> = { steps: folded.steps };
    if (folded.loop !== undefined) table.loop = folded.loop;
    if (pulseResult!.wrap) table.wrap = true;
    if (folded.steps.length > MAX_TABLE_STEPS && first.exact) cutTable(folded);
    if (folded.steps.length > MAX_TABLE_STEPS) gap.unsupported.push({ kind: "pulsetable", detail: `${folded.steps.length} steps exceed ${MAX_TABLE_STEPS}` });
    inst.pulsetable = table;
  } else if (first.pw !== 0x800 && first.pw >= 1 && first.pw <= 4094) {
    inst.pulse_width = first.pw;
  }
  if (!pulse && first.pw === 0) {
    // A constant width of 0 is a one-step pulse table (SIDSource 1.5 accepts `set: 0`).
    inst.pulsetable = { steps: [{ set: 0, calls: 1 }] };
  }
  const filter = filterSteps(program);
  if (filter) {
    const folded = foldLoop(filter);
    const table: Record<string, unknown> = { steps: folded.steps };
    if (folded.steps.length > MAX_TABLE_STEPS && first.exact) cutTable(folded);
    if (folded.loop !== undefined) table.loop = folded.loop;
    inst.filtertable = table;
    gap.filterRecovered = true;
  } else if (program.some((c) => c.filt)) {
    gap.unsupported.push({ kind: "filtertable", detail: "the filter state of a routed note cannot be written as a filter table" });
  }
  const needsWavetable = !name || program.some((c) => c.wave !== first.wave || !c.gate || c.offset !== 0 || c.add !== undefined || !!c.slide || (regSteps && c.reg !== undefined));
  if (needsWavetable) {
    const steps = wavetableSteps(program, regSteps);
    if (steps) {
      const folded = foldLoop(steps);
      if (folded.steps.length > MAX_TABLE_STEPS && first.exact) cutTable(folded);
      if (folded.steps.length > MAX_TABLE_STEPS) gap.unsupported.push({ kind: "wavetable", detail: `${folded.steps.length} steps exceed ${MAX_TABLE_STEPS}` });
      inst.wavetable = folded.steps;
      if (folded.loop !== undefined) inst.loop = folded.loop;
      // Every step names its waveform; the instrument's own one is what remains when the tables are dropped to fit the budget.
      inst.waveform = WAVE_NAMES[dominantWave(program) ?? 0x40]!;
    }
  }
  if (first.exact) {
    // A table repeats its last step. One that ends while the pitch or the width still moves gets a step that holds.
    const wave = inst.wavetable as Array<Record<string, unknown>> | undefined;
    if (!wave) inst.wavetable = [{ wave: stepWaveName(first.wave, true) ?? "none", ...(first.wave & 0x08 ? { test: true } : {}), ...(first.wave & 0x04 ? { ring: true } : {}),
      ...(first.wave & 0x02 ? { sync: true } : {}), ...(first.gate ? {} : { gate: false }), calls: 1 }];
    else if (inst.loop === undefined && wave[wave.length - 1]!.add) holdEnd(wave, (step) => { const { add: _add, ...rest } = step; return { ...rest, note: "hold", calls: 1 }; });
    const width = inst.pulsetable as { steps: Array<Record<string, unknown>>; loop?: number } | undefined;
    if (width && width.loop === undefined && width.steps[width.steps.length - 1]!.add) holdEnd(width.steps, () => ({ add: 0, calls: 1 }));
    if (!width) { inst.pulsetable = { steps: [{ set: Math.min(4094, first.pw), calls: 1 }] }; delete inst.pulse_width; }
  }
  if (carry !== undefined) {
    const width = inst.pulsetable as { steps: Array<Record<string, unknown>>; wrap?: boolean; continue?: boolean };
    width.steps = [{ add: carry, calls: 1 }, ...width.steps.slice(1)];
    if (width.steps.length === 1 && carry) width.steps.push({ add: 0, calls: 1 });
    width.wrap = true;
    width.continue = true;
  }
  if (vibrato) inst.vibrato = { depth: vibrato.depth, rate: vibrato.rate, ...(vibrato.delayCalls ? { delay: vibrato.delayCalls / speed } : {}) };
  const frames = restart.calls / speed;
  const isDefault = restart.calls === 2 * speed && restart.ad === 0 && restart.sr === 0 && !restart.test && !restart.level && !restart.late;
  if (!isDefault) {
    if (!Number.isInteger(frames)) gap.unsupported.push({ kind: "hard_restart", detail: `${restart.calls} restart calls are not a multiple of speed ${speed}` });
    // The language counts a restart in whole frames: 1 to 255, and zero disables it (then it cannot set ADSR or the test bit).
    const wholeFrames = restart.calls === 0 ? 0 : Math.max(1, Math.min(255, Math.round(frames)));
    const hr: Record<string, unknown> = { frames: wholeFrames };
    if (wholeFrames > 0 && (restart.ad || restart.sr)) hr.adsr = [restart.ad >> 4, restart.ad & 15, restart.sr >> 4, restart.sr & 15];
    if (wholeFrames > 0 && restart.test) hr.test = true;
    if (wholeFrames > 0 && (restart.silent || restart.wave)) hr.wave = stepWaveName(restart.wave ?? 0, true);
    if (!wholeFrames && restart.regate) hr.regate = restart.off ?? true;
    if (!wholeFrames && restart.off) hr.adsr = [restart.ad >> 4, restart.ad & 15, restart.sr >> 4, restart.sr & 15];
    if (restart.late) hr.late_start = true;
    else if (restart.level) hr.start_level = restart.level;
    inst.hard_restart = hr;
  }
  if (release) inst.release_start = release;
  // A step without `ring` or `sync` takes the setting of the instrument, so a step that turns one off has to say so.
  for (const step of (inst.wavetable ?? []) as Array<Record<string, unknown>>) {
    if (inst.ring && !step.ring) step.ring = false;
    if (inst.sync && !step.sync) step.sync = false;
  }
  // The language reads a pulse width of up to 1 as a fraction of the period, so the register value 1 is written as one.
  if (inst.pulse_width === 1) inst.pulse_width = PULSE_WIDTH_ONE;
  for (const step of ((inst.pulsetable as { steps?: Array<Record<string, unknown>> } | undefined)?.steps ?? [])) if (step.set === 1) step.set = PULSE_WIDTH_ONE;
  return inst;
}

// ---- step 6 and 7: structure and emission --------------------------------------------------------------------------

/** A note entry carries the `gate_off` (frames before its end) it is written with, if any. */
type Entry = { kind: "env"; adsr?: [number, number]; gate?: false; len: number; gateOff?: undefined } | { kind: "set"; seg: NoteSegment; len: number; gateOff?: undefined } | { kind: "note"; seg: NoteSegment; len: number; gateOff?: number } | { kind: "rest"; len: number } | { kind: "tie"; len: number };

/**
 * The entries of a voice. With `split`, a note whose gate goes off before its entry end (`gate_off`) and whose gate-on part
 * is long enough to be a note of its own is written as that shorter note followed by a rest of the release calls. Both
 * forms switch the gate off at the same call and compile to the same register writes; the split form has no `gate_off`,
 * so the note can be a token, while the other keeps notes of different release in one length.
 */
function voiceEntries(segs: NoteSegment[], rows: number, speed: number, split = false): Entry[] {
  const entries: Entry[] = [];
  let pos = 0;
  for (const seg of segs) {
    if (seg.start > pos) entries.push({ kind: "rest", len: seg.start - pos });
    const release = (seg.gateOffFrames ?? 0) * speed;
    if (split && seg.splitGateOff && release && seg.length === seg.entryEnd - seg.start) {
      entries.push({ kind: "note", seg, len: seg.length - release }, { kind: "rest", len: release });
    } else if (seg.continues) {
      entries.push({ kind: "set", seg, len: seg.length });
    } else {
      entries.push({ kind: "note", seg, len: seg.length, ...(seg.gateOffFrames && !seg.envelope ? { gateOff: seg.gateOffFrames } : {}) });
    }
    if (seg.envelope || (seg.continues && release)) {
      // The changes cut the entry of the note into ties, and the gate goes off in one of its own.
      const entry = entries.pop()!;
      const steps: Array<{ at: number; adsr?: [number, number]; gate?: false }> = (seg.envelope ?? []).map(({ at, ad, sr }) => ({ at, adsr: [ad, sr] }));
      if (release) steps.push({ at: seg.length - release, gate: false });
      entries.push({ ...entry, len: steps[0]!.at } as Entry);
      steps.forEach(({ at, ...step }, i) => entries.push({ kind: "env", ...step, len: (steps[i + 1]?.at ?? seg.length) - at }));
    }
    pos = seg.start + seg.length;
  }
  if (pos < rows) entries.push({ kind: "rest", len: rows - pos });
  return entries;
}

/**
 * Splits the entries into blocks that end at the first entry boundary at or after each multiple of the block size.
 * A note is never cut: the compiler checks the minimum length of the first part of a note that continues in a tie.
 * The boundaries are absolute multiples of the block size: a note that runs past one or more boundaries ends its
 * block, and the next block ends at the next multiple after the note, so later blocks stay on the bar grid.
 */
export function blockEntries<E extends { kind: string; len: number }>(entries: E[], block: number): E[][] {
  const blocks: E[][] = [];
  let pos = 0;
  let current: E[] = [];
  for (const e of entries) {
    // A rest is split at the boundary; a note is not.
    let left = e.len;
    while (left > 0) {
      const boundary = (Math.floor(pos / block) + 1) * block;
      const take = e.kind === "rest" ? Math.min(boundary - pos, left) : left;
      current.push({ ...e, len: take });
      pos += take;
      left -= take;
      if (pos >= boundary) {
        blocks.push(current);
        current = [];
      }
    }
  }
  if (current.length) blocks.push(current);
  return blocks;
}

function entryKey(e: Entry): string {
  if (e.kind === "env") return `e${e.adsr ?? ""}:${e.gate ?? ""}:${e.len}`;
  if (e.kind === "set") return `s${e.seg.instrument}:${e.seg.setsAdsr ?? false}:${e.len}`;
  return e.kind === "note" ? `n${e.seg.midi}:${e.seg.instrument}:${e.len}:${e.gateOff ?? 0}` : `${e.kind[0]}${e.len}`;
}

/**
 * The groove of a pattern with rows of `unit` calls. A note with a `gate_off`, or whose length is not a whole number of
 * rows, is a mapping with its own `len`. Every other note is a note token followed by one tie token (`~`) per further
 * row, which the compiler plays exactly like a mapping with that `len`. Runs of tokens are written as one compact token
 * string (SIDSource 1.2 and later): a row costs two characters instead of a line.
 */
function grooveTokens(entries: Entry[], unit: number, callsPerBeat: number, instNames: string[], defaultInst: number): unknown[] {
  const items: unknown[] = [];
  let run: string[] = [];
  const flush = (): void => {
    if (run.length) items.push(run.join(" "));
    run = [];
  };
  for (const e of entries) {
    if (e.kind === "note") {
      const name = midiToNoteName(e.seg.midi);
      const inst = e.seg.instrument !== defaultInst ? instNames[e.seg.instrument]! : undefined;
      if (e.len % unit === 0 && !e.gateOff) {
        run.push(inst ? `${name}@${inst}` : name);
        for (let i = 1; i < e.len / unit; i++) run.push("~");
      } else {
        flush();
        items.push({ note: name, ...(inst ? { inst } : {}), len: e.len / callsPerBeat, ...(e.gateOff ? { gate_off: e.gateOff } : {}) });
      }
      continue;
    }
    if (e.kind === "env") {
      flush();
      items.push({ note: "~", set: { ...(e.adsr ? { adsr: [e.adsr[0] >> 4, e.adsr[0] & 15, e.adsr[1] >> 4, e.adsr[1] & 15] } : {}), ...(e.gate === false ? { gate: false } : {}) } });
      for (let i = 1; i < e.len / unit; i++) run.push("~");
      continue;
    }
    if (e.kind === "set") {
      flush();
      const use = instNames[e.seg.instrument]!;
      items.push({ note: "~", set: {
        ...(e.seg.setsAdsr ? { adsr: [e.seg.ad >> 4, e.seg.ad & 15, e.seg.sr >> 4, e.seg.sr & 15] } : {}), wavetable: { use }, pulsetable: { use },
      } });
      for (let i = 1; i < e.len / unit; i++) run.push("~");
      continue;
    }
    for (let i = 0; i < e.len / unit; i++) run.push(e.kind === "rest" ? "-" : "~");
  }
  flush();
  return items;
}

/**
 * The pattern of a block. The row length is `unit` (the common divisor of the rests and ties) or, when that is shorter
 * as text, the common divisor of the rests, ties and the notes that can be written as tokens: notes then become a token
 * and ties instead of a mapping. Both forms compile to the same player data.
 */
function grooveOf(entries: Entry[], unit: number, callsPerBeat: number, instNames: string[], defaultInst: number): { length: number; groove: unknown } {
  let fine = unit;
  for (const e of entries) if (e.kind === "note" && !e.gateOff) fine = gcd(fine, e.len);
  let best = grooveTokens(entries, unit, callsPerBeat, instNames, defaultInst);
  let bestUnit = unit;
  if (fine !== unit) {
    const other = grooveTokens(entries, fine, callsPerBeat, instNames, defaultInst);
    if (JSON.stringify(other).length < JSON.stringify(best).length) {
      best = other;
      bestUnit = fine;
    }
  }
  return { length: bestUnit / callsPerBeat, groove: best.length === 1 && typeof best[0] === "string" ? best[0] : best };
}

function sequenceText(names: string[]): string {
  const parts: string[] = [];
  for (let i = 0; i < names.length;) {
    let j = i;
    while (j < names.length && names[j] === names[i]) j++;
    parts.push(j - i > 1 ? `${names[i]}*${j - i}` : names[i]!);
    i = j;
  }
  return parts.join(" ");
}

interface Layout {
  blockBars: number | "flat";
  voices: Array<{ patterns: Record<string, { length: number; groove: unknown }>; sequence: string; maxBeats: number }>;
}

function layoutVoices(entriesByVoice: Entry[][], rows: number, callsPerBeat: number, instNames: string[], defaults: number[],
  blockBars: number | "flat"): Layout {
  const block = blockBars === "flat" ? rows : blockBars * BEATS_PER_BAR * callsPerBeat;
  const voices = entriesByVoice.map((entries, v) => {
    const blocks = blockEntries(entries, block);
    const names: string[] = [];
    const known = new Map<string, string>();
    const patterns: Record<string, { length: number; groove: unknown }> = {};
    let maxBeats = 0;
    for (const b of blocks) {
      maxBeats = Math.max(maxBeats, b.reduce((n, e) => n + e.len, 0) / callsPerBeat);
      const key = b.map(entryKey).join("|");
      let name = known.get(key);
      if (!name) {
        name = `P${known.size + 1}`;
        known.set(key, name);
        // The row length of the pattern: rests and ties are written as one token per row, while a note of another length
        // carries its own `len`. The unit is therefore the common divisor of the rests and ties, and of the notes only when
        // the block has no rest or tie, so that a long rest next to a note of an odd length stays one token.
        let unit = 0;
        for (const e of b) if (e.kind !== "note") unit = gcd(unit, e.len);
        if (!unit) for (const e of b) unit = gcd(unit, e.len);
        patterns[name] = grooveOf(b, unit || 1, callsPerBeat, instNames, defaults[v]!);
      }
      names.push(name);
    }
    return { patterns, sequence: sequenceText(names), maxBeats };
  });
  return { blockBars, voices };
}

/** Removes tables and vibrato (level 1), then pulse width, ring and sync (level 2), then the hard restart (level 3). */
function simplifyInstrument(y: Record<string, unknown>, level: number): Record<string, unknown> {
  const out: Record<string, unknown> = { waveform: y.waveform, adsr: y.adsr };
  if (level <= 1) {
    for (const k of ["ring", "sync", "pulse_width", "hard_restart"]) if (y[k] !== undefined) out[k] = y[k];
  } else if (level === 2 && y.hard_restart !== undefined) out.hard_restart = y.hard_restart;
  // A pulse width of zero has no other spelling than a one-step table, which costs one step.
  const pulse = y.pulsetable as { steps: Array<{ set?: number }> } | undefined;
  if (level <= 2 && pulse?.steps.length === 1 && pulse.steps[0]!.set === 0) out.pulsetable = pulse;
  // An instrument that never opens the gate (the lead note of a voice) stays silent: without its wavetable it would sound.
  const wave = y.wavetable as Array<{ gate?: boolean }> | undefined;
  if (wave?.length && wave.every((step) => step.gate === false)) out.wavetable = [{ ...wave[0], calls: 1 }];
  return out;
}

/**
 * True when an instrument needs exact `reg` pitch steps: some note is not an equal-temperament pitch, and every note of
 * the instrument has the same frequency registers at each call (a pitch table of the player, not a vibrato whose phase
 * differs from note to note).
 */
function usesRegSteps(def: InstrumentDef, members: NoteSegment[]): boolean {
  if (def.program[0]?.exact) return true;
  if (!members.some((m) => m.modulated)) return false;
  for (const m of members) {
    for (let k = 0; k < m.program.length; k++) if (m.program[k]!.reg !== def.program[k]?.reg) return false;
  }
  return def.program.some((c) => c.reg !== undefined);
}


/**
 * The compiler needs every note of an instrument to last at least the instrument's restart plus one call group (`speed`
 * calls). The restart belongs to the instrument, so it is clamped to the shortest note that uses the instrument. The notes are
 * measured in the emitted patterns (a note, its ties and the pattern row length), which is the length the compiler sees.
 * Returns the number of instruments changed.
 */
export function clampRestarts(document: Record<string, unknown>, callsPerBeat: number, speed: number): number {
  const instruments = document.instruments as Record<string, { hard_restart?: { frames: number; adsr?: unknown; test?: boolean; wave?: string } }> | undefined;
  if (!instruments) return 0;
  const shortest = new Map<string, number>();
  for (const voice of (document.voices ?? []) as Array<{ instrument: string; patterns: Record<string, { length: number; groove: unknown }> }>) {
    for (const pattern of Object.values(voice.patterns)) {
      // A compact token string holds one token per row.
      const g = (Array.isArray(pattern.groove) ? pattern.groove : [pattern.groove])
        .flatMap((entry: unknown) => (typeof entry === "string" ? entry.split(" ") : [entry]));
      for (let i = 0; i < g.length; i++) {
        const entry = g[i];
        let note = typeof entry === "object" && entry !== null ? (entry as { note?: string }).note : (entry as string);
        if (!note || note === "-" || note === "~") continue;
        let inst = typeof entry === "object" && entry !== null && (entry as { inst?: string }).inst ? (entry as { inst: string }).inst : voice.instrument;
        if (typeof note === "string" && note.includes("@")) [note, inst] = note.split("@") as [string, string];
        let len = typeof entry === "object" && entry !== null && (entry as { len?: number }).len !== undefined ? (entry as { len: number }).len : pattern.length;
        // A tie in object form gives the note new tables or a new envelope; it lasts one row or its own `len`.
        const tied = (x: unknown): number => x === "~" ? pattern.length
          : typeof x === "object" && x !== null && (x as { note?: string }).note === "~" ? (x as { len?: number }).len ?? pattern.length : 0;
        for (let j = i + 1; j < g.length && tied(g[j]); j++) len += tied(g[j]);
        const calls = Math.floor(len * callsPerBeat + 1e-6);
        shortest.set(inst, Math.min(shortest.get(inst) ?? Infinity, calls));
      }
    }
  }
  let changed = 0;
  for (const [name, calls] of shortest) {
    const hr = instruments[name]?.hard_restart;
    if (!hr || hr.frames === 0) continue;
    const allowed = Math.max(0, Math.floor((calls - speed) / speed));
    if (hr.frames > allowed) {
      hr.frames = allowed;
      if (allowed === 0) { delete hr.adsr; delete hr.test; delete hr.wave; }
      changed++;
    }
  }
  return changed;
}

/**
 * A step without `ring` or `sync` takes the setting of the instrument that plays it. The wavetable that a tie selects is
 * played by the instrument of the note before, so its steps state both.
 */
function stateModulationOfTies(document: Record<string, unknown>): void {
  const instruments = (document.instruments ?? {}) as Record<string, { ring?: boolean; sync?: boolean; wavetable?: Array<Record<string, unknown>> }>;
  const kinds = (["ring", "sync"] as const).filter((kind) => Object.values(instruments).some((instrument) => instrument[kind]));
  if (!kinds.length) return;
  const selected = new Set<string>();
  for (const voice of (document.voices ?? []) as Array<{ patterns?: Record<string, { groove?: unknown }> }>) {
    for (const { groove } of Object.values(voice.patterns ?? {})) for (const entry of Array.isArray(groove) ? groove : []) {
      const use = (entry as { set?: { wavetable?: { use?: string } } } | null)?.set?.wavetable?.use;
      if (use) selected.add(use);
    }
  }
  for (const name of selected) for (const step of instruments[name]?.wavetable ?? []) for (const kind of kinds) step[kind] ??= instruments[name]![kind] ?? false;
}

/** Removes `set: { table: { use } }` of instruments that lost this table to the budget: the note then plays on as it is. */
function dropMissingTables(document: Record<string, unknown>): void {
  const instruments = document.instruments as Record<string, Record<string, unknown>> | undefined;
  for (const voice of (document.voices ?? []) as Array<{ patterns?: Record<string, { groove?: unknown }> }>) {
    for (const pattern of Object.values(voice.patterns ?? {})) {
      if (!Array.isArray(pattern.groove)) continue;
      pattern.groove = pattern.groove.map((entry: unknown) => {
        const set = typeof entry === "object" && entry !== null ? (entry as { set?: Record<string, { use?: string }> }).set : undefined;
        if (!set) return entry;
        const kept = Object.fromEntries(Object.entries(set).filter(([kind, value]) => !/table$/.test(kind) || !value?.use || instruments?.[value.use]?.[kind] !== undefined));
        const { set: _set, ...rest } = entry as Record<string, unknown>;
        if (Object.keys(kept).length) return { ...rest, set: kept };
        return rest.note === "~" && Object.keys(rest).length === 1 ? "~" : rest;
      });
    }
  }
  stateModulationOfTies(document);
}

/** One player call of an instrument, for the comparison of two instruments. */
interface HeardCall { wave: string; gate: boolean; kind: string; pitch: number; pulse: number }

/** The calls an instrument plays from its tables; the last call stands for everything after it. */
function heardCalls(instrument: Record<string, any>): HeardCall[] {
  const steps = (table: any): any[] => (Array.isArray(table) ? table : table?.steps ?? []);
  const pulses: number[] = [];
  let pulse = 0;
  for (const step of steps(instrument.pulsetable)) {
    if (step.set !== undefined) pulse = step.set <= 1 ? step.set * 4096 : step.set;
    for (let k = 0; k < (step.calls ?? 1); k++) { if (step.add !== undefined) pulse += step.add; pulses.push(pulse); }
  }
  const calls: HeardCall[] = [];
  let kind = "note";
  let pitch = 0;
  for (const step of steps(instrument.wavetable)) {
    if (step.reg !== undefined) { kind = "reg"; pitch = step.reg; } else if (step.note !== undefined && step.note !== "hold") {
      const relative = /^[+-]/.test(String(step.note));
      kind = relative ? "note" : `=${step.note}`;
      pitch = relative ? Number(step.note) : 0;
    }
    for (let k = 0; k < (step.calls ?? 1); k++) {
      if (step.add !== undefined) { if (kind !== "reg") kind = "add"; pitch += step.add; }
      calls.push({ wave: `${step.wave ?? instrument.waveform}${step.test ? "!" : ""}${step.ring ?? instrument.ring ? "r" : ""}${step.sync ?? instrument.sync ? "s" : ""}`, gate: step.gate !== false, kind, pitch, pulse: pulses[Math.min(calls.length, pulses.length - 1)] ?? 0 });
    }
  }
  return calls.length ? calls : [{ wave: instrument.waveform, gate: true, kind, pitch, pulse }];
}

/**
 * How much a note changes when another instrument plays it: the sum over the player calls of the differences in waveform,
 * gate, pitch and pulse width, plus the difference of the envelopes. Infinity when the two cannot replace each other.
 */
function instrumentDistance(a: Record<string, any>, b: Record<string, any>, callsA: HeardCall[], callsB: HeardCall[]): number {
  // The steps name every waveform, so the instrument's own one does not sound.
  const rest = ({ wavetable: _w, pulsetable: _p, adsr: _a, hard_restart: _h, waveform, ...others }: Record<string, any>): string => JSON.stringify([_w ? "" : waveform, others]);
  if (rest(a) !== rest(b) || !a.pulsetable?.continue !== !b.pulsetable?.continue || !a.wavetable !== !b.wavetable || !a.pulsetable !== !b.pulsetable) return Infinity;
  let sum = JSON.stringify(a.hard_restart) === JSON.stringify(b.hard_restart) ? 0 : 20;
  for (let i = 0; i < 4; i++) sum += 8 * Math.abs((a.adsr?.[i] ?? 0) - (b.adsr?.[i] ?? 0));
  for (let k = 0; k < Math.max(callsA.length, callsB.length); k++) {
    const x = callsA[Math.min(k, callsA.length - 1)]!;
    const y = callsB[Math.min(k, callsB.length - 1)]!;
    if (x.wave !== y.wave) sum += 10;
    if (x.gate !== y.gate) sum += 5;
    if (x.kind !== y.kind) sum += 8;
    else if (x.kind === "note") sum += Math.min(8, 4 * Math.abs(x.pitch - y.pitch));
    else if (x.kind === "reg") sum += Math.min(8, 48 * Math.abs(Math.log2((x.pitch + 1) / (y.pitch + 1)))) || 0;
    else sum += Math.min(8, Math.abs(x.pitch - y.pitch) / 50);
    if (x.wave.includes("pulse")) sum += Math.min(4, Math.abs(x.pulse - y.pulse) / 200);
  }
  // A width that runs on also moves the notes after this one.
  if (a.pulsetable?.continue) sum += Math.min(20, Math.abs(callsA[callsA.length - 1]!.pulse - callsB[callsB.length - 1]!.pulse) / 40);
  return sum;
}

/** The document with every reference to an instrument in `alias` replaced, and those instruments removed. */
function withMergedInstruments(document: Record<string, unknown>, alias: Map<string, string>): Record<string, unknown> {
  const name = (old: string): string => alias.get(old) ?? old;
  const walk = (value: any): any => {
    if (typeof value === "string") return value.replace(/@([A-Za-z0-9_]+)/g, (_all, old: string) => `@${name(old)}`);
    if (Array.isArray(value)) return value.map(walk);
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, (key === "inst" || key === "instrument" || key === "use") && typeof v === "string" ? name(v) : walk(v)]));
  };
  const instruments = document.instruments as Record<string, unknown>;
  return { ...document, instruments: Object.fromEntries(Object.entries(instruments).filter(([key]) => !alias.has(key))), voices: walk(document.voices) };
}

const LOWEST_MIDI = 12;
/** A#7, the highest note that both the PAL and the NTSC clock reach. */
const HIGHEST_MERGED_MIDI = 106;

/**
 * Merges instruments into their nearest neighbour until the score fits. The pairs are taken in order of notes times
 * distance, so rare instruments and near duplicates go first; the number of merges is found by binary search. Returns the
 * notes that changed instrument, or 0 when merging alone does not make the score fit (the document is then unchanged).
 */
function mergeNearestInstruments(document: Record<string, unknown>, usage: Map<string, number>, notes?: Map<string, [number, number]>): number {
  const instruments = document.instruments as Record<string, Record<string, any>>;
  const names = Object.keys(instruments);
  const calls = new Map(names.map((n) => [n, heardCalls(instruments[n]!)]));
  const pairs: Array<{ from: string; to: string; cost: number }> = [];
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      const [a, b] = [names[i]!, names[j]!];
      const distance = instrumentDistance(instruments[a]!, instruments[b]!, calls.get(a)!, calls.get(b)!);
      if (distance === Infinity) continue;
      const [from, to] = (usage.get(a) ?? 0) < (usage.get(b) ?? 0) ? [a, b] : [b, a];
      // A longer hard restart may not fit before the note.
      if ((instruments[to]!.hard_restart?.frames ?? 2) > (instruments[from]!.hard_restart?.frames ?? 2)) continue;
      // The table of the other instrument may move the notes of this one out of the range of the SID.
      const range = notes?.get(from);
      if (range && calls.get(to)!.some(({ kind, pitch }) => kind === "note" && (range[0] + pitch < LOWEST_MIDI || range[1] + pitch > HIGHEST_MERGED_MIDI))) continue;
      pairs.push({ from, to, cost: distance * Math.max(1, usage.get(from) ?? 0) });
    }
  }
  pairs.sort((x, y) => x.cost - y.cost || x.from.localeCompare(y.from) || x.to.localeCompare(y.to));
  const merges: Array<[string, string]> = [];
  const gone = new Set<string>();
  const kept = new Set<string>();
  for (const { from, to } of pairs) {
    if (gone.has(from) || gone.has(to) || kept.has(from)) continue;
    merges.push([from, to]);
    gone.add(from);
    kept.add(to);
  }
  const merged = (n: number): Record<string, unknown> => withMergedInstruments(document, new Map(merges.slice(0, n)));
  if (!merges.length || exceedsBudget(merged(merges.length))) return 0;
  let lo = 1;
  let hi = merges.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (exceedsBudget(merged(mid))) lo = mid + 1;
    else hi = mid;
  }
  Object.assign(document, merged(lo));
  return merges.slice(0, lo).reduce((sum, [from]) => sum + Math.max(1, usage.get(from) ?? 0), 0);
}

/** True when compiling the document fails only because the instrument pool, a table or the memory holds too much. */
function exceedsBudget(document: Record<string, unknown>): boolean {
  try {
    const candidate = { ...document, voices: JSON.parse(JSON.stringify(document.voices ?? [])) };
    dropMissingTables(candidate);
    compileSidSourceBytes(parseSidSource(YAML.stringify(candidate)), { format: "sid", loop: true });
    return false;
  } catch (error) {
    return error instanceof Error && /more than \d+ distinct|data exceeds \d+ steps|past the \$D000 limit/.test(error.message);
  }
}

/**
 * Closed-loop budget repair. The compiler counts instrument variants (per voice, restart and routing) and table steps per
 * instrument variant, which the recovery's own estimate does not see. When the compiler rejects the score for a limit,
 * the nearest instruments are merged. When that is not enough, the least used instruments lose their tables and vibrato (level 2 keeps the hard restart, level 3 keeps only waveform and
 * envelope) until it accepts. Search space: how many instruments, in order of fewest notes, and two levels; objective: the
 * fewest simplified instruments (binary search, about log2(instruments) compiles per level); deterministic. Returns the
 * number of notes that now use a simplified instrument, or 0 when nothing changed.
 */
export function fitCompilerBudgets(document: Record<string, unknown>, usage: Map<string, number>, notes?: Map<string, [number, number]>): number {
  if (!exceedsBudget(document)) return 0;
  const instruments = document.instruments as Record<string, Record<string, unknown>> | undefined;
  if (!instruments) return 0;
  const merged = mergeNearestInstruments(document, usage, notes);
  if (merged) return merged;
  const original = JSON.parse(JSON.stringify(instruments)) as typeof instruments;
  const names = Object.keys(original).sort((a, b) => (usage.get(a) ?? 0) - (usage.get(b) ?? 0) || a.localeCompare(b));
  const apply = (n: number, level: number): void => {
    for (const name of Object.keys(original)) instruments[name] = original[name]!;
    for (const name of names.slice(0, n)) instruments[name] = simplifyInstrument(original[name]!, level);
  };
  for (const level of [2, 3]) {
    apply(names.length, level);
    if (exceedsBudget(document)) continue;
    let lo = 1;
    let hi = names.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      apply(mid, level);
      if (exceedsBudget(document)) lo = mid + 1;
      else hi = mid;
    }
    apply(lo, level);
    return names.slice(0, lo).reduce((sum, name) => sum + (usage.get(name) ?? 0), 0);
  }
  apply(0, 3);
  return 0;
}

/** The most player calls written out as `player.start` (the language allows 8 steps of 32 writes). */
const START_MAX_STEPS = 8;
const START_MAX_WRITES = 32;

/**
 * The register writes of the player calls that precede the first note of every voice, in call order and, within a call, in
 * register order; each write of a control register is listed in the order it happened. A call that writes nothing leaves a
 * gap of whole periods in the IR and becomes an empty step. `calls` is the number of IR calls that the steps cover. A call
 * with more than 32 writes ends the list.
 */
function startUpSteps(ir: FrameIr, first: number, tracks: Track[]): { steps: Array<Array<{ reg: number; value: number }>>; calls: number } {
  let firstGate = Infinity;
  for (const t of tracks) {
    for (let k = 0; k < t.ctl.length; k++) if (t.ctl[k]! & 1) { firstGate = Math.min(firstGate, k); break; }
  }
  const steps: Array<Array<{ reg: number; value: number }>> = [];
  let calls = 0;
  if (!Number.isFinite(firstGate)) return { steps, calls };
  while (calls < firstGate && steps.length < START_MAX_STEPS) {
    const sid = ir.calls[first + calls]!.sids[0]!;
    const writes: Array<{ reg: number; value: number }> = [];
    for (let r = 0; r < 25; r++) {
      if (!(sid.written & (1 << r))) continue;
      const voice = [4, 11, 18].indexOf(r);
      if (voice >= 0) for (const value of sid.control[voice]!) writes.push({ reg: r, value });
      else writes.push({ reg: r, value: sid.regs[r]! });
    }
    // A row of the call grid without an IR call (no writes) is a player call that wrote nothing: an empty step.
    if ((writes.length === 0 && ir.calls[first + calls]!.writes > 0) || writes.length > START_MAX_WRITES) break;
    steps.push(writes);
    const next = ir.calls[first + calls + 1];
    calls++;
    if (!next || !ir.periodCycles || ir.callsPerFrame < 1) continue;
    const periods = (next.startCycle - ir.calls[first + calls - 1]!.startCycle) / ir.periodCycles;
    // Only a spacing close to a whole number of periods is a gap; anything else is an irregular call.
    if (periods >= GAP_MIN_PERIODS && Math.abs(periods - Math.round(periods)) < GAP_PERIOD_TOLERANCE) {
      for (let k = 1; k < Math.round(periods) && steps.length < START_MAX_STEPS; k++) steps.push([]);
    }
  }
  return { steps, calls };
}

/**
 * The values the registers of SID 1 hold before the call at `first` that differ from what the player's init leaves (0,
 * volume 15). Control registers are left out: a gate that init opens would start an envelope that no note of the score owns.
 */
function initResidue(ir: FrameIr, first: number): Array<{ reg: number; value: number }> {
  const regs = ir.calls[first - 1]?.sids[0]?.regs;
  if (!regs) return [];
  const out: Array<{ reg: number; value: number }> = [];
  for (let reg = 0; reg < 25; reg++) if (![4, 11, 18].includes(reg) && regs[reg] !== (reg === 0x18 ? 15 : 0)) out.push({ reg, value: regs[reg]! });
  return out;
}

/** Voice registers of SID 1 other than control, as the chip holds them before row 0. */
const IDLE_REGISTERS = [0, 1, 2, 3, 5, 6] as const;

/** True when a register of the voice changes, in the calls from `from` up to row `until`, from the value held before `from`. */
function changesWhileIdle(ir: FrameIr, from: number, t: Track, until: number): boolean {
  const base = t.voice * 7;
  const held = ir.calls[from - 1]?.sids[t.sid]?.regs;
  for (let k = from; k < from + until; k++) {
    const regs = ir.calls[k]?.sids[t.sid]?.regs;
    if (!regs) return false;
    if (IDLE_REGISTERS.some((i) => regs[base + i] !== (held?.[base + i] ?? 0))) return true;
    if (regs[base + 4] !== (held?.[base + 4] ?? 0)) return true;
  }
  return false;
}

/**
 * True when an idle player voice cannot produce what the voice holds in the calls from `from` up to row `until`: the
 * frequency, pulse width or waveform bits change between those calls (a hard restart before the first note changes only
 * gate, test and envelope, which the note's restart reproduces), or the constant state has a pulse width, control or envelope that is neither zero
 * (what the player writes before a first note) nor what the chip holds before the span (what `idle_writes: false` keeps).
 */
function needsLeadNote(ir: FrameIr, from: number, t: Track, until: number): boolean {
  const base = t.voice * 7;
  const at = (k: number): string => {
    const r = ir.calls[k]!.sids[t.sid]!.regs;
    return hex([...r.subarray(base, base + 4), r[base + 4]! & 0xf6]);
  };
  if (until <= 0 || from >= ir.calls.length) return false;
  const first = at(from);
  for (let k = from + 1; k < from + until && k < ir.calls.length; k++) if (at(k) !== first) return true;
  const zeroBesidesFrequency = ir.calls[from]!.sids[t.sid]!.regs.subarray(base + 2, base + 7).every((v) => v === 0);
  return !zeroBesidesFrequency && changesWhileIdle(ir, from, t, until);
}

/** True when the voice's control register is written in every call from `from` up to its first note at row `until`. */
function writesControlWhileIdle(ir: FrameIr, from: number, t: Track, until: number): boolean {
  if (until <= 0) return false;
  for (let k = from; k < from + until; k++) {
    const sid = ir.calls[k]?.sids[t.sid];
    if (!sid || sid.control[t.voice]!.length === 0) return false;
  }
  return true;
}

// ---- global registers ----------------------------------------------------------------------------------------------

/** The `global_table` steps of the registers `regs` ($15 to $18) of one SID over the IR calls from `from` on. */
export function globalTableSteps(ir: FrameIr, from: number, regs: number[], sid = 0): Array<Record<string, number>> {
  const steps: Array<Record<string, number>> = [];
  const at = (k: number, r: number): number => ir.calls[k]!.sids[sid]!.regs[r]!;
  const others = regs.filter((r) => r !== 0x16);
  const delta = (k: number): number => (regs.includes(0x16) && k > from ? ((at(k, 0x16) - at(k - 1, 0x16) + 384) % 256) - 128 : 0);
  for (let k = from; k < ir.calls.length;) {
    const first = k === from;
    const d = delta(k);
    const step: Record<string, number> = {};
    for (const r of regs) {
      if (r === 0x16 && d !== 0) continue;
      if (first || at(k, r) !== at(k - 1, r)) step[`d4${r.toString(16)}`] = at(k, r);
    }
    if (d !== 0) step.d416_add = d;
    let n = 1;
    while (n < 255 && k + n < ir.calls.length && delta(k + n) === d && others.every((r) => at(k + n, r) === at(k, r))) n++;
    step.calls = n;
    steps.push(step);
    k += n;
  }
  return steps;
}

/**
 * The recovered score with the filter and volume registers of SID 1 written from a `global_table` (SIDSource 1.5) instead of
 * the instruments' filter tables and the player's volume. Returns undefined when those registers never differ from what a
 * player without filter writes (0, 0, 0 and volume 15), so a table would add nothing. The caller compares both scores with
 * the tune and keeps the closer one.
 */
export function withGlobalTable(source: FrameIr, recovered: RecoveredScore): RecoveredScore | undefined {
  // The table steps count the score's player calls, so the registers are read on the same call grid as the recovery's.
  const from = recovered.rowStart;
  const first = recovered.firstCall;
  const header = recovered.callGrid.periodSource === "header" ? recovered.callGrid.playPeriodCycles : undefined;
  const ir = onCallGrid(source, first, callGrid(source, first, header, recovered.languageVersion === "1.8"));
  const sids = recovered.document.sids as Array<Record<string, unknown>> | undefined;
  // Tables of single SIDs came with 1.8.
  if (from >= ir.calls.length || (sids && recovered.languageVersion !== "1.8")) return undefined;
  const maxSteps = recovered.languageVersion === "1.8" ? PACKED_GLOBAL_TABLE_MAX_STEPS : GLOBAL_TABLE_MAX_STEPS;
  const tables = Array.from({ length: sids?.length ?? 1 }, (_, sid) => {
    const written = [0x15, 0x16, 0x17, 0x18].filter((r) => {
      for (let k = from; k < ir.calls.length; k++) if (ir.calls[k]!.sids[sid]!.regs[r] !== (r === 0x18 ? 15 : 0)) return true;
      return false;
    });
    if (!written.length) return undefined;
    let regs = written;
    let folded = foldLoop(globalTableSteps(ir, from, regs, sid));
    if (folded.steps.length > maxSteps && recovered.languageVersion === "1.8" && written.length > 1) {
      // The three low cutoff bits are an eighth of a $D416 step. A sweep that moves them on every call is written without them.
      regs = written.filter((r) => r !== 0x15);
      folded = foldLoop(globalTableSteps(ir, from, regs, sid));
    }
    return { regs, steps: folded.steps.length, table: folded.steps.length > maxSteps ? { steps: folded.steps.slice(0, maxSteps) } : folded };
  });
  if (tables.every((table) => !table)) return undefined;
  const longest = Math.max(...tables.map((table) => table?.steps ?? 0));
  const truncated = longest > maxSteps;
  const document = JSON.parse(JSON.stringify(recovered.document)) as Record<string, unknown>;
  for (const instrument of Object.values((document.instruments ?? {}) as Record<string, Record<string, unknown>>)) delete instrument.filtertable;
  const volume = tables.some((table) => table?.regs.includes(0x18));
  const player = { ...(document.player as Record<string, unknown> | undefined), ...(volume ? { soft_start: false } : {}) };
  const { sidsource: _version, player: _player, ...rest } = document;
  const next: Record<string, unknown> = { sidsource: recovered.languageVersion, ...(Object.keys(player).length ? { player } : {}), ...(sids ? {} : { global_table: tables[0]!.table }), ...rest,
    ...(sids ? { sids: sids.map((sid, i) => ({ ...sid, ...(tables[i] ? { global_table: tables[i]!.table } : {}) })) } : {}) };
  const unsupported = recovered.unsupported.filter((u) => u.kind !== "global_state" && u.kind !== "filtertable");
  if (truncated) {
    unsupported.push({ kind: "global_table", detail: `the filter and volume registers change more often than ${maxSteps} table steps can hold; the table ends early`, evidence: { steps: longest } });
  }
  // The table takes memory that the instruments were not fitted for.
  if (recovered.languageVersion === "1.8") {
    const refitted = fitCompilerBudgets(next, recovered.instrumentUse, recovered.instrumentNotes);
    if (refitted) {
      dropMissingTables(next);
      unsupported.push({ kind: "instrument_budget", detail: `${refitted} further notes use the nearest other instrument, or one without tables, because the score with its global table exceeded a limit of the compiler`, evidence: { notes: refitted } });
    }
  }
  return {
    ...recovered, document: next, text: formatSidSource(YAML.stringify(next)), unsupported,
    extensions: recovered.extensions.filter((e) => e.id !== "global-register-sequence" && e.id !== "table-filtertable"),
    languageVersion: recovered.languageVersion, softStartOff: recovered.softStartOff || volume,
  };
}

// ---- the recovery --------------------------------------------------------------------------------------------------

export function recoverScore(source: FrameIr, options: RecoverOptions = {}): RecoveredScore {
  return finishSteps(recoverScoreSteps(source, options));
}

export function* recoverScoreSteps(source: FrameIr, options: RecoverOptions): Generator<void, RecoveredScore> {
  const unsupported: UnsupportedFeature[] = [];
  const extensions = new Map<string, LanguageExtension>();
  const extend = (id: string, construct: string, reason: string, rep: Reproducer): void => {
    const known = extensions.get(id);
    if (known) known.occurrences++;
    else extensions.set(id, { id, construct, reason, occurrences: 1, reproducer: rep });
  };

  if (source.calls.length < 2) throw new Error("the trace holds fewer than two player calls");
  // `ir` is the trace until the first row is known, then the trace on the grid of the score's player calls (callGrid).
  let ir = source;
  const firstCall = options.firstCall ?? leadingCalls(ir);
  let rowStart = firstCall;
  if (ir.unsupported.writes > 0) {
    unsupported.push({
      kind: "non_periodic_writes",
      detail: `${ir.unsupported.writes} writes (${(ir.unsupported.share * 100).toFixed(1)} percent) are outside the periodic calls`,
      evidence: { streams: ir.unsupported.streams },
    });
  }
  if (ir.jitter.irregularSpacings > 0 && ir.jitter.irregularShare > IRREGULAR_SHARE_REPORT) {
    unsupported.push({ kind: "call_timing", detail: "call spacing is irregular", evidence: { ...ir.jitter } });
  }
  const system = ir.clock;
  const frameRate = sidSourceFrameRate(system);

  // The SIDs the score covers: all of them when their addresses are known and SIDSource can use them, otherwise the first.
  // A PSID header may place a further SID at $DE00 to $DFE0, which only a 1.8 score can declare.
  const given = ir.sidCount > 1 ? options.sids?.slice(0, ir.sidCount) : undefined;
  const sidMap = given?.length === ir.sidCount && new Set(given.map((sid) => sid.address)).size === given.length
    && given.every(({ address }) => (address >= 0xd400 && address <= 0xd7e0 || options.audible && address >= 0xde00 && address <= 0xdfe0) && address % 0x20 === 0) ? given : undefined;
  const sidsRecovered = sidMap?.length ?? 1;
  // Rows are player calls of the score at absolute positions from the first call after the player's start-up on: write-less
  // calls are filled in, and a call rate that is not a whole multiple of the frame rate is placed on the calls of the next
  // higher speed. The start-up steps and the rows use the same grid.
  const grid = callGrid(source, firstCall, options.playPeriodCycles, options.audible);
  yield;
  ir = yield* onCallGridSteps(source, firstCall, grid);
  let tracks = (yield* extractTracks(ir, firstCall)).filter((t) => t.sid < sidsRecovered);
  // Start-up writes: the player calls before the first note of any voice are written out as `player.start` (SIDSource 1.5), and the rows begin after them.
  // `player.start` writes the first SID only, so a score for several SIDs starts its rows at the first call.
  // No sample plays during these steps, so a score that starts with a recording has none either.
  const startUp = sidsRecovered > 1 || options.firstCall !== undefined ? { steps: [], calls: 0 } : startUpSteps(ir, firstCall, tracks);
  const startSteps = startUp.steps;
  if (startSteps.length) {
    rowStart = firstCall + startUp.calls;
    tracks = (yield* extractTracks(ir, rowStart)).filter((t) => t.sid < sidsRecovered);
  }
  const rows = ir.calls.length - rowStart;
  // An audible recovery writes the player's own call rate and counts frames in player calls, so that every restart, gate
  // and table step keeps its length to the call.
  const speed = options.audible ? 1 : grid.speed;
  const callRate = options.audible ? ir.clockHz / grid.rowCycles : undefined;
  if (grid.retimed) {
    const rate = grid.callsPerFrame;
    // Listed first, as before the call grid existed.
    unsupported.unshift({
      kind: "call_rate",
      detail: `the player is called ${rate.toFixed(3)} times per frame, not a whole multiple of the frame rate; the score uses speed ${speed}, `
        + (grid.sparse
          ? `it writes on no two calls in a row, so each call that writes starts at the nearest free player call of the score (largest offset ${grid.maxOffsetCycles} cycles)`
          : `each call starts at the nearest free player call (largest offset ${grid.maxOffsetCycles} cycles), and per-call tables run ${((speed / rate - 1) * 100).toFixed(1)} percent faster`),
      evidence: {
        periodCycles: source.periodCycles, callsPerFrameExact: source.callsPerFrameExact, callsPerFrame: rate, playPeriodCycles: grid.playPeriodCycles,
        periodSource: grid.periodSource, speed, sparse: grid.sparse, maxOffsetCycles: grid.maxOffsetCycles, filledRows: grid.filledRows,
      },
    });
  }
  let callsPerBeat = CALLS_PER_BEAT_PER_SPEED * grid.speed;
  const callsPerSecond = callRate ?? frameRate * speed;
  if ((60 * callsPerSecond) / callsPerBeat > TEMPO_LIMIT) callsPerBeat = CALLS_PER_BEAT_PER_SPEED_FAST * grid.speed;
  // A row is at least 1/128 beat long, and it has to be able to last one call.
  while (callRate && callsPerBeat > 128) callsPerBeat /= 2;
  const tempo = (60 * callsPerSecond) / callsPerBeat;
  let cutNotes = 0;
  if (ir.sidCount > sidsRecovered) {
    unsupported.push({
      kind: "multi_sid", detail: `${ir.sidCount} SIDs; only SID 1 is recovered`,
      evidence: { sidCount: ir.sidCount },
    });
    extend("sid-address", "SID address map from the trace", "the IR numbers SIDs; their addresses are not in the trace", reproducer(ir, 1, 0, firstCall));
  }
  // A voice that, before its first gate (or without any gate), does what an idle player voice cannot starts with a gate-off note at row 0.
  const firstGateOf = (t: Track): number => { const k = t.ctl.findIndex((c) => (c & 1) !== 0); return k < 0 ? t.ctl.length : k; };
  const leading = new Set(tracks.filter((t) => firstGateOf(t) > 0 && needsLeadNote(ir, rowStart, t, firstGateOf(t))));
  const used = tracks.filter((t) => leading.has(t) || t.ctl.some((c) => c & 1));
  if (options.audible) used.forEach(settleInaudible);
  yield;
  const tuning = estimateTuning(used, ir.clockHz, options.audible);
  // Gate-on registers that equal temperament under the measured shift does not explain get exact note registers (SIDSource 1.5 `tuning.registers`).
  const tune = buildNoteTable(tuning.counts, tuning.cents, ir.clockHz);
  let explained = 0;
  let totalNotes = 0;
  for (const [freq, n] of tuning.counts) {
    totalNotes += n;
    if (exactSemitone(freq, tune, ir.clockHz) !== undefined) explained += n;
  }
  const matchedShare = totalNotes ? explained / totalNotes : 1;
  if (matchedShare < TUNING_MATCH_MIN && tuning.distinct) {
    unsupported.push({
      kind: "tuning", detail: `only ${(matchedShare * 100).toFixed(1)} percent of the gate-on frequency values match a tuned note, even with exact registers for single notes`,
      evidence: { cents: tuning.cents, mode: tuning.mode },
    });
  }
  const gaps = { unsupported: [] as Array<{ call: number; kind: string; detail: string }> };
  const ended = !!options.audible && ir.horizonCycles - ir.calls[ir.calls.length - 1]!.startCycle > ir.clockHz / 2;
  let segsByTrack: NoteSegment[][] = [];
  for (const t of used) {
    segsByTrack.push(yield* segmentTrack(t, tune, ir.clockHz, speed, maxSidSourceMidi(system), gaps, leading.has(t), options.audible, grid.speed, ended));
  }
  if (options.audible) segsByTrack = segsByTrack.map((segs, i) => continueNotes(segs, used[i]!, callsPerBeat / 4, MAX_NOTE_BEATS * callsPerBeat));
  if (options.audible) segsByTrack.forEach((segs, i) => movesInRestart(segs, used[i]!, tune, ir.clockHz));
  // A note longer than MAX_NOTE_BEATS is cut, so that every pattern stays within the 64-beat limit of the language.
  for (const segs of segsByTrack) {
    for (const seg of segs) {
      if (seg.length > MAX_NOTE_BEATS * callsPerBeat) {
        seg.length = MAX_NOTE_BEATS * callsPerBeat;
        cutNotes++;
      }
    }
  }
  // The player needs a note to last at least one frame (`speed` calls). A gate that is on for less is dropped, and the span stays a rest.
  let droppedNotes = 0;
  for (const segs of segsByTrack) {
    for (let i = segs.length - 1; i >= 0; i--) {
      if (!segs[i]!.phantom && segs[i]!.length < speed) {
        segs.splice(i, 1);
        droppedNotes++;
      }
    }
  }
  if (droppedNotes) unsupported.push({ kind: "short_note", detail: `${droppedNotes} notes last less than one frame (${speed} calls) and were dropped`, evidence: {} });
  if (cutNotes) unsupported.push({ kind: "long_note", detail: `${cutNotes} notes last more than ${MAX_NOTE_BEATS} beats and were cut`, evidence: {} });
  // Global registers: filter cutoff, resonance and routing, mode and volume.
  const globalSeen = new Map<number, Set<number>>();
  for (let k = rowStart; k < ir.calls.length; k++) {
    const regs = ir.calls[k]!.sids[0]!.regs;
    for (const r of [0x15, 0x16, 0x17, 0x18]) {
      let set = globalSeen.get(r);
      if (!set) globalSeen.set(r, (set = new Set()));
      set.add(regs[r]!);
    }
  }
  // The player ramps the volume up over its first calls; that start ramp is the player's, not the score's.
  const volumeRamp = (() => {
    let k = rowStart;
    let end = k;
    while (k + 1 < ir.calls.length && ir.calls[k + 1]!.sids[0]!.regs[0x18]! === ir.calls[k]!.sids[0]!.regs[0x18]! + 1) k++;
    end = k + 1;
    return end;
  })();
  // The 1.4 player ramps the volume from 1 to 15 over its first calls. A tune that sets the full volume at once and keeps it has no ramp: soft_start is switched off.
  const rampWindow = Math.min(ir.calls.length, rowStart + SOFT_START_FRAMES * speed);
  let softStartOff = true;
  for (let k = rowStart; k < rampWindow && softStartOff; k++) if ((ir.calls[k]!.sids[0]!.regs[0x18]! & 15) !== 15) softStartOff = false;
  const volumeAfterRamp = new Set<number>();
  for (let k = volumeRamp; k < ir.calls.length; k++) volumeAfterRamp.add(ir.calls[k]!.sids[0]!.regs[0x18]!);
  if (volumeAfterRamp.size) globalSeen.set(0x18, volumeAfterRamp);
  const changing = [...globalSeen].filter(([, set]) => set.size > 1).map(([r]) => r);

  // The first note of a voice has no predecessor, so its restart is unobservable: it takes the most common restart of its voice.
  for (const segs of segsByTrack) {
    const counts = new Map<string, { n: number; restart: RestartInfo }>();
    for (const s of segs.slice(1)) {
      if (s.continues) continue;
      const k = JSON.stringify(s.restart);
      counts.set(k, { n: (counts.get(k)?.n ?? 0) + 1, restart: s.restart });
    }
    const common = [...counts.values()].sort((a, b) => b.n - a.n)[0]?.restart ?? { calls: 2 * speed, ad: 0, sr: 0, test: false };
    if (segs[0] && !segs[0].lead) segs[0].restart = segs[0].length >= common.calls + speed ? common : { calls: 0, ad: 0, sr: 0, test: false };
  }

  // The last note may be cut by the horizon; the compiler needs its full minimum length, which lies after the horizon.
  for (const segs of segsByTrack) {
    const last = segs[segs.length - 1];
    if (last) last.length = Math.max(last.length, last.restart.calls + speed);
  }

  // 1.7 needs a note to last at least its hard restart plus one call group; a restart longer than that is shortened for
  // this note so that the score compiles. The shortening is reported as an unsupported hard restart.
  let shortenedRestarts = 0;
  for (const segs of callRate ? [] : segsByTrack) {
    for (const [i, seg] of segs.entries()) {
      // The parts that continue a note belong to its length.
      let length = seg.length;
      for (let j = i + 1; segs[j]?.continues; j++) length += segs[j]!.length;
      const room = Math.floor((length - speed) / speed) * speed;
      if (seg.restart.calls > 0 && !seg.phantom && !seg.continues && room < seg.restart.calls) {
        seg.restart = room > 0 ? { ...seg.restart, calls: room } : { ...seg.restart, calls: 0, ad: 0, sr: 0, test: false, silent: false, wave: undefined };
        shortenedRestarts++;
      }
    }
  }
  if (shortenedRestarts) unsupported.push({ kind: "hard_restart", detail: `${shortenedRestarts} notes are shorter than their hard restart plus one call group; the restart was shortened`, evidence: {} });

  // Instruments: cluster notes by attributes, then by program prefix.
  const defs: InstrumentDef[] = [];
  const allSegs = segsByTrack.flat();
  if (options.audible) carryPulseWidths(segsByTrack, used);
  const groups = new Map<string, NoteSegment[]>();
  for (const seg of allSegs) {
    const r = seg.restart;
    const key = `${seg.ad}:${seg.sr}:${r.calls}:${r.ad}:${r.sr}:${r.test}:${r.silent ?? false}:${r.wave ?? 0}:${r.regate ?? false}:${r.off ?? 0}:${r.level ?? 0}:${r.late ?? false}:${seg.release ?? ""}:${seg.program[0]?.wave}:${seg.continues ?? false}:${seg.carry ?? ""}`;
    const list = groups.get(key);
    if (list) list.push(seg);
    else groups.set(key, [seg]);
  }
  const segIndex = new Map<NoteSegment, number>();
  allSegs.forEach((seg, i) => segIndex.set(seg, i));
  const callKey = (c: ProgramCall | undefined): string => c ? `${c.wave}:${c.gate}:${c.offset}:${c.pw}:${c.slide?.count ?? 0}:${c.filt?.cutoff ?? -1}:${c.add ?? ""}:${c.exact ? c.reg ?? "" : ""}` : "";
  for (const list of [...groups.values()].sort((a, b) => segIndex.get(a[0]!)! - segIndex.get(b[0]!)!)) {
    const sorted = [...list].sort((a, b) => b.program.length - a.program.length);
    // Representatives are bucketed by their first call: a program can only be a prefix of a representative with the same first call.
    const reps = new Map<string, Array<{ program: ProgramCall[]; defIndex: number }>>();
    for (const seg of sorted) {
      yield;
      const bucketKey = callKey(seg.program[0]);
      let bucket = reps.get(bucketKey);
      if (!bucket) reps.set(bucketKey, (bucket = []));
      const reaches = (program: ProgramCall[]): boolean => program.every((c) => c.add !== undefined || c.reg !== undefined || (seg.midi + c.offset >= LOWEST_MIDI && seg.midi + c.offset <= HIGHEST_MERGED_MIDI));
      let rep = bucket.find((r) => isPrefix(seg.program, r.program) && (r.program.length === seg.program.length || !options.audible || (reaches(r.program) && holdsAfter(seg, r.program, speed))));
      if (!rep) {
        rep = { program: seg.program, defIndex: defs.length };
        defs.push({ name: "", program: seg.program, ad: seg.ad, sr: seg.sr, restart: seg.restart, ...(seg.carry === undefined ? {} : { carry: seg.carry }), ...(seg.release ? { release: seg.release } : {}), yaml: {} });
        bucket.push(rep);
      }
      seg.instrument = rep.defIndex;
    }
  }
  // Names in order of first use across voices, then definitions.
  const order: number[] = [];
  const seenDef = new Set<number>();
  for (const seg of [...allSegs].sort((a, b) => a.start - b.start)) {
    if (!seenDef.has(seg.instrument)) {
      seenDef.add(seg.instrument);
      order.push(seg.instrument);
    }
  }
  const remap = new Map(order.map((d, i) => [d, i]));
  const renamed: InstrumentDef[] = order.map((d, i) => ({ ...defs[d]!, name: `i${i + 1}` }));
  for (const seg of allSegs) seg.instrument = remap.get(seg.instrument)!;
  const membersOf: NoteSegment[][] = renamed.map(() => []);
  for (const seg of allSegs) if (!seg.phantom) membersOf[seg.instrument]!.push(seg);
  // Table budget (repair): the player holds at most 63 instrument shapes and 255 steps per table kind for the whole score.
  // Instruments are kept in full in order of use (most notes first) while the budgets hold; the others lose their tables
  // and vibrato, and the simplified shapes that become equal share one instrument. Search space: the number of fully kept
  // instruments and the simplification level (3 levels); objective: most notes fully kept; deterministic, no work budget needed (linear in the instruments).
  const budgetGap = { unsupported: [] as Array<{ kind: string; detail: string }>, filterRecovered: false };
  // An instrument with notes whose pitch no equal-temperament note explains gets exact `reg` pitch steps; a vibrato fit that succeeds later replaces them.
  yield;
  const fullYaml = renamed.map((def, i) => buildInstrumentYaml(def.program, def.ad, def.sr, def.restart, speed, budgetGap, undefined, usesRegSteps(def, membersOf[i]!), def.carry, def.release));
  const sizes = fullYaml.map((y) => ({
    wave: Array.isArray(y.wavetable) ? (y.wavetable as unknown[]).length : 0,
    pulse: y.pulsetable ? ((y.pulsetable as { steps: unknown[] }).steps.length) : 0,
    filter: y.filtertable ? ((y.filtertable as { steps: unknown[] }).steps.length) : 0,
  }));
  const rank = renamed.map((_, i) => i).sort((a, b) => membersOf[b]!.length - membersOf[a]!.length || a - b);
  const keyOf = (y: Record<string, unknown>): string => JSON.stringify(y);
  const fullKeys = fullYaml.map(keyOf);
  // An audible recovery keeps everything here: `fitCompilerBudgets` then merges the nearest instruments, which changes the sound less.
  const stepLimit = options.audible ? Infinity : MAX_TABLE_STEPS_TOTAL;
  const shapeLimit = options.audible ? Infinity : MAX_INSTRUMENT_SHAPES;
  let budget: { keep: Set<number>; level: number } | undefined;
  for (let level = 1; level <= 3 && !budget; level++) {
    const simple = renamed.map((_, i) => keyOf(simplifyInstrument(fullYaml[i]!, level)));
    for (let k = renamed.length; k >= 0 && !budget; k--) {
      const keep = new Set<number>();
      const tot = { wave: 0, pulse: 0, filter: 0 };
      for (const i of rank) {
        if (keep.size >= k) break;
        const z = sizes[i]!;
        if (z.wave > stepLimit || z.pulse > stepLimit || z.filter > stepLimit) continue;
        if (tot.wave + z.wave > stepLimit || tot.pulse + z.pulse > stepLimit || tot.filter + z.filter > stepLimit) continue;
        keep.add(i);
        tot.wave += z.wave; tot.pulse += z.pulse; tot.filter += z.filter;
      }
      const shapes = new Set<string>();
      for (let i = 0; i < renamed.length; i++) shapes.add(keep.has(i) ? fullKeys[i]! : simple[i]!);
      if (shapes.size <= shapeLimit) budget = { keep, level };
      if (k > 0 && keep.size < k) k = keep.size + 1;
    }
  }
  const finalYaml: Array<Record<string, unknown>> = [];
  const finalIndex = new Map<string, number>();
  const defToFinal: number[] = [];
  let simplifiedCount = 0;
  for (let i = 0; i < renamed.length; i++) {
    const kept = budget?.keep.has(i) ?? false;
    let y = fullYaml[i]!;
    if (!kept) {
      y = simplifyInstrument(y, budget?.level ?? 3);
      simplifiedCount += membersOf[i]!.length;
    }
    const key = keyOf(y);
    let index = finalIndex.get(key);
    if (index === undefined) {
      index = finalYaml.length;
      finalIndex.set(key, index);
      finalYaml.push(y);
    }
    defToFinal.push(index);
  }
  if (simplifiedCount > 0) {
    unsupported.push({
      kind: "instrument_budget",
      detail: `${simplifiedCount} notes use instruments whose tables or vibrato were dropped to stay within ${MAX_INSTRUMENT_SHAPES} instrument shapes and ${MAX_TABLE_STEPS_TOTAL} table steps per kind`,
      evidence: { instruments: renamed.length, fullyKept: budget?.keep.size ?? 0, simplificationLevel: budget?.level ?? 3 },
    });
  }
  for (const seg of allSegs) seg.instrument = defToFinal[seg.instrument]!;
  const instruments: Record<string, unknown> = {};
  const finalDefs: InstrumentDef[] = finalYaml.map((y, i) => ({ name: `i${i + 1}`, program: [], ad: 0, sr: 0, restart: { calls: 0, ad: 0, sr: 0, test: false }, yaml: y }));
  // Vibrato fit (a search over depth, rate and delay) only for the instruments that keep their tables, one fit per final instrument.
  const fitted = new Set<number>();
  for (let i = 0; i < renamed.length; i++) {
    const fi = defToFinal[i]!;
    if (!(budget?.keep.has(i) ?? false) || fitted.has(fi)) continue;
    const members = allSegs.filter((x) => x.instrument === fi && !x.phantom);
    const modulated = members.find((x) => x.modulated);
    if (!modulated) continue;
    fitted.add(fi);
    const vibrato = fitVibrato(members, tune, ir.clockHz, speed, frameRate * speed);
    if (vibrato) {
      const def = renamed[i]!;
      finalYaml[fi] = buildInstrumentYaml(def.program, def.ad, def.sr, def.restart, speed, budgetGap, vibrato, false, def.carry, def.release);
      finalDefs[fi]!.yaml = finalYaml[fi]!;
    } else {
      const track = used[segsByTrack.findIndex((list) => list.includes(modulated))]!;
      unsupported.push({
        kind: "pitch", detail: `instrument ${finalDefs[fi]!.name}: the frequency registers of ${members.filter((x) => x.modulated).length} notes are not equal-temperament pitches and no vibrato reproduces them`,
        evidence: { note: modulated.start, midi: modulated.midi },
      });
      const changes = modulated.freqs.filter((f, i2) => i2 > 0 && f !== modulated.freqs[i2 - 1]).length;
      if (changes * 3 <= modulated.freqs.length) {
        extend("exact-frequency", "a note given as an exact frequency register value (or a per-note cents offset)",
          "constant frequency registers that are not equal-temperament pitches under any single tuning", reproducer(ir, track.sid, track.voice, firstCall + modulated.start));
      } else {
        extend("pitch-table", "per-call frequency register values (pitch table, portamento or a vibrato shape the language lacks)",
          "frequency registers deviate from the note pitch in a way no vibrato of the language reproduces", reproducer(ir, track.sid, track.voice, firstCall + modulated.start));
      }
    }
  }
  for (const def of finalDefs) instruments[def.name] = def.yaml;
  for (const g of budgetGap.unsupported) {
    unsupported.push({ kind: g.kind, detail: g.detail, evidence: {} });
    extend(`table-${g.kind}`, `${g.kind} that the language cannot express`, g.detail, reproducer(ir, 0, 0, firstCall));
  }
  const gapInst = budgetGap;
  // Filter state that a recovered per-note filter table reproduces is not reported; the F-diff shows whether it does.
  gapInst.filterRecovered = Object.values(instruments).some((y) => !!(y as Record<string, unknown>).filtertable);
  if (changing.length && !gapInst.filterRecovered) {
    unsupported.push({
      kind: "global_state",
      detail: "filter, resonance, routing, mode or volume registers change during the tune; global filter and volume sequences are not recovered",
      evidence: { registers: Object.fromEntries(changing.map((r) => [`$D4${r.toString(16)}`, [...globalSeen.get(r)!].slice(0, 8)])) },
    });
    const firstChange = ir.calls.findIndex((c, i) => i > firstCall && changing.some((r) => c.sids[0]!.regs[r] !== ir.calls[firstCall]!.sids[0]!.regs[r]));
    extend("global-register-sequence", "per-call global filter and volume register sequence",
      "the language has no construct for an arbitrary cutoff, resonance, routing, mode or volume sequence",
      reproducer(ir, 0, 0, Math.max(firstCall, firstChange)));
  }

  const instNames = finalDefs.map((d) => d.name);

  // Per voice entries, structure alternatives and emission.
  // A voice id names its SID and channel: 1 to 3 on the first SID, 4 to 6 on the second.
  const voiceIds = used.map((t) => t.sid * 3 + t.voice + 1);
  // The section ends at a bar line, so every voice is padded with rests to that line; otherwise a pattern would wrap inside the horizon.
  let lastRow = rows;
  for (const segs of segsByTrack) for (const x of segs) lastRow = Math.max(lastRow, x.start + x.length);
  // A tune that ends inside the horizon writes nothing more. The rest of the horizon is silence, so that the score does not start again in it.
  // A tune that only sets up the SID, or plays samples alone, has no call from `rowStart` on.
  const firstCycle = ir.calls[rowStart]?.startCycle ?? 0;
  if (options.audible) lastRow = Math.max(lastRow, Math.floor((ir.horizonCycles - firstCycle) / grid.playPeriodCycles));
  const bars = Math.max(1, Math.ceil(lastRow / (BEATS_PER_BAR * callsPerBeat)));
  const paddedRows = bars * BEATS_PER_BAR * callsPerBeat;
  yield;
  const entriesByVoice = segsByTrack.map((segs) => voiceEntries(segs, paddedRows, speed));
  // Notes with a `gate_off` that can also be written as a shorter note and a rest give a second set of entries; the
  // layout with the shorter text is kept.
  const variants = [entriesByVoice];
  if (segsByTrack.some((segs) => segs.some((seg) => seg.splitGateOff))) variants.push(segsByTrack.map((segs) => voiceEntries(segs, paddedRows, speed, true)));
  const defaults = segsByTrack.map((segs) => {
    const counts = new Map<number, number>();
    for (const s of segs) counts.set(s.instrument, (counts.get(s.instrument) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? 0;
  });
  // SIDSource 1.5 is declared only when the score needs it: a speed above 4, or a player without the soft-start volume ramp.
  // A voice that is silent at the start and has not written its frequency register yet: the player is told to write nothing for it until its first note.
  const lateStart = (t: Track): number => segsByTrack[used.indexOf(t)]![0]?.start ?? rows;
  const lateVoices = used.filter((t) => lateStart(t) > 0);
  // The player writes zeros for a voice that has not played. When the chip holds something else, or the tune writes only the
  // control register, the player is told to leave those registers alone.
  const idleSilent = lateVoices.length > 0 && lateVoices.every((t) => !changesWhileIdle(ir, rowStart, t, lateStart(t)));
  // The original writes the control register of a voice that has not played yet in every call before its first note: the player does the same with `idle_writes: control`.
  const idleControl = idleSilent && lateVoices.every((t) => writesControlWhileIdle(ir, rowStart, t, lateStart(t)));
  const idleOff = idleSilent && !idleControl;
  const initWrites = initResidue(ir, firstCall);
  const useTable = tune.override.size > 0;
  const usesWide = Object.values(instruments).some((y) => {
    const t = (y as { pulsetable?: { wrap?: boolean; steps: Array<{ set?: number }> } }).pulsetable;
    return !!t && (t.wrap === true || t.steps.some((st) => st.set === 0));
  });
  const usesReg = Object.values(instruments).some((y) => ((y as { wavetable?: Array<Record<string, unknown>> }).wavetable ?? []).some((step) => step.reg !== undefined));
  const usesNoWave = Object.values(instruments).some((y) => ((y as { wavetable?: Array<Record<string, unknown>> }).wavetable ?? []).some((step) => step.wave === "none")
    || (y as { hard_restart?: { wave?: string } }).hard_restart?.wave === "none");
  const registerName = (reg: number): string => `$D4${reg.toString(16).toUpperCase().padStart(2, "0")}`;
  // With steady writes each call is heard one distance later, at the start of the next one. They also write the registers of
  // the voices that have not played. That is not heard, unless the frequency of such a voice modulates the next one.
  const idle = idleOff ? false : idleControl ? "control" as const : undefined;
  const modulates = idle !== undefined && lateVoices.some((t) => {
    const regs = ir.calls[rowStart]?.sids[t.sid]?.regs;
    if (!regs || !(regs[t.voice * 7]! | regs[t.voice * 7 + 1]!)) return false;
    // Hard sync and ring modulation take the oscillator of the voice before.
    const next = ((t.voice + 1) % 3) * 7 + 4;
    return ir.calls.slice(rowStart, rowStart + lateStart(t)).some((call) => (call.sids[t.sid]!.regs[next]! & 6) !== 0);
  });
  const steady = callRate !== undefined && !modulates;
  const playerOptions = {
    ...(initWrites.length ? { init: initWrites.map((w) => ({ reg: registerName(w.reg), value: w.value })) } : {}),
    ...(softStartOff ? { soft_start: false } : {}),
    // The envelope of a short note depends on the exact time between its writes.
    ...(steady ? { steady_writes: true } : {}),
    ...(options.gateFirst === "release" ? steady ? { gate_first: "release" } : {} : options.gateFirst ? { gate_first: true } : {}),
    ...(options.gateLast && steady ? { gate_last: true } : {}),
    ...(options.writeGap && steady ? { write_gap: options.writeGap } : {}),
    ...(options.writeOrder && steady && [3, 3 * (sidMap?.length ?? 1)].includes(options.writeOrder.length - 1) ? { write_order: [...options.writeOrder] } : {}),
    ...(idle !== undefined && !steady ? { idle_writes: idle } : {}),
    ...(startSteps.length ? { start: startSteps.map((step) => step.map((w) => ({ reg: registerName(w.reg), value: w.value }))) } : {}),
  };
  const build = (layout: Layout): Record<string, unknown> => ({
    sidsource: callRate ? "1.8" : "1.7",
    ...(Object.keys(playerOptions).length ? { player: playerOptions } : {}),
    ...(useTable ? { tuning: { ...(tune.cents ? { cents: tune.cents } : {}), registers: Object.fromEntries([...tune.override].sort((a, b) => a[0] - b[0]).map(([midi, reg]) => [midiToNoteName(midi), reg])) } } : {}),
    title: options.title ?? "Reconstructed",
    tempo,
    mode: system,
    ...(callRate ? { call_rate: callRate } : { speed }),
    // The start-up steps use the distances before the rows do.
    ...(grid.spacing ? { call_spacing: turned(grid.spacing, rowStart - firstCall - startSteps.length - (steady ? 1 : 0)) } : {}),
    ...(sidMap ? { sids: sidMap.map((sid, i) => {
      // The volume the tune holds shortly after the rows begin: a SID may receive it one or two calls later.
      const volume = (ir.calls[Math.min(ir.calls.length - 1, rowStart + SID_VOLUME_CALLS)]?.sids[i]?.regs[0x18] ?? 15) & 15;
      return { id: `sid${i + 1}`, address: `$${sid.address.toString(16).toUpperCase()}`, ...(sid.model ? { model: sid.model } : {}), ...(volume !== 15 ? { volume } : {}) };
    }) } : {}),
    ...(Object.keys(instruments).length ? { instruments } : {}),
    voices: layout.voices.map((v, i) => ({
      id: voiceIds[i], ...(tuning.cents && !useTable ? { detune: tuning.cents } : {}), instrument: instNames[defaults[i]!], patterns: v.patterns,
    })),
    timeline: [{
      section: "Song", bars,
      layers: Object.fromEntries(layout.voices.map((v, i) => [`v${voiceIds[i]}`, v.sequence])),
    }],
  });
  const alternatives: Array<{ blockBars: number | "flat"; bytes: number; document: Record<string, unknown> }> = [];
  for (const entries of variants) {
    for (const blockBars of ["flat", ...BLOCK_BARS] as const) {
      if (!entries.length) break;
      // A pattern lasts at most MAX_PATTERN_BEATS; a flat layout is only possible for a short tune.
      if (blockBars === "flat" ? paddedRows / callsPerBeat > MAX_PATTERN_BEATS : blockBars * BEATS_PER_BAR > MAX_PATTERN_BEATS) continue;
      const layout = layoutVoices(entries, paddedRows, callsPerBeat, instNames, defaults, blockBars);
      if (layout.voices.some((v) => v.maxBeats > MAX_PATTERN_BEATS)) continue;
      const document = build(layout);
      alternatives.push({ blockBars, bytes: YAML.stringify(document).length, document });
    }
  }
  // A layout with one pattern per voice for the whole score (flat, or blocks of at least the score's bars) cannot be split
  // into sections at a bar line, so it is taken only when no shorter block fits. The compact token strings make it the
  // shortest text for many short scores.
  const split = alternatives.filter((a) => a.blockBars !== "flat" && a.blockBars < bars);
  const pool = split.length ? split : alternatives;
  const chosen = pool.length ? pool.reduce((a, b) => (b.bytes < a.bytes ? b : a)) : undefined;
  // A tune without a gated note still needs one voice for the score to compile: a single rest.
  const silent: Layout = { blockBars: "flat", voices: [{ patterns: { P1: { length: 1 / callsPerBeat, groove: ["-"] } }, sequence: "P1", maxBeats: 0 }] };
  if (!used.length) { voiceIds.push(1); entriesByVoice.push([]); defaults.push(0); }
  const document = chosen?.document ?? build(silent);
  const clampedRestarts = callRate ? 0 : clampRestarts(document, callsPerBeat, speed);
  if (clampedRestarts) unsupported.push({ kind: "hard_restart", detail: `${clampedRestarts} instruments have a hard restart that was shortened to fit their shortest note`, evidence: { instruments: clampedRestarts } });
  const usage = new Map<string, number>();
  const instrumentNotes = new Map<string, [number, number]>();
  for (const seg of allSegs) {
    const name = instNames[seg.instrument]!;
    const [low, high] = instrumentNotes.get(name) ?? [seg.midi, seg.midi];
    instrumentNotes.set(name, [Math.min(low, seg.midi), Math.max(high, seg.midi)]);
  }
  for (const seg of allSegs) if (!seg.phantom) usage.set(instNames[seg.instrument]!, (usage.get(instNames[seg.instrument]!) ?? 0) + 1);
  dropMissingTables(document);
  yield;
  const refitted = fitCompilerBudgets(document, usage, instrumentNotes);
  if (refitted) dropMissingTables(document);
  if (refitted > 0) {
    unsupported.push({ kind: "instrument_budget", detail: `${refitted} further notes use the nearest other instrument, or one without tables, because the score exceeded the compiler's limit for instrument variants, table steps or memory`, evidence: { notes: refitted } });
  }
  yield;
  const text = formatSidSource(YAML.stringify(document));
  let patternCount = 0;
  for (const v of (document.voices as Array<{ patterns: object }>)) patternCount += Object.keys(v.patterns).length;
  return {
    document, text, speed, tempo, callsPerBeat, firstCall, rowStart, startOffset: grid.startOffset ?? 0, rowOfCall: grid.rows, rows, tuningCents: tuning.cents,
    callGrid: {
      speed, callsPerFrame: grid.callsPerFrame, playPeriodCycles: grid.playPeriodCycles, periodSource: grid.periodSource, retimed: grid.retimed, sparse: grid.sparse,
      maxOffsetCycles: grid.maxOffsetCycles, filledRows: grid.filledRows,
    },
    noteCount: allSegs.filter((x) => !x.phantom && !x.lead).length, phantomNotes: allSegs.filter((x) => x.phantom).length, instrumentCount: finalDefs.length, patternCount,
    structure: {
      blockBars: chosen?.blockBars ?? "flat", bytes: text.length,
      alternatives: alternatives.map(({ blockBars, bytes }) => ({ blockBars, bytes })),
    },
    unsupported, instrumentUse: usage, instrumentNotes, extensions: [...extensions.values()],
    tuningEvidence: { distinctRegisters: tuning.distinct, matched: tuning.matched, histogramModeCents: tuning.mode },
    languageVersion: callRate ? "1.8" : "1.7", softStartOff, ...(idle === undefined ? {} : { idleWrites: idle }),
  };
}

export { controlRegister };
