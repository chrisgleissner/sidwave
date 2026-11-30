// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// The instrument program model: one SIDWave instrument as a tracker sees it. Importers and exporters share this model
// instead of the boolean summary in ExportedInstrument.tables. Nothing here changes the SIDWave language.

/** `[attack, decay, sustain, release]`, each 0..15. */
export type Adsr = [number, number, number, number];

/**
 * Waveform name. The canonical names are `triangle`, `saw`, `pulse` and `noise`, joined with `+` in that order for a
 * combined waveform (`triangle+saw`); this is the naming of `ExportedInstrument.waveform`. Wavetable steps may also be
 * `none` (SIDWave 1.5: no waveform bits).
 */
export type WaveformName = string;

/** SIDWave versions that `programToScore` can target. 1.0 and 1.1 instruments compile with other rules and are never emitted. */
export type ProgramVersion = "1.2" | "1.3" | "1.4" | "1.5" | "1.6";

/** A jump step of a table program: playback continues at step `jump` of the same table, without taking time (SIDWave 1.6). */
export interface JumpStep { jump: number }

/**
 * One table of an instrument (wavetable, pulse table or filter table) as a list of timed steps.
 *
 * Playback starts at `start` (default 0), plays each step for its `calls`, and after the last step continues at
 * `loop`; without `loop` the table stays on its last step.
 */
export interface TableProgram<S> {
  steps: Array<S | JumpStep>;
  /** Zero-based step index that playback continues at after the last step. */
  loop?: number;
  /** True when every attack restarts the table (the default); false keeps it running across notes (SIDWave `reset: false`). */
  reset: boolean;
  /** Pulse tables only: an `add` wraps modulo 4096 instead of clamping to 1..4094 (SIDWave 1.5 `wrap`). */
  wrap?: boolean;
  /** Name of a shared SIDWave 1.6 table this program comes from (`{ use: name }`). Emitted inline before 1.6. */
  sharedName?: string;
  /** Zero-based step that playback starts at (SIDWave 1.6 `{ use, step }`); default 0. */
  start?: number;
}

/** Pitch of a wavetable step. */
export type WavePitch =
  /** Semitones added to the played note (SIDWave `note: '+7'`). */
  | { rel: number }
  /** An absolute MIDI note (SIDWave `note: C5`). */
  | { abs: number }
  /** An exact 16-bit frequency register value (SIDWave 1.5 `reg`). */
  | { reg: number }
  /** Keeps the frequency register from before the step (SIDWave 1.6 `note: hold`). */
  | "hold";

/**
 * One wavetable step. Nothing carries over from the previous step: the player builds every step's control register
 * and pitch from that step and the instrument alone.
 */
export interface WaveStep {
  /** Waveform of the step, or `none`; absent: the instrument's waveform, on every step that leaves it out. */
  waveform?: WaveformName;
  /** Gate bit of the step. */
  gate: boolean;
  /** Absent: the instrument's ring flag. */
  ring?: boolean;
  /** Absent: the instrument's sync flag. */
  sync?: boolean;
  /** Absent: false. */
  test?: boolean;
  /** Absent: the played note (it sounds as `{ rel: 0 }`; the two are kept apart because SIDWave writes them differently). */
  pitch?: WavePitch;
  /**
   * Pitch glide target (SIDWave `slide_to`): the frequency moves linearly from the step's pitch to this pitch over the
   * step's calls. Only `rel` and `abs` occur.
   */
  slideTo?: { rel: number } | { abs: number };
  /** Player calls the step lasts, at least 1. */
  calls: number;
}

/** One pulse table step: exactly one of `set` and `add` is present. */
export interface PulseStep {
  /** Pulse width register value 0..4094 (0 requires SIDWave 1.5). */
  set?: number;
  /** Change of the pulse width per application, in register units. */
  add?: number;
  /**
   * `add` steps only: the add applies once every `cadence` calls (default 1). The compiler produces a cadence when a
   * `frames` step of a score with `speed` above 1 has an add that `speed` does not divide.
   */
  cadence?: number;
  /** Player calls the step lasts, at least 1. */
  calls: number;
}

/** One filter table step: exactly one of `cutoff` and `add` is present. Resonance, type and routing carry forward. */
export interface FilterStep {
  /** Cutoff register value 0..2047 (a cutoff written in Hz is resolved for the SID model). */
  cutoff?: number;
  /** Change of the cutoff per application, in register units. */
  add?: number;
  /** As `PulseStep.cadence`. */
  cadence?: number;
  /** 0..15. */
  resonance?: number;
  /** Filter type as the `$D418` bits 4-6: `$10` low-pass, `$20` band-pass, `$40` high-pass and their combinations. */
  type?: number;
  /** Routing mask (`$D417` low nibble, bit 0 = channel 1); SIDWave 1.6 `route`. */
  route?: number;
  /** `$D418` bit 7; SIDWave 1.6 `voice3_off`. */
  voice3Off?: boolean;
  /** Player calls the step lasts, at least 1. */
  calls: number;
}

/** Vibrato of an instrument. */
export type ProgramVibrato =
  /**
   * SIDWave vibrato: the pitch swings ±`depth` semitones `rateHz` times per second, starting `delayCalls` after the
   * attack and growing to full depth over `fadeCalls`. `depth` and `rateHz` are the written values when the program
   * comes from a definition that compiles to the same player values, else they are read back from `exact`.
   */
  | { kind: "semitone"; depth: number; rateHz: number; delayCalls: number; fadeCalls?: number; exact?: VibratoPlayerValues }
  /** SIDWave 1.6 `depth_reg`: ±`depth` frequency register units, with a quarter period of `quarterCalls` calls. */
  | { kind: "register"; depth: number; quarterCalls: number; delayCalls: number };

/** The vibrato values the SIDWave player uses, so an exporter need not quantise the depth and rate again. */
export interface VibratoPlayerValues {
  /** Amplitude above the note as `[mantissa, shift]`: frequency x mantissa >> (8 + shift). */
  up: [number, number];
  /** Amplitude below the note as `[mantissa, shift]`. */
  down: [number, number];
  /** Phase increment of the triangle per call; 256 is one cycle. */
  rate: number;
  /** Fade: 16-bit increment of the fade level per call (ceil(65536 / fade calls)); absent without a fade. */
  fade?: number;
}

/** Pitch slide of an instrument. */
export type ProgramSlide =
  /** SIDWave `slide: { depth, speed }`: the note starts `semitones` away from its pitch and reaches it after `calls`. */
  | { kind: "semitone"; semitones: number; calls: number }
  /** SIDWave 1.6 `slide: { add, wrap }`: `add` register units per call for the rest of the note. */
  | { kind: "register"; add: number; wrap: boolean };

/** Portamento of an instrument. */
export type ProgramPortamento =
  /** SIDWave `portamento: N`: the glide to a new note lasts `calls`. */
  | { kind: "calls"; calls: number }
  /** SIDWave 1.6 `portamento: { add }`: `add` register units per call toward the target. */
  | { kind: "register"; add: number };

/** Hard restart before each attack. */
export interface ProgramHardRestart {
  /** Player calls before the attack during which the restart ADSR (and TEST) is applied. */
  calls: number;
  adsr: Adsr;
  test: boolean;
  /** `none`: the restart also clears the waveform bits (SIDWave 1.5 `hard_restart.wave: none`). */
  wave?: "none";
}

/**
 * One instrument as it plays: the compiled instrument a note uses, in tracker terms. All times are in player calls at
 * the score's speed (a call is one frame divided by `speed`).
 *
 * Absent optional fields mean: no table, no vibrato, no slide, no portamento, no pulse sweep.
 */
export interface InstrumentProgram {
  /** Score name of the instrument; `lib:` prefix for the built-in library. */
  name?: string;
  adsr: Adsr;
  /**
   * The gate-off before each attack that does not continue a legato note. Always explicit: without a written
   * `hard_restart` the player restarts for 2 frames (2 x speed calls from SIDWave 1.2 on, 2 calls before) with ADSR 0
   * and no TEST. `none`: the note only closes its gate (SIDWave `hard_restart: { frames: 0 }`). A legato instrument
   * keeps its hard restart; the player skips it only between two notes that continue legato.
   */
  hardRestart: ProgramHardRestart | "none";
  /** Waveform of the instrument; wavetable steps may override it. Never `none`. */
  waveform: WaveformName;
  /** Pulse width register value 0..4095 that the attack loads. */
  pulseWidth: number;
  /** A pattern `pwm_sweep`: the pulse width moves `step` register units per call between `min` and `max` and back. */
  pwmSweep?: { step: number; min: number; max: number };
  /**
   * Static filter routing of the voice that plays the instrument: `filtered` is the routing bit the attack sets (from
   * `global_fx.filter_env`, `filter_mod` or `sids[].filter.owner`); `mask` is the chip's static `$D417` low nibble when
   * the score names a filter owner. A filter table routes its voice while it runs, independent of `filtered`.
   */
  filterRoute: { filtered: boolean; mask?: number };
  wave?: TableProgram<WaveStep>;
  pulse?: TableProgram<PulseStep>;
  filter?: TableProgram<FilterStep>;
  vibrato?: ProgramVibrato;
  slide?: ProgramSlide;
  portamento?: ProgramPortamento;
  /** A chord arpeggio of the compiled instrument (from an arpeggio pattern); SIDWave instruments do not declare one. */
  arpeggio?: { offsets: number[]; callsPerStep: number };
  /** True when a new note on this instrument changes pitch without a new attack (SIDWave `legato: true`). */
  legato?: boolean;
  ring: boolean;
  sync: boolean;
  /** Pitch of the silent source note of a sync or ring instrument (SIDWave `source_note`). */
  sourceNote?: { rel: number } | { abs: number };
}

/**
 * A mid-note change, the converter form of the SIDWave 1.6 `set` on a tie (`{ note: "~", set: {...} }`). `call` is
 * the player call, counted from the note's attack, at which the change applies.
 */
export interface NoteChange {
  call: number;
  adsr?: Adsr;
  wave?: WaveformName;
  gate?: boolean;
  pulseWidth?: number;
  vibrato?: ProgramVibrato | false;
  slide?: ProgramSlide | false;
  /** Jumps the voice's running table of `kind` to `step` of `table` (an instrument or shared table name). */
  table?: { kind: "wave" | "pulse" | "filter"; table: string; step: number };
  filter?: Partial<Omit<FilterStep, "calls" | "add" | "cadence">>;
  /** Chip volume 0..15. */
  volume?: number;
}

/** Why `programToScore` could not write a part of a program exactly. */
export type ProgramLossKind =
  /** The part needs a SIDWave version above `maxVersion`; the output holds the closest older form or leaves it out. */
  | "version"
  /**
   * The part needs SIDWave 1.6 and `maxVersion` allows it, but programToScore does not write 1.6 forms yet (WP13 adds
   * them); the output holds the closest 1.5 form or leaves it out.
   */
  | "not-implemented"
  /** No SIDWave version expresses the value; the output holds the closest value or leaves it out. */
  | "value"
  /** The duration in calls has no exact `frames` or `calls` form at the target speed. */
  | "timing";

/** One typed loss of `programToScore`. */
export interface ProgramLoss {
  kind: ProgramLossKind;
  /** Path of the affected part of the program, such as `wave.steps[2].pitch` or `vibrato`. */
  field: string;
  /** For kinds `version` and `not-implemented`: the version that would express the part exactly. */
  requires?: ProgramVersion;
  message: string;
}

/** True when `step` is a jump step. */
export function isJump<S>(step: S | JumpStep): step is JumpStep {
  return typeof step === "object" && step !== null && "jump" in step;
}

const WAVE_BITS: ReadonlyArray<[string, number]> = [["triangle", 0x10], ["saw", 0x20], ["pulse", 0x40], ["noise", 0x80]];

/**
 * The SID control-register waveform bits (`$10` triangle, `$20` saw, `$40` pulse, `$80` noise) of a waveform name.
 * Accepts the SIDWave spellings (`tri`, `triangle`, `saw`, `sawtooth`, `pulse`, `noise`, joined with `+`) and `none`
 * (0). Returns undefined for a name with an unknown part.
 */
export function waveformBits(name: string): number | undefined {
  const text = name.trim().toLowerCase();
  if (text === "none") return 0;
  let bits = 0;
  for (const part of text.split("+")) {
    const bit = part === "tri" || part === "triangle" ? 0x10 : part === "saw" || part === "sawtooth" ? 0x20
      : part === "pulse" ? 0x40 : part === "noise" ? 0x80 : undefined;
    if (bit === undefined) return undefined;
    bits |= bit;
  }
  return bits;
}

/** The canonical name of waveform bits: `triangle`, `saw`, `pulse`, `noise` joined with `+`, or `none` for 0. */
export function canonicalWaveform(bits: number): WaveformName {
  const names = WAVE_BITS.filter(([, bit]) => bits & bit).map(([name]) => name);
  return names.length ? names.join("+") : "none";
}
