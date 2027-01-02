// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDSource Player Exception.
// SIDSource Parser and Types

import type { SidSourceFinding } from "./sidSourceLint.js";
import { validateScore19 } from "./sidsource19/validate.js";
import { oscillatorPeriod, validateOscillatorRate, type OscillatorDigi } from "./sidsource18/oscillatorDigi.js";
import { packedBytes } from "./sidsource18/packedSamples.js";
import { MAX_REGATE_CYCLES, MAX_START_LEVEL } from "./sidsource18/regate.js";
import { FAST_VOLUME_MAX_RATE, validateFastVolume } from "./sidsource18/fastVolumeDigi.js";
import { expandScore, find18Construct } from "./sidsource18/expand.js";
import { PACKED_GLOBAL_TABLE_MAX_STEPS } from "./sidsource18/packedGlobalTable.js";
import { Buffer } from 'node:buffer';
import pkg from 'yaml';
import { renderOscillatorSample, renderSample, SAMPLE_SOURCE_KEYS, type RenderedSample, type SampleSource, type SidSourceReadOptions, type SidSourceUsedLibrary } from "./sidSourcePcm.js";
import { checkSamplerBank, parseSamplerBlock, SAMPLER_VOICES, type SamplerConfig, type SamplerVoiceDecl } from "./sidSourceSampler.js";
import { LEGACY_SCORE_VERSION_KEY, normalizeScoreVersion } from "./scoreVersionKey.js";
const { parse: yamlParse } = pkg;

export type SystemMode = "PAL" | "NTSC";

export interface SidSourceSongMeta {
  title?: string;
  author?: string;
  tempo?: number; // BPM
  mode?: SystemMode;
  length_bars?: number;
  global_fx?: Record<string, unknown>;
}

export type Waveform = "pulse" | "sawtooth" | "saw" | "triangle" | "tri" | "noise";

export interface SidSourcePatternCommon {
  /** Duration of each entry in beats (quarter notes). Defaults to 1. */
  length?: number;
  /** Semitone transposition applied to successive repetitions of the pattern within a section. */
  transpositions?: number[];
  fx?: Record<string, unknown>;
  bars?: number;
}

export interface SidSourcePatternArp extends SidSourcePatternCommon {
  type?: "arpeggio";
  notes: string[];
  /** Frames per arpeggio note. When set, the notes are cycled as a fast chord arpeggio. */
  frame_rate?: number;
}

export interface SidSourcePatternMotif extends SidSourcePatternCommon {
  motif?: string;
  /** Reference note for integer motif tokens and the octave of chord symbols. Defaults to C3. */
  root?: string;
}

export interface SidSourcePatternGroove extends SidSourcePatternCommon {
  groove: Array<string | SidSourceGrooveNote | SidSourceChord>;
  /** Frames by which the gate of every note of the pattern closes early (1.8). */
  gate_off?: number;
}

export interface SidSourceGrooveNote {
  /** A note name; in also the tie token `~` when the entry carries `set`. */
  note: string;
  /** Per-note vibrato fields merged over the instrument's or pattern's vibrato. adds `depth_reg`. */
  vibrato?: { depth?: number; depth_reg?: number; rate?: number; delay?: number; fade?: number; period?: number; rise?: number };
  inst?: string;
  len?: number;
  legato?: boolean;
  /** Calls to reach the note (1.x), or `{ add }`: register units per frame. */
  portamento?: number | SidSourcePortamentoAdd;
  /** Register and modulator changes at the start of a tie or a legato note. */
  set?: SidSourceSetFields;
  slide_from?: string;
  /** Since 1.8 `beats` replaces `frames` when the glide follows the tempo; `cents` is the offset of the target. */
  bend?: { to: string | number; cents?: number; frames?: number; beats?: number };
  /** Offset from `note` in cents. */
  cents?: number;
  /** Player calls by which the note starts after its place in the bar; negative values start it earlier. */
  late?: number;
  /** Beats by which the note starts after its place in the bar; set by the swing of a pattern or voice. */
  late_beats?: number;
  /** Beats that a glide into the note lasts. */
  portamento_beats?: number;
  /** Beats by which every voice waits at the end of the note. */
  fermata?: number;
  gate_off?: number;
  level?: number;
  accented?: boolean;
  glide?: boolean;
  kitNote?: boolean;
}

export interface SidSourceChord {
  chord: string;
  late?: number;
  late_beats?: number;
  fermata?: number;
  arp?: string;
  speed?: number;
  inst?: string;
  len?: number;
  legato?: boolean;
  level?: number;
  accented?: boolean;
  glide?: boolean;
}

export interface SidSourceEcho {
  voice: number;
  delay?: number;
  delay_beats?: number;
  adsr?: [number, number, number, number];
  volume: number;
  detune?: number;
}

/** Plays the source voice's pitched notes later, transposed, with its own instrument and level. */
export interface SidSourceFollow {
  voice: number;
  delay?: number;
  delay_beats?: number;
  transpose: number;
  instrument?: string;
  level?: number;
  detune: number;
}

export interface SidSourceUnison {
  voice: number;
  detune: number;
}

interface SamplePattern {
  steps: string;
  map: Record<string, string>;
  from_bar?: number;
  to_bar?: number;
  every?: number;
}

export interface SidSourceSampleVoice extends SampleSource {
  sid?: string | number;
  sample?: string;
  at?: number[];
  bar?: number;
  beat?: number;
  at_beat?: Array<number | { bar: number; beat: number }>;
  pattern?: SamplePattern;
  pitch?: number;
  length_beats?: number;
}

/** Delay from the trigger's player call; milliseconds are converted for the installer's clock. */
export type SampleOffset = { ms: number } | { cycles: number };

interface SampleTrigger {
  chip: number;
  name: string;
  path: string;
  pitch: number;
  lengthBeats?: number;
  offset?: SampleOffset;
  at?: number;
  beat?: number;
}

export interface SidSourceSampleSchedule {
  rate: number;
  defs: Map<string, RenderedSample>;
  triggers: SampleTrigger[];
  /** `method: oscillator`: samples play through a SID voice instead of the volume register. */
  oscillator?: OscillatorDigi;
  /** `method: volume_fast`: the volume register with the KERNAL switched off. */
  fast?: true;
}

/** Resolved player commands. A command without a name ends a loop. */
export interface SidSourceSamples {
  rate: number;
  defs: Map<string, RenderedSample>;
  commands: Array<{ chip: number; at: number[]; name?: string; pitch: number; stopChips?: number[]; offset?: SampleOffset }>;
  oscillator?: OscillatorDigi;
  /** `method: volume_fast`: the volume register with the KERNAL switched off. */
  fast?: true;
}

export interface SidSourcePatternDrums extends SidSourcePatternCommon {
  drums: { kit: Record<string, string>; steps: string };
}

export type SidSourcePattern = SidSourcePatternDrums | SidSourcePatternArp | SidSourcePatternMotif | SidSourcePatternGroove;

export interface SidSourceVoice {
  id: number; // 1..30
  level?: number;
  role?: "bass" | "lead" | "drums" | "pad" | "arp";
  center?: { sid?: string; channel?: number; level?: number };
  name?: string;
  waveform?: Waveform;
  detune?: number;
  pulse_width?: number;
  adsr?: [number, number, number, number];
  instrument?: string;
  echo?: SidSourceEcho;
  unison?: SidSourceUnison;
  follow?: SidSourceFollow;
  patterns?: Record<string, SidSourcePattern>;
}

export type SidSourceRamp = number | { from?: number; to: number; bars?: number };
export interface SidSourceFilterMove { cutoff?: SidSourceRamp; resonance?: number }

/** A time signature. `beats` is the bar length in quarter notes; `groups` count the denominator unit. */
export interface SidSourceMeter {
  sig: string;
  beats: number;
  groups: number[];
}

export interface SidSourceTimelineSection {
  section?: string;
  bars: number;
  /** The section's metre. Without it the section uses the song metre. */
  meter?: SidSourceMeter;
  /** BPM, or a ramp. With a frame grid this is the BPM that the grid implies (`tempoGrid` is exact). */
  /** `from` (since 1.8) replaces the song tempo as the start of the change. */
  tempo?: number | { from?: number; to: number };
  /** The section's exact frame grid (`tempo: { frames, row }`). */
  tempoGrid?: SidSourceTempoGrid;
  swing?: number;
  transpose?: number;
  level?: SidSourceRamp;
  levels?: Record<string, SidSourceRamp>;
  volume?: Record<string, SidSourceRamp>;
  filter?: Record<string, SidSourceFilterMove>;
  layers: Record<string, string>;
}

export type SidModel = "6581" | "8580";
interface SidFilter {
  owner?: number;
  route?: number[];
  filter_env?: Record<string, unknown>;
  filter_mod?: FilterModSpec;
}

interface SidMapEntry {
  id: string;
  address: number;
  volume: number;
  pan?: string;
  model?: SidModel;
  filter?: SidFilter;
  /** 1.8: the filter and volume registers of this SID per player call. */
  globalTable?: GlobalTable;
}

type SidLayout = "ultisid8" | "ultisid8+socket1" | "ultisid8+sockets";
type SidVoiceFields = Omit<SidSourceVoice, "id">;
type SidVoiceSource = SidVoiceFields & (
  { id: number; sid?: never; channel?: never } |
  { id?: number; sid: string | number; channel: number }
);

export interface SidSourceDocument {
  sidsource?: number | string;
  title?: string;
  author?: string;
  copyright?: string;
  tempo?: number;
  mode?: SystemMode;
  length_bars?: number;
  global_fx?: Record<string, unknown>;
  speed?: number;
  meter?: 3 | 4 | string | { sig: string; groups?: number[] };
  cpu?: "turbo";
  samples?: { rate: number; defs?: Record<string, SampleSource>; voices?: SidSourceSampleVoice[]; triggers?: SidSourceSampleVoice[] };
  sids?: Array<{
    id: string | number;
    address: string;
    pan?: string;
    model?: SidModel;
    volume?: number;
    filter?: Record<string, unknown>;
  }> | { layout: SidLayout; overrides?: Record<string, { pan?: string; volume?: number; model?: SidMapEntry["model"]; filter?: unknown }> };
  instruments?: Record<string, Record<string, unknown>>;
  voices?: SidVoiceSource[];
  timeline?: SidSourceTimelineSection[];
  /** Several songs that share the voices, patterns, sections and instruments. */
  songs?: Array<{ name: string; timeline: unknown[]; loop?: boolean | string | number; tempo?: number; speed?: number }>;
  // Legacy CPG compatibility
  song?: {
    title?: string;
    author?: string;
    tempo?: number;
    mode?: SystemMode;
    length_bars?: number;
    global_fx?: Record<string, unknown>;
  };
}

/** One step of a sound effect, as written. `wait` defaults to 1 frame. */
export interface ParsedEffectStep {
  /** Pitch: a MIDI note number from a note name, or an exact frequency in Hz. */
  freq?: { midi: number } | { hz: number };
  /** Waveform name as for instruments: pulse, sawtooth, triangle, noise or a combination such as tri+saw. */
  wave?: string;
  /** Pulse width register value, 1 to 4094. */
  pulse?: number;
  adsr?: [number, number, number, number];
  gate?: boolean;
  filter?: "off" | "keep";
  /** Play calls the step lasts, 1 to 255. */
  wait: number;
}

/** A sound effect that the game starts at run time. */
export interface ParsedEffect {
  name: string;
  /** 0 to 15; a new effect may take over a voice only from an effect of lower priority. */
  priority: number;
  /** Voices of the first SID (1 to 3) the effect may use, in ascending order; all three when the document lists none. */
  voices: number[];
  /** True when the document lists `voices` (a centred voice that is listed is an error; one that is not listed is left out). */
  voicesListed: boolean;
  steps: ParsedEffectStep[];
}

/** One song of a document with `songs`, resolved against the document defaults. */
export interface ParsedSong {
  name: string;
  timeline: SidSourceTimelineSection[];
  /** False for a song that plays once (`loop: false`). */
  loop: boolean;
  /** Index into `timeline` the song returns to when it loops; undefined loops from the start. */
  loopTo?: number;
  tempo: number;
  speed: number;
  /** Bars of the timeline (the sum of the entries). 0 for a song with `tracks`. */
  length_bars: number;
  /** The song's frame grid, its own or the document's when the song sets no tempo. */
  tempoGrid?: SidSourceTempoGrid;
  /** Per-voice order lists instead of a timeline; `timeline` is then empty. */
  tracks?: Record<string, SidSourceTrack>;
}

// ---------------------------------------------------------------------------
// parsed forms. The compile half lives in src/sidsource16/ (see its index.ts for the seams).

/** An exact frame grid. Row k of an entry starts `frames[0] + ... + frames[k-1]` (cyclic) video frames after the entry start. */
export type SidSourceTableEnd = "release" | "hard_restart" | "next_attack";

/** Player features introduced by SIDSource 1.9. */
export type SidSource19Feature = "tables_end" | "tempo.row_pause" | "instrument.row_pause" |
  "set.pulsetable: pause" | "pulsetable: continue" | "filtertable.continue" | "filtertable.delay" |
  "filtertable.wrap" | "type: none" | "set on notes and rests" | "late on rests" | "vibrato.period";

export interface SidSourceTempoGrid {
  /** 1 to 16 video-frame counts, each 1 to 255, used in turn (multiplied by `speed` for player calls). */
  frames: number[];
  /** Row length in beats (default 0.25). */
  row: number;
  rowPause?: { pitch: number };
}

/** A position in a named table or in an instrument's table of the same kind (`{ use, step }`). */
export interface SidSourceTableRef {
  /** A name from `tables.<kind>`, or an instrument whose table of that kind is meant. */
  use: string;
  /** Zero-based step index (default 0). */
  step: number;
}

/** A table step that continues at another step and takes no time. Without `use` it stays in the same table. */
export interface SidSourceTableJump {
  jump: { use?: string; step: number };
}

export type SidSourceTableKind = "wavetable" | "pulsetable" | "filtertable";

/** A normalised wavetable step (`frames` and `gate` filled in); allows `note: "hold"`. */
export type SidSourceWaveStep = Record<string, any> & { frames: number; gate: boolean };

/** A named wavetable. */
export interface SidSourceWaveTable16 {
  steps: Array<SidSourceWaveStep | SidSourceTableJump>;
  loop?: number;
}

/** A pulse or filter table that may contain jump steps; without jumps it is a `SidSourceRegisterTable`. */
export type SidSourceRegisterTable16 = Omit<SidSourceRegisterTable, "steps"> & {
  steps: Array<SidSourceRegisterTable["steps"][number] | SidSourceTableJump>;
};

/** The `tables` section. Every kind is present (empty when the document defines none of it). */
export interface SidSourceTables {
  wavetable: Record<string, SidSourceWaveTable16>;
  pulsetable: Record<string, SidSourceRegisterTable16>;
  filtertable: Record<string, SidSourceRegisterTable16>;
}

/** `portamento: { add }`: the frequency moves `add` register units per frame toward the target. */
export interface SidSourcePortamentoAdd { add: number }
/** `slide: { add, wrap }`: `add` is added to the frequency register every frame. */
export interface SidSourceSlideAdd { add: number; wrap: boolean }

/**
 * The fields of `set` on a tie or a legato note, validated and normalised. Field names are the YAML names;
 * values are in the units of the matching instrument, wavetable-step or filtertable-step field.
 */
export interface SidSourceSetFields {
  adsr?: [number, number, number, number];
  /** A wavetable-step waveform name, including `none` and combinations such as `tri+saw`. */
  wave?: string;
  gate?: boolean;
  ring?: boolean;
  sync?: boolean;
  test?: boolean;
  /** Pulse-width register value, 0 to 4094 (a fraction is converted). */
  pulse_width?: number;
  /** A vibrato mapping as returned by `parseVibrato` (`depth` or `depth_reg`, `rate`, `delay`, `fade`), or false to stop it. */
  vibrato?: Record<string, number> | false;
  slide?: SidSourceSlideAdd | false;
  /** Only on a legato note. */
  portamento?: SidSourcePortamentoAdd;
  wavetable?: SidSourceTableRef;
  pulsetable?: SidSourceTableRef;
  pulsePause?: true;
  filtertable?: SidSourceTableRef;
  /** Register value 0 to 2047, or a frequency text such as "1.2kHz". */
  cutoff?: number | string;
  resonance?: number;
  /** $D418 filter-type bits (bits 4 to 6), as on a filtertable step. */
  type?: number;
  /** Local channels 1 to 3 routed through the filter. */
  route?: number[];
  voice3_off?: boolean;
  volume?: number;
}

/** One per-voice order list of `tracks`. */
export interface SidSourceTrack {
  /** Layer key: `v1` to `v30`, or a digi voice ID. */
  voice: string;
  /** The `play` text as written. */
  play: string;
  /** The expanded sequence; `pattern: null` is a silence of one bar. */
  items: LayerRef[];
  /** Zero-based index into `items` where the voice continues after its last item. */
  loopTo: number;
  /** False when the voice plays once and then stays silent. */
  loop: boolean;
  /** The track's BPM; with a frame grid the BPM that the grid implies. */
  tempo?: number;
  tempoGrid?: SidSourceTempoGrid;
}

/** The player features, as recorded in `ParsedSidSource.features16`. */
export type SidSource16Feature =
  | "tables" | "tableRef" | "jump" | "lowpassBandpass" | "route" | "voice3Off"
  | "set" | "depthReg" | "portamentoAdd" | "slideAdd" | "noteHold"
  | "tempoGrid" | "tracks";

/** The name of each player feature in messages. */
export const SIDSOURCE16_CONSTRUCTS: Readonly<Record<SidSource16Feature, string>> = {
  tables: "tables",
  tableRef: "a table reference ({ use, step })",
  jump: "jump",
  lowpassBandpass: "lowpass+bandpass",
  route: "route",
  voice3Off: "voice3_off",
  set: "set",
  depthReg: "vibrato.depth_reg",
  portamentoAdd: "portamento.add",
  slideAdd: "slide.add",
  noteHold: "note: hold",
  tempoGrid: "tempo.frames",
  tracks: "tracks",
};

export interface ParsedSidSource {
  version: SidSourceLanguageVersion;
  /** The Ultimate Audio sampler (definitions, instruments, bank, voices); absent when the document has no `sampler`. */
  sampler?: SamplerConfig;
  /**
   * The player features that the document uses, each with the JSON path of its first use. Absent when the
   * document uses none. The player includes the code of a feature only when the document uses it.
   */
  features16?: Partial<Record<SidSource16Feature, string>>;
  /** The first source location of each SIDSource 1.9 player feature used. */
  features19?: Partial<Record<SidSource19Feature, string>>;
  findings19?: SidSourceFinding[];
  /** Named tables; absent when the document has no `tables`. */
  tables?: SidSourceTables;
  /** The document's frame grid (`tempo: { frames, row }`); `song.tempo` is then the BPM it implies. */
  tempoGrid?: SidSourceTempoGrid;
  /** Per-voice order lists, keyed like `layers`. With tracks, `timeline` is empty and `song.length_bars` is 0. */
  tracks?: Record<string, SidSourceTrack>;
  /** Player options; absent when the document sets none. */
  player?: PlayerOptions;
  /** The note-to-register table of the document's clock: a shift of every note in cents and exact register values for single notes (MIDI note to register). */
  tuning?: { cents: number; registers: Array<[number, number]>; classes?: number[] };
  /** Per-call values of the filter and volume registers; absent when the document sets none. */
  globalTable?: GlobalTable;
  song: Required<Pick<SidSourceSongMeta, "title" | "tempo" | "mode">> & {
    author?: string;
    copyright?: string;
    length_bars: number;
    /** Quarter notes per bar of the song metre. */
    meter: number;
    /** The song metre with its signature and grouping. */
    meterSig?: SidSourceMeter;
    global_fx: Record<string, unknown>;
  };
  voices: SidSourceVoice[];
  instruments: Record<string, Record<string, any>>;
  /** Player calls per second when they are not `speed` calls per video frame (SIDSource 1.8). */
  callRate?: number;
  /** Distances between the player calls, repeated, in ticks of a timer whose rate makes `callRate` the mean rate. */
  callSpacing?: number[];
  speed: number;
  cpu?: "turbo";
  sids: SidMapEntry[];
  samples?: SidSourceSampleSchedule;
  /** Zero based physical voice slot for each declared voice ID. */
  voiceSlots: Map<number, number>;
  timeline: SidSourceTimelineSection[];
  /**
   * The songs of a document with `songs`. The document-level `timeline`, `loopTo`, `speed` and
   * `song.tempo` then describe song 0, so code that knows only one song still sees a complete score.
   */
  songs?: ParsedSong[];
  /** Sound effects the game triggers with the `sfx` entry; absent when the document defines none. */
  effects?: ParsedEffect[];
  /** The names of the `sections` definitions, for the lint. */
  definedSections?: string[];
  accent?: number;
  swing?: number;
  swingUnit?: number;
  loopTo?: number;
  end?: { holdBeats: number; release: boolean };
  layout?: SidLayout;
  digiVoices?: Array<{ id: string; chip: number; patterns: Record<string, SidSourcePattern> }>;
  /** The libraries (from `imports`) that contributed instruments, patterns or effects; absent when none did. */
  libraries?: SidSourceUsedLibrary[];
}

/** The compatibility baseline for produced scores. Raise the header only after checking the register writes. */
export const SIDSOURCE_VERSION = "1.7";
/** The language versions this release reads. */
export const SIDSOURCE_VERSIONS = ["1.7", "1.8", "1.9"] as const;
export type SidSourceLanguageVersion = (typeof SIDSOURCE_VERSIONS)[number];
/** The newest language version this release reads. */
export const SIDSOURCE_LATEST_VERSION: SidSourceLanguageVersion = "1.9";
/** Retired language versions, and the last sidsource release that reads them. */
export const SIDSOURCE_RETIRED_VERSIONS = ["1.0", "1.1", "1.2", "1.3", "1.4", "1.5", "1.6"] as const;
export const SIDSOURCE_LAST_RELEASE_FOR_RETIRED = "0.12.1";

/** The declared language version of a document that `checkVersion` accepted. */
export function declaredVersion(obj: Record<string, unknown>): SidSourceLanguageVersion {
  return SIDSOURCE_VERSIONS.find((version) => version === String(normalizeScoreVersion(obj).sidsource).trim()) ?? SIDSOURCE_VERSION;
}

/**
 * Rejects a document that does not declare a version of SIDSOURCE_VERSIONS. A retired version gets a message that says how to move on:
 * a 1.2 to 1.6 score compiles to the same output with the header changed to 1.7, and an older release still reads it.
 */
export function checkVersion(obj: Record<string, unknown>, path = "$.sidsource", what = "a score"): void {
  if (Object.prototype.hasOwnProperty.call(obj, "sidsource") && Object.prototype.hasOwnProperty.call(obj, LEGACY_SCORE_VERSION_KEY)) {
    throw new SidSourceValidationError(path, "use only one language version key");
  }
  const value = normalizeScoreVersion(obj).sidsource;
  if (value === undefined) {
    if (obj.song !== undefined) throw new SidSourceValidationError("$.song", `the 'song' block of SIDSource 1.0 is retired; write the song fields at the top level with sidsource: ${SIDSOURCE_VERSION}, or use the archived npm release sidwave@${SIDSOURCE_LAST_RELEASE_FOR_RETIRED}`);
    throw new SidSourceValidationError(path, `missing language version; ${what} starts with sidsource: ${SIDSOURCE_LATEST_VERSION}`);
  }
  const text = typeof value === "number" ? (Number.isInteger(value) ? value.toFixed(1) : String(value)) : typeof value === "string" ? value.trim() : undefined;
  if (SIDSOURCE_VERSIONS.some((version) => version === text)) return;
  const retired = text === "1" ? "1.0" : SIDSOURCE_RETIRED_VERSIONS.find((v) => v === text);
  if (retired) {
    const move = retired === "1.0" || retired === "1.1"
      ? "its timing and parsing rules differ from 1.7, so port it by hand"
      : `a ${retired} score compiles to the same output after changing the header to sidsource: ${SIDSOURCE_VERSION}`;
    throw new SidSourceValidationError(path, `SIDSource ${retired} is retired; this release reads sidsource: ${SIDSOURCE_VERSIONS.slice(0, -1).join(", ")} and ${SIDSOURCE_LATEST_VERSION}. ${move[0]!.toUpperCase()}${move.slice(1)}, or use the archived npm release sidwave@${SIDSOURCE_LAST_RELEASE_FOR_RETIRED}`);
  }
  throw new SidSourceValidationError(path, `unsupported version ${describeValue(value)}; use ${SIDSOURCE_LATEST_VERSION}`);
}

/** Kept for callers that distinguished language versions; every document is 1.7 or later. */
export function isModern(_doc?: unknown): boolean { return true; }
export function isV13(_doc?: unknown): boolean { return true; }
export function isV15(_doc?: unknown): boolean { return true; }
export function isV16(_doc?: unknown): boolean { return true; }
export function isV17(_doc?: unknown): boolean { return true; }

/** Raised for SIDSource documents that cannot be played as written. The message names the offending path. */
export class SidSourceValidationError extends Error {
  readonly path: string;

  constructor(path: string, detail: string) {
    const boundedPath = clipText(path, 240);
    super(`Invalid SIDSOURCE at ${boundedPath}: ${clipText(detail, 600)}`);
    this.path = boundedPath;
    this.name = "SidSourceValidationError";
  }
}

export const SIDSOURCE_TEMPO_RANGE = { min: 30, max: 220 } as const;
/**
 * tempo range, for a number tempo and for the BPM a frame grid implies. The maximum admits a grid of one
 * frame per sixteenth row (`tempo: { frames: [1] }`: about 752 BPM on PAL, 897 on NTSC), as trackers allow.
 */
export const SIDSOURCE16_TEMPO_RANGE = { min: 30, max: 900 } as const;
/** MIDI numbers of C0 and B7, the note range of the player's frequency table. */
export const SIDSOURCE_NOTE_RANGE = { min: 12, max: 107 } as const;

/** The highest `speed` (player calls per frame). */
export const SIDSOURCE_MAX_SPEED = 8;
/** Highest explicit call rate; the compiler separately checks the CPU budget. */
export const SIDSOURCE_MAX_CALL_RATE = 800;
/** @deprecated Use SIDSOURCE_MAX_SPEED. */
export const SIDSOURCE_MAX_SPEED_15 = SIDSOURCE_MAX_SPEED;
/** The shortest pattern length and groove `len` in beats: 1/128 (a call at speed 8). */
const rowMinimum = 1 / 128;
/** The highest `speed`. */
const speedMaximum = SIDSOURCE_MAX_SPEED;
/** The player features met so far in the document being parsed, each with the path of its first use. */
let features: Partial<Record<SidSource16Feature, string>> = {};
/** Video frames per second of the document's mode, for the BPM that a frame grid implies. */
let gridFps = 50;
/** Instruments and named tables of the document being parsed, for the checks of `set` table references in patterns. */
let tableLookup: ((kind: SidSourceTableKind, name: string) => ResolvedTable | undefined) | undefined;
let features19: NonNullable<ParsedSidSource["features19"]> = {};
let gridTimes = new WeakMap<SidSourceTempoGrid, { path: string; times: FrameTime[] }>();
interface FrameCheck { time: FrameTime; path: string; period?: boolean }
let frameChecks = new Map<object, FrameCheck[]>();

function since19(path: string, field = path.slice(path.lastIndexOf(".") + 1)): void {
  if (currentVersion !== "1.9") throw needs19(path, field);
}

function needs19(path: string, field: string): SidSourceValidationError {
  return new SidSourceValidationError(path, `${field} needs sidsource: 1.9; change the version in the first line`);
}

/** These forms must be caught before 1.8 expansion, which can discard fields or diagnose a different version. */
export function check19Syntax(doc: Record<string, unknown>, version: SidSourceLanguageVersion, base = "$"): void {
  if (version === "1.9") return;
  const check = (present: boolean, path: string, name = path.slice(path.lastIndexOf(".") + 1)) => {
    if (present) throw needs19(path, name);
  };
  const table = (value: unknown, kind: string, path: string) => {
    check(kind === "pulsetable" && value === "continue", path, "pulsetable: continue");
    if (kind !== "filtertable") return;
    if (isPlainObject(value)) for (const key of ["continue", "delay", "wrap"]) check(value[key] !== undefined, `${path}.${key}`);
    const steps = Array.isArray(value) ? value : isPlainObject(value) ? value.steps : undefined;
    if (Array.isArray(steps)) steps.forEach((step, i) => {
      check(isPlainObject(step) && step.type === "none", `${path}${Array.isArray(value) ? "" : ".steps"}[${i}].type`, "type: none");
    });
  };
  const vibrato = (value: unknown, path: string) => {
    if (isPlainObject(value)) for (const field of ["period", "rise"]) check(value[field] !== undefined, `${path}.${field}`);
  };
  const instrument = (inst: unknown, path: string) => {
    if (!isPlainObject(inst)) return;
    for (const field of ["tables_end", "row_pause"]) check(inst[field] !== undefined, `${path}.${field}`);
    vibrato(inst.vibrato, path + ".vibrato");
    for (const kind of ["pulsetable", "filtertable"]) table(inst[kind], kind, `${path}.${kind}`);
  };
  const fractionalBeat = (value: unknown, path: string) =>
    check(typeof value === "string" && value.includes("/"), path, "a fraction here");
  const pattern = (p: unknown, path: string) => {
    if (!isPlainObject(p)) return;
    if (isPlainObject(p.fx)) {
      vibrato(p.fx.vibrato, path + ".fx.vibrato");
      if (isPlainObject(p.fx.filter_mod)) {
        fractionalBeat(p.fx.filter_mod.beats, path + ".fx.filter_mod.beats");
        if (typeof p.fx.filter_mod.sweep === "string" && /\d+\/\d+\s+beats?\s*$/i.test(p.fx.filter_mod.sweep)) {
          check(true, path + ".fx.filter_mod.sweep", "a fraction here");
        }
      }
    }
    if (!Array.isArray(p.groove)) return;
    p.groove.forEach((entry, i) => {
      if (!isPlainObject(entry)) return;
      const at = `${path}.groove[${i}]`;
      const note = String(entry.note).trim();
      fractionalBeat(entry.fermata, at + ".fermata");
      check(isRestToken(note) && entry.late !== undefined, at + ".late", "late on a rest");
      if (isPlainObject(entry.set)) {
        check(entry.set.pulsetable === "pause", at + ".set.pulsetable", "pulsetable: pause");
        check(entry.set.type === "none", at + ".set.type", "type: none");
        vibrato(entry.set.vibrato, at + ".set.vibrato");
      }
      check(entry.set !== undefined && isRestToken(note), at + ".set", "set on a rest");
      vibrato(entry.vibrato, at + ".vibrato");
      instrument(entry.with, at + ".with");
    });
  };
  check(doc.copyright !== undefined, base + ".copyright");
  if (isPlainObject(doc.instruments)) for (const [name, inst] of Object.entries(doc.instruments)) instrument(inst, `${base}.instruments.${name}`);
  if (isPlainObject(doc.tables) && isPlainObject(doc.tables.filtertable)) {
    for (const [name, value] of Object.entries(doc.tables.filtertable)) table(value, "filtertable", `${base}.tables.filtertable.${name}`);
  }
  if (isPlainObject(doc.patterns)) for (const [name, p] of Object.entries(doc.patterns)) pattern(p, `${base}.patterns.${name}`);
  if (Array.isArray(doc.voices)) doc.voices.forEach((voice, i) => {
    if (isPlainObject(voice) && isPlainObject(voice.patterns)) {
      for (const [name, p] of Object.entries(voice.patterns)) pattern(p, `${base}.voices[${i}].patterns.${name}`);
    }
  });
}

function use19(feature: SidSource19Feature, path: string): void {
  features19[feature] ??= path;
}

/** Records the first use of a player feature at `path`. */
function useFeature(feature: SidSource16Feature, path: string): void {
  features[feature] ??= path;
}

/** Rejects a key that is reserved for a later SIDSource version. */
function rejectReserved(present: boolean, key: string, path: string): void {
  if (present) throw new SidSourceValidationError(path, `${key} is reserved for a later SIDSource version`);
}

/** Highest rate of the timer behind `call_spacing`. */
const MAX_TICK_RATE = 1000;

function parseCallSpacing(raw: unknown, callRate: number | undefined): number[] | undefined {
  if (raw === undefined) return undefined;
  if (currentVersion === "1.7") throw new SidSourceValidationError("$.call_spacing", "needs sidsource: 1.8");
  if (callRate === undefined) throw new SidSourceValidationError("$.call_spacing", "needs call_rate, the mean number of player calls per second");
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > 32) throw new SidSourceValidationError("$.call_spacing", "expected 2..32 distances");
  const spacing = raw.map((value: unknown, i) => requireNumber(value, `$.call_spacing[${i}]`, { min: 1, max: 32, integer: true }));
  const rate = callRate * tickShare(spacing);
  if (rate > MAX_TICK_RATE) throw new SidSourceValidationError("$.call_spacing", `the distances need ${Math.ceil(rate)} timer interrupts per second, more than ${MAX_TICK_RATE}; use smaller numbers with the same proportions`);
  return spacing;
}

/** Timer ticks per player call. */
export const tickShare = (spacing: number[] | undefined): number => spacing ? spacing.reduce((sum, n) => sum + n, 0) / spacing.length : 1;

const TOP_LEVEL_KEYS = new Set(["tables", "tracks", "call_spacing", "player", "tuning", "global_table", "sidsource", "title", "author", "copyright", "tempo", "mode", "length_bars", "global_fx", "voices", "timeline", "instruments", "speed", "call_rate", "meter", "sids", "cpu", "samples", "kit", "sections", "loop_to", "accent", "end", "swing", "swing_unit", "songs", "effects", "sampler"]);
const VOICE_KEYS = new Set(["id", "sid", "channel", "name", "waveform", "pulse_width", "adsr", "patterns", "instrument", "echo", "unison", "detune", "level", "role", "center", "follow"]);
const INSTRUMENT_KEYS = new Set(["waveform", "wave", "adsr", "pulse_width", "hard_restart", "wavetable", "loop", "pulsetable", "filtertable", "vibrato", "slide", "portamento", "legato", "ring", "sync", "source_note", "detune", "gate_off", "release_start", "short_step", "tables_end", "row_pause"]);

/**
 * The keys that the parser accepts at the top level of a score, in a SID voice and in an instrument. A voice with `digi`
 * or `sampler` is a sample voice with its own keys. The tests check these lists against the JSON schema.
 */
export const SIDSOURCE_KEYS = {
  score: [...TOP_LEVEL_KEYS, "imports"],
  voice: [...VOICE_KEYS, "digi", "sampler", "swing", "feel"],
  instrument: [...INSTRUMENT_KEYS, "extends"],
} as const;
const ARP_KEYS = new Set(["type", "notes", "frame_rate", "length", "transpositions", "fx"]);
const GROOVE_KEYS = new Set(["groove", "drums", "length", "transpositions", "fx", "gate_off"]);
const MOTIF_KEYS = new Set(["motif", "root", "length", "transpositions", "fx"]);
/** Upper bound for bars per section, summed timeline bars and length_bars; keeps arranging well under a second. */
const MAX_SIDSOURCE_BARS = 4096;
const SECTION_KEYS = new Set(["section", "bars", "layers", "tempo", "swing"]);
const PATTERN_FX_KEYS = new Set(["vibrato", "pwm_sweep", "slide", "filter_mod"]);
const GLOBAL_FX_KEYS = new Set(["reverb_sim", "filter_env"]);
const WAVEFORMS = new Set(["pulse", "sawtooth", "saw", "triangle", "tri", "noise"]);

/** The declared version of the score that is being parsed. */
let currentVersion: SidSourceLanguageVersion = "1.7";

/** " at line L, column C: <what to do>" for an error of the YAML parser. */
function syntaxProblem(input: string, error: unknown): string {
  const { code, linePos, message } = error as { code?: string; linePos?: Array<{ line: number; col: number }>; message?: string };
  let { line, col } = linePos?.[0] ?? { line: 1, col: 1 };
  let problem = `${String(message ?? error).split("\n")[0]!.replace(/ at line \d+, column \d+:?$/, "")}.`;
  const lines = input.split("\n");
  if (code === "TAB_AS_INDENT") problem = "indent with spaces, not with a tab.";
  else if ((code === "MULTILINE_IMPLICIT_KEY" || code === "BLOCK_IN_FLOW") && lines[line - 1]?.[col - 1] === "-") {
    problem = 'a rest inside [ ] or { } is written "-" with its quotes, or as . without.';
  } else if (code === "BAD_INDENT") {
    // A " #" inside [ ] turns the rest of its line into a comment, so the list stays open.
    const at = lines.slice(0, line).map((text) => /\[[^\]]*\s#/.test(text)).lastIndexOf(true);
    const comment = at < 0 ? undefined : /\[[^\]]*?\s#/.exec(lines[at]!)!;
    if (comment) {
      line = at + 1;
      col = comment.index + comment[0].length;
      const note = /([A-Ga-g])\s+#(-?\d)/.exec(lines[at]!);
      problem = `a space before # starts a comment${note ? `; write ${note[1]}#${note[2]}` : ""}.`;
    } else problem = "a [ or { before this place is not closed.";
  }
  return ` at line ${line}, column ${col}: ${problem}`;
}

export function parseSidSource(input: string | object, options: SidSourceReadOptions = {}): ParsedSidSource {
  features = {};
  features19 = {};
  gridTimes = new WeakMap();
  frameChecks = new Map();
  tableLookup = undefined;
  let obj: any;
  if (typeof input === "string") {
    try {
      obj = yamlParse(input);
    } catch (error) {
      throw new SidSourceValidationError("$", `YAML/JSON could not be parsed${syntaxProblem(input, error)}`);
    }
  } else {
    obj = input;
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    throw new SidSourceValidationError("$", "expected a mapping with voices and timeline");
  }

  // The language version comes first, so that a score of a retired version gets the retirement message and not the
  // error of the first construct this release reads differently.
  checkVersion(obj);
  obj = normalizeScoreVersion(obj);

  // Asset libraries: replace `imports` by the library items the score uses, then parse the result.
  let libraries: SidSourceUsedLibrary[] | undefined;
  if (obj.library !== undefined) {
    throw new SidSourceValidationError("$.library", "this file is a library (it has no voices or timeline); import it from a score with imports instead of compiling it");
  }
  if (obj.imports !== undefined) {
    if (!options.imports) throw new SidSourceValidationError("$.imports", "this score imports libraries, which needs a library resolver; the sidsource command provides one, and library users pass imports in the read options");
    const resolved = options.imports(obj as Record<string, unknown>);
    obj = resolved.score;
    if (resolved.libraries.length) libraries = resolved.libraries;
  }
  const declared = declaredVersion(obj);
  if (declared !== "1.9") check19Syntax(obj, declared);
  currentVersion = declared;
  if (declared !== "1.7") {
    if (typeof obj.swing_unit === "string" && obj.swing_unit.includes("/")) {
      obj = { ...obj, swing_unit: requireBeats(obj.swing_unit, "$.swing_unit", { min: 1 / 64, max: 1 }) };
    }
    obj = expandScore(obj, declared === "1.9");
  } else {
    const newer = find18Construct(obj);
    if (newer) throw new SidSourceValidationError(newer.path, `${newer.what} need sidsource: 1.8; change the version in the first line`);
  }
  checkKeys(obj, TOP_LEVEL_KEYS, "$");
  const header = obj as Record<string, unknown>;
  const headerPath = "$";

  const title = header.title === undefined ? "Untitled" : requireText(header.title, `${headerPath}.title`);
  const author = header.author === undefined ? undefined : requireText(header.author, `${headerPath}.author`);
  if (header.copyright !== undefined) since19("$.copyright");
  const copyright = header.copyright === undefined ? undefined : requireText(header.copyright, "$.copyright");
  const gridForm = isGridForm(header.tempo);
  const tempoNumber = gridForm ? 0 : parseTempo(header.tempo, `${headerPath}.tempo`);
  const mode = parseMode(header.mode, `${headerPath}.mode`);
  gridFps = VIDEO_FPS[mode];
  const tempoGrid = gridForm ? parseTempoGrid(header.tempo as Record<string, unknown>, "$.tempo") : undefined;
  const tempo = tempoGrid ? gridBpm(tempoGrid, "$.tempo") : tempoNumber;
  const global_fx = parseGlobalFx(header.global_fx, `${headerPath}.global_fx`);
  const meterSig = obj.meter !== undefined ? parseMeter(obj.meter, "$.meter") : undefined;
  const meter = meterSig ? meterSig.beats : obj.meter === undefined ? 4 : requireNumber(obj.meter, "$.meter", { min: 3, max: 4, integer: true });
  const kit = obj.kit === undefined ? undefined : normalizeKit(obj.kit, "$.kit");

  if (!Array.isArray(obj.voices) || (obj.voices.length === 0 && obj.samples === undefined && obj.sampler === undefined)) {
    throw new SidSourceValidationError("$.voices", "missing voices (expected a list of 1 to 30 voices)");
  }
  const sids = normalizeSids(obj.sids);
  const layout = !Array.isArray(obj.sids) ? obj.sids?.layout as SidLayout | undefined : undefined;
  const capacity = sids.length * 3;
  if (obj.voices.filter((v: any) => v?.digi === undefined && v?.sampler === undefined).length > capacity) {
    throw new SidSourceValidationError("$.voices", `the SID${sids.length > 1 ? " map" : ""} has ${capacity} voices; ${obj.voices.length} were given`);
  }
  if (obj.tables !== undefined) useFeature("tables", "$.tables");
  const tables = obj.tables === undefined ? undefined : parseTables(obj.tables);
  const instruments = normalizeInstruments(obj.instruments, "$.instruments");
  checkTableReferences(instruments, tables);
  const voiceSlots = new Map<number, number>();
  const occupied = new Set<number>();
  const digiVoices: NonNullable<ParsedSidSource["digiVoices"]> = [];
  const samplerVoices: SamplerVoiceDecl[] = [];
  const voices: SidSourceVoice[] = obj.voices.flatMap((raw: unknown, i: number) => {
    const path = `$.voices[${i}]`;
    if (!isPlainObject(raw)) throw new SidSourceValidationError(path, "expected a voice mapping");
    if (raw.sampler !== undefined) {
      samplerVoices.push(parseSamplerVoice(raw, path, samplerVoices, kit));
      return [];
    }
    if (raw.digi !== undefined) {
      checkKeys(raw, new Set(["id", "digi", "patterns"]), path);
      const id = scalarText(raw.id, path + ".id");
      const chip = sids.findIndex((sid) => sid.id === scalarText(raw.digi, path + ".digi"));
      if (!/^d[1-9][0-9]*$/.test(id) || digiVoices.some((v) => v.id === id) || chip < 0 || !isPlainObject(raw.patterns)) {
        throw new SidSourceValidationError(path, "need a unique digi ID, a mapped SID and patterns");
      }
      const patterns = Object.fromEntries(Object.entries(raw.patterns).map(([name, pattern]) => [
        name, validatePattern(pattern, `${path}.patterns.${name}`, undefined, kit),
      ]));
      digiVoices.push({ id, chip, patterns });
      return [];
    }
    checkKeys(raw, VOICE_KEYS, path);
    let slot: number | undefined;
    if (raw.sid !== undefined || raw.channel !== undefined) {
      const sidId = scalarText(raw.sid, path + ".sid");
      const chip = sids.findIndex((sid) => sid.id === sidId);
      if ((typeof raw.sid !== "string" && !Number.isSafeInteger(raw.sid)) || chip < 0) throw new SidSourceValidationError(`${path}.sid`, "references an unknown SID");
      slot = chip * 3 + requireNumber(raw.channel, `${path}.channel`, { min: 1, max: 3, integer: true }) - 1;
    }
    const id = raw.id === undefined && slot !== undefined ? slot + 1
      : requireNumber(raw.id, `${path}.id`, { min: 1, max: 30, integer: true });
    slot ??= id - 1;
    if (slot >= capacity) throw new SidSourceValidationError(`${path}.id`, `voice ${id} requires SID ${Math.ceil(id / 3)}, which is outside the SID map`);
    if (voiceSlots.has(id)) throw new SidSourceValidationError(`${path}.id`, `voice id ${id} is declared more than once`);
    if (occupied.has(slot)) throw new SidSourceValidationError(path, "the SID channel is assigned to more than one voice");
    voiceSlots.set(id, slot);
    occupied.add(slot);
    const voice = normalizeVoice(raw, path, id, undefined, kit);
    for (const [name, at] of [[voice.instrument, `${path}.instrument`], [voice.follow?.instrument, `${path}.follow.instrument`]] as const) {
      if (name && !name.startsWith("lib:") && !hasOwn(instruments, name)) {
        throw new SidSourceValidationError(at, `instrument ${describeValue(name)} is not defined`);
      }
    }
    return [voice];
  });

  if (digiVoices.length && obj.samples === undefined) throw new SidSourceValidationError("$.samples", "digi voices need samples.defs for the samples their kits name");
  if (samplerVoices.length && obj.sampler === undefined) throw new SidSourceValidationError("$.sampler", "sampler voices need a sampler block with the definitions their instruments name");
  if (samplerVoices.length && obj.tracks !== undefined) throw new SidSourceValidationError("$.tracks", "sampler voices are not available with tracks; use sections and a timeline");
  // Sampler voices are layers like digi voices; the lists differ only for documents with sampler voices.
  const layerVoices = samplerVoices.length ? [...digiVoices, ...samplerVoices.map((v) => ({ id: v.id, chip: -1, patterns: v.patterns }))] : digiVoices;
  const songMetre = meterSig ?? meterOf(meter);
  let songs: ParsedSong[] | undefined;
  let timeline: SidSourceTimelineSection[];
  let tracks: Record<string, SidSourceTrack> | undefined;
  if (obj.tracks !== undefined) {
    useFeature("tracks", "$.tracks");
    // Tracks replace the timeline as songs do, so they exclude everything that describes a timeline.
    for (const key of ["timeline", "sections", "loop_to", "end", "length_bars", "songs"]) {
      if (obj[key] !== undefined) {
        throw new SidSourceValidationError(`$.${key}`, key === "songs" ? "tracks and songs exclude each other; give each song its own tracks" : `tracks and ${key} exclude each other`);
      }
    }
    tracks = parseTracks(obj.tracks, "$.tracks", voices, digiVoices, tempoGrid ? { grid: tempoGrid, path: "$.tempo" } : undefined);
    checkSectionBarLines([], voices, digiVoices, songMetre);
    timeline = [];
  } else if (obj.songs !== undefined) {
    for (const key of ["timeline", "loop_to", "end", "length_bars"]) {
      if (header[key] !== undefined) {
        throw new SidSourceValidationError(`${headerPath}.${key}`, key === "timeline"
          ? "a document with songs has no top-level timeline; every song has its own timeline"
          : `a document with songs has no top-level ${key}; use ${key === "loop_to" ? "the loop field of a song" : key === "end" ? "loop: false and a closing bar of rests in a song" : "the bars of a song"}`);
      }
    }
    if (isPlainObject(obj.samples) && (obj.samples.voices !== undefined || obj.samples.triggers !== undefined)) {
      throw new SidSourceValidationError("$.samples", "samples.voices and samples.triggers are positioned on one timeline; with songs, play samples from digi voices instead");
    }
    songs = parseSongs(obj.songs, obj.sections, voices, layerVoices, sids, meter, tempo, obj.speed, tempoGrid);
    checkSectionBarLines(songs.map((song, k) => ({ timeline: song.timeline, path: `$.songs[${k}].timeline` })), voices, layerVoices, songMetre);
    timeline = songs[0]!.timeline;
  } else {
    if (!Array.isArray(obj.timeline) || obj.timeline.length === 0) {
      throw new SidSourceValidationError("$.timeline", "missing timeline (expected a list of sections)");
    }
    if (obj.timeline.length > MAX_SIDSOURCE_BARS) {
      throw new SidSourceValidationError("$.timeline", `at most ${MAX_SIDSOURCE_BARS} sections can fit in the bar limit`);
    }
    timeline = normalizeForm(obj.timeline, obj.sections, voices, layerVoices, sids, meter);
    checkSectionBarLines([{ timeline, path: "$.timeline" }], voices, layerVoices, songMetre);
    if (tempoGrid) checkInheritedGrid(timeline, tempoGrid, "$.tempo", voices, layerVoices);
  }
  if (obj.swing !== undefined && features.tempoGrid !== undefined) throw new SidSourceValidationError("$.swing", "tempo.frames and swing exclude each other");
  if (Number(obj.loop_to !== undefined) + Number(obj.end !== undefined) + Number(obj.length_bars !== undefined) > 1) {
    throw new SidSourceValidationError("$.timeline", "loop_to, end and length_bars are mutually exclusive");
  }
  let loopTo: number | undefined;
  if (obj.loop_to !== undefined) {
    const target = obj.loop_to;
    const named = typeof target === "string" ? timeline.findIndex((s: SidSourceTimelineSection) => s.section === target) : -1;
    if (named >= 0) loopTo = named;
    else if (typeof target === "string" && !/^\s*\d+\s*$/.test(target)) throw new SidSourceValidationError("$.loop_to", "unknown timeline section");
    else loopTo = requireNumber(target, "$.loop_to", { min: 1, max: timeline.length, integer: true }) - 1;
  }
  if (songs) loopTo = songs[0]!.loopTo;
  const endDef = obj.end === true ? {} : obj.end === undefined ? undefined : requireObject(obj.end, "$.end", ["hold_beats", "release"]);
  if (endDef?.release !== undefined && typeof endDef.release !== "boolean") throw new SidSourceValidationError("$.end.release", "expected a boolean");
  const end = endDef && { holdBeats: requireBeats(endDef.hold_beats ?? 0, "$.end.hold_beats", { min: 0, max: 64 }), release: endDef.release ?? true };
  const accent = obj.accent === undefined ? undefined : requireNumber(obj.accent, "$.accent", { min: 0, max: 8, integer: true });
  const swing = obj.swing === undefined ? undefined : requireNumber(obj.swing, "$.swing", { min: 0.5, max: 0.75 });
  const swingUnit = obj.swing_unit === undefined ? undefined : requireBeats(obj.swing_unit, "$.swing_unit", { min: 1 / 64, max: 1 });

  const timelineBars = timeline.reduce((sum: number, s: SidSourceTimelineSection) => sum + s.bars, 0);
  if (timelineBars > MAX_SIDSOURCE_BARS) {
    throw new SidSourceValidationError("$.timeline", `the sections add up to ${timelineBars} bars, above the maximum ${MAX_SIDSOURCE_BARS}`);
  }
  let length_bars = timelineBars;
  if (header.length_bars !== undefined) {
    length_bars = requireNumber(header.length_bars, `${headerPath}.length_bars`, { min: 1, max: MAX_SIDSOURCE_BARS, integer: true });
  }

  const samples = normalizeSamples(obj.samples, sids, barStartBeats(timeline, length_bars, meter), digiVoices.length > 0, options, voices.map((voice) => voice.id), mode === "NTSC" ? 1_022_727 : 985_248);
  const song: ParsedSidSource["song"] = { title, tempo: songs ? songs[0]!.tempo : tempo, mode, length_bars, meter, global_fx, ...(meterSig ? { meterSig } : {}) };
  if (author !== undefined) song.author = author;
  if (copyright !== undefined) song.copyright = copyright;
  const speed = songs ? songs[0]!.speed : obj.speed === undefined ? 1 : requireNumber(obj.speed, "$.speed", { min: 1, max: SIDSOURCE_MAX_SPEED, integer: true });
  const callRate = obj.call_rate === undefined ? undefined : requireNumber(obj.call_rate, "$.call_rate", { min: 16, max: SIDSOURCE_MAX_CALL_RATE });
  if (callRate !== undefined && songs) throw new SidSourceValidationError("$.call_rate", "call_rate cannot be combined with songs");
  const callSpacing = parseCallSpacing(obj.call_spacing, callRate);
  if (obj.cpu !== undefined && obj.cpu !== "turbo") throw new SidSourceValidationError("$.cpu", "expected turbo");
  const version = declared;
  let sampler: SamplerConfig | undefined;
  if (obj.sampler !== undefined) {
    sampler = parseSamplerBlock(obj.sampler, options);
    sampler.voices = samplerVoices;
    const owners = new Map<number, string>();
    samplerVoices.forEach((voice) => voice.pool.forEach((hw) => {
      const other = owners.get(hw);
      if (other) throw new SidSourceValidationError(`$.voices[${obj.voices.findIndex((v: any) => v?.id === voice.id)}].sampler`, `sampler voice ${hw} is already owned by ${other}; each hardware voice belongs to one sampler voice`);
      owners.set(hw, voice.id);
    }));
    checkSamplerBank(sampler);
  }
  const player = obj.player === undefined ? undefined : parsePlayer(obj.player, Array.isArray(obj.sids) ? obj.sids.length : 1);
  const tuning = obj.tuning === undefined ? undefined : parseTuning(obj.tuning);
  for (const [chip, sid] of sids.entries()) {
    const owner = sid.filter?.owner;
    if (owner === undefined) continue;
    const slot = voiceSlots.get(owner);
    if (slot === undefined || Math.floor(slot / 3) !== chip) throw new SidSourceValidationError(layout ? `$.sids.overrides.${sid.id}.filter.owner` : `$.sids[${chip}].filter.owner`, "must name a declared voice of this SID");
    sid.filter!.route ??= [slot % 3 + 1];
  }
  const effects = obj.effects === undefined ? undefined : parseEffects(obj.effects);
  rejectReserved(obj.global_table !== undefined && songs !== undefined, "global_table with songs", "$.global_table");
  const globalTable = obj.global_table === undefined ? undefined : parseGlobalTable(obj.global_table, currentVersion !== "1.7");
  if (player?.fastIrq && (!callRate || callRate < 200 || callSpacing || songs || samples || sampler || obj.cpu)) {
    throw new SidSourceValidationError("$.player.fast_irq", "needs regular call_rate of at least 200 Hz on the stock player without samples");
  }
  if (player?.rasterLine !== undefined && (song.mode !== "PAL" || speed !== 1 || callRate !== undefined || songs || sampler || obj.cpu || sids.length > 3)) {
    throw new SidSourceValidationError("$.player.raster_line", "needs a PAL score for one to three SIDs, speed 1 and the stock player clock");
  }
  if (player?.steadyWrites && samples) throw new SidSourceValidationError("$.player.steady_writes", "steady_writes cannot be combined with samples, whose interrupt writes the same registers");
  if (globalTable && sids.some((sid) => sid.globalTable)) throw new SidSourceValidationError("$.global_table", "choose the global_table of the score or the ones of its sids");
  if (globalTable && sids.length > 1) throw new SidSourceValidationError("$.global_table", `global_table supports one SID${currentVersion !== "1.7" ? "; give each entry of sids its own global_table" : ""}`);
  for (const [table, path] of [[globalTable, "$.global_table"], ...sids.map((sid, i) => [sid.globalTable, `$.sids[${i}].global_table`])] as Array<[GlobalTable | undefined, string]>) {
    if (!table) continue;
    if (songs) throw new SidSourceValidationError(path, "global_table cannot be combined with songs");
    if (effects?.length) throw new SidSourceValidationError(path, "global_table cannot be combined with effects");
    // The digi interrupt writes $D418 with the filter mode of the player, which a table sets since 1.8.
    if (currentVersion === "1.7" && samples && !samples.oscillator && table.registers.includes(0x18)) throw new SidSourceValidationError(path, "a table that sets d418 cannot be combined with samples, which also write that register");
    if (table.registers.includes(0x18) && player?.softStart !== false) throw new SidSourceValidationError(path, "a table that sets d418 needs player.soft_start: false, because the volume ramp also writes that register");
  }
  const result: ParsedSidSource = { version, ...(callSpacing ? { callSpacing } : {}), ...(sampler ? { sampler } : {}), ...(player ? { player } : {}), ...(tuning ? { tuning } : {}), ...(globalTable ? { globalTable } : {}), song, voices, timeline, instruments, speed, ...(callRate === undefined ? {} : { callRate }), sids, samples, voiceSlots, cpu: obj.cpu,
    accent, swing, swingUnit, loopTo, end, layout, digiVoices, ...(effects?.length ? { effects } : {}), ...(songs ? { songs, definedSections: isPlainObject(obj.sections) ? Object.keys(obj.sections) : [] } : {}), ...(libraries ? { libraries } : {}),
    ...(Object.keys(features19).length ? { features19 } : {}), ...(Object.keys(features).length ? { features16: { ...features } } : {}), ...(tables ? { tables } : {}), ...(tempoGrid ? { tempoGrid } : {}), ...(tracks ? { tracks } : {}) };
  if (version === "1.9") {
    const checked = new Map<object, Set<number>>();
    const checkTimes = (owner: object | undefined, rate: number): void => {
      const fields = owner && frameChecks.get(owner);
      if (!fields || checked.get(owner!)?.has(rate)) return;
      for (const { time, path, period } of fields) {
        const calls = frameTimeCalls(time, rate, path);
        if (period && calls % 2 !== 0) throw new SidSourceValidationError(path, `period ${time.text} is ${calls} player calls; a swing needs an even number`);
      }
      const rates = checked.get(owner!) ?? new Set<number>();
      rates.add(rate);
      checked.set(owner!, rates);
    };
    validateScore19(result, checkGrid19, checkTimes, tableLookup);
    for (const owner of frameChecks.keys()) if (!checked.has(owner)) checkTimes(owner, speed);
  }
  return result;
}

// data/ultimate/multisid.md, Owner configurations.
const ULTISID8 = [0xd400, 0xd480, 0xd500, 0xd580, 0xd420, 0xd4a0, 0xd520, 0xd5a0];
const SID_LAYOUTS: Record<SidLayout, number[]> = {
  ultisid8: ULTISID8,
  "ultisid8+socket1": [...ULTISID8, 0xd440],
  "ultisid8+sockets": [...ULTISID8, 0xd440, 0xd460],
};

function normalizeSids(raw: unknown): SidMapEntry[] {
  if (raw === undefined) return [{ id: "sid1", address: 0xd400, volume: 15 }];
  if (!Array.isArray(raw)) {
    const value = requireObject(raw, "$.sids", ["layout", "overrides", ...["pan"]]);
    if (typeof value.layout !== "string" || !Object.prototype.hasOwnProperty.call(SID_LAYOUTS, value.layout)) {
      throw new SidSourceValidationError("$.sids.layout", "expected ultisid8, ultisid8+socket1 or ultisid8+sockets");
    }
    if (value.pan !== undefined && !["wide", "narrow"].includes(value.pan)) throw new SidSourceValidationError("$.sids.pan", "use wide or narrow");
    const spread = value.pan === "wide" ? 5 : 3;
    const entries: SidMapEntry[] = SID_LAYOUTS[value.layout as SidLayout].map((address, i) => ({
      id: `sid${i + 1}`, address, volume: 15,
      ...(value.pan ? { pan: i < 4 ? `Left ${spread}` : i < 8 ? `Right ${spread}` : "Center" } : {}),
    }));
    if (value.overrides === undefined) return entries;
    if (!isPlainObject(value.overrides)) throw new SidSourceValidationError("$.sids.overrides", "expected a mapping of layout SID IDs");
    checkKeys(value.overrides, new Set(entries.map(({ id }) => id)), "$.sids.overrides");
    return entries.map((entry) => {
      const path = `$.sids.overrides.${entry.id}`;
      if (value.overrides[entry.id] === undefined) return entry;
      const override = requireObject(value.overrides[entry.id], path, ["volume", "pan", ...["model", "filter"]]);
      if (override.model !== undefined && !["6581", "8580"].includes(override.model)) throw new SidSourceValidationError(path + ".model", "use 6581 or 8580");
      const mix = parseSidMix(override, path);
      return { ...entry, ...mix, pan: mix.pan ?? entry.pan, model: override.model, ...(override.filter === undefined ? {} : { filter: parseSidFilter(override.filter, path + ".filter") }) };
    });
  }
  if (raw.length < 1 || raw.length > 10) throw new SidSourceValidationError("$.sids", "expected 1..10 SIDs");
  const addresses = new Set<number>();
  const ids = new Set<string>();
  return raw.map((entry, i) => {
    const path = `$.sids[${i}]`;
    const sid = requireObject(entry, path, ["id", "address", "model", "volume", "filter", "pan", ...(currentVersion !== "1.7" ? ["global_table"] : [])]);
    const id = typeof sid.id === "number" && Number.isSafeInteger(sid.id) ? String(sid.id) : sid.id;
    if (typeof id !== "string" || !id.trim()) throw new SidSourceValidationError(`${path}.id`, "expected a non-empty string or integer SID identifier");
    if (ids.has(id)) throw new SidSourceValidationError(`${path}.id`, "SID id is duplicated");
    ids.add(id);
    if (typeof sid.address !== "string" || !(currentVersion !== "1.7" ? /^\$D[4-7EF][02468ACE]0$/i : /^\$D[4-7][02468ACE]0$/i).test(sid.address)) {
      throw new SidSourceValidationError(`${path}.address`, currentVersion !== "1.7" ? "use a SID address in $D400..$D7E0 or $DE00..$DFE0 on $20 steps"
        : "use a SID address in $D400..$D7E0 on $20 steps; $DE00..$DFFF is unavailable");
    }
    const address = Number.parseInt(sid.address.slice(1), 16);
    if (addresses.has(address)) throw new SidSourceValidationError(`${path}.address`, "SID address is duplicated");
    addresses.add(address);
    if (sid.model !== undefined && sid.model !== "6581" && sid.model !== "8580") {
      throw new SidSourceValidationError(`${path}.model`, 'expected "6581" or "8580"');
    }
    const filter = sid.filter === undefined ? undefined : parseSidFilter(sid.filter, path + ".filter");
    return { id, address, model: sid.model, filter, ...parseSidMix(sid, path), ...(sid.global_table === undefined ? {} : { globalTable: parseGlobalTable(sid.global_table, true, `${path}.global_table`) }) };
  });
}

function parseSidFilter(raw: unknown, path: string): SidFilter {
  if (!isPlainObject(raw)) throw new SidSourceValidationError(path, "expected a mapping");
  if (raw.cutoff_base !== undefined) return { filter_env: parseFilterEnv(raw, path) };
  checkKeys(raw, new Set(["filter_env", "filter_mod", ...["owner", "route"]]), path);
  return {
    filter_env: raw.filter_env === undefined ? undefined : parseFilterEnv(raw.filter_env, path + ".filter_env"),
    filter_mod: raw.filter_mod === undefined ? undefined : parseFilterMod(raw.filter_mod, path + ".filter_mod"),
    owner: raw.owner === undefined ? undefined : requireNumber(scalarText(raw.owner, path + ".owner").replace(/^v/i, ""), path + ".owner", { min: 1, max: 30, integer: true }),
    route: raw.route === undefined ? undefined : normalizeRoute(raw.route, path + ".route"),
  };
}

function normalizeRoute(raw: unknown, path: string): number[] {
  if (!Array.isArray(raw) || new Set(raw).size !== raw.length) throw new SidSourceValidationError(path, "expected distinct local channel numbers");
  return raw.map((n) => requireNumber(n, path, { min: 1, max: 3, integer: true }));
}

function parseSidMix(sid: Record<string, unknown>, path: string): { volume: number; pan?: string } {
  const volume = sid.volume === undefined ? 15 : requireNumber(sid.volume, `${path}.volume`, { min: 0, max: 15, integer: true });
  const pan = sid.pan;
  if (pan !== undefined && (typeof pan !== "string" || !/^(?:Center|(?:Left|Right) [1-5])$/.test(pan))) {
    throw new SidSourceValidationError(`${path}.pan`, "use Center, Left 1 through Left 5, or Right 1 through Right 5");
  }
  return { volume, pan };
}

function normalizeSamples(raw: unknown, sids: SidMapEntry[], starts: number[], digiLayers = false, readOptions: SidSourceReadOptions = {}, musicVoices: number[] = [], clock = 985_248): SidSourceSampleSchedule | undefined {
  const bars = starts.length - 1;
  const totalBeats = starts[bars]!;
  if (raw === undefined) return;
  const path = "$.samples";
  const root = requireObject(raw, path, ["rate", "defs", "voices", "triggers", "method", "on_voice", "bits"]);
  const fast = root.method === "volume_fast";
  let rate = requireNumber(root.rate, path + ".rate", { min: 16, max: fast ? FAST_VOLUME_MAX_RATE : 8000, integer: true });
  if (root.method !== undefined && root.method !== "volume" && root.method !== "oscillator" && !fast) throw new SidSourceValidationError(path + ".method", "expected volume, volume_fast or oscillator");
  let oscillator: OscillatorDigi | undefined;
  if (root.method === "oscillator") {
    const id = requireNumber(root.on_voice ?? 3, path + ".on_voice", { min: 1, max: sids.length * 3, integer: true });
    if (rate < 2000) throw new SidSourceValidationError(path + ".rate", "the oscillator method needs a rate of 2000..8000");
    // The period is a whole number of cycles; the samples are rendered at the rate that results.
    const bits = root.bits === undefined ? 8 : requireNumber(root.bits, path + ".bits", { min: 4, max: 8, integer: true });
    if (bits !== 4 && bits !== 8) throw new SidSourceValidationError(path + ".bits", "expected 4 or 8");
    const packed = bits === 4;
    const period = oscillatorPeriod(clock, rate, packed);
    oscillator = { chip: Math.floor((id - 1) / 3), channel: (id - 1) % 3, period, ...(musicVoices.includes(id) ? { shared: true } : {}), ...(packed ? { packed } : {}) };
    validateOscillatorRate(oscillator, clock, rate);
    rate = clock / period;
  } else if (root.on_voice !== undefined) throw new SidSourceValidationError(path + ".on_voice", "on_voice belongs to method: oscillator");
  else if (root.bits !== undefined) throw new SidSourceValidationError(path + ".bits", "bits belongs to method: oscillator");
  /** Bytes of a sample in memory. */
  const stored = (sample: RenderedSample): number => oscillator?.packed ? packedBytes(sample.sampleCount) : sample.data.length;
  const sources = new Map<string, unknown>();
  const defs = new Map<string, RenderedSample>();
  let totalBytes = 0;
  const add = (name: string, value: unknown, sourcePath: string) => {
    try {
      sources.set(name, value);
      const sample = oscillator ? renderOscillatorSample(value, rate, oscillator.period, 0, readOptions) : renderSample(value, rate, readOptions, fast ? FAST_VOLUME_MAX_RATE : undefined);
      totalBytes += stored(sample);
      if (totalBytes > 0xc800) {
        throw new Error(`Sample data needs ${totalBytes} bytes and cannot fit below $D000. Use a lower rate or shorter samples`);
      }
      defs.set(name, sample);
    } catch (error) {
      throw new SidSourceValidationError(sourcePath, error instanceof Error ? error.message : String(error));
    }
  };
  if (root.defs !== undefined) {
    if (!isPlainObject(root.defs)) throw new SidSourceValidationError(path + ".defs", "expected a mapping");
    const entries = Object.entries(root.defs), shared: Array<[string, unknown, string]> = [], segmented: Array<[string, unknown, string]> = [];
    if (entries.length > 255) throw new SidSourceValidationError(path + ".defs", "expected at most 255 definitions");
    for (const [name, value] of entries) {
      const sourcePath = path + ".defs." + name;
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(name)) throw new SidSourceValidationError(sourcePath, "invalid sample name");
      if (isPlainObject(value) && value.of !== undefined && currentVersion !== "1.7") shared.push([name, value, sourcePath]);
      else if (isPlainObject(value) && value.segments !== undefined && currentVersion !== "1.7") segmented.push([name, value, sourcePath]);
      else add(name, value, sourcePath);
    }
    for (const [name, value, sourcePath] of shared) {
      const { of, skip } = requireObject(value, sourcePath, ["of", "skip"]), source = typeof of === "string" ? defs.get(of) : undefined;
      if (!fast) throw new SidSourceValidationError(`${sourcePath}.of`, "of needs samples.method: volume_fast; use slice, or start_ms and end_ms, with the other methods");
      if (!source || source.of) throw new SidSourceValidationError(`${sourcePath}.of`, "expected the name of a sample definition that has its own source");
      if (source.loop) throw new SidSourceValidationError(`${sourcePath}.of`, "a looping sample cannot be shared");
      const from = requireNumber(skip, `${sourcePath}.skip`, { min: 2, max: Math.max(2, source.sampleCount - 2), integer: true });
      if (from % 2) throw new SidSourceValidationError(`${sourcePath}.skip`, "expected an even number of samples, because a byte holds two");
      const data = source.data.subarray(from / 2), sampleCount = source.sampleCount - from;
      defs.set(name, { data, sampleCount, loop: false, of: { name: of as string, skip: from }, stats: { ...source.stats, bytes: 0, duration: sampleCount / rate } });
    }
    for (const [name, value, sourcePath] of segmented) {
      if (!fast && !oscillator) throw new SidSourceValidationError(`${sourcePath}.segments`, "segments needs volume_fast or oscillator");
      const { segments, loop } = requireObject(value, sourcePath, ["segments", "loop"]);
      if (!Array.isArray(segments) || segments.length < 2 || segments.length > 255) {
        throw new SidSourceValidationError(`${sourcePath}.segments`, "expected 2..255 sample names");
      }
      const pieces = segments.map((part: unknown, index: number) => {
        const sample = typeof part === "string" ? defs.get(part) : undefined;
        if (!sample || sample.segments || sample.loop || !sample.sampleCount || (!oscillator && sample.sampleCount % 2)) {
          throw new SidSourceValidationError(`${sourcePath}.segments[${index}]`, oscillator ? "expected a nonempty one-shot sample with its own data" : "expected an even-length nonempty one-shot sample with its own data or a slice");
        }
        return sample;
      });
      if (loop !== undefined && typeof loop !== "boolean") throw new SidSourceValidationError(`${sourcePath}.loop`, "expected true or false");
      const sampleCount = pieces.reduce((sum, part) => sum + part.sampleCount, 0);
      const peak = pieces.reduce((max, part) => Math.max(max, part.stats.peak), 0);
      const rms = Math.sqrt(pieces.reduce((sum, part) => sum + part.sampleCount * part.stats.rms ** 2, 0) / sampleCount);
      defs.set(name, { data: new Uint8Array(0), sampleCount, loop: loop === true, segments: segments as string[],
        stats: { source: "segments", rate, duration: sampleCount / rate, bytes: 0, peak, rms, snrDb: null } });
    }
  }

  const triggers: SampleTrigger[] = [];
  const occupied = new Set<string>();
  // Bars follow the metre of each section; beats within a bar are quarter notes.
  const songBeat = (bar: unknown, beat: unknown, here: string) => {
    const index = requireNumber(bar, here + ".bar", { min: 1, max: bars, integer: true }) - 1;
    return starts[index]! + requireBeats(beat ?? 1, here + ".beat", { min: 1, max: starts[index + 1]! - starts[index]! + 1 - 1e-9 }) - 1;
  };
  for (const list of ["voices", "triggers"] as const) {
    if (root[list] === undefined) continue;
    const entries = root[list];
    if (!Array.isArray(entries) || entries.length > 255) {
      throw new SidSourceValidationError(path + "." + list, "expected at most 255 sample entries");
    }
    entries.forEach((raw: unknown, i: number) => {
      const here = `${path}.${list}[${i}]`;
      const item = requireObject(raw, here, [...SAMPLE_SOURCE_KEYS, "sid", "sample", "at", "bar", "beat", "at_beat", "pattern", "pitch", "length_beats", ...(currentVersion !== "1.7" && list === "triggers" ? ["offset_ms", "offset_cycles"] : [])]);
      const chip = item.sid === undefined ? 0 : sids.findIndex((sid) => sid.id === scalarText(item.sid, here + ".sid"));
      if (chip < 0 || (item.sid !== undefined && typeof item.sid !== "string" && !Number.isSafeInteger(item.sid))) {
        throw new SidSourceValidationError(here + ".sid", "references an unknown SID");
      }
      const pitch = requireNumber(item.pitch ?? 0, here + ".pitch", { min: -48, max: 48 });
      const lengthBeats = item.length_beats === undefined ? undefined :
        requireBeats(item.length_beats, here + ".length_beats", { min: 0.001, max: totalBeats });
      if (item.offset_ms !== undefined && item.offset_cycles !== undefined) {
        throw new SidSourceValidationError(here, "choose either offset_ms or offset_cycles");
      }
      const ms = item.offset_ms === undefined ? 0 : requireNumber(item.offset_ms, here + ".offset_ms", { min: 0, max: 63 });
      const cycles = item.offset_cycles === undefined ? 0 : requireNumber(item.offset_cycles, here + ".offset_cycles", { min: 0, max: 63_000, integer: true });
      const offset = ms > 0 ? { ms } : cycles > 0 ? { cycles } : undefined;
      if (offset && !fast && !oscillator) throw new SidSourceValidationError(here, "sample offsets need volume_fast or oscillator");
      if (offset && lengthBeats !== undefined) throw new SidSourceValidationError(here, "sample offsets need a one-shot sample");
      const inline = Object.fromEntries(SAMPLE_SOURCE_KEYS.filter((key) => item[key] !== undefined).map((key) => [key, item[key]]));
      let sample = item.sample;
      if (Object.keys(inline).length) {
        if (sample !== undefined || item.pattern !== undefined) throw new SidSourceValidationError(here, "use a named sample or an inline source");
        sample = `${list}[${i}]`;
        add(sample as string, inline, here);
      }
      const schedule = (name: unknown, when: Pick<SampleTrigger, "at" | "beat">, triggerPath: string) => {
        if (typeof name !== "string" || !defs.has(name)) {
          throw new SidSourceValidationError(triggerPath, `sample ${describeValue(name)} is not defined`);
        }
        if (defs.get(name)!.loop !== (lengthBeats !== undefined)) {
          throw new SidSourceValidationError(triggerPath, "a looping sample requires length_beats and a one-shot sample cannot use it");
        }
        if (oscillator) {
          if (item.sid !== undefined && chip !== oscillator.chip) throw new SidSourceValidationError(here + ".sid", "on_voice already names the SID");
          // The timer runs at one speed, so a pitched trigger plays a copy resampled to its pitch.
          let played = name;
          if (pitch !== 0) {
            if (defs.get(name)!.segments) throw new SidSourceValidationError(triggerPath, "a segmented oscillator sample cannot be pitched");
            played = `${name}<${pitch > 0 ? "+" : ""}${pitch}>`;
            if (!defs.has(played)) {
              const sample = renderOscillatorSample(sources.get(name), rate, oscillator.period, pitch, readOptions);
              totalBytes += stored(sample);
              if (totalBytes > 0xc800) throw new SidSourceValidationError(triggerPath, `the sample data with its pitched copies needs ${totalBytes} bytes and cannot fit below $D000`);
              defs.set(played, sample);
            }
          }
          triggers.push({ chip: oscillator.chip, name: played, pitch: 0, lengthBeats, offset, path: triggerPath, ...when });
          return;
        }
        if (triggers.length >= 20_000) throw new SidSourceValidationError(path, "at most 20000 sample triggers are supported");
        const key = when.at === undefined ? `${chip}:beat:${when.beat}` : `${chip}:call:${when.at}`;
        if (occupied.has(key)) throw new SidSourceValidationError(triggerPath, "this SID already has a sample scheduled at this position");
        occupied.add(key);
        triggers.push({ chip, name, pitch, lengthBeats, offset, path: triggerPath, ...when });
      };
      const kinds = [item.at, item.bar, item.at_beat, item.pattern].filter((x) => x !== undefined).length;
      if (kinds !== 1 || (item.beat !== undefined && item.bar === undefined)) {
        throw new SidSourceValidationError(here, "provide exactly one schedule: at, bar and beat, at_beat, or pattern");
      }
      if (item.pattern !== undefined) {
        if (sample !== undefined) throw new SidSourceValidationError(here, "a pattern uses its map to select samples");
        const pat = requireObject(item.pattern, here + ".pattern", ["steps", "map", "from_bar", "to_bar", "every"]);
        if (typeof pat.steps !== "string" || !/^[A-Za-z0-9.]{1,256}$/.test(pat.steps) || !isPlainObject(pat.map)) {
          throw new SidSourceValidationError(here + ".pattern", "provide up to 256 steps (letters, digits, dots) and a sample map");
        }
        const from = requireNumber(pat.from_bar ?? 1, here + ".pattern.from_bar", { min: 1, max: bars, integer: true });
        const to = requireNumber(pat.to_bar ?? bars, here + ".pattern.to_bar", { min: from, max: bars, integer: true });
        const every = requireNumber(pat.every ?? 1, here + ".pattern.every", { min: 1, max: bars, integer: true });
        const steps = Array.from(pat.steps);
        const map = pat.map;
        for (let bar = from; bar <= to; bar += every) steps.forEach((step, j) => {
          if (step !== ".") schedule(Object.prototype.hasOwnProperty.call(map, step) ? map[step] : undefined,
            { beat: starts[bar - 1]! + j * (starts[bar]! - starts[bar - 1]!) / steps.length }, `${here}.pattern (bar ${bar}, step ${j + 1})`);
        });
      } else if (item.bar !== undefined) {
        schedule(sample, { beat: songBeat(item.bar, item.beat, here) }, here);
      } else {
        const field = item.at === undefined ? "at_beat" : "at";
        const positions = item[field];
        if (!Array.isArray(positions) || !positions.length || positions.length > 20_000) {
          throw new SidSourceValidationError(here + "." + field, "expected 1..20000 offsets");
        }
        positions.forEach((raw: unknown, j: number) => {
          const positionPath = `${here}.${field}[${j}]`;
          if (field === "at") {
            schedule(sample, { at: requireNumber(raw, positionPath, { min: 0, max: 0xffffff, integer: true }) }, positionPath);
          } else if (isPlainObject(raw)) {
            const pos = requireObject(raw, positionPath, ["bar", "beat"]);
            schedule(sample, { beat: songBeat(pos.bar, pos.beat, positionPath) }, positionPath);
          } else {
            schedule(sample, { beat: requireBeats(raw, positionPath, { min: 0, max: totalBeats }) }, positionPath);
          }
        });
      }
    });
  }
  if (!triggers.length && !digiLayers) throw new SidSourceValidationError(path, "expected at least one sample trigger");
  if (fast) validateFastVolume({ rate, triggers });
  return { rate, defs, triggers, ...(oscillator ? { oscillator } : {}), ...(fast ? { fast } : {}) };
}

function normalizeInstruments(raw: unknown, path: string): Record<string, Record<string, any>> {
  if (raw === undefined) return Object.create(null);
  if (!isPlainObject(raw)) throw new SidSourceValidationError(path, "expected a mapping of instrument names to instruments");
  const result: Record<string, Record<string, any>> = Object.create(null);
  const fields = INSTRUMENT_KEYS;
  for (const [name, value] of Object.entries(raw)) {
    if (!isPlainObject(value)) throw new SidSourceValidationError(`${path}.${name}`, "expected an instrument mapping");
    for (const key of ["keytrack"]) rejectReserved(value[key] !== undefined, key, `${path}.${name}.${key}`);
    checkKeys(value, fields, `${path}.${name}`);
    const inst = { ...(value as Record<string, any>) };
    if (inst.source_note !== undefined && !validTablePitch(inst.source_note)) throw new SidSourceValidationError(path + "." + name + ".source_note", "expected a note or signed semitone offset");
    if (inst.detune !== undefined) inst.detune = requireNumber(inst.detune, `${path}.${name}.detune`, { min: -100, max: 100 });
    if (inst.release_start !== undefined && currentVersion === "1.7") throw new SidSourceValidationError(`${path}.${name}.release_start`, "needs sidsource: 1.8");
    if (inst.release_start !== undefined && inst.release_start !== "at_once" && inst.release_start !== "late") throw new SidSourceValidationError(`${path}.${name}.release_start`, "expected at_once or late");
    if (inst.gate_off !== undefined) inst.gate_off = requireNumber(inst.gate_off, `${path}.${name}.gate_off`, { min: 0, max: 255, integer: true });
    if (inst.legato !== undefined && typeof inst.legato !== "boolean") throw new SidSourceValidationError(`${path}.${name}.legato`, "expected a boolean");
    if (inst.portamento !== undefined) inst.portamento = parsePortamento(inst.portamento, `${path}.${name}.portamento`);
    const ip = `${path}.${name}`;
    if (inst.tables_end !== undefined) {
      inst.tables_end = parseTablesEnd(inst.tables_end, ip + ".tables_end");
      use19("tables_end", ip + ".tables_end");
    }
    if (inst.row_pause !== undefined) {
      inst.row_pause = { pulsetable: parseRowPause(inst.row_pause, ip + ".row_pause", "pulsetable") };
      use19("instrument.row_pause", ip + ".row_pause");
    }
    if (inst.short_step !== undefined) {
      const stepPath = ip + ".short_step";
      if (currentVersion === "1.7") throw new SidSourceValidationError(stepPath, "needs sidsource: 1.8");
      const step = requireObject(inst.short_step, stepPath, ["cycles", "reg", "wave", "pulse_width"]);
      const cycles = requireNumber(step.cycles, stepPath + ".cycles", { min: 32, max: 2500, integer: true });
      if ([step.reg, step.wave, step.pulse_width].filter((value) => value !== undefined).length !== 1) {
        throw new SidSourceValidationError(stepPath, "choose one of reg, wave or pulse_width");
      }
      if (step.wave !== undefined && (typeof step.wave !== "string" || !WAVETABLE_WAVES.has(step.wave))) throw new SidSourceValidationError(stepPath + ".wave", "expected a wavetable waveform");
      inst.short_step = {
        cycles,
        ...(step.reg === undefined ? {} : { reg: requireNumber(step.reg, stepPath + ".reg", { min: 0, max: 65535, integer: true }) }),
        ...(step.wave === undefined ? {} : { wave: step.wave }),
        ...(step.pulse_width === undefined ? {} : { pulse_width: requireNumber(step.pulse_width, stepPath + ".pulse_width", { min: 0, max: 4095, integer: true }) }),
      };
    }
    if (inst.adsr !== undefined) inst.adsr = parseAdsr(inst.adsr, ip + ".adsr");
    if (inst.pulse_width !== undefined) inst.pulse_width = parsePulseWidth(inst.pulse_width, ip + ".pulse_width");
    for (const key of ["waveform", "wave"]) {
      if (inst[key] === undefined) continue;
      const wave = requireText(inst[key], ip + "." + key).toLowerCase();
      if (!WAVEFORMS.has(wave) && !/^(?:tri\+pulse|tri\+saw|saw\+pulse|tri\+saw\+pulse)$/.test(wave)) {
        throw new SidSourceValidationError(ip + "." + key, "unknown instrument waveform");
      }
    }
    for (const flag of ["ring", "sync"]) {
      if (inst[flag] !== undefined && typeof inst[flag] !== "boolean") throw new SidSourceValidationError(ip + "." + flag, "expected a boolean");
    }
    const fx = { ...(inst.vibrato !== undefined ? { vibrato: inst.vibrato } : {}),
      ...(inst.slide !== undefined ? { slide: inst.slide } : {}) };
    validatePatternFx(fx, ip);
    if (inst.vibrato !== undefined) inst.vibrato = fx.vibrato;
    // A table field may be a reference { use, step } to a named table or to another instrument's table.
    for (const kind of TABLE_KINDS) if (isTableRef(inst[kind])) inst[kind] = parseTableRef(inst[kind], `${ip}.${kind}`);
    if (inst.loop !== undefined && (inst.wavetable === undefined || isTableRef(inst.wavetable)) && !Array.isArray(inst.pulsetable) && !Array.isArray(inst.filtertable)) {
      throw new SidSourceValidationError(ip + ".loop", inst.wavetable === undefined ? "needs a wavetable or a step list" : "does not apply to a table reference ({ use, step })");
    }
    if (currentVersion === "1.9" && isPlainObject(inst.wavetable) && inst.wavetable.delay !== undefined) {
      throw new SidSourceValidationError(ip + ".wavetable.delay", "delay is a field of filter tables");
    }
    if (inst.wavetable !== undefined && !Array.isArray(inst.wavetable) && !isTableRef(inst.wavetable)) throw new SidSourceValidationError(`${path}.${name}.wavetable`, "expected a list of steps");
    if (Array.isArray(inst.wavetable)) {
      if (!inst.wavetable.length) throw new SidSourceValidationError(`${path}.${name}.wavetable`, "expected at least one step");
      inst.wavetable = normalizeWaveSteps(inst.wavetable, `${path}.${name}.wavetable`);
      if (inst.loop !== undefined) requireNumber(inst.loop, `${path}.${name}.loop`, { min: 0, max: inst.wavetable.length - 1, integer: true });
    }
    if (inst.hard_restart !== undefined) {
      const hp = `${ip}.hard_restart`;
      const restart = requireObject(inst.hard_restart, hp, ["frames", "adsr", "test", "wave", ...(currentVersion !== "1.7" ? ["regate", "start_level", "late_start", "attack_start"] : [])]);
      if (restart.wave !== undefined && restart.wave !== "none" && !(currentVersion !== "1.7" && WAVETABLE_WAVES.has(requireText(restart.wave, `${hp}.wave`)))) throw new SidSourceValidationError(`${hp}.wave`, currentVersion !== "1.7" ? "expected none or a waveform of a wavetable step" : "expected none");
      const frames = requireNumber(restart.frames ?? 2, `${hp}.frames`, { min: 0, max: 255, integer: true });
      if (restart.test !== undefined && typeof restart.test !== "boolean") throw new SidSourceValidationError(`${hp}.test`, "expected a boolean");
      if (!frames && (restart.test || (restart.adsr !== undefined && !restart.regate) || restart.wave !== undefined)) throw new SidSourceValidationError(hp, "zero frames disables the restart and cannot set ADSR or TEST");
      if (restart.regate !== undefined && typeof restart.regate !== "boolean") requireNumber(restart.regate, `${hp}.regate`, { min: 1, max: MAX_REGATE_CYCLES, integer: true });
      if (restart.start_level !== undefined) requireNumber(restart.start_level, `${hp}.start_level`, { min: 1, max: MAX_START_LEVEL, integer: true });
      if (restart.late_start !== undefined && typeof restart.late_start !== "boolean") throw new SidSourceValidationError(`${hp}.late_start`, "expected a boolean");
      if (restart.late_start && (restart.start_level !== undefined || typeof restart.regate === "number" || (!frames && restart.adsr !== undefined))) throw new SidSourceValidationError(`${hp}.late_start`, "cannot be combined with start_level or with a gap that has a length or an envelope");
      if (restart.regate && frames) throw new SidSourceValidationError(`${hp}.regate`, "needs frames: 0; the gate goes off and on again in the call of the attack");
      let adsr = [0, 0, 0, 0];
      if (restart.adsr !== undefined) {
        if (!Array.isArray(restart.adsr) || restart.adsr.length !== 4) throw new SidSourceValidationError(`${hp}.adsr`, "expected [attack, decay, sustain, release]");
        adsr = restart.adsr.map((value: unknown, i: number) =>
          requireNumber(value, `${hp}.adsr[${i}]`, { min: 0, max: 15, integer: true }));
      }
      if (restart.attack_start !== undefined && (restart.attack_start !== "at_once" || !frames || adsr[3] !== 0 ||
          restart.regate || restart.start_level !== undefined || restart.late_start || inst.wavetable !== undefined)) {
        throw new SidSourceValidationError(`${hp}.attack_start`, "at_once needs a rate-0 restart without regate, start_level, late_start or a wavetable");
      }
      inst.hard_restart = { frames, ...(restart.regate && restart.adsr === undefined ? {} : { adsr }), test: restart.test === true, ...(restart.wave !== undefined ? { wave: restart.wave } : {}), ...(restart.regate ? { regate: restart.regate } : {}), ...(restart.start_level ? { start_level: restart.start_level } : {}), ...(restart.late_start ? { late_start: true } : {}), ...(restart.attack_start ? { attack_start: "at_once" } : {}) };
    }
    if (isPlainObject(inst.pulsetable) && inst.pulsetable.alternate !== undefined) {
      const tp = ip + ".pulsetable";
      if (currentVersion === "1.7") throw new SidSourceValidationError(tp, "alternate needs sidsource: 1.8");
      const { alternate } = requireObject(inst.pulsetable, tp, ["alternate"]);
      if (!Array.isArray(alternate) || alternate.length !== 2) throw new SidSourceValidationError(tp, "alternate needs two pulse widths");
      inst.pulseAlternate = alternate.map((width, index) => requireNumber(width, `${tp}.alternate[${index}]`, { min: 1, max: 4094, integer: true }));
      if (inst.pulseAlternate[0] === inst.pulseAlternate[1]) throw new SidSourceValidationError(tp, "alternate needs two different pulse widths");
      delete inst.pulsetable;
    }
    if (inst.pulsetable === "continue") {
      since19(ip + ".pulsetable", "pulsetable: continue");
      use19("pulsetable: continue", ip + ".pulsetable");
    } else if (inst.pulsetable !== undefined && !isTableRef(inst.pulsetable)) {
      inst.pulsetable = normalizeRegisterTable(inst.pulsetable, inst.loop, `${ip}.pulsetable`, "set");
    }
    if (inst.filtertable !== undefined && !isTableRef(inst.filtertable)) inst.filtertable = normalizeRegisterTable(inst.filtertable, inst.loop, `${ip}.filtertable`, "cutoff");
    result[name] = inst;
  }
  return result;
}

const SIDSOURCE_FILTER_TABLE_TYPES = {
  lowpass: 0x10,
  bandpass: 0x20,
  highpass: 0x40,
  "lowpass+highpass": 0x50,
  "bandpass+highpass": 0x60,
  all: 0x70,
} as const;

function validTablePitch(value: unknown): boolean {
  return typeof value === "string" && (/^[+-]\d+$/.test(value) || /^[A-Ga-g][#b]?[0-7]$/.test(value));
}

/** Noise together with other waveforms, in wavetable steps (SIDSource 1.8). */
const NOISE_COMBINATIONS = ["noise+tri", "noise+saw", "noise+pulse", "noise+tri+saw", "noise+tri+pulse", "noise+saw+pulse", "noise+tri+saw+pulse"];
const WAVETABLE_WAVES = new Set(["tri", "saw", "pulse", "noise", "tri+pulse", "saw+pulse", "tri+saw", "tri+saw+pulse", ...NOISE_COMBINATIONS]);
const TABLE_KINDS: readonly SidSourceTableKind[] = ["wavetable", "pulsetable", "filtertable"];
/** The path of every parsed jump step, for errors found once all tables are known. */
const jumpPaths = new WeakMap<object, string>();

/** Validates and normalises the steps of an instrument wavetable or a named wavetable. */
function normalizeWaveSteps(list: unknown[], base: string): Array<SidSourceWaveStep | SidSourceTableJump> {
  const steps = list.map((raw: unknown, i: number) => {
    const sp = `${base}[${i}]`;
    if (!isPlainObject(raw)) throw new SidSourceValidationError(sp, "expected a step mapping");
    let step: Record<string, any> = raw;
    if (step.jump !== undefined) return parseJumpStep(step, sp);
    rejectReserved(step.set !== undefined, "wavetable step set", sp + ".set");
    let hold = step.note === "hold";
    if (hold) useFeature("noteHold", sp + ".note");
    checkKeys(step, new Set(["wave", "test", "gate", "ring", "sync", "note", "frames", ...["calls", "slide_to"], ...["reg"], "cents", "add"]), sp);
    if (step.reg !== undefined) {
      const text = typeof step.reg === "string" ? step.reg.trim() : step.reg;
      const reg = typeof text === "string" ? (/^\$[0-9a-fA-F]{1,4}$/.test(text) ? Number.parseInt(text.slice(1), 16) : Number.NaN) : text;
      if (typeof reg !== "number" || !Number.isInteger(reg) || reg < 0 || reg > 0xffff) throw new SidSourceValidationError(sp + ".reg", "expected a 16-bit frequency register value such as $1CD6");
      if (step.note !== undefined || step.slide_to !== undefined) throw new SidSourceValidationError(sp, "reg cannot be combined with note or slide_to");
      step = { ...step, reg };
    }
    if (step.add !== undefined) {
      requireNumber(step.add, sp + ".add", { min: -32768, max: 32767, integer: true });
      if (step.note !== undefined || step.reg !== undefined || step.slide_to !== undefined || step.cents !== undefined) throw new SidSourceValidationError(sp, "add continues from the pitch of the step before it and cannot be combined with note, reg, slide_to or cents");
      if (step.add === 0) { step = { ...step, note: "hold" }; delete step.add; hold = true; }
      useFeature("noteHold", sp + ".add");
    }
    if (step.cents !== undefined) {
      requireNumber(step.cents, sp + ".cents", { min: -100, max: 100 });
      if (hold || step.reg !== undefined || step.slide_to !== undefined) throw new SidSourceValidationError(sp, "cents cannot be combined with note: hold, reg or slide_to");
    }
    if (hold && step.slide_to !== undefined) throw new SidSourceValidationError(sp, "note: hold cannot be combined with slide_to");
    if (step.wave !== undefined && /noise\+|\+noise/.test(requireText(step.wave, sp + ".wave")) && !NOISE_COMBINATIONS.includes(String(step.wave))) {
      throw new SidSourceValidationError(`${sp}.wave`, "noise combined with another waveform can lock the noise register; use noise alone");
    }
    if (step.wave !== undefined && step.wave !== "none" && !WAVETABLE_WAVES.has(requireText(step.wave, sp + ".wave"))) throw new SidSourceValidationError(`${sp}.wave`, "unknown wavetable waveform");
    for (const flag of ["test", "gate", "ring", "sync"]) if (step[flag] !== undefined && typeof step[flag] !== "boolean") throw new SidSourceValidationError(`${sp}.${flag}`, "expected a boolean");
    if (step.frames !== undefined && step.calls !== undefined) throw new SidSourceValidationError(sp, "choose frames or calls");
    if (step.frames !== undefined) requireNumber(step.frames, `${sp}.frames`, { min: 1, max: 255, integer: true });
    if (step.calls !== undefined) requireNumber(step.calls, `${sp}.calls`, { min: 1, max: 255, integer: true });
    if (step.slide_to !== undefined && !validTablePitch(step.slide_to)) throw new SidSourceValidationError(sp + ".slide_to", "expected a note or signed semitone offset");
    if (step.note !== undefined && !hold && !validTablePitch(step.note)) throw new SidSourceValidationError(`${sp}.note`, "expected relative semitones such as +12 or an absolute note such as C5");
    return { ...step, frames: step.frames ?? 1, gate: step.gate ?? true };
  });
  checkLocalJumps(steps, base);
  return steps;
}

/** Parses a step `{ jump: n }` or `{ jump: { use, step } }`. */
function parseJumpStep(step: Record<string, unknown>, sp: string): SidSourceTableJump {
  useFeature("jump", sp + ".jump");
  checkKeys(step, new Set(["jump"]), sp, "a jump step has no other fields");
  const target = step.jump;
  const jump: SidSourceTableJump["jump"] = isPlainObject(target)
    ? (() => {
      const value = requireObject(target, sp + ".jump", ["use", "step"]);
      return { use: requireText(value.use, sp + ".jump.use"), step: value.step === undefined ? 0 : requireNumber(value.step, sp + ".jump.step", { min: 0, max: 254, integer: true }) };
    })()
    : { step: requireNumber(target, sp + ".jump", { min: 0, max: 254, integer: true }) };
  const parsed = { jump };
  jumpPaths.set(parsed, sp + ".jump");
  return parsed;
}

function isJump(step: unknown): step is SidSourceTableJump {
  return isPlainObject(step) && step.jump !== undefined;
}

/** A jump within its own table must land on one of its steps. */
function checkLocalJumps(steps: unknown[], base: string): void {
  steps.forEach((step, i) => {
    if (isJump(step) && step.jump.use === undefined && step.jump.step >= steps.length) {
      throw new SidSourceValidationError(jumpPaths.get(step) ?? `${base}[${i}].jump`, `jump to ${step.jump.step}: the table has ${steps.length} steps`);
    }
  });
}

function isTableRef(raw: unknown): raw is Record<string, unknown> {
  return isPlainObject(raw) && raw.use !== undefined;
}

/** Parses an instrument table field `{ use, step }`. */
function parseTableRef(raw: Record<string, unknown>, path: string): SidSourceTableRef {
  useFeature("tableRef", path);
  return parseRefFields(raw, path);
}

function parseRefFields(raw: unknown, path: string): SidSourceTableRef {
  const value = requireObject(raw, path, ["use", "step"]);
  return { use: requireText(value.use, path + ".use"), step: value.step === undefined ? 0 : requireNumber(value.step, path + ".step", { min: 0, max: 254, integer: true }) };
}

/** `portamento: N` (calls), or `portamento: { add: N }` (register units per frame). */
function parsePortamento(raw: unknown, path: string): number | SidSourcePortamentoAdd {
  if (!isPlainObject(raw)) return requireNumber(raw, path, { min: 0, max: 255, integer: true });
  useFeature("portamentoAdd", path);
  return parsePortamentoAdd(raw, path);
}

function parsePortamentoAdd(raw: unknown, path: string): SidSourcePortamentoAdd {
  const value = requireObject(raw, path, ["add"]);
  return { add: requireNumber(value.add, path + ".add", { min: 1, max: 65535, integer: true }) };
}

/** `slide: { add, wrap }`; `add` is -32768 to 32767 and not 0. */
function parseSlideAdd(raw: Record<string, unknown>, path: string): SidSourceSlideAdd {
  if (raw.depth !== undefined || raw.speed !== undefined) throw new SidSourceValidationError(path, "slide.add excludes depth and speed");
  const value = requireObject(raw, path, ["add", "wrap"]);
  const add = requireNumber(value.add, path + ".add", { min: -32768, max: 32767, integer: true });
  if (add === 0) throw new SidSourceValidationError(path + ".add", "must not be 0");
  if (value.wrap !== undefined && typeof value.wrap !== "boolean") throw new SidSourceValidationError(path + ".wrap", "expected a boolean");
  return { add, wrap: value.wrap === true };
}

/** A filtertable step or `set` route, local channels 1 to 3 without repeats. */
function parseStepRoute(raw: unknown, path: string): number[] {
  if (!Array.isArray(raw)) throw new SidSourceValidationError(path, "expected a list of local channels such as [1, 3]");
  const route = raw.map((n, i) => {
    const channel = requireNumber(n, `${path}[${i}]`, { integer: true });
    if (channel < 1 || channel > 3) throw new SidSourceValidationError(path, `route lists channel ${channel}; channels are 1 to 3`);
    return channel;
  });
  if (new Set(route).size !== route.length) throw new SidSourceValidationError(path, "route lists a channel more than once");
  return route;
}

/** Parses `tables`, named tables in the shape of the instrument table fields. */
function parseTables(raw: unknown): SidSourceTables {
  const value = requireObject(raw, "$.tables", [...TABLE_KINDS]);
  if (!Object.keys(value).length) throw new SidSourceValidationError("$.tables", "expected at least one of wavetable, pulsetable and filtertable");
  const tables: SidSourceTables = { wavetable: Object.create(null), pulsetable: Object.create(null), filtertable: Object.create(null) };
  for (const kind of TABLE_KINDS) {
    if (value[kind] === undefined) continue;
    const kp = `$.tables.${kind}`;
    if (!isPlainObject(value[kind]) || !Object.keys(value[kind] as object).length) throw new SidSourceValidationError(kp, `expected a mapping from table names to ${kind}s`);
    for (const [name, entry] of Object.entries(value[kind] as Record<string, unknown>)) {
      const tp = `${kp}.${name}`;
      // Tables of an imported library arrive qualified with its namespace (`kit.tail`).
      if (!/^[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)*$/.test(name)) throw new SidSourceValidationError(tp, "a table name starts with a letter or underscore and has letters, digits, underscores or hyphens");
      if (!isPlainObject(entry)) throw new SidSourceValidationError(tp, "expected a mapping with steps");
      if (kind === "wavetable") {
        if (currentVersion === "1.9" && entry.delay !== undefined) throw new SidSourceValidationError(tp + ".delay", "delay is a field of filter tables");
        const table = requireObject(entry, tp, ["steps", "loop"]);
        if (!Array.isArray(table.steps) || table.steps.length < 1 || table.steps.length > 255) throw new SidSourceValidationError(tp + ".steps", "expected a list of 1..255 steps");
        const steps = normalizeWaveSteps(table.steps, tp + ".steps");
        const loop = table.loop === undefined ? undefined : requireNumber(table.loop, tp + ".loop", { min: 0, max: steps.length - 1, integer: true });
        tables.wavetable[name] = { steps, ...(loop === undefined ? {} : { loop }) };
      } else {
        tables[kind][name] = normalizeRegisterTable(entry, undefined, tp, kind === "pulsetable" ? "set" : "cutoff");
      }
    }
  }
  return tables;
}

/** The steps of each table of a kind, by name: the named tables, then the instruments' own tables (list or mapping form). */
export interface ResolvedTable {
  id: string;
  steps: unknown[];
  reset?: boolean;
  wrap?: boolean;
  delay?: number;
}

function tableSteps(kind: SidSourceTableKind, instruments: Record<string, Record<string, any>>, tables: SidSourceTables | undefined) {
  const own = (name: string): unknown[] | undefined => {
    const table = instruments[name]?.[kind];
    return Array.isArray(table) ? table : isPlainObject(table) && Array.isArray(table.steps) ? table.steps : undefined;
  };
  /** Follows instrument references (`lead: { pulsetable: { use: other } }`) to the table that holds the steps. */
  const resolve = (name: string, path: string, seen = new Set<string>()): ResolvedTable | undefined => {
    if (tables && hasOwn(tables[kind], name)) return { id: `table:${name}`, ...tables[kind][name]! };
    if (!hasOwn(instruments, name)) return undefined;
    const field = instruments[name]![kind];
    if (isTableRef(field)) {
      if (seen.has(name)) throw new SidSourceValidationError(path, `use ${JSON.stringify(name)}: the references form a cycle`);
      seen.add(name);
      return resolve(String(field.use), path, seen);
    }
    const steps = own(name);
    return steps ? { id: `instrument:${name}`, ...field, steps } : undefined;
  };
  return { own, resolve };
}

/**
 * Checks every `{ use, step }` reference and every jump once all tables are known: the names exist, the
 * steps are in range, and no chain of jumps returns to itself without a timed step. It also prepares the lookup that
 * `set` table references in patterns use.
 */
function checkTableReferences(instruments: Record<string, Record<string, any>>, tables: SidSourceTables | undefined): void {
  if (tables) {
    for (const kind of TABLE_KINDS) for (const name of Object.keys(tables[kind])) {
      if (hasOwn(instruments, name)) throw new SidSourceValidationError(`$.tables.${kind}.${name}`, `the name ${JSON.stringify(name)} is also an instrument; a table reference must name one or the other`);
    }
  }
  const lookups = new Map<SidSourceTableKind, ReturnType<typeof tableSteps>>();
  for (const kind of TABLE_KINDS) {
    const lookup = tableSteps(kind, instruments, tables);
    lookups.set(kind, lookup);
    const target = (use: string, path: string) => {
      const found = lookup.resolve(use, path);
      if (!found) throw new SidSourceValidationError(path, `use ${JSON.stringify(use)}: no ${kind} named ${JSON.stringify(use)}`);
      return found;
    };
    // Instrument references.
    for (const [name, inst] of Object.entries(instruments)) {
      const field = inst[kind];
      const path = `$.instruments.${name}.${kind}`;
      if (kind === "pulsetable") {
        checkPulseEnd(inst.tables_end?.pulsetable, isTableRef(field) ? lookup.resolve(String(field.use), path)?.reset : field?.reset,
          inst.pulseAlternate !== undefined, `$.instruments.${name}.tables_end`);
      }
      if (!isTableRef(field)) continue;
      const found = target(String(field.use), path + ".use");
      const step = Number(field.step);
      if (step >= found.steps.length) throw new SidSourceValidationError(path + ".step", `step ${step} is past the last step (${found.steps.length - 1})`);
    }
    // Jumps: targets in range, and no chain of jumps that returns to a jump it has passed.
    const sources: ResolvedTable[] = [
      ...Object.entries(tables?.[kind] ?? {}).map(([name, table]) => ({ id: `table:${name}`, ...table })),
      ...Object.keys(instruments).flatMap((name) => {
        const steps = lookup.own(name);
        return steps ? [{ id: `instrument:${name}`, ...instruments[name]![kind], steps }] : [];
      }),
    ];
    for (const source of sources) {
      source.steps.forEach((step, index) => {
        if (!isJump(step)) return;
        const path = jumpPaths.get(step)!;
        const seen = new Set<string>();
        let table = source;
        let at = index;
        for (let current: unknown = step; isJump(current); current = table.steps[at]) {
          const key = `${table.id}#${at}`;
          if (seen.has(key)) throw new SidSourceValidationError(path, "jump cycle without a timed step: a loop must contain at least one step with frames or calls");
          seen.add(key);
          const currentPath = jumpPaths.get(current)!;
          if (current.jump.use !== undefined) {
            table = target(current.jump.use, currentPath + ".use");
            if (currentVersion === "1.9" && kind !== "wavetable" && Boolean(table.wrap) !== Boolean(source.wrap)) {
              throw new SidSourceValidationError(currentPath, `the jump into ${JSON.stringify(current.jump.use)} joins tables with different wrap; a linearised ${kind === "pulsetable" ? "pulse" : "filter"} table has one wrap`);
            }
            if (current.jump.step >= table.steps.length) throw new SidSourceValidationError(currentPath, `jump to ${current.jump.step}: the table has ${table.steps.length} steps`);
          }
          at = current.jump.step;
        }
      });
    }
  }
  tableLookup = (kind, name) => lookups.get(kind)!.resolve(name, "$");
}

export interface SidSourceRegisterTable {
  /** filtertable steps may add `route` (local channels) and `voice3Off`. */
  steps: Array<{ value: number; add: boolean; frames: number; resonance?: number; type?: number; calls?: number; hz?: string; cadence?: number; /** 1/256 of a unit that a pulse step adds to `value`. */ fraction?: number; every?: number; route?: number[]; voice3Off?: boolean }>;
  loop?: number;
  reset?: boolean;
  /** Pulse tables: an `add` wraps modulo 4096 instead of clamping to 1..4094. */
  wrap?: boolean;
  /** Pulse tables: a note start leaves the pulse width as it is, so that the first `add` goes on from the note before. */
  continue?: boolean;
  /** Filter tables: video frames from attack until the table starts. */
  delay?: number;
}

function normalizeRegisterTable(
  raw: unknown, instrumentLoop: unknown, path: string, setKey: "set" | "cutoff",
): SidSourceRegisterTable16 {
  const mapped = isPlainObject(raw);
  const filter = setKey === "cutoff";
  let delay: FrameTime | undefined;
  if (mapped) {
    for (const key of ["continue", "wrap", "delay"] as const) {
      if (raw[key] === undefined) continue;
      if (key === "delay" && !filter) {
        if (currentVersion === "1.9") throw new SidSourceValidationError(path + ".delay", "delay is a field of filter tables");
        continue;
      }
      if (!filter) continue;
      const at = `${path}.${key}`;
      since19(at);
      if (key === "delay") {
        if (raw.reset === false) throw new SidSourceValidationError(at, "a table that runs on across attacks has no start to delay; remove delay or reset: false");
        delay = readFrameTime(raw.delay, at, 0, 255);
      }
      if (key === "delay" || raw[key] === true) use19(`filtertable.${key}`, at);
    }
    checkKeys(raw, new Set(["steps", "loop", "reset", "wrap", "continue", ...(filter ? ["delay"] : [])]), path);
  }
  if (mapped && raw.continue !== undefined && typeof raw.continue !== "boolean") throw new SidSourceValidationError(path + ".continue", "expected boolean");
  if (mapped && raw.wrap !== undefined) {
    if (typeof raw.wrap !== "boolean") throw new SidSourceValidationError(path + ".wrap", "expected boolean");
  }
  if (mapped && raw.reset !== undefined && typeof raw.reset !== "boolean") throw new SidSourceValidationError(path + ".reset", "expected boolean");
  const list = mapped ? raw.steps : raw;
  const stepPath = mapped ? `${path}.steps` : path;
  if (!Array.isArray(list) || list.length < 1 || list.length > 255) {
    throw new SidSourceValidationError(stepPath, "expected a list of 1..255 steps");
  }
  const loopValue = mapped ? raw.loop : instrumentLoop;
  const loop = loopValue === undefined ? undefined : requireNumber(
    loopValue, mapped ? `${path}.loop` : path.replace(/[^.]+$/, "loop"), { min: 0, max: list.length - 1, integer: true },
  );
  const keys = new Set([setKey, "add", "frames", "every", ...["calls"], ...(filter ? ["resonance", "type"] : []), ...(filter ? ["route", "voice3_off"] : [])]);
  const steps = list.map((step, i): SidSourceRegisterTable16["steps"][number] => {
    const sp = `${stepPath}[${i}]`;
    if (!isPlainObject(step)) throw new SidSourceValidationError(sp, "expected a step mapping");
    if (step.jump !== undefined) return parseJumpStep(step, sp);
    if (filter && step.route !== undefined) useFeature("route", sp + ".route");
    if (filter && step.voice3_off !== undefined) useFeature("voice3Off", sp + ".voice3_off");
    checkKeys(step, keys, sp);
    const add = step[setKey] === undefined;
    if (add === (step.add === undefined)) throw new SidSourceValidationError(sp, `expected exactly one of ${setKey} or add`);
    if (step.frames !== undefined && step.calls !== undefined) throw new SidSourceValidationError(sp, "choose frames or calls");
    const calls = step.calls === undefined ? undefined : requireNumber(step.calls, sp + ".calls", { min: 1, max: 255, integer: true });
    const frames = calls !== undefined || (step.frames === undefined && !(add && !filter)) ? 1
      : requireNumber(step.frames, `${sp}.frames`, { min: 1, max: 255, integer: true });
    const every = step.every === undefined ? undefined : requireNumber(step.every, sp + ".every", { min: 1, max: 31, integer: true });
    if (every !== undefined && (!add || calls !== undefined)) throw new SidSourceValidationError(sp + ".every", "every spaces the additions of an add step that lasts frames");
    let value: number;
    let hz: string | undefined;
    // Pulse widths of 1.8 can have a fraction, in units of 1/256, that the player adds up.
    const fractions = !filter && currentVersion !== "1.7";
    let fraction = 0;
    const whole = (exact: number): number => {
      const units = Math.round(exact * 256), floor = Math.floor(units / 256);
      fraction = units - 256 * floor;
      return floor;
    };
    if (add) {
      value = whole(requireNumber(step.add, `${sp}.add`, { min: -2048, max: 2047, integer: !fractions }));
    } else if (filter) {
      const cutoff = parseCutoff(step.cutoff, `${sp}.cutoff`);
      hz = typeof cutoff === "string" ? cutoff : undefined;
      value = typeof cutoff === "number" ? cutoff : 0;
    } else {
      const set = requireNumber(step.set, `${sp}.set`, { min: 0, max: 4094 });
      // accepts the integer 0 (a pulse width of zero); earlier versions reject it.
      if (!fractions && (set > 1 && !Number.isInteger(set))) {
        throw new SidSourceValidationError(`${sp}.set`, "expected fraction 0 < x <= 1 or integer 1..4094");
      }
      value = set === 0 ? 0 : set <= 1 ? fractionToPulseWidth(set) : whole(set);
    }
    const resonance = step.resonance === undefined ? undefined
      : requireNumber(step.resonance, `${sp}.resonance`, { min: 0, max: 15, integer: true });
    const type = step.type === undefined ? undefined : parseFilterType(step.type, `${sp}.type`, true);
    if (step.voice3_off !== undefined && typeof step.voice3_off !== "boolean") throw new SidSourceValidationError(`${sp}.voice3_off`, "expected a boolean");
    return { value, add, frames, resonance, type, ...(fraction ? { fraction } : {}), ...(calls === undefined ? {} : { calls }), ...(hz ? { hz } : {}), ...(every !== undefined && every > 1 ? { every } : {}),
      ...(step.route === undefined ? {} : { route: parseStepRoute(step.route, `${sp}.route`) }),
      ...(step.voice3_off === undefined ? {} : { voice3Off: step.voice3_off }) };
  });
  checkLocalJumps(steps, stepPath);
  if (delay) addFrameCheck(steps, { time: delay, path: path + ".delay" });
  return { steps, loop, ...(delay === undefined ? {} : { delay: delay.frames }), ...(mapped && raw.reset !== undefined ? { reset: raw.reset as boolean } : {}), ...(mapped && raw.wrap === true ? { wrap: true } : {}), ...(mapped && raw.continue === true ? { continue: true } : {}) };
}

/**
 * The $D418 bits of a filtertable-step or `set` filter type. adds `lowpass+bandpass` ($30); a filtertable
 * step records it as a feature, `set` does not (the `set` feature covers it).
 */
function parseFilterType(raw: unknown, path: string, record: boolean): number {
  if (raw === "none") {
    since19(path, "type: none");
    use19("type: none", path);
    return 0;
  }
  if (raw === "lowpass+bandpass") {
    if (record) useFeature("lowpassBandpass", path);
    return 0x30;
  }
  if (typeof raw !== "string" || !Object.prototype.hasOwnProperty.call(SIDSOURCE_FILTER_TABLE_TYPES, raw)) {
    throw new SidSourceValidationError(path, "unknown filter type");
  }
  return SIDSOURCE_FILTER_TABLE_TYPES[raw as keyof typeof SIDSOURCE_FILTER_TABLE_TYPES];
}

/** The tempo range of a score (see SIDSOURCE16_TEMPO_RANGE). */
const tempoRange = () => SIDSOURCE16_TEMPO_RANGE;

function parseTempo(value: unknown, path: string): number {
  if (value === undefined) return 100;
  const range = tempoRange();
  return requireNumber(value, path, { min: range.min, max: range.max });
}

/** Video frames per second; the same clock and line counts as `sidSourceFrameRate` in the compiler. */
const VIDEO_FPS: Record<SystemMode, number> = { PAL: 985_248 / (312 * 63), NTSC: 1_022_727 / (263 * 65) };

/** The BPM that a frame grid implies, `60 × fps × row / mean(frames)`, with fps the video frame rate of `mode`. */
export function sidSourceGridBpm(grid: SidSourceTempoGrid, mode: SystemMode): number {
  return 60 * VIDEO_FPS[mode] * grid.row * grid.frames.length / grid.frames.reduce((sum, n) => sum + n, 0);
}

/** The BPM of a frame grid at `path`; it must lie in the same range as a number tempo. */
function gridBpm(grid: SidSourceTempoGrid, path: string): number {
  const bpm = 60 * gridFps * grid.row * grid.frames.length / grid.frames.reduce((sum, n) => sum + n, 0);
  const range = tempoRange();
  if (bpm < range.min || bpm > range.max) {
    throw new SidSourceValidationError(path, `the frame grid gives ${Math.round(bpm * 100) / 100} BPM; the tempo range is ${range.min} to ${range.max} BPM`);
  }
  return bpm;
}

/** A tempo mapping in the frame-grid form (it has `frames` or `row`). */
function isGridForm(raw: unknown): raw is Record<string, unknown> {
  return isPlainObject(raw) && (raw.frames !== undefined || raw.row !== undefined || raw.row_pause !== undefined);
}

/** Parses `tempo: { frames: [...], row }`. */
function parseTempoGrid(raw: Record<string, unknown>, path: string): SidSourceTempoGrid {
  useFeature("tempoGrid", raw.frames !== undefined ? path + ".frames" : path);
  if (raw.to !== undefined) throw new SidSourceValidationError(path, "choose a tempo ramp { to } or a frame grid { frames, row }");
  if (raw.row_pause !== undefined) since19(path + ".row_pause");
  const value = requireObject(raw, path, ["frames", "row", "row_pause"]);
  if (!Array.isArray(value.frames) || value.frames.length < 1 || value.frames.length > 16) {
    throw new SidSourceValidationError(path + ".frames", "expected a list of 1 to 16 frame counts");
  }
  const times = value.frames.map((n: unknown, i: number) => readFrameTime(n, `${path}.frames[${i}]`, currentVersion === "1.9" ? 0 : 1, 255, true));
  const row = value.row === undefined ? 0.25 : requireBeats(value.row, path + ".row", { min: rowMinimum, max: 64 });
  const grid: SidSourceTempoGrid = { frames: times.map((time: FrameTime) => time.frames), row };
  if (value.row_pause !== undefined) {
    grid.rowPause = { pitch: parseRowPause(value.row_pause, path + ".row_pause", "pitch") };
    use19("tempo.row_pause", path + ".row_pause");
  }
  gridTimes.set(grid, { path, times });
  return grid;
}

/** `tempo.row` must divide the length of every pattern that the entry plays. */
function checkRowDivides(grid: SidSourceTempoGrid, gridPath: string, patterns: Iterable<SidSourcePattern>): void {
  for (const pattern of patterns) {
    const length = pattern.length ?? 1;
    const rows = length / grid.row;
    if (Math.abs(rows - Math.round(rows)) > 1e-9) {
      throw new SidSourceValidationError(gridPath + ".row", `tempo.row ${grid.row} does not divide the pattern length ${length} of ${patternPaths.get(pattern) ?? "a pattern"}`);
    }
  }
}

/** The patterns that the layers of a section play. */
function sectionPatterns(layers: Record<string, string>, voices: SidSourceVoice[], digis: NonNullable<ParsedSidSource["digiVoices"]>, path: string): SidSourcePattern[] {
  const out: SidSourcePattern[] = [];
  for (const [key, ref] of Object.entries(layers)) {
    const patterns = (voices.find((v) => `v${v.id}` === key) ?? digis.find((d) => d.id === key))?.patterns ?? {};
    for (const item of parseLayerSequence(ref, Object.keys(patterns), `${path}.layers.${key}`).items) if (item.pattern) out.push(patterns[item.pattern]!);
  }
  return out;
}

/** The entries without a tempo of their own play on the document's or the song's frame grid: check them against it. */
function checkInheritedGrid(timeline: SidSourceTimelineSection[], grid: SidSourceTempoGrid, gridPath: string, voices: SidSourceVoice[],
  digis: NonNullable<ParsedSidSource["digiVoices"]>): void {
  for (const section of new Set(timeline)) {
    if (section.tempo !== undefined) continue;
    if (section.swing !== undefined) throw new SidSourceValidationError(gridPath, `tempo.frames and swing exclude each other; section ${JSON.stringify(section.section || "(inline)")} sets swing`);
    checkRowDivides(grid, gridPath, sectionPatterns(section.layers, voices, digis, gridPath));
  }
}

const TRACK_KEYS = ["play", "loop_to", "loop", "tempo"];

/** Parses `tracks`, one order list per voice key. */
function parseTracks(raw: unknown, base: string, voices: SidSourceVoice[], digis: NonNullable<ParsedSidSource["digiVoices"]>,
  inherited: { grid: SidSourceTempoGrid; path: string } | undefined): Record<string, SidSourceTrack> {
  if (!isPlainObject(raw) || !Object.keys(raw).length) throw new SidSourceValidationError(base, "expected a mapping from voice keys (v1, v2, ...) to { play, loop_to, loop, tempo }");
  const tracks: Record<string, SidSourceTrack> = Object.create(null);
  for (const [rawKey, value] of Object.entries(raw)) {
    const path = `${base}.${rawKey}`;
    const id = LAYER_KEY.exec(rawKey)?.[1];
    const key = id ? `v${id}` : rawKey;
    const owner = id ? voices.find((v) => v.id === Number(id)) : digis.find((d) => d.id === rawKey);
    if (!owner) throw new SidSourceValidationError(path, id ? `no voice ${id} is declared` : "unknown layer");
    if (hasOwn(tracks, key)) throw new SidSourceValidationError(path, "voice assigned twice");
    const track = requireObject(value, path, TRACK_KEYS);
    if (track.play === undefined) throw new SidSourceValidationError(path + ".play", "missing play (a sequence of patterns such as \"intro a*3 b\")");
    const play = scalarText(track.play, path + ".play").trim();
    const patterns = owner.patterns ?? {};
    const { items } = parseLayerSequence(play, Object.keys(patterns), path + ".play");
    if (items.some((item) => item.fade)) throw new SidSourceValidationError(path + ".play", "a fade is not available in tracks; use note levels or set.volume");
    if (track.loop !== undefined && typeof track.loop !== "boolean") throw new SidSourceValidationError(path + ".loop", "expected true or false");
    const loop = track.loop !== false;
    let loopTo = 0;
    if (track.loop_to !== undefined) {
      if (!loop) throw new SidSourceValidationError(path + ".loop_to", "a track with loop: false does not loop");
      if (typeof track.loop_to === "string" && !/^\s*\d+\s*$/.test(track.loop_to)) {
        loopTo = items.findIndex((item) => item.pattern === track.loop_to);
        if (loopTo < 0) throw new SidSourceValidationError(path + ".loop_to", `no item of play is the pattern ${describeValue(track.loop_to)}`);
      } else {
        const n = requireNumber(track.loop_to, path + ".loop_to", { integer: true });
        if (n < 1 || n > items.length) throw new SidSourceValidationError(path + ".loop_to", `item ${n} of ${items.length}`);
        loopTo = n - 1;
      }
    }
    const ownGrid = isGridForm(track.tempo) ? parseTempoGrid(track.tempo, path + ".tempo") : undefined;
    const tempo = ownGrid ? gridBpm(ownGrid, path + ".tempo") : track.tempo === undefined ? undefined : parseTempo(track.tempo, path + ".tempo");
    const grid = ownGrid ?? (track.tempo === undefined ? inherited?.grid : undefined);
    if (grid) checkRowDivides(grid, ownGrid ? path + ".tempo" : inherited!.path, items.flatMap((item) => item.pattern ? [patterns[item.pattern]!] : []));
    tracks[key] = { voice: key, play, items, loopTo, loop, ...(tempo === undefined ? {} : { tempo }), ...(grid ? { tempoGrid: grid } : {}) };
  }
  return tracks;
}

function parseMode(value: unknown, path: string): SystemMode {
  if (value === undefined) return "PAL";
  const m = requireText(value, path).toUpperCase();
  if (m !== "PAL" && m !== "NTSC") throw new SidSourceValidationError(path, `expected PAL or NTSC, got ${describeValue(value)}`);
  return m;
}

function fractionToPulseWidth(fraction: number): number {
  return Math.max(1, Math.min(4094, Math.round(fraction * 4095)));
}

/** A pulse width: a fraction above 0 and up to 1, or a register value 1..4094. */
function parsePulseWidth(raw: unknown, path: string): number {
  const pw = requireNumber(raw, path, { min: 0, max: 4095 });
  if (pw > 0 && pw <= 1) return fractionToPulseWidth(pw);
  const register = Math.floor(pw);
  if (register <= 0 || register >= 4095) {
    throw new SidSourceValidationError(path, "a pulse width of 0% or 100% is silent; use a fraction between 0 and 1 or 1..4094");
  }
  return register;
}

function normalizeVoice(v: Record<string, any>, path: string, id: number, meter: number | undefined, kit?: Record<string, string>): SidSourceVoice {
  const wfRaw = v.waveform === undefined ? "pulse" : requireText(v.waveform, path + ".waveform").toLowerCase();
  if (!WAVEFORMS.has(wfRaw)) {
    throw new SidSourceValidationError(`${path}.waveform`, `unknown waveform ${describeValue(v.waveform)}; use pulse, sawtooth, triangle or noise`);
  }
  const waveform = normalizeWaveform(wfRaw as Waveform);

  const pulseWidth = v.pulse_width === undefined ? undefined : parsePulseWidth(v.pulse_width, path + ".pulse_width");

  let adsr: [number, number, number, number] = [2, 2, 10, 3];
  if (v.adsr !== undefined) {
    if (!Array.isArray(v.adsr) || v.adsr.length !== 4) {
      throw new SidSourceValidationError(`${path}.adsr`, "expected [attack, decay, sustain, release] with values 0..15");
    }
    adsr = v.adsr.map((n: unknown, i: number) => requireNumber(n, `${path}.adsr[${i}]`, { min: 0, max: 15, integer: true })) as typeof adsr;
  }

  const patterns: Record<string, SidSourcePattern> = Object.create(null);
  if (v.patterns !== undefined) {
    if (!isPlainObject(v.patterns)) throw new SidSourceValidationError(`${path}.patterns`, "expected a mapping of pattern names to patterns");
    for (const [name, p] of Object.entries(v.patterns as Record<string, unknown>)) {
      patterns[name] = validatePattern(p, `${path}.patterns.${name}`, meter, kit);
    }
  }

  let echo: SidSourceEcho | undefined;
  let unison: SidSourceUnison | undefined;
  let follow: SidSourceFollow | undefined;
  if (v.follow !== undefined) {
    const fp = `${path}.follow`;
    for (const key of ["echo", "unison", "instrument", "level", "detune", "center"]) {
      if (v[key] !== undefined) throw new SidSourceValidationError(`${path}.${key}`, key === "echo" || key === "unison" ? "choose follow, echo or unison" : `a follower takes ${key} inside follow, or not at all`);
    }
    if (Object.keys(patterns).length) throw new SidSourceValidationError(`${path}.patterns`, "a follower plays the source voice's notes and has no patterns");
    const fx = requireObject(v.follow, fp, ["voice", "delay", "delay_beats", "transpose", "instrument", "level", "detune"]);
    if (fx.delay !== undefined && fx.delay_beats !== undefined) throw new SidSourceValidationError(fp, "use delay or delay_beats");
    if (isPlainObject(fx.transpose)) throw new SidSourceValidationError(`${fp}.transpose`, "diatonic transposition is not supported; give the interval in semitones");
    follow = {
      voice: requireNumber(fx.voice, `${fp}.voice`, { min: 1, max: 30, integer: true }),
      ...(fx.delay === undefined ? {} : { delay: requireNumber(fx.delay, `${fp}.delay`, { min: 0, max: 65535, integer: true }) }),
      ...(fx.delay_beats === undefined ? {} : { delay_beats: requireBeats(fx.delay_beats, `${fp}.delay_beats`, { min: 0, max: 64 }) }),
      transpose: fx.transpose === undefined ? 0 : requireNumber(fx.transpose, `${fp}.transpose`, { min: -48, max: 48, integer: true }),
      ...(fx.instrument === undefined ? {} : { instrument: requireText(fx.instrument, `${fp}.instrument`) }),
      ...(fx.level === undefined ? {} : { level: parseLevel(fx.level, `${fp}.level`) }),
      detune: fx.detune === undefined ? 0 : requireNumber(fx.detune, `${fp}.detune`, { min: -100, max: 100 }),
    };
    if (follow.voice === id) throw new SidSourceValidationError(`${fp}.voice`, "a voice cannot follow itself");
  }
  if (v.echo !== undefined || v.unison !== undefined) {
    if (v.echo !== undefined && v.unison !== undefined) throw new SidSourceValidationError(path, "choose echo or unison");
    if (Object.keys(patterns).length || v.instrument !== undefined) throw new SidSourceValidationError(path, "echo and unison inherit the source voice's patterns and instruments");
    const kind = v.echo !== undefined ? "echo" : "unison";
    const ep = `${path}.${kind}`;
    const fx = requireObject(v[kind], ep, kind === "echo" ? ["voice", "delay", "delay_beats", "adsr", "volume", "detune"] : ["voice", "detune"]);
    const voice = requireNumber(fx.voice, `${ep}.voice`, { min: 1, max: 30, integer: true });
    const detune = fx.detune === undefined ? (kind === "echo" ? 0 : 5)
      : requireNumber(fx.detune, `${ep}.detune`, { min: -100, max: 100 });
    if (kind === "echo") {
      if ((fx.delay === undefined) === (fx.delay_beats === undefined)) throw new SidSourceValidationError(ep, "use delay or delay_beats");
      const delay = fx.delay === undefined ? undefined : requireNumber(fx.delay, `${ep}.delay`, { min: 1, max: 65535, integer: true });
      const delay_beats = fx.delay_beats === undefined ? undefined : requireBeats(fx.delay_beats, `${ep}.delay_beats`, { min: 1 / 64, max: 64 });
      const echoAdsr = fx.adsr === undefined ? undefined : parseAdsr(fx.adsr, ep + ".adsr");
      const volume = requireNumber(fx.volume, `${ep}.volume`, { min: 0, max: 1 });
      echo = { voice, delay, delay_beats, volume, detune, adsr: echoAdsr };
    } else {
      unison = { voice, detune };
    }
  }
  const detune = v.detune === undefined ? undefined : requireNumber(v.detune, `${path}.detune`, { min: -100, max: 100 });
  if (detune !== undefined && (echo || unison)) {
    throw new SidSourceValidationError(`${path}.detune`, "voice detune cannot be combined with echo or unison");
  }
  const level = v.level === undefined ? undefined : parseLevel(v.level, path + ".level");
  const role = v.role;
  if (role !== undefined && !["bass", "lead", "drums", "pad", "arp"].includes(role)) throw new SidSourceValidationError(path + ".role", "unknown role");
  const centerValue = v.center === true ? {} : v.center === undefined || v.center === false ? undefined : requireObject(v.center, path + ".center", ["sid", "channel", "level"]);
  if (centerValue && ((centerValue.sid === undefined) !== (centerValue.channel === undefined))) throw new SidSourceValidationError(path + ".center", "give both sid and channel for an explicit mirror");
  const center = centerValue && {
    sid: centerValue.sid === undefined ? undefined : scalarText(centerValue.sid, path + ".center.sid"),
    channel: centerValue.channel === undefined ? undefined : requireNumber(centerValue.channel, path + ".center.channel", { min: 1, max: 3, integer: true }),
    level: centerValue.level === undefined ? undefined : parseLevel(centerValue.level, path + ".center.level"),
  };
  return {
    id, detune, level, role, center, name: v.name === undefined ? `Voice${id}` : requireText(v.name, path + ".name"), waveform, pulse_width: pulseWidth, adsr,
    instrument: v.instrument === undefined ? undefined : requireText(v.instrument, path + ".instrument"), patterns, echo, unison,
    ...(follow ? { follow } : {}),
  };
}

/** `meter` is the bar length for bar-line checks; without it the checks wait for the sections that play the pattern. */
/**
 * sampler voice `{ id: u<n>, sampler: <voice> | [<voices>], instrument?, patterns }`. Patterns are validated as
 * for every voice; the sampler fields of a groove note (`pan`, `vol`) are taken out before and put back after.
 */
function parseSamplerVoice(raw: Record<string, any>, path: string, existing: SamplerVoiceDecl[], kit?: Record<string, string>): SamplerVoiceDecl {
  checkKeys(raw, new Set(["id", "sampler", "instrument", "patterns"]), path);
  const id = scalarText(raw.id, `${path}.id`);
  if (!/^u[1-9][0-9]*$/.test(id) || existing.some((v) => v.id === id)) throw new SidSourceValidationError(`${path}.id`, "expected a unique sampler voice ID such as u1");
  const list: unknown[] = Array.isArray(raw.sampler) ? raw.sampler : [raw.sampler];
  if (!list.length || list.length > SAMPLER_VOICES) throw new SidSourceValidationError(`${path}.sampler`, `expected a hardware voice 0-6 or a list of 1 to ${SAMPLER_VOICES}`);
  const pool = list.map((v, i) => requireNumber(v, `${path}.sampler${Array.isArray(raw.sampler) ? `[${i}]` : ""}`, { min: 0, max: SAMPLER_VOICES - 1, integer: true }));
  if (new Set(pool).size !== pool.length) throw new SidSourceValidationError(`${path}.sampler`, "a hardware voice is listed twice");
  if (raw.instrument !== undefined && (typeof raw.instrument !== "string" || !raw.instrument.startsWith("sample:"))) {
    throw new SidSourceValidationError(`${path}.instrument`, "expected sample:<instrument>");
  }
  if (!isPlainObject(raw.patterns) || !Object.keys(raw.patterns).length) throw new SidSourceValidationError(`${path}.patterns`, "expected a mapping of patterns");
  const patterns = Object.fromEntries(Object.entries(raw.patterns).map(([name, pattern]) => {
    const at = `${path}.patterns.${name}`;
    const extras = new Map<number, Record<string, unknown>>();
    let input: unknown = pattern;
    if (isPlainObject(pattern) && Array.isArray(pattern.groove)) {
      input = { ...pattern, groove: pattern.groove.map((item: unknown, k: number) => {
        if (!isPlainObject(item) || (item.pan === undefined && item.vol === undefined)) return item;
        const { pan, vol, ...rest } = item;
        extras.set(k, { ...(pan === undefined ? {} : { pan }), ...(vol === undefined ? {} : { vol }) });
        return rest;
      }) };
    }
    const validated = validatePattern(input, at, undefined, kit) as SidSourcePattern & { groove?: unknown[] };
    if (!Array.isArray(validated.groove)) throw new SidSourceValidationError(at, "sampler voices play groove and drums patterns");
    for (const [k, extra] of extras) validated.groove[k] = { ...(validated.groove[k] as object), ...extra };
    return [name, validated];
  }));
  return { id, pool, ...(raw.instrument === undefined ? {} : { instrument: raw.instrument }), patterns };
}

function validatePattern(raw: unknown, path: string, meter: number | undefined, defaultKit?: Record<string, string>): SidSourcePattern {
  if (!isPlainObject(raw)) throw new SidSourceValidationError(path, "expected a pattern mapping (groove, motif or type: arpeggio)");
  // Copy first: numeric strings are stored as numbers, and the caller's object stays untouched.
  const p = { ...(raw as Record<string, any>) };
  if (p.bars !== undefined) {
    p.bars = requireNumber(p.bars, path + ".bars", { min: 1, max: MAX_SIDSOURCE_BARS, integer: true });
  }
  const keys = (base: Set<string>) => new Set([...base, "bars"]);
  if (p.motif !== undefined) {
    checkKeys(p, keys(MOTIF_KEYS), path);
    p.groove = compactTokens(requireText(p.motif, path + ".motif"), path + ".motif", defaultKit, requireText(p.root ?? "C3", path + ".root"));
    delete p.motif;
    delete p.root;
  }
  if (p.length !== undefined) if (p.length !== undefined) p.length = requireNumber(p.length, `${path}.length`, { min: rowMinimum, max: 64 });
  if (p.transpositions !== undefined) {
    if (!Array.isArray(p.transpositions) || p.transpositions.length === 0) {
      throw new SidSourceValidationError(`${path}.transpositions`, "expected a non-empty list of semitone offsets");
    }
    p.transpositions = p.transpositions.map((t: unknown, i: number) => requireNumber(t, `${path}.transpositions[${i}]`, { min: -48, max: 48, integer: true }));
  }
  if (p.fx !== undefined) {
    if (currentVersion === "1.9" && isPlainObject(p.fx)) p.fx = { ...p.fx };
    validatePatternFx(p.fx, `${path}.fx`);
  }
  if (p.gate_off !== undefined) p.gate_off = requireNumber(p.gate_off, `${path}.gate_off`, { min: 0, max: 255, integer: true });

  if (p.type !== undefined || p.notes !== undefined) {
    if (p.type !== undefined && p.type !== "arpeggio") {
      throw new SidSourceValidationError(`${path}.type`, `unknown pattern type ${describeValue(p.type)}; only 'arpeggio' is supported (a pattern with 'notes' is an arpeggio)`);
    }
    checkKeys(p, keys(ARP_KEYS), path);
    if (!Array.isArray(p.notes) || p.notes.length === 0) throw new SidSourceValidationError(`${path}.notes`, "expected a non-empty list of note names");
    p.notes.forEach((n: unknown, i: number) => requireNote(n, `${path}.notes[${i}]`));
    if (p.frame_rate !== undefined) requireNumber(p.frame_rate, `${path}.frame_rate`, { min: 1, max: 50, integer: true });
    checkPatternBars(p, undefined, meter, path);
    return p as SidSourcePatternArp;
  }
  if (p.groove !== undefined || p.drums !== undefined) {
    checkKeys(p, keys(GROOVE_KEYS), path);
    if (p.drums !== undefined && p.groove !== undefined) throw new SidSourceValidationError(`${path}.drums`, "use either groove or drums, not both");
    if (p.drums !== undefined) {
      const d = p.drums;
      if (!isPlainObject(d) || !(isPlainObject(d.kit) || (d.kit === undefined && defaultKit)) || typeof d.steps !== "string" || !Object.keys(d).every((k) => ["kit", "steps"].includes(k))) throw new SidSourceValidationError(`${path}.drums`, "expected { kit: { letter: instrument }, steps: 'k.h.s.h' }");
      const kit = (d.kit ?? defaultKit) as Record<string, unknown>;
      if (!Object.keys(kit).length || Object.keys(kit).some((k) => k.length !== 1 || !/^[a-z]$/i.test(k) || typeof kit[k] !== "string")) throw new SidSourceValidationError(`${path}.drums.kit`, "expected one-letter keys mapped to instrument names");
      p.groove = [...(d.steps.replace(/\s/g, ""))].map((ch: string, i: number) => {
        if (ch === ".") return "-";
        if (ch === "|") return "|";
        const inst = kit[ch];
        if (typeof inst !== "string") throw new SidSourceValidationError(`${path}.drums.steps[${i}]`, `no kit instrument for ${describeValue(ch)}`);
        return { note: "C3", inst, kitNote: true };
      });
      delete p.drums;
    }
    if (typeof p.groove === "string") p.groove = compactTokens(p.groove, path + ".groove", defaultKit);
    else if (Array.isArray(p.groove)) p.groove = p.groove.flatMap((value: unknown) => typeof value === "string"
      ? compactTokens(value, path + ".groove", defaultKit) : [value]);
    checkPatternBars(p, p.groove, meter, path);
    if (!Array.isArray(p.groove) || p.groove.length === 0) throw new SidSourceValidationError(`${path}.groove`, "expected a non-empty list of notes, '-' rests or '~' ties");
    // An unquoted ~ in YAML is null; it is the tie token, so read it as one.
    p.groove = p.groove.map((n: unknown) => (n === null ? "~" : n));
    p.groove = p.groove.map((n: unknown, i: number) => {
      if (isPlainObject(n)) {
        const entry = { ...n };
        const np = `${path}.groove[${i}]`;
        if (entry.chord !== undefined) {
          checkKeys(entry, new Set(["chord", "arp", "speed", "inst", "len", "legato", "level", "accented", "glide", "late", "late_beats", "fermata"]), np);
          parseChordArp({ chord: entry.chord, arp: entry.arp, speed: entry.speed }, np);
        } else if (currentVersion === "1.9" && typeof entry.note === "string" && isRestToken(entry.note.trim()) &&
          (entry.set !== undefined || entry.late !== undefined)) {
          checkKeys(entry, new Set(["note", "len", "fermata", "late", "set"]), np);
          entry.note = "-";
          if (entry.late !== undefined) use19("late on rests", np + ".late");
          if (entry.set !== undefined) {
            use19("set on notes and rests", np + ".set");
            entry.set = parseSet(entry.set, np, "rest");
          }
        } else if (entry.set === undefined && typeof entry.note === "string" && (isTieToken(entry.note.trim()) || isRestToken(entry.note.trim())) && (entry.len !== undefined || entry.fermata !== undefined)) {
          // A rest or tie with a length of its own (1.8).
          checkKeys(entry, new Set(["note", "len", "fermata"]), np);
          entry.note = isTieToken(entry.note.trim()) ? "~" : "-";
        } else if (typeof entry.note === "string" && isTieToken(entry.note.trim())) {
          if (currentVersion === "1.9" && entry.late !== undefined) throw new SidSourceValidationError(np + ".late", "late needs a note or a rest");
          // A tie in object form carries `set` and nothing else before 1.8.
          if (entry.set === undefined) throw new SidSourceValidationError(np, "a tie in object form carries set; write \"~\" for a plain tie");
          useFeature("set", np);
          checkKeys(entry, new Set(currentVersion !== "1.7" ? ["note", "set", "len"] : ["note", "set"]), np, "a tie with set has no other fields; its length is the pattern length");
          return { note: "~", set: parseSet(entry.set, np, "tie"),
            ...(entry.len === undefined ? {} : { len: requireNumber(entry.len, `${np}.len`, { min: rowMinimum, max: 64 }) }) };
        } else {
          if (entry.set !== undefined) useFeature("set", np);
          checkKeys(entry, new Set(["note", "inst", "len", "legato", "portamento", "slide_from", ...["bend", "gate_off", "level", "accented", "glide", "kitNote"], ...["vibrato"], ...["set"], "cents", "late", "late_beats", "portamento_beats", "fermata"]), np);
          requireNote(entry.note, `${np}.note`);
          // A per-note vibrato merges over the instrument's or pattern's; the compiler checks the result.
          if (entry.vibrato !== undefined) entry.vibrato = parseVibrato(entry.vibrato, np + ".vibrato", false);
          if (entry.set !== undefined) {
            if (entry.legato !== true) {
              // Older versions keep the message that they had for this form.
              if (currentVersion !== "1.9") throw new SidSourceValidationError(np, "set is allowed on a tie (\"~\") or a legato note; a new note takes these values from its instrument");
              use19("set on notes and rests", np + ".set");
            }
            entry.set = parseSet(entry.set, np, entry.legato === true ? "legato" : "note");
          }
        }
        if (entry.inst !== undefined && typeof entry.inst !== "string") throw new SidSourceValidationError(`${path}.groove[${i}].inst`, "expected an instrument name");
        if (entry.level !== undefined) entry.level = parseLevel(entry.level, np + ".level");
        if (entry.len !== undefined) if (entry.len !== undefined) entry.len = requireNumber(entry.len, `${path}.groove[${i}].len`, { min: rowMinimum, max: 64 });
        if (entry.cents !== undefined) entry.cents = requireNumber(entry.cents, `${np}.cents`, { min: -100, max: 100 });
        if (entry.late !== undefined) entry.late = requireNumber(entry.late, `${np}.late`, { min: -64, max: 64, integer: true });
        if (entry.fermata !== undefined) entry.fermata = requireBeats(entry.fermata, `${np}.fermata`, { min: 0, max: 64, exclusiveMin: true });
        for (const key of ["legato", "accented", "glide"]) {
          if (entry[key] !== undefined && typeof entry[key] !== "boolean") throw new SidSourceValidationError(`${path}.groove[${i}].${key}`, "expected a boolean");
        }
        if (entry.portamento !== undefined) entry.portamento = parsePortamento(entry.portamento, `${path}.groove[${i}].portamento`);
        if (entry.slide_from !== undefined) requireNote(entry.slide_from, `${path}.groove[${i}].slide_from`);
        if (entry.bend !== undefined) {
          if (entry.slide_from !== undefined || entry.portamento !== undefined) {
            throw new SidSourceValidationError(np, "use bend or slide_from/portamento for one note");
          }
          const bp = `${np}.bend`;
          const bend = requireObject(entry.bend, bp, ["to", "cents", "frames", "beats"]);
          const to = typeof bend.to === "number" || (typeof bend.to === "string" && /^[+-]?\d+$/.test(bend.to))
            ? requireNumber(bend.to, `${bp}.to`, { min: -48, max: 48, integer: true })
            : (requireNote(bend.to, `${bp}.to`), String(bend.to));
          entry.bend = bend.beats === undefined ? { to, frames: requireNumber(bend.frames, `${bp}.frames`, { min: 1, max: 255, integer: true }), ...(bend.cents ? { cents: bend.cents } : {}) }
            : { to, beats: bend.beats, ...(bend.cents ? { cents: bend.cents } : {}) };
        }
        if (entry.gate_off !== undefined) {
          entry.gate_off = requireNumber(entry.gate_off, `${np}.gate_off`, { min: 0, max: 255, integer: true });
        }
        return entry;
      }
      const tok = requireText(n, `${path}.groove[${i}]`).trim();
      const note = tok.split("@")[0]!;
      if (tok.endsWith("@arp")) parseChordArp({ chord: tok.slice(0, -4) }, `${path}.groove[${i}]`);
      else if (!isRestToken(tok) && !isTieToken(tok)) requireNote(note, `${path}.groove[${i}]`);
      return n;
    });
    checkSetAfterRest(p.groove, path);
    return p as SidSourcePatternGroove;
  }
  if (p.motif !== undefined) {
    checkKeys(p, MOTIF_KEYS, path);
    if (p.root !== undefined) requireNote(p.root, `${path}.root`);
    parseMotif(requireText(p.motif, path + ".motif"), p.root === undefined ? "C3" : String(p.root), `${path}.motif`);
    return p as SidSourcePatternMotif;
  }
  throw new SidSourceValidationError(path, "a pattern needs 'groove', 'drums', 'motif' or 'type: arpeggio' with 'notes'");
}

/**
 * Checks a vibrato mapping. `fade` is the number of frames over which the depth rises from 0 after
 * the delay. A per-note override may omit depth and rate, which then come from the instrument or pattern.
 */
export function parseVibrato(raw: unknown, path: string, complete = true): Record<string, number> {
  // Depth_reg, the depth in frequency-register units, replaces depth.
  if (isPlainObject(raw) && raw.depth_reg !== undefined) useFeature("depthReg", path + ".depth_reg");
  const v = requireObject(raw, path, ["depth", "rate", "delay", "fade", "depth_reg", "period", "rise"]);
  for (const field of ["period", "rise"]) if (v[field] !== undefined) since19(`${path}.${field}`);
  const exact = v.period !== undefined;
  if (exact && v.rate !== undefined) throw new SidSourceValidationError(path, "use rate or period");
  if (exact && v.fade !== undefined) throw new SidSourceValidationError(path + ".fade", "vibrato.fade needs rate");
  if (exact && (v.depth !== undefined || complete && v.depth_reg === undefined)) {
    throw new SidSourceValidationError(path + ".period", "vibrato.period needs depth_reg");
  }
  const out: Record<string, number> = {};
  if (v.depth_reg !== undefined) {
    if (v.depth !== undefined) throw new SidSourceValidationError(path, "depth and depth_reg exclude each other");
    out.depth_reg = requireNumber(v.depth_reg, `${path}.depth_reg`, { min: 1, max: 4095, integer: true });
  } else if (complete && !exact || v.depth !== undefined) out.depth = requireNumber(v.depth, `${path}.depth`, { min: 0.03, max: 6 });
  // At about 50 player calls per second, faster rates sample too few points per cycle (25 Hz lands on zero crossings).
  if (exact) {
    use19("vibrato.period", path + ".period");
    out.period = recordFrameTime(out, v.period, path + ".period", 0, undefined, true);
  }
  if (v.rise !== undefined) {
    use19("vibrato.period", path + ".rise");
    out.rise = recordFrameTime(out, v.rise, path + ".rise", 0);
  }
  if (complete && !exact || v.rate !== undefined) out.rate = requireNumber(v.rate, `${path}.rate`, { min: 0.2, max: 12 });
  if (v.delay !== undefined) out.delay = requireNumber(v.delay, `${path}.delay`, { min: 0, max: 255, integer: true });
  if (v.fade !== undefined) out.fade = requireNumber(v.fade, `${path}.fade`, { min: 1, max: 255, integer: true });
  checkExactVibrato(out, path, complete);
  return out;
}

function validatePatternFx(raw: unknown, path: string): void {
  if (!isPlainObject(raw)) throw new SidSourceValidationError(path, "expected a mapping");
  const fx = raw as Record<string, any>;
  checkKeys(fx, PATTERN_FX_KEYS, path);
  if (fx.vibrato !== undefined) {
    const vibrato = parseVibrato(fx.vibrato, `${path}.vibrato`);
    if (currentVersion === "1.9" && (vibrato.period !== undefined || vibrato.rise !== undefined)) fx.vibrato = vibrato;
  }
  if (fx.pwm_sweep !== undefined) {
    const v = requireObject(fx.pwm_sweep, `${path}.pwm_sweep`, ["depth", "speed"]);
    requireNumber(v.depth, `${path}.pwm_sweep.depth`, { min: 0, max: 2047, exclusiveMin: true });
    requireNumber(v.speed, `${path}.pwm_sweep.speed`, { min: 0, max: 25, exclusiveMin: true });
  }
  if (isPlainObject(fx.slide) && fx.slide.add !== undefined) {
    useFeature("slideAdd", `${path}.slide`);
    parseSlideAdd(fx.slide, `${path}.slide`);
  } else if (isPlainObject(fx.slide) && fx.slide.wrap !== undefined) {
    throw new SidSourceValidationError(`${path}.slide.wrap`, "wrap applies only to slide: { add }");
  } else if (fx.slide !== undefined) {
    const v = requireObject(fx.slide, `${path}.slide`, ["depth", "speed"]);
    const d = requireNumber(v.depth, `${path}.slide.depth`, { min: -24, max: 24, integer: true });
    if (d === 0) throw new SidSourceValidationError(`${path}.slide.depth`, "must not be 0");
    requireNumber(v.speed, `${path}.slide.speed`, { min: 1, max: 255, integer: true });
  }
  if (fx.filter_mod !== undefined) {
    const { sweep, amount, unit } = parseFilterMod(fx.filter_mod, `${path}.filter_mod`);
    if (currentVersion === "1.9" && unit === "beats") fx.filter_mod = { sweep, beats: amount };
  }
}

const GLOBAL_SET_FIELDS = ["filtertable", "cutoff", "resonance", "type", "route", "voice3_off", "volume"];
const SET_FIELDS = ["adsr", "wave", "gate", "ring", "sync", "test", "pulse_width", "vibrato", "slide", "portamento", "wavetable", "pulsetable", "filtertable", "cutoff", "resonance", "type", "route", "voice3_off", "volume"];

/**
 * Parses the `set` mapping of a groove entry at `np`. `legato` is true for a legato note (a pitch change),
 * the only entry on which `set.portamento` is allowed.
 */
function parseSet(raw: unknown, np: string, entry: "tie" | "legato" | "note" | "rest"): SidSourceSetFields {
  if (!isPlainObject(raw) || !Object.keys(raw).length) throw new SidSourceValidationError(np, "set needs at least one field");
  for (const key of Object.keys(raw)) {
    if (!SET_FIELDS.includes(key)) throw new SidSourceValidationError(currentVersion === "1.9" ? `${np}.set.${key}` : np, `set.${key}: unknown field; allowed: ${SET_FIELDS.join(", ")}`);
  }
  const sp = np + ".set";
  const out: SidSourceSetFields = {};
  for (const field of Object.keys(raw)) {
    if (entry !== "rest" && entry !== "note" || GLOBAL_SET_FIELDS.includes(field)) continue;
    const path = `${sp}.${field}`;
    if (entry === "note" && field === "pulsetable" && raw[field] === "pause") {
      throw new SidSourceValidationError(path, "a table that starts has nothing to hold; pause it on a tie or a legato note");
    }
    throw new SidSourceValidationError(path, entry === "rest" ? `set.${field} needs a sounding note` : `set.${field} belongs to the voice; on a new note write it in with`);
  }
  if (raw.adsr !== undefined) out.adsr = parseAdsr(raw.adsr, sp + ".adsr");
  if (raw.wave !== undefined) {
    const wave = requireText(raw.wave, sp + ".wave");
    if (/noise\+|\+noise/.test(wave)) throw new SidSourceValidationError(sp + ".wave", "noise combined with another waveform can lock the noise register; use noise alone");
    if (wave !== "none" && !WAVETABLE_WAVES.has(wave)) throw new SidSourceValidationError(sp + ".wave", "unknown wavetable waveform");
    out.wave = wave;
  }
  for (const flag of ["gate", "ring", "sync", "test", "voice3_off"] as const) {
    if (raw[flag] === undefined) continue;
    if (typeof raw[flag] !== "boolean") throw new SidSourceValidationError(`${sp}.${flag}`, "expected a boolean");
    out[flag] = raw[flag] as boolean;
  }
  if (raw.pulse_width !== undefined) {
    const width = requireNumber(raw.pulse_width, sp + ".pulse_width", { min: 0, max: 4094 });
    if (width > 1 && !Number.isInteger(width)) throw new SidSourceValidationError(sp + ".pulse_width", "expected fraction 0 < x <= 1 or integer 0..4094");
    out.pulse_width = width === 0 ? 0 : width <= 1 ? fractionToPulseWidth(width) : width;
  }
  if (raw.vibrato !== undefined) out.vibrato = raw.vibrato === false ? false : parseVibrato(raw.vibrato, sp + ".vibrato", true);
  if (raw.slide !== undefined) {
    if (raw.slide === false) out.slide = false;
    else {
      if (!isPlainObject(raw.slide) || raw.slide.add === undefined) throw new SidSourceValidationError(sp + ".slide", "expected { add, wrap } or false");
      out.slide = parseSlideAdd(raw.slide, sp + ".slide");
    }
  }
  if (raw.portamento !== undefined) {
    if (entry !== "legato") throw new SidSourceValidationError(np, "set.portamento needs a pitch change; use it on a legato note");
    out.portamento = parsePortamentoAdd(raw.portamento, sp + ".portamento");
  }
  for (const kind of TABLE_KINDS) {
    if (raw[kind] === undefined) continue;
    if (kind === "pulsetable" && raw[kind] === "pause") {
      since19(sp + ".pulsetable", "pulsetable: pause");
      use19("set.pulsetable: pause", sp + ".pulsetable");
      out.pulsePause = true;
      continue;
    }
    const ref = parseRefFields(raw[kind], `${sp}.${kind}`);
    const target = tableLookup?.(kind, ref.use);
    const steps = target?.steps.length;
    if (kind === "filtertable" && target?.delay !== undefined) {
      throw new SidSourceValidationError(sp + ".filtertable", "set.filtertable starts a table in the call of its entry; this table has delay. Remove delay or start it with a note");
    }
    if (steps === undefined) throw new SidSourceValidationError(np, `set.${kind}.use: no instrument or table named ${JSON.stringify(ref.use)} has a ${kind}`);
    if (ref.step >= steps) throw new SidSourceValidationError(np, `set.${kind}.step: ${ref.step} is past the last step (${steps - 1})`);
    out[kind] = ref;
  }
  if (raw.cutoff !== undefined) out.cutoff = parseCutoff(raw.cutoff, sp + ".cutoff");
  if (raw.resonance !== undefined) out.resonance = requireNumber(raw.resonance, sp + ".resonance", { min: 0, max: 15, integer: true });
  if (raw.type !== undefined) out.type = parseFilterType(raw.type, sp + ".type", false);
  if (raw.route !== undefined) out.route = parseStepRoute(raw.route, sp + ".route");
  if (currentVersion === "1.9" && out.filtertable && (out.route !== undefined || out.voice3_off !== undefined)) {
    throw new SidSourceValidationError(sp, "set.route and set.voice3_off cannot be combined with set.filtertable; put them on the table's step");
  }
  if (raw.volume !== undefined) out.volume = requireNumber(raw.volume, sp + ".volume", { min: 0, max: 15, integer: true });
  return out;
}

/**
 * A tie after a rest is a rest, so `set` on it has no note to change. This checks the case inside one
 * pattern; a tie with `set` at the start of a pattern depends on what plays before it and is checked by the compiler.
 */
function checkSetAfterRest(groove: unknown[], path: string): void {
  let sounding: boolean | undefined;
  groove.forEach((entry, i) => {
    if (isPlainObject(entry)) {
      if (entry.chord === undefined && isRestToken(String(entry.note))) sounding = false;
      else if (entry.chord !== undefined || !isTieToken(String(entry.note))) sounding = true;
      else if (entry.set !== undefined && sounding === false) throw new SidSourceValidationError(`${path}.groove[${i}]`, "set on a tie after a rest: there is no sounding note");
    } else {
      const token = String(entry).trim();
      if (isRestToken(token)) sounding = false;
      else if (!isTieToken(token)) sounding = true;
    }
  });
}

export interface FilterModSpec { sweep: number; amount: number; unit: "steps" | "beats" | "bars" | "frames" }

/** Parses `{ sweep: "+500 over 8 steps" }` or `{ sweep: 500, steps: 8 }`. */
export function parseFilterMod(raw: unknown, path: string): FilterModSpec {
  const v = requireObject(raw, path, ["sweep", "steps", "beats", "bars", "frames"]);
  const durations = (["steps", "beats", "bars", "frames"] as const).filter((unit) => v[unit] !== undefined);
  if (durations.length > 1) throw new SidSourceValidationError(path, "choose one sweep duration");
  if (typeof v.sweep === "string" && !Number.isFinite(Number(v.sweep.trim()))) {
    const m = /^\s*([+-]?\d+(?:\.\d+)?)\s*(?:over\s+(\d+(?:\.\d+|\/\d+)?)\s*(steps?|beats?|bars?|frames?))?\s*$/i.exec(v.sweep);
    if (!m) throw new SidSourceValidationError(`${path}.sweep`, `expected e.g. "+500 over 8 steps", got ${describeValue(v.sweep)}`);
    const sweep = Number(m[1]);
    if (durations.length) throw new SidSourceValidationError(path, "the sweep text already supplies its duration");
    const unit = (m[3] ? m[3].toLowerCase().replace(/s$/, "") + "s" : "steps") as FilterModSpec["unit"];
    const amount = m[2]?.includes("/") && unit === "beats"
      ? requireBeats(m[2], path + ".sweep", { min: 0, exclusiveMin: true }) : Number(m[2]);
    return checkFilterMod({ sweep, amount, unit }, path);
  }
  const sweep = requireNumber(v.sweep, `${path}.sweep`, { min: -2047, max: 2047 });
  for (const unit of durations) {
    if (v[unit] !== undefined) return checkFilterMod({ sweep, amount: (unit === "beats" ? requireBeats : requireNumber)(v[unit], `${path}.${unit}`, { min: 0, exclusiveMin: true }), unit }, path);
  }
  return checkFilterMod({ sweep, amount: 1, unit: "steps" }, path);
}

function checkFilterMod(spec: FilterModSpec, path: string): FilterModSpec {
  if (Math.abs(spec.sweep) > 2047) throw new SidSourceValidationError(`${path}.sweep`, "must be within -2047..2047 cutoff units");
  if (!(spec.amount > 0)) throw new SidSourceValidationError(path, "sweep duration must be positive");
  return spec;
}

function parseGlobalFx(raw: unknown, path: string): Record<string, unknown> {
  if (raw === undefined || raw === null) return {};
  if (!isPlainObject(raw)) throw new SidSourceValidationError(path, "expected a mapping");
  const fx = { ...(raw as Record<string, any>) };
  checkKeys(fx, GLOBAL_FX_KEYS, path);
  if (fx.reverb_sim !== undefined) {
    const v = { ...requireObject(fx.reverb_sim, `${path}.reverb_sim`, ["depth", "delay_frames"]) };
    fx.reverb_sim = v;
    requireNumber(v.depth, `${path}.reverb_sim.depth`, { min: 0, max: 1, exclusiveMin: true });
    v.delay_frames = requireNumber(v.delay_frames, `${path}.reverb_sim.delay_frames`, { min: 1, max: 50, integer: true });
  }
  if (fx.filter_env !== undefined) fx.filter_env = parseFilterEnv(fx.filter_env, `${path}.filter_env`);
  return fx;
}

function parseFilterEnv(raw: unknown, path: string): Record<string, unknown> {
  const v = requireObject(raw, path, ["cutoff_base", "sweep", "speed", "resonance", "type", "voices"]);
  v.cutoff_base = parseCutoff(v.cutoff_base, `${path}.cutoff_base`);
  if (v.sweep !== undefined) requireNumber(v.sweep, `${path}.sweep`, { min: -2047, max: 2047 });
  const speed = v.speed === undefined ? undefined : requireBeats(v.speed, `${path}.speed`, { min: 0, max: 1024, exclusiveMin: true });
  if (v.resonance !== undefined) requireNumber(v.resonance, `${path}.resonance`, { min: 0, max: 15, integer: true });
  if (typeof v.type === "string" && v.type.toLowerCase() === "lowpass+bandpass") useFeature("lowpassBandpass", path + ".type");
  else if (v.type !== undefined && !["lowpass", "bandpass", "highpass"].includes(requireText(v.type, path + ".type").toLowerCase())) {
    throw new SidSourceValidationError(`${path}.type`, "expected lowpass, bandpass or highpass");
  }
  if (v.voices !== undefined) {
    if (!Array.isArray(v.voices)) throw new SidSourceValidationError(`${path}.voices`, "expected a list of voice ids");
    v.voices.forEach((id: unknown, i: number) => requireNumber(id, `${path}.voices[${i}]`, { min: 1, max: 3, integer: true }));
  }
  return currentVersion === "1.9" && speed !== undefined ? { ...v, speed } : v;
}

/** Waveform spellings that name the same waveform: the short names and their long forms. */
export const SIDSOURCE_WAVEFORM_ALIASES: Readonly<Record<string, Waveform>> = { saw: "sawtooth", tri: "triangle" };

function normalizeWaveform(w: Waveform): Waveform {
  return SIDSOURCE_WAVEFORM_ALIASES[w] ?? w;
}

const LAYER_KEY = /^(?:v|voice)?([1-9]|[12][0-9]|30)$/i;

const LEVELS: Record<string, number> = { pp: 4, p: 6, mp: 8, mf: 10, f: 12, ff: 15 };
function parseLevel(raw: unknown, path: string): number {
  return typeof raw === "string" && hasOwn(LEVELS, raw) ? LEVELS[raw]! :
    requireNumber(raw, path, { min: 1, max: 15, integer: true });
}

function parseAdsr(raw: unknown, path: string): [number, number, number, number] {
  if (!Array.isArray(raw) || raw.length !== 4) throw new SidSourceValidationError(path, "expected four ADSR nibbles");
  return raw.map((n, i) => requireNumber(n, `${path}[${i}]`, { min: 0, max: 15, integer: true })) as [number, number, number, number];
}

function normalizeKit(raw: unknown, path: string): Record<string, string> {
  if (!isPlainObject(raw) || !Object.keys(raw).length) throw new SidSourceValidationError(path, "expected kit keys mapped to instruments");
  for (const [key, instrument] of Object.entries(raw)) {
    if (!/^[A-Za-z]$/.test(key) || key.toUpperCase() in CHORD_QUALITIES || /^[A-Ga-g]$/.test(key) || typeof instrument !== "string") {
      throw new SidSourceValidationError(path + "." + key, "use a one-letter key that is not a note, chord, rest or tie: a to g, r, m and M are taken, so name a clap or cymbal for example p, x or z");
    }
  }
  return { ...raw } as Record<string, string>;
}

export function compactTokens(text: string, path: string, kit?: Record<string, string>, motifRoot?: string): unknown[] {
  const entries: unknown[] = [];
  let inSlur = false;
  let first = true;
  for (const token of text.match(/[()|]|[^\s,()|]+/g) ?? []) {
    if (token === "(") {
      if (inSlur) throw new SidSourceValidationError(path, "slurs cannot nest");
      inSlur = first = true;
    } else if (token === ")") {
      if (!inSlur || first) throw new SidSourceValidationError(path, "unmatched or empty slur");
      inSlur = false;
    } else if (token === "|" || isRestToken(token) || isTieToken(token)) {
      entries.push(token);
    } else {
      const match = /^(\/?)([^!@]+)(!?)(?:@([^@!]+))?$/.exec(token);
      if (!match) throw new SidSourceValidationError(path, /^[!@*]/.test(token) ? `${token} stands alone; it belongs to one note, as in (C4! D4)` : `invalid note token ${token}; use [/ ]NOTE[!][@inst] without spaces`);
      const [, slash, note, accent, instrument] = match;
      const inst = kit?.[note!];
      const flags = { ...(inSlur && !first ? { legato: true } : {}),
        ...(slash ? { glide: true } : {}), ...(accent ? { accented: true } : {}) };
      if (inst) entries.push({ note: "C3", inst, kitNote: true, ...flags });
      else if (instrument === "arp") entries.push({ chord: note, ...flags });
      else if (motifRoot === undefined || noteNameToMidi(note!) !== undefined) {
        entries.push(Object.keys(flags).length || motifRoot !== undefined ? { note, ...(instrument ? { inst: instrument } : {}), ...flags } : token);
      }
      else {
        const midis = parseMotif(note!, motifRoot, path, true) as number[];
        midis.forEach((midi, i) => entries.push({ note: midiToNoteName(midi), ...(instrument ? { inst: instrument } : {}),
          ...flags, ...(inSlur && i > 0 ? { legato: true } : {}) }));
      }
      first = false;
    }
  }
  if (inSlur) throw new SidSourceValidationError(path, "unclosed slur");
  return entries;
}

/** Beats of each `|` group of a pattern, kept until the sections that play the pattern are known. */
const barGroups = new WeakMap<object, number[]>();
/** JSON path of each validated pattern, for errors raised after the timeline is known. */
const patternPaths = new WeakMap<object, string>();

function checkPatternBars(pattern: any, groove: any, meter: number | undefined, path: string): void {
  const len = Number(pattern.length ?? 1);
  if (Array.isArray(groove)) {
    let beats = 0;
    let total = 0;
    let group = 1;
    const lined = groove.includes("|");
    const groups: number[] = [];
    for (const entry of [...groove, "|"]) {
      if (entry === "|") {
        if (lined && meter !== undefined && Math.abs(beats - meter) > 1e-8) throw new SidSourceValidationError(path, `group ${group} lasts ${beats} beats; expected ${meter}`);
        groups.push(beats);
        group++;
        total += beats;
        beats = 0;
      } else beats += Number(entry?.len ?? len);
    }
    if (lined) pattern.groove = groove.filter((entry) => entry !== "|");
    if (lined && meter === undefined) barGroups.set(pattern, groups);
    if (meter === undefined) patternPaths.set(pattern, path);
    if (meter !== undefined && pattern.bars !== undefined && Math.abs(total - meter * pattern.bars) > 1e-8) {
      throw new SidSourceValidationError(path, `pattern lasts ${total} beats; expected ${meter * pattern.bars}`);
    }
  } else if (meter === undefined) {
    patternPaths.set(pattern, path);
  } else if (pattern.bars !== undefined && Math.abs(patternBeats(pattern) - meter * pattern.bars) > 1e-8) {
    throw new SidSourceValidationError(path, `pattern lasts ${patternBeats(pattern)} beats; expected ${meter * pattern.bars}`);
  }
}

const METER_GROUPS: Record<string, number[]> = {
  "2/4": [1, 1], "3/4": [1, 1, 1], "4/4": [1, 1, 1, 1], "5/4": [3, 2],
  "6/8": [3, 3], "7/8": [2, 2, 3], "9/8": [3, 3, 3], "12/8": [3, 3, 3, 3],
};

function meterOf(beats: number): SidSourceMeter {
  const sig = `${beats}/4`;
  return { sig, beats, groups: METER_GROUPS[sig]! };
}

/** The groups of a time signature without a customary division: beats in x/2 and x/4, threes or twos and a last three otherwise. */
function defaultGroups(num: number, den: number): number[] {
  if (den <= 4) return Array(num).fill(1);
  if (num % 3 === 0) return Array(num / 3).fill(3);
  if (num % 2 === 0) return Array(num / 2).fill(2);
  return num === 1 ? [1] : [...Array((num - 3) / 2).fill(2), 3];
}

/** Parses `3`, `4`, `"7/8"` or `{ sig: "7/8", groups: [2, 2, 3] }`. Groups count eighths in x/8 and quarters in x/4. */
function parseMeter(raw: unknown, path: string): SidSourceMeter {
  if (raw === 3 || raw === 4 || raw === "3" || raw === "4") return meterOf(Number(raw));
  const value = isPlainObject(raw) ? requireObject(raw, path, ["sig", "groups"]) : { sig: raw };
  const sig = typeof value.sig === "string" ? value.sig.trim() : undefined;
  const free = currentVersion !== "1.7" && sig !== undefined ? /^([1-9]|[12]\d|3[0-2])\/(2|4|8|16)$/.exec(sig) : null;
  if (currentVersion !== "1.7" && !free) {
    throw new SidSourceValidationError(isPlainObject(raw) ? path + ".sig" : path, `expected 3, 4 or a time signature such as "7/8", with 1 to 32 over 2, 4, 8 or 16`);
  }
  if (sig === undefined || (!free && !hasOwn(METER_GROUPS, sig))) {
    throw new SidSourceValidationError(isPlainObject(raw) ? path + ".sig" : path, `expected 3, 4 or one of ${Object.keys(METER_GROUPS).join(", ")}`);
  }
  const [num, den] = sig.split("/").map(Number) as [number, number];
  let groups = METER_GROUPS[sig] ?? defaultGroups(num, den);
  if (value.groups !== undefined) {
    if (!Array.isArray(value.groups) || !value.groups.length) throw new SidSourceValidationError(path + ".groups", "expected a list of group sizes");
    groups = value.groups.map((n: unknown, i: number) => requireNumber(n, `${path}.groups[${i}]`, { min: 1, max: num, integer: true }));
    if (groups.reduce((a, b) => a + b, 0) !== num) {
      throw new SidSourceValidationError(path + ".groups", `the groups add up to ${groups.reduce((a, b) => a + b, 0)}; ${sig} needs ${num} ${({ 2: "halves", 4: "quarters", 8: "eighths", 16: "sixteenths" } as Record<number, string>)[den]}`);
    }
  }
  return { sig, beats: num * 4 / den, groups };
}

/** Quarter notes per bar in a timeline entry. */
export function sectionBarBeats(section: Pick<SidSourceTimelineSection, "meter">, songMeter: number): number {
  return section.meter?.beats ?? songMeter;
}

/**
 * Beat position of every bar line of the song, from the start of bar 1 to the end of the last bar, following the
 * metre of each section. The timeline repeats or is cut at `lengthBars` as during playback.
 */
export function barStartBeats(timeline: SidSourceTimelineSection[], lengthBars: number, songMeter: number): number[] {
  const starts = [0];
  let beat = 0;
  for (let bar = 0, i = 0; bar < lengthBars; i++) {
    const section = timeline[i % timeline.length]!;
    const bars = Math.min(section.bars, lengthBars - bar);
    const beats = sectionBarBeats(section, songMeter);
    for (let b = 1; b <= bars; b++) starts.push(beat + b * beats);
    beat += bars * beats;
    bar += bars;
  }
  return starts;
}

/** Checks the bar lines and `bars` of every pattern against the metre of each section that plays it. */
function checkSectionBarLines(timelines: Array<{ timeline: SidSourceTimelineSection[]; path: string }>, voices: SidSourceVoice[],
  digis: NonNullable<ParsedSidSource["digiVoices"]>, songMeter: SidSourceMeter): void {
  const owners = [
    ...voices.map((voice) => ({ key: `v${voice.id}`, patterns: voice.patterns ?? {} })),
    ...digis.map((digi) => ({ key: digi.id, patterns: digi.patterns })),
  ];
  const seen = new Set<string>();
  for (const owner of owners) {
    const used = new Set<string>();
    timelines.forEach(({ timeline, path }) => timeline.forEach((section, i) => {
      const ref = section.layers[owner.key];
      if (ref === undefined) return;
      const meter = section.meter ?? songMeter;
      for (const item of parseLayerSequence(ref, Object.keys(owner.patterns), `${path}[${i}].layers.${owner.key}`).items) {
        if (!item.pattern) continue;
        used.add(item.pattern);
        const key = `${owner.key}:${item.pattern}:${meter.sig}`;
        if (seen.has(key)) continue;
        seen.add(key);
        checkBarsInMeter(owner.patterns[item.pattern]!, item.pattern, meter,
          `section ${JSON.stringify(section.section || `#${i + 1}`)} (${path}[${i}]) plays it in ${meter.sig}`);
      }
    }));
    for (const [name, pattern] of Object.entries(owner.patterns)) {
      if (!used.has(name)) checkBarsInMeter(pattern, name, songMeter, `the song metre is ${songMeter.sig}`);
    }
  }
}

function checkBarsInMeter(pattern: SidSourcePattern, name: string, meter: SidSourceMeter, context: string): void {
  const path = patternPaths.get(pattern) ?? "$.voices";
  const groups = barGroups.get(pattern);
  const wrong = groups?.findIndex((beats) => Math.abs(beats - meter.beats) > 1e-8) ?? -1;
  if (wrong >= 0) {
    throw new SidSourceValidationError(path, `pattern ${name}: group ${wrong + 1} lasts ${groups![wrong]} beats; ${context}, which needs ${meter.beats} beats per bar`);
  }
  const total = patternBeats(pattern);
  if (pattern.bars !== undefined && Math.abs(total - meter.beats * pattern.bars) > 1e-8) {
    throw new SidSourceValidationError(path, `pattern ${name} lasts ${total} beats; ${context}, which needs ${meter.beats * pattern.bars} beats for ${pattern.bars} bars`);
  }
}

export function patternBeats(pattern: SidSourcePattern): number {
  const len = pattern.length ?? 1;
  if ("groove" in pattern) return pattern.groove.reduce((sum, entry) => sum + (typeof entry === "object" ? Number(entry.len ?? len) : len), 0);
  if ("notes" in pattern) return pattern.frame_rate === undefined ? pattern.notes.length * len : len;
  return parseMotif((pattern as SidSourcePatternMotif).motif!, (pattern as SidSourcePatternMotif).root ?? "C3", "$.pattern").length * len;
}

export function parseLayerSequence(ref: string, patterns: string[], path: string): { items: LayerRef[]; sequence: boolean } {
  const sequence = !patterns.includes(ref) && /[\s*()]/.test(ref);
  const parse = (item: string) => {
    const layer = parseLayerRef(item, patterns);
    if (layer.pattern !== null && !patterns.includes(layer.pattern)) {
      throw new SidSourceValidationError(path, `pattern ${describeValue(item)} is not defined${patterns.length ? ` (known: ${patterns.join(", ")})` : ""}`);
    }
    if (sequence && layer.fade) throw new SidSourceValidationError(path, "use a section level ramp to fade a sequence");
    return layer;
  };
  if (!sequence) return { items: [parse(ref)], sequence };
  const tokens = ref.match(/[()]|\*[^\s()*]*|[^\s()*]+/g) ?? [];
  let pos = 0;
  const read = (nested: boolean): LayerRef[] => {
    const result: LayerRef[] = [];
    while (pos < tokens.length && tokens[pos] !== ")") {
      const token = tokens[pos++]!;
      if (token.startsWith("*") || (nested && token === "(")) throw new SidSourceValidationError(path, "invalid sequence or nested group");
      const group = token === "(";
      const items = group ? read(true) : [parse(token)];
      if (group && (tokens[pos++] !== ")" || !items.length || !tokens[pos]?.startsWith("*"))) {
        throw new SidSourceValidationError(path, "a sequence group needs a closing ')' and repeat count");
      }
      const count = tokens[pos]?.startsWith("*")
        ? requireNumber(tokens[pos++]!.slice(1), path, { min: 1, max: MAX_SIDSOURCE_BARS, integer: true }) : 1;
      if (result.length + items.length * count > 16_384) throw new SidSourceValidationError(path, "sequence is too long");
      for (let i = 0; i < count; i++) result.push(...items);
    }
    return result;
  };
  const items = read(false);
  if (pos !== tokens.length || !items.length) throw new SidSourceValidationError(path, "unmatched sequence parenthesis");
  return { items, sequence };
}

/** The most effects one document can define: the player holds one table row per effect and `sfx` takes the index in A. */
export const SIDSOURCE_MAX_EFFECTS = 32;
/** The most steps of one effect. */
export const SIDSOURCE_MAX_EFFECT_STEPS = 255;
/** Highest effect frequency in Hz that both the PAL and the NTSC frequency register can hold. */
export const SIDSOURCE_MAX_EFFECT_HZ = 3848;
const EFFECT_KEYS = new Set(["priority", "voices", "steps"]);
const EFFECT_STEP_KEYS = new Set(["freq", "wave", "pulse", "adsr", "gate", "filter", "wait"]);

/**
 * Parses `tuning`: `cents` shifts every note (-100 to 100) and `registers` maps note names (C0 to B7) to
 * exact 16-bit frequency register values, as integers or `$hhhh`. Both replace entries of the note table that the
 * player copies at init; no player code changes.
 */
function parseTuning(raw: unknown): NonNullable<ParsedSidSource["tuning"]> {
  const value = requireObject(raw, "$.tuning", ["cents", "registers"]);
  let classes: number[] | undefined;
  if (isPlainObject(value.cents)) {
    // A scale: cents per pitch class, the same in every octave.
    classes = Array(12).fill(0) as number[];
    const named = new Set<number>();
    for (const [name, offset] of Object.entries(value.cents)) {
      const path = `$.tuning.cents.${name}`;
      const midi = /^[A-G][#b]?$/.test(name) ? noteNameToMidi(`${name}4`) : undefined;
      if (midi === undefined) throw new SidSourceValidationError(path, "expected a note name without an octave, such as E or Bb");
      if (named.has(midi % 12)) throw new SidSourceValidationError(path, "the same key is given twice under two names");
      named.add(midi % 12);
      classes[midi % 12] = requireNumber(offset, path, { min: -100, max: 100 });
    }
  }
  const cents = value.cents === undefined || classes ? 0 : requireNumber(value.cents, "$.tuning.cents", { min: -100, max: 100 });
  const registers: Array<[number, number]> = [];
  if (value.registers !== undefined) {
    if (!isPlainObject(value.registers)) throw new SidSourceValidationError("$.tuning.registers", "expected a mapping from note names (C0 to B7) to register values");
    for (const [name, entry] of Object.entries(value.registers as Record<string, unknown>)) {
      const path = `$.tuning.registers.${name}`;
      const midi = noteNameToMidi(name);
      if (midi === undefined || midi < 12 || midi > 107) throw new SidSourceValidationError(path, "expected a note name from C0 to B7");
      const text = typeof entry === "string" ? entry.trim() : entry;
      const reg = typeof text === "string" ? (/^\$[0-9a-fA-F]{1,4}$/.test(text) ? Number.parseInt(text.slice(1), 16) : Number.NaN) : text;
      if (typeof reg !== "number" || !Number.isInteger(reg) || reg < 1 || reg > 0xffff) throw new SidSourceValidationError(path, "expected a frequency register value from 1 to 65535, such as $1CD6");
      registers.push([midi, reg]);
    }
  }
  return { cents, registers, ...(classes ? { classes } : {}) };
}

export const GLOBAL_TABLE_MAX_STEPS = 2048;

export interface GlobalTableStep {
  /** Values written to $D415 to $D418; a register without a value keeps the previous one. */
  d415?: number;
  d416?: number;
  d417?: number;
  d418?: number;
  /** Added to $D416 (modulo 256) in every call of the step. */
  d416Add?: number;
  calls: number;
}

export interface GlobalTable {
  steps: GlobalTableStep[];
  /** Step the table continues with after the last one; without it the last values are kept. */
  loop?: number;
  /** The SID register offsets ($15 to $18) that the table writes; the player computes the others as usual. */
  registers: number[];
  /** A 1.8 score: the player may store the table in its packed form. */
  packable?: boolean;
}

/**
 * Parses `global_table`, the per-call values of the filter and volume registers. The first step names every
 * register that the table sets, so that the table never depends on what the player computed. A loop continues with the values
 * that the registers hold at the end of the table.
 */
function parseGlobalTable(raw: unknown, packable: boolean, at = "$.global_table"): GlobalTable {
  const maxSteps = packable ? PACKED_GLOBAL_TABLE_MAX_STEPS : GLOBAL_TABLE_MAX_STEPS;
  rejectReserved(isPlainObject(raw) && raw.sid !== undefined, "global_table.sid", `${at}.sid`);
  const value = requireObject(raw, at, ["steps", "loop"]);
  if (!Array.isArray(value.steps) || !value.steps.length || value.steps.length > maxSteps) throw new SidSourceValidationError(`${at}.steps`, `expected a list of 1 to ${maxSteps} steps`);
  const names = ["d415", "d416", "d417", "d418"] as const;
  const steps = value.steps.map((entry: unknown, i: number) => {
    const path = `${at}.steps[${i}]`;
    const step = requireObject(entry, path, [...names, "d416_add", "calls"]);
    const out: GlobalTableStep = { calls: step.calls === undefined ? 1 : requireNumber(step.calls, `${path}.calls`, { min: 1, max: 255, integer: true }) };
    for (const name of names) if (step[name] !== undefined) out[name] = requireNumber(step[name], `${path}.${name}`, { min: 0, max: 255, integer: true });
    if (step.d416_add !== undefined) {
      if (step.d416 !== undefined) throw new SidSourceValidationError(path, "choose d416 or d416_add");
      out.d416Add = requireNumber(step.d416_add, `${path}.d416_add`, { min: -255, max: 255, integer: true });
    }
    return out;
  });
  const loop = value.loop === undefined ? undefined : requireNumber(value.loop, "$.global_table.loop", { min: 0, max: steps.length - 1, integer: true });
  const registers = names.map((name, r) => ({ name, r })).filter(({ name }) => steps.some((step) => step[name] !== undefined || (name === "d416" && step.d416Add !== undefined)));
  if (!registers.length) throw new SidSourceValidationError("$.global_table.steps", "no step sets a register");
  for (const { name } of registers) if (steps[0]![name] === undefined) throw new SidSourceValidationError("$.global_table.steps[0]", `the first step sets every register of the table; ${name} is missing`);
  return { steps, registers: registers.map(({ r }) => 0x15 + r), ...(packable ? { packable } : {}), ...(loop === undefined ? {} : { loop }) };
}

/**
 * `player.write_order`: the voices of a SID in the order in which a call writes them, with the filter and volume before or
 * behind. A list of more than three voices holds those of all SIDs.
 */
export type WriteOrder = readonly (number | "filter")[];

/** player options. */
export interface PlayerOptions {
  /** false removes the volume ramp over the first calls. */
  softStart: boolean;
  /** true: an idle voice (no note played yet) writes all its registers; false: none; "control": only its control register. */
  idleWrites: boolean | "control";
  /** 1.8: the registers of a call are written together, at the start of the next call. */
  steadyWrites?: boolean;
  /** 1.8: the control register of a voice is written before its envelope. */
  gateFirst?: boolean | "release";
  gateLast?: boolean;
  writeOrder?: WriteOrder;
  writeGap?: number;
  /** Skip BASIC housekeeping in the standalone CIA IRQ for dense high-rate scores. */
  fastIrq?: boolean;
  /** PAL raster line used by the standalone PRG installer. */
  rasterLine?: number;
  /** Register writes of the first player calls, in order; one entry per call. The song starts after the last one. */
  start?: Array<Array<{ reg: number; value: number }>>;
  /** Register writes that init makes after clearing the SID. */
  init?: Array<{ reg: number; value: number }>;
}

export const PLAYER_START_MAX_STEPS = 8;
export const PLAYER_START_MAX_WRITES = 32;

/**
 * Parses `player`, the player options. `soft_start: false` removes the volume ramp that the player runs over its first calls (default true).
 * `steady_writes` (1.8) sends the registers of a call together at the start of the next one. `idle_writes` is true (default), false or "control". `start` lists the register writes ($D400 to $D418 of the first SID) of the first player calls.
 */
function parsePlayer(raw: unknown, sids: number): PlayerOptions {
  const value = requireObject(raw, "$.player", ["soft_start", "idle_writes", "start", "init", ...(currentVersion !== "1.7" ? ["steady_writes", "gate_first", "gate_last", "write_order", "write_gap", "fast_irq", "raster_line"] : [])]);
  if (value.gate_first !== undefined && typeof value.gate_first !== "boolean" && value.gate_first !== "release") throw new SidSourceValidationError("$.player.gate_first", "expected true, false or release");
  if (value.gate_last !== undefined && typeof value.gate_last !== "boolean") throw new SidSourceValidationError("$.player.gate_last", "expected true or false");
  if (value.gate_last && !value.steady_writes) throw new SidSourceValidationError("$.player.gate_last", "needs steady_writes: true");
  if (value.gate_last && value.gate_first === true) throw new SidSourceValidationError("$.player.gate_last", "cannot be combined with gate_first: true");
  const order = value.write_order as unknown[] | undefined;
  if (order !== undefined) {
    const voices = Array.isArray(order) ? order.length - 1 : 0;
    if ((voices !== 3 && voices !== 3 * sids) || Array.from({ length: voices }, (_, i) => i + 1).some((voice) => !order.includes(voice)) || (order[0] !== "filter" && order[voices] !== "filter")) {
      throw new SidSourceValidationError("$.player.write_order", "expected 1, 2 and 3, or the voices of all SIDs, in any order, with filter before or behind them");
    }
    if (!value.steady_writes) throw new SidSourceValidationError("$.player.write_order", "needs steady_writes: true");
  }
  if (value.fast_irq !== undefined && typeof value.fast_irq !== "boolean") {
    throw new SidSourceValidationError("$.player.fast_irq", "expected true or false");
  }
  const rasterLine = value.raster_line === undefined ? undefined : requireNumber(value.raster_line, "$.player.raster_line", { min: 0, max: 301, integer: true });
  if (rasterLine !== undefined && rasterLine > 35 && rasterLine < 251) {
    throw new SidSourceValidationError("$.player.raster_line", "choose a PAL border line in 0..35 or 251..301");
  }
  if (rasterLine !== undefined && !value.steady_writes) {
    throw new SidSourceValidationError("$.player.raster_line", "needs steady_writes: true");
  }
  if (value.write_gap !== undefined) value.write_gap = requireNumber(value.write_gap, "$.player.write_gap", { min: 80, max: 600, integer: true });
  if (value.write_gap && !value.steady_writes) throw new SidSourceValidationError("$.player.write_gap", "needs steady_writes: true");
  if (value.gate_first === "release" && !value.steady_writes) throw new SidSourceValidationError("$.player.gate_first", "release needs steady_writes: true");
  if (value.steady_writes !== undefined && typeof value.steady_writes !== "boolean") throw new SidSourceValidationError("$.player.steady_writes", "expected true or false");
  if (value.steady_writes && value.idle_writes !== undefined && value.idle_writes !== true) throw new SidSourceValidationError("$.player.steady_writes", "steady_writes sends every register in every call and cannot be combined with idle_writes: false or control");
  if (value.idle_writes !== undefined && typeof value.idle_writes !== "boolean" && value.idle_writes !== "control") throw new SidSourceValidationError("$.player.idle_writes", "expected true, false or control");
  if (value.soft_start !== undefined && typeof value.soft_start !== "boolean") throw new SidSourceValidationError("$.player.soft_start", "expected true or false");
  const writes = (list: unknown, path: string, min: number) => {
    if (!Array.isArray(list) || list.length < min || list.length > PLAYER_START_MAX_WRITES) throw new SidSourceValidationError(path, `expected a list of ${min} to ${PLAYER_START_MAX_WRITES} writes`);
    return list.map((write: unknown, j: number) => {
      const writePath = `${path}[${j}]`;
      const w = requireObject(write, writePath, ["reg", "value"]);
      const reg = typeof w.reg === "string" && /^\$[0-9a-fA-F]{4}$/.test(w.reg.trim()) ? Number.parseInt(w.reg.trim().slice(1), 16) : w.reg;
      if (typeof reg !== "number" || !Number.isInteger(reg) || reg < 0xd400 || reg > 0xd418) throw new SidSourceValidationError(`${writePath}.reg`, "expected a register from $D400 to $D418");
      if (typeof w.value !== "number" || !Number.isInteger(w.value) || w.value < 0 || w.value > 255) throw new SidSourceValidationError(`${writePath}.value`, "expected a byte value from 0 to 255");
      return { reg: reg - 0xd400, value: w.value };
    });
  };
  let start: PlayerOptions["start"];
  if (value.start !== undefined) {
    const path = "$.player.start";
    if (!Array.isArray(value.start) || value.start.length === 0 || value.start.length > PLAYER_START_MAX_STEPS) throw new SidSourceValidationError(path, `expected a list of 1 to ${PLAYER_START_MAX_STEPS} steps, one per player call`);
    start = value.start.map((step: unknown, i: number) => writes(step, `${path}[${i}]`, 0));
  }
  const init = value.init === undefined ? undefined : writes(value.init, "$.player.init", 1);
  return { ...(rasterLine === undefined ? {} : { rasterLine }), ...(value.fast_irq ? { fastIrq: true } : {}), ...(value.write_gap ? { writeGap: value.write_gap as number } : {}), softStart: value.soft_start !== false, idleWrites: value.idle_writes === "control" ? "control" : value.idle_writes !== false, ...(value.steady_writes ? { steadyWrites: true } : {}), ...(value.gate_last ? { gateLast: true } : {}), ...(order ? { writeOrder: order as WriteOrder } : {}), ...(value.gate_first ? { gateFirst: value.gate_first === "release" ? "release" : true } : {}), ...(start ? { start } : {}), ...(init ? { init } : {}) };
}

/**
 * Parses `effects`, a mapping from effect name to `{ priority, voices?, steps }`. An empty mapping
 * defines no effects and is the same as leaving `effects` out.
 */
function parseEffects(raw: unknown): ParsedEffect[] {
  if (!isPlainObject(raw)) throw new SidSourceValidationError("$.effects", "expected a mapping from effect name to { priority, voices, steps }");
  const entries = Object.entries(raw);
  if (entries.length > SIDSOURCE_MAX_EFFECTS) {
    throw new SidSourceValidationError("$.effects", `at most ${SIDSOURCE_MAX_EFFECTS} effects are supported; ${entries.length} were given`);
  }
  return entries.map(([name, value]) => {
    const path = `$.effects.${name}`;
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,31}$/.test(name)) {
      throw new SidSourceValidationError(path, "an effect name starts with a letter or underscore and has at most 32 letters, digits or underscores");
    }
    if (!isPlainObject(value)) throw new SidSourceValidationError(path, "expected a mapping with priority and steps");
    checkKeys(value, EFFECT_KEYS, path);
    if (value.priority === undefined) throw new SidSourceValidationError(path + ".priority", "missing priority (0 to 15)");
    const priority = requireNumber(value.priority, path + ".priority", { min: 0, max: 15, integer: true });
    let voices = [1, 2, 3];
    if (value.voices !== undefined) {
      if (!Array.isArray(value.voices) || value.voices.length === 0) {
        throw new SidSourceValidationError(path + ".voices", "expected a list of one to three voice numbers (1 to 3, the voices of the first SID)");
      }
      voices = value.voices.map((voice: unknown, i: number) => requireNumber(voice, `${path}.voices[${i}]`, { min: 1, max: 3, integer: true }));
      if (new Set(voices).size !== voices.length) throw new SidSourceValidationError(path + ".voices", "a voice is listed more than once");
      voices.sort((a, b) => a - b);
    }
    if (!Array.isArray(value.steps) || value.steps.length === 0) {
      throw new SidSourceValidationError(path + ".steps", "missing steps (expected a list of at least one step)");
    }
    if (value.steps.length > SIDSOURCE_MAX_EFFECT_STEPS) {
      throw new SidSourceValidationError(path + ".steps", `at most ${SIDSOURCE_MAX_EFFECT_STEPS} steps are supported; ${value.steps.length} were given`);
    }
    const steps = value.steps.map((step: unknown, k: number) => parseEffectStep(step, `${path}.steps[${k}]`));
    if (steps[0]!.freq === undefined) throw new SidSourceValidationError(`${path}.steps[0].freq`, "the first step needs a freq");
    return { name, priority, voices, voicesListed: value.voices !== undefined, steps };
  });
}

function parseEffectStep(raw: unknown, path: string): ParsedEffectStep {
  if (!isPlainObject(raw)) throw new SidSourceValidationError(path, "expected a step mapping such as { freq: C5, wait: 2 }");
  checkKeys(raw, EFFECT_STEP_KEYS, path);
  const step: ParsedEffectStep = { wait: 1 };
  if (raw.freq !== undefined) {
    const text = typeof raw.freq === "string" ? raw.freq.trim() : undefined;
    const midi = text === undefined ? undefined : noteNameToMidi(text);
    if (midi !== undefined) {
      if (midi < SIDSOURCE_NOTE_RANGE.min || midi > SIDSOURCE_NOTE_RANGE.max) throw new SidSourceValidationError(path + ".freq", `note ${raw.freq} is outside the supported range C0..B7`);
      step.freq = { midi };
    } else {
      const number = text !== undefined && /^[0-9.]+\s*hz$/i.test(text) ? text.replace(/\s*hz$/i, "") : raw.freq;
      if (typeof number === "boolean" || number === null) throw new SidSourceValidationError(path + ".freq", "expected a note name such as C5 or a frequency in Hz");
      const hz = typeof number === "string" && !/^[0-9.]+$/.test(number) ? Number.NaN : requireNumber(number, path + ".freq", { min: 1, max: SIDSOURCE_MAX_EFFECT_HZ });
      if (!Number.isFinite(hz)) throw new SidSourceValidationError(path + ".freq", `invalid note or frequency ${describeValue(raw.freq)}; use names such as C4 or F#2, or Hz such as 440 or "880Hz"`);
      step.freq = { hz };
    }
  }
  if (raw.wave !== undefined) {
    const wave = requireText(raw.wave, path + ".wave").toLowerCase();
    if (!WAVEFORMS.has(wave) && !/^(?:tri\+pulse|tri\+saw|saw\+pulse|tri\+saw\+pulse)$/.test(wave)) {
      throw new SidSourceValidationError(path + ".wave", `unknown waveform ${describeValue(raw.wave)}; use pulse, sawtooth, triangle, noise or tri+saw, tri+pulse, saw+pulse, tri+saw+pulse`);
    }
    step.wave = wave;
  }
  if (raw.pulse !== undefined) step.pulse = parsePulseWidth(raw.pulse, path + ".pulse");
  if (raw.adsr !== undefined) step.adsr = parseAdsr(raw.adsr, path + ".adsr");
  if (raw.gate !== undefined) {
    if (typeof raw.gate !== "boolean") throw new SidSourceValidationError(path + ".gate", "expected true or false");
    step.gate = raw.gate;
  }
  if (raw.filter !== undefined) {
    if (raw.filter !== "off" && raw.filter !== "keep") throw new SidSourceValidationError(path + ".filter", "expected off (the voice bypasses the filter while the effect plays) or keep");
    step.filter = raw.filter;
  }
  if (raw.wait !== undefined) step.wait = requireNumber(raw.wait, path + ".wait", { min: 1, max: 255, integer: true });
  return step;
}

/** The most songs one document can hold: the PSID speed field has one bit per song. */
export const SIDSOURCE_MAX_SONGS = 32;
const SONG_KEYS = new Set(["name", "timeline", "loop", "tempo", "speed"]);

/**
 * Parses `songs`. Every song has its own timeline over the shared voices, patterns and named sections,
 * and may set its own tempo, speed and loop behaviour; tempo and speed default to the document values.
 */
function parseSongs(raw: unknown, definitions: unknown, voices: SidSourceVoice[], digis: NonNullable<ParsedSidSource["digiVoices"]>,
  sids: SidMapEntry[], meter: number, defaultTempo: number, defaultSpeed: unknown, defaultGrid?: SidSourceTempoGrid): ParsedSong[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new SidSourceValidationError("$.songs", `expected a list of 1 to ${SIDSOURCE_MAX_SONGS} songs`);
  }
  if (raw.length > SIDSOURCE_MAX_SONGS) {
    throw new SidSourceValidationError("$.songs", `at most ${SIDSOURCE_MAX_SONGS} songs are supported (the PSID speed field has one bit per song); ${raw.length} were given`);
  }
  const channels = sids.length * 3;
  if (raw.length * channels > 255) {
    throw new SidSourceValidationError("$.songs", `${raw.length} songs of ${channels} voice channels exceed the player's 255 stream pointers; use at most ${Math.floor(255 / channels)} songs`);
  }
  const docSpeed = defaultSpeed === undefined ? 1 : requireNumber(defaultSpeed, "$.speed", { min: 1, max: speedMaximum, integer: true });
  const names = new Set<string>();
  return raw.map((entry: unknown, k: number) => {
    const path = `$.songs[${k}]`;
    if (!isPlainObject(entry)) throw new SidSourceValidationError(path, "expected a song mapping with name and timeline");
    if (entry.tracks !== undefined) useFeature("tracks", path + ".tracks");
    checkKeys(entry, new Set([...SONG_KEYS, "tracks"]), path);
    const name = requireText(entry.name, path + ".name");
    if (name.length > 32) throw new SidSourceValidationError(path + ".name", `expected at most 32 characters`);
    if (names.has(name)) throw new SidSourceValidationError(path + ".name", `song name ${JSON.stringify(name)} is used more than once`);
    names.add(name);
    // Tempo and speed are read after the timeline, so that the first error of a document is the timeline's.
    const timing = () => {
      const ownGrid = isGridForm(entry.tempo) ? parseTempoGrid(entry.tempo, path + ".tempo") : undefined;
      const tempoGrid = ownGrid ?? (entry.tempo === undefined ? defaultGrid : undefined);
      return {
        tempo: ownGrid ? gridBpm(ownGrid, path + ".tempo") : entry.tempo === undefined ? defaultTempo : parseTempo(entry.tempo, path + ".tempo"),
        speed: entry.speed === undefined ? docSpeed : requireNumber(entry.speed, path + ".speed", { min: 1, max: speedMaximum, integer: true }),
        ...(tempoGrid ? { tempoGrid, gridPath: ownGrid ? path + ".tempo" : "$.tempo" } : {}),
      };
    };
    if (entry.tracks !== undefined) {
      // A song with tracks has per-voice order lists instead of a timeline.
      if (entry.timeline !== undefined) throw new SidSourceValidationError(path + ".timeline", "tracks and timeline exclude each other");
      if (entry.loop !== undefined && typeof entry.loop !== "boolean") throw new SidSourceValidationError(path + ".loop", "a song with tracks loops each voice at its loop_to; use true or false");
      const { tempo, speed, tempoGrid, gridPath } = timing();
      const tracks = parseTracks(entry.tracks, path + ".tracks", voices, digis, tempoGrid ? { grid: tempoGrid, path: gridPath! } : undefined);
      return { name, timeline: [], loop: entry.loop !== false, tempo, speed, length_bars: 0, tracks, ...(tempoGrid ? { tempoGrid } : {}) };
    }
    if (!Array.isArray(entry.timeline) || entry.timeline.length === 0) {
      throw new SidSourceValidationError(path + ".timeline", "missing timeline (expected a list of sections)");
    }
    if (entry.timeline.length > MAX_SIDSOURCE_BARS) {
      throw new SidSourceValidationError(path + ".timeline", `at most ${MAX_SIDSOURCE_BARS} sections can fit in the bar limit`);
    }
    const timeline = normalizeForm(entry.timeline, definitions, voices, digis, sids, meter, path + ".timeline");
    const length_bars = timeline.reduce((sum, section) => sum + section.bars, 0);
    if (length_bars > MAX_SIDSOURCE_BARS) {
      throw new SidSourceValidationError(path + ".timeline", `the sections add up to ${length_bars} bars, above the maximum ${MAX_SIDSOURCE_BARS}`);
    }
    let loop = true;
    let loopTo: number | undefined;
    if (entry.loop === false) loop = false;
    else if (entry.loop !== undefined && entry.loop !== true) {
      const named = typeof entry.loop === "string" ? timeline.findIndex((section) => section.section === entry.loop) : -1;
      if (named >= 0) loopTo = named;
      else if (typeof entry.loop === "string" && !/^\s*\d+\s*$/.test(entry.loop)) {
        throw new SidSourceValidationError(path + ".loop", "expected true, false, the name of a section of the timeline or a 1-based timeline position");
      } else loopTo = requireNumber(entry.loop, path + ".loop", { min: 1, max: timeline.length, integer: true }) - 1;
    }
    const { tempo, speed, tempoGrid, gridPath } = timing();
    if (tempoGrid) checkInheritedGrid(timeline, tempoGrid, gridPath!, voices, digis);
    return { name, timeline, loop, ...(loopTo === undefined ? {} : { loopTo }), tempo, speed, length_bars, ...(tempoGrid ? { tempoGrid } : {}) };
  });
}

function normalizeForm(raw: unknown[], definitions: unknown, voices: SidSourceVoice[],
  digis: NonNullable<ParsedSidSource["digiVoices"]>, sids: SidMapEntry[], meter: number, base = "$.timeline"): SidSourceTimelineSection[] {
  const names = definitions === undefined ? {} : definitions;
  if (!isPlainObject(names)) throw new SidSourceValidationError("$.sections", "expected named sections");
  for (const [name, value] of Object.entries(names)) {
    if (!/^[A-Za-z_][\w-]*$/.test(name) || !isPlainObject(value)) throw new SidSourceValidationError("$.sections." + name, "invalid named section");
    formSection(value, "$.sections." + name, voices, digis, sids, meter);
  }
  const timeline: SidSourceTimelineSection[] = [];
  let bars = 0;
  raw.forEach((entry, i) => {
    const path = `${base}[${i}]`;
    let name: string | undefined;
    let overrides: Record<string, any> = {};
    let count = 1;
    if (typeof entry === "string") {
      const [ref, repeat, ...extra] = entry.split("*");
      if (extra.length) throw new SidSourceValidationError(path, "invalid section repetition");
      const suffix = hasOwn(names, ref!) ? null : /([+-]\d+)$/.exec(ref!);
      name = suffix ? ref!.slice(0, suffix.index) : ref;
      if (suffix) overrides.transpose = Number(suffix[1]);
      if (repeat !== undefined) count = requireNumber(repeat, path, { min: 1, max: MAX_SIDSOURCE_BARS, integer: true });
    } else {
      if (!isPlainObject(entry)) throw new SidSourceValidationError(path, "expected an inline section or named reference");
      const { use, ...rest } = entry;
      if (use !== undefined && typeof use !== "string") throw new SidSourceValidationError(path + ".use", "expected a section name");
      name = use;
      overrides = rest;
    }
    let definition = overrides;
    if (name !== undefined) {
      if (!hasOwn(names, name)) throw new SidSourceValidationError(path, `unknown section ${name}`);
      const base = names[name] as Record<string, any>;
      if (overrides.layers !== undefined && !isPlainObject(overrides.layers)) throw new SidSourceValidationError(path + ".layers", "expected a mapping");
      definition = { ...base, ...overrides, section: name, layers: { ...base.layers, ...overrides.layers } };
    }
    const section = formSection(definition, path, voices, digis, sids, meter);
    bars += section.bars * count;
    if (bars > MAX_SIDSOURCE_BARS) throw new SidSourceValidationError(path, `timeline exceeds ${MAX_SIDSOURCE_BARS} bars`);
    for (let j = 0; j < count; j++) timeline.push(section);
  });
  return timeline;
}

function formSection(t: Record<string, any>, path: string, voices: SidSourceVoice[],
  digis: NonNullable<ParsedSidSource["digiVoices"]>, sids: SidMapEntry[], songMeter: number): SidSourceTimelineSection {
  checkKeys(t, new Set([...SECTION_KEYS, "level", "levels", "volume", "filter", "transpose", ...["meter"]]), path);
  const sectionMeter = t.meter === undefined ? undefined : parseMeter(t.meter, path + ".meter");
  const meter = sectionMeter?.beats ?? songMeter;
  const layers: Record<string, string> = {};
  if (t.layers !== undefined && !isPlainObject(t.layers)) throw new SidSourceValidationError(path + ".layers", "expected a mapping");
  let inferred = 0;
  const lengths: Array<{ key: string; ref: string; beats: number }> = [];
  for (const [raw, value] of Object.entries(t.layers ?? {})) {
    const id = LAYER_KEY.exec(raw)?.[1];
    const key = id ? `v${id}` : raw;
    const patterns = (id ? voices.find((v) => v.id === Number(id)) : digis.find((v) => v.id === raw))?.patterns;
    if (!id && !digis.some((v) => v.id === raw)) throw new SidSourceValidationError(path + ".layers." + raw, "unknown layer");
    const ref = value == null ? "-" : requireText(value, path + ".layers." + raw).trim();
    if (hasOwn(layers, key)) throw new SidSourceValidationError(path + ".layers." + raw, "voice assigned twice");
    const sequence = parseLayerSequence(ref, Object.keys(patterns ?? {}), path + ".layers." + raw);
    const beats = sequence.items.reduce((sum, item) => sum + (item.pattern ? patternBeats(patterns![item.pattern]!) : meter), 0);
    lengths.push({ key, ref, beats });
    inferred = Math.max(inferred, beats);
    layers[key] = ref;
  }
  if (t.bars === undefined && !Number.isInteger(inferred / meter) && Math.abs(Math.round(inferred / meter) - inferred / meter) > 1e-8) {
    const longest = lengths.find(({ beats }) => beats === inferred)!;
    throw new SidSourceValidationError(path + ".bars", `layer ${longest.key} plays ${JSON.stringify(longest.ref)}, which lasts ${Number(inferred.toFixed(4))} beats; that is not a whole number of bars of ${Number(meter.toFixed(4))} beats. Correct the pattern, or set bars`);
  }
  const bars = requireNumber(t.bars ?? Math.round(inferred / meter), path + ".bars", { min: 1, max: MAX_SIDSOURCE_BARS, integer: true });
  const numberAt = (min: number, max: number) => (value: unknown, name: string) => requireNumber(value, name, { min, max, integer: true });
  const ramp = (raw: unknown, name: string, parse: typeof parseLevel): SidSourceRamp => {
    if (!isPlainObject(raw)) return parse(raw, name);
    checkKeys(raw, new Set(["from", "to", "bars"]), name);
    return { from: raw.from === undefined ? undefined : parse(raw.from, name + ".from"), to: parse(raw.to, name + ".to"),
      bars: raw.bars === undefined ? undefined : requireNumber(raw.bars, name + ".bars", { min: 1, max: bars }) };
  };
  const level = t.level === undefined ? undefined : ramp(t.level, path + ".level", parseLevel);
  const levels = t.levels === undefined ? undefined : Object.fromEntries(Object.entries(requireObject(t.levels, path + ".levels", voices.map((v) => `v${v.id}`)))
    .map(([key, value]) => [key, ramp(value, path + ".levels." + key, parseLevel)]));
  const ids = sids.map(({ id }) => id);
  const volume = t.volume === undefined ? undefined : isPlainObject(t.volume) && ids.some((id) => hasOwn(t.volume, id))
    ? Object.fromEntries(Object.entries(requireObject(t.volume, path + ".volume", ids)).map(([id, value]) =>
      [id, ramp(value, path + ".volume." + id, numberAt(0, 15))]))
    : Object.fromEntries(ids.map((id) => [id, ramp(t.volume, path + ".volume", numberAt(0, 15))]));
  const filterMove = (raw: unknown, name: string): SidSourceFilterMove => {
    const move = requireObject(raw, name, ["cutoff", "resonance"]);
    return { cutoff: move.cutoff === undefined ? undefined : ramp(move.cutoff, name + ".cutoff", numberAt(-2047, 2047)),
      resonance: move.resonance === undefined ? undefined : numberAt(0, 15)(move.resonance, name + ".resonance") };
  };
  const filter = t.filter === undefined ? undefined : isPlainObject(t.filter) && ids.some((id) => hasOwn(t.filter, id))
    ? Object.fromEntries(Object.entries(requireObject(t.filter, path + ".filter", ids)).map(([id, value]) => [id, filterMove(value, path + ".filter." + id)]))
    : Object.fromEntries(ids.map((id) => [id, filterMove(t.filter, path + ".filter")]));
  const tempoGrid = isGridForm(t.tempo) ? parseTempoGrid(t.tempo, path + ".tempo") : undefined;
  const tempo = t.tempo === undefined ? undefined : tempoGrid ? gridBpm(tempoGrid, path + ".tempo") : isPlainObject(t.tempo)
    ? { to: parseTempo(requireObject(t.tempo, path + ".tempo", currentVersion !== "1.7" ? ["from", "to"] : ["to"]).to, path + ".tempo.to"),
      ...(t.tempo.from === undefined ? {} : { from: parseTempo(t.tempo.from, path + ".tempo.from") }) }
    : parseTempo(t.tempo, path + ".tempo");
  const swing = t.swing === undefined ? undefined : requireNumber(t.swing, path + ".swing", { min: 0.5, max: 0.75 });
  if (tempoGrid && swing !== undefined) throw new SidSourceValidationError(path + ".swing", "tempo.frames and swing exclude each other");
  if (tempoGrid) checkRowDivides(tempoGrid, path + ".tempo", sectionPatterns(layers, voices, digis, path));
  const transpose = t.transpose === undefined ? undefined : numberAt(-96, 96)(t.transpose, path + ".transpose");
  return { section: t.section === undefined ? "" : requireText(t.section, path + ".section"), bars, tempo, swing, transpose, layers, level, levels, volume, filter,
    ...(sectionMeter ? { meter: sectionMeter } : {}), ...(tempoGrid ? { tempoGrid } : {}) };
}

function parseCutoff(raw: unknown, path: string): number | string {
  if (typeof raw === "string" && /^(?:\d+(?:\.\d+)?|\.\d+)k?Hz$/i.test(raw)) {
    if (parseFloat(raw) <= 0) throw new SidSourceValidationError(path, "cutoff frequency must be positive");
    return raw;
  }
  return requireNumber(raw, path, { min: 0, max: 2047 });
}


export interface LayerRef {
  /** Pattern name, or null for a silent layer. */
  pattern: string | null;
  transpose: number;
  fade: boolean;
}

/**
 * Parses a timeline layer reference: a pattern name followed by optional modifiers.
 * `↑`/`^` transpose up an octave, `↓` down an octave, `+N`/`-N` by N semitones, and a trailing
 * `–`, `—` or `-` fades the voice out over the section. `-`, `.`, `rest` or an empty value is silence.
 */
export function parseLayerRef(ref: string, patternNames: string[]): LayerRef {
  const s = ref.trim();
  if (s === "" || s === "-" || s === "–" || s === "—" || s === "." || s.toLowerCase() === "rest") return { pattern: null, transpose: 0, fade: false };
  if (patternNames.includes(s)) return { pattern: s, transpose: 0, fade: false };
  let rest = s;
  let transpose = 0;
  let fade = false;
  for (;;) {
    let m: RegExpExecArray | null;
    if ((m = /(↑|\^)$/.exec(rest))) { transpose += 12; rest = rest.slice(0, m.index); }
    else if ((m = /↓$/.exec(rest))) { transpose -= 12; rest = rest.slice(0, m.index); }
    else if ((m = /([+-]\d+)$/.exec(rest)) && !patternNames.includes(rest)) { transpose += Number(m[1]); rest = rest.slice(0, m.index); }
    else if ((m = /(–|—|-)$/.exec(rest)) && !patternNames.includes(rest)) { fade = true; rest = rest.slice(0, m.index); }
    else break;
    rest = rest.trimEnd();
    if (patternNames.includes(rest)) break;
  }
  return { pattern: rest, transpose, fade };
}

// ---------------------------------------------------------------------------
// Musical tokens

export function noteNameToMidi(note: string): number | undefined {
  const m = /^([A-Ga-g])([#b]?)(-?\d+)$/.exec((note || "").trim());
  if (!m) return undefined;
  const letter = m[1].toUpperCase();
  const accidental = m[2];
  const octave = Number(m[3]);
  const base: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  let semi = base[letter] ?? 0;
  if (accidental === "#") semi += 1;
  if (accidental === "b") semi -= 1;
  const midi = (octave + 1) * 12 + semi;
  return midi;
}

export function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
export function midiToNoteName(midi: number): string {
  return `${NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

/** The rest tokens of pattern text; letters match in any case. The canonical rest is "-". */
export const SIDSOURCE_REST_TOKENS: readonly string[] = ["-", ".", "r", "rest"];
/** The tie tokens of pattern text. The canonical tie is "~". */
export const SIDSOURCE_TIE_TOKENS: readonly string[] = ["~", "_"];

export function isRestToken(token: string): boolean {
  return SIDSOURCE_REST_TOKENS.includes(token.toLowerCase());
}

export function isTieToken(token: string): boolean {
  return SIDSOURCE_TIE_TOKENS.includes(token);
}

function requireNote(raw: unknown, path: string): number {
  const midi = typeof raw === "string" ? noteNameToMidi(raw) : undefined;
  if (midi === undefined) throw new SidSourceValidationError(path, `invalid note ${describeValue(raw)}; use names such as C4, Eb3 or F#2`);
  if (midi < SIDSOURCE_NOTE_RANGE.min || midi > SIDSOURCE_NOTE_RANGE.max) {
    throw new SidSourceValidationError(path, `note ${raw} is outside the supported range C0..B7`);
  }
  return midi;
}

/** Chord qualities of chord symbols (`Cm7`) and their semitones above the root, aliases included. */
export const SIDSOURCE_CHORD_QUALITIES: Readonly<Record<string, readonly number[]>> = {
  "": [0, 4, 7], maj: [0, 4, 7], M: [0, 4, 7],
  m: [0, 3, 7], min: [0, 3, 7],
  dim: [0, 3, 6], aug: [0, 4, 8], "+": [0, 4, 8],
  sus2: [0, 2, 7], sus4: [0, 5, 7], sus: [0, 5, 7],
  "6": [0, 4, 7, 9], m6: [0, 3, 7, 9], min6: [0, 3, 7, 9],
  "7": [0, 4, 7, 10], maj7: [0, 4, 7, 11], M7: [0, 4, 7, 11], m7: [0, 3, 7, 10], min7: [0, 3, 7, 10],
  dim7: [0, 3, 6, 9], m7b5: [0, 3, 6, 10],
  "9": [0, 4, 7, 10, 14], maj9: [0, 4, 7, 11, 14], M9: [0, 4, 7, 11, 14], m9: [0, 3, 7, 10, 14], min9: [0, 3, 7, 10, 14],
  add9: [0, 4, 7, 14],
};
const CHORD_QUALITIES = SIDSOURCE_CHORD_QUALITIES;

export function parseChordArp(chord: { chord: unknown; arp?: unknown; speed?: unknown }, path: string): { base: number; offsets: number[]; speed: number } {
  const match = typeof chord.chord === "string" && /^([A-G][#b]?)(.*)$/.exec(chord.chord);
  if (!match || !Object.prototype.hasOwnProperty.call(CHORD_QUALITIES, match[2]!)) {
    throw new SidSourceValidationError(`${path}.chord`, "expected a chord symbol such as Cm7");
  }
  const base = noteNameToMidi(`${match[1]}3`)!;
  let offsets = CHORD_QUALITIES[match[2]!]!;
  if (chord.arp !== undefined) {
    if (typeof chord.arp !== "string" || !/^\s*[+-]?\d+(?:\s*,\s*[+-]?\d+){0,31}\s*$/.test(chord.arp)) {
      throw new SidSourceValidationError(`${path}.arp`, "expected 1..32 comma-separated offsets, e.g. 0,3,7,10");
    }
    offsets = chord.arp.split(",").map((value) => requireNumber(value, `${path}.arp`, { min: -48, max: 48, integer: true }));
  }
  const speed = chord.speed === undefined ? 1 : requireNumber(chord.speed, `${path}.speed`, { min: 1, max: 255, integer: true });
  return { base, offsets: [...offsets], speed };
}

/** Motif entry: a MIDI note, a rest (null) or a tie ("~"). */
export type MotifEntry = number | null | "~";

/**
 * Expands a motif string into entries. Tokens: note names (C4, Eb3), integers (semitones above `root`),
 * chord symbols (Cmin9, Am7, F, Gsus4; expanded to their chord tones starting in the root's octave),
 * `-` rests and `~` ties. Purely alphabetic words that are not chord symbols (e.g. "pad", "motif") are ignored.
 */
export function parseMotif(motif: string, root: string, path: string, strict = false): MotifEntry[] {
  const rootMidi = requireNote(root, path.replace(/\.motif$/, ".root"));
  const rootOctave = Math.floor(rootMidi / 12) - 1;
  const entries: MotifEntry[] = [];
  for (const token of motif.split(/[\s,]+/).filter((t) => t.length > 0)) {
    if (isRestToken(token)) { entries.push(null); continue; }
    if (isTieToken(token)) { entries.push("~"); continue; }
    if (/^[+-]?\d+$/.test(token)) {
      const midi = rootMidi + Number(token);
      if (midi < SIDSOURCE_NOTE_RANGE.min || midi > SIDSOURCE_NOTE_RANGE.max) {
        throw new SidSourceValidationError(path, `motif offset ${token} from ${root} leaves the range C0..B7`);
      }
      entries.push(midi);
      continue;
    }
    const note = noteNameToMidi(token);
    if (note !== undefined) { entries.push(requireNote(token, path)); continue; }
    const chord = /^([A-G])([#b]?)(.*)$/.exec(token);
    if (chord && hasOwn(CHORD_QUALITIES, chord[3]!)) {
      const base = noteNameToMidi(`${chord[1]}${chord[2]}${rootOctave}`)!;
      for (const iv of CHORD_QUALITIES[chord[3]]!) {
        const midi = base + iv;
        if (midi > SIDSOURCE_NOTE_RANGE.max) throw new SidSourceValidationError(path, `chord ${token} leaves the range C0..B7`);
        entries.push(midi);
      }
      continue;
    }
    if (!strict && /^[A-Za-z]+$/.test(token)) continue; // descriptive word
    throw new SidSourceValidationError(path, `unrecognised motif token ${describeValue(token)}; use notes (C4), semitone offsets (0 4 7), chord symbols (Cmin9), '-' or '~'`);
  }
  if (!entries.some((e) => typeof e === "number")) {
    throw new SidSourceValidationError(path, `motif ${describeValue(motif)} contains no notes; use notes (C4 Eb4 G4), semitone offsets (0 3 7) or a chord symbol (Cmin9)`);
  }
  return entries;
}

// ---------------------------------------------------------------------------
// Generic helpers

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function checkKeys(obj: Record<string, unknown>, allowed: Set<string>, path: string, hint?: string): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new SidSourceValidationError(`${path}.${key}`, hint ?? `unknown field; expected one of ${[...allowed].join(", ")}`);
    }
  }
}

function requireObject(raw: unknown, path: string, keys: string[]): Record<string, any> {
  if (!isPlainObject(raw)) throw new SidSourceValidationError(path, `expected a mapping with ${keys.join(", ")}`);
  checkKeys(raw, new Set(keys), path);
  return raw;
}

function requireNumber(raw: unknown, path: string, opts: { min?: number; max?: number; integer?: boolean; exclusiveMin?: boolean }): number {
  const n = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  if (typeof n !== "number" || !Number.isFinite(n)) throw new SidSourceValidationError(path, `expected a number, got ${describeValue(raw)}`);
  if (opts.integer && !Number.isInteger(n)) throw new SidSourceValidationError(path, `expected a whole number, got ${n}`);
  if (opts.min !== undefined && (opts.exclusiveMin ? n <= opts.min : n < opts.min)) {
    throw new SidSourceValidationError(path, `${n} is below the minimum ${opts.exclusiveMin ? "(exclusive) " : ""}${opts.min}`);
  }
  if (opts.max !== undefined && n > opts.max) throw new SidSourceValidationError(path, `${n} is above the maximum ${opts.max}`);
  return n;
}

function requireBeats(raw: unknown, path: string, limits: Parameters<typeof requireNumber>[2]): number {
  if (typeof raw === "string" && raw.includes("/")) {
    since19(path, "a fraction here");
    const match = /^([+-]?\d+)\/(\d+)$/.exec(raw.trim());
    if (!match || Number(match[2]) === 0) throw new SidSourceValidationError(path, "write a fraction a/b with whole numbers and a denominator above 0");
    raw = Number(match[1]) / Number(match[2]);
  }
  return requireNumber(raw, path, limits);
}

interface FrameTime {
  frames: number;
  text: string;
  numerator?: number;
  denominator?: number;
}

function readFrameTime(raw: unknown, path: string, min: number, max?: number, positive = false): FrameTime {
  const text = String(raw);
  if (typeof raw === "string" && raw.includes("/")) {
    since19(path, "a fraction of a frame");
    const match = /^(\d+)\/(\d+)$/.exec(raw.trim());
    if (!match || Number(match[2]) === 0) throw new SidSourceValidationError(path, "write a fraction a/b with whole numbers and a denominator above 0");
    const numerator = Number(match[1]), denominator = Number(match[2]);
    if (numerator > 65535 || denominator > 65535) throw new SidSourceValidationError(path, "the numbers of a fraction are at most 65535; reduce the fraction");
    const frames = requireNumber(numerator / denominator, path, { min, max, exclusiveMin: positive && min === 0 });
    return { frames, text, numerator, denominator };
  }
  return { frames: requireNumber(raw, path, { min, max, integer: true, exclusiveMin: positive && min === 0 }), text };
}

function frameTimeCalls(time: FrameTime, speed: number, path: string): number {
  if (time.denominator === undefined) return time.frames * speed;
  const numerator = time.numerator! * speed;
  const calls = numerator / time.denominator;
  if (numerator % time.denominator) throw new SidSourceValidationError(path, `${time.text} frames are ${calls} player calls; a time needs a whole number of calls. Change the fraction or speed`);
  return calls;
}

function addFrameCheck(owner: object, check: FrameCheck): void {
  const checks = frameChecks.get(owner);
  if (checks) checks.push(check);
  else frameChecks.set(owner, [check]);
}

function recordFrameTime(owner: object, raw: unknown, path: string, min: number, max?: number, period = false): number {
  const time = readFrameTime(raw, path, min, max, period);
  addFrameCheck(owner, { time, path, period });
  return time.frames;
}

function parseRowPause(raw: unknown, path: string, key: "pulsetable" | "pitch"): number {
  since19(path);
  if (key === "pitch" && isPlainObject(raw) && raw.pulsetable !== undefined) {
    throw new SidSourceValidationError(path + ".pulsetable", "row_pause of a pulse table stands in the instrument");
  }
  const fields = requireObject(raw, path, [key]);
  return requireNumber(fields[key], `${path}.${key}`, { min: 0, max: 254, integer: true });
}

function checkGrid19(grid: SidSourceTempoGrid, speed: number): void {
  const { path, times } = gridTimes.get(grid)!;
  const calls = times.map((time, i) => frameTimeCalls(time, speed, `${path}.frames[${i}]`));
  if (grid.rowPause) checkPauseGrid(grid.rowPause.pitch, calls, path + ".row_pause.pitch", "pitch");
}

export function checkPauseGrid(pause: number, calls: number[] | undefined, path: string, field: "pulsetable" | "pitch"): void {
  if (!calls) throw new SidSourceValidationError(path, `row_pause.${field} needs a frame grid; set tempo.frames`);
  const minimum = Math.max(2, pause + 1);
  if (!calls.some((length) => length >= minimum)) {
    throw new SidSourceValidationError(path, `row_pause.${field}: ${pause} needs a row of at least ${minimum} player calls; lengthen a row or lower the pause`);
  }
}

/** The fields that one word gave for all tables. Such a word names no table, so a table that the instrument lacks is no fault. */
const singleTableEnds = new WeakSet<object>();

/** The tables that a mapping in `tables_end` names. */
export function namedTableEnds(ends: Partial<Record<SidSourceTableKind, SidSourceTableEnd>> | undefined): SidSourceTableKind[] {
  return ends && !singleTableEnds.has(ends) ? Object.keys(ends) as SidSourceTableKind[] : [];
}

function parseTablesEnd(raw: unknown, path: string): Partial<Record<SidSourceTableKind, SidSourceTableEnd>> {
  since19(path);
  const valid = (value: unknown): value is SidSourceTableEnd => value === "release" || value === "hard_restart" || value === "next_attack";
  if (valid(raw)) {
    const ends = { wavetable: raw, pulsetable: raw, filtertable: raw };
    singleTableEnds.add(ends);
    return ends;
  }
  if (!isPlainObject(raw) || !Object.keys(raw).length) {
    throw new SidSourceValidationError(path, "expected release, hard_restart, next_attack or a mapping of tables");
  }
  checkKeys(raw, new Set(TABLE_KINDS), path);
  for (const [kind, end] of Object.entries(raw)) {
    if (!valid(end)) throw new SidSourceValidationError(`${path}.${kind}`, "expected release, hard_restart or next_attack");
  }
  return { ...raw } as Partial<Record<SidSourceTableKind, SidSourceTableEnd>>;
}

export function checkPulseEnd(end: SidSourceTableEnd | undefined, reset: boolean | undefined, alternate: boolean, path: string): void {
  if (end && end !== "next_attack" && (reset === false || alternate)) {
    throw new SidSourceValidationError(path, `tables_end ${end} beside a pulse table with ${alternate ? "alternate" : "reset: false"}, which goes on until the next attack; use next_attack`);
  }
}

/** A note can override a subset of its base vibrato. The two forms of speed and depth replace each other. */
export function mergeNoteVibrato(base: Record<string, any> | undefined, note: Record<string, any>): Record<string, any> {
  const merged = { ...base };
  if (note.depth !== undefined) delete merged.depth_reg;
  if (note.depth_reg !== undefined) delete merged.depth;
  if (note.rate !== undefined) {
    delete merged.period;
    delete merged.rise;
  }
  if (note.period !== undefined) {
    delete merged.rate;
    delete merged.fade;
  }
  return Object.assign(merged, note);
}

export function checkExactVibrato(v: Record<string, number>, path: string, complete: boolean): void {
  if (v.period === undefined) {
    if (v.rise !== undefined && (complete || v.rate !== undefined)) throw new SidSourceValidationError(path + ".rise", "rise needs period; supply a period or remove rise");
    return;
  }
  if (complete && v.depth_reg === undefined) throw new SidSourceValidationError(path + ".period", "vibrato.period needs depth_reg");
  if (v.fade !== undefined) throw new SidSourceValidationError(path + ".fade", "vibrato.fade needs rate");
  if (v.rise !== undefined && v.rise > v.period / 2) throw new SidSourceValidationError(path + ".rise", "vibrato.rise is between 0 and half of the period");
}

function hasOwn(obj: object, key: string): boolean { return Object.prototype.hasOwnProperty.call(obj, key); }

function clipText(text: string, limit: number): string {
  return text.length <= limit ? text : text.slice(0, limit) + "…";
}

function describeValue(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(clipText(value, 80));
  if (Array.isArray(value)) return `an array (${value.length} elements)`;
  if (value !== null && typeof value === "object") return "a mapping";
  return String(value);
}

function requireText(value: unknown, path: string): string {
  if (typeof value !== "string") throw new SidSourceValidationError(path, "expected text");
  return value;
}

function scalarText(value: unknown, path: string): string {
  return typeof value === "number" ? String(value) : requireText(value, path);
}
