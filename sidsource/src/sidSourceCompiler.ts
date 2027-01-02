// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDSource Player Exception.
// SIDSource to PRG Compiler

import { mergeNoteVibrato } from "./sidsource.js";
import { joinSegments } from "./sidsource18/oscillatorDigi.js";
import { sampleOffsetCycles } from "./sidsource18/sampleStarts.js";
import { finishSteps } from "./cooperative.js";
import { assemblePlayer } from "./sidsource18/longBranches.js";
import { globalTablesOf, packGlobalTable, type ChipGlobalTable, PACKED_GLOBAL_TABLE_CYCLES, PACKED_LOAD, packedListBytes, type PackedGlobalTable } from "./sidsource18/packedGlobalTable.js";
import { layOutPages, MAX_TABLE_PAGES, MAX_TABLE_STEPS_TOTAL, pagedColumn, pagesNeedAdd, PAGED_TABLE_CYCLES, pageTableCode, TABLE_PAGE_STEPS } from "./sidsource18/pagedTables.js";
import { MODERN_LIBRARY } from "./sidSourceInstrumentLibrary.js";
export { SIDSOURCE_INSTRUMENT_LIBRARY } from "./sidSourceInstrumentLibrary.js";
import { Buffer } from "node:buffer";
import { cutoffHz, resolveCutoff } from "./sidSourceFilterModel.js";
import { RELEASE_MS, SidSourceFindings, lintArrangement, arrangementReport, formatFinding, type SidSourceFinding } from "./sidSourceLint.js";
import { digiTriggers, entryFrame, makeTimelineClock, rampValue, timelinePatternPasses, type TimelineClock } from "./sidSourceForm.js";
import type { SampleStats } from "./sidSourcePcm.js";
import { fastVolumeMask } from "./sidsource18/fastVolumeDigi.js";
import { addDigiPlayer, digiCyclesPerCall, digiDataAsm, digiDataBytes, digiPeakCycles, digiPeriod, validateDigiRate } from "./sidSourceDigi.js";
import { buildSamplerBank, SAMPLER_OPCODE, samplerCommandCycles, samplerEmbeddedBytes, samplerFrameCommands, samplerFrames, samplerFrameWrites, samplerHits, samplerPlayerAsm, type SamplerBank, type SamplerBankEntry, type SamplerConfig, type SamplerEvents, type SamplerSpan } from "./sidSourceSampler.js";
import { AssemblyError } from "6502-toolkit/assembler";
import { planSidV5, SID_PAN_LAYOUTS, SID_PAN_MODES, SID_V5_PRIMARY, type SidExportNote, type SidExportOptions, type SidV5Plan } from "./sidV5.js";
import { sectionBarBeats, tickShare, type GlobalTable, type SidSourceSetFields } from "./sidsource.js";
import { arrangeTracks, frameGridClock, linearizeTables, preparePlayerFeatures } from "./sidsource16/index.js";
import { addFilterCarriers, addFilterStepExtensions, addLastingFilterTables, filterStepColumns, filterStepExtensions, filterStepVariables, holdSetFilterValues, holdsFilterSteps, LASTING_FILTER_CYCLES, LASTING_FILTER_VARIABLES, linearizeReference, NAMED_ROUTE_VARIABLE, readLastingFilterTables, routeSharedFilter, SET_HOLD_CYCLES, SET_HOLD_VARIABLE, SET_VALUE_BITS } from "./sidsource16/tables.js";
import { assignFinePitches, extendPitchTable, MODULATED_STEP, NOTEX_CODE, NOTEX_OPCODE, relativeStep, roundCents, SEMITONES, type FinePitch } from "./sidsource18/finePitch.js";
import { compactInstrumentColumns } from "./sidsource18/compactColumns.js";
import { flattenVoices } from "./sidsource18/flatVoices.js";
import { skipStillVoices } from "./sidsource18/stillVoices.js";
import { buildPulseDictionary, pulseDictionaryCode } from "./sidsource18/pulseDictionary.js";
import { gateFirst, HURRIED_CALLS, steadyWrites, steadyWritesCycles } from "./sidsource18/steadyWrites.js";
import { buildTimedWaveDictionary, buildWaveDictionary, MAX_DICTIONARY_TABLE_PAGES, timedDictionaryCode, WAVE_DICTIONARY_CYCLES, waveDictionaryCode } from "./sidsource18/waveDictionary.js";
import { addInstxCommand, INSTX_CODE, instrumentLimit } from "./sidsource16/instruments.js";
import { LATE_TURNS, REGATEX_OPCODE, REGATE_CYCLES, REGATE_OPCODE, RELATE_OPCODE, LATE_RELEASE_RATES, addRegate, releaseTurns, sustainAfter, regateTurns, regatexCycles, regateWaitCycles, REGATEX_BURST_CYCLES, REGATE_LOOP_CYCLES } from "./sidsource18/regate.js";
import { DIRECT_INSTRUMENTS, INSTF_COLUMN_CYCLES, INSTF_CYCLES, INSTF_MAX_COLUMNS, INSTF_OPCODE, instrumentRecordCode, numberInstruments, playerInstrumentKey, playerInstruments, recordColumn, setWithInstrument, tableIdentities, type InstrumentSelection } from "./sidsource18/instrumentRecords.js";
import { addPlayerFeatureCode, addSetCommand, applySet, clearsRoute, effectiveInstrument, noteInstruments, playerFeatureColumns, playerFeatureUse, playerFeatureVariables, registerVibrato, SET_BIT, SET_OPCODE, setCycles, filterMaskOf, FILTER_SET_FIELDS, SET_FILTER_BIT, setsRoute, type SetContext, type SetEvent, sharedSets, startsCarrier, voice3Set, type SharedSet } from "./sidsource16/player.js";
import {
  addFilterStarts, FILTER_CONTINUE_CYCLES, FILTER_DELAY_CYCLES, FILTER_START_CYCLES, filterStartColumns, filterStarts, filterStartVariables, PRESENT_FILTER, PRESENT_FILTER_CYCLES,
} from "./sidsource19/filterStart.js";
import { exactVibrato, type VibratoSwing } from "./sidsource19/vibrato.js";
import { addRowClocks, pauseCall, rowClocks, timelineRows, rowClockCycles, ROW_PAUSE_CYCLES, type RowSpan } from "./sidsource19/rowClock.js";
import { addPulseHold, addPulseTake, pulseHoldVariables, pulseKeepColumn, readKeptPulseTables, PULSE_CONTINUE_CYCLES, PULSE_PAUSE_CYCLES, PULSE_PAUSE_OPCODE } from "./sidsource19/pulseHold.js";
import { addTableEnds, endingTables, tableEndBits, TABLE_END_CYCLES, tablesEnd, type TablesEnd } from "./sidsource19/tableEnds.js";
import { Cpu6502 } from "./sidSourceEmulator.js";
import { SIDSOURCE_EFFECT_STEP_BYTES, effectCode, effectCyclesBound, effectFrames, effectRam, effectTables } from "./sidSourceEffects.js";
import { SongSelect, hasSongSelect, lintSongs, mergeSampleCommands, psidSpeedBits, songDoc } from "./sidSourceSongs.js";
import type { ParsedEffect, ParsedSidSource, SystemMode, SidSourceVoice, SidSourcePattern, SidSourcePatternGroove, MotifEntry, SidSourceRegisterTable, FilterModSpec, SidSourceSamples, SidSourceGrooveNote, WriteOrder } from "./sidsource.js";
import {
  SidSourceValidationError,
  isRestToken,
  isTieToken,
  midiToHz,
  midiToNoteName,
  noteNameToMidi,
  parseFilterMod,
  parseMotif,
  parseChordArp,
} from "./sidsource.js";

/** Standalone PRG start address (`10 SYS2061`). */
export const SIDSOURCE_PRG_ENTRY = 0x080d;
/** PSID init routine (A = song number, ignored). */
export const SIDSOURCE_INIT_ADDRESS = 0x0810;
/** PSID play routine, called once per video frame. */
export const SIDSOURCE_PLAY_ADDRESS = 0x0813;
/** A PRG or PSID with `effects`: the sound effect entry (`JMP sfx`; A = effect index, Y = voice 1-3 or $FF). */
export const SIDSOURCE_SFX_ADDRESS = 0x0816;
export const SIDSOURCE_LOAD_ADDRESS = 0x0801;
/** The player and its data must end below the I/O area at $D000. */
export const SIDSOURCE_MEMORY_END = 0xd000;
/** Frames of gate-off with zeroed ADSR before every new note (hard restart). */
export const SIDSOURCE_HARD_RESTART_FRAMES = 2;
/** Shortest note: one frame with the gate on plus the hard restart before the next note. */
export const SIDSOURCE_MIN_NOTE_FRAMES = SIDSOURCE_HARD_RESTART_FRAMES + 1;
/** BASIC's memory ends where the BASIC ROM starts. */
export const SIDSOURCE_BASIC_END = 0xa000;

/**
 * Fixed addresses and the IRQ handler shape of a standalone SIDSource player, for hosts that need to recognise
 * a running player in C64 memory. The play vector at {@link SIDSOURCE_PLAY_ADDRESS} is `JMP play`; the handler
 * installed at $0314 is normally `JSR play` followed by `JMP $EA31`. `fast_irq` returns through $EA81.
 */
export const SIDSOURCE_PLAYER = {
  loadAddress: SIDSOURCE_LOAD_ADDRESS,
  entryAddress: SIDSOURCE_PRG_ENTRY,
  initAddress: SIDSOURCE_INIT_ADDRESS,
  playAddress: SIDSOURCE_PLAY_ADDRESS,
  /** Length of the play vector read at `playAddress` (`JMP play`). */
  playVectorLength: 3,
  irqHandler: {
    /** Bytes of the handler to read: `JSR play` (3) and `JMP $EA31` (3). */
    length: 6,
    /** KERNAL IRQ handler the player jumps to after the play call. */
    kernalIrq: 0xea31,
    /** KERNAL register-restore entry selected by fast_irq. */
    fastKernalIrq: 0xea81,
    /** Opcode byte of `JSR` at offset 0 and of `JMP` at offsets 3 (handler) and 0 (play vector). */
    jsrOpcode: 0x20,
    jmpOpcode: 0x4c,
    /** The six handler bytes with the play address (offsets 1 and 2) left open. */
    signature: [0x20, null, null, 0x4c, 0x31, 0xea] as ReadonlyArray<number | null>,
  },
} as const;

/**
 * True when `handler` (the {@link SIDSOURCE_PLAYER}.irqHandler.length bytes at the IRQ vector's target) is the SIDSOURCE
 * IRQ stub and `playVector` (the bytes at the play address) is a `JMP` to the same routine the stub calls.
 */
export function isSidSourceIrqHandler(handler: ArrayLike<number>, playVector: ArrayLike<number>): boolean {
  return handler[0] === 0x20 && handler[3] === 0x4c && (handler[4] === 0x31 || handler[4] === 0x81) && handler[5] === 0xea
    && playVector[0] === 0x4c && playVector[1] === handler[1] && playVector[2] === handler[2];
}

export interface CompileResult {
  prg: Buffer;
  /** SYS address of the standalone PRG; it installs an IRQ that plays the song and returns to BASIC. */
  entryAddress: number;
  initAddress: number;
  playAddress: number;
  loadAddress: number;
  /** First address after the program. */
  endAddress: number;
  /** Player calls in one pass of the song. */
  totalFrames: number;
  framesPerSecond: number;
  instrumentCount: number;
  /** Per-voice command stream sizes in bytes. */
  streamBytes: number[];
  arrangement?: string[];
  durationSeconds: number;
  loopTo?: number;
  lint?: SidSourceFinding[];
  /** Bytes of BASIC memory left after the standalone PRG returns to BASIC (program and variables live behind the player). */
  basicFreeBytes: number;
  /** Conditions the caller should pass on, such as a PRG that leaves no BASIC memory. */
  warnings: string[];
  /** Conservative NMOS 6502 cycle estimate, excluding the host IRQ and VIC stalls. */
  worstCaseCyclesPerCall: number;
  /** CIA2 digi interrupt cycles consumed by each score player call. */
  digiCyclesPerCall: number;
  digiWorstCaseCyclesPerNmi: number;
  /** Encoded digi sample bytes included in the PRG. */
  sampleBytes: number;
  sampleDefinitions: Record<string, SampleStats>;
  /** Space between the compiled PRG and $D000. */
  bytesBelowD000: number;
  requiresTurbo: boolean;
  irqAddress: number;
  /** Player body after the timer catch-up dispatch. Useful for cycle traces. */
  playTickAddress: number;
  digiNmiAddress?: number;
  digiChainAddress?: number;
  /** A document with several songs: the facts of each song, in the order of the document. */
  songs?: SongSummary[];
  /** The song the PRG plays (0-based). */
  startSong?: number;
  /** A document with `effects`: address of the sound effect entry ({@link SIDSOURCE_SFX_ADDRESS}). */
  sfxAddress?: number;
  /** The effects of the document in index order (the index is the value in A of the `sfx` entry). */
  effects?: EffectSummary[];
  /** The Ultimate Audio sampler of the program; absent for a score without one. */
  sampler?: SamplerSummary;
}

/** What the compile result says about the Ultimate Audio sampler (doc/ultimate-sampler.md). */
export interface SamplerSummary {
  /** Address of `ua_present` (1 when the start code found the sampler and the REU). */
  flagAddress: number;
  /** Address of `ua_install` (detection, REU check, bank load); a game calls it before init. */
  installAddress: number;
  target: SamplerConfig["target"];
  load: SamplerConfig["load"];
  /** REU offset of the bank; sampler address = $1000000 + base + entry offset. */
  base: number;
  /** The bank: every definition, aligned to 256 bytes, in declaration order. */
  bank: { bytes: Uint8Array; entries: SamplerBankEntry[] };
  /** Bytes of the bank inside the PRG (`load: embed`), else 0. */
  embeddedBytes: number;
  /** Per hardware voice, the calls from each start to its stop (start of the start song's pass). */
  spans: SamplerSpan[];
  /** Every pitched hit with its divider and the pitch error of the divider in cents. */
  notes: Array<{ path: string; sample: string; note: number; divider: number; cents: number }>;
  /** Largest pitch error of a played note, in cents. */
  worstCents: number;
  /** Estimated cycles of the sampler commands in the busiest call. */
  worstCyclesPerCall: number;
}

/** What the compile result says about one sound effect. */
export interface EffectSummary {
  index: number;
  name: string;
  priority: number;
  /** Voices of the first SID the effect may use (1 to 3). */
  voices: number[];
  steps: number;
  /** Play calls the effect lasts when nothing interrupts it. */
  frames: number;
}

/** The effects of the document with their indexes, or undefined. */
export function summarizeEffects(effects: ParsedEffect[] | undefined): EffectSummary[] | undefined {
  return effects?.map((effect, index) => ({
    index, name: effect.name, priority: effect.priority, voices: effect.voices, steps: effect.steps.length, frames: effectFrames(effect),
  }));
}

/** What the compile result says about one song of a document with songs. */
export interface SongSummary {
  name: string;
  totalFrames: number;
  durationSeconds: number;
  framesPerSecond: number;
  /** Play calls per video frame. */
  speed: number;
  /** False when the song plays once. */
  loop: boolean;
  /** Bytes of the song's voice streams. */
  streamBytes: number;
  /** Conservative cycle estimate of one play call while this song plays. */
  worstCaseCycles: number;
}

/** The per-song summary of an arrangement with songs, or undefined. */
function summarizeSongs(arrangement: Arrangement): SongSummary[] | undefined {
  return arrangement.songs?.map((part) => ({
    name: part.name,
    totalFrames: part.arrangement.totalFrames,
    durationSeconds: part.arrangement.totalFrames / part.arrangement.fps,
    framesPerSecond: part.arrangement.fps,
    speed: part.speed,
    loop: part.loop,
    streamBytes: part.streams.reduce((sum, stream) => sum + stream.length, 0),
    worstCaseCycles: part.worstCaseCycles,
  }));
}

/** The arrangement report lines of every song, each starting with the song's name. */
function songsReport(doc: ParsedSidSource, arrangement: Arrangement): string[] | undefined {
  if (!arrangement.songs) return arrangementReport(doc, arrangement);
  return arrangement.songs.flatMap((part, k) => (arrangementReport(songDoc(doc, k), part.arrangement) ?? []).map((line) => `[${part.name}] ${line}`));
}

/**
 * Compiles SIDSource to a C64 program with a frame-based player.
 *
 * The compiler arranges the timeline into per-voice note events with frame-exact onsets
 * (no tempo drift), then encodes them as compact command streams. The 6502 player reads the
 * streams once per frame and runs the per-note modulation itself: hard restart, fast arpeggio,
 * pitch slide, vibrato, pulse-width sweep, and per-SID filters with sweep and per-pattern ramp.
 */
export function compileSidSourceToPrg(doc: ParsedSidSource, options: SidSourceCompileOptions = {}): CompileResult {
  return compilePlayer(doc, options);
}

/**
 * The compiler's cycle estimate for the worst player call (a bound above every measured call) without assembling the
 * player: it arranges the score and packs the voice streams only. It throws what the compile would throw for an
 * invalid or oversize score.
 */
export function estimateSidSourceCycles(doc: ParsedSidSource, options: SidSourceCompileOptions = {}): number {
  return preparePlayer(doc, options).worstCaseCyclesPerCall;
}

/** Warning for a score whose sawtooth voices could clip one side of the mix, or undefined. */
function sawtoothWarning(arrangement: Arrangement): string | undefined {
  const level = arrangement.chips!.reduce((sum, chip, i) => {
    const sustain = arrangement.voices.slice(i * 3, i * 3 + 3).reduce((total, voice) => {
      const peak = voice.notes.reduce((max, { inst }) => {
        const instrument = arrangement.instruments[inst]!;
        const saw = (instrument.wave & 0x20) || instrument.wavetable?.some((step) => String(step.wave).includes("saw"));
        return saw ? Math.max(max, instrument.sr >> 4) : max;
      }, 0);
      return total + peak;
    }, 0);
    return sum + chip.volume * sustain / 225;
  }, 0);
  return level > 10
    ? `Sawtooth level could reach ${level.toFixed(1)} on one pan side (recommended maximum 10). Lower SID volume or sustain, or spread the SIDs across the mixer sides.`
    : undefined;
}

interface PreparedPlayer {
  /** True when the player loops; with several songs, true only when every song loops. */
  loop: boolean;
  /** One stream per voice channel; with several songs, the streams of song 0 first, then song 1 and so on. */
  streams: StreamByte[][];
  arrangement: Arrangement;
  digiCycles: number;
  worstCaseCyclesPerCall: number;
  budgetAt: (system: SystemMode) => number;
  requiresTurbo: (system: SystemMode) => boolean;
  turboOnly: number;
  /** The play call load that comes closest to the budget, for the error message that asks for a turbo CPU. */
  tightest: { cycles: number; available: number; speed: number };
}

/** Options of the PRG compile and the shared preparation. */
export interface SidSourceCompileOptions {
  loop?: boolean;
  compress?: boolean;
  /** A document with several songs: the song the PRG plays (0-based, default 0). */
  song?: number;
  /**
   * SIDSource 1.7: `off` compiles the score without its Ultimate Audio sampler voices, which is the program a machine
   * without the sampler plays; such a build can be a PSID. Default `on`.
   */
  sampler?: "on" | "off";
  /**
   * The beat at which this score starts in a longer piece, for a program that compiles windows of the piece.
   * The hardware voice of a sampler hit with several voices depends on its absolute beat, so every window then assigns a
   * hit the same voice. Default 0.
   */
  samplerOriginBeats?: number;
}

/** The document as the options select it: without its sampler, or with the sampler's origin beat. */
function samplerView(doc: ParsedSidSource, options: SidSourceCompileOptions): ParsedSidSource {
  if (!doc.sampler) return doc;
  if (options.sampler === "off") {
    const { sampler: _sampler, ...rest } = doc;
    return rest;
  }
  if (options.samplerOriginBeats === undefined) return doc;
  if (!Number.isFinite(options.samplerOriginBeats) || options.samplerOriginBeats < 0) throw new SidSourceValidationError("$.sampler", "samplerOriginBeats must be a beat position of 0 or more");
  return { ...doc, sampler: { ...doc.sampler, originBeats: options.samplerOriginBeats } };
}

/** Arranges the score, packs the voice streams and estimates the cycles per call; shared by the PRG and the game build. */
function preparePlayer(doc: ParsedSidSource, options: SidSourceCompileOptions, planned?: Arrangement): PreparedPlayer {
  doc = samplerView(doc, options);
  const prepared = preparePlayerCore(doc, options, planned);
  if (!doc.effects?.length || planned) return prepared;
  // effects: the engine adds its own worst case to every play call and takes part in the budget check.
  const { arrangement } = prepared;
  // A centred voice sounds on a second channel that the effect engine does not write, so it cannot carry effects.
  const centred = new Set((arrangement.mirrors ?? []).map(([source]) => source).filter((source) => source < 3));
  arrangement.effects = doc.effects.map((effect) => {
    const blocked = effect.voices.filter((voice) => centred.has(voice - 1));
    if (blocked.length && effect.voicesListed) {
      throw new SidSourceValidationError(`$.effects.${effect.name}.voices`, `voice ${blocked.join(", ")} of the first SID is centred (it also sounds on a second channel) and cannot carry effects; list the other voices`);
    }
    const voices = effect.voices.filter((voice) => !centred.has(voice - 1));
    if (!voices.length) {
      throw new SidSourceValidationError(`$.effects.${effect.name}`, "all three voices of the first SID are centred; the effect has no voice to play on");
    }
    return { ...effect, voices };
  });
  const extra = effectCyclesBound(arrangement.chips!.length * 3, doc.effects.some((e) => e.steps.some((s) => s.filter === "off")));
  // Each song's own estimate includes the engine as well, so every per-song figure bounds a run with effects.
  arrangement.songs?.forEach((part) => { part.worstCaseCycles += extra; });
  const requiresTurbo = (system: SystemMode) => prepared.requiresTurbo(system)
    || prepared.worstCaseCyclesPerCall + extra > prepared.budgetAt(system);
  return {
    ...prepared,
    worstCaseCyclesPerCall: prepared.worstCaseCyclesPerCall + extra,
    requiresTurbo,
    turboOnly: Number(requiresTurbo("PAL")) | (Number(requiresTurbo("NTSC")) << 1),
    tightest: { ...prepared.tightest, cycles: prepared.tightest.cycles + extra },
  };
}

/**
 * The stream length and loop target of one voice. A document without tracks has one loop for all voices. With tracks and
 * `loop`, each voice uses its own; without `loop` the voice plays its first pass and waits for the song to end.
 */
function voiceLoop(arr: Arrangement, voice: Arrangement["voices"][number], loop: boolean): { total: number; loopFrame?: number } {
  if (arr.perVoiceLoops) return loop && voice.loop ? { total: voice.loop.total, loopFrame: voice.loop.frame } : { total: arr.totalFrames };
  return { total: arr.totalFrames, loopFrame: loop ? arr.clock?.loopFrame : undefined };
}

/**
 * The events of one voice as its stream holds them. A glide on the first note of a loop starts at another note in the
 * later rounds (`again`), and a release before the first note of the voice exists only there (`later`). The stream then writes the calls from the loop target up to that note a second time, with that
 * glide, and loops behind them. The length of a round does not change.
 */
function voiceStream(arr: Arrangement, voice: Arrangement["voices"][number], loop: boolean): { events: StreamEvent[]; total: number; loopFrame?: number } {
  const { total, loopFrame } = voiceLoop(arr, voice, loop);
  const from = loopFrame ?? 0;
  const last = Math.max(...voice.events.map(({ again, later, frame }) => loop && (later || loopFrame !== undefined && again) ? frame : -1));
  if (last < from) return { events: voice.events, total, loopFrame };
  const shift = last + 1 - from;
  const repeated = voice.events.filter(({ frame }) => frame >= from && frame <= last).map(({ again, later, ...event }) => ({
    ...event, frame: event.frame - from + total,
    ...(again ? { bytes: [...event.bytes.slice(0, again.keep), ...again.glide] } : {}), ...(later ? { omitted: false } : {}),
  }));
  return { events: [...voice.events, ...repeated], total: total + shift, loopFrame: from + shift };
}

/** Finishes the instruments of a 1.8 score: first the steps that still change them, then their numbers in the player. */
function finishInstruments(parts: Arrangement[], instruments: Instrument[]): void {
  const finePitches = assignFinePitches(parts, instruments, true);
  if (finePitches.length) for (const part of parts) part.finePitches = finePitches;
  numberInstruments(parts, instruments, instrumentBytes);
}

/** The command that selects instrument `number`: in the opcode up to 63, behind INSTX up to 255. */
function instrumentBytes(number: number): number[] {
  return number < 64 ? [OP.INST + number] : [OP.INSTX, number];
}

function preparePlayerCore(doc: ParsedSidSource, { loop = true, compress = true, song = 0 }: SidSourceCompileOptions,
  planned?: Arrangement): PreparedPlayer {
  if (song !== 0 && !hasSongSelect(doc)) {
    throw new SidSourceValidationError("$.song", `song ${song} does not exist; the document has one song`);
  }
  if (hasSongSelect(doc)) return prepareSongs(doc, { loop, compress, song });
  // A list of one song has no song selector and takes this path. Its loop, its tracks and its own grid count here.
  if (doc.songs) {
    loop = loop && doc.songs[0]!.loop;
    doc = songDoc(doc, 0);
  }
  loop = loop && !doc.end;
  const loopOffsets: number[] = [];
  let streamCalls = 0;
  let streamBytes = 0;
  const streams: StreamByte[][] = [];
  const streamLimit = SIDSOURCE_MEMORY_END - SIDSOURCE_LOAD_ADDRESS - 3;
  const rejectOversize = () => {
    throw new SidSourceValidationError("$.timeline", "the compiled voice streams would end past the $D000 limit (about 50 KB); shorten the timeline or use longer note lengths");
  };
  let previous: { events: StreamEvent[]; total: number; loopFrame?: number; bytes: number } | undefined;
  const packVoice = (v: Arrangement["voices"][number], i: number, part: Arrangement) => {
    const { events, total, loopFrame } = voiceStream(part, v, loop);
    // Identical timed events produce the same packed size. If that size
    // would already exceed the remaining space, avoid packing the copy.
    if (previous && streamBytes + previous.bytes > streamLimit && total === previous.total &&
      loopFrame === previous.loopFrame && sameStreamEvents(events, previous.events)) rejectOversize();
    const tokens = encodeVoiceTokens(events, total, loopFrame);
    let bytes: StreamByte[];
    if (!compress) {
      bytes = [];
      for (const token of tokens) { if (!token.length) loopOffsets[i] = bytes.length; bytes.push(...token); }
    } else {
      const packed = compressVoiceTokens(tokens, i, (offset) => { loopOffsets[i] = offset; });
      streamCalls += packed.calls;
      bytes = packed.bytes;
    }
    streamBytes += bytes.length;
    if (streamBytes > streamLimit) rejectOversize();
    previous = { events, total, loopFrame, bytes: bytes.length };
    streams[i] = bytes;
  };
  // Plain multi-SID scores can be packed and checked one chip at a time. A
  // score with a release tail or generated voices/samples needs the final arrangement.
  const independent = !planned && doc.version === "1.7" && doc.sids.length > 1 && !doc.end && !doc.samples && !doc.sampler && !doc.tracks &&
    !doc.voices.some(({ echo, unison, center }) => echo || unison || center);
  const arrangement = independent
    ? arrangeAll(doc, 0, (part, chip) => part.voices.forEach((voice, channel) => packVoice(voice, chip * 3 + channel, part)))
    : planned ?? arrangeSidSource(doc);
  if (!independent) {
    if (doc.version !== "1.7") finishInstruments([arrangement], arrangement.instruments);
    arrangement.voices.forEach((voice, i) => packVoice(voice, i, arrangement));
  }
  arrangement.loopOffsets = loopOffsets;
  arrangement.streamCalls = streamCalls;

  if (arrangement.samples) validateDigiRate(arrangement.samples, Object.values(CLOCK_HZ));
  const musicCycles = estimatePlayerCycles(arrangement, loop);
  const digiCyclesAt = (system: SystemMode) => arrangement.samples
    ? digiCyclesPerCall(arrangement.samples, arrangement.fps, CLOCK_HZ[system]) : 0;
  const digiCycles = digiCyclesAt(arrangement.system);
  const worstCaseCyclesPerCall = musicCycles + digiCycles;
  const budgetAt = (system: SystemMode) => arrangement.samples
    ? arrangement.samples.oscillator ? Math.floor(CLOCK_HZ[system] / arrangement.fps) - OSCILLATOR_CALL_OVERHEAD
      : Math.floor((CYCLES_PER_FRAME[system] - 1_100) * sidSourceFrameRate(system) / arrangement.fps) - 500
    : stockPlayerBudget(system, Math.max(doc.speed, arrangement.fps / sidSourceFrameRate(system)));
  const requiresTurbo = (system: SystemMode) => musicCycles + digiCyclesAt(system) > budgetAt(system);
  const turboOnly = Number(requiresTurbo("PAL")) | (Number(requiresTurbo("NTSC")) << 1);
  return { loop, streams, arrangement, digiCycles, worstCaseCyclesPerCall, budgetAt, requiresTurbo, turboOnly,
    tightest: { cycles: worstCaseCyclesPerCall, available: budgetAt(arrangement.system), speed: doc.speed } };
}

/**
 * Arranges every song of the document against one shared instrument table, packs each song's voice
 * streams, and builds the arrangement the player is generated from. The result's own fields are the union of the
 * songs (every feature any song uses, the instruments of all songs); `songs` holds what is specific to each song.
 */
function prepareSongs(doc: ParsedSidSource, { loop = true, compress = true, song = 0 }: SidSourceCompileOptions): PreparedPlayer {
  const songList = doc.songs!;
  if (!Number.isInteger(song) || song < 0 || song >= songList.length) {
    throw new SidSourceValidationError("$.song", `song ${song} does not exist; the document has ${songList.length} songs (0-${songList.length - 1})`);
  }
  const pool = createInstrumentPool(instrumentLimit(doc));
  const arranged = songList.map((entry, k) => {
    const view = songDoc(doc, k);
    return { entry, view, arrangement: arrangeSidSource(view, pool) };
  });
  if (doc.version !== "1.7") finishInstruments(arranged.map((part) => part.arrangement), pool.instruments);
  const channels = doc.sids.length * 3;
  // Songs share the sample table: renumber every song's sample commands into one.
  const sampleCommands = mergeSampleCommands(arranged.map(({ arrangement }) => arrangement.samples?.commands),
    arranged.map(({ arrangement }) => arrangement.voices.map(({ events }) => events)), OP.SAMPLE);
  if (sampleCommands.length > 256) {
    throw new SidSourceValidationError("$.samples", "at most 256 distinct start and stop commands fit in all songs together");
  }
  const withSamples = arranged.find(({ arrangement }) => arrangement.samples)?.arrangement.samples;
  const samples: SidSourceSamples | undefined = withSamples && { rate: withSamples.rate, defs: withSamples.defs, commands: sampleCommands };

  const streamLimit = SIDSOURCE_MEMORY_END - SIDSOURCE_LOAD_ADDRESS - 3;
  let streamBytes = 0;
  let streamCalls = 0;
  const packed = arranged.map(({ entry, arrangement }, k) => {
    const songLoop = loop && entry.loop;
    const loopOffsets: number[] = [];
    const streams: StreamByte[][] = [];
    arrangement.voices.forEach((voice, i) => {
      const { events, total, loopFrame } = voiceStream(arrangement, voice, songLoop);
      const tokens = encodeVoiceTokens(events, total, loopFrame);
      let bytes: StreamByte[];
      if (!compress) {
        bytes = [];
        for (const token of tokens) { if (!token.length) loopOffsets[i] = bytes.length; bytes.push(...token); }
      } else {
        const result = compressVoiceTokens(tokens, k * channels + i, (offset) => { loopOffsets[i] = offset; });
        streamCalls += result.calls;
        bytes = result.bytes;
      }
      streamBytes += bytes.length;
      if (streamBytes > streamLimit) {
        throw new SidSourceValidationError(`$.songs[${k}].timeline`, "the compiled voice streams of all songs would end past the $D000 limit (about 50 KB); shorten a timeline or use longer note lengths");
      }
      streams[i] = bytes;
    });
    return { songLoop, loopOffsets, streams };
  });

  // The union of the per-SID facts: code for a feature that one song uses is part of the player for all of them.
  const startArrangement = arranged[song]!.arrangement;
  const unionChips: ChipArrangement[] = startArrangement.chips!.map((chip, i) => {
    const own = arranged.map(({ arrangement }) => arrangement.chips![i]!);
    return {
      ...chip,
      hasFilterTable: own.some((c) => c.hasFilterTable),
      playsFilterTable: own.some((c) => c.playsFilterTable),
      hasFilterMod: own.some((c) => c.hasFilterMod),
      hasOffset: own.some((c) => c.hasOffset),
      filter: { ...chip.filter, used: own.some((c) => c.filter.used), stepFixed: Math.max(...own.map((c) => c.filter.stepFixed)) },
    };
  });
  const arrangement: Arrangement = {
    ...startArrangement,
    voices: startArrangement.voices.map((_, i) => ({
      notes: arranged.flatMap((part) => part.arrangement.voices[i]!.notes),
      events: arranged.flatMap((part) => part.arrangement.voices[i]!.events),
    })),
    chips: unionChips,
    samples,
    streamCalls,
    loopOffsets: undefined,
    startSong: song,
    findings: new SidSourceFindings(),
  };
  if (samples) validateDigiRate(samples, Object.values(CLOCK_HZ));

  const estimates = arranged.map(({ arrangement: part }, k) => {
    const view: Arrangement = { ...part, chips: unionChips, samples, streamCalls };
    const musicCycles = estimatePlayerCycles(view, packed[k]!.songLoop);
    const digiAt = (system: SystemMode) => samples ? digiCyclesPerCall(samples, part.fps, CLOCK_HZ[system]) : 0;
    const budgetAt = (system: SystemMode) => samples
      ? Math.floor((CYCLES_PER_FRAME[system] - 1_100) * sidSourceFrameRate(system) / part.fps) - 500
      : stockPlayerBudget(system, Math.max(part.speed, part.fps / sidSourceFrameRate(system)));
    return { musicCycles, digiAt, budgetAt, speed: part.speed };
  });
  const system = arrangement.system;
  const requiresTurbo = (at: SystemMode) => estimates.some((e) => e.musicCycles + e.digiAt(at) > e.budgetAt(at));
  const turboOnly = Number(requiresTurbo("PAL")) | (Number(requiresTurbo("NTSC")) << 1);
  const load = (e: typeof estimates[number]) => (e.musicCycles + e.digiAt(system)) / e.budgetAt(system);
  const tight = estimates.reduce((a, b) => (load(b) > load(a) ? b : a));
  const songs: ArrangedSong[] = arranged.map(({ entry, arrangement: part }, k) => ({
    name: entry.name,
    arrangement: part,
    chips: part.chips!,
    loop: packed[k]!.songLoop,
    streams: packed[k]!.streams,
    loopOffsets: packed[k]!.loopOffsets,
    speed: part.speed,
    worstCaseCycles: estimates[k]!.musicCycles + estimates[k]!.digiAt(system),
  }));
  arrangement.songs = songs;
  arrangement.tuning = arranged.every(({ arrangement: part }) => JSON.stringify(part.tuning) === JSON.stringify(startArrangement.tuning))
    ? startArrangement.tuning : (() => { throw new Error("SIDSOURCE compiler defect: the voice detune differs between songs"); })();
  const worstCaseCyclesPerCall = Math.max(...songs.map((part) => part.worstCaseCycles));
  return {
    loop: songs.every((part) => part.loop),
    streams: songs.flatMap((part) => part.streams),
    arrangement,
    digiCycles: Math.max(...estimates.map((e) => e.digiAt(system))),
    worstCaseCyclesPerCall,
    budgetAt: (at) => Math.min(...estimates.map((e) => e.budgetAt(at))),
    requiresTurbo,
    turboOnly,
    tightest: { cycles: tight.musicCycles + tight.digiAt(system), available: tight.budgetAt(system), speed: tight.speed },
  };
}

/**
 * Lint of the arrangement: the arrangement checks (per song for a document with songs, with the song's name in front
 * of the position) and, for songs, the patterns, sections and songs that nothing plays.
 */
function lintPlan(doc: ParsedSidSource, arrangement: Arrangement): void {
  const findings = arrangement.findings;
  if (!findings) return;
  if (arrangement.songs) {
    arrangement.songs.forEach((part, k) => {
      const own = part.arrangement.findings!;
      lintArrangement(songDoc(doc, k), part.arrangement, own);
      findings.merge(own.all(), `song "${part.name}": `);
    });
  } else {
    // A list of one song reads as that song: its tempo and its grid, not those of the document.
    lintArrangement(doc.songs ? songDoc(doc, 0) : doc, arrangement, findings);
  }
  for (const found of lintSongs(doc)) findings.add(found.code, found.first, found.message);
}

/** The error of a song that does not fit below $D000. `streamStart` is where the stream data starts in the assembled player. */
function checkMemoryFit({ streams, arrangement }: PreparedPlayer, streamStart: number): void {
  const sampleBytes = arrangement.samples ? digiDataBytes(arrangement.samples) : 0;
  const bankBytes = samplerEmbeddedBytes(arrangement.sampler?.config);
  const projectedEnd = streamStart + streams.reduce((sum, st) => sum + st.length, 0) + sampleBytes + bankBytes;
  if (bankBytes && projectedEnd + 3 > SIDSOURCE_MEMORY_END) {
    throw new SidSourceValidationError("$.sampler.bank.load", `the embedded sampler bank (${bankBytes} bytes) does not fit below $D000 with the player; use bank.load: external and place the bank in the REU from the program that runs the music`);
  }
  // The PRG installer also writes three bytes after the program (an empty BASIC program).
  if (projectedEnd + 3 > SIDSOURCE_MEMORY_END) {
    const kb = ((projectedEnd - SIDSOURCE_LOAD_ADDRESS) / 1024).toFixed(1);
    throw new SidSourceValidationError(
      "$.timeline",
      `the compiled song needs ${kb} KB and would end at $${projectedEnd.toString(16).toUpperCase()}, past the $D000 limit (about 50 KB); shorten the timeline or use longer note lengths` +
        (sampleBytes ? `. With the BASIC terminator it needs ${projectedEnd + 3 - SIDSOURCE_LOAD_ADDRESS} bytes and includes ${sampleBytes} sample bytes. Use a lower sample rate or shorter samples` : ""),
    );
  }
}

/** Calls beyond which a player is not measured; the static estimate then decides. */
const MEASURED_MAX_CALLS = 100_000;
/** Cycles kept free above the measured worst call, for player state that differs in later passes of a loop. */
const MEASURED_MARGIN_CYCLES = 50;
/** Share of the CPU time that the video chip takes on a screen with text. */
const VIDEO_SHARE = 0.055;
/** Cycles per call besides the player and the sample NMI with the oscillator method: the IRQ entry; the display is off. */
const OSCILLATOR_CALL_OVERHEAD = 120;
/** How much more the slowest `gt_tick` (a loop back and a step that sets four registers) costs than the fastest one. */
const GLOBAL_TABLE_VARIATION_CYCLES = 170;

function gcd(a: number, b: number): number {
  return b ? gcd(b, a % b) : a;
}

/**
 * The calls that cover the song, one further pass of its loop and every alignment of a `global_table` with it: the table
 * loops on its own, so its heavy steps move against the song from pass to pass. `aligned` is false when all alignments
 * need more than MEASURED_MAX_CALLS calls; the count then covers the song only.
 */
function measuredCalls(arrangement: Arrangement, loop: boolean): { calls: number; aligned: boolean } {
  const { totalFrames, globalTables: tables = [] } = arrangement;
  const lead = (arrangement.startSteps?.length ?? 0) + 4;
  const loopFrame = arrangement.clock?.loopFrame ?? 0;
  const pass = loop ? totalFrames - loopFrame : 0;
  const song = lead + totalFrames + pass;
  // A song that stops after one pass meets each table step once.
  if (!tables.length || (!loop && !arrangement.explicitEnd)) return { calls: song, aligned: true };
  // After an explicit end the player keeps running, and a looping table with it, for as long as the machine does.
  if (!loop) return { calls: song, aligned: tables.every(({ table }) => table.loop === undefined) };
  let period = 1;
  let tableStart = 0;
  for (const { table } of tables) {
    const length = (from: number) => table.steps.slice(from).reduce((sum, step) => sum + step.calls, 0);
    const own = table.loop === undefined ? 1 : length(table.loop);
    tableStart = Math.max(tableStart, table.loop === undefined ? length(0) : length(0) - own);
    period = (period / gcd(period, own)) * own;
  }
  const calls = lead + Math.max(loopFrame, tableStart) + (pass / gcd(pass, period)) * period + pass;
  return calls <= MEASURED_MAX_CALLS ? { calls, aligned: true } : { calls: song, aligned: false };
}

/** What measurePlayerCycles found. `lateCalls` calls start late, by up to `latest` cycles. */
interface MeasuredPlayer { worst: number; calls: number; lateCalls: number; latest: number }

/** Latest start of a call of a player that catches up, in cycles: 12 ms, which is not heard as a wrong time. */
const LATEST_CALL_CYCLES = 12_000;

/**
 * Whether a sample can play in a player call, by the number of the call from the start of the song. Every call when a
 * sample loops. A few calls around each sample count as well, because the player starts a few calls before the song.
 */
function sampleCalls({ samples, fps, totalFrames, clock }: Arrangement): (call: number) => boolean {
  if (!samples) return () => false;
  const starts = samples.commands.filter(({ name }) => name !== undefined);
  if (starts.some(({ name, pitch }) => samples.defs.get(name!)!.loop || pitch !== 0)) return () => true;
  const busy = new Uint8Array(totalFrames + 16);
  for (const { name, at } of starts) {
    const length = Math.ceil(fps * (samples.defs.get(name!)!.sampleCount + 1) / samples.rate);
    for (const frame of at) busy.fill(1, frame, frame + length + 16);
  }
  const loopFrame = clock?.loopFrame ?? 0;
  return (call) => busy[call < totalFrames ? call : loopFrame + (call - totalFrames) % (totalFrames - loopFrame)] === 1;
}

/**
 * The worst call of the assembled player on the bundled 6502 emulator, over init and the calls of
 * measuredCalls (the player has no input, so these calls are the ones it will make), plus the table variation when not
 * every alignment was run. A call in which a sample can play takes `samples` cycles more. Undefined when a call needs more than
 * `limit`. With `queue` a call may be longer when the calls behind it make up for it: `average` cycles are free per call, and no
 * call may start more than `latest` cycles late. Also undefined for what is not measured: several songs, effects, samples, and songs longer than MEASURED_MAX_CALLS.
 */
function measurePlayerCycles(doc: ParsedSidSource, { arrangement, loop, streams, turboOnly }: PreparedPlayer, limit: number, samples: number, queue?: { average: number; latest: number }): MeasuredPlayer | undefined {
  if (arrangement.instruments.some((inst) => inst.shortStep) || arrangement.songs || arrangement.effects || (arrangement.samples && !arrangement.samples.oscillator && !arrangement.samples.fast) || arrangement.perVoiceLoops) return undefined;
  const { calls, aligned } = measuredCalls(arrangement, loop);
  if (calls > MEASURED_MAX_CALLS) return undefined;
  const extra = aligned ? 0 : (arrangement.globalTables ?? []).reduce((sum, { table }) => sum + GLOBAL_TABLE_VARIATION_CYCLES + (table.packable ? PACKED_GLOBAL_TABLE_CYCLES : 0), 0);
  const cpu = playerInMemory(buildPlayerAsm(arrangement, streams, loop, turboOnly));
  const sampled = sampleCalls(arrangement);
  let worst = 0, lateCalls = 0, latest = 0;
  for (let i = 0, late = 0; i < calls; i++) {
    if (late) lateCalls += 1;
    const cycles = cpu.call(SIDSOURCE_PLAY_ADDRESS);
    worst = Math.max(worst, cycles);
    const total = cycles + extra + (sampled(i) ? samples : 0);
    if (!queue) { if (total > limit) return undefined; continue; }
    late = Math.max(0, late + total - queue.average);
    latest = Math.max(latest, late);
    if (late > queue.latest) return undefined;
  }
  return { worst: worst + extra, calls, lateCalls, latest: Math.ceil(latest) };
}

/** Delay of a player call that is heard on a note with a short attack, and calls that show how often it occurs. */
const LATE_CYCLES = 1500;
const LATE_CALLS = 5000;

/**
 * The share of player calls that start late because the calls before them took longer than their period, without the time
 * of samples. Undefined for a score that is not measured, as in measurePlayerCycles.
 */
export function lateCallShare(doc: ParsedSidSource): number | undefined {
  return finishSteps(lateCallShareSteps(doc));
}

export function* lateCallShareSteps(doc: ParsedSidSource): Generator<void, number | undefined> {
  const { arrangement, streams, turboOnly } = preparePlayer(doc, { loop: true });
  if (arrangement.songs || arrangement.effects || arrangement.samples || !arrangement.chips) return undefined;
  const cpu = playerInMemory(buildPlayerAsm(arrangement, streams, true, turboOnly)), free = CLOCK_HZ[arrangement.system] / arrangement.fps * (1 - VIDEO_SHARE);
  let count = 0;
  for (let i = 0, late = 0; i < LATE_CALLS; i++) {
    if (i % 128 === 0) yield;
    late = Math.max(0, late + cpu.call(SIDSOURCE_PLAY_ADDRESS) - free);
    if (late > LATE_CYCLES) count += 1;
  }
  return count / LATE_CALLS;
}

/** The emulated CPU with a player in memory, after its init call. */
function playerInMemory(asm: string): Cpu6502 {
  const prg = assemblePlayer(asm, { fileName: "sidsource_player.asm", loadAddress: SIDSOURCE_LOAD_ADDRESS }).prg;
  const mem = new Uint8Array(0x10000);
  mem.set(prg.subarray(2), SIDSOURCE_LOAD_ADDRESS);
  mem[1] = 0x37;
  mem[0xdd04] = 0xff; // the oscillator method waits for room before its next NMI
  const cpu = new Cpu6502(mem);
  cpu.call(SIDSOURCE_INIT_ADDRESS);
  return cpu;
}

/** Cycles from the raster interrupt to the player: the instruction it interrupts, the interrupt and the KERNAL entry. */
const RASTER_IRQ_CYCLES = 7 + 7 + 29;
/** The same with the acknowledge and the prologue of the player, for the calculation of a player that cannot be measured. */
const BURST_ENTRY_CYCLES = 150;
/** The most cycles that a border line leaves before line 48: from line 251. */
const MAX_RASTER_CYCLES = 109 * 63;

type RasterField = "hard_restart.regate" | "hard_restart.start_level" | "hard_restart.late_start" | "release_start: late";

/**
 * The longest waits of the gate routines in one call of a `steady_writes` player, one after the other, and what the fields
 * of the score add to them. A turn of a waiting loop takes one cycle more when the loop crosses a page.
 */
function gateWaits(arr: Arrangement, loop: boolean): { cycles: number; fields: Partial<Record<RasterField, number>> } {
  type Waits = { cycles: number; fields: Partial<Record<RasterField, number>> };
  const none = (): Waits => ({ cycles: 0, fields: {} });
  const add = (to: Waits, field: RasterField, cycles: number): void => {
    to.cycles += cycles;
    to.fields[field] = (to.fields[field] ?? 0) + cycles;
  };
  const turns = (count: number): number => regateWaitCycles(count, 0) / REGATE_LOOP_CYCLES * (REGATE_LOOP_CYCLES + 1);
  const late = arr.instruments.some((inst) => inst.restart?.late);
  const frames = new Map<number, Waits>(), peaks: Waits[] = [];
  for (const { events, loop: own } of arr.voices) {
    const total = arr.perVoiceLoops ? own!.total : arr.totalFrames;
    const wrapFrame = (arr.perVoiceLoops ? own!.frame : arr.clock?.loopFrame) ?? 0;
    const voice = new Map<number, Waits>();
    for (const { frame, bytes: [op, ...args] } of events) {
      if (op !== OP.REGATE && op !== OP.REGATEX && op !== OP.RELATE) continue;
      const at = loop && frame === total ? wrapFrame : frame;
      const calls = arr.perVoiceLoops ? voice : frames;
      const call = calls.get(at) ?? none();
      calls.set(at, call);
      if (op === OP.RELATE) add(call, "release_start: late", REGATE_CYCLES + turns(args[0]!));
      else if (op === OP.REGATE) add(call, "hard_restart.regate", REGATE_CYCLES);
      else if (late && args[0] === 0 && args[2] === LATE_TURNS && args[3] === 1) add(call, "hard_restart.late_start", REGATEX_BURST_CYCLES + turns(LATE_TURNS + 1));
      else {
        add(call, "hard_restart.regate", REGATEX_BURST_CYCLES + turns(args[2]!));
        add(call, "hard_restart.start_level", turns(args[3]!));
      }
    }
    // Voices that loop on their own periods can meet in any call.
    if (arr.perVoiceLoops) peaks.push([...voice.values()].reduce((worst, call) => call.cycles > worst.cycles ? call : worst, none()));
  }
  if (!arr.perVoiceLoops) return [...frames.values()].reduce((worst, call) => call.cycles > worst.cycles ? call : worst, none());
  const sum = none();
  for (const { fields } of peaks) for (const [field, cycles] of Object.entries(fields)) add(sum, field as RasterField, cycles);
  return sum;
}

/**
 * The time from the raster interrupt to the last SID write of the slowest call, run on the bundled 6502 emulator over the
 * calls of measuredCalls. Page crossings and the writes that end a song which plays once are part of it. Undefined for a
 * score that is not measured: voices that loop on their own periods, and songs longer than MEASURED_MAX_CALLS.
 */
function measureRasterWrites({ arrangement, loop }: PreparedPlayer, { prg, symbols }: ReturnType<typeof assemblePlayer>): { cycles: number; ending: boolean } | undefined {
  if (arrangement.perVoiceLoops) return undefined;
  const { calls } = measuredCalls(arrangement, loop);
  if (calls > MEASURED_MAX_CALLS) return undefined;
  const mem = new Uint8Array(0x10000);
  mem.set(prg.subarray(2), SIDSOURCE_LOAD_ADDRESS);
  mem[1] = 0x37;
  mem[0xd019] = 1;
  mem[0xea31] = 0x60; // the player leaves through the KERNAL; here that returns to the caller
  const irq = symbols.get("irq")!, chips = arrangement.chips!.map(({ address }) => address);
  let start = 0, last = 0;
  const cpu: Cpu6502 = new Cpu6502(mem, {
    write: (address) => { if (chips.some((base) => address >= base && address < base + 25)) last = cpu.cycles - start; },
    read: (address) => address === 0xdd0e ? 0 : undefined, // the timer that `short_step` waits for has run out
  });
  cpu.call(SIDSOURCE_INIT_ADDRESS);
  mem[0x0314] = irq & 0xff;
  mem[0x0315] = irq >> 8;
  let worst = 0, ending = false;
  for (let i = 0; i < calls; i++) {
    start = cpu.cycles;
    last = 0;
    cpu.call(irq);
    // A song that plays once gives the interrupt back to the KERNAL in its last call.
    const ended = mem[0x0314] !== (irq & 0xff) || mem[0x0315] !== irq >> 8;
    if (last > worst) { worst = last; ending = ended; }
    if (ended) break;
  }
  return { cycles: RASTER_IRQ_CYCLES + worst, ending };
}

/** Throws when a call of a `player.raster_line` score can write the SID after the border: from line 48 on, badlines move the writes. */
function checkRasterLine(prepared: PreparedPlayer, assembled: ReturnType<typeof assemblePlayer>): void {
  const { arrangement, loop, tightest } = prepared, line = arrangement.rasterLine!;
  const limit = (48 - line + 312) % 312 * 63;
  const measured = measureRasterWrites(prepared, assembled);
  const waits = gateWaits(arrangement, loop);
  const sids = arrangement.chips!.length;
  const gap = steadyWritesCycles(sids, arrangement.writeGap) - steadyWritesCycles(sids);
  // Without a measurement the waits follow one another, a delay loop of `write_gap` may cross a page, and a song that
  // plays once writes the SID again after the calculation of its last call.
  const cycles = measured?.cycles ?? BURST_ENTRY_CYCLES + steadyWritesCycles(sids) + gap + Math.ceil(gap / 5) + waits.cycles + (loop ? 0 : tightest.cycles);
  if (cycles <= limit) return;
  const costs: Array<[string, number]> = [...Object.entries(waits.fields) as Array<[string, number]>, ["write_gap", gap]];
  const [field, cost] = costs.reduce((worst, entry) => entry[1] > worst[1] ? entry : worst, ["", 0]);
  const advice: Record<string, string> = {
    "hard_restart.regate": "shorten it or let fewer voices attack in the same call" + (arrangement.writeOrder ? "; the gaps of one SID pass together only for voices that write_order lists in ascending order" : ""),
    "hard_restart.start_level": "lower it or let fewer voices attack in the same call",
    "hard_restart.late_start": "leave it out on some of the voices that attack in the same call",
    "release_start: late": "leave it out on some of the voices whose notes end in the same call",
    "write_gap": "shorten it",
  };
  const help = measured?.ending ? "this is the call that ends a song which plays once, and it silences the SID after its calculation; loop the song"
    : cost > 0 ? `${field} costs the most time (up to ${Math.round(cost)} cycles): ${advice[field]}`
      : `the register writes of ${sids} SID${sids > 1 ? "s" : ""} alone take this long; use fewer SIDs`;
  const earlier = line !== 251 && cycles <= MAX_RASTER_CYCLES ? " Or choose an earlier border line, such as raster_line: 251." : ` No border line leaves more than ${MAX_RASTER_CYCLES} cycles.`;
  throw new SidSourceValidationError("$.player.raster_line",
    `the SID writes do not fit before the next badline: the last one comes ${cycles} cycles after the start of line ${line}, which leaves ${limit}; ${help}.${earlier}`);
}

/** Throws when the player does not fit its call period at 1 MHz. Returns the measurement when only it shows that it fits. */
function checkCycleBudget(doc: ParsedSidSource, prepared: PreparedPlayer, planned?: Arrangement): MeasuredPlayer | undefined {
  const { arrangement, digiCycles, requiresTurbo, tightest } = prepared;
  if (!arrangement.chips) return undefined;
  const availableCycles = tightest.available;
  const required = tightest.cycles / availableCycles;
  if (!planned && requiresTurbo(arrangement.system) && !doc.cpu) {
    const limit = availableCycles - MEASURED_MARGIN_CYCLES, measured = measurePlayerCycles(doc, prepared, limit, digiCycles);
    if (measured !== undefined) return measured;
    // A player that catches up needs the time on average only. The video chip takes a twentieth of it.
    if (catchesUp(arrangement)) {
      const period = CLOCK_HZ[arrangement.system] / arrangement.fps;
      const queued = measurePlayerCycles(doc, prepared, limit, digiCycles, { average: period * (1 - VIDEO_SHARE) - MEASURED_MARGIN_CYCLES, latest: Math.max(period, LATEST_CALL_CYCLES) });
      if (queued !== undefined) return queued;
    }
    let detail = "";
    if (doc.version !== "1.7" && !arrangement.songs) {
      const costs: VoiceCycleCost[] = [];
      estimatePlayerCycles(arrangement, prepared.loop, costs);
      costs.sort((a, b) => b.cycles - a.cycles || a.slot - b.slot);
      if (costs.length) detail = `; largest voice estimates: ${costs.slice(0, 6).map(({ slot, cycles, tables }) =>
        `SID ${Math.floor(slot / 3) + 1} voice ${slot % 3 + 1} (${cycles} cycles${tables.length ? `, ${tables.join(", ")}` : ""})`).join("; ")}`;
    }
    throw new SidSourceValidationError("$.cpu",
      `the player needs up to ${tightest.cycles} cycles per call at speed ${tightest.speed}${digiCycles ? ` including ${digiCycles} for the CIA2 digi NMI` : ""} (${availableCycles} available at 1 MHz ${arrangement.system}); use cpu: turbo for a CPU speed of at least ${Math.ceil(required)} MHz${detail}`);
  }
  return undefined;
}

/** The warning for a player that only the measurement accepts. A player that catches up can have late calls. */
function measuredWarning({ worst, calls, lateCalls, latest }: MeasuredPlayer, { cycles, available }: { cycles: number; available: number }, clock: number, fps: number): string {
  const start = `the cycle estimate of ${cycles} per call exceeds the ${available} available at 1 MHz; the player was measured at ${worst} cycles in its worst call`;
  if (!lateCalls) return `${start} and fits.`;
  const period = Math.round(clock / fps);
  return `${start}${worst > period ? `, longer than the ${period} cycles between two calls` : ""}. It keeps the mean call rate, but ${lateCalls} of ${calls} measured calls start late, by up to ${latest} cycles (${(latest * 1000 / clock).toFixed(1)} ms). The interrupt routines around the call can add to these delays.`;
}

/** True for the assembler's errors about a program that does not fit in the 64 KB address space. */
function isPastAddressSpace(error: unknown): boolean {
  return error instanceof AssemblyError && /passes \$FFFF|outside \$0000-\$FFFF/.test(error.message);
}

/**
 * The size check of the PRG: the player and its tables are assembled with empty streams, which gives the exact start of
 * the stream data without the cost of assembling the streams. Streams larger than 64 KB would otherwise wrap the
 * address counter inside the assembler. Only the step records of effects (up to 32 effects of 255 steps, 11 bytes each)
 * can make the player itself larger than 64 KB. buildPlayerAsm also rejects instrument tables that are too long.
 */
function checkPlayerFits(prepared: PreparedPlayer): void {
  const { loop, streams, arrangement, turboOnly } = prepared;
  const asm = buildPlayerAsm(arrangement, streams.map(() => [OP.LOOP]), loop, turboOnly, false);
  let layout;
  try {
    layout = assemblePlayer(asm, { fileName: "sidsource_player.asm", loadAddress: SIDSOURCE_LOAD_ADDRESS });
  } catch (error) {
    if (!arrangement.effects || !isPastAddressSpace(error)) throw error;
    const bytes = arrangement.effects.reduce((sum, effect) => sum + effect.steps.length * SIDSOURCE_EFFECT_STEP_BYTES, 0);
    throw new SidSourceValidationError("$.effects",
      `the compiled player would end past the $D000 limit (about 50 KB); the sound effect steps alone take ${bytes} bytes; use fewer or shorter effects`);
  }
  try {
    checkMemoryFit(prepared, layout.symbols.get("stream0")!);
  } catch (error) {
    // A gap of up to several kilobytes can lie before the table pages. Without it the score may fit.
    if (arrangement.tightPages || !arrangement.compactColumns) throw error;
    arrangement.tightPages = true;
    checkPlayerFits(prepared);
  }
}

/**
 * Every check of compileSidSourceToPrg, without assembling the note data: the score is arranged and packed, the player and
 * its tables are built and assembled with empty streams (table limits and memory size), then the cycle budget
 * (`cpu: turbo`) is checked. Throws what the compile would throw, except an error of the assembler in the note data.
 */
export function checkSidSourceCompiles(doc: ParsedSidSource, options: SidSourceCompileOptions = {}): void {
  const prepared = preparePlayer(doc, options);
  checkPlayerFits(prepared);
  checkCycleBudget(doc, prepared);
  const { arrangement, streams, loop, turboOnly } = prepared;
  if (arrangement.rasterLine !== undefined) {
    checkRasterLine(prepared, assemblePlayer(buildPlayerAsm(arrangement, streams, loop, turboOnly), { fileName: "sidsource_player.asm", loadAddress: SIDSOURCE_LOAD_ADDRESS }));
  }
}

function compilePlayer(doc: ParsedSidSource, options: SidSourceCompileOptions,
  planned?: Arrangement): CompileResult {
  const prepared = preparePlayer(doc, options, planned);
  const { loop, streams, arrangement, digiCycles, worstCaseCyclesPerCall, budgetAt, requiresTurbo, turboOnly, tightest } = prepared;
  // Check the size before assembling the streams.
  checkPlayerFits(prepared);
  const sampleBytes = arrangement.samples ? digiDataBytes(arrangement.samples) : 0;
  const warnings: string[] = [];
  if (arrangement.findings) {
    lintPlan(doc, arrangement);
    for (const finding of arrangement.findings.list()) warnings.push(formatFinding(finding));
  }
  if (arrangement.samples) {
    warnings.push(`CIA2 digi playback reserves up to ${digiCycles} CPU cycles per player call${arrangement.samples.oscillator ? "" : " and temporarily replaces the sample SID's master volume"}.`);
  }
  let measured: MeasuredPlayer | undefined;
  if (arrangement.chips) {
    measured = checkCycleBudget(doc, prepared, planned);
    if (measured) warnings.push(measuredWarning(measured, tightest, CLOCK_HZ[arrangement.system], arrangement.fps));
    const sawtooth = sawtoothWarning(arrangement);
    if (sawtooth) warnings.push(sawtooth);
  }
  const asm = buildPlayerAsm(arrangement, streams, loop, turboOnly);
  const assembled = assemblePlayer(asm, { fileName: "sidsource_player.asm", loadAddress: SIDSOURCE_LOAD_ADDRESS });
  if (arrangement.rasterLine !== undefined) checkRasterLine(prepared, assembled);
  const prg = Buffer.from(assembled.prg);
  const endAddress = SIDSOURCE_LOAD_ADDRESS + prg.length - 2;
  for (const [label, expected] of [["install", SIDSOURCE_PRG_ENTRY], ["init_vec", SIDSOURCE_INIT_ADDRESS], ["play_vec", SIDSOURCE_PLAY_ADDRESS],
    ...(arrangement.effects ? [["sfx_vec", SIDSOURCE_SFX_ADDRESS] as const] : []), ["prg_end", endAddress]] as const) {
    if (assembled.symbols.get(label) !== expected) throw new Error(`SIDSOURCE player layout error: ${label} is not at $${expected.toString(16)}`);
  }
  // After the PRG's SYS returns, BASIC's program and variables start right behind the player.
  const basicFreeBytes = Math.max(0, SIDSOURCE_BASIC_END - (endAddress + 3));
  if (basicFreeBytes < 1024) {
    warnings.push(
      basicFreeBytes === 0
        ? `The PRG ends at $${endAddress.toString(16).toUpperCase()}, past BASIC's memory ($A000): after it returns to BASIC, any BASIC command that needs memory fails with ?OUT OF MEMORY. The music keeps playing.`
        : `The PRG leaves only ${basicFreeBytes} bytes of BASIC memory after it returns to BASIC.`,
    );
  }
  return {
    prg,
    entryAddress: SIDSOURCE_PRG_ENTRY,
    initAddress: SIDSOURCE_INIT_ADDRESS,
    playAddress: SIDSOURCE_PLAY_ADDRESS,
    loadAddress: SIDSOURCE_LOAD_ADDRESS,
    endAddress,
    totalFrames: arrangement.totalFrames,
    framesPerSecond: arrangement.fps,
    instrumentCount: arrangement.instruments.length - 1,
    streamBytes: streams.map((s) => s.length),
    durationSeconds: arrangement.totalFrames / arrangement.fps,
    loopTo: (arrangement.songs ? doc.songs![arrangement.startSong!]!.loopTo : doc.loopTo) === undefined ? undefined
      : (arrangement.songs ? doc.songs![arrangement.startSong!]!.loopTo! : doc.loopTo!) + 1,
    arrangement: planned ? undefined : songsReport(doc, arrangement),
    lint: arrangement.findings?.list(),
    ...(arrangement.songs ? { songs: summarizeSongs(arrangement), startSong: arrangement.startSong } : {}),
    ...(arrangement.effects ? { sfxAddress: SIDSOURCE_SFX_ADDRESS, effects: summarizeEffects(arrangement.effects) } : {}),

    basicFreeBytes,
    warnings,
    worstCaseCyclesPerCall,
    digiCyclesPerCall: digiCycles,
    digiWorstCaseCyclesPerNmi: arrangement.samples ? digiPeakCycles(arrangement.samples) : 0,
    sampleBytes,
    sampleDefinitions: Object.fromEntries([...(arrangement.samples?.defs ?? [])].filter(([name]) => !name.endsWith("~")).map(([name, sample]) => [name, sample.stats])),
    bytesBelowD000: SIDSOURCE_MEMORY_END - (endAddress + 3),
    requiresTurbo: measured === undefined && requiresTurbo(arrangement.system),
    irqAddress: assembled.symbols.get("irq")!,
    playTickAddress: assembled.symbols.get("play")!,
    digiNmiAddress: assembled.symbols.get("digi_nmi"),
    digiChainAddress: assembled.symbols.get("digi_chain"),
    ...(arrangement.sampler ? { sampler: samplerSummary(arrangement, assembled.symbols) } : {}),
  };
}

/** The register writes of the Ultimate Audio sampler for a whole song, computed on the host without building a PRG. */
export interface SidSourceSamplerWrites {
  /** Player calls of one pass and calls per second. */
  totalFrames: number;
  fps: number;
  /** Writes per player call in the player's order, offsets from $DF20. */
  frames: Map<number, Array<[number, number]>>;
  spans: SamplerSpan[];
  /** The bank the start addresses point into. */
  bank: SamplerBank;
  notes: SamplerSummary["notes"];
  /** Present when the song loops: the call it continues at after `totalFrames`. */
  loopFrame?: number;
}

/**
 * Resolves the sampler voices of one song of `doc` to register writes per player call, as the compiled
 * player writes them, with no limit from the PRG's memory. A program that plays its own register stream (SID Noel)
 * allocates the whole piece once with this function and merges the writes by absolute call. Undefined for a document
 * without a sampler.
 */
export function sidSourceSamplerEvents(doc: ParsedSidSource, options: { song?: number; samplerOriginBeats?: number; loop?: boolean } = {}): SidSourceSamplerWrites | undefined {
  doc = samplerView(doc, options);
  if (!doc.sampler) return undefined;
  const song = options.song ?? 0;
  const arrangement = arrangeSidSource(doc.songs ? songDoc(doc, song) : doc);
  if (!arrangement.sampler) return undefined;
  const { config, events } = arrangement.sampler;
  const bank = buildSamplerBank(config);
  const frames = new Map([...events.frames].map(([frame, entry]) => [frame, samplerFrameWrites(config, entry, bank)] as const));
  const loops = (options.loop ?? true) && (doc.songs ? doc.songs[song]?.loop !== false : !doc.end);
  return {
    totalFrames: arrangement.totalFrames, fps: arrangement.fps, frames, spans: events.spans, bank, notes: samplerSummary(arrangement, new Map()).notes,
    ...(loops ? { loopFrame: arrangement.clock?.loopFrame ?? 0 } : {}),
  };
}

/**
 * The sampler writes of absolute player call `call` of a run that may pass the end of the song: a looping song
 * continues at its loop frame, as the player does; a song that plays once has no writes after its end.
 */
export function samplerWritesAtCall(writes: SidSourceSamplerWrites, call: number): ReadonlyArray<readonly [number, number]> {
  let frame = call;
  if (call >= writes.totalFrames) {
    if (writes.loopFrame === undefined || writes.loopFrame >= writes.totalFrames) return [];
    frame = writes.loopFrame + ((call - writes.totalFrames) % (writes.totalFrames - writes.loopFrame));
  }
  return writes.frames.get(frame) ?? [];
}

/** The writes of the first `calls` player calls of a run, with the song's loop repeated (see {@link samplerWritesAtCall}). */
export function samplerRunWrites(writes: SidSourceSamplerWrites, calls: number): Map<number, ReadonlyArray<readonly [number, number]>> {
  const out = new Map<number, ReadonlyArray<readonly [number, number]>>();
  for (let call = 0; call < calls; call++) {
    const list = samplerWritesAtCall(writes, call);
    if (list.length) out.set(call, list);
  }
  return out;
}

function samplerSummary(arrangement: Arrangement, symbols: ReadonlyMap<string, number>): SamplerSummary {
  const { config, events } = arrangement.sampler!;
  const bank = buildSamplerBank(config);
  const notes = events.hits.filter((h) => h.note !== undefined)
    .map((h) => ({ path: h.path, sample: h.def.name, note: h.note!, divider: h.divider, cents: Math.round(h.cents * 100) / 100 }));
  let worstCycles = 0;
  for (const entry of events.frames.values()) {
    worstCycles = Math.max(worstCycles, samplerFrameCommands(entry).reduce((sum, command) => sum + samplerCommandCycles(command), 0));
  }
  return {
    flagAddress: symbols.get("ua_present")!, installAddress: symbols.get("ua_install")!,
    target: config.target, load: config.load, base: config.base, bank: { bytes: bank.bytes, entries: bank.entries },
    embeddedBytes: samplerEmbeddedBytes(config), spans: events.spans, notes,
    worstCents: notes.reduce((max, n) => Math.max(max, Math.abs(n.cents)), 0), worstCyclesPerCall: worstCycles,
  };
}

/** Where a game build puts the player, its data and its zero page bytes (S4a). */
export interface SidSourceGameLayout {
  /** Address of the entry table: `origin+0` init, `+3` play, `+6` stop, `+9` sfx stub. */
  origin: number;
  /** Address of the separate data block (streams and tables); without it the data follows the player. */
  dataOrigin?: number;
  /** First of the two zero page bytes of the stream pointer (`ptr`); a multi-SID player also uses `zeroPage+2` and `+3`. */
  zeroPage: number;
}

/** Entry points at fixed offsets from the origin. */
export const SIDSOURCE_GAME_ENTRY = { init: 0, play: 3, stop: 6, sfx: 9 } as const;
/** Size of the entry table. */
export const SIDSOURCE_GAME_TABLE_BYTES = 12;
export const SIDSOURCE_GAME_MIN_ORIGIN = 0x0200;
export const SIDSOURCE_GAME_DEFAULT_ZERO_PAGE = 0xfb;

/** What the compiler knows about a game build before measuring and formatting. */
export interface SidSourceGameImage {
  origin: number;
  dataOrigin?: number;
  zeroPage: number;
  /** Player code, constants and, without a data origin, the data; the RAM variables are not part of it. */
  player: Uint8Array;
  /** Streams and tables when a data origin was given. */
  data?: Uint8Array;
  /** Every label of the assembled source (the equates `ptr` and `sid_io` included) with its address. */
  symbols: ReadonlyMap<string, number>;
  /** Half-open address ranges the player writes besides the zero page, the stack, $01 and the SID registers. */
  ramRanges: Array<[number, number]>;
  /** The part of `ramRanges` inside the player image: operand bytes of instructions the player patches (it cannot run from ROM). */
  patchedCode: Array<[number, number]>;
  /** First address behind the player image, behind the RAM, and behind the data. */
  imageEnd: number;
  ramEnd: number;
  dataEnd?: number;
  /** Half-open zero page ranges: the stream pointer and, with several SIDs, the SID pointer. */
  zeroPageRanges: Array<[number, number]>;
  sidAddresses: number[];
  loop: boolean;
  system: SystemMode;
  totalFrames: number;
  /** First frame the song returns to when it loops, or undefined for a loop from the start. */
  loopFrame?: number;
  /** Play calls per second of music, and play calls per video frame (the score's speed; song 0's with several songs). */
  framesPerSecond: number;
  playCallsPerFrame: number;
  /** Several songs: what is specific to each song. `totalFrames`, `loop` and `loopFrame` above are song 0's. */
  songs?: Array<SongSummary & { loopFrame?: number }>;
  estimatedWorstCycles: number;
  streamBytes: number[];
  arrangement?: string[];
  lint?: SidSourceFinding[];
  warnings: string[];
  /** The sound effects behind the `sfx` entry, in index order. */
  effects?: EffectSummary[];
  /** The Ultimate Audio sampler; the game loads the bank and calls `installAddress` before init. */
  sampler?: SamplerSummary;
}

function hex4(n: number): string {
  return n.toString(16).toUpperCase().padStart(4, "0");
}

/**
 * Rewrites the PRG player source for a game build: no installer, IRQ handler or CIA setup, an `init` that takes the
 * clock in X, a `stop` entry and a play-once ending that leaves the KERNAL IRQ alone.
 */
function toGamePlayer(code: string, arr: Arrangement, loop: boolean, selectSong: boolean): string {
  const installer = /^\ndo_install:[\s\S]*?\ninit_core:\n/;
  if (!installer.test(code)) throw new Error("SIDSOURCE player code changed: the installer block was not found");
  // X = 0 PAL, 1 NTSC (any other value counts as NTSC), $FF = read the KERNAL flag at $02A6 (nonzero on PAL).
  const prelude = `
game_init:
${selectSong ? "  sta song_sel\n" : ""}  cpx #$FF
  bne gi_given
  lda $02A6
  and #1
  eor #1
  jmp init_core
gi_given:
  txa
  beq gi_clock
  lda #1
gi_clock:
init_core:
`;
  code = code.replace(installer, () => prelude);
  if (!loop) {
    const finish = /  lda \$0314\n[\s\S]*?(?=finish_done:)/;
    if (!finish.test(code)) throw new Error("SIDSOURCE player code changed: the play-once IRQ restore was not found");
    code = code.replace(finish, () => "").replace(/kernal_cia_lo:.*\nkernal_cia_hi:.*\n/, () => "");
  }
  const addresses = (arr.chips ?? [{ address: 0xd400 }]).map((chip) => chip.address);
  const stop = addresses.map((address, i) => `  lda #0
  ldx #$18
gs_${i}:
  sta $${hex4(address)},x
  dex
  bpl gs_${i}
`).join("");
  return `${code}
game_stop:
  lda $01
  pha
  lda #$36
  sta $01
${stop}  pla
  sta $01
  rts
`;
}

/** Checks the layout options that do not depend on the score. */
function checkGameLayout(layout: SidSourceGameLayout): void {
  // The entry table (12 bytes) must fit below $D000 at the origin; the data block only has to start there.
  const address = (value: number, path: string, span: number) => {
    if (!Number.isInteger(value)) throw new SidSourceValidationError(path, "must be an integer address");
    if (value < SIDSOURCE_GAME_MIN_ORIGIN || value + span > SIDSOURCE_MEMORY_END) {
      throw new SidSourceValidationError(path, `must lie in $${hex4(SIDSOURCE_GAME_MIN_ORIGIN)}-$${hex4(SIDSOURCE_MEMORY_END - span)}; the player and its data must end below $D000 (a KERNAL banked out build is not supported)`);
    }
  };
  address(layout.origin, "$.origin", SIDSOURCE_GAME_TABLE_BYTES);
  if (layout.dataOrigin !== undefined) address(layout.dataOrigin, "$.dataOrigin", 1);
  if (!Number.isInteger(layout.zeroPage) || layout.zeroPage < 0x02 || layout.zeroPage > 0xfe) {
    throw new SidSourceValidationError("$.zeroPage", "must be a zero page address from $02 to $FE ($00 and $01 are the processor port)");
  }
}

/**
 * Compiles the player for use inside a game: assembled at `layout.origin` with no BASIC stub, IRQ or CIA setup and
 * no KERNAL use. Returns the bytes and the facts the caller needs to measure and document them.
 */
export function compileSidSourceGameImage(doc: ParsedSidSource, layout: SidSourceGameLayout, options: { loop?: boolean } = {}): SidSourceGameImage {
  if (doc.player?.fastIrq) {
    throw new SidSourceValidationError("$.player.fast_irq", "in a game the host controls the music interrupt");
  }
  if (doc.player?.rasterLine !== undefined) {
    throw new SidSourceValidationError("$.player.raster_line", "in a game the host controls the player call");
  }
  checkGameLayout(layout);
  if (doc.samples) throw new SidSourceValidationError("$.samples", "CIA2 NMI digi samples need an installed interrupt and are not available in a game build");
  if (doc.sampler && doc.sampler.load !== "external") {
    throw new SidSourceValidationError("$.sampler.bank.load", "a game build does not carry the sampler bank: set bank.load: external, load the bank into the REU from the game and call sidsource_sampler_detect before init");
  }
  const { loop, streams, arrangement, worstCaseCyclesPerCall, budgetAt, requiresTurbo, turboOnly, tightest } = preparePlayer(doc, { loop: options.loop });
  const sidPointer = Boolean(arrangement.chips);
  if (layout.zeroPage + (sidPointer ? 3 : 1) > 0xff) {
    throw new SidSourceValidationError("$.zeroPage", `a ${sidPointer ? "multi-SID" : "single-SID"} player needs ${sidPointer ? 4 : 2} zero page bytes; the highest base is $${hex2(0x100 - (sidPointer ? 4 : 2))}`);
  }
  const split = layout.dataOrigin !== undefined;
  const sourceName = { fileName: "sidsource_game.asm", loadAddress: layout.origin };
  const assemble = (source: string) => {
    try {
      return assemblePlayer(source, sourceName);
    } catch (error) {
      if (error instanceof AssemblyError && /Overlapping output/.test(error.message)) {
        throw new SidSourceValidationError("$.dataOrigin", "the data block overlaps the player; move it or the origin");
      }
      if (isPastAddressSpace(error)) {
        throw new SidSourceValidationError(arrangement.effects ? "$.effects" : split ? "$.dataOrigin" : "$.origin",
          `the player and its data would end past $FFFF, far beyond the $D000 limit; lower the origin or the data origin${arrangement.effects ? ", or use fewer or shorter effects" : ""}`);
      }
      throw error;
    }
  };
  // The player and its tables are assembled once with empty streams to learn the layout, then for real.
  const probe = assemble(buildPlayerAsm(arrangement, streams.map(() => [OP.LOOP]), loop, turboOnly, false, layout));
  const growth = streams.reduce((sum, stream) => sum + stream.length, 0) - streams.length;
  const probeAt = (label: string) => probe.symbols.get(label)!;
  const ramEnd = probeAt("game_ram_end") + (split ? 0 : growth);
  const dataEnd = split ? probeAt("game_data_end") + growth : undefined;
  const fits = (end: number, what: string) => {
    if (end > SIDSOURCE_MEMORY_END) {
      throw new SidSourceValidationError("$.timeline", `the ${what} would end at $${hex4(end)}, past the $D000 limit; lower the origin, shorten the timeline or use longer note lengths`);
    }
  };
  fits(ramEnd, split ? "player" : "player and data");
  if (dataEnd !== undefined) {
    fits(dataEnd, "data");
    if (layout.dataOrigin! < ramEnd && layout.origin < dataEnd) {
      throw new SidSourceValidationError("$.dataOrigin", `the data block $${hex4(layout.dataOrigin!)}-$${hex4(dataEnd - 1)} overlaps the player and its variables $${hex4(layout.origin)}-$${hex4(ramEnd - 1)}`);
    }
  }
  const asm = buildPlayerAsm(arrangement, streams, loop, turboOnly, true, layout);
  const assembled = assemble(asm);
  const load = assembled.prg[0]! | (assembled.prg[1]! << 8);
  const bytes = (from: number, to: number) => new Uint8Array(assembled.prg.subarray(2 + from - load, 2 + to - load));
  const imageEnd = assembled.symbols.get("game_image_end")!;
  const dataStart = layout.dataOrigin;
  const { ranges: ramRanges, patched } = gameRamRanges(asm, assembled.symbols, imageEnd);
  const warnings: string[] = [];
  if (arrangement.findings) {
    lintPlan(doc, arrangement);
    for (const finding of arrangement.findings.list()) warnings.push(formatFinding(finding));
  }
  if (arrangement.chips) {
    const sawtooth = sawtoothWarning(arrangement);
    if (sawtooth) warnings.push(sawtooth);
  }
  if (doc.cpu === "turbo") {
    warnings.push("cpu: turbo is switched on by the PRG installer; a game build leaves the CPU speed to the game, which must run at the speed the score was written for.");
  }
  if (requiresTurbo(arrangement.system)) {
    warnings.push(`The player needs up to ${tightest.cycles} cycles per call, more than the ${tightest.available} left in a stock ${arrangement.system} frame at speed ${tightest.speed}; the game must budget for it.`);
  }
  return {
    origin: layout.origin,
    dataOrigin: layout.dataOrigin,
    zeroPage: layout.zeroPage,
    player: bytes(layout.origin, imageEnd),
    data: dataStart === undefined ? undefined : bytes(dataStart, dataEnd!),
    symbols: assembled.symbols,
    ramRanges,
    patchedCode: patched,
    imageEnd,
    ramEnd,
    dataEnd,
    zeroPageRanges: [[layout.zeroPage, layout.zeroPage + 2], ...(sidPointer ? [[layout.zeroPage + 2, layout.zeroPage + 4] as [number, number]] : [])],
    sidAddresses: (arrangement.chips ?? [{ address: 0xd400 }]).map((chip) => chip.address),
    loop: arrangement.songs ? arrangement.songs[0]!.loop : loop,
    system: arrangement.system,
    totalFrames: arrangement.totalFrames,
    loopFrame: (arrangement.songs ? arrangement.songs[0]!.loop : loop) ? arrangement.clock?.loopFrame : undefined,
    framesPerSecond: arrangement.fps,
    playCallsPerFrame: arrangement.speed,
    estimatedWorstCycles: worstCaseCyclesPerCall,
    ...(arrangement.effects ? { effects: summarizeEffects(arrangement.effects) } : {}),
    ...(arrangement.sampler ? { sampler: samplerSummary(arrangement, assembled.symbols) } : {}),
    streamBytes: streams.map((stream) => stream.length),
    arrangement: songsReport(doc, arrangement),
    lint: arrangement.findings?.list(),
    warnings,
    ...(arrangement.songs ? { songs: summarizeSongs(arrangement)!.map((summary, k) => ({
      ...summary,
      ...(summary.loop && arrangement.songs![k]!.arrangement.clock?.loopFrame !== undefined ? { loopFrame: arrangement.songs![k]!.arrangement.clock!.loopFrame } : {}),
    })) } : {}),
  };
}

/**
 * The address ranges the player writes, half-open and merged where they touch: every `name: .res n` of the source,
 * every constant defined with `.byte` that an instruction stores to (the filter constants are reloaded per SID,
 * `wt_clock` and `port_clock` hold the clock), and the operand bytes of instructions that the player patches
 * (`sta label+n` into code, as the tuning lookup does), which are also returned separately in `patched`.
 */
function gameRamRanges(asm: string, symbols: ReadonlyMap<string, number>, imageEnd: number): { ranges: Array<[number, number]>; patched: Array<[number, number]> } {
  const lines = asm.split("\n");
  const bytes = new Map<string, number>();
  const reservedNames = new Set<string>();
  for (const line of lines) {
    const definition = /^([A-Za-z_]\w*):\s*\.byte\s+(.*)$/.exec(line);
    if (definition) bytes.set(definition[1]!, definition[2]!.split(",").length);
    const reserved = /^([A-Za-z_]\w*):\s*\.res\s+\d+\s*$/.exec(line);
    if (reserved) reservedNames.add(reserved[1]!);
  }
  const ranges: Array<[number, number]> = [];
  const patched: Array<[number, number]> = [];
  const stored = new Set<string>();
  for (const line of lines) {
    const reserved = /^([A-Za-z_]\w*):\s*\.res\s+(\d+)\s*$/.exec(line);
    if (reserved) ranges.push([symbols.get(reserved[1]!)!, symbols.get(reserved[1]!)! + Number(reserved[2])]);
    const store = /^\s+(?:sta|stx|sty|inc|dec|asl|lsr|rol|ror)\s+([A-Za-z_]\w*)(?:\+(\d+))?/.exec(line);
    if (!store) continue;
    const name = store[1]!;
    const address = symbols.get(name);
    if (bytes.has(name)) stored.add(name);
    else if (address !== undefined && address >= 0x100 && address < imageEnd && !reservedNames.has(name)) patched.push([address + Number(store[2] ?? 0), address + Number(store[2] ?? 0) + 1]);
  }
  for (const name of stored) ranges.push([symbols.get(name)!, symbols.get(name)! + bytes.get(name)!]);
  const merge = (list: Array<[number, number]>) => {
    list.sort((a, b) => a[0] - b[0]);
    const merged: Array<[number, number]> = [];
    for (const range of list) {
      const last = merged[merged.length - 1];
      if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
      else merged.push([range[0], range[1]]);
    }
    return merged;
  };
  return { ranges: merge([...ranges, ...patched]), patched: merge(patched) };
}

/** Project a resolved arrangement to one SID. The source score keeps its original version. */
export function projectSidSourceStem(doc: ParsedSidSource, arrangement: Arrangement, chip: number): Arrangement {
  const sid = doc.sids[chip];
  if (!sid) throw new RangeError(`SID ${chip} is not declared`);
  const first = chip * 3;
  const sources = new Map(arrangement.mirrors?.map(([source, target]) => [target, source]));
  const voices = arrangement.voices.slice(first, first + 3).map((voice, channel) => {
    const source = sources.get(first + channel);
    const events = source === undefined ? voice.events : [
      ...voice.events,
      ...arrangement.voices[source]!.events.filter(({ bytes }) =>
        bytes[0] !== OP.SAMPLE && bytes[0] !== OP.SETVOL && bytes[0] !== OP.FILTERMOD && bytes[0] !== OP.FILTEROFFSET),
    ];
    return { ...voice, events: events.filter(({ bytes }) => bytes[0] !== OP.SAMPLE) };
  });
  const original = arrangement.chips?.[chip];
  return {
    ...arrangement, voices, findings: undefined,
    tuning: arrangement.tuning && voices.map((_, i) => arrangement.tuning![sources.get(first + i) ?? first + i]!),
    chips: original ? [{ ...original, address: 0xd400, owner: original.owner === undefined ? undefined : original.owner - first }] : undefined,
    filter: original?.filter ?? arrangement.filter,
    samples: undefined, mirrors: undefined, turbo: false,
  };
}

/** Export one arranged SID stem as a PSID for offline reference rendering. */
export function compileSidSourceStem(doc: ParsedSidSource, arrangement: Arrangement, chip: number): Buffer {
  const projected = projectSidSourceStem(doc, arrangement, chip);
  const metadata: ParsedSidSource = { ...doc, samples: undefined, sids: [{ ...doc.sids[chip]!, address: 0xd400 }] };
  return compileSidSourceToSid(metadata, compilePlayer(metadata, {}, projected).prg).sid;
}

/** Refuses the scores that no SID file can hold. */
export function validateSidSourcePsidMap(doc: ParsedSidSource): void {
  if (doc.sampler) {
    throw new SidSourceValidationError("$.sampler", "the Ultimate Audio sampler needs PRG or game output: a SID player cannot load the REU bank or map $DF20. Compile with --no-sampler (compile option sampler: \"off\") for the SID-only PSID");
  }
  if (doc.samples && doc.songs?.length) {
    throw new SidSourceValidationError("$.samples", "a SID file with samples holds one song; use PRG output, or remove songs");
  }
}

/** A score as a SID file: compile `doc`, whose SIDs lie at the addresses of the file, and pass this to {@link compileSidSourceToSid}. */
export interface SidSourceSidExport {
  doc: ParsedSidSource;
  /** The version 5 header; absent for versions 2 to 4. */
  v5?: SidV5Plan;
  /** What the file changes or cannot hold. */
  notes: SidExportNote[];
}

/**
 * Plans the SID file of a score. Up to three SIDs with one at $D400 become a version 2 to 4 file; other maps, or
 * `version: 5`, become a version 5 file, in which SIDs can move to another address. `keepAddresses` is for code that
 * is compiled already and refuses a map that the format cannot address.
 */
export function planSidSourceSidExport(doc: ParsedSidSource, options: SidExportOptions = {}, keepAddresses = false): SidSourceSidExport {
  if (doc.player?.rasterLine !== undefined) {
    throw new SidSourceValidationError("$.player.raster_line", "raster timing uses the PRG installer; export a PRG");
  }
  if (doc.player?.fastIrq) {
    throw new SidSourceValidationError("$.player.fast_irq", "fast_irq changes the interrupt of the PRG installer and has no effect in a SID file; export a PRG");
  }
  validateSidSourcePsidMap(doc);
  const wanted = options.version ?? "auto";
  const fits = doc.sids.length <= 3 && doc.sids.some(({ address }) => address === SID_V5_PRIMARY);
  const five = wanted === 5 || (wanted === "auto" && (!fits || [options.model, options.panLayout, options.panMode, options.addressLayout].some((value) => value !== undefined)));
  const notes: SidExportNote[] = [];
  let result: SidSourceSidExport;
  if (five) {
    let v5: SidV5Plan;
    try {
      v5 = planSidV5(doc.sids, options, keepAddresses);
    } catch (error) {
      if (error instanceof RangeError) throw new SidSourceValidationError("$.sids", error.message);
      throw error;
    }
    notes.push(...v5.notes);
    result = { doc: { ...doc, sids: doc.sids.map((sid, i) => ({ ...sid, address: v5.addresses[i]! })) }, v5, notes };
  } else {
    if (!fits) {
      throw new SidSourceValidationError("$.sids", doc.sids.length > 3 ? "SID file versions 2 to 4 hold at most 3 SIDs; use version 5 or PRG output"
        : "SID file versions 2 to 4 need a primary SID at $D400; use version 5 or PRG output");
    }
    const panned = doc.sids.filter(({ pan }) => pan !== undefined);
    if (panned.length) {
      notes.push({ code: "SID-PAN", loss: true, message: `SID file versions 2 to 4 hold no stereo placement: ${panned.map(({ id, pan }) => `${id} ${pan}`).join(", ")}; version 5 (--sid-version 5) holds left, centre and right` });
    }
    result = { doc, notes };
  }
  const { cut } = sidTexts(doc, five);
  if (doc.song.copyright === undefined) {
    if (cut.length) notes.push({ code: "SID-TEXT", loss: true, message: `the SID file header has room for 32 characters of the ${cut.join(" and the ")}` });
  } else {
    for (const field of cut) notes.push({ code: "SID-TEXT", loss: true, message: `the SID file header shortens ${field} to fit` });
  }
  if (doc.cpu === "turbo") notes.push({ code: "SID-CPU", loss: true, message: "a SID file cannot ask for a turbo CPU, which this score needs; at 1 MHz it may not play at the right speed" });
  const lost = notes.filter(({ loss }) => loss);
  if (options.strict && lost.length) throw new SidSourceValidationError("$.sids", `the SID file would not hold the whole score: ${lost.map(({ message }) => message).join("; ")}`);
  return result;
}

const SID_HEADER_CREDITS = { author: "SIDSOURCE", released: "c64bridge SIDSOURCE" } as const;
// Reproduces the checksums recorded in existing preservation bundles.
const HISTORICAL_SID_HEADER_CREDITS = { author: "SIDWAVE", released: "c64bridge SIDWAVE" } as const;

/** Text layout for the SID header. Retain the existing layout when copyright is absent. */
function sidTexts(doc: ParsedSidSource, five: boolean, credits: { author: string; released: string } = SID_HEADER_CREDITS) {
  const title = doc.song.title ?? "Untitled";
  const author = doc.song.author ?? credits.author;
  const released = doc.song.copyright ?? credits.released;
  const texts = [title, author, released];
  const chars = texts.map((value) => Array.from(value));
  const fields = ["title", "author", "copyright"];
  const cut: string[] = [];
  const long = chars.some((value) => value.length > 32);
  const size = chars.reduce((sum, value) => sum + value.length, 0);
  if (doc.song.copyright === undefined) {
    const packed = five && long && size <= 94 && title !== "" && author !== "";
    return { texts, packed, cut: packed ? cut : fields.filter((_, i) => chars[i]!.length > 32) };
  }
  if (five && long && chars.every((value) => value.length > 0)) {
    let excess = Math.max(0, size - 94);
    for (const i of [2, 1, 0]) {
      const amount = Math.min(excess, chars[i]!.length - 1);
      if (!amount) continue;
      chars[i]!.length -= amount;
      cut.push(fields[i]!);
      excess -= amount;
    }
    const packed = chars.some((value) => value.length > 32);
    return { texts: chars.map((value) => value.join("")), packed, cut };
  }
  return { texts, packed: false, cut: fields.filter((_, i) => chars[i]!.length > 32) };
}

/**
 * Wraps the compiled PRG in a SID file of version 2 to 5. Init and play are the player's fixed entry points;
 * the clock flag follows the document's mode. Multispeed init sets the CIA play rate.
 * `entryAddress` is accepted for compatibility and ignored.
 */
export function compileSidSourceToSid(
  doc: ParsedSidSource,
  prg: Uint8Array,
  options?: { entryAddress?: number; initAddress?: number; playAddress?: number; startSong?: number; relocation?: { startPage: number; pageLength: number }; plan?: SidSourceSidExport; historicalHeaderCredits?: boolean },
): { sid: Buffer } {
  // Without a plan the PRG is compiled already, so its SIDs stay where they are.
  const { v5 } = options?.plan ?? planSidSourceSidExport(doc, {}, true);
  const primary = doc.sids.find(({ address }) => address === 0xd400);
  const headerSids = v5 || !primary ? [] : [primary, ...doc.sids.filter((sid) => sid !== primary)];
  const version = v5 ? 5 : headerSids.length >= 3 ? 4 : headerSids.length === 2 ? 3 : 2;
  // HVSC SID_file_format.txt: v2-v5 all start their data at $7C.
  const headerSize = 0x7c;
  const header = Buffer.alloc(headerSize, 0);
  // Samples need the interrupts of a real C64, which only an RSID describes. Its init is the installer of the PRG: it
  // starts the CIA timer and the NMI itself, so the file has no play address.
  const real = Boolean(doc.samples);
  header.write(real ? "RSID" : "PSID", 0, "ascii");
  header.writeUInt16BE(version, 4);
  header.writeUInt16BE(headerSize, 6); // data offset
  header.writeUInt16BE(0, 8); // load address taken from the first two data bytes
  header.writeUInt16BE(real ? SIDSOURCE_PRG_ENTRY : options?.initAddress ?? SIDSOURCE_INIT_ADDRESS, 10);
  header.writeUInt16BE(real ? 0 : options?.playAddress ?? SIDSOURCE_PLAY_ADDRESS, 12);
  header.writeUInt16BE(doc.songs?.length ?? 1, 14); // songs
  header.writeUInt16BE((options?.startSong ?? 0) + 1, 16); // start song (1-based); the first song by default
  header.writeUInt32BE(real ? 0 : psidSpeedBits(doc, !doc.songs && needsTimer(doc.song.mode, doc.speed, playerCallRate(doc))), 18); // bit n selects CIA timer timing for song n+1
  const credits = options?.historicalHeaderCredits ? HISTORICAL_SID_HEADER_CREDITS : SID_HEADER_CREDITS;
  const { texts, packed } = sidTexts(doc, v5 !== undefined, credits);
  if (packed) {
    let at = 0x16;
    for (const text of texts) at += writeLatin1(header, text, at, 96) + 1;
  } else {
    texts.forEach((text, i) => writeLatin1(header, text, 0x16 + 32 * i));
  }
  const clockBits = doc.song.mode === "NTSC" ? 0b10 : 0b01;
  const flags = headerSids.reduce((bits, { model }, i) =>
    bits | ((model === "6581" ? 1 : model === "8580" ? 2 : 0) << (4 + 2 * i)), clockBits << 2);
  const modelBits = v5?.model === "6581" ? 1 : v5?.model === "8580" ? 2 : 0;
  header.writeUInt16BE(v5 ? flags | (modelBits << 4) | (SID_PAN_LAYOUTS.indexOf(v5.panLayout) << 6) | (SID_PAN_MODES.indexOf(v5.panMode) << 8) : flags, 0x76);
  if (options?.relocation) {
    header[0x78] = options.relocation.startPage;
    header[0x79] = options.relocation.pageLength;
  }
  if (v5 && v5.count > 1) {
    header[0x7a] = (v5.addressLayout << 4) | v5.count;
    header[0x7b] = v5.start === undefined ? 0 : (v5.start - 0xd000) >> 4;
  }
  if (!v5 && version >= 3) header[0x7a] = (headerSids[1]!.address - 0xd000) >> 4;
  if (!v5 && version >= 4) header[0x7b] = (headerSids[2]!.address - 0xd000) >> 4;
  const body = Buffer.isBuffer(prg) ? prg : Buffer.from(prg);
  return { sid: Buffer.concat([header, body]) };
}

function writeLatin1(buf: Buffer, text: string, offset: number, limit = 32): number {
  let safe = "";
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    safe += code < 0x20 || (code >= 0x7f && code <= 0x9f) ? " " : code <= 0xff ? ch : "?";
    if (safe.length === limit) break;
  }
  return buf.write(safe, offset, limit, "latin1");
}

export function hzToSidFrequency(hz: number, system: SystemMode): number {
  const phi2 = system === "PAL" ? 985_248 : 1_022_727;
  const value = Math.round((hz * 16_777_216) / phi2);
  return Math.max(0, Math.min(0xffff, value));
}

const CLOCK_HZ: Record<SystemMode, number> = { PAL: 985_248, NTSC: 1_022_727 };
/** CPU cycles per video frame: 312 lines x 63 cycles (PAL), 263 lines x 65 cycles (NTSC). */
const CYCLES_PER_FRAME: Record<SystemMode, number> = { PAL: 312 * 63, NTSC: 263 * 65 };
/** Video frame rate of a real C64: 50.1245 Hz on PAL, 59.8262 Hz on NTSC. The player runs once per frame. */
/** Player calls per second: `call_rate`, or `speed` calls per video frame. */
export function playerCallRate(doc: Pick<ParsedSidSource, "callRate" | "speed" | "song">): number {
  return doc.callRate ?? sidSourceFrameRate(doc.song.mode) * doc.speed;
}

/** True when a timer must call the player: more than one call per frame, or a `call_rate` that is not the frame rate. */
function needsTimer(system: SystemMode, speed: number, callsPerSecond: number): boolean {
  return speed > 1 || Math.abs(callsPerSecond / sidSourceFrameRate(system) - 1) > 1e-4;
}

export function sidSourceFrameRate(system: SystemMode): number {
  return CLOCK_HZ[system] / CYCLES_PER_FRAME[system];
}

/** Highest playable MIDI note for a system: B7 exceeds the 16-bit frequency register at the PAL clock. */
export function maxSidSourceMidi(system: SystemMode): number {
  let midi = 107;
  while (Math.round((midiToHz(midi) * 16_777_216) / CLOCK_HZ[system]) > 0xffff) midi -= 1;
  return midi;
}

function waveformToCtrl(w: string): number {
  const wf = (w || "pulse").toLowerCase();
  // wavetable steps: no waveform bits (test, gate, ring and sync alone).
  if (wf === "none") return 0;
  if (wf.startsWith("noise+")) return 0x80 | waveformToCtrl(wf.slice(6));
  if (wf.includes("tri") && wf.includes("saw") && wf.includes("pulse")) return 0x70;
  if (wf.includes("tri") && wf.includes("pulse")) return 0x50;
  if (wf.includes("saw") && wf.includes("pulse")) return 0x60;
  if (wf.includes("tri") && wf.includes("saw")) return 0x30;
  if (wf.startsWith("tri")) return 0x10;
  if (wf.startsWith("saw")) return 0x20;
  if (wf.startsWith("noise")) return 0x80;
  return 0x40;
}

// ---------------------------------------------------------------------------
// Arrangement: timeline -> per-voice note events

export interface Instrument {
  ad: number;
  sr: number;
  wave: number;
  pw: number;
  pwStep: number;
  pwMin: number;
  pwMax: number;
  /**
   * Vibrato amplitude factors as mantissa/shift pairs: amplitude = ft[note] * mant >> (8 + shift), with the factor
   * 2^(d/12) - 1 above the note and 1 - 2^(-d/12) below it, so the pitch swings exactly ±depth semitones.
   */
  vibUp: [number, number];
  vibDown: [number, number];
  vibRate: number; // phase increment per frame (256 = one cycle)
  vibDelay: number;
  /**
   * vibrato fade: 16-bit increment per call of the fade level, ceil(65536 / fade calls). The player
   * scales the triangle by the level's high byte / 256 until the level overflows, then plays the full depth.
   */
  vibFade?: number;
  /** `vibrato.depth_reg`: depth N in register units, quarter period in calls, step N / quarter in 16.8. */
  vibRegDepth?: number;
  vibRegQuarter?: number;
  vibRegStep?: number;
  /** `vibrato.period` (SIDSource 1.9), beside `vibRegDepth` and a `vibRegQuarter` that can be half a call. */
  vibSwing?: VibratoSwing;
  arp: number[]; // semitone offsets; empty = none
  arpSpeed: number;
  slideSemis: number;
  slideSpeed: number;
  /** round(65536 / speed): the player's per-frame slide step is magnitude x slideRecip / 256 (16.8 fixed point). */
  slideRecip: number;
  /** `slide: { add, wrap }`: register units added per call (0: a stopped slide that holds its offset). */
  slideAdd?: number;
  slideWrap?: boolean;
  filter: number;
  ring?: boolean;
  sync?: boolean;
  sourceNote?: string;
  wavetable?: Array<Record<string, any>>;
  waveloop?: number;
  pulsetable?: SidSourceRegisterTable;
  pulseAlternate?: number;
  /** `pulsetable: continue`: the note goes on with the pulse table and the width of its voice. */
  pulseGoesOn?: true;
  /** `row_pause`: the pause of the pulse table, in calls before the next row; 0 is the first call of a row. */
  pulsePause?: number;
  filtertable?: SidSourceRegisterTable;
  tablesEnd?: TablesEnd;
  /** Only holds the filter table of a `set` on a new note or a rest (1.9); no voice plays it. */
  carrier?: true;
  releaseStart?: "late" | "at_once";
  shortStep?: { cycles: number; reg?: number; wave?: number; pulseWidth?: number };
  attackAtOnce?: true;
  restart?: { frames: number; ad: number; sr: number; test: boolean; silent?: boolean; wave?: number; regate?: boolean; adsr?: boolean; off?: number; level?: number; late?: boolean };
}

export interface ArrangedNote {
  start: number;
  end: number;
  midi: number;
  /** Offset of the pitch from `midi` in cents (SIDSource 1.8). */
  cents?: number;
  inst: number;
  legato?: boolean;
  portamento?: number;
  /** `portamento: { add }`: register units per call toward the note. */
  portamentoAdd?: number;
  /** `set` on the note's ties (or on the legato note itself), in frame order. */
  sets?: SetEvent[];
  /** The fields of each `set` with its start frame, for the exporters. */
  setFields?: Array<{ frame: number; fields: SidSourceSetFields }>;
  glideFrom?: number;
  glideFromCents?: number;
  /** `gate_off` of the instrument that sounds, for a legato note that follows. */
  instrumentGateOff?: number;
  gateOff?: number;
  releaseFrame?: number;
  /** The `gate_off` that was cut to the note's length, which a tie behind the end of the round makes longer. */
  unshortenedGateOff?: number;
  /** A legato note directly behind a tie that is a rest in the first round. */
  legatoBehindRestTie?: boolean;
  /** The early release that the note writes for `release_start: at_once`. */
  settle?: { frame: number; bytes: number[] };
  /** A legato note without an instrument of its own: it takes the one that sounds. */
  inheritsInstrument?: boolean;
  /** Why the rounds of the loop cannot be played as written (`LOOP-TIE`). */
  loopTie?: string;
  sustain?: number;
  /** Silent note that only drives a sync or ring source oscillator (source_note). */
  hidden?: boolean;
  percussion?: boolean;
  beat?: number;
  path?: string;
  volume?: number;
  section?: number;
  attack?: number;
  release?: number;
  /** Fade window applied to this note's sustain level, if any. */
  fade?: { start: number; end: number };
  /** A chord-arp entry and the accent flag, which a follower with its own instrument needs. */
  chord?: { offsets: number[]; speed: number };
  accented?: boolean;
  /** Name of the instrument as written in the score (`lib:` prefix for the built-in library); used by the exporters. */
  instrumentName?: string;
}

/** A length check of a note that runs once ties have extended the note to its full length. */
interface LengthCheck {
  path: string;
  minFrames: number;
  /** The note bends or slides and must reach its target while it sounds. */
  glide: boolean;
  gateOff?: number;
  /** The gate_off comes from the instrument or pattern, so a shorter note keeps one sounding call instead of failing. */
  shorten?: boolean;
}

type GlobalEvent =
  | { frame: number; kind: "filtermod"; step: number; count: number }
  | { frame: number; kind: "volume"; value: number }
  | { frame: number; kind: "foffset"; value: number; res: number };

export interface ChipArrangement {
  address: number;
  volume: number;
  filter: Arrangement["filter"];
  hasFilterTable: boolean;
  /** A voice of this chip that is not a centre mirror (which copies its source's register writes) plays an instrument with a filter table. */
  playsFilterTable?: boolean;
  hasFilterMod: boolean;
  /** filter.owner: global voice slot and static routing bits ($D417 low nibble) of this chip. */
  owner?: number;
  route?: number;
  hasOffset?: boolean;
}

export interface Arrangement {
  fps: number;
  speed: number;
  /** `call_spacing`. */
  callSpacing?: number[];
  framesPerBeat: number;
  totalFrames: number;
  system: SystemMode;
  instruments: Instrument[];
  /** Authored instrument names that contribute to each arranged instrument. Diagnostic metadata; not emitted to the player. */
  instrumentNames?: string[][];
  /** `loop` (tracks): this voice's own stream length and loop target, in player calls. */
  voices: Array<{ notes: ArrangedNote[]; events: StreamEvent[]; rows?: RowSpan[]; shared?: SharedSet[]; loop?: { total: number; frame: number; once?: boolean } }>;
  /** tracks: every voice loops on its own `voices[].loop`; `totalFrames` is the longest first pass. */
  perVoiceLoops?: boolean;
  chips?: ChipArrangement[];
  turbo?: boolean;
  softVolume?: boolean;
  /** `player.idle_writes: false`: a voice that has not played a note writes no register. */
  idleSilent?: boolean;
  /** `player.steady_writes`: all registers of a call are written at the start of the next one. */
  steadyWrites?: boolean;
  fastIrq?: boolean;
  rasterLine?: number;
  /** `player.gate_first`: the control register of a voice is written before its envelope. */
  gateFirst?: boolean | "release";
  /** `player.gate_last`: the control register of a voice is written behind its frequency and pulse width. */
  gateLast?: boolean;
  writeOrder?: WriteOrder;
  writeGap?: number;
  /** `player.idle_writes: control`: a voice that has not played a note writes only its control register. */
  idleControl?: boolean;
  /** SIDSource 1.8: leave out the instrument columns that no code needs. */
  compactColumns?: boolean;
  /** The table pages start at the next page instead of a multiple of their size: a few cycles more, but no gap in memory. */
  tightPages?: boolean;
  /** `player.start`: the register writes of the first player calls. */
  startSteps?: Array<Array<{ reg: number; value: number }>>;
  /** `player.init`: register writes at the end of init. */
  initWrites?: Array<{ reg: number; value: number }>;
  /** `global_table`: per-call values of the filter and volume registers. */
  globalTables?: ChipGlobalTable[];
  /** `tuning`: the 96 register values C0..B7 of the document's clock; absent without a tuning. */
  noteTable?: number[];
  /** `tuning.cents` per pitch class C to B. */
  pitchClasses?: number[];
  /** The pitches with a cents offset, stored in the note table behind the 96 semitones. */
  finePitches?: FinePitch[];
  clock?: TimelineClock;
  findings?: SidSourceFindings;
  loopOffsets?: number[];
  explicitEnd?: boolean;
  /** The sound effects built into the player. */
  effects?: ParsedEffect[];
  /** Several songs: every song's own arrangement and stream layout. The other fields are the union of the songs. */
  songs?: ArrangedSong[];
  /** The song the PRG plays and the PSID starts with (0-based). */
  startSong?: number;
  /** CALL commands in the voice streams (stream subroutines). */
  streamCalls?: number;
  /** Centred voices as [source slot, mirror slot] pairs. */
  mirrors?: Array<[number, number]>;
  /** Release tail in player calls that follows the held end of the song. */
  endTail?: number;
  tuning?: number[];
  samples?: SidSourceSamples;
  /** The Ultimate Audio sampler and its register work per player call. */
  sampler?: { config: SamplerConfig; events: SamplerEvents };
  filter: { base: number; sweep: number; stepFixed: number; resonance: number; mode: number; used: boolean };
}

/** One song of a player with several songs, packed into streams. */
export interface ArrangedSong {
  name: string;
  /** The song's own arrangement: its frames, clock, speed and voice events. `instruments` is the table all songs share. */
  arrangement: Arrangement;
  /** The song's own per-SID filter facts; the arrangement's `chips` is the union over all songs. */
  chips: ChipArrangement[];
  /** Whether the song loops after the user's loop option is applied; a song that does not loop plays once. */
  loop: boolean;
  /** One packed stream per voice channel. */
  streams: StreamByte[][];
  /** Offset in each stream the song returns to when it loops (0 for the start). */
  loopOffsets: number[];
  /** Play calls per video frame. */
  speed: number;
  worstCaseCycles: number;
}

export interface StreamEvent {
  frame: number;
  order: number;
  bytes: number[];
  /** A command that names an instrument of the arrangement; numberInstruments writes `bytes` with its number in the player. */
  select?: InstrumentSelection;
  /** Not part of the stream: the command is not needed for the number of its instrument. */
  omitted?: boolean;
  /** A legato glide of a voice with a free slide: the player adds the slid distance to the glide. */
  foldsSlide?: boolean;
  /** The glide of the later rounds of a loop: it replaces the bytes behind the first `keep` (`voiceStream`). */
  again?: { keep: number; glide: number[] };
  /** An `omitted` command of the first round that the later rounds of a loop have (`voiceStream`). */
  later?: true;
  /** The pitch of a note command whose table index (`bytes[1]`) is assigned once all notes are known. */
  fine?: FinePitch;
}

const BEAT_EPS = 1e-9;
/** A note costs at least 3 stream bytes (note, wait, hard restart) and the song has about 52,000 bytes: 20,000 notes in one voice can never fit. Rejecting early avoids arranging millions of notes first. */
const MAX_NOTES_PER_VOICE = 20_000;

export type InstrumentPool = ReturnType<typeof createInstrumentPool>;

/**
 * `limit` is the highest instrument index (see `instrumentLimit`). The INST opcode carries indices up to 63 in its low
 * six bits; the INSTX opcode selects the indices 64 to 255, or 64 to 225 when INSTF selects the others (1.8).
 */
export function createInstrumentPool(limit = 63) {
  // Instrument 0 is a neutral placeholder: voices that have not played a note yet use it, so they are not routed to the filter.
  const instruments: Instrument[] = [{ ad: 0, sr: 0, wave: 0, pw: 0, pwStep: 0, pwMin: 0, pwMax: 0, vibUp: [0, 0], vibDown: [0, 0], vibRate: 0, vibDelay: 0, arp: [], arpSpeed: 0, slideSemis: 0, slideSpeed: 0, slideRecip: 0, filter: 0 }];
  const instKeys = new Map<string, number>();
  const instObjects = new WeakMap<Instrument, number>();
  const instrumentNames: string[][] = instruments.map(() => []);
  const rememberName = (index: number, name?: string) => {
    if (name && !instrumentNames[index]!.includes(name)) instrumentNames[index]!.push(name);
  };
  // Records exist from 1.8 on; there the limit counts what the player stores.
  const stored = limit > 255 ? new Set([playerInstrumentKey(instruments[0]!)]) : undefined;
  const instIndex = (inst: Instrument, name?: string): number => {
    const cached = instObjects.get(inst);
    if (cached !== undefined) { rememberName(cached, name); return cached; }
    const key = JSON.stringify(inst);
    let idx = instKeys.get(key);
    if (idx === undefined) {
      idx = instruments.length;
      stored?.add(playerInstrumentKey(inst));
      if ((stored ? stored.size - 1 : idx) > limit) throw new SidSourceValidationError("$.voices", `more than ${limit} distinct voice/pattern/effect combinations; reuse patterns or effects`);
      instruments.push(inst);
      instrumentNames.push([]);
      instKeys.set(key, idx);
    }
    instObjects.set(inst, idx);
    rememberName(idx, name);
    return idx;
  };

  // The pool index of an instrument with its envelope, sustain/release or filter routing replaced. The result depends
  // only on the base instrument and the replaced values, so it is memoised per base object instead of being rebuilt
  // and serialised for every note.
  const variants = new WeakMap<Instrument, Map<string, number>>();
  const instVariant = (inst: Instrument, ad: number | undefined, sr: number, filter: number): number => {
    let byKey = variants.get(inst);
    if (!byKey) { byKey = new Map(); variants.set(inst, byKey); }
    const key = `${ad}|${sr}|${filter}`;
    let idx = byKey.get(key);
    if (idx === undefined) {
      idx = instIndex({ ...inst, ...(ad === undefined ? {} : { ad }), sr, filter });
      byKey.set(key, idx);
    }
    for (const name of instrumentNames[instObjects.get(inst) ?? 0] ?? []) rememberName(idx, name);
    return idx;
  };

  return { instruments, instrumentNames, instIndex, instVariant };
}

/** Maps every `center` voice to the channel of its paired SID on the other pan side. */
function resolveCenterMirrors(doc: ParsedSidSource): Array<[number, number]> {
  const pairs: Array<[number, number]> = [];
  const used = new Set(doc.voiceSlots.values());
  for (const voice of doc.voices) {
    if (!voice.center) continue;
    const path = `$.voices.v${voice.id}.center`;
    const slot = doc.voiceSlots.get(voice.id)!;
    let mirror: number;
    if (voice.center.sid !== undefined) {
      const chip = doc.sids.findIndex((sid) => sid.id === voice.center!.sid);
      if (chip < 0) throw new SidSourceValidationError(path, `SID ${voice.center.sid} is not mapped`);
      mirror = chip * 3 + voice.center.channel! - 1;
    } else {
      const chip = Math.floor(slot / 3);
      if (!doc.layout || chip >= 8) throw new SidSourceValidationError(path, "this SID has no paired SID; write center: { sid, channel }");
      mirror = ((chip + 4) % 8) * 3 + slot % 3;
    }
    if (mirror === slot || Math.floor(mirror / 3) === Math.floor(slot / 3)) throw new SidSourceValidationError(path, "the mirror channel must be on another SID");
    if (used.has(mirror)) throw new SidSourceValidationError(path, `the mirror channel (SID ${doc.sids[Math.floor(mirror / 3)]!.id}, channel ${mirror % 3 + 1}) is scored by another voice; centre needs an unscored channel`);
    used.add(mirror);
    pairs.push([slot, mirror]);
  }
  return pairs;
}

export { mergeNoteVibrato } from "./sidsource.js";

/** Arranges one song of a document. `pool` lets several songs share one instrument table (songs). */
export function arrangeSidSource(doc: ParsedSidSource, pool?: InstrumentPool): Arrangement {
  // The document itself has the timeline, tempo and speed of its first song, but not its tracks and its own grid.
  if (doc.songs) doc = songDoc(doc, 0);
  if (!doc.end) return arrangeAll(doc, 0, undefined, pool);
  // The release tail depends on the instruments that sound at the last bar line, so arrange once to find it.
  const probe = arrangeAll(doc, 0);
  if (!doc.end.release) return probe;
  // An echo copy of a note that sounds at the end starts its release one echo delay later. Its gate-off was clamped
  // to the last player call, which cut the echo before its release. Extend the tail by the delay plus the release.
  let tail = probe.endTail ?? 0;
  for (const voice of doc.voices) {
    const copy = voice.echo ?? voice.follow;
    if (!copy) continue;
    const slot = doc.voiceSlots.get(voice.id);
    if (slot === undefined || !probe.voices[slot]?.notes.some((n) => n.end >= probe.totalFrames - 1)) continue;
    const shift = copy.delay_beats !== undefined ? copy.delay_beats * probe.framesPerBeat : (copy.delay ?? 0) * doc.speed;
    // A follower with its own instrument releases with that instrument's release rate.
    const own = voice.follow?.instrument === undefined ? undefined : voice.follow.instrument.startsWith("lib:")
      ? MODERN_LIBRARY[voice.follow.instrument.slice(4)] : doc.instruments[voice.follow.instrument];
    const adsr = voice.echo?.adsr ?? (own ? own.adsr ?? [2, 2, 10, 3] : undefined);
    const release = adsr ? Math.min(RELEASE_MS[adsr[3]!]!, 4000) / 1000 * probe.fps : probe.endTail ?? 0;
    tail = Math.max(tail, Math.ceil(shift + release));
  }
  return tail ? arrangeAll(doc, tail) : probe;
}

function arrangeAll(doc: ParsedSidSource, endTail: number, onPart?: (part: Arrangement, chip: number) => void,
  sharedPool?: InstrumentPool): Arrangement {
  // seams (src/sidsource16/index.ts); each returns its input when the document does not use its constructs.
  const tracked = arrangeTracks(doc, {
    endTail, onPart, pool: sharedPool, createPool: () => createInstrumentPool(instrumentLimit(doc)), arrangeChip,
    findings: new SidSourceFindings(), fps: playerCallRate(doc), filterModOp: OP.FILTERMOD,
  });
  // A 1.7 score with tracks ignores its tuning, and its output must not change.
  if (tracked) return doc.version === "1.7" ? tracked : { ...tracked, ...tunedNotes(doc) };
  doc = linearizeTables(doc);
  doc = preparePlayerFeatures(doc);
  const first = doc.sids[0]!;

  const pool = sharedPool ?? createInstrumentPool(instrumentLimit(doc));
  const mirrors = resolveCenterMirrors(doc);
  const findings = new SidSourceFindings();
  const clockFps = playerCallRate(doc);
  const clock = frameGridClock(doc, makeTimelineClock(doc, clockFps), clockFps);
  const parts = doc.sids.map((sid, chip) => {
    const idByChannel = new Map<number, number>();
    const voices = doc.voices.flatMap((voice) => {
      const slot = doc.voiceSlots.get(voice.id)!;
      if (Math.floor(slot / 3) !== chip) return [];
      const channel = slot % 3 + 1;
      idByChannel.set(channel, voice.id);
      return [{ ...voice, id: channel }];
    });
    const timeline = doc.timeline.map((section) => {
      const layers = Object.fromEntries([...idByChannel].map(([channel, id]) =>
        [`v${channel}`, section.layers[`v${id}`] ?? "-"]));
      return { ...section, layers };
    });
    const globalFx = doc.song.global_fx;
    const filterEnv = sid.filter?.filter_env ?? (chip === 0 ? globalFx.filter_env : undefined);
    const part = arrangeChip({
      ...doc, voices, timeline,
      song: { ...doc.song, global_fx: { reverb_sim: globalFx.reverb_sim, filter_env: filterEnv } },
    }, pool, sid.volume, sid.filter?.filter_mod, idByChannel, clock, findings, sid, endTail);
    onPart?.(part, chip);
    return part;
  });
  const voices = parts.flatMap((part) => part.voices);
  for (const voice of voices) Object.assign(voice, timelineRows(doc, clock));
  // A centred voice sounds on its own channel and on the mirror channel; the player writes both back to back.
  for (const [source, mirror] of mirrors) voices[mirror]!.notes = voices[source]!.notes;
  const tuning = arrangeDoubles(doc, voices, pool, parts[0]!);
  const samples = arrangeSamples(doc, parts[0]!, voices);
  const sampler = arrangeSampler(doc, parts[0]!, voices);
  return {
    ...parts[0]!,
    voices,
    ...(sampler ? { sampler } : {}),
    clock, findings,
    endTail: Math.max(...parts.map((part) => part.endTail ?? 0)),
    mirrors: mirrors.length ? mirrors : undefined,
    explicitEnd: !!doc.end,
    totalFrames: Math.max(...parts.map((part) => part.totalFrames)),
    tuning,
    samples,
    chips: doc.sids.map((sid, i) => {
      const part = parts[i]!;
      return {
        address: sid.address,
        volume: sid.volume,
        filter: part.filter,
        hasFilterTable: part.voices.some(({ notes, events }) => events.some(({ bytes }) => startsCarrier(bytes)) || notes.some((note) => (note.sets ? noteInstruments(note) : [note.inst]).some((inst) => !!pool.instruments[inst]!.filtertable))),
        playsFilterTable: part.voices.some(({ notes, events }, k) => events.some(({ bytes }) => startsCarrier(bytes)) || !mirrors.some(([, target]) => target === i * 3 + k)
          && notes.some((note) => (note.sets ? noteInstruments(note) : [note.inst]).some((inst) => !!pool.instruments[inst]!.filtertable))),
        hasFilterMod: part.voices[0]!.events.some(({ bytes }) => bytes[0] === OP.FILTERMOD),
        hasOffset: part.voices[0]!.events.some(({ bytes }) => bytes[0] === OP.FILTEROFFSET),
        ...(sid.filter?.owner === undefined ? {} : {
          owner: doc.voiceSlots.get(sid.filter.owner)!,
          route: (sid.filter.route ?? [(doc.voiceSlots.get(sid.filter.owner)! % 3) + 1]).reduce((bits, ch) => bits | (1 << (ch - 1)), 0),
        }),
      };
    }),
    turbo: doc.cpu === "turbo",
    softVolume: doc.player?.softStart !== false,
    ...(doc.player?.idleWrites === false ? { idleSilent: true } : {}),
    ...(doc.player?.idleWrites === "control" ? { idleControl: true } : {}),
    ...(doc.player?.start ? { startSteps: doc.player.start } : {}),
    ...(doc.player?.steadyWrites ? { steadyWrites: true } : {}),
    ...(doc.player?.fastIrq ? { fastIrq: true } : {}),
    ...(doc.player?.rasterLine === undefined ? {} : { rasterLine: doc.player.rasterLine }),
    ...(doc.player?.gateFirst ? { gateFirst: doc.player.gateFirst } : {}),
    ...(doc.player?.gateLast ? { gateLast: true } : {}),
    ...(doc.player?.writeGap ? { writeGap: doc.player.writeGap } : {}),
    ...(doc.player?.writeOrder ? { writeOrder: doc.player.writeOrder } : {}),
    ...(doc.player?.init ? { initWrites: doc.player.init } : {}),
    ...globalTablesOf(doc),
    ...(doc.version !== "1.7" ? { compactColumns: true } : {}),
    ...tunedNotes(doc),
  };
}

/** The 96 register values C0..B7 of a document with a `tuning`, for its own clock. */
function tunedNotes(doc: ParsedSidSource): Pick<Arrangement, "noteTable" | "pitchClasses"> {
  if (!doc.tuning || (!doc.tuning.cents && !doc.tuning.registers.length && !doc.tuning.classes)) return {};
  const { cents, registers, classes } = doc.tuning;
  const table = Array.from({ length: 96 }, (_, n) => hzToSidFrequency(midiToHz(n + 12 + (cents + (classes?.[n % 12] ?? 0)) / 100), doc.song.mode));
  for (const [midi, reg] of registers) table[midi - 12] = reg;
  return { noteTable: table, ...(classes ? { pitchClasses: classes } : {}) };
}

/**
 * The sampler's register work per player call, as stream commands in the first voice's stream (after the
 * CIA2 sample commands of the same call). The hits come from the same clock as the notes.
 */
function arrangeSampler(doc: ParsedSidSource, timing: Arrangement, voices: Arrangement["voices"]): Arrangement["sampler"] {
  const config = doc.sampler;
  if (!config || !timing.clock) return undefined;
  const events = samplerFrames(config, samplerHits(doc, timing.clock), timing.totalFrames, timing.fps);
  for (const [frame, entry] of events.frames) {
    samplerFrameCommands(entry).forEach((bytes, k) => voices[0]!.events.push({ frame, order: ORDER.sample + 0.5 + k / 1024, bytes }));
  }
  return { config, events };
}

function arrangeSamples(doc: ParsedSidSource, timing: Arrangement, voices: Arrangement["voices"]): SidSourceSamples | undefined {
  const schedule = doc.samples;
  if (!schedule) return;
  const { rate, defs } = schedule;
  const { fps, framesPerBeat, totalFrames } = timing;
  const frameAt = timing.clock?.frameAt ?? ((beat: number) => Math.round(beat * framesPerBeat + BEAT_EPS));
  const digi = doc.digiVoices?.length && timing.clock ? digiTriggers(doc, timing.clock) : [];
  for (const d of digi) {
    if (!defs.has(d.name)) throw new SidSourceValidationError(d.path, `sample ${JSON.stringify(d.name)} is not defined in samples.defs`);
  }
  const scheduled: typeof schedule.triggers = [...schedule.triggers, ...digi.map((d) => ({ chip: d.chip, name: d.name, path: d.path, pitch: 0, at: d.frame }))];
  const triggers = scheduled.map((trigger) => ({
    ...trigger, frame: trigger.at ?? frameAt(trigger.beat!),
    periods: Object.values(CLOCK_HZ).map((hz) => schedule.oscillator?.period ?? digiPeriod(hz, rate, trigger.pitch)),
  })).sort((a, b) => a.frame - b.frame);

  const commands: SidSourceSamples["commands"] = [];
  const commandIds = new Map<string, number>();
  const emit = (chip: number, frame: number, pitch: number, name?: string, stopChips?: number[], offset?: SidSourceSamples["commands"][number]["offset"]) => {
    const key = JSON.stringify([chip, pitch, name, stopChips, offset]);
    let index = commandIds.get(key);
    if (index === undefined) {
      index = commands.length;
      if (index >= 256) throw new SidSourceValidationError("$.samples", "at most 256 distinct start and stop commands fit");
      commandIds.set(key, index);
      commands.push({ chip, at: [], pitch, name, stopChips, ...(offset ? { offset } : {}) });
    }
    commands[index]!.at.push(frame);
    voices[chip * 3]!.events.push({ frame, order: ORDER.sample, bytes: [OP.SAMPLE, index] });
  };

  const active = new Map<number, { trigger: typeof triggers[number]; end: number; loopEnd?: number }>();
  const advance = (frame: number) => {
    for (const [chip, current] of active) {
      if (current.end > frame) continue;
      if (current.loopEnd !== undefined && current.loopEnd < totalFrames) emit(chip, current.loopEnd, 0);
      active.delete(chip);
    }
  };
  for (const trigger of triggers) {
    const { frame, chip, pitch, name, path, periods, offset } = trigger;
    if (frame >= totalFrames) throw new SidSourceValidationError(path, "sample trigger lies outside the song");
    if (periods.some((period) => period > 65536 || period < 1)) {
      throw new SidSourceValidationError(path, "pitch and rate exceed the CIA2 timer latch range");
    }
    const delay = offset ? Math.max(...Object.values(CLOCK_HZ).map((clock) => sampleOffsetCycles(offset, clock) / clock)) : 0;
    if (offset && (doc.callSpacing || delay * fps >= 1 || Object.values(CLOCK_HZ).some((hz, i) => sampleOffsetCycles(offset, hz) + periods[i]! > 65536))) {
      throw new SidSourceValidationError(path, "sample offset must fit inside a regular player call and the CIA timer range");
    }
    advance(frame);
    for (const current of active.values()) {
      if (current.trigger.chip === chip && (offset || current.trigger.offset)) {
        throw new SidSourceValidationError(path, "offset sample triggers cannot overlap samples on the same SID");
      }
      const previous = current.trigger;
      if (previous.chip === chip && previous.frame === frame) {
        throw new SidSourceValidationError(path, `this SID already has sample ${previous.name} on this frame`);
      }
      if (periods.some((period, i) => period !== previous.periods[i])) {
        throw new SidSourceValidationError(path, `sample ${name} (pitch ${pitch}) overlaps ${previous.name} (pitch ${previous.pitch}) with a different CIA2 latch`);
      }
    }
    const loopEnd = trigger.lengthBeats === undefined ? undefined :
      Math.min(totalFrames, Math.max(frame + 1, trigger.beat === undefined ? frame + frameAt(trigger.lengthBeats) : frameAt(trigger.beat + trigger.lengthBeats)));
    // A one-shot owns the timer until the NMI following its last sample. Check both machine clocks.
    const clocks = Object.values(CLOCK_HZ);
    const duration = Math.max(...clocks.map((hz, i) => (defs.get(name)!.sampleCount + 1) * periods[i]! / hz));
    active.set(chip, { trigger, end: loopEnd ?? frame + fps * (delay + duration), loopEnd });
    emit(chip, frame, pitch, name, undefined, offset);
  }
  const wrapping = [...active].filter(([, sample]) => sample.end >= totalFrames).map(([chip]) => chip);
  advance(totalFrames);
  if (wrapping.length) {
    // All carried playback ends before the earliest sample track wraps.
    // This prevents its frame-zero start from retuning another SID's old loop.
    emit(Math.min(...triggers.map(({ chip }) => chip)), totalFrames, 0, undefined, wrapping);
  }
  return { rate, defs: schedule.oscillator ? joinSegments(defs, new Set(scheduled.map(({ name }) => name))) : defs, commands,
    ...(schedule.oscillator ? { oscillator: { ...schedule.oscillator } } : {}), ...(schedule.fast ? { fast: true } : {}) };
}

function arrangeDoubles(
  doc: ParsedSidSource, voices: Arrangement["voices"], pool: ReturnType<typeof createInstrumentPool>, timing: Arrangement,
): number[] | undefined {
  if (!doc.voices.some((voice) => voice.echo || voice.unison || voice.detune || voice.follow)) return;
  const byId = new Map(doc.voices.map((voice) => [voice.id, voice]));
  const tuning = voices.map(() => 0);
  for (const voice of doc.voices) tuning[doc.voiceSlots.get(voice.id)!] = voice.detune ?? 0;
  const visiting = new Set<number>();
  const resolved = new Set<number>();
  const resolve = (voice: SidSourceVoice) => {
    const fx = voice.echo ?? voice.unison ?? voice.follow;
    if (!fx || resolved.has(voice.id)) return;
    const path = `$.voices.v${voice.id}.${voice.echo ? "echo" : voice.unison ? "unison" : "follow"}`;
    if (visiting.has(voice.id)) throw new SidSourceValidationError(path, "voice copies form a cycle");
    const source = byId.get(fx.voice);
    if (!source) throw new SidSourceValidationError(path, `source voice ${fx.voice} is not declared`);
    const slot = doc.voiceSlots.get(voice.id)!;
    const sourceSlot = doc.voiceSlots.get(source.id)!;
    const chip = Math.floor(slot / 3);
    const sameChip = chip === Math.floor(sourceSlot / 3);
    if (voice.unison && sameChip) throw new SidSourceValidationError(path, "unison needs a channel on another SID");
    visiting.add(voice.id);
    resolve(source);
    const cents = tuning[sourceSlot]! + (fx.detune ?? 0);
    if (Math.abs(cents) > 100) throw new SidSourceValidationError(path, "combined detune must stay within ±100 cents");
    tuning[slot] = cents;
    const delay = (voice.echo?.delay ?? 0) * doc.speed;
    const volume = voice.echo?.volume ?? 1;
    const sid = doc.sids[chip]!;
    const env = sid.filter?.filter_env ?? (chip === 0 ? doc.song.global_fx.filter_env as Record<string, unknown> | undefined : undefined);
    const channels = (env?.voices ?? [1, 2, 3]) as number[];
    const target = voices[slot]!;
    // The copy changes its SID in the call of its source. A delayed one can still sound where the source gives the filter back;
    // then it keeps the filter. `tail`: the loop carries the end of its last note over the loop target.
    const shareSets = (): void => {
      const loop = timing.clock?.loopFrame ?? 0, tail = (target.notes[target.notes.length - 1]?.end ?? 0) - timing.totalFrames + loop;
      const sounds = (frame: number) => target.notes.some(({ start, end }) => start <= frame && frame < end) || (frame >= loop && frame < tail);
      target.shared = voices[sourceSlot]!.shared?.filter(({ release, frame }) => !release || !sounds(frame));
      addSharedSets(target, voices[3 * chip]!.events);
    };
    if (voice.follow) {
      target.notes = followNotes(doc, voice, voice.follow, voices[sourceSlot]!.notes, pool, timing, { path, slot, cents, sameChip, sid, channels, hasEnv: !!env });
      target.events.push(...buildVoiceEvents(target.notes, pool.instruments, timing.totalFrames, timing.framesPerBeat, [], cents, timing.clock?.loopFrame, doc.end ? timing.totalFrames : undefined, doc.tuning?.classes, doc.version !== "1.7", timing.fps));
      shareSets();
      visiting.delete(voice.id);
      resolved.add(voice.id);
      return;
    }
    // The play-once player stops writing at totalFrames. Leave a call for
    // a delayed copy's gate-off if the end of the piece truncates its tail.
    const lastGateOff = doc.end && voice.echo ? timing.totalFrames - 1 : timing.totalFrames;
    target.notes = voices[sourceSlot]!.notes.flatMap((note) => {
      const shift = voice.echo?.delay_beats !== undefined && note.beat !== undefined
        ? timing.clock!.frameAt(note.beat + voice.echo.delay_beats, true) - note.start : delay;
      const start = note.start + shift;
      const end = Math.min(note.end + shift, lastGateOff);
      if (end - start < 2) return [];
      const inst = pool.instruments[note.inst]!;
      checkDetunedPitch(note.midi, inst, cents + (note.cents ?? 0), timing.system, path);
      if (note.glideFrom !== undefined) checkDetunedPitch(note.glideFrom, inst, cents, timing.system, path);
      const envelope = voice.echo?.adsr;
      const sustain = (envelope?.[2] ?? (inst.sr >> 4)) > 0
        ? Math.max(1, Math.round((envelope?.[2] ?? (note.sustain ?? inst.sr >> 4)) * volume)) : 0;
      const filter = sameChip ? inst.filter : Number(env ? channels.map(Number).includes(slot % 3 + 1) : !!sid.filter?.filter_mod);
      const fade = note.fade ? { start: note.fade.start + shift, end: note.fade.end + shift } : undefined;
      return [{ ...note, start, end, fade, sustain,
        beat: note.beat === undefined ? undefined : note.beat + (voice.echo?.delay_beats ?? 0),
        inst: pool.instVariant(inst, envelope ? envelope[0] << 4 | envelope[1] : undefined,
          (sustain << 4) | (envelope?.[3] ?? (inst.sr & 15)), filter) }];
    });
    target.events.push(...buildVoiceEvents(target.notes, pool.instruments, timing.totalFrames, timing.framesPerBeat, [], cents, timing.clock?.loopFrame, doc.end ? timing.totalFrames : undefined, doc.tuning?.classes, doc.version !== "1.7", timing.fps));
    shareSets();
    visiting.delete(voice.id);
    resolved.add(voice.id);
  };
  doc.voices.forEach(resolve);
  return tuning.some(Boolean) ? tuning : undefined;
}

/**
 * follower: the source voice's pitched notes, shifted by delay or delay_beats (as an echo) and by
 * transpose semitones, with the follower's own instrument and level when it sets them. Kit and drum notes and the
 * silent notes that drive a sync or ring source are not copied.
 */
function followNotes(
  doc: ParsedSidSource, voice: SidSourceVoice, follow: NonNullable<SidSourceVoice["follow"]>, source: ArrangedNote[],
  pool: ReturnType<typeof createInstrumentPool>, timing: Arrangement,
  { path, slot, cents, sameChip, sid, channels, hasEnv }: { path: string; slot: number; cents: number; sameChip: boolean;
    sid: ParsedSidSource["sids"][number]; channels: number[]; hasEnv: boolean },
): ArrangedNote[] {
  const clock = timing.clock!;
  const maxMidi = maxSidSourceMidi(timing.system);
  const lastGateOff = doc.end && (follow.delay || follow.delay_beats) ? timing.totalFrames - 1 : timing.totalFrames;
  const filter = (inst: Instrument) => sameChip ? inst.filter : Number(hasEnv ? channels.map(Number).includes(slot % 3 + 1) : !!sid.filter?.filter_mod);
  const named = follow.instrument === undefined ? undefined : follow.instrument.startsWith("lib:")
    ? MODERN_LIBRARY[follow.instrument.slice(4)] : doc.instruments[follow.instrument];
  if (follow.instrument !== undefined && !named) throw new SidSourceValidationError(`${path}.instrument`, `instrument ${JSON.stringify(follow.instrument)} is not defined`);
  if (named && !sid.model && !follow.instrument!.startsWith("lib:") && JSON.stringify(named.filtertable ?? "").includes('"hz"')) {
    throw new SidSourceValidationError(`${path}.instrument`, "declare sids[].model before using a cutoff in Hz");
  }
  const owner = sid.filter?.owner === undefined ? undefined : doc.voiceSlots.get(sid.filter.owner);
  const sourceLevel = doc.voices.find((v) => v.id === follow.voice)?.level ?? 15;
  const level = follow.level ?? sourceLevel;
  const shapes = new Map<string, number>();
  // Section level for the follower: levels.v<id> of the follower, else the section level.
  const sectionLevel = (beat: number) => {
    let lo = 0;
    let hi = clock.sections.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (clock.sections[mid]!.startBeat <= beat + BEAT_EPS) lo = mid;
      else hi = mid - 1;
    }
    const entry = clock.sections[lo]!;
    const ramp = entry.section.levels?.[`v${voice.id}`] ?? entry.section.level;
    return rampValue(ramp, 15, beat - entry.startBeat, entry.endBeat - entry.startBeat, sectionBarBeats(entry.section, doc.song.meter)) / 15;
  };
  const out: ArrangedNote[] = [];
  for (const note of source) {
    if (note.hidden || note.percussion) continue;
    const shift = follow.delay_beats !== undefined && note.beat !== undefined
      ? clock.frameAt(note.beat + follow.delay_beats, true) - note.start : (follow.delay ?? 0) * doc.speed;
    const start = note.start + shift;
    const end = Math.min(note.end + shift, lastGateOff);
    if (end - start < 2) continue;
    const midi = note.midi + follow.transpose;
    const glideFrom = note.glideFrom === undefined ? undefined : note.glideFrom + follow.transpose;
    for (const pitch of [midi, glideFrom]) {
      if (pitch !== undefined && (pitch < 12 || pitch > maxMidi)) {
        throw new SidSourceValidationError(`${path}.transpose`, `${midiToNoteName(pitch - follow.transpose)} at ${note.path ?? `voice ${follow.voice}`} becomes ${midiToNoteName(pitch)}, outside the playable range C0..${midiToNoteName(maxMidi)} on ${timing.system}`);
      }
    }
    const previous = out[out.length - 1];
    const legato = !!note.legato && previous?.end === start;
    const sourceInst = pool.instruments[note.inst]!;
    let inst: Instrument;
    let index = -1;
    if (legato) {
      inst = pool.instruments[previous!.inst]!;
    } else if (named) {
      const key = `${midi}:${note.cents ?? 0}:${JSON.stringify(note.chord ?? null)}`;
      index = shapes.get(key) ?? -1;
      if (index < 0) {
        const fx: Record<string, any> = { ...named };
        if (note.chord) {
          fx.wavetable = note.chord.offsets.map((offset) => ({ note: offset < 0 ? String(offset) : `+${offset}`, frames: note.chord!.speed }));
          fx.loop = 0;
        }
        if (owner !== undefined && owner !== slot) fx.filtertable = undefined;
        if (owner !== undefined && fx.tables_end) fx.tables_end = { ...fx.tables_end, filtertable: undefined };
        const built = buildInstrument({ id: voice.id, waveform: (named.waveform ?? named.wave ?? "pulse") as any,
          pulse_width: named.pulse_width, adsr: named.adsr ?? [2, 2, 10, 3] }, fx, [], 0, 0, timing.fps, doc.speed, midi, sid.model, note.cents);
        index = pool.instIndex({ ...built, arp: sourceInst.arp, arpSpeed: sourceInst.arpSpeed, filter: filter(built) }, voice.instrument);
        shapes.set(key, index);
      }
      inst = pool.instruments[index]!;
    } else {
      inst = sourceInst;
    }
    checkDetunedPitch(midi, inst, cents + (note.cents ?? 0), timing.system, path);
    if (glideFrom !== undefined) checkDetunedPitch(glideFrom, inst, cents, timing.system, path);
    const sustainNibble = inst.sr >> 4;
    // Without its own instrument or level, a follower keeps the source note's sustain like an echo of volume 1.
    const sustain = legato ? previous!.sustain
      : !named && follow.level === undefined ? (note.sustain ?? sustainNibble)
      : sustainNibble ? Math.min(15, Math.max(1, Math.round(sustainNibble * level / 15 * sectionLevel(note.beat ?? 0)) + (note.accented ? doc.accent ?? 3 : 0))) : 0;
    const fade = note.fade ? { start: note.fade.start + shift, end: note.fade.end + shift } : undefined;
    const beat = note.beat === undefined ? undefined : note.beat + (follow.delay_beats ?? 0);
    const copy: ArrangedNote = { ...note, start, end, midi, glideFrom, legato, fade, sustain, beat,
      path: beat === undefined ? note.path : `bar ${clock.barOf(beat)} v${voice.id}`,
      volume: sameChip ? note.volume : undefined,
      inst: legato ? previous!.inst : named ? index
        : pool.instVariant(inst, undefined, ((sustain ?? sustainNibble) << 4) | (inst.sr & 15), filter(inst)) };
    out.push(copy);
  }
  // A longer hard restart in the follower's instrument must still fit between its notes.
  for (let i = 1; i < out.length; i++) {
    const restart = pool.instruments[out[i]!.inst]!.restart;
    if (!out[i]!.legato && restart?.frames && out[i]!.start - out[i - 1]!.start <= restart.frames) {
      throw new SidSourceValidationError(`${path}.instrument`, `${out[i]!.path ?? "a note"} follows the previous note after ${out[i]!.start - out[i - 1]!.start} calls; the instrument's hard restart needs more than ${restart.frames}`);
    }
  }
  return out;
}

function checkDetunedPitch(midi: number, inst: Instrument, cents: number, system: SystemMode, path: string): void {
  const pitches = [midi, ...inst.arp.map((offset) => midi + offset)];
  for (const step of inst.wavetable ?? []) {
    if (step.note === undefined || step.note === "hold") continue;
    const text = String(step.note);
    pitches.push(/^[+-]/.test(text) ? midi + Number(text) : noteNameToMidi(text)!);
  }
  if (inst.slideSemis) pitches.push(midi - inst.slideSemis);
  for (const pitch of pitches) {
    const units = Math.round(midiToHz(pitch + cents / 100) * 16_777_216 / CLOCK_HZ[system]);
    if (pitch < 12 || pitch > 107 || units > 0xffff) {
      throw new SidSourceValidationError(path, `the wavetable, slide or detune pitch lies outside the playable SID frequency range on ${system}: ${midiToNoteName(pitch)}${cents ? ` with ${cents} cents` : ""} while ${midiToNoteName(midi)} plays; the highest note is ${midiToNoteName(maxSidSourceMidi(system))}`);
    }
  }
}

function arrangeChip(
  doc: ParsedSidSource, { instruments, instrumentNames, instIndex }: ReturnType<typeof createInstrumentPool>,
  volume = 15, sidMod?: FilterModSpec, idByChannel?: ReadonlyMap<number, number>,
  clock?: TimelineClock, findings?: SidSourceFindings, sid?: ParsedSidSource["sids"][number], endTail = 0,
  emitStart = true,
): Arrangement {
  const system: SystemMode = doc.song.mode ?? "PAL";
  const fps = playerCallRate(doc);
  const framesPerBeat = (fps * 60) / doc.song.tempo;
  const frameAt = clock?.frameAt ?? ((beat: number) => Math.round(beat * framesPerBeat + BEAT_EPS));
  const maxMidi = maxSidSourceMidi(system);
  const totalBars = doc.song.length_bars;
  const beatsPerBar = doc.song.meter;
  // Expand the timeline, cycling it when length_bars exceeds it and truncating when shorter. A
  // section counts its bars in its own metre.
  const sections: Array<{ index: number; startBeat: number; endBeat: number; meter: number }> = [];
  for (let bar = 0, beat = 0, i = 0; bar < totalBars; i += 1) {
    const s = doc.timeline[i % doc.timeline.length]!;
    const bars = Math.min(s.bars, totalBars - bar);
    const meter = sectionBarBeats(s, beatsPerBar);
    sections.push({ index: i % doc.timeline.length, startBeat: beat, endBeat: beat + bars * meter, meter });
    beat += bars * meter;
    bar += bars;
  }
  const barOf = (beat: number) => clock ? clock.barOf(beat) : Math.floor(beat / beatsPerBar) + 1;
  const musicFrames = frameAt(sections[sections.length - 1]!.endBeat);
  const end = doc.end;
  // Notes sounding at the last bar line are held for end.hold_beats; the release tail follows.
  const holdFrames = end && clock ? clock.frameAt(clock.endBeat + end.holdBeats) - musicFrames : 0;
  const totalFrames = musicFrames + holdFrames + endTail;

  const gfx = doc.song.global_fx as Record<string, any>;
  const fenv = gfx.filter_env as Record<string, any> | undefined;
  const filterVoices = new Set<number>(fenv ? (fenv.voices ?? [1, 2, 3]).map(Number) : []);
  let filterUsed = !!fenv || !!sidMod;

  const voicesById = new Map<number, SidSourceVoice>(doc.voices.map((v) => [v.id, v]));
  // filter.owner: only the owner's tables run and the routing bits are written once (static route).
  const ownerChannel = sid?.filter?.owner !== undefined
    ? [...(idByChannel ?? [])].find(([, voiceId]) => voiceId === sid.filter!.owner)?.[0] : undefined;
  const ownerRoute = ownerChannel === undefined ? undefined : (sid!.filter!.route ?? [ownerChannel]).map((slot) => slot);
  const notes: ArrangedNote[][] = [[], [], []];
  // `set` on new notes and rests, by voice.
  const shared: SharedSet[][] = [[], [], []];
  // A filter table can start behind the release of its voice: by a `set` on a rest, or at the end of a `delay`. It runs up to
  // the next rest, which gives the filter back with a release of its own. `startsAt`: the call of such a start.
  const startsAt: Array<number | undefined> = [undefined, undefined, undefined];
  const restAtTarget = [false, false, false];
  const target = clock?.loopFrame ?? 0;
  const restAgain = (id: number, frame: number) => {
    if (frame === target) restAtTarget[id - 1] = true;
    const start = startsAt[id - 1];
    if (start === undefined || start >= frame) return;
    shared[id - 1]!.push({ frame, bytes: [OP.GATEOFF], release: true });
    startsAt[id - 1] = undefined;
  };
  // A `set` of the voice itself finds a filter table of its own. With `delay` the player has to look whether it runs, and
  // `continue` needs the values of a new one at once, so all filter fields go the way of a new note then.
  const apart = doc.features19?.["filtertable.continue"] !== undefined || doc.features19?.["filtertable.delay"] !== undefined;
  const addSet = (note: ArrangedNote, id: number, frame: number, fields: SidSourceSetFields, context: SetContext, path: string) => {
    const filter = Object.entries(fields).filter(([key]) => apart && FILTER_SET_FIELDS.includes(key));
    const own = Object.entries(fields).filter((entry) => !filter.some(([key]) => key === entry[0]));
    if (own.length) applySet(note, frame, Object.fromEntries(own), context, path);
    if (filter.length) addShared(id, frame, Object.fromEntries(filter), path);
  };
  const addShared = (id: number, frame: number, fields: SidSourceSetFields, path: string, runs = false): boolean => {
    // With filter.owner the filter values of another voice count for nothing. `voice3_off` is no value of the filter.
    const { voice3_off, volume: level } = fields, other = ownerChannel !== undefined && ownerChannel !== id;
    const sets = sharedSets(frame, other ? { ...(level === undefined ? {} : { volume: level }) } : fields, setContext(60), path, runs);
    shared[id - 1]!.push(...sets);
    if (other && voice3_off !== undefined) shared[id - 1]!.push({ frame, bytes: voice3Set(voice3_off) });
    return sets.some(({ carrier }) => carrier !== undefined);
  };
  // Where a voice has a rest before the loop target and a tie on it: the last call of that tie, by voice.
  const restTies: Array<number | undefined> = [];
  // Length checks of notes whose own entry is too short; ties may still extend them, so they run after arranging.
  const lengthChecks = new Map<ArrangedNote, LengthCheck>();
  const globals: GlobalEvent[] = [];
  if (sidMod && emitStart) {
    const unitFrames = { steps: framesPerBeat, beats: framesPerBeat, bars: beatsPerBar * framesPerBeat, frames: doc.speed }[sidMod.unit];
    const count = Math.max(1, Math.min(0xffff, Math.round(sidMod.amount * unitFrames)));
    globals.push({ frame: 0, kind: "filtermod", step: Math.round(sidMod.sweep * 32 / count), count });
  }
  const patternsBySource = new WeakMap<SidSourcePattern, {
    entries: PatternEntry[]; durations: number[]; variableLength: boolean;
  }>();
  const instrumentShapes = new WeakMap<PatternEntry, Map<string, Instrument>>();
  const fadeWindows: Array<Array<{ start: number; end: number }>> = [[], [], []];
  const reverb = gfx.reverb_sim as { depth: number; delay_frames: number } | undefined;


  // `set`: the instrument field builders for the variants that a SET selects.
  const setContext = (midi: number, cents = 0): SetContext => ({
    instruments, instIndex,
    get routed() { return namesRoute(doc) || doc.features19?.["set on notes and rests"] !== undefined; },
    vibrato: (vibrato, path) => vibratoFields(vibrato, fps, doc.speed, path),
    linear: (kind, ref, path) => linearizeReference(doc, kind, ref, path),
    wavetable: (table) => scaleWaveTable(table.steps as Array<Record<string, any>>, table.loop, doc.speed, midi, cents),
    registerTable: (table) => scaleRegisterTable(table, doc.speed, sid?.model)!,
    wave: waveformToCtrl,
    // The 1.x filter of the SID (filter_env), as the player's globals write it: a held `set` filter keeps these values.
    get filter() {
      const type = String(fenv?.type ?? "lowpass").toLowerCase();
      return {
        cutoff: fenv ? resolveCutoff(fenv.cutoff_base, sid?.model, "$.filter_env.cutoff_base") : 1024,
        type: !fenv ? 0 : type === "bandpass" ? 0x20 : type === "highpass" ? 0x40 : type === "lowpass+bandpass" ? 0x30 : 0x10,
        resonance: fenv?.resonance !== undefined ? Number(fenv.resonance) : 8,
      };
    },
  });
  for (const sec of sections) {
    const section = doc.timeline[sec.index]!;
    const secPath = `$.timeline[${sec.index}]`;
    const sf = frameAt(sec.startBeat);
    const ef = frameAt(sec.endBeat);
    const active: number[] = [];
    const fading: number[] = [];
    for (const id of [1, 2, 3]) {
      const ref = section.layers[`v${id}`];
      if (ref === undefined) {
        restAgain(id, sf);
        continue;
      }
      const voice = voicesById.get(id);
      if (!voice) continue;
      const patterns = voice.patterns ?? {};
      const patPath = `${secPath}.layers.v${idByChannel?.get(id) ?? id}`;
      const passes = timelinePatternPasses(ref, patterns, sec.startBeat, sec.endBeat, sec.meter, patPath);
      let hasPattern = false;
      let hasFilterMod = false;
      const out = notes[id - 1]!;
      for (const pass of passes) {
        if (!pass.pattern) {
          restAgain(id, frameAt(pass.beat, true));
          continue;
        }
        const pattern = patterns[pass.pattern]!;
        const cycleStart = pass.beat;
        if (!hasPattern) active.push(id);
        hasPattern = true;
        if (pass.fade && !fading.includes(id)) {
          fading.push(id);
          fadeWindows[id - 1]!.push({ start: sf, end: ef });
        }
        if (pass.sequence && pass.cut) findings?.add("SEQ-CUT", `bar ${barOf(cycleStart)} v${idByChannel?.get(id) ?? id}`, "Match the sequence length to the section");
        const fxRaw = (pattern.fx ?? {}) as Record<string, any>;
        const filterMod = fxRaw.filter_mod ? parseFilterMod(fxRaw.filter_mod, `${patPath}.fx.filter_mod`) : undefined;
        if (filterMod) filterUsed = hasFilterMod = true;
        const routed = ownerRoute ? Number(ownerRoute.includes(id)) : filterVoices.has(id) || !!filterMod || (!fenv && !!sidMod) ? 1 : 0;
        const lengthBeats = pattern.length ?? 1;
        let prepared = patternsBySource.get(pattern);
        if (!prepared) {
          const entries = patternEntries(pattern, patPath);
          const durations = entries.map((entry) => entry.len ?? lengthBeats);
          prepared = { entries, durations, variableLength: durations.some((duration) => duration !== lengthBeats) };
          patternsBySource.set(pattern, prepared);
        }
        const { entries, durations, variableLength } = prepared;
        const transpositions = pattern.transpositions ?? [0];
        const tr = transpositions[pass.repetition % transpositions.length]! + pass.transpose + (section.transpose ?? 0);
        if (filterMod) {
          const unitFrames = { steps: lengthBeats * framesPerBeat, beats: framesPerBeat, bars: sec.meter * framesPerBeat, frames: doc.speed }[filterMod.unit];
          const count = Math.max(1, Math.min(0xffff, Math.round(filterMod.amount * unitFrames)));
          // Offset and step are in cutoff x 32 units and signed 24-bit in the player, so the full ±2047 range ramps smoothly.
          const step = Math.round((filterMod.sweep * 32) / count);
          globals.push({ frame: frameAt(cycleStart), kind: "filtermod", step, count });
        }
        let offset = 0;
        for (let k = 0; k < entries.length; k += 1) {
          const b = cycleStart + (variableLength ? offset : k * lengthBeats);
          const duration = durations[k]!;
          offset += duration;
          if (b >= sec.endBeat - BEAT_EPS) break;
          const truncated = b + duration > sec.endBeat + BEAT_EPS;
          let f0 = frameAt(b, true);
          const f1 = frameAt(Math.min(b + duration, sec.endBeat), true);
          const entry = entries[k]!;
          if (entry.kind === "rest") {
            if (entry.late) {
              const place = f0, last = out[out.length - 1];
              f0 = entryFrame({ frameAt, loopFrame: clock?.loopFrame }, b, entry);
              if (f0 >= musicFrames) throw new SidSourceValidationError(`${patPath}.groove[${k}].late`, "late moves the rest to or past the end of the music; reduce the offset");
              if (last && last.end === place) last.end = f0;
            }
            restAgain(id, f0);
            if (entry.set) {
              if (addShared(id, f0, entry.set, `${patPath}.groove[${k}]`)) startsAt[id - 1] = f0;
            }
            continue;
          }
          if (entry.kind === "tie") {
            // A tie holds the note sounding right before it, also across a section boundary; after a rest it is a rest.
            const last = out[out.length - 1];
            if (last && last.end === f0) {
              last.end = f1;
              if (entry.set) addSet(last, id, f0, entry.set, setContext(last.midi, last.cents), `${patPath}.groove[${k}]`);
            } else if (entry.set) {
              throw new SidSourceValidationError(`${patPath}.groove[${k}]`, "set on a tie after a rest: there is no sounding note");
            } else {
              restAgain(id, f0);
              // At the very start of the song a tie is a rest in every round, so only a target behind the start counts.
              if ((f0 > 0 && f0 === clock?.loopFrame) || f0 === restTies[id - 1]) restTies[id - 1] = f1;
            }
            continue;
          }
          if (entry.late || entry.late_beats !== undefined) {
            // The note moves; what sounds up to its place in the bar ends or lasts with it.
            const place = f0;
            f0 = entryFrame({ frameAt, loopFrame: clock?.loopFrame }, b, entry);
            const last = out[out.length - 1];
            if (last && last.end === place) {
              if (f0 <= last.start) throw new SidSourceValidationError(patPath, `bar ${barOf(b)}: late ${entry.late ?? 0} moves the note to the start of the note before it`);
              last.end = f0;
            }
          }
          const transpose = entry.kitNote ? 0 : tr;
          const base = entry.notes[0]! + transpose;
          const offsets = entry.chord?.offsets ?? entry.notes.map((n) => n - entry.notes[0]!);
          for (const off of offsets) {
            const midi = base + off;
            if (midi < 12 || midi > maxMidi) {
              throw new SidSourceValidationError(
                patPath,
                `note ${midiToNoteName(midi)} (after transposition ${tr >= 0 ? "+" : ""}${tr}) is outside the playable range C0..${midiToNoteName(maxMidi)} on ${system}`,
              );
            }
          }
          const slideDepth = fxRaw.slide ? Number(fxRaw.slide.depth) : 0;
          if (slideDepth !== 0 && (base - slideDepth < 12 || base - slideDepth > maxMidi)) {
            throw new SidSourceValidationError(
              `${patPath}.fx.slide.depth`,
              `the slide into ${midiToNoteName(base)} would start at ${midiToNoteName(base - slideDepth)}, outside the playable range C0..${midiToNoteName(maxMidi)} on ${system}`,
            );
          }
          if (fxRaw.vibrato) {
            // The upward swing must fit the 16-bit frequency register, or it would clip and the vibrato become lopsided.
            const depth = Number(fxRaw.vibrato.depth);
            const top = base + Math.max(...offsets);
            const peak = (midiToHz(top) * Math.pow(2, depth / 12) * 16_777_216) / CLOCK_HZ[system];
            if (Math.round(peak) > 0xffff) {
              const maxDepth = 12 * Math.log2((0xffff * CLOCK_HZ[system]) / 16_777_216 / midiToHz(top));
              throw new SidSourceValidationError(
                `${patPath}.fx.vibrato.depth`,
                `a vibrato of ${depth} semitones on ${midiToNoteName(top)} would rise above the SID's highest frequency on ${system}; use a depth of at most ${Math.floor(maxDepth * 100) / 100} or a lower note`,
              );
            }
          }
          const instrumentName = entry.instrument ?? voice.instrument;
          const isLibrary = instrumentName?.startsWith("lib:");
          const bank = isLibrary ? MODERN_LIBRARY : doc.instruments;
          const key = isLibrary ? instrumentName!.slice(4) : instrumentName;
          const namedInstrument = key && Object.prototype.hasOwnProperty.call(bank, key) ? bank[key] : undefined;
          if (instrumentName && !namedInstrument) throw new SidSourceValidationError(`${patPath}.instrument`, `instrument ${JSON.stringify(instrumentName)} is not defined`);
          let cents = roundCents((entry.cents ?? 0) + Number(namedInstrument?.detune ?? 0));
          // Repeated entries keep their instrument shape unless the voice,
          // pitch or filter routing changes. Section dynamics are applied later.
          let shapes = instrumentShapes.get(entry);
          if (!shapes) { shapes = new Map(); instrumentShapes.set(entry, shapes); }
          const shapeKey = `${id}:${base}:${routed}`;
          let inst = shapes.get(shapeKey);
          if (!inst) {
            const instVoice = namedInstrument ? { ...voice, waveform: (namedInstrument.waveform ?? namedInstrument.wave ?? voice.waveform) as any, pulse_width: namedInstrument.pulse_width ?? voice.pulse_width, adsr: namedInstrument.adsr ?? voice.adsr } : voice;
            const fx = { ...fxRaw, ...(namedInstrument ?? {}) };
            if (entry.vibrato) {
              // A per-note vibrato merges over the instrument's or pattern's and becomes its own instrument variant.
              fx.vibrato = mergeNoteVibrato(fx.vibrato, entry.vibrato);
              if ((fx.vibrato.depth === undefined && fx.vibrato.depth_reg === undefined) || (fx.vibrato.rate === undefined && fx.vibrato.period === undefined)) {
                throw new SidSourceValidationError(`${patPath}.vibrato`, "a per-note vibrato needs depth and rate when the instrument and pattern have none");
              }
              const top = base + Math.max(...offsets);
              const depth = Number(fx.vibrato.depth);
              if (fx.vibrato.depth !== undefined && Math.round((midiToHz(top) * Math.pow(2, depth / 12) * 16_777_216) / CLOCK_HZ[system]) > 0xffff) {
                throw new SidSourceValidationError(`${patPath}.vibrato.depth`, `a vibrato of ${depth} semitones on ${midiToNoteName(top)} would rise above the SID's highest frequency on ${system}`);
              }
            }
            if (entry.chord) {
              fx.wavetable = offsets.map((offset) => ({ note: offset < 0 ? String(offset) : `+${offset}`, frames: entry.chord!.speed }));
              fx.loop = 0;
            }
            if (voice.center) {
              // Both copies restart with TEST set so their oscillators start in phase.
              const hr = fx.hard_restart as { frames?: number; adsr?: number[] } | undefined;
              fx.hard_restart = { frames: hr?.frames || SIDSOURCE_HARD_RESTART_FRAMES, adsr: hr?.adsr ?? [0, 0, 0, 0], test: true };
            }
            if (ownerChannel !== undefined && id !== ownerChannel && fx.filtertable) {
              fx.filtertable = undefined;
              findings?.once("FILTER-IGNORED", String(instrumentName ?? `v${id}`), `bar ${barOf(b)} v${idByChannel?.get(id) ?? id}`, "Move the filter table to the owner voice or remove it");
            }
            // The table of a filter owner stops at the release.
            if (ownerChannel !== undefined && fx.tables_end) fx.tables_end = { ...fx.tables_end, filtertable: undefined };
            if (!sid?.model && !isLibrary && JSON.stringify(fx.filtertable ?? "").includes('"hz"')) {
              throw new SidSourceValidationError(`${patPath}.instrument`, `instrument ${JSON.stringify(instrumentName ?? `v${id}`)} has a cutoff in Hz, of its own or from the instrument it extends: declare sids[].model before using a cutoff in Hz`);
            }
            // The pitch only reaches the instrument through a wavetable. Without one, every pitch of the
            // entry yields an equal instrument, so it is built, serialised and pooled once.
            const pitchFreeKey = `${id}:${routed}`;
            const pitchFree = !fx.wavetable;
            inst = pitchFree ? shapes.get(pitchFreeKey) : undefined;
            if (!inst) {
              inst = buildInstrument(instVoice, fx, entry.arp ? offsets : [], entry.arp ? entry.arpSpeed : 0, routed, fps, doc.speed, base, sid?.model, cents);
              if (pitchFree) shapes.set(pitchFreeKey, inst);
            }
            shapes.set(shapeKey, inst);
          }
          const previous = out[out.length - 1];
          const legato = (entry.legato ?? namedInstrument?.legato) && previous?.end === f0 && f0 !== clock?.loopFrame;
          const minFrames = legato ? 1 : (inst.restart?.frames ?? SIDSOURCE_HARD_RESTART_FRAMES) + doc.speed;
          // A note's minimum covers its tied length, which is known only once the following entries are arranged.
          // A note cut by the section end is dropped as before.
          if (!entry.bend && f1 - f0 < minFrames && truncated) continue;
          let midi = base;
          let glideFrom: number | undefined;
          let glideFromCents = 0;
          // A glide in beats arrives one call before the beat, so that the target sounds on it.
          const glideCalls = (beats: number) => {
            const calls = Math.max(1, frameAt(Math.min(b + beats, sec.endBeat)) - f0 - 1);
            if (calls > 255) throw new SidSourceValidationError(patPath, `bar ${barOf(b)}: the glide lasts ${calls} player calls; at most 255 are possible, so divide it with another point`);
            return calls;
          };
          let portamento = entry.portamento ?? (entry.glide ? namedInstrument?.portamento || 3 : namedInstrument?.portamento);
          // `portamento: { add }` (also `set.portamento` of a legato note) glides at a fixed rate.
          let portamentoAdd: number | undefined = legato && entry.set?.portamento ? entry.set.portamento.add : undefined;
          if (typeof portamento === "object") {
            portamentoAdd ??= (portamento as { add: number }).add;
            portamento = undefined;
          }
          if (entry.bend) {
            const relative = typeof entry.bend.to === "number";
            midi = relative ? base + Number(entry.bend.to) : noteNameToMidi(String(entry.bend.to))! + transpose;
            glideFrom = base;
            glideFromCents = cents;
            cents = roundCents((relative ? cents : Number(namedInstrument?.detune ?? 0)) + (entry.bend.cents ?? 0));
            portamento = entry.bend.frames ?? glideCalls(entry.bend.beats!) / doc.speed;
          } else if (entry.slideFrom !== undefined) {
            glideFrom = entry.slideFrom + transpose;
            glideFromCents = Number(namedInstrument?.detune ?? 0);
            portamento ||= inst.slideSpeed || SIDSOURCE_HARD_RESTART_FRAMES * 2;
          }
          if (entry.glideBeats !== undefined && legato) { portamento = glideCalls(entry.glideBeats) / doc.speed; portamentoAdd = undefined; }
          if (portamento) portamento = Math.min(255, Math.round(portamento * doc.speed));
          if (glideFrom !== undefined) {
            if (midi < 12 || midi > maxMidi || glideFrom < 12 || glideFrom > maxMidi) {
              throw new SidSourceValidationError(patPath, "bend or slide_from lies outside the playable note range");
            }
            if (blocksGlide(doc, inst)) {
              throw new SidSourceValidationError(patPath, glideBlocked(doc, instrumentName, barOf(b)));
            }
            // The explicit glide supplies its own initial offset and duration.
            inst = { ...inst, slideSemis: 0, slideSpeed: 0, slideRecip: 0 };
          }
          // A legato note keeps the instrument that sounds, with its gate_off.
          const instrumentGateOff = legato && entry.instrument === undefined ? previous!.instrumentGateOff : namedInstrument?.gate_off;
          const ownGateOff = entry.gateOff ?? (pattern as SidSourcePatternGroove).gate_off ?? instrumentGateOff;
          const gateOff = ownGateOff === undefined ? undefined : ownGateOff * doc.speed;
          // Only an entry that fails a check on its own length needs the check again on its tied length.
          const check: LengthCheck | undefined = (entry.bend || f1 - f0 < minFrames ||
            (glideFrom !== undefined && portamento >= f1 - f0) || (gateOff !== undefined && gateOff >= f1 - f0))
            ? { path: patPath, minFrames, glide: glideFrom !== undefined, gateOff, shorten: entry.gateOff === undefined } : undefined;
          if (out.length >= MAX_NOTES_PER_VOICE) {
            throw new SidSourceValidationError(patPath, `voice ${id} has more than ${MAX_NOTES_PER_VOICE} notes; every note takes at least 3 bytes, so the song would end past the $D000 limit (about 50 KB); use longer note lengths or fewer bars`);
          }
          const voiceId = idByChannel?.get(id) ?? id;
          const level = section.levels?.[`v${voiceId}`] ?? section.level;
          const mark = level !== undefined || voice.level !== undefined || entry.level !== undefined || entry.accented || !!voice.center;
          const sustain = inst.sr >> 4;
          const centerScale = voice.center ? (voice.center.level ?? 11.25) / 15 : 1;
          const effective = sustain ? Math.min(15, Math.max(1, Math.round(sustain * centerScale * (entry.level ?? voice.level ?? 15) / 15 *
            rampValue(level, 15, b - sec.startBeat, sec.endBeat - sec.startBeat, sec.meter) / 15) +
            (entry.accented ? doc.accent ?? 3 : 0))) : 0;
          const percussion = !!entry.kitNote || voice.role === "drums" ||
            (isLibrary && /^(?:kick|snare|hat|tom|clap|open_hat|crash)$/.test(key!));
          const transient = percussion || !!inst.wavetable?.length;
          const targetedLevel = section.levels?.[`v${voiceId}`] !== undefined || voice.level !== undefined ||
            entry.level !== undefined || entry.accented || !!voice.center;
          if (mark && !sustain && (!transient || targetedLevel)) findings?.once("LEVEL-NOOP", instrumentName ?? `v${voiceId}`, `bar ${barOf(b)} v${voiceId}`, "Use chip volume or a kit variant for sustain-zero sounds");
          const sounding = legato ? instruments[previous!.inst]! : inst;
          if (doc.version !== "1.7" && (portamento || portamentoAdd || sounding.vibRate || sounding.vibRegQuarter || sounding.slideSpeed) && endsOnFixedPitch(sounding)) {
            findings?.once("MOD-DEAD", instrumentName ?? `v${voiceId}`, `bar ${barOf(b)} v${voiceId}`,
              `The wavetable${instrumentName ? ` of ${instrumentName}` : ""} ends on a fixed pitch, so vibrato, slide and portamento are silent; end it on a step without note, or on note "+0"`);
          }
          checkDetunedPitch(midi, sounding, (voice.detune ?? 0) + cents, system, patPath);
          if (glideFrom !== undefined && voice.detune) checkDetunedPitch(glideFrom, sounding, voice.detune, system, patPath);
          if (glideFrom !== undefined && blocksGlide(doc, sounding)) {
            throw new SidSourceValidationError(patPath, glideBlocked(doc, instrumentName, barOf(b)));
          }
          const arranged: ArrangedNote = {
            start: f0, end: f1, midi,
            inst: legato ? effectiveInstrument(previous!) : instIndex(inst, instrumentName),
            legato,
            ...(legato && entry.instrument === undefined ? { inheritsInstrument: true } : {}),
            ...(!legato && (entry.legato ?? namedInstrument?.legato) && f0 === restTies[id - 1] ? { legatoBehindRestTie: true } : {}),
            percussion,
            portamento, glideFrom, gateOff, ...(instrumentGateOff === undefined ? {} : { instrumentGateOff }),
            ...(cents ? { cents } : {}),
            ...(glideFromCents ? { glideFromCents } : {}),
            ...(portamentoAdd ? { portamentoAdd } : {}),
            sustain: mark && !legato ? effective : legato ? previous?.sustain : undefined, beat: b,
            section: sec.index, path: `bar ${barOf(b)} v${voiceId}`,
            volume: rampValue(section.volume?.[sid?.id ?? ""], volume, b - sec.startBeat, sec.endBeat - sec.startBeat, sec.meter),
            ...(entry.chord ? { chord: { offsets, speed: entry.chord.speed } } : {}),
            ...(entry.accented ? { accented: true } : {}),
            ...(instrumentName ? { instrumentName } : {}),
          };
          out.push(arranged);
          if (!legato) startsAt[id - 1] = inst.filtertable?.delay ? f0 + inst.filtertable.delay : undefined;
          if (entry.set && !legato && !entry.legato) addShared(id, f0, entry.set, `${patPath}.groove[${k}]`, inst.filtertable !== undefined && !inst.filtertable.delay);
          else if (entry.set) addSet(arranged, id, f0, entry.set, setContext(midi, cents), `${patPath}.groove[${k}]`);
          if (check) lengthChecks.set(arranged, check);
        }
      }
      if (hasFilterMod) globals.push({ frame: ef, kind: "filtermod", step: 0, count: 0 });
    }

    if (sid && (doc.timeline.some((s) => s.volume?.[sid.id] !== undefined))) {
      const ramp = section.volume?.[sid.id];
      const span = sec.endBeat - sec.startBeat;
      if (typeof ramp === "object" && Math.abs(ramp.to - (ramp.from ?? volume)) > (ramp.bars ?? span / sec.meter) * sec.meter) {
        findings?.add("VOL-STEP", `bar ${barOf(sec.startBeat)} ${sid.id}`, "Give each volume step a beat");
      }
      if (doc.samples?.triggers.some((trigger) => doc.sids[trigger.chip]?.id === sid.id) || doc.digiVoices?.some((digi) => doc.sids[digi.chip]?.id === sid.id)) {
        throw new SidSourceValidationError(secPath + ".volume", `cannot change volume on digi SID ${sid.id}`);
      }
      let previous = -1;
      for (let beat = sec.startBeat; beat < sec.endBeat - BEAT_EPS; beat++) {
        const value = Math.round(rampValue(ramp, volume, beat - sec.startBeat, span, sec.meter));
        if (value !== previous) globals.push({ frame: frameAt(beat), kind: "volume", value });
        previous = value;
      }
    }

    if (sid && doc.timeline.some((t) => t.filter?.[sid.id] !== undefined)) {
      // Section cutoff offset (register units) and resonance: absolute state at every section start, ramps stepped per beat.
      const move = section.filter?.[sid.id];
      const span = sec.endBeat - sec.startBeat;
      let previous = "";
      for (let beat = sec.startBeat; beat < sec.endBeat - BEAT_EPS; beat++) {
        const offset = Math.round(rampValue(move?.cutoff, 0, beat - sec.startBeat, span, sec.meter));
        const res = move?.resonance === undefined ? 0 : move.resonance + 1;
        const key = `${offset}:${res}`;
        if (key !== previous) globals.push({ frame: frameAt(beat), kind: "foffset", value: offset * 32, res });
        previous = key;
      }
    }

    // Reverb simulation: a free voice echoes the lowest active voice, delayed and quieter.
    const tgt = reverb && [1, 2, 3].find((id) => {
      const voice = voicesById.get(id);
      return !active.includes(id) && !voice?.echo && !voice?.unison;
    });
    if (reverb && active.length > 0 && tgt) {
      const src = Math.min(...active);
      const delay = reverb.delay_frames * doc.speed;
      for (const n of notes[src - 1]!) {
        if (n.start < sf || n.start >= ef) continue;
        const start = n.start + delay;
        const end = Math.min(n.end + delay, ef);
        if (end - start < SIDSOURCE_MIN_NOTE_FRAMES) continue;
        const srcInst = instruments[n.inst]!;
        const sustain = Math.round((srcInst.sr >> 4) * reverb.depth);
        const echo: Instrument = { ...srcInst, sr: (sustain << 4) | (srcInst.sr & 0x0f) };
        // An echo replays the attack only; the source note's `set` changes stay with the source.
        notes[tgt - 1]!.push({ ...n, start, end, inst: instIndex(echo), ...(n.sets ? { sets: undefined, setFields: undefined } : {}) });
      }
      if (fading.includes(src)) fadeWindows[tgt - 1]!.push({ start: sf, end: ef });
    }
  }

  for (const v of [0, 1, 2]) if (startsAt[v] !== undefined && restAtTarget[v] && !end) shared[v]!.push({ frame: target, bytes: [OP.GATEOFF], release: true, later: true });
  for (let v = 0; v < 3; v += 1) {
    notes[v]!.sort((a, b) => a.start - b.start);
    for (const n of notes[v]!) {
      const w = fadeWindows[v]!.find((fw) => n.start >= fw.start && n.start < fw.end);
      if (w) n.fade = w;
    }
  }

  {
    // source_note: hidden, silent notes keep the source oscillator (the preceding channel) at the pitch that
    // sets the pitch of a sync or ring voice. A waveform of 0 keeps the channel inaudible.
    let hiddenInst = -1;
    for (const [channel, list] of notes.entries()) {
      for (const n of [...list]) {
        const spec = instruments[n.inst]!.sourceNote;
        if (spec === undefined || n.hidden) continue;
        const source = (channel + 2) % 3;
        const midi = /^[+-]/.test(spec) ? n.midi + Number(spec) : noteNameToMidi(spec)!;
        const label = `bar ${barOf(n.beat ?? 0)} v${idByChannel?.get(source + 1) ?? source + 1}`;
        if (midi < 12 || midi > maxMidi) throw new SidSourceValidationError(`$.voices.v${idByChannel?.get(channel + 1) ?? channel + 1}`, `source_note ${spec} lies outside the playable note range at ${label}`);
        if (notes[source]!.some((m) => !m.hidden && m.start < n.end && m.end > n.start)) {
          throw new SidSourceValidationError(`$.voices.v${idByChannel?.get(source + 1) ?? source + 1}`, `the source channel of a source_note instrument must be unscored while the note sounds (${label})`);
        }
        if (hiddenInst < 0) hiddenInst = instIndex({ ...instruments[0]!, wave: 0, ad: 0, sr: 0 });
        notes[source]!.push({ start: n.start, end: n.end, midi, ...(n.cents && /^[+-]/.test(spec) ? { cents: n.cents } : {}), inst: hiddenInst, hidden: true, beat: n.beat });
      }
    }
    for (const list of notes) list.sort((a, b) => a.start - b.start);
  }
  // Ties may extend a note across a pattern or section boundary, so these checks use the note's tied length.
  for (const [note, { path, minFrames, glide, gateOff, shorten }] of lengthChecks) {
    const length = note.end - note.start;
    // The hard restart lies before the note, so it needs room in the note before it; buildVoiceEvents checks that. Up to
    // 1.7 the note itself had to be longer than its restart as well.
    const least = doc.version !== "1.7" ? 1 : minFrames;
    if (length < least) {
      throw new SidSourceValidationError(path, `the note needs at least ${least} frames including its hard restart; ${midiToNoteName(note.midi)} in ${note.path} lasts ${length} player call${length === 1 ? "" : "s"}. Lengthen it, slur it to the next note, or give its instrument hard_restart: { frames: 0 }`);
    }
    if (glide && note.portamento! >= length) {
      throw new SidSourceValidationError(path, "bend or slide_from must reach its target during the note");
    }
    if (shorten && gateOff !== undefined && gateOff >= length) { note.gateOff = length - 1; note.unshortenedGateOff = gateOff; continue; }
    if (gateOff !== undefined && gateOff >= length) throw new SidSourceValidationError(path, "gate_off must leave at least one sounding frame");
  }
  let tail = 0;
  if (end) {
    for (const list of notes) {
      for (const n of list) {
        if (n.end < musicFrames - 1 || n.start >= musicFrames) continue;
        n.end += holdFrames;
        // Release times are nominal values of the SID's release table (see RELEASE_MS in sidSourceLint.ts).
        tail = Math.max(tail, RELEASE_MS[instruments[n.inst]!.sr & 15]! / 1000 * fps);
      }
    }
  }
  const voices = notes.map((list, v) => ({
    notes: list,
    ...(shared[v]!.length ? { shared: shared[v]! } : {}),
    events: buildVoiceEvents(list, instruments, totalFrames, framesPerBeat, v === 0 ? globals : [], voicesById.get(v + 1)?.detune, clock?.loopFrame, end ? musicFrames : undefined, doc.tuning?.classes, doc.version !== "1.7", fps, restTies[v]),
  }));
  voices.forEach((voice) => addSharedSets(voice, voices[0]!.events));

  if (fenv && typeof fenv.cutoff_base === "string" && !sid?.model) {
    throw new SidSourceValidationError("$.filter_env.cutoff_base", "declare sids[].model before using a cutoff in Hz");
  }
  const base = fenv ? resolveCutoff(fenv.cutoff_base, sid?.model, "$.filter_env.cutoff_base") : 1024;
  const sweep = fenv?.sweep !== undefined ? Math.round(Number(fenv.sweep)) : 0;
  const sweepFrames = fenv?.speed !== undefined ? Number(fenv.speed) * framesPerBeat : 0;
  const stepFixed = sweep !== 0 && sweepFrames > 0 ? Math.max(1, Math.round((Math.abs(sweep) * 32) / sweepFrames)) : 0;
  const type = String(fenv?.type ?? "lowpass").toLowerCase();
  const mode = filterUsed ? (type === "bandpass" ? 0x20 : type === "highpass" ? 0x40 : type === "lowpass+bandpass" ? 0x30 : 0x10) : 0;
  const resonance = fenv?.resonance !== undefined ? Number(fenv.resonance) : 8;

  return {
    fps,
    speed: doc.speed,
    ...(doc.callSpacing ? { callSpacing: doc.callSpacing } : {}),
    framesPerBeat,
    totalFrames,
    clock,
    endTail: end && end.release ? Math.min(Math.ceil(tail), Math.ceil(4 * fps)) : 0,
    system,
    instruments,
    instrumentNames,
    voices,
    filter: { base, sweep, stepFixed, resonance, mode, used: filterUsed },
  };
}

export type PatternEntry =
  | { kind: "rest"; len?: number; late?: number; set?: SidSourceGrooveNote["set"] }
  | { kind: "tie"; len?: number; set?: SidSourceGrooveNote["set"] }
  | ({
    kind: "note"; notes: number[]; instrument?: string; len?: number; legato?: boolean; portamento?: number;
    level?: number; accented?: boolean; glide?: boolean; kitNote?: boolean;
    chord?: ReturnType<typeof parseChordArp>; bend?: SidSourceGrooveNote["bend"]; slideFrom?: number; gateOff?: number; cents?: number; late?: number; late_beats?: number; glideBeats?: number;
    vibrato?: SidSourceGrooveNote["vibrato"]; set?: SidSourceGrooveNote["set"];
  } & ({ arp: false; arpSpeed: 0 } | { arp: true; arpSpeed: number }));

export function patternEntries(pattern: SidSourcePattern, path: string): PatternEntry[] {
  const p = pattern as any;
  if (p.type === "arpeggio" || Array.isArray(p.notes)) {
    const midis = (p.notes as string[]).map((n) => noteNameToMidi(n)!);
    if (p.frame_rate !== undefined) return [{ kind: "note", notes: midis, arp: true, arpSpeed: Number(p.frame_rate) }];
    return midis.map((m) => ({ kind: "note", notes: [m], arp: false, arpSpeed: 0 }));
  }
  if (Array.isArray(p.groove)) {
    return (p.groove as SidSourcePatternGroove["groove"]).map((raw) => {
      if (typeof raw === "object") {
        if ("chord" in raw) {
          const chord = parseChordArp(raw, path);
          return { kind: "note", notes: [chord.base], arp: false, arpSpeed: 0, chord, instrument: raw.inst, len: raw.len,
            legato: raw.legato, level: raw.level, accented: raw.accented, glide: raw.glide,
            ...(raw.late ? { late: raw.late } : {}), ...(raw.late_beats === undefined ? {} : { late_beats: raw.late_beats }) };
        }
        // A tie in object form carries `set`.
        if (isTieToken(raw.note)) return { kind: "tie", ...(raw.len === undefined ? {} : { len: raw.len }), set: raw.set };
        if (isRestToken(raw.note)) return { kind: "rest", len: raw.len, ...(raw.late ? { late: raw.late } : {}), ...(raw.set ? { set: raw.set } : {}) };
        const { note, inst: instrument, len, legato, slide_from } = raw;
        // A `portamento: { add }` stops at the player seam (src/sidsource16/player.ts) before notes are arranged.
        const portamento = raw.portamento as number | undefined;
        return { kind: "note", notes: [noteNameToMidi(note)!], arp: false, arpSpeed: 0, instrument, len, legato, portamento,
          level: raw.level, accented: raw.accented, glide: raw.glide, kitNote: raw.kitNote,
          bend: raw.bend, slideFrom: slide_from ? noteNameToMidi(slide_from) : undefined, gateOff: raw.gate_off, ...(raw.cents ? { cents: raw.cents } : {}),
          ...(raw.late ? { late: raw.late } : {}), ...(raw.late_beats === undefined ? {} : { late_beats: raw.late_beats }),
          ...(raw.portamento_beats === undefined ? {} : { glideBeats: raw.portamento_beats }),
          ...(raw.vibrato ? { vibrato: raw.vibrato } : {}), ...(raw.set ? { set: raw.set } : {}),
        };
      }
      const tok = String(raw).trim();
      if (isRestToken(tok)) return { kind: "rest" };
      if (isTieToken(tok)) return { kind: "tie" };
      if (tok.endsWith("@arp")) {
        const chord = parseChordArp({ chord: tok.slice(0, -4) }, path);
        return { kind: "note", notes: [chord.base], arp: false, arpSpeed: 0, chord };
      }
      const [note, instrument] = tok.split("@");
      return { kind: "note", notes: [noteNameToMidi(note)!], arp: false, arpSpeed: 0, instrument };
    });
  }
  const entries: MotifEntry[] = parseMotif(String(p.motif), p.root === undefined ? "C3" : String(p.root), `${path}.motif`);
  return entries.map((e) => (e === null ? { kind: "rest" } : e === "~" ? { kind: "tie" } : { kind: "note", notes: [e], arp: false, arpSpeed: 0 }));
}

/** A wavetable whose steps leave no place for a glide: before 1.8 every pitch step, since then only fixed pitches. */
function blocksGlide(doc: ParsedSidSource, inst: Instrument): boolean {
  if (doc.version === "1.7") return !!inst.wavetable?.some((step) => step.note !== undefined);
  return endsOnFixedPitch(inst);
}

function glideBlocked(doc: ParsedSidSource, instrument: string | undefined, bar: number): string {
  return doc.version === "1.7" ? "bend and slide_from require a wavetable without pitch steps"
    : `bar ${bar}: bend and slide_from need a pitch that can move, but the wavetable${instrument ? ` of ${instrument}` : ""} ends on a fixed pitch; end it on a step without note, or on note "+0"`;
}

/** Every step that sounds until the end of the note (the loop, or the last step) has a pitch of its own. */
function endsOnFixedPitch(inst: Instrument): boolean {
  const table = inst.wavetable;
  return !!table?.length && table.slice(inst.waveloop ?? table.length - 1).every((step) => relativeStep(step) === undefined);
}

function tablePitch(note: string | undefined, base: number): number {
  return note === undefined || note === "hold" ? base : /^[+-]/.test(note) ? base + Number(note) : noteNameToMidi(note)!;
}

function scaleWaveTable(table: Array<Record<string, any>> | undefined, loop: number | undefined, speed: number, midi: number, noteCents = 0) {
  if (!table) return { steps: undefined, loop };
  const steps: Array<Record<string, any>> = [];
  let start: number | undefined;
  const tuned = midi + noteCents / 100;
  let pitch = tuned;
  for (const [i, row] of table.entries()) {
    if (i === loop) start = steps.length;
    const calls = row.calls ?? (row.frames ?? 1) * speed;
    pitch = row.note === undefined ? tuned : tablePitch(row.note, tuned);
    if (row.slide_to !== undefined) {
      const from = midiToHz(pitch);
      const to = midiToHz(tablePitch(row.slide_to, tuned));
      for (let c = 0; c < calls; c++) {
        const fraction = calls === 1 ? 1 : c / (calls - 1);
        steps.push({ ...row, frames: 1, hz: from + (to - from) * fraction });
      }
    } else {
      const exact = row.cents ? { hz: midiToHz(pitch + row.cents / 100), ...(noteCents ? { fineFrom: noteCents } : {}) } : {};
      for (let left = calls; left > 0; left -= 255) steps.push({ ...row, ...exact, frames: Math.min(left, 255) });
    }
  }
  return { steps, loop: start };
}

function scaleRegisterTable(table: SidSourceRegisterTable | undefined, speed: number,
  model?: ParsedSidSource["sids"][number]["model"]): SidSourceRegisterTable | undefined {
  if (!table) return;
  const steps: SidSourceRegisterTable["steps"] = [];
  let loop: number | undefined;
  for (const [i, step] of table.steps.entries()) {
    if (i === table.loop) loop = steps.length;
    const factor = step.calls ? 1 : speed;
    const calls = step.calls ?? step.frames * factor;
    let value = step.hz ? resolveCutoff(step.hz, model, "$.instruments.filtertable.cutoff") : step.value;
    const cadence = step.every ? step.every * factor : step.add && (value % factor !== 0 || step.fraction) ? factor : 1;
    if (step.add && cadence === 1) value /= factor;
    // Split without disturbing the per-frame cadence at the boundary.
    const chunk = Math.floor(255 / cadence) * cadence;
    for (let left = calls; left > 0; left -= chunk) {
      steps.push({ ...step, value, frames: Math.min(left, chunk), ...(cadence > 1 ? { cadence } : {}) });
    }
  }
  const delay = Math.round((table.delay ?? 0) * speed);
  return { steps, loop, reset: table.reset, ...(table.wrap ? { wrap: true } : {}), ...(table.continue ? { continue: true } : {}), ...(delay ? { delay } : {}) };
}

function buildInstrument(voice: SidSourceVoice, fx: Record<string, any>, arp: number[], arpSpeed: number, filter: number, fps: number,
  speed = 1, midi = 60, model?: ParsedSidSource["sids"][number]["model"], noteCents = 0): Instrument {
  const adsr = voice.adsr ?? [2, 2, 10, 3];
  const wave = waveformToCtrl(voice.waveform ?? "pulse");
  const baseWidth = fx.pulseAlternate?.[1] ?? voice.pulse_width ?? 0x800;
  const pw = fx.pulsetable && baseWidth > 0 && baseWidth < 1
    ? Math.min(4094, Math.max(1, Math.round(baseWidth * 4095))) : baseWidth;
  let pwStep = 0;
  let pwMin = pw;
  let pwMax = pw;
  if (!fx.pulsetable && !fx.pulseAlternate && fx.pwm_sweep && wave === 0x40) {
    const rawDepth = Number(fx.pwm_sweep.depth);
    const depth = rawDepth <= 1 ? rawDepth * 4095 : rawDepth;
    pwMin = Math.max(16, Math.round(pw - depth));
    pwMax = Math.min(4079, Math.round(pw + depth));
    pwStep = Math.max(1, Math.round((2 * (pwMax - pwMin) * Number(fx.pwm_sweep.speed)) / fps));
  }
  const vib = fx.vibrato;
  const slide = fx.slide;
  const factor = speed;
  const slideAdd = slide?.add !== undefined ? slide as { add: number; wrap: boolean } : undefined;
  const slideSpeed = slide && !slideAdd ? Math.min(255, Number(slide.speed) * factor) : 0;
  const waves = scaleWaveTable(fx.wavetable, fx.loop, factor, midi, noteCents);
  const slideRecip = slideSpeed > 1 ? Math.round(65536 / slideSpeed) : 0;
  return {
    ad: ((adsr[0] & 0xf) << 4) | (adsr[1] & 0xf),
    sr: ((adsr[2] & 0xf) << 4) | (adsr[3] & 0xf),
    wave: wave | (fx.ring ? 0x04 : 0) | (fx.sync ? 0x02 : 0),
    pw,
    pwStep,
    pwMin,
    pwMax,
    ...vibratoFields(vib, fps, factor, "$.instruments"),
    arp,
    arpSpeed: Math.min(255, arpSpeed * factor),
    slideSemis: slide && !slideAdd ? Number(slide.depth) : 0,
    slideSpeed,
    slideRecip,
    ...(slideAdd ? { slideAdd: slideAdd.add, ...(slideAdd.wrap ? { slideWrap: true } : {}) } : {}),
    filter,
    wavetable: Array.isArray(waves.steps) ? waves.steps.map((s: any) => ({ ...s })) : undefined,
    waveloop: waves.loop,
    pulsetable: fx.pulsetable === "continue" ? undefined : scaleRegisterTable(fx.pulsetable, factor),
    ...(fx.pulsetable === "continue" ? { pulseGoesOn: true as const } : {}),
    ...(fx.row_pause ? { pulsePause: fx.row_pause.pulsetable } : {}),
    ...(fx.pulseAlternate ? { pulseAlternate: fx.pulseAlternate[0] ^ fx.pulseAlternate[1] } : {}),
    filtertable: scaleRegisterTable(fx.filtertable, factor, model),
    ...(fx.source_note ? { sourceNote: String(fx.source_note) } : {}),
    ...(fx.short_step ? { shortStep: {
      cycles: fx.short_step.cycles,
      ...(fx.short_step.reg === undefined ? {} : { reg: fx.short_step.reg }),
      ...(fx.short_step.wave === undefined ? {} : { wave: restartWave(fx.short_step.wave) }),
      ...(fx.short_step.pulse_width === undefined ? {} : { pulseWidth: fx.short_step.pulse_width }),
    } } : {}),
    ...(fx.hard_restart?.attack_start ? { attackAtOnce: true as const } : {}),
    ...(fx.release_start ? { releaseStart: fx.release_start } : {}),
    ...tablesEnd(fx.tables_end),
    restart: (fx.hard_restart || speed !== 1) ? {
      frames: Math.max((fx.hard_restart?.frames ?? SIDSOURCE_HARD_RESTART_FRAMES) * factor,
        fx.hard_restart?.attack_start ? Math.ceil(34_000 * fps / CLOCK_HZ.PAL) : 0),
      ad: ((fx.hard_restart?.adsr?.[0] ?? 0) << 4) | (fx.hard_restart?.adsr?.[1] ?? 0),
      sr: ((fx.hard_restart?.adsr?.[2] ?? 0) << 4) | (fx.hard_restart?.adsr?.[3] ?? 0),
      test: fx.hard_restart?.test ?? false,
      ...(fx.hard_restart?.wave === "none" ? { silent: true } : fx.hard_restart?.wave ? { wave: restartWave(String(fx.hard_restart.wave)) } : {}),
      ...(fx.hard_restart?.regate ? { regate: true, adsr: fx.hard_restart.adsr !== undefined, off: fx.hard_restart.regate === true ? 0 : regateTurns(fx.hard_restart.regate) } : {}),
      ...(fx.hard_restart?.start_level ? { level: fx.hard_restart.start_level } : {}),
      ...(fx.hard_restart?.late_start ? { late: true } : {}),
    } : undefined,
  };
}

/**
 * The instrument vibrato fields of a vibrato mapping. `depth` gives the semitone amplitude factors of the 1.x player;
 * `depth_reg` gives the register-unit triangle (`registerVibrato`) and leaves the 1.x fields at zero.
 */
export function vibratoFields(vib: Record<string, any> | undefined, fps: number, factor: number, path: string): Pick<Instrument, "vibUp" | "vibDown" | "vibRate" | "vibDelay" | "vibFade" | "vibRegDepth" | "vibRegQuarter" | "vibRegStep" | "vibSwing"> {
  const vibDelay = vib ? Math.min(255, Number(vib.delay ?? 0) * factor) : 0;
  if (vib?.depth_reg !== undefined) {
    if (vib.fade) throw new SidSourceValidationError(path, "vibrato.fade is not supported together with depth_reg");
    if (vib.period !== undefined) return { vibUp: [0, 0], vibDown: [0, 0], vibRate: 0, vibDelay, ...exactVibrato(vib, factor, path) };
    return { vibUp: [0, 0], vibDown: [0, 0], vibRate: 0, vibDelay, ...registerVibrato(Number(vib.depth_reg), Number(vib.rate), fps, path) };
  }
  const depth = vib ? Number(vib.depth) : 0;
  return {
    // The player's triangle peaks at 126/128, so the factors are raised by 128/126 to reach ±depth exactly.
    vibUp: vib ? mantissaShift((128 / 126) * (Math.pow(2, depth / 12) - 1)) : [0, 0],
    vibDown: vib ? mantissaShift((128 / 126) * (1 - Math.pow(2, -depth / 12))) : [0, 0],
    vibRate: vib ? Math.max(1, Math.min(255, Math.round((256 * Number(vib.rate)) / fps))) : 0,
    vibDelay,
    ...(vib?.fade ? { vibFade: Math.ceil(65536 / (Number(vib.fade) * factor)) } : {}),
  };
}

/** Represents 0 < k < 1 as mant / 2^(8 + shift) with the largest shift that keeps mant <= 255 (at least 7 bits of precision). */
export function mantissaShift(k: number): [number, number] {
  let shift = 0;
  while (shift < 15 && Math.round(k * 2 ** (9 + shift)) <= 255) shift += 1;
  return [Math.max(1, Math.round(k * 2 ** (8 + shift))), shift];
}

// ---------------------------------------------------------------------------
// Command stream

export const OP = {
  NOTE: 0x00, // + note index 0..95 (C0..B7)
  INST: 0x60, // + instrument 0..63
  INSTX: 0xef, // instrument nn, 64..255 
  WAIT: 0xa0, // + frames-1, 1..64 frames
  GATEOFF: 0xe0,
  HARDRESTART: 0xe1,
  SETSR: 0xe2, // nn
  SETVOL: 0xe3, // nn
  WAITLONG: 0xe4, // nn frames, 0 = 256
  FILTERMOD: 0xe5, // step (signed 24-bit, cutoff x 32), count lo, count hi
  LOOP: 0xe6,
  LEGATO: 0xe7, // target note index
  PORTAMENTO: 0xe8, // duration, direction, PAL and NTSC magnitude (16-bit) and step (16.8)
  RESTART: 0xe9, // attack/decay, sustain/release, TEST flag
  SAMPLE: 0xea, // index into the sample start table
  CALL: 0xec, // stream subroutine address (16-bit); one level, no nesting
  RET: 0xed,
  NOTEX: NOTEX_OPCODE, // index of a pitch behind the 96 semitones
  REGATE: REGATE_OPCODE, // the attack of this call switches the gate off first (1.8)
  REGATEX: REGATEX_OPCODE, // the same with an envelope and a time for the gap, and a start level (1.8)
  RELATE: RELATE_OPCODE, // the release of this call begins late (1.8)
  INSTF: INSTF_OPCODE, // number of an instrument record, for the instruments behind the direct ones (1.8)
  FILTEROFFSET: 0xeb, // section cutoff offset (signed 24-bit, cutoff x 32), resonance + 1 (0 = table value)
} as const;

// `set` follows the note command of its frame (a legato pitch change) and precedes the sustain writes.
const ORDER = { gate: 0, filterReset: 1, inst: 2, note: 3, set: 3.5, sustain: 4, filterStart: 5, volume: 6, sample: 7 } as const;

/** Time in which the counter of the envelope surely comes round once: 32768 cycles. */
const RELEASE_SETTLE_SECONDS = 0.034;

/**
 * How far a free slide has moved the voice when `note` ends: `fso` register units at its start, plus the calls of the note.
 * As the player counts them: a wrapping slide goes round, any other stops growing once the pitch is past the register.
 */
function slideOn(fso: number, note: ArrangedNote, until: number, pitch: number, instruments: Instrument[]): { fso: number; wrap: boolean } {
  const changes = (note.sets ?? []).filter((set) => set.inst !== undefined);
  let from = note.start, inst = instruments[note.inst]!;
  for (let i = 0; i <= changes.length; i += 1) {
    const to = Math.min(changes[i]?.frame ?? until, until), add = inst.slideAdd ?? 0, calls = Math.max(0, to - from);
    if (add && inst.slideWrap) fso = (((fso + add * calls) % 65536) + 65536) % 65536;
    else if (add) fso += add * Math.min(calls, Math.max(0, Math.floor((add > 0 ? 65535 - pitch - fso : pitch + fso) / Math.abs(add)) + 1));
    from = to;
    if (changes[i]) inst = instruments[changes[i]!.inst!]!;
  }
  return { fso, wrap: !!inst.slideWrap };
}

/** Calls from the start of a note to the first step of its wavetable that switches the gate off. */
function gateStep({ wavetable }: Instrument): number | undefined {
  const step = wavetable?.findIndex(({ gate }) => gate === false) ?? -1;
  return step < 1 ? undefined : wavetable!.slice(0, step).reduce((calls, { frames }) => calls + Number(frames ?? 1), 0);
}

/**
 * Whether a legato note sounds otherwise with the instrument `first` than with `later`: what the player reads from the
 * instrument while a note runs. The waveform and the envelope are those of the note's attack.
 */
function legatoSoundsOtherwise(first: Instrument, later: Instrument, gateOffs: boolean): boolean {
  const moving = ({ vibRate, vibUp, vibDown, vibDelay, vibFade, vibRegDepth, vibSwing, arp, slideAdd, slideSemis, pwStep }: Instrument) =>
    JSON.stringify([vibRate, vibUp, vibDown, vibDelay, vibFade, vibRegDepth, arp, slideAdd, slideSemis, pwStep, vibSwing]);
  const other = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);
  return gateOffs || moving(first) !== moving(later) || (!!first.wavetable?.length && other(first.wavetable, later.wavetable))
    || (!!first.pulsetable && !!later.pulsetable && other(first.pulsetable, later.pulsetable));
}

/**
 * Whether the legato notes from `from` on close their gate otherwise with the gate_off `later` than with `first`. The
 * hard restart of the note behind them closes it no later than that restart begins.
 */
function legatoGateOffDiffers(notes: ArrangedNote[], from: number, instruments: Instrument[], first = 0, later = 0): boolean {
  let end = from;
  while (notes[end + 1]?.inheritsInstrument && notes[end + 1]!.start === notes[end]!.end) end += 1;
  const after = notes[end + 1];
  // Behind a rest the restart lies past their end. A restart of 0 frames closes the gate in the call before the attack.
  const restart = after && after.start === notes[end]!.end ? Math.max(1, instruments[after.inst]!.restart?.frames ?? SIDSOURCE_HARD_RESTART_FRAMES) : 0;
  return (notes[end]!.unshortenedGateOff ?? notes[end]!.gateOff ?? 0) === first && Math.max(restart, first) !== Math.max(restart, later);
}

/**
 * Adds the commands of `set` on new notes and rests. `first`: the events of the first voice of the SID, which hold the
 * volume of the sections. A section that changes the volume in the call of a `set` wins.
 */
function addSharedSets({ notes, events, shared = [] }: Arrangement["voices"][number], first: readonly StreamEvent[]): void {
  const started = Math.min(...shared.filter(({ carrier }) => carrier !== undefined).map(({ frame }) => frame));
  // The release of the last note can lie behind the loop target. In the first round no note has sounded there.
  for (const event of events) if (event.bytes[0] === OP.GATEOFF && event.frame >= started && event.frame < notes[0]!.start) Object.assign(event, { omitted: true, later: true });
  const volumes = new Set(first.filter(({ order, bytes }) => order === ORDER.volume && bytes[0] === OP.SETVOL).map(({ frame }) => frame));
  for (const { frame, bytes, carrier, release, later } of shared) {
    if (bytes[0] === OP.SETVOL && volumes.has(frame)) continue;
    events.push({ frame, order: release ? ORDER.gate : ORDER.set, bytes, ...(later ? { omitted: true, later } : {}),
      ...(carrier === undefined ? {} : { select: { part: "carrier", instrument: carrier, set: bytes } }) });
  }
}

function buildVoiceEvents(notes: ArrangedNote[], instruments: Instrument[], total: number, framesPerBeat: number, globals: GlobalEvent[], cents = 0, loopFrame?: number, gateFrame?: number, classes?: readonly number[], records = false, fps = 50, restTie?: number): StreamEvent[] {
  const events: StreamEvent[] = [];
  const wrap = (f: number) => (f >= total && gateFrame === undefined ? f - total + (loopFrame ?? 0) : f);
  // Whether a free slide moves this voice anywhere. The offset is the voice's own.
  const slides = notes.some((note) => noteInstruments(note).some((inst) => !!instruments[inst]!.slideAdd));
  // The distance of that slide at the start of the note, for each clock. A new note ends it.
  const slid = { PAL: { fso: 0, wrap: false }, NTSC: { fso: 0, wrap: false } };
  let currentInst = -1;
  // With records (1.8) the player numbers its instruments only once no step changes them any more, so a command that
  // names one keeps the arranged instrument in `select`, and numberInstruments writes its bytes.
  for (let i = 0; i < notes.length; i += 1) {
    const n = notes[i]!;
    const nextNote = notes[i + 1];
    const target = loopFrame === undefined ? notes[0] : notes.find((note) => note.start >= loopFrame);
    // Behind the last note of a round that loops, a tie at the loop target holds that note, up to `tieEnd` of the next
    // round. The note that spans the target in the first round is held by the same tie; with a rest there, the
    // arranger names the end of the tie.
    const last = !nextNote && gateFrame === undefined, lf = loopFrame ?? 0;
    const spanning = last ? notes.find((note) => note.start < lf && note.end > lf) : undefined;
    const tieEnd = last && n.end === total ? spanning?.end ?? restTie : undefined;
    const end = tieEnd === undefined ? n.end : total + tieEnd - lf;
    const pitch = (note: ArrangedNote) => note.midi * 100 + (note.cents ?? 0);
    // With a tie at the loop target and then a legato note, no note attacks behind the last one.
    const tied = last && !!target?.legato, loopNote = tied ? undefined : target;
    const next = nextNote?.start ?? (gateFrame === undefined && loopNote ? loopNote.start + total - lf : Math.max(total, end) + 256);
    const restart = instruments[(nextNote ?? loopNote ?? n).inst]!.restart;
    const restartFrames = restart?.frames ?? SIDSOURCE_HARD_RESTART_FRAMES;
    const hr = Math.max(n.start + 1, next - (restart?.regate ? 0 : Math.max(1, restartFrames)));
    // A tie that lasts the whole loop never ends.
    const continues = tied ? n.end === total : (tieEnd === total && !target) || (nextNote?.legato && nextNote.start === n.end);
    const gateOff = continues ? end : Math.max(n.start + 1, Math.min(end - ((tieEnd === undefined ? undefined : n.unshortenedGateOff) ?? n.gateOff ?? 0), hr));
    n.releaseFrame = Math.min(gateOff, total);
    // Behind `total` lies the next round; its calls are those behind the loop target. A gate-off on `total` itself runs
    // before the stream goes back, and not in the first round.
    const at = (f: number) => (tieEnd !== undefined && f === total ? f : wrap(f));
    if (last) {
      // The note that spans the target writes its own gate-off or restart behind it, in every round.
      const first = !spanning || spanning === n ? undefined : spanning.releaseFrame!;
      const behind = target && notes[notes.indexOf(target) - 1];
      if (tieEnd !== undefined && first !== undefined && first >= lf && !continues && gateOff > total && at(gateOff) !== first) {
        n.loopTie = "the note before the loop target and the note before the end release their gate at different places of the tie";
      } else if (target && restTie !== undefined && !spanning && n.end === total && target.legatoBehindRestTie) {
        target.loopTie = "the legato note behind the tie attacks in the first round and follows a held note later";
      } else if (tieEnd === undefined && spanning && target?.legato && target.start === spanning.end) {
        n.loopTie = "the legato note behind the tie follows a held note in the first round and a rest later, where it stays silent";
      } else if (tieEnd !== undefined && tied && spanning && spanning !== n && target.inheritsInstrument
        && legatoSoundsOtherwise(instruments[spanning.inst]!, instruments[n.inst]!,
          legatoGateOffDiffers(notes, notes.indexOf(target), instruments, spanning.instrumentGateOff, n.instrumentGateOff))) {
        target.loopTie = "the legato note behind the tie takes the instrument of the note before the loop target in the first round and of the last note later";
      } else if ((spanning || restTie !== undefined) && target && (target.portamento || target.portamentoAdd) && target.glideFrom === undefined
        && pitch(behind ?? target) !== pitch(n)) {
        // A glide starts from the note before it, also behind a rest.
        target.loopTie = "the glide behind the tie starts from another note in the first round than later";
      }
    }
    const inst = instruments[n.inst]!, attack = n.legato ? undefined : inst.restart;
    if (attack?.late) {
      // Before the gate goes on, the counter of the envelope runs at the slowest release until it is past the 9 cycles at
      // which the fastest attack looks for it. The chip then counts to 32768 first.
      events.push({ frame: n.start, order: ORDER.gate, bytes: [OP.REGATEX, 0, (inst.sr & 0xf0) | 15, LATE_TURNS, 1] });
    } else if (attack?.regate || attack?.level) {
      const { ad, sr } = attack.adsr ? attack : { ad: inst.ad, sr: inst.sr };
      events.push({ frame: n.start, order: ORDER.gate, bytes: attack.adsr || attack.off || attack.level ? [OP.REGATEX, ad, sr, attack.off ?? 0, attack.level ? Math.max(1, attack.level - 2) : 0] : [OP.REGATE] });
    }
    if (inst.releaseStart) {
      // The gate goes off at the end of the note, or before that in the wavetable.
      const tabled = n.legato || n.sets?.some(({ inst: other }) => other !== undefined) ? undefined : gateStep(inst);
      const inTable = tabled !== undefined && n.start + tabled < gateOff;
      const off = inTable ? n.start + tabled : gateOff;
      const restarts = !inTable && gateOff === hr;
      // A held note that releases in the next round does so where the note that spans the target releases, and that note
      // has written its own early release there. A second one would undo a `set` on the tie.
      const early = inst.releaseStart === "late" ? 0 : Math.ceil(RELEASE_SETTLE_SECONDS * fps);
      const spanned = tieEnd !== undefined && off - early >= total && !!spanning && spanning !== n && spanning.releaseFrame! >= lf;
      if (!spanned && (inTable || (!continues && (nextNote || gateFrame !== undefined || loopNote) && !(restarts && restart?.regate)))) {
        const release = restarts && restart?.frames ? restart.sr & 15 : inst.sr & 15, decay = inst.ad & 15, settle = Math.ceil(RELEASE_SETTLE_SECONDS * fps);
        if (inst.releaseStart === "late") {
          if (release <= LATE_RELEASE_RATES) events.push({ frame: at(off), order: ORDER.gate - 0.5, bytes: [OP.RELATE, releaseTurns(release)] });
        } else if (decay > release && !n.sets?.some(({ envelope }) => envelope) && off - settle > n.start + Math.ceil(sustainAfter(inst.ad, inst.sr) / 985_248 * fps)) {
          // The level stays at the sustain, whatever the decay is. With a decay as fast as the release, the counter is never
          // past the period of the release when the gate goes off.
          n.settle = { frame: at(off - settle), bytes: [SET_OPCODE, SET_BIT.adsr, (inst.ad & 0xf0) | release, inst.sr] };
          events.push({ ...n.settle, order: ORDER.set });
        }
      }
    }
    // Behind the target every round replays the early release of the note that spans it. The written-out rounds have
    // that of the last note there, which a `set` of the envelope on the tie takes away.
    if (tieEnd !== undefined && spanning && spanning !== n && spanning.releaseFrame! >= lf) {
      const first = spanning.settle && spanning.settle.frame >= lf ? spanning.settle : undefined;
      const release = gateOff === hr && restart?.frames ? restart.sr & 15 : inst.sr & 15;
      const settle = Math.ceil(RELEASE_SETTLE_SECONDS * fps);
      const later = inst.releaseStart === "at_once" && !continues && gateOff - settle >= total && (inst.ad & 15) > release
        && gateOff - settle > n.start + Math.ceil(sustainAfter(inst.ad, inst.sr) / 985_248 * fps)
        && !spanning.sets?.some(({ envelope, frame }) => envelope && frame >= lf);
      if ((first || later) && !(first && later && first.frame === wrap(gateOff - settle) && first.bytes[2] === ((inst.ad & 0xf0) | release) && first.bytes[3] === inst.sr)) {
        n.loopTie = "the early release of the note before the loop target and that of the last note differ";
      }
    }
    if (!continues && (nextNote || (gateFrame === undefined && !!loopNote))) {
      if ((restart?.frames || (records && !restart)) && next - n.start <= restartFrames) {
        throw new SidSourceValidationError("$.timeline", `note on call ${next % total} needs ${restartFrames} hard restart calls after the preceding note`
          + (n.path ? `: ${midiToNoteName(n.midi)} in ${n.path} lasts ${next - n.start} player call${next - n.start === 1 ? "" : "s"}. Lengthen it, slur it to the next note, or give the next note an instrument with a shorter hard_restart` : ""));
      }
      // A held note releases in the next round only where the first round has no gate that this would close early.
      const closesEarly = gateOff > total && tieEnd !== undefined && !!spanning && spanning !== n && spanning.releaseFrame! >= lf;
      if (gateOff < hr && !closesEarly) events.push({ frame: at(gateOff), order: ORDER.gate, bytes: [OP.GATEOFF] });
      const bytes = !restart ? [OP.HARDRESTART] : !restart.frames
        ? [OP.GATEOFF] : [OP.RESTART, restart.ad, restart.sr, (restart.test ? 8 : 0) | (restart.silent ? RESTART_SILENT : restart.wave ? RESTART_WAVE | restart.wave : 0)];
      // Behind the loop target the note before the next one writes the same restart.
      const written = hr > total && tieEnd !== undefined && !!target && notes[0] !== target;
      if (!restart?.regate && !written) events.push({ frame: at(hr), order: ORDER.gate, bytes });
    } else if (!continues) {
      events.push({ frame: at(gateOff), order: ORDER.gate, bytes: [OP.GATEOFF] });
    }
    if (n.inst !== currentInst || (loopFrame !== undefined && (i === 0 || notes[i - 1]!.start < loopFrame) && n.start >= loopFrame)) {
      events.push({ frame: n.start, order: ORDER.inst, bytes: instrumentBytes(n.inst), ...(records ? { select: { part: "select", instrument: n.inst } } : {}) });
      currentInst = n.inst;
    }
    const note = n.midi - 12;
    // The table index of a pitch with cents follows in assignFinePitches.
    const bytes = n.legato && i > 0 && notes[i - 1]!.end === n.start ? [OP.LEGATO, note] : n.cents ? [OP.NOTEX, note] : [OP.NOTE + note];
    const previous = notes[i - 1];
    const noteCents = cents + (n.cents ?? 0) + (classes?.[n.midi % 12] ?? 0);
    if (bytes[0] !== OP.LEGATO) slid.PAL = slid.NTSC = { fso: 0, wrap: false };
    // `slide_from` and `bend` name the pitch that they start at. Behind a free slide the player drops the distance there
    // (bit 2 of the direction); a `portamento` starts where the voice sounds.
    const named = slides && bytes[0] === OP.LEGATO && n.glideFrom !== undefined ? 4 : 0;
    const glideFrom = (from: ArrangedNote | undefined): number[] => {
      const out: number[] = [];
      const origin = n.glideFrom ?? from?.midi;
      const originCents = cents + (n.glideFrom === undefined ? from?.cents ?? 0 : n.glideFromCents ?? 0) + (classes?.[(origin ?? 0) % 12] ?? 0);
      if (n.portamento && origin !== undefined) {
        out.push(OP.PORTAMENTO, n.portamento, Number(origin + originCents / 100 > n.midi + noteCents / 100) | named);
        for (const system of ["PAL", "NTSC"] as const) {
          const magnitude = Math.abs(hzToSidFrequency(midiToHz(origin + originCents / 100), system) - hzToSidFrequency(midiToHz(n.midi + noteCents / 100), system));
          const step = Math.floor((magnitude * 256) / n.portamento);
          out.push(magnitude & 255, magnitude >> 8, step & 255, (step >> 8) & 255, step >> 16);
        }
      } else if (n.portamentoAdd && origin !== undefined) {
        // `portamento: { add }`: the PORTAMENTO command with a step of exactly `add` units per call. The
        // offset clamps at zero, so the glide ends exactly on the note; the count covers the longer of the two clocks.
        const systems = ["PAL", "NTSC"] as const;
        const pitches = systems.map((system) => [hzToSidFrequency(midiToHz(origin + originCents / 100), system), hzToSidFrequency(midiToHz(n.midi + noteCents / 100), system)] as const);
        const magnitudes = pitches.map(([from, to]) => Math.abs(from - to));
        const calls = Math.max(...magnitudes.map((magnitude) => Math.ceil(magnitude / n.portamentoAdd!)));
        // Behind a free slide the glide starts where the voice sounds, which can be further from the note.
        const needed = named ? calls : Math.max(calls, ...systems.map((system, k) => {
          const [from, to] = pitches[k]!, { fso, wrap } = slid[system];
          const heard = wrap ? (((from + fso) % 65536) + 65536) % 65536 : Math.min(65535, Math.max(0, from + fso));
          return Math.ceil(Math.abs(heard - to) / n.portamentoAdd!);
        }));
        if (needed > 255) throw new SidSourceValidationError("$.voices", `${n.path ?? "a note"}: portamento.add ${n.portamentoAdd} needs ${needed} calls to reach the note; the player counts at most 255`);
        const step = n.portamentoAdd * 256;
        // Behind a free slide the player goes on until the note is reached; bit 1 of the direction says so.
        const rate = bytes[0] === OP.LEGATO && slides ? 2 : 0;
        out.push(OP.PORTAMENTO, calls, Number(origin + originCents / 100 > n.midi + noteCents / 100) | rate | named);
        for (const magnitude of magnitudes) out.push(magnitude & 255, magnitude >> 8, step & 255, (step >> 8) & 255, step >> 16);
      }
      return out;
    };
    const head = bytes.length;
    bytes.push(...glideFrom(previous));
    // Behind the loop target the first note follows the last note in every later round. A tie at the target holds the
    // last note instead, and `LOOP-TIE` names the glide behind it.
    const lastNote = notes[notes.length - 1]!;
    const again = loopFrame && gateFrame === undefined && previous && previous.start < loopFrame && n.start >= loopFrame
      && restTie === undefined && !notes.some((note) => note.start < loopFrame && note.end > loopFrame)
      && head < bytes.length && n.glideFrom === undefined && pitch(previous) !== pitch(lastNote)
      ? { keep: head, glide: glideFrom(lastNote) } : undefined;
    events.push({ frame: n.start, order: ORDER.note, bytes, ...(again ? { again } : {}), ...(n.cents ? { fine: { midi: n.midi, cents: n.cents } } : {}),
      ...(slides && bytes[0] === OP.LEGATO && bytes.length > 2 ? { foldsSlide: true } : {}) });
    if (slides) {
      const until = nextNote?.start ?? total;
      for (const system of ["PAL", "NTSC"] as const) {
        // A glide ends the distance it starts from.
        const fso = bytes.length > 2 && bytes[0] === OP.LEGATO ? 0 : slid[system].fso;
        slid[system] = slideOn(fso, n, until, hzToSidFrequency(midiToHz(n.midi + noteCents / 100), system), instruments);
      }
    }
    for (const set of n.sets ?? []) {
      if (set.envelope && set.frame >= gateOff) {
        throw new SidSourceValidationError(set.path!, `set.adsr and set.gate need a sounding call: the entry starts on call ${set.frame}, where the note's ${gateOff < hr ? "gate-off" : "hard restart"} (call ${gateOff}) has begun; lengthen the entry or the note`);
      }
      const at = { frame: wrap(set.frame), order: ORDER.set };
      if (set.inst === undefined) events.push({ ...at, bytes: set.bytes });
      else if (!records) events.push({ ...at, bytes: setWithInstrument(set.bytes, set.inst) });
      // An instrument behind the direct ones takes an INSTF before its SET. Which of the two stays is known with the number.
      else events.push({ ...at, bytes: [], omitted: true, select: { part: "record", instrument: set.inst } },
        { ...at, bytes: set.bytes, select: { part: "set", instrument: set.inst, set: set.bytes } });
      if (set.inst !== undefined) currentInst = set.inst;
    }
    // reSID envelope.h EnvelopeGenerator::clock: decay steps until sustain equality,
    // so an increased sustain during a held note can drive the envelope to zero.
    if (!n.legato && n.sustain !== undefined && !n.fade) {
      events.push({ frame: n.start, order: ORDER.sustain, bytes: [OP.SETSR, (n.sustain << 4) | (instruments[n.inst]!.sr & 15)] });
    }
    if (n.fade) {
      const inst = instruments[n.inst]!;
      const sustain = n.sustain ?? inst.sr >> 4;
      const level = (f: number) => (Math.round(sustain * Math.max(0, 1 - (f - n.fade!.start) / (n.fade!.end - n.fade!.start))) << 4) | (inst.sr & 0x0f);
      events.push({ frame: n.start, order: ORDER.sustain, bytes: [OP.SETSR, level(n.start)] });
      const firstBeat = Math.ceil((n.start + 1) / framesPerBeat - BEAT_EPS);
      for (let beat = firstBeat; ; beat += 1) {
        const f = Math.round(beat * framesPerBeat + BEAT_EPS);
        if (f >= gateOff) break;
        if (f > n.start) events.push({ frame: f, order: ORDER.sustain, bytes: [OP.SETSR, level(f)] });
      }
    }
  }
  for (const g of globals) {
    if (g.kind === "volume") {
      events.push({ frame: wrap(g.frame), order: ORDER.volume, bytes: [OP.SETVOL, g.value] });
    } else if (g.kind === "foffset") {
      const value = g.value & 0xffffff;
      events.push({ frame: wrap(g.frame), order: ORDER.volume, bytes: [OP.FILTEROFFSET, value & 0xff, (value >> 8) & 0xff, value >> 16, g.res] });
    } else {
      const step = g.step & 0xffffff;
      events.push({
        frame: wrap(g.frame),
        order: g.count === 0 ? ORDER.filterReset : ORDER.filterStart,
        bytes: [OP.FILTERMOD, step & 0xff, (step >> 8) & 0xff, step >> 16, g.count & 0xff, g.count >> 8],
      });
    }
  }
  return events;
}

/** The voice's commands as tokens (waits and events); an empty token marks the loop target. */
function encodeVoiceTokens(events: StreamEvent[], total: number, loopFrame?: number): number[][] {
  const sorted = [...events.filter(({ omitted }) => !omitted), ...(loopFrame === undefined ? [] : [{ frame: loopFrame, order: -1, bytes: [] }])].sort((a, b) => a.frame - b.frame || a.order - b.order);
  const out: number[][] = [];
  const pushWait = (frames: number) => {
    let left = frames;
    while (left > 256) {
      out.push([OP.WAITLONG, 0]);
      left -= 256;
    }
    if (left <= 0) return;
    if (left <= 64) out.push([OP.WAIT + left - 1]);
    else out.push([OP.WAITLONG, left & 0xff]);
  };
  let cursor = 0;
  for (const e of sorted) {
    if (e.frame > cursor) {
      pushWait(e.frame - cursor);
      cursor = e.frame;
    }
    out.push(e.bytes);
  }
  pushWait(total - cursor);
  out.push([OP.LOOP]);
  return out;
}

function sameStreamEvents(left: StreamEvent[], right: StreamEvent[]): boolean {
  return left.length === right.length && left.every(({ frame, order, bytes }, i) => {
    const match = right[i]!;
    return frame === match.frame && order === match.order && bytes.length === match.bytes.length &&
      bytes.every((value, j) => value === match.bytes[j]);
  });
}

export function encodeVoiceStream(events: StreamEvent[], total: number, loopFrame?: number, setLoopOffset?: (offset: number) => void): number[] {
  const out: number[] = [];
  for (const token of encodeVoiceTokens(events, total, loopFrame)) {
    if (!token.length) setLoopOffset?.(out.length);
    out.push(...token);
  }
  return out;
}

export type StreamByte = number | string;

/**
 * Replaces repeated token runs with one stream subroutine: CALL <address> runs the shared copy, RET returns.
 * A copy is shared only when its commands, including every wait, are identical, so the sound is unchanged.
 * Subroutines do not nest and never contain the loop target or the final LOOP command.
 */
export function compressVoiceTokens(tokens: number[][], voice: number, setLoopOffset: (offset: number) => void): { bytes: StreamByte[]; calls: number } {
  const key = tokens.map((t) => t.join(","));
  // Equal tokens share one integer id, so the repeated comparisons below compare numbers instead of strings.
  const keyIds = new Map<string, number>();
  const id = Int32Array.from(key, (k) => {
    let v = keyIds.get(k);
    if (v === undefined) { v = keyIds.size; keyIds.set(k, v); }
    return v;
  });
  const radix = keyIds.size + 1;
  const numericSignature = radix ** 3 <= Number.MAX_SAFE_INTEGER;
  const barrier = tokens.map((t) => !t.length || t[0] === OP.LOOP);
  const prefix = [0];
  for (const token of tokens) prefix.push(prefix[prefix.length - 1]! + token.length);
  const size = (from: number, to: number) => prefix[to]! - prefix[from]!;
  const subs: Array<{ start: number; length: number; uses: number }> = [];
  const matchAt = (i: number, sub: { start: number; length: number }) => {
    if (i + sub.length > tokens.length) return false;
    for (let k = 0; k < sub.length; k++) if (barrier[i + k] || id[i + k] !== id[sub.start + k]) return false;
    return true;
  };
  const signature = (i: number): number | string => numericSignature
    ? (id[i]! * radix + id[i + 1]!) * radix + id[i + 2]!
    : key[i] + "|" + key[i + 1] + "|" + key[i + 2];
  const later = new Map<number | string, number[]>();
  for (let i = 0; i + 2 < tokens.length; i++) {
    if (barrier[i] || barrier[i + 1] || barrier[i + 2]) continue;
    const sig = signature(i);
    if (!later.has(sig)) later.set(sig, []);
    later.get(sig)!.push(i);
  }
  const plan = (discover: boolean, allowed: typeof subs) => {
    const cursors = new Map<number | string, number>();
    const steps: Array<{ token?: number; sub?: number }> = [];
    // Subroutines indexed by the key of their first token, in `allowed` order, so only candidates that can match are tried.
    const byFirst = new Map<number, number[]>();
    let indexed = 0;
    for (let i = 0; i < tokens.length;) {
      if (barrier[i]) { steps.push({ token: i++ }); continue; }
      for (; indexed < allowed.length; indexed++) {
        const first = id[allowed[indexed]!.start]!;
        const list = byFirst.get(first);
        if (list) list.push(indexed); else byFirst.set(first, [indexed]);
      }
      let hit = -1;
      const candidates = byFirst.get(id[i]!);
      if (candidates) for (const c of candidates) if (matchAt(i, allowed[c]!)) { hit = c; break; }
      if (hit >= 0) { allowed[hit]!.uses++; steps.push({ sub: hit }); i += allowed[hit]!.length; continue; }
      if (discover && i + 2 < tokens.length) {
        const sig = signature(i);
        const positions = later.get(sig);
        let cursor = cursors.get(sig) ?? 0;
        while (positions?.[cursor] !== undefined && positions[cursor]! <= i) cursor++;
        cursors.set(sig, cursor);
        const next = positions?.[cursor];
        if (next !== undefined) {
          let run = 0;
          while (run < next - i && !barrier[i + run] && !barrier[next + run] && id[i + run] === id[next + run]) run++;
          if (size(i, i + run) >= 12) {
            allowed.push({ start: i, length: run, uses: 1 });
            steps.push({ sub: allowed.length - 1 });
            i += run;
            continue;
          }
        }
      }
      steps.push({ token: i++ });
    }
    return steps;
  };
  const found: typeof subs = [];
  plan(true, found);
  // Keep a subroutine only when sharing it saves bytes: (uses - 1) copies minus the CALLs and the RET.
  const kept = found.filter((sub) => (sub.uses - 1) * size(sub.start, sub.start + sub.length) - 3 * sub.uses - 1 > 0)
    .map((sub) => ({ start: sub.start, length: sub.length, uses: 0 }));
  const steps = plan(false, kept);
  const used = kept.filter((sub) => sub.uses > 0);
  const remap = new Map(kept.map((sub, i) => [i, used.indexOf(sub)]));
  let mainLength = 0;
  for (const step of steps) mainLength += step.token !== undefined ? tokens[step.token]!.length : 3;
  const offsets: number[] = [];
  let at = mainLength;
  for (const sub of used) { offsets.push(at); at += size(sub.start, sub.start + sub.length) + 1; }
  const bytes: StreamByte[] = [];
  for (const step of steps) {
    if (step.token !== undefined) {
      const token = tokens[step.token]!;
      if (!token.length) setLoopOffset(bytes.length);
      bytes.push(...token);
    } else {
      const offset = offsets[remap.get(step.sub!)!]!;
      bytes.push(OP.CALL, `<(stream${voice}+${offset})`, `>(stream${voice}+${offset})`);
    }
  }
  for (const sub of used) {
    for (let k = 0; k < sub.length; k++) bytes.push(...tokens[sub.start + k]!);
    bytes.push(OP.RET);
  }
  return { bytes, calls: steps.filter((step) => step.sub !== undefined).length };
}

// ---------------------------------------------------------------------------
// 6502 player

// Upper bounds for the NMOS 6502 paths in PLAYER_CODE, including indexed
// reads and taken branches crossing a page. Costs for instrument-dependent
// paths are charged only when the corresponding feature is in the score.
/** Per-voice cycles per call, measured on the bundled emulator (see the cost table of the specification). */
const PLAYER16_CYCLES = { regVibrato: 150, slideAdd: 120, hold: 40, ctrlOverride: 75 } as const;
// `ft_offset` (five shifts of three bytes and the clamp), the section resonance and `ft_ramp`.
const FILTER_OFFSET_CYCLES = 300;

interface VoiceCycleCost { slot: number; cycles: number; tables: string[] }

/** The clocks of `row_pause` in the player of these songs. */
function arrangementRows(songs: readonly Arrangement[], instruments: readonly Instrument[]): ReturnType<typeof rowClocks> {
  return rowClocks(songs.map((song) => song.voices.map(({ rows, loop }) => ({
    rows, total: loop?.total ?? song.totalFrames, loopFrame: loop?.frame ?? song.clock?.loopFrame ?? 0,
  }))), instruments.flatMap((inst) => inst.pulsePause ?? []));
}

function estimatePlayerCycles(arr: Arrangement, loop: boolean, costs?: VoiceCycleCost[]): number {
  const stored = arr.compactColumns ? playerInstruments(arr.instruments).stored : arr.instruments;
  const hasShortStep = arr.instruments.some((inst) => inst.shortStep);
  const pulseAlternate = arr.instruments.some((inst) => inst.pulseAlternate);
  const attackAtOnce = arr.instruments.some((inst) => inst.attackAtOnce);
  const hasWave = arr.instruments.some((inst) => !!inst.wavetable?.length);
  const hasPulse = arr.instruments.some((inst) => !!inst.pulsetable);
  const hasFilter = arr.instruments.some((inst) => !!inst.filtertable);
  const hasMod = arr.chips?.some((chip) => chip.hasFilterMod);
  const hasSweep = arr.chips?.some((chip) => chip.filter.stepFixed);
  const hasFade = arr.instruments.some((inst) => inst.vibFade);
  const pagedKinds = {
    wavetable: layOutTables(arr.instruments.map((inst) => (inst.wavetable ?? []).map((step) => ({ ...step, own: step.wave ?? inst.wave })))).rows.length > TABLE_PAGE_STEPS,
    pulsetable: layOutTables(arr.instruments.map((inst) => inst.pulsetable?.steps ?? [])).rows.length > TABLE_PAGE_STEPS,
    filtertable: layOutTables(arr.instruments.map((inst) => inst.filtertable?.steps ?? [])).rows.length > TABLE_PAGE_STEPS,
  };
  const routeSet = playsOtherFilter(arr) || arr.voices.some(({ events }) => events.some(({ bytes }) => setsRoute(bytes)));
  const lastingFilter = (routeSet || filterStepExtensions(arr.instruments.map((inst) => inst.filtertable)).route) && filterRelease(arr).release === "ft_release";
  const starts19 = filterStarts(arr.instruments.map((inst) => inst.filtertable));
  const holdSetValues = holdsFilterSteps(arr.instruments.map((inst) => inst.filtertable)) && arr.voices.some(({ events }) => events.some(({ bytes }) =>
    bytes[0] === SET_OPCODE && !!(filterMaskOf(bytes) & SET_VALUE_BITS)));
  const endCycles = arr.instruments.some((inst) => inst.tablesEnd) ? TABLE_END_CYCLES : 0;
  const pulseGoesOn = hasPulse && arr.instruments.some((inst) => inst.pulseGoesOn);
  const rows = arrangementRows([arr], hasPulse ? arr.instruments : []);
  let bursts = new Map<number, number>();
  let voicePeaks = 0;
  const peak = () => [...bursts.values()].reduce((max, cycles) => Math.max(max, cycles), 0);
  let voiceBursts: Map<number, number> | undefined;
  const add = (frame: number, cycles: number) => {
    bursts.set(frame, (bursts.get(frame) ?? 0) + cycles);
    voiceBursts?.set(frame, (voiceBursts.get(frame) ?? 0) + cycles);
  };
  // global_table: the step load and the four writes of gt_tick, at most 170 cycles (a loop back adds the reload).
  let regular = (arr.steadyWrites ? steadyWritesCycles(arr.chips?.length ?? 1, arr.writeGap) : 0) + (arr.globalTables ?? []).reduce((sum, { table }) => sum + 200 + (arr.samples && table.registers.includes(0x18) ? 60 : 0) + (table.packable ? PACKED_GLOBAL_TABLE_CYCLES : 0), 0) + (arr.globalTables && arr.chips!.length > 1 ? 240 * arr.chips!.length : 0) + (arr.startSteps ? 6 : 0) + 180 + (arr.softVolume ? 35 + 135 * (arr.chips?.length ?? 1) : 0) + (arr.samples ? 48 * (arr.chips?.length ?? 1) : 0); // entry, pointer/banking saves, play-once wrapper and return
  for (const chip of arr.chips ?? [{ filter: arr.filter, hasFilterTable: hasFilter }]) {
    regular += arr.chips ? 155 : 0; // base table lookup, 3-channel dispatch and unfiltered volume
    if (chip.filter.used || chip.hasFilterTable || !arr.chips) {
      regular += 180 + (arr.chips ? 80 : 0); // filter calculation and routing, load constants
      if (hasMod || !arr.chips) regular += arr.chips ? 160 : 60; // ramp and chip state copy
      if (hasSweep || !arr.chips) regular += arr.chips ? 165 : 85; // sweep and chip state copy
      if (chip.hasFilterTable) regular += 135; // ownership and winning chip's four filter writes
      if (("owner" in chip && chip.owner !== undefined) && chip.hasFilterTable) regular += 190; // owner offset sum, shift and clamp, ramp
      else if (chip.hasFilterTable && "hasOffset" in chip && (chip.hasFilterMod || chip.hasOffset)) regular += FILTER_OFFSET_CYCLES;
      if ("hasOffset" in chip && chip.hasOffset) regular += 80; // section offset added to the cutoff and the resonance override
    }
  }
  if (rows) regular += rowClockCycles(rows);
  for (const [slot, { events, notes, shared, loop: own }] of arr.voices.entries()) {
    const chip = arr.chips?.[Math.floor(slot / 3)];
    if (chip && !events.length && !(slot % 3 === 0 && chip.filter.used)) continue;
    // tracks: the voices loop on their own periods, so their bursts can meet on any call. Each voice
    // contributes its own worst burst instead of the bursts of one shared timeline.
    if (arr.perVoiceLoops) { voicePeaks += peak(); bursts = new Map(); }
    const priorRegular = regular;
    voiceBursts = costs ? new Map() : undefined;
    const loopTotal = arr.perVoiceLoops ? own!.total : arr.totalFrames;
    const used = [...new Set([...notes.flatMap((note) => note.sets ? noteInstruments(note) : [note.inst]), ...(shared ?? []).flatMap(({ carrier }) => carrier ?? [])].map((inst) => arr.instruments[inst]!))];
    if (hasShortStep) regular += 35 + Math.max(0, ...used.map((inst) => inst.shortStep ? inst.shortStep.cycles + 90 : 0));
    if (attackAtOnce) regular += 32;
    // per-call costs (spec cost table): register-unit vibrato, free slide, `note: hold` and the SET override.
    if (used.some((inst) => inst.vibRegQuarter)) regular += PLAYER16_CYCLES.regVibrato;
    if (used.some((inst) => inst.slideAdd !== undefined)) regular += PLAYER16_CYCLES.slideAdd;
    if (used.some((inst) => inst.wavetable?.some((step) => step.note === "hold"))) regular += PLAYER16_CYCLES.hold;
    // A SET control override is applied on every wavetable call and tested at every step change.
    if (hasWave && events.some(({ bytes }) => bytes[0] === SET_OPCODE && bytes[1]! & 4)) regular += PLAYER16_CYCLES.ctrlOverride;
    if (arr.tuning) regular += 135;
    if (arr.mirrors?.some(([source]) => source === slot)) regular += 150;
    if (used.some((inst) => inst.wavetable?.some((step) => step.hz !== undefined || step.reg !== undefined))) regular += 32;
    if (used.some((inst) => inst.wavetable?.some((step) => step.modulated))) regular += 24;
    if (used.some((inst) => inst.pulsetable?.steps.some((step) => step.cadence))) regular += 25;
    if (used.some((inst) => inst.pulsetable?.steps.some((step) => step.fraction))) regular += 15; // the fraction of the pulse width
    if (used.some((inst) => inst.pulsetable?.wrap)) regular += 14; // wrap branch of the pulse table tick
    if (used.some((inst) => inst.filtertable?.steps.some((step) => step.cadence))) regular += 25;
    // filter-table route and voice3_off: the step load and the $D417/$D418 merge (spec cost table).
    const filterSteps = filterStepExtensions(used.map((inst) => inst.filtertable));
    const routed = filterSteps.route || (routeSet && used.some((inst) => inst.filtertable));
    regular += (routed ? 32 + (lastingFilter && clearsARoute(arr) ? 10 : 0) : 0) + (filterSteps.voice3Off ? 28 : 0);
    if (starts19.delays) regular += FILTER_DELAY_CYCLES;
    if (starts19.continues && slot % 3 === 0) regular += PRESENT_FILTER_CYCLES;
    for (const { start, legato, inst } of notes) {
      const table = arr.instruments[inst]!.filtertable;
      // The note has the cost of a start already. A delayed one comes later, perhaps in the call of other notes.
      if (!legato && (table?.continue || table?.delay)) add((start + (table.delay ?? 0)) % loopTotal, (table.delay ? FILTER_START_CYCLES : 0) + (table.continue ? FILTER_CONTINUE_CYCLES : 0));
    }
    if (arr.samples) regular += 16;
    // The legacy player still runs its full register/effects path for all
    // three channels, even when their streams contain only waits.
    regular += arr.chips ? 220 : 280; // wait dispatch, register output and inactive effects
    if (hasWave) regular += used.some((inst) => inst.wavetable?.length) ? 100 : 20;
    if (used.some((inst) => inst.wavetable?.length && inst.tablesEnd?.wavetable)) regular += 25; // the mask of a row behind the release
    if (pulseAlternate) regular += 39;
    const sweeps = hasPulse && used.some((inst) => inst.pulsetable || inst.pulseGoesOn);
    if (hasPulse) regular += sweeps ? 145 : 25;
    if (rows) regular += (rows.pitch ? ROW_PAUSE_CYCLES.pitch : 0) + (rows.pulse && sweeps ? ROW_PAUSE_CYCLES.pulse : 0);
    if (hasFilter) regular += used.some((inst) => inst.filtertable) ? 190 : 25;
    if (holdSetValues && used.some((inst) => inst.filtertable)) regular += SET_HOLD_CYCLES;
    for (const [has, name] of [[hasWave, "wavetable"], [hasPulse, "pulsetable"], [hasFilter, "filtertable"]] as const) {
      if (has && pagedKinds[name]) regular += PAGED_TABLE_CYCLES;
      // The dictionary of a large wavetable kind can have pages of its own.
      if (has && name === "wavetable" && arr.compactColumns) regular += WAVE_DICTIONARY_CYCLES + (pagedKinds[name] ? PAGED_TABLE_CYCLES : 0);
    }
    if (used.some((inst) => inst.arp.length)) regular += 85;
    if (notes.some((note) => note.portamento || note.portamentoAdd || arr.instruments[note.inst]!.slideSpeed)) regular += 110;
    if (used.some((inst) => inst.vibRate)) regular += 390;
    // Vibrato fade: an 8x8 multiply of the triangle (117 cycles with page crossings) and the 16-bit level step (48).
    // A vibrato without a fade in the same score still tests the fade flag twice (16).
    if (used.some((inst) => inst.vibFade)) regular += 170;
    else if (hasFade && used.some((inst) => inst.vibRate)) regular += 16;
    if (used.some((inst) => inst.pwStep)) regular += 95;
    if (arr.streamCalls) regular += 110; // CALL and RET
    // LOOP dispatch, pointer reload and a second fetch on the same call.
    // Include commands scheduled at the stream end in the loop-target burst.
    const wrapFrame = (arr.perVoiceLoops ? own!.frame : arr.clock?.loopFrame) ?? 0;
    if (loop) add(wrapFrame, 149 + (slot % 3 === 0 && (!chip || chip.filter.used) ? 78 : 0));
    let currentInst = 0;
    for (const { frame: eventFrame, bytes: [op, ...args], foldsSlide } of events.filter(({ omitted }) => !omitted).sort((a, b) => a.frame - b.frame || a.order - b.order)) {
      const frame = loop && eventFrame === loopTotal ? wrapFrame : eventFrame;
      if (op! >= OP.INST && op! < OP.WAIT) {
        currentInst = op! - OP.INST;
        add(frame, 45);
      } else if (op === OP.INSTX) {
        currentInst = args[0]!;
        add(frame, 110); // command dispatch, operand fetch and store: 59 cycles more than INST, measured
      } else if (op === OP.INSTF) {
        currentInst = DIRECT_INSTRUMENTS + args[0]!;
        add(frame, INSTF_CYCLES + INSTF_COLUMN_CYCLES * INSTF_MAX_COLUMNS);
      } else if (op! < OP.INST || op === OP.LEGATO || op === OP.NOTEX) {
        const inst = stored[currentInst]!;
        let cycles = op === OP.LEGATO ? 110 : op === OP.NOTEX ? 239 : 169;
        if (op !== OP.LEGATO) {
          if (hasWave) cycles += 42;
          if (hasPulse) cycles += 47 + (pulseGoesOn ? PULSE_CONTINUE_CYCLES : 0);
          if (hasFilter) cycles += 160 + (lastingFilter ? LASTING_FILTER_CYCLES : 0);
          // Two 16x8 multiplications (four mul8 calls), plus both rounded
          // shifts. Allow the carry/sign branches and indexed page crossings.
          if (inst.vibRate) cycles += 655 + 33 * (inst.vibUp[1] + inst.vibDown[1]);
          if (inst.vibFade) cycles += 25; // arm the fade and clear its level
          if (inst.slideSemis) cycles += 580;
          if (arr.tuning && (inst.vibRate || inst.slideSemis)) cycles += 96;
        }
        if (args.length > (op === OP.LEGATO || op === OP.NOTEX ? 1 : 0)) cycles += 240; // portamento command and operands
        if (foldsSlide) cycles += PORT_FOLD_CYCLES;
        add(frame, cycles);
      } else if (op === OP.RESTART || op === OP.SAMPLE) {
        const stopChips = op === OP.SAMPLE ? arr.samples?.commands[args[0]!]?.stopChips?.length ?? 0 : 0;
        add(frame % loopTotal, 230 + 22 * stopChips + (op === OP.RESTART ? endCycles : 0));
      } else if (op === OP.FILTERMOD) {
        add(frame, 200);
      } else if (op === SAMPLER_OPCODE) {
        add(frame % loopTotal, samplerCommandCycles([op, ...args]));
      } else if (op === SET_OPCODE) {
        add(frame, setCycles([op, ...args]));
        if (args[0]! & 1) currentInst = args[1]!;
      } else if (op === OP.REGATEX) {
        add(frame, regatexCycles(args[2]!, args[3]!));
      } else if (op === OP.RELATE) {
        add(frame, regatexCycles(args[0]!, 0));
      } else if (op === OP.REGATE) {
        add(frame, REGATE_CYCLES);
      } else if (op === OP.GATEOFF || op === OP.HARDRESTART) {
        add(frame, 66 + (hasPulse ? 21 : 0) + (hasFilter ? 32 : 0) + (hasWave ? 7 : 0) + endCycles);
      } else if (op === PULSE_PAUSE_OPCODE) {
        add(frame, PULSE_PAUSE_CYCLES);
      } else {
        add(frame, 85); // SETSR or SETVOL
      }
    }
    if (costs && voiceBursts) {
      let voicePeak = 0;
      for (const cycles of voiceBursts.values()) voicePeak = Math.max(voicePeak, cycles);
      const tables = (["wavetable", "pulsetable", "filtertable"] as const).filter((name) => used.some((inst) => inst[name]));
      costs.push({ slot, cycles: regular - priorRegular + voicePeak, tables });
    }
  }
  const steady = regular + voicePeaks + peak();
  if (!arr.startSteps) return steady;
  // A start call replaces the normal call: the dispatch chain (lda, cmp, beq, jmp: 12 cycles per skipped step), bank and
  // sid_io save and restore, each write (immediate load and an indirect or absolute store, at most 11), the step counter and the self-modifying switch.
  const startCall = Math.max(...arr.startSteps.map((step, k) => 12 * k + 70 + 11 * step.length + 40));
  return Math.max(steady, startCall + 40);
}

// A single player body processes one 3-channel group at a time. Only the
// chip state crosses group boundaries. All SID writes use the same pointer.
function multiplexSids(
  code: string, chips: ChipArrangement[], hasFilterTable: boolean, stateBytes: number,
): string {
  const count = chips.length;
  const filtered = chips.some((c) => c.filter.used || c.hasFilterTable);
  const hasMod = chips.some((c) => c.hasFilterMod);
  const hasSweep = chips.some((c) => c.filter.stepFixed);
  const owners = chips.some((c) => c.owner !== undefined);
  const offsets = chips.some((c) => c.hasOffset);
  const filterState = [
    ...(hasSweep ? ["g_cutlo", "g_cuthi", "g_edir"] : []),
    ...(hasMod ? ["g_mofflo", "g_moffmd", "g_moffhi", "g_mstlo", "g_mstmd", "g_msthi", "g_mcntlo", "g_mcnthi"] : []),
    ...(hasFilterTable ? ["g_ftactive"] : []),
    ...(owners && hasFilterTable ? ["g_fthold"] : []),
    ...(hasFilterTable && code.includes("\nft_release:\n") ? ["g_ftalone"] : []),
    ...(offsets ? ["g_so0", "g_so1", "g_so2", "g_sres"] : []),
  ];
  const constants = ["fenv_init", "fenv_init+1", "fenv_init+2", "res_route", "fmode",
    ...(hasSweep ? ["fenv_step", "fenv_step+1", "fenv_min", "fenv_min+1", "fenv_max", "fenv_max+1"] : []),
  ];
  const loadChipFilter = [
    ...constants.map((name) => `  lda chip_${name.replace("+", "_")},x\n  sta ${name}`),
    ...(hasSweep ? [] : ["  lda fenv_init\n  sta g_cutlo\n  lda fenv_init+1\n  sta g_cuthi"]),
    ...filterState.map((name) => `  lda chip_${name},x\n  sta ${name}`),
  ].join("\n");
  const bankSave = filterState.map((name) => `  lda ${name}\n  sta chip_${name},x`).join("\n");
  const rangeStart = (label: string) => `  ldx chip_last\n${label}:`;
  const rangeEnd = (label: string) => `  cpx chip_first\n  beq ${label}_done\n  dex\n  jmp ${label}\n${label}_done:`;

  if (owners && hasFilterTable) code = ownerFilterCode(code, hasMod, offsets, chips.some((chip) => chip.owner === undefined && (chip.playsFilterTable ?? chip.hasFilterTable)));
  // Descending across the active chip's three slots, with channel bit masks
  // repeated in vbit. Filter ownership can only refer to voices in this group.
  code = code.replace("  ldx #2\ngl_route:", rangeStart("gl_route"))
    .replace("  dex\n  bpl gl_route", rangeEnd("gl_route"))
    .replace("  ldx #2\nft_voice:", rangeStart("ft_voice"))
    .replace("  dex\n  bpl ft_voice", rangeEnd("ft_voice"))
    .replace("  ldy #2\nft_mark_newer:", "  ldy chip_last\nft_mark_newer:")
    .replace("  dey\n  bpl ft_mark_newer", "  cpy chip_first\n  beq ft_mark_done\n  dey\n  bpl ft_mark_newer\nft_mark_done:")
    .replace("  ldy #2\nset_ft_newer:", "  ldy chip_last\nset_ft_newer:")
    .replace("  dey\n  bpl set_ft_newer", "  cpy chip_first\n  beq set_ft_newest\n  dey\n  bpl set_ft_newer\nset_ft_newest:");
  // A score whose owners are the only chips with tables has no newest-voice routine to change.
  const newest = !owners || code.includes("\nft_shared:\n");
  if (hasFilterTable && (hasMod || offsets) && newest) code = addFilterOffsets(code, hasMod, offsets, owners);
  if (owners) {
    // Static routing: an owner chip writes its route bits from a constant instead of the sounding instruments.
    code = code.replace("  lda #0\n  sta tmp\n  ldx chip_last\ngl_route:", `  ldy chip_index
  lda chip_owner,y
  cmp #$FF
  beq gl_route_dyn
  lda chip_route,y
  sta tmp
  jmp gl_route_set
gl_route_dyn:
  lda #0
  sta tmp
  ldx chip_last
gl_route:`).replace("  lda tmp\n  ora res_route\n  sta $D417", `gl_route_set:
${offsets ? `  lda g_sres
  beq gl_res_table
  sec
  sbc #1
  asl
  asl
  asl
  asl
  ora tmp
  jmp gl_res_set
gl_res_table:
` : ""}  lda tmp
  ora res_route
gl_res_set:
  sta $D417`);
  }
  if (offsets) {
    code = code.replace("  sta t_xx\n  bmi gl_low", `  sta t_xx
  clc
  lda t_lo
  adc g_so0
  sta t_lo
  lda t_hi
  adc g_so1
  sta t_hi
  lda t_xx
  adc g_so2
  sta t_xx
  bmi gl_low`);
  }
  if (hasMod) {
    code = code.replace("  sta g_edir\n  rts\n\nv_save:", `  sta g_edir
  lda #0
  sta g_mofflo
  sta g_moffmd
  sta g_moffhi
  sta g_mcntlo
  sta g_mcnthi
  rts

v_save:`);
  } else {
    code = code.replace(/c_fmod:\n[\s\S]*?(?=c_loop:)/, "c_fmod:\n  jmp v_read\n")
      .replace(/  ; filter ramp from filter_mod[\s\S]*?(?=gl_env:)/, "")
      .replace("  adc g_mofflo\n", "").replace("  adc g_moffmd\n", "").replace("  adc g_moffhi\n", "");
  }
  if (!hasSweep) code = code.replace(/gl_env:\n[\s\S]*?(?=gl_done:\n)/, "gl_env:\n");
  if (!filtered) code = code.replace(/globals:\n[\s\S]*?(?=gl_done:\n)/, "globals:\n");

  // Add a constant register offset to the SID base through Y. Voice writes
  // already have the channel offset in Y and follow the sequence below.
  code = code.replace(
    /  ldy voff,x\n[\s\S]*?  sta \$D404,y/,
    `  ldy voff,x
  lda f_lo
  sta (sid_io),y
  iny
  lda f_hi
  sta (sid_io),y
  iny
  lda v_pwlo,x
  sta (sid_io),y
  iny
  lda v_pwhi,x
  sta (sid_io),y
  iny
  iny
  lda v_ad,x
  sta (sid_io),y
  iny
  lda v_sr,x
  sta (sid_io),y
  dey
  dey
  lda v_ctrl,x
  sta (sid_io),y`,
  );
  code = code.replace(/  sta \$D4(1[5-8])\n/g, (_, offset) => `  ldy #$${offset}\n  sta (sid_io),y\n`);

  // Clear every state byte, including when the arrays cross a page.
  const clear = Array.from({ length: Math.ceil(stateBytes / 256) }, (_, page) =>
    `  sta vars+${Math.min(page * 256, Math.max(0, stateBytes - 256))},x`).join("\n");
  code = code.replace(/ini_state:\n[\s\S]*?(?=ini_voice:\n)/, `ini_state:
  ldx #0
ini_chips:
  jsr chip_base
  lda #0
  ldy #$18
ini_sid:
  sta (sid_io),y
  dey
  bpl ini_sid
  lda chip_volume,x
  ldy #$18
  sta (sid_io),y
  inx
  cpx #${count}
  bne ini_chips
  lda #0
  ldx #${Math.min(256, stateBytes) - 1}
ini_vars:
${clear}
  dex
  cpx #$FF
  bne ini_vars
  ldx #${count * 3 - 1}
`);
  code = code.replace("  lda #15\n  sta g_vol\n  jsr env_reset\n", `
  ldx #${count - 1}
ini_filters:
  lda chip_volume,x
  sta chip_g_vol,x
  lda #0
${filterState.filter((name) => !["g_cutlo", "g_cuthi", "g_edir"].includes(name)).map((name) => `  sta chip_${name},x`).join("\n")}
${hasSweep ? ["g_cutlo", "g_cuthi", "g_edir"].map((name, i) =>
    `  lda chip_${constants[i]!.replace("+", "_")},x\n  sta chip_${name},x`).join("\n") : ""}
  dex
  bpl ini_filters
`);
  code = code.replace("  cpx #0\n  bne c_loop_x\n  jsr env_reset",
    filtered ? "  cpx chip_first\n  bne c_loop_x\n  jsr env_reset" : "");

  code = code.replace("  lda ptr+1\n  pha\n  ldx #0\n  jsr voice\n  ldx #1\n  jsr voice\n  ldx #2\n  jsr voice\n  jsr globals",
    `  lda ptr+1
  pha
  lda sid_io
  pha
  lda sid_io+1
  pha
  ldx #0
play_chip:
  stx chip_index
  jsr chip_base
  lda chip_g_vol,x
  sta g_vol
${filtered ? `  lda chip_has_filter,x
  bne play_chip_filter
  jmp play_chip_ready
play_chip_filter:
${loadChipFilter}
play_chip_ready:` : ""}
  lda chip_first_slot,x
  sta chip_first
  clc
  adc #2
  sta chip_last
  ldx chip_first
play_channel:
  lda voice_live,x
  beq play_channel_next
  jsr voice
play_channel_next:
  cpx chip_last
  beq play_chip_mix
  inx
  bne play_channel
play_chip_mix:
  ldx chip_index
${filtered ? `  lda chip_has_filter,x
  beq play_chip_volume
  jsr globals
  ldx chip_index
${bankSave}
  jmp play_chip_next
play_chip_volume:` : ""}
  lda g_vol
  ldy #$18
  sta (sid_io),y
play_chip_next:
  lda g_vol
  sta chip_g_vol,x
  inx
  cpx #${count}
  beq play_chips_done
  jmp play_chip
play_chips_done:
  pla
  sta sid_io+1
  pla
  sta sid_io`);

  // Preserve the caller's indirect pointer during init and play-once cleanup, too.
  code = code.replace("  tax\n  lda $01\n  pha", `  tax
  lda sid_io
  pha
  lda sid_io+1
  pha
  lda $01
  pha`);
  code = code.replace("  pla\n  sta $01\n  rts\n\nplay:", `  pla
  sta $01
  pla
  sta sid_io+1
  pla
  sta sid_io
  rts

play:`);
  code = code.replace(/  lda #0\n  sta \$D404\n[\s\S]*?(?=  lda \$0314)/, `  lda sid_io
  pha
  lda sid_io+1
  pha
  ldx #0
finish_chip:
  jsr chip_base
  lda #0
  ldy #4
  sta (sid_io),y
  ldy #11
  sta (sid_io),y
  ldy #18
  sta (sid_io),y
  ldy #23
  sta (sid_io),y
  iny
  sta (sid_io),y
  inx
  cpx #${count}
  bne finish_chip
  pla
  sta sid_io+1
  pla
  sta sid_io
`);
  return code + `
chip_base:
  lda chip_address_lo,x
  sta sid_io
  lda chip_address_hi,x
  sta sid_io+1
  rts
chip_index: .res 1
chip_first: .res 1
chip_last: .res 1
chip_g_vol: .res ${count}
${filterState.map((name) => `chip_${name}: .res ${count}`).join("\n")}
`;
}

/**
 * `ft_offset` puts the cutoff of the table of voice X, plus the filter_mod offset and the section offset, into t_lo and
 * t_hi. `ft_ramp` moves the filter_mod offset on by one call.
 */
function filterOffsetCode(hasMod: boolean, offsets: boolean): { offset: string; ramp: string } {
  const sum = [0, 1, 2].map((i) => {
    const reg = ["t_lo", "t_hi", "t_xx"][i]!;
    const mod = ["g_mofflo", "g_moffmd", "g_moffhi"][i]!;
    const so = offsets ? `g_so${i}` : "";
    if (!hasMod && !so) return `  lda #0\n  sta ${reg}`;
    return (i === 0 ? "  clc\n" : "") + `  lda ${hasMod ? mod : so}\n${hasMod && so ? `  adc ${so}\n` : ""}  sta ${reg}`;
  }).join("\n");
  const ramp = hasMod ? `ft_ramp:
  lda g_mcntlo
  ora g_mcnthi
  beq ft_ramp_done
  clc
  lda g_mofflo
  adc g_mstlo
  sta g_mofflo
  lda g_moffmd
  adc g_mstmd
  sta g_moffmd
  lda g_moffhi
  adc g_msthi
  sta g_moffhi
  lda g_mcntlo
  bne ft_ramp_dec
  dec g_mcnthi
ft_ramp_dec:
  dec g_mcntlo
ft_ramp_done:
  rts
` : "";
  const offset = `; t = clamp(v_cut + ((filter_mod offset + section offset) >> 5), 0, 2047)
ft_offset:
${sum}
  ldy #5
ft_off_shift:
  lda t_xx
  cmp #$80
  ror t_xx
  ror t_hi
  ror t_lo
  dey
  bne ft_off_shift
  clc
  lda t_lo
  adc v_cutlo,x
  sta t_lo
  lda t_hi
  adc v_cuthi,x
  sta t_hi
  bmi ft_off_neg
  cmp #8
  bcc ft_off_done
  lda #$FF
  sta t_lo
  lda #7
  sta t_hi
  rts
ft_off_neg:
  lda #0
  sta t_lo
  sta t_hi
ft_off_done:
  rts
`;
  return { offset, ramp };
}

/**
 * Adds the filter_mod and section offsets to what the newest-voice filter routine writes, and moves the filter_mod ramp
 * on in the calls in which a filter table drives the filter.
 */
function addFilterOffsets(code: string, hasMod: boolean, offsets: boolean, shared: boolean): string {
  const patch = (find: string, replace: string): void => {
    if (!code.includes(find)) throw new Error("SIDSOURCE player code changed: the filter offset patch point was not found");
    code = code.replace(find, () => replace);
  };
  patch("  lda v_cutlo,x\n  and #7\n  sta $D415\n  lda v_cutlo,x\n  sta t_lo\n  lda v_cuthi,x\n",
    "  jsr ft_offset\n  lda t_lo\n  and #7\n  sta $D415\n  lda t_hi\n");
  // A section resonance replaces that of the table.
  if (offsets) {
    patch("  ora g_ftactive\n  sta $D417\n",
      "  ora g_ftactive\n  ldy g_sres\n  beq ft_res_own\n  and #$0F\n  ora ft_res_section-1,y\nft_res_own:\n  sta $D417\n");
    code += `\nft_res_section: .byte ${Array.from({ length: 16 }, (_, r) => r * 16).join(", ")}\n`;
  }
  if (hasMod) patch("ft_voice_done:\n  rts\n", "ft_voice_done:\n  jmp ft_ramp\n");
  // With an owner the two routines are there already.
  if (!shared) {
    const { offset, ramp } = filterOffsetCode(hasMod, offsets);
    code += `\n${offset}${ramp}`;
  }
  return code;
}

/**
 * filter.owner: only the owner's table runs, and while the owner is silent the filter keeps the last table
 * value. The section offset (g_so, cutoff x 32) and the filter_mod offset are added to the table value.
 */
function ownerFilterCode(code: string, hasMod: boolean, offsets: boolean, unownedTables: boolean): string {
  const { offset, ramp } = filterOffsetCode(hasMod, offsets);
  // Only a score with a filter table on a chip without an owner needs the shared routine; other scores keep their bytes.
  // A chip without filter.owner (for example the SID of a unison or echo follower) keeps the newest-voice routine.
  const sharedGuard = unownedTables ? [
    "  cpx #$FF", "  bne ft_owned", "  lda g_ftactive", "  bne ft_shared_go", "  jmp gl_regular", "ft_shared_go:", "  jmp ft_shared", "ft_owned:",
  ].map((line) => `${line}\n`).join("") : "";
  const owner = `ft_globals:
  ldy chip_index
  ldx chip_owner,y
${sharedGuard}  lda vbit,x
  and g_ftactive
  beq ft_hold
  jsr ft_tick
ft_hold:
  jsr ft_offset
  lda t_lo
  and #7
  sta $D415
  lda t_hi
  lsr
  ror t_lo
  lsr
  ror t_lo
  lsr
  ror t_lo
  lda t_lo
  sta $D416
  ldy chip_index
${offsets ? `  lda g_sres
  beq ft_res_table
  sec
  sbc #1
  asl
  asl
  asl
  asl
  jmp ft_res_set
ft_res_table:
` : ""}  lda v_ftres,x
ft_res_set:
  ora chip_route,y
  sta $D417
  lda v_fttype,x
  ora g_vol
  sta $D418
${hasMod ? "  jmp ft_ramp" : "  rts"}
${offset}${ramp}`;
  const next = /ft_globals:\n[\s\S]*?ft_next_voice:\n  dex\n  bpl ft_voice\n  rts\n/;
  if (!next.test(code)) throw new Error("SIDSOURCE player code changed: the filter owner patch point was not found");
  return code.replace(next, (match) => owner + (unownedTables ? match.replace("ft_globals:", "ft_shared:") : "")).replace("  lda i_ftlen,y\n  beq ft_stop\n", "  lda i_ftlen,y\n  beq ft_stop\n  lda #1\n  sta g_fthold\n")
    .replace("globals:\n  lda g_ftactive\n  beq gl_regular", "globals:\n  lda g_fthold\n  beq gl_regular");
}

/** Writes a centred voice's registers to its mirror channel straight after its own, with the same values. */
function addCenterMirrors(code: string, arr: Arrangement): string {
  const anchor = "  dey\n  dey\n  lda v_ctrl,x\n  sta (sid_io),y";
  if (!code.includes(anchor)) throw new Error("SIDSOURCE player code changed: the centre mirror patch point was not found");
  const slotCount = arr.voices.length;
  const base = (slot: number) => arr.chips![Math.floor(slot / 3)]!.address + (slot % 3) * 7;
  const lo = Array(slotCount).fill(0);
  const hi = Array(slotCount).fill(0);
  for (const [source, mirror] of arr.mirrors!) {
    const address = arr.chips![Math.floor(mirror / 3)]!.address;
    lo[source] = address & 255;
    hi[source] = address >> 8;
  }
  return code.replace(anchor, `${anchor}
  lda mirror_hi,x
  beq vr_no_mirror
  jsr vr_mirror
vr_no_mirror:`) + `
vr_mirror:
  lda sid_io
  pha
  lda sid_io+1
  pha
  lda mirror_lo,x
  sta sid_io
  lda mirror_hi,x
  sta sid_io+1
  ldy voff,x
  lda f_lo
  sta (sid_io),y
  iny
  lda f_hi
  sta (sid_io),y
  iny
  lda v_pwlo,x
  sta (sid_io),y
  iny
  lda v_pwhi,x
  sta (sid_io),y
  iny
  iny
  lda v_ad,x
  sta (sid_io),y
  iny
  lda v_sr,x
  sta (sid_io),y
  dey
  dey
  lda v_ctrl,x
  sta (sid_io),y
  pla
  sta sid_io+1
  pla
  sta sid_io
  rts
mirror_lo: .byte ${lo.join(", ")}
mirror_hi: .byte ${hi.join(", ")}
`;
}

/** Keep the restart ADSR until GATE changes, on both ordinary and mirrored voices. */
function gateBeforeEnvelope(code: string): string {
  // reSID envelope.cc writeCONTROL_REG/writeSUSTAIN_RELEASE and envelope.h clock:
  // writing the new release rate while GATE is low can let the rate counter
  // run past attack 0's match. GATE must rise while the restart rates are
  // still in place. At GATE off the new release rate takes effect afterwards.
  return code.split(`  iny
  iny
  lda v_ad,x
  sta (sid_io),y
  iny
  lda v_sr,x
  sta (sid_io),y
  dey
  dey
  lda v_ctrl,x
  sta (sid_io),y`).join(`  iny
  lda v_ctrl,x
  sta (sid_io),y
  iny
  lda v_ad,x
  sta (sid_io),y
  iny
  lda v_sr,x
  sta (sid_io),y`);
}

/** Write the new attack period while release is still fast. Set GATE before the new release period is visible. */
function gateBetweenEnvelope(code: string): string {
  const normal = `  iny
  iny
  lda v_ad,x
  sta (sid_io),y
  iny
  lda v_sr,x
  sta (sid_io),y
  dey
  dey
  lda v_ctrl,x
  sta (sid_io),y`;
  const anchor = `${normal}\n\nvr_after_write:`;
  if (code.split(anchor).length !== 2) throw new Error("SIDSource attack-start write location changed");
  return code.replace(anchor, `  ldy v_inst,x
  lda i_attack_start,y
  ldy voff,x
  iny
  iny
  iny
  cmp #0
  beq attack_start_normal
  iny
  iny
  lda v_ad,x
  sta (sid_io),y
  dey
  lda v_ctrl,x
  sta (sid_io),y
  iny
  iny
  lda v_sr,x
  sta (sid_io),y
  jmp vr_after_write
attack_start_normal:
${normal}

vr_after_write:`);
}

function stockPlayerBudget(system: SystemMode, speed: number): number {
  // Allow for VIC badlines and the host IRQ. Speed increases the call rate.
  return Math.floor((CYCLES_PER_FRAME[system] - 1_100) / speed) - 500;
}

/** PAL standalone playback. Keep the CIA fallback when the PRG is started on NTSC. */
function addRasterInstall(code: string, line: number): string {
  let patched = code.replace("det_pal:\n  lda cia_lo,x", `det_pal:
  stx raster_clock
  lda cia_lo,x`).replace("  lda #>irq\n  sta $0315\n  cli", `  lda #>irq
  sta $0315
  lda raster_clock
  bne raster_installed
  lda #1
  sta $DC0D
  lda $DC0D
  lda $D011
  and #$7F
  ora #${line & 0x100 ? "$80" : "0"}
  sta $D011
  lda #${line & 255}
  sta $D012
  lda #1
  sta $D019
  sta $D01A
raster_installed:
  cli`).replace("irq:\n  jsr play\n  jmp $EA31", `irq:
  lda raster_clock
  bne raster_play
  lda $D019
  and #1
  beq raster_kernal
  sta $D019
raster_play:
  jsr play
raster_kernal:
  jmp $EA31
raster_clock: .res 1`);
  if (patched.includes("finish_song:\n")) {
    const anchor = "  sta $DC05\nfinish_done:";
    if (!patched.includes(anchor)) throw new Error("SIDSOURCE player code changed: raster IRQ cleanup point was not found");
    patched = patched.replace(anchor, `  sta $DC05
  lda raster_clock
  bne finish_done
  lda $D01A
  and #$FE
  sta $D01A
  lda #1
  sta $D019
  lda $DC0D
  lda #$81
  sta $DC0D
finish_done:`);
  }
  return patched;
}

function addTurboInit(code: string, speed: number, turboOnly: number, measured = false): string {
  // hardware.md, Turbo Control: one register write survives the post-start
  // 1 MHz hold. Count CIA IRQs for the video standard measured in do_install.
  const hold = (system: SystemMode) => (measured ? Math.floor : Math.ceil)(4.25 * sidSourceFrameRate(system) * speed);
  return code.replace("det_pal:\n  lda cia_lo,x", `det_pal:
  lda #0
  sta turbo_wait
  sta turbo_wait+1
  lda $D031
  cmp #$FF
  bne turbo_enable
  lda turbo_required,x
  beq turbo_ready
  ; Keep BASIC responsive when the selected score exceeds the stock budget.
  cli
  rts
turbo_enable:
  lda #$8F
  sta $D031
  lda turbo_hold_lo,x
  sta turbo_wait
  lda turbo_hold_hi,x
  sta turbo_wait+1
turbo_ready:
  lda cia_lo,x`).replace("irq:\n  jsr play\n  jmp $EA31", `irq:
  lda turbo_wait
  ora turbo_wait+1
  beq turbo_play
  lda turbo_wait
  bne turbo_dec
  dec turbo_wait+1
turbo_dec:
  dec turbo_wait
  jmp $EA31
turbo_play:
  jsr play
  jmp $EA31
turbo_wait: .res 2
turbo_hold_lo: .byte <${hold("PAL")}, <${hold("NTSC")}
turbo_hold_hi: .byte >${hold("PAL")}, >${hold("NTSC")}
turbo_required: .byte ${turboOnly & 1}, ${turboOnly >> 1}`);
}

/** The actual level per chip. g_vol remains the musical target. */
function addSoftVolume(code: string, count: number, speed: number, loop: boolean, speedFromSong = false, resetParity = false): string {
  // The chip starts silent and ramps to its configured volume (one step per call);
  // every later change slews one step per two video frames.
  code = code.replace("  lda chip_volume,x\n  ldy #$18\n  sta (sid_io),y\n", "")
    .replace("  sta chip_g_vol,x\n  lda #0\n", `  sta chip_g_vol,x
  lda #0
  sta soft_level,x
  sta soft_mode,x
  sta soft_phase
${resetParity ? "  sta soft_odd\n" : ""}  sta soft_last,x
  lda #1
  sta soft_boot,x
  lda #0
${loop ? "" : "  sta soft_end_state\n"}`)
    .replace(/  ldy #\$18\n  sta \(sid_io\),y/g, "  jsr soft_write")
    .replace("  lda ptr\n  pha", "  jsr soft_clock\n  lda ptr\n  pha");
  const shared = `
soft_clock:
  lda soft_phase
  beq soft_pulse
  dec soft_phase
  lda #0
  sta soft_step
  sta soft_slow
  rts
soft_pulse:
  lda ${speedFromSong ? "soft_div" : `#${speed - 1}`}
  sta soft_phase
  lda #1
  sta soft_step
  lda soft_odd
  eor #1
  sta soft_odd
  sta soft_slow
  rts
soft_mix:
  stx soft_saved_x
  ldx chip_index
  pha
  and #15
  sta soft_target
  cmp soft_level,x
  bne soft_mix_move
  lda #0
  sta soft_boot,x
  jmp soft_mix_out
soft_mix_move:
  lda soft_boot,x
  bne soft_mix_fast
  lda soft_slow
  jmp soft_mix_gate
soft_mix_fast:
  lda soft_step
soft_mix_gate:
  beq soft_mix_out
  lda soft_level,x
  cmp soft_target
  bcs soft_mix_down
  inc soft_level,x
  jmp soft_mix_out
soft_mix_down:
  dec soft_level,x
soft_mix_out:
  pla
  and #$F0
  sta soft_mode,x
  ora soft_level,x
  ldx soft_saved_x
  rts
; Writes $D418 only when the value changed; every volume step is a DC click on the SID.
soft_write:
  jsr soft_mix
  stx soft_wx
  ldx chip_index
  cmp soft_last,x
  beq soft_write_skip
  sta soft_last,x
  ldy #$18
  sta (sid_io),y
soft_write_skip:
  ldx soft_wx
  ldy #$18
  rts
soft_wx: .res 1
soft_boot: .res ${count}
soft_slow: .res 1
soft_odd: .res 1
soft_target: .res 1
soft_last: .res ${count}
soft_level: .res ${count}
soft_mode: .res ${count}
soft_phase: .res 1
soft_step: .res 1
soft_saved_x: .res 1
`;
  if (loop) return code + shared;
  code = code.replace("  bne play_once_running\n  rts", "  bne play_once_running\n  jmp soft_end")
    .replace("  beq finish_song\n  jmp play_tick", "  bne play_once_tick\n  jmp soft_end\nplay_once_tick:\n  jmp play_tick");
  return code + shared + `
soft_end:
  lda soft_end_state
  cmp #2
  bne soft_end_banked
  rts
soft_end_banked:
  lda $01
  pha
  lda #$36
  sta $01
  lda sid_io
  pha
  lda sid_io+1
  pha
  lda soft_end_state
  bne soft_fade
soft_release:
  lda #1
  sta soft_end_state
  lda #0
  sta soft_phase
  ldx #0
soft_release_chip:
  stx chip_index
  jsr chip_base
  lda chip_first_slot,x
  tax
  ldy #4
  lda v_ctrl,x
  and #$FE
  sta (sid_io),y
  inx
  ldy #11
  lda v_ctrl,x
  and #$FE
  sta (sid_io),y
  inx
  ldy #18
  lda v_ctrl,x
  and #$FE
  sta (sid_io),y
  ldx chip_index
  inx
  cpx #${count}
  bne soft_release_chip
soft_fade:
  jsr soft_clock
  lda soft_step
  beq soft_end_return
  lda #0
  sta soft_audible
  ldx #0
soft_fade_chip:
  lda soft_level,x
  beq soft_fade_next
  jsr chip_base
  dec soft_level,x
  lda soft_level,x
  ora soft_audible
  sta soft_audible
  lda soft_level,x
  ora soft_mode,x
  ldy #$18
  sta (sid_io),y
soft_fade_next:
  inx
  cpx #${count}
  bne soft_fade_chip
  lda soft_audible
  bne soft_end_return
  lda #2
  sta soft_end_state
soft_end_return:
  pla
  sta sid_io+1
  pla
  sta sid_io
  pla
  sta $01
  lda soft_end_state
  cmp #2
  bne soft_end_done
  jmp finish_song
soft_end_done:
  rts
soft_end_state: .res 1
soft_audible: .res 1
`;
}

/** Count stock instructions across a raster line. The stock loop needs 11
 * cycles per iteration, including the taken branch. Ten reads (including
 * the terminating read) are conservatively above 1.5 MHz on PAL and NTSC. */
function measureTurboStartup(code: string): string {
  return code.replace("  beq turbo_play\n  lda turbo_wait", `  beq turbo_play
  jsr turbo_probe
  bcs turbo_measured
  lda turbo_wait`)
    .replace("  dec turbo_wait\n  jmp $EA31\nturbo_play:", `  dec turbo_wait
  lda turbo_wait
  ora turbo_wait+1
  beq turbo_play
  jmp $EA31
turbo_measured:
  lda #0
  sta turbo_wait
  sta turbo_wait+1
turbo_play:`) + `
turbo_probe:
  lda $D012
  ldx #2
  ldy #0
turbo_sync_line:
  cmp $D012
  bne turbo_new_line
  dey
  bne turbo_sync_line
  dex
  bne turbo_sync_line
  clc
  rts
turbo_new_line:
  lda $D012
  ldx #0
turbo_count_line:
  inx
  beq turbo_count_overflow
  cmp $D012
  beq turbo_count_line
  cpx #10
  rts
turbo_count_overflow:
  sec
  rts
`;
}

/** Removes the code of the per-voice effects that no instrument uses. */
function omitUnusedVoiceEffects(code: string, insts: Instrument[], hasPortamento: boolean): string {
  const arpeggio = insts.some((inst) => inst.arp.length);
  const slide = insts.some((inst) => inst.slideSpeed);
  const vibrato = insts.some((inst) => inst.vibRate);
  const pulseSweep = insts.some((inst) => inst.pwStep);

  if (!arpeggio) {
    code = code.replace(/v_regs:\n[\s\S]*?vr_noarp:\n/, "v_regs:\n")
      .replace("  lda i_arpspd,y\n  sta v_arpcnt,x\n", "")
      .replace("  sta v_arppos,x\n", "")
      .replace(/  lda i_arplen,y\n[\s\S]*?(?=va_slide:\n)/, "");
  }
  if (!slide) {
    code = code.replace(/vn_slide:\n[\s\S]*?(?=; ---- per-frame register output ----)/, "vn_slide:\n  jmp v_read\n\n")
      .replace(/mul16:\n[\s\S]*?(?=; ---- filter, routing and volume ----)/, "");
  }
  if (!slide && !hasPortamento) {
    code = code.replace("  lda i_slspd,y\n  sta v_scnt,x\n", "")
      .replace(/  ; slide: the remaining offset[\s\S]*?(?=vr_vib:\n)/, "")
      .replace(/va_slide:\n[\s\S]*?(?=va_vib:\n)/, "va_slide:\n");
  }
  if (!vibrato) {
    code = code.replace(/  lda i_vibdel,y\n  sta v_vibdel,x\n/, "")
      .replace(/  sta v_vibph,x\n[\s\S]*?(?=vn_slide:\n)/, "")
      .replace(/vr_vib:\n[\s\S]*?(?=vr_write:\n)/, "vr_vib:\n")
      .replace(/va_vib:\n[\s\S]*?(?=va_pw:\n)/, "va_vib:\n")
      .replace(/shr_p:\n[\s\S]*?(?=; ---- 8x8 multiply:)/, "")
      .replace(/mul:\n[\s\S]*?(?=; ---- 16x16 multiply:)/, "");
  }
  if (!pulseSweep) {
    code = code.replace("  sta v_pwdir,x\n", "").replace(/va_pw:\n[\s\S]*?(?=va_done:\n)/, "va_pw:\n");
  }
  if (!slide && !vibrato) code = code.replace(/mul8:\n[\s\S]*?(?=; ---- filter, routing and volume ----)/, "");
  return code;
}

/**
 * vibrato fade. A note start clears the 16-bit fade level and arms it when the instrument has a fade
 * step. While armed, the triangle factor (0..126) is scaled by the level's high byte / 256 with one 8x8 multiply.
 * The level advances with the vibrato phase, so it starts after the delay; its overflow disarms the fade and the
 * vibrato plays at full depth. The template without a fade is left untouched, so other scores keep their bytes.
 */
function addVibratoFade(code: string): string {
  const replace = (from: string, to: string) => {
    if (!code.includes(from)) throw new Error(`vibrato fade: player template changed near ${JSON.stringify(from.slice(0, 40))}`);
    code = code.replace(from, to);
  };
  replace("  lda i_vibdel,y\n  sta v_vibdel,x\n", `  lda i_vibdel,y
  sta v_vibdel,x
  lda i_vfslo,y
  ora i_vfshi,y
  sta v_vfon,x
`);
  replace("  sta v_vibph,x\n  sta v_vuplo,x\n", "  sta v_vibph,x\n  sta v_vfl,x\n  sta v_vfh,x\n  sta v_vuplo,x\n");
  replace("vr_tri:\n  asl\n  sta m_fac\n", `vr_tri:
  asl
  ldy v_vfon,x
  beq vr_vf_full
  sta ma
  lda v_vfh,x
  sta mb
  jsr mul8
  lda r_hi
vr_vf_full:
  sta m_fac
`);
  replace("  adc i_vibrate,y\n  sta v_vibph,x\n", `  adc i_vibrate,y
  sta v_vibph,x
  lda v_vfon,x
  beq va_vf_done
  clc
  lda v_vfl,x
  adc i_vfslo,y
  sta v_vfl,x
  lda v_vfh,x
  adc i_vfshi,y
  sta v_vfh,x
  bcc va_vf_done
  lda #0
  sta v_vfon,x
va_vf_done:
`);
  return code;
}

/** Bit of the control operand of OP.RESTART: drop the waveform bits during the restart. */
const RESTART_SILENT = 0x80;
/** Bit of the same operand: its high four bits are the waveform during the restart. */
const RESTART_WAVE = 0x01;

/** The parts of a waveform name and their bits in the control register, in the order of the name. */
const WAVE_PARTS = [["noise", 0x80], ["tri", 0x10], ["saw", 0x20], ["pulse", 0x40]] as const;

/** The waveform bits of the control register for a name such as `noise+saw`. */
function restartWave(name: string): number {
  return name.split("+").reduce((bits, part) => bits | (WAVE_PARTS.find(([known]) => known === part)?.[1] ?? 0), 0);
}

/** The name for waveform bits, as `hard_restart.wave` takes it. */
export function restartWaveName(bits: number): string {
  return WAVE_PARTS.filter(([, bit]) => bits & bit).map(([name]) => name).join("+");
}

/** Whether a voice can play a filter table that is not that of its instrument: one that a `set` on a new note or a rest starts, or the one before a table with `delay`. `continue` keeps the routes of each table. */
function playsOtherFilter(arr: Pick<Arrangement, "voices" | "instruments">): boolean {
  const { continues, delays } = filterStarts(arr.instruments.map((inst) => inst.filtertable));
  return continues || delays || arr.voices.some(({ events }) => events.some(({ bytes }) => startsCarrier(bytes)));
}

/**
 * What a release and a hard restart do to the filter table of their voice. The filter belongs to the SID, so it goes on
 * through a restart, and after a release unless a sounding voice or a filter_env takes it over. With `filter.owner` the
 * filter holds its value while the owner is silent, so that table stops in both cases.
 */
interface FilterRelease { release: "ft_stop" | "ft_release"; restart?: "ft_stop" | "ft_restart"; code: string }

function filterRelease(arr: Pick<Arrangement, "filter" | "chips" | "voices" | "instruments">): FilterRelease {
  const chips = arr.chips ?? [];
  const owned = chips.some((chip) => chip.owner !== undefined);
  if (owned && !playsOtherFilter(arr) && !chips.some((chip) => chip.owner === undefined && (chip.playsFilterTable ?? chip.hasFilterTable))) return { release: "ft_stop", restart: "ft_stop", code: "" };
  const owner = owned ? "  ldy chip_index\n  lda chip_owner,y\n  cmp #$FF\n  bne ft_stop\n" : "";
  const envelope = [arr.filter, ...chips.map(({ filter }) => filter)].some(({ used }) => used) ? "  lda fmode\n  bne ft_stop\n" : "";
  return {
    release: "ft_release", ...(owned ? { restart: "ft_restart" as const } : {}),
    code: `${owned ? `ft_restart:\n${owner}  rts\n` : ""}
; Back to filter_env, or to a sounding voice whose table started before. Without them the table goes on until the next one starts.
ft_release:
${owner}${envelope}  lda vbit,x
  eor #$FF
  and g_ftactive
  bne ft_stop
  lda g_ftactive
  sta g_ftalone
  rts
`,
  };
}

const routeNames = new WeakMap<object, boolean>();
/** Whether a filter table or a `set` of the score names channels in `route`. */
function namesRoute(doc: ParsedSidSource): boolean {
  const known = routeNames.get(doc.voices);
  if (known !== undefined) return known;
  const has = (value: unknown): boolean => typeof value === "object" && value !== null && !ArrayBuffer.isView(value)
    && (Array.isArray(value) ? value.some(has) : Object.entries(value).some(([key, item]) => (key === "route" && Array.isArray(item) && item.length > 0) || has(item)));
  const result = has(doc.instruments) || has(doc.tables?.filtertable) || has(doc.voices);
  routeNames.set(doc.voices, result);
  return result;
}

/** Whether the current route does not say that the table has named channels, and so outlasts its note: a step or a `set` routes no channel, or a table takes the route of another over. */
function clearsARoute(arr: Pick<Arrangement, "instruments" | "voices">): boolean {
  return arr.instruments.some(({ filtertable }) => filtertable?.continue || filtertable?.steps.some((step) => step.route?.length === 0)) || arr.voices.some(({ events }) => events.some(({ bytes }) => clearsRoute(bytes)));
}

/** The start of a filter table ends the table of a released voice. */
const FILTER_ALONE = "  lda g_ftalone\n  beq ft_join\n  lda #0\n  sta g_ftalone\n  sta g_ftactive\nft_join:\n";

function customRestartCode(wave: boolean, pulse: "pt_stop" | "pt_maybe_stop" | undefined, filter: string | undefined, silent: boolean, given: boolean): string {
  return `
c_restart:
${pulse ? `  jsr ${pulse}` : ""}
${filter ? `  jsr ${filter}` : ""}
${wave ? "  lda #0\n  sta v_wtleft,x" : ""}
  jsr fetch
  sta v_ad,x
  jsr fetch
  sta v_sr,x
  jsr fetch
  sta t_lo
${given ? `  lsr a
  bcc cr_plain
  lda t_lo
  and #$F8
  sta v_ctrl,x
${wave ? "  lda #0\n  sta v_rowbits,x\n  lda #$F8\n  sta v_rowhold,x\n" : ""}  jmp v_read
cr_plain:
` : ""}${silent ? `  lda t_lo
  bpl cr_keep
  and #$7F
  sta t_lo
  lda v_ctrl,x
  and #$06
  jmp cr_set
cr_keep:
` : ""}  lda v_ctrl,x
  and #$F6
${silent ? "cr_set:\n" : ""}  ora t_lo
  sta v_ctrl,x
  jmp v_read
`;
}

function addTunedLookup(code: string, tuning: number[], finePitches: readonly FinePitch[] = [], classes: readonly number[] = []): string {
  const cents = [...new Set(tuning)].filter(Boolean);
  const key = (c: number) => c === 0 ? "" : `tuned_${cents.indexOf(c)}`;
  const labels = (sys: string, hi: boolean) => tuning.map((c) =>
    c === 0 ? (hi ? "fthi" : "ftlo") : `${key(c)}_${sys}_${hi ? "hi" : "lo"}`);
  const indexed = (name: string, names: string[], high: boolean) =>
    `${name}: .byte ${names.map((label) => `${high ? ">" : "<"}${label}`).join(",")}`;
  const banks: string[] = [];
  for (const system of ["PAL", "NTSC"] as const) {
    for (const hi of [false, true]) {
      const channel = hi ? "hi" : "lo";
      const sys = system.toLowerCase();
      const names = labels(sys, hi);
      banks.push(indexed(`tb_${sys}_${channel}_lo`, names, false), indexed(`tb_${sys}_${channel}_hi`, names, true));
      for (const c of cents) {
        const values = Array.from({ length: 96 }, (_, note) => hzToSidFrequency(midiToHz(note + 12 + (c + (classes[note % 12] ?? 0)) / 100), system));
        for (const { midi, cents: offset } of finePitches) values.push(hzToSidFrequency(midiToHz(midi + (c + offset + (classes[midi % 12] ?? 0)) / 100), system));
        pushByteRows(banks, `${key(c)}_${sys}_${channel}`, values.map((freq) => String(hi ? freq >> 8 : freq & 255)));
      }
    }
  }
  const select = (sys: string) => ["lo", "hi"].flatMap((channel) => ["lo", "hi"].map((half, i) =>
    `  lda tb_${sys}_${channel}_${half},x\n  sta tune_${channel}+${i + 1}`)).join("\n");
  return code.replace("  tax\n  lda sid_io", "  tax\n  sta tune_clock\n  lda sid_io")
    .replace("\nvoice:\n", "\nvoice:\n  jsr select_tuning\n")
    .replace(/lda ftlo,y/g, "jsr tune_lo").replace(/lda fthi,y/g, "jsr tune_hi")
    .replace(/sbc ftlo,y/g, "jsr tune_sub_lo").replace(/sbc fthi,y/g, "jsr tune_sub_hi") + `
select_tuning:
  lda tune_clock
  bne tune_ntsc
${select("pal")}
  jmp tune_prepare_sub
tune_ntsc:
${select("ntsc")}
tune_prepare_sub:
  lda tune_lo+1
  sta tune_sub_lo+1
  lda tune_lo+2
  sta tune_sub_lo+2
  lda tune_hi+1
  sta tune_sub_hi+1
  lda tune_hi+2
  sta tune_sub_hi+2
  rts
tune_lo:
  lda $FFFF,y
  rts
tune_hi:
  lda $FFFF,y
  rts
tune_sub_lo:
  sbc $FFFF,y
  rts
tune_sub_hi:
  sbc $FFFF,y
  rts
tune_clock: .res 1
${banks.join("\n")}
`;
}

/** `player.init`: writes the listed registers of the first SID at the end of init, while the I/O area is mapped in. */
function addInitWrites(code: string, writes: Array<{ reg: number; value: number }>, address: number): string {
  const start = code.indexOf("\ninit_core:\n");
  const end = code.indexOf("  pla\n  sta $01\n", start);
  if (start < 0 || end < 0) throw new Error("SIDSOURCE player code changed: the init write patch point was not found");
  const stores = writes.map((w) => `  lda #$${hex2(w.value)}\n  sta $${(address + w.reg).toString(16).toUpperCase()} ; init\n`).join("");
  return code.slice(0, end) + stores + code.slice(end);
}

/** Bytes of one `global_table` step in the player: calls, mode, $D415, $D416 or its increment, $D417, $D418. A zero call count ends the table. */
const GLOBAL_STEP_BYTES = 6;

/** What the packed form adds to the player code, about. */
const PACKED_CODE_BYTES = 150;

/** The packed form of a long table of a 1.8 score, when it is smaller. */
function packedGlobalTable(table: GlobalTable): PackedGlobalTable | undefined {
  if (!table.packable) return undefined;
  const bytes = globalTableBytes(table);
  const rows = table.steps.map((step, i) => {
    const row = bytes.slice(i * GLOBAL_STEP_BYTES, (i + 1) * GLOBAL_STEP_BYTES);
    // The player does not read the values that the step leaves alone, so they must not make steps differ.
    return row.map((value, k) => (k >= 2 && !(row[1]! & (16 << (k - 2))) && !(k === 3 && step.d416Add !== undefined) ? 0 : value));
  });
  const packed = packGlobalTable(rows, table.loop);
  return packed.bytes + PACKED_CODE_BYTES < bytes.length ? packed : undefined;
}

function globalTableBytes(table: GlobalTable): number[] {
  const carried: [number, number, number, number] = [0, 0, 0, 0];
  const bytes: number[] = [];
  for (const step of table.steps) {
    const values = [step.d415, step.d416, step.d417, step.d418];
    // Mode bit 0: add the third byte to $D416 in every call. Bits 4 to 7: the step sets $D415 to $D418; the others keep their value.
    let mode = step.d416Add === undefined ? 0 : 1;
    values.forEach((value, r) => {
      if (value === undefined) return;
      carried[r] = value;
      mode |= 16 << r;
    });
    bytes.push(step.calls, mode, carried[0], step.d416Add === undefined ? carried[1] : step.d416Add & 255, carried[2], carried[3]);
  }
  bytes.push(0);
  return bytes;
}

/** The prefix of the labels of one table. */
const globalTablePrefix = (index: number): string => (index ? `gt${index}_` : "gt_");

/**
 * `global_table`: the player does not write the registers that a table sets, and the `tick` routine of the table writes its values
 * once per call after the voices. init restarts the tables; a song loop does not.
 */
function addGlobalTables(code: string, tables: readonly ChipGlobalTable[], chips: readonly ChipArrangement[], volumeSamples = false, mask = 0): string {
  const play = code.indexOf("\nplay:\n");
  const init = "\nini_voice:\n";
  const done = "play_chips_done:\n";
  if (play < 0 || !code.includes(init) || !code.includes(done)) throw new Error("SIDSOURCE player code changed: the global table patch points were not found");
  const head = code.slice(0, play);
  let body = code.slice(play);
  // Bits 0 to 3 of a SID: its table sets $D415 to $D418.
  const owned = chips.map((_, chip) => tables.filter((entry) => entry.chip === chip).reduce((bits, { table }) => table.registers.reduce((sum, reg) => sum | 1 << (reg - 0x15), bits), 0));
  let shared = false;
  if (volumeSamples && owned.some((bits) => bits & 8)) {
    // The sample interrupt combines its samples with the filter mode of the player. On a SID whose table sets $D418 the
    // table provides that mode, so the player leaves it alone.
    const entry = "digi_volume:\n";
    if (!body.includes(entry)) throw new Error("SIDSOURCE player code changed: the sample volume patch point was not found");
    body = body.replace(entry, () => `${entry}  stx digi_save_x
  ldx chip_index
  pha
  lda gt_owned,x
  and #8
  beq gt_volume
  pla
  ldx digi_save_x
  rts
gt_volume:
  pla
  ldx digi_save_x
`);
    shared = true;
  }
  for (const reg of [0x15, 0x16, 0x17, 0x18]) {
    const owners = owned.filter((bits) => bits & 1 << (reg - 0x15)).length;
    if (!owners) continue;
    const store = `  ldy #$${reg.toString(16)}\n  sta (sid_io),y\n`;
    // Only some SIDs have the register in a table: the player asks for each SID whether to write it.
    if (owners < chips.length && body.includes(store)) shared = true;
    body = body.split(store).join(owners < chips.length ? `  ldy #$${reg.toString(16)}\n  jsr gt_put\n` : "");
  }
  const prefixes = tables.map((_, i) => globalTablePrefix(i));
  code = (head + body).replace(init, `\n${prefixes.map((prefix) => `  jsr ${prefix}reset`).join("\n")}${init}`).replace(done, `${done}${prefixes.map((prefix) => `  jsr ${prefix}tick\n`).join("")}`);
  const put = !shared ? "" : `
gt_put:
  sta gt_puta
  stx gt_putx
  ldx chip_index
  lda gt_owned,x
  and gt_bits-$15,y
  bne gt_put_done
  lda gt_puta
  sta (sid_io),y
gt_put_done:
  ldx gt_putx
  lda gt_puta
  rts
gt_puta: .res 1
gt_putx: .res 1
gt_owned:
${owned.map((bits) => `  .byte $${hex2(bits)}`).join("\n")}
gt_bits:
  .byte $01,$02,$04,$08`;
  return code + put + tables.map(({ chip, table }, i) => globalTableCode(table, chips[chip]!.address, volumeSamples ? chip : undefined, mask).replace(/gt_/g, prefixes[i]!)).join("");
}

/** The init and play routines of one table. */
function globalTableCode(table: GlobalTable, address: number, sampleChip?: number, mask = 0): string {
  const writes = table.registers.map((reg) => reg === 0x18 && sampleChip !== undefined ? `  lda gt_v18
  sta digi_mix+${sampleChip}
  and #$F0
${mask ? `  ora #${mask} ; the samples are exclusive-ored with it\n` : ""}  sta digi_mode+${sampleChip}
  lda digi_active+${sampleChip}
  bne gt_sampled
  lda gt_v18
  sta $${(address + reg).toString(16).toUpperCase()}
gt_sampled:` : `  lda gt_v${reg.toString(16)}\n  sta $${(address + reg).toString(16).toUpperCase()}`).join("\n");
  const packed = packedGlobalTable(table);
  const loopAt = packed ? packed.loopAt : (table.loop ?? 0) * GLOBAL_STEP_BYTES;
  const loop = table.loop === undefined ? `  rts` : `  lda #<(gt_data+${loopAt})
  sta ptr
  lda #>(gt_data+${loopAt})
  sta ptr+1
  jmp gt_load`;
  // The caller saves and restores ptr around the whole play call.
  return `
gt_reset:
  lda #<gt_data
  sta gt_posl
  lda #>gt_data
  sta gt_posh
  lda #0
  sta gt_left
  sta gt_mode
${packed ? "  sta gt_rep\n" : ""}  rts
gt_tick:
  lda gt_left
  bne gt_run
  lda gt_posl
  sta ptr
  lda gt_posh
  sta ptr+1
${packed ? PACKED_LOAD : `gt_load:
  ldy #0
  lda (ptr),y
  bne gt_step
  jmp gt_end
`}gt_step:
  sta gt_left
  iny
  lda (ptr),y
  sta gt_mode
  asl
  bcc gt_keep18
  pha
  ldy #5
  lda (ptr),y
  sta gt_v18
  pla
gt_keep18:
  asl
  bcc gt_keep17
  pha
  ldy #4
  lda (ptr),y
  sta gt_v17
  pla
gt_keep17:
  asl
  bcc gt_keep16
  pha
  ldy #3
  lda (ptr),y
  sta gt_v16
  pla
gt_keep16:
  asl
  bcc gt_keep15
  ldy #2
  lda (ptr),y
  sta gt_v15
gt_keep15:
  ldy #3
  lda (ptr),y
  sta gt_add
${packed ? "" : `  clc
  lda ptr
  adc #${GLOBAL_STEP_BYTES}
  sta gt_posl
  lda ptr+1
  adc #0
  sta gt_posh
`}gt_run:
  dec gt_left
  lda gt_mode
  lsr
  bcc gt_write
  clc
  lda gt_v16
  adc gt_add
  sta gt_v16
gt_write:
${writes}
  rts
gt_end:
${table.loop === undefined ? "  sta gt_mode\n  jmp gt_write" : loop}
`;
}

/** ANDs the value written to $D417 (route bits and resonance) with the first SID's effect mask, at every write. */
function maskFilterRoute(code: string): string {
  const site = "  ldy #$17\n  sta (sid_io),y\n";
  return code.split(site).join(`  ldy chip_index\n  and sfx_fm,y\n${site}`);
}

/**
 * effects: hooks the effect engine into the player. The music's register write of a voice that an effect
 * owns goes to a shadow instead of the SID, `play` runs the effects after the music, `init` and `stop` cancel them,
 * and the end of a play-once song stops them. Without effects none of this is present, so the bytes do not change.
 */
function addEffectEngine(code: string, arr: Arrangement, ended: boolean): string {
  const filterOff = arr.effects!.some((effect) => effect.steps.some((step) => step.filter === "off"));
  const channels = arr.voices.length;
  const chips = arr.chips!.length;
  const patch = (old: string, replacement: string) => {
    if (!code.includes(old)) throw new Error(`SIDSOURCE player code changed: the effect patch point ${JSON.stringify(old.slice(0, 40))} was not found`);
    code = code.replace(old, () => replacement);
  };
  patch("play_chips_done:\n  pla\n  sta sid_io+1\n  pla\n  sta sid_io", "play_chips_done:\n  pla\n  sta sid_io+1\n  pla\n  sta sid_io\n  jsr sfx_tick");
  const write = code.indexOf("vr_write:\n");
  const block = write < 0 ? -1 : code.indexOf("  ldy voff,x\n  lda f_lo\n", write);
  if (block < 0) throw new Error("SIDSOURCE player code changed: the voice register write was not found");
  code = `${code.slice(0, block)}  lda sfx_eff,x\n  beq vr_live\n  jmp vr_sfx_shadow\nvr_live:\n${code.slice(block)}`;
  patch("init_core:\n", "init_core:\n  sta sfx_clock\n  jsr sfx_reset\n  lda sfx_clock\n");
  if (code.includes("soft_release:\n")) patch("soft_release:\n", "soft_release:\n  jsr sfx_stopall\n");
  if (code.includes("finish_song:\n")) patch("finish_song:\n", "finish_song:\n  jsr sfx_stopall\n");
  if (code.includes("game_stop:\n")) patch("game_stop:\n", "game_stop:\n  jsr sfx_reset\n");
  if (filterOff) {
    // The route bits of the first SID are masked at every write of $D417 (the filter routing and resonance register).
    code = maskFilterRoute(code);
  }
  return code + effectCode(arr.effects!.length, channels, chips, arr.chips![0]!.address, ended, filterOff);
}

/** A short step is a single transient register pair or control byte after the normal voice writes. */
function shortStepCode(steps: readonly NonNullable<Instrument["shortStep"]>[]): string {
  return `
short_step:
  ldy v_inst,x
  lda i_short_step,y
  beq short_return
  lda v_ctrl,x
  and #1
  beq short_return
  ldy v_inst,x
  lda i_short_step,y
  tay
  lda short_hi-1,y
  sta short_jump+2
  lda short_lo-1,y
  sta short_jump+1
short_jump:
  jmp $FFFF
short_return:
  rts
short_lo: .byte ${steps.map((_, i) => `<short_${i}`).join(",")}
short_hi: .byte ${steps.map((_, i) => `>short_${i}`).join(",")}
${steps.map(({ cycles, reg, wave, pulseWidth }, i) => {
    const pair = reg ?? pulseWidth;
    const start = reg !== undefined ? 0 : pulseWidth !== undefined ? 2 : 4;
    const [lo, hi] = reg !== undefined ? ["f_lo", "f_hi"] : ["v_pwlo,x", "v_pwhi,x"];
    const write = pair === undefined
      ? `  lda v_ctrl,x
  and #$0F
  ora #${wave!}
  sta (sid_io),y`
      : `  lda #${pair & 255}
  sta (sid_io),y
  iny
  lda #${pair >> 8}
  sta (sid_io),y`;
    const restore = pair === undefined
      ? `  lda v_ctrl,x
  sta (sid_io),y`
      : `  dey
  lda ${lo}
  sta (sid_io),y
  iny
  lda ${hi}
  sta (sid_io),y`;
    const latch = cycles - (pair === undefined ? 25 : 27);
    return `short_${i}:
  lda #0
  sta $DD0E
  lda #${latch & 255}
  sta $DD04
  lda #${latch >> 8}
  sta $DD05
  ldy voff,x
${Array.from({ length: start }, () => "  iny\n").join("")}${write}
  lda #$19
  sta $DD0E
short_wait${i}:
  lda $DD0E
  lsr
  bcs short_wait${i}
${restore}
  rts`;
  }).join("\n")}
`;
}

function buildPlayerAsm(arr: Arrangement, streams: StreamByte[][], loop: boolean, turboOnly: number, includeSamples = true,
  game?: SidSourceGameLayout): string {
  const L: string[] = [];
  const compact = arr.compactColumns ? playerInstruments(arr.instruments) : undefined;
  const insts = compact?.stored ?? arr.instruments;
  const pulseAlternate = insts.some((inst) => inst.pulseAlternate);
  if (pulseAlternate && arr.steadyWrites) {
    throw new SidSourceValidationError("$.instruments", "alternating pulse widths need direct register writes");
  }
  const shortSteps: NonNullable<Instrument["shortStep"]>[] = [];
  const shortStepIds = insts.map(({ shortStep }) => {
    if (!shortStep) return 0;
    const known = shortSteps.findIndex((other) => JSON.stringify(other) === JSON.stringify(shortStep));
    return known < 0 ? shortSteps.push(shortStep) : known + 1;
  });
  if (shortSteps.length > 255 || (shortSteps.length && (arr.steadyWrites || arr.samples || arr.mirrors || arr.effects || arr.sampler || arr.turbo || game))) {
    throw new SidSourceValidationError("$.instruments", "short_step supports up to 255 variants and needs direct SID playback without samples, effects or mirrored voices");
  }
  const attackAtOnce = insts.some((inst) => inst.attackAtOnce);
  if (attackAtOnce && (arr.steadyWrites || arr.samples || arr.sampler || arr.mirrors || arr.turbo || arr.callSpacing || arr.effects)) {
    throw new SidSourceValidationError("$.instruments", "hard_restart.attack_start needs direct stock-clock playback without samples, effects or mirrored voices");
  }
  const hasRestart = arr.voices.some(({ events }) => events.some(({ bytes }) => bytes[0] === OP.RESTART));
  const hasLegato = arr.voices.some(({ events }) => events.some((event) => event.order === ORDER.note && event.bytes[0] === OP.LEGATO));
  const hasPortamento = arr.voices.some(({ events }) => events.some((event) => event.order === ORDER.note && event.bytes.length > 2));
  const hasRawWavePitch = insts.some((i) => i.wavetable?.some((step) => step.hz !== undefined || step.reg !== undefined || step.add));
  const hasWavetable = insts.some((i) => i.wavetable?.length);
  const hasPulseTable = insts.some((i) => i.pulsetable?.steps?.length);
  const hasFilterTable = insts.some((i) => i.filtertable?.steps?.length);
  const filterEnd = hasFilterTable ? filterRelease(arr) : undefined;
  const filterAlone = filterEnd?.release === "ft_release";
  const channels = arr.voices.length;
  const hasFade = insts.some((i) => i.vibFade);
  const use16 = playerFeatureUse(insts, arr.voices, Boolean(hasWavetable));
  const openGate = hasWavetable && insts.some((i) => i.tablesEnd?.wavetable);
  const voiceVars = [...VOICE_VARS.filter((name) => hasWavetable || !["wtpos", "wtleft", "wtnote"].includes(name)),
    ...(arr.streamCalls ? ["retlo", "rethi"] : []), ...(hasFade ? ["vfl", "vfh", "vfon"] : []), ...playerFeatureVariables(use16), ...(openGate ? ["open"] : [])];
  const pulseCadence = insts.some((i) => i.pulsetable?.steps.some((step) => step.cadence));
  const filterCadence = insts.some((i) => i.filtertable?.steps.some((step) => step.cadence));
  const pulseReset = insts.some((i) => i.pulsetable?.reset === false);
  const pulseWrap = insts.some((i) => i.pulsetable?.wrap);
  const pulseFraction = insts.some((i) => i.pulsetable?.steps.some((step) => step.fraction));
  const pulseGoesOn = insts.some((i) => i.pulseGoesOn), pulsePause = arr.voices.some(({ events }) => events.some(({ bytes }) => bytes[0] === PULSE_PAUSE_OPCODE));
  const pulseContinue = pulseGoesOn || insts.some((i) => i.pulsetable?.continue);
  const filterReset = insts.some((i) => i.filtertable?.reset === false);
  const tableEnds = endingTables(insts, { wavetable: Boolean(hasWavetable), pulsetable: Boolean(hasPulseTable), filtertable: Boolean(hasFilterTable) });
  const pulseVars = hasPulseTable ? ["ptpos", "ptleft", ...(pulseCadence ? ["ptclock"] : []), ...(pulseFraction ? ["ptfrac"] : []), ...(pulseReset ? ["ptinst"] : []), ...pulseHoldVariables(pulsePause, pulseGoesOn)] : [];
  const filterTableSteps = filterStepExtensions(insts.map((i) => i.filtertable));
  const filterSteps = {
    route: filterTableSteps.route || playsOtherFilter(arr) || !!(use16.setFilterMask & SET_FILTER_BIT.route),
    voice3Off: filterTableSteps.voice3Off || !!(use16.setFilterMask & SET_FILTER_BIT.voice3Off),
  };
  const lastingFilter = Boolean(filterAlone) && filterSteps.route;
  const clearedRoute = lastingFilter && clearsARoute(arr);
  const filterWrap = insts.some((i) => i.filtertable?.wrap);
  const starts19 = filterStarts(insts.map((i) => i.filtertable));
  const filterVars = hasFilterTable ? ["ftpos", "ftleft", "cutlo", "cuthi", "ftres", "fttype", "ftnewer", ...(filterCadence ? ["ftclock"] : []), ...(filterReset ? ["ftinst"] : [] ), ...filterStepVariables(filterSteps), ...(lastingFilter ? LASTING_FILTER_VARIABLES : []), ...(clearedRoute ? [NAMED_ROUTE_VARIABLE] : []), ...filterStartVariables(starts19), ...(use16.holdSetValues ? [SET_HOLD_VARIABLE] : [])] : [];
  const hasInstx = arr.voices.some(({ events }) => events.some(({ bytes }) => bytes[0] === OP.INSTX));
  const hasInstf = arr.voices.some(({ events }) => events.some(({ bytes }) => bytes[0] === OP.INSTF));
  const hasRegate = arr.voices.some(({ events }) => events.some(({ bytes }) => bytes[0] === OP.REGATE || bytes[0] === OP.REGATEX || bytes[0] === OP.RELATE));
  const hasNotex = arr.voices.some(({ events }) => events.some(({ bytes }) => bytes[0] === OP.NOTEX));
  const stateBytes = channels * (voiceVars.length + pulseVars.length + filterVars.length) + GLOBAL_VARS.length + Number(hasFilterTable)
    + Number(filterAlone) + (starts19.continues ? PRESENT_FILTER.length * (arr.chips?.length ?? 1) : 0) + Number(hasFilterTable && !!arr.chips?.some((chip) => chip.owner !== undefined)) + (arr.chips?.some((chip) => chip.hasOffset) ? 4 : 0);
  const clockIndex = arr.system === "NTSC" ? 1 : 0;
  // The PRG's CIA timer reproduces the song's video frame rate on whichever clock the machine has.
  const ciaLatch = (clock: number) => Math.round(clock / (arr.fps * tickShare(arr.callSpacing))) - 1;
  const f = arr.filter;
  const fBase = Math.max(0, Math.min(2047, f.base)) * 32;
  const fEnd = Math.max(0, Math.min(2047, f.base + f.sweep)) * 32;
  const fMin = Math.min(fBase, fEnd);
  const fMax = Math.max(fBase, fEnd);
  const fDir = f.sweep < 0 ? 1 : 0;
  // With several songs, init selects the song and copies what differs between songs over the player's labels.
  const songs = arr.songs;
  const speeds = songs?.map((part) => part.speed) ?? [];
  const speedsDiffer = speeds.some((speed) => speed !== speeds[0]);
  const ciaOf = (hz: number, part: ArrangedSong) => Math.round(hz / part.arrangement.fps) - 1;
  const select = songs && new SongSelect(songs.length, channels, arr.startSong ?? 0, songs && !game && speedsDiffer ? {
    lo: songs.flatMap((part) => [CLOCK_HZ.PAL, CLOCK_HZ.NTSC].map((hz) => ciaOf(hz, part) & 255)),
    hi: songs.flatMap((part) => [CLOCK_HZ.PAL, CLOCK_HZ.NTSC].map((hz) => ciaOf(hz, part) >> 8)),
  } : undefined);

  if (game) {
    L.push(`ptr = $${hex2(game.zeroPage)}`);
    if (arr.chips) L.push(`sid_io = $${hex2(game.zeroPage + 2)}`);
    L.push(`* = $${game.origin.toString(16).toUpperCase().padStart(4, "0")}`);
    // The entry table never changes: init, play, stop and the sound effect stub, three bytes each.
    L.push(`game_init_entry:`);
    L.push(`  jmp game_init`);
    L.push(`  jmp play`);
    L.push(`  jmp game_stop`);
    if (arr.effects) {
      L.push(`  jmp sfx`);
    } else {
      L.push(`  rts`);
      L.push(`  nop`);
      L.push(`  nop`);
    }
  } else {
    L.push(`ptr = $FB`);
    if (arr.chips) L.push(`sid_io = $FD`);
    L.push(`* = $0801`);
    L.push(`  .byte $0B,$08,$0A,$00,$9E,$32,$30,$36,$31,$00,$00,$00 ; 10 SYS2061`);
    L.push(`install:`);
    L.push(`  jmp do_install`);
    L.push(`init_vec:`);
    L.push(`  jmp init`);
    L.push(`play_vec:`);
    L.push(`  jmp play`);
    if (arr.effects) {
      L.push(`sfx_vec:`);
      L.push(`  jmp sfx`);
    }
  }
  let playerCode = PLAYER_CODE;
  if (!hasWavetable) {
    playerCode = playerCode.replace(/  lda i_wtlen,y\n  beq vn_table_done\n  lda #0\n  sta v_wtpos,x\n  lda i_wtst,y\n  tay\n  lda wt_frames,y\n  sta v_wtleft,x\nvn_table_done:\n/, "");
    playerCode = playerCode.replace(/  sta tmp\n  ldy v_inst,x\n  lda i_wtlen,y\n  beq vr_plain_note\n[\s\S]*?vr_plain_note:\n/, "");
    playerCode = playerCode.replace("vr_note:\n  lda tmp\n  tay", "vr_note:\n  tay");
    playerCode = playerCode.replace(/  lda i_wtlen,y\n  beq va_return\n[\s\S]*?va_return:\n/, "");
  }
  if (hasWavetable) {
    // Wavetable initialization uses Y for its first row. The following loads need the instrument index.
    playerCode = playerCode.replace("  sta v_wtleft,x\nvn_table_done:", "  sta v_wtleft,x\n  ldy v_inst,x\nvn_table_done:");
  }
  if (hasPulseTable || hasFilterTable) {
    playerCode = playerCode.replace("  dex\n  bpl ini_vars", "  dex\n  cpx #$FF\n  bne ini_vars");
  }
  const addNoteHook = (routine: string) => {
    playerCode = playerCode.replace("note_on:\n  sta v_note,x\n", `note_on:\n  sta v_note,x\n  jsr ${routine}\n`);
  };
  const addReleaseHook = (routine: string) => {
    for (const label of ["c_gateoff", "c_hr"]) {
      playerCode = playerCode.replace(`${label}:\n`, `${label}:\n  jsr ${routine}\n`);
    }
  };
  if (hasPulseTable) {
    addNoteHook("pt_start");
    addReleaseHook("pt_stop");
    playerCode = playerCode.replace("vr_write:\n", "vr_write:\n  jsr pt_tick\n");
    playerCode += PULSE_TABLE_CODE + registerTableCode("pt", "pw", 1, 4094, pulseCadence, pulseWrap, pulseFraction);
  }
  if (hasFilterTable) {
    addNoteHook("ft_start");
    playerCode = playerCode.replace("c_gateoff:\n", `c_gateoff:\n  jsr ${filterEnd!.release}\n`);
    if (filterEnd!.restart) playerCode = playerCode.replace("c_hr:\n", `c_hr:\n  jsr ${filterEnd!.restart}\n`);
    playerCode = playerCode.replace("globals:\n", "globals:\n  lda g_ftactive\n  beq gl_regular\n  jmp ft_globals\ngl_regular:\n");
    playerCode += filterEnd!.code + (filterAlone ? FILTER_TABLE_CODE.replace("  lda vbit,x\n  ora g_ftactive\n", `${FILTER_ALONE}  lda vbit,x\n  ora g_ftactive\n`) : FILTER_TABLE_CODE) + registerTableCode("ft", "cut", 0, 2047, filterCadence, filterWrap);
  }
  if (pulseContinue) {
    const setsWidth = "  lda i_pwlo,y\n  sta v_pwlo,x\n  lda i_pwhi,y\n  sta v_pwhi,x\n";
    if (playerCode.split(setsWidth).length !== 2) throw new Error("the note start of the player no longer sets the pulse width in one place");
    playerCode = playerCode.replace(setsWidth, `  lda i_ptkeep,y\n  bne vn_keep_width\n${setsWidth}vn_keep_width:\n`);
  }
  // The number of a record's slot does not tell two records apart, so with records each instrument has an identity.
  const identity = hasInstf ? "  lda i_same,y" : "  tya";
  if (pulseReset) {
    playerCode = playerCode.replace("pt_start:\n", `pt_start:
  ldy v_inst,x
  lda i_ptreset,y
  bne pt_reseed
${identity}
  cmp v_ptinst,x
  bne pt_reseed
  rts
pt_reseed:
${identity}
  sta v_ptinst,x
`).replace(/ {2}jsr pt_stop\n/g, "  jsr pt_maybe_stop\n");
    playerCode += `
pt_maybe_stop:
  ldy v_inst,x
  lda i_ptreset,y
  beq pt_goes_on
  jmp pt_stop
pt_goes_on:
  rts
`;
  }
  if (filterReset) {
    playerCode = playerCode.replace("  sta g_ftactive\n  ; Each voice", `  sta g_ftactive
${identity}
  cmp v_ftinst,x
  bne ft_reseed
  lda i_ftreset,y
  bne ft_reseed
  rts
ft_reseed:
${identity}
  sta v_ftinst,x
  ; Each voice`);
  }
  if (hasRawWavePitch) {
    playerCode = playerCode.replace("init_core:\n", "init_core:\n  sta wt_clock\n")
      .replace("  cmp #1\n  bne vr_abs_table_note", `  cmp #3
  bne vr_wt_integer
  lda wt_clock
  bne vr_wt_ntsc
  lda wt_raw_pal_lo,y
  sta f_lo
  lda wt_raw_pal_hi,y
  sta f_hi
  jmp vr_write
vr_wt_ntsc:
  lda wt_raw_ntsc_lo,y
  sta f_lo
  lda wt_raw_ntsc_hi,y
  sta f_hi
  jmp vr_write
vr_wt_integer:
  cmp #1
  bne vr_abs_table_note`);
    playerCode += "\nwt_clock: .byte 0\n";
  }
  if (hasWavetable) {
    // Stop the table on release so its gate bit cannot undo a rest or hard restart.
    for (const label of ["c_gateoff", "c_hr"]) {
      playerCode = playerCode.replace(`${label}:\n`, `${label}:\n  lda #0\n  sta v_wtleft,x\n`);
    }
    playerCode = playerCode.replace("  lda wt_ctrl,y\n", "  lda wt_ctrl,y\n  pha\n  lda v_wtleft,x\n  bne vr_wt_active\n  pla\n  and #$FE\n  jmp vr_wt_ctrl\nvr_wt_active:\n  pla\nvr_wt_ctrl:\n");
    playerCode = playerCode.replace("  dec v_wtleft,x\n", "  lda v_wtleft,x\n  beq va_return\n  dec v_wtleft,x\n");
  }
  if (hasRestart) {
    const restarts = arr.voices.flatMap(({ events }) => events.filter(({ bytes }) => bytes[0] === OP.RESTART).map(({ bytes }) => bytes[3]! as number));
    const givenWave = restarts.some((bits) => bits & RESTART_WAVE);
    // A written restart can meet a pulse table that does not stop, also through a tie at the loop target.
    const pulseGoesOn = arr.voices.some(({ events, notes }) => events.some(({ bytes }) => bytes[0] === OP.RESTART)
      && notes.some((note) => noteInstruments(note).some((inst) => arr.instruments[inst]!.pulsetable?.reset === false)));
    playerCode += customRestartCode(Boolean(hasWavetable), hasPulseTable ? (pulseGoesOn ? "pt_maybe_stop" : "pt_stop") : undefined, filterEnd?.restart,
      restarts.some((bits) => !(bits & RESTART_WAVE) && bits & RESTART_SILENT), givenWave);
    if (hasWavetable) {
      // A gate-off keeps the TEST bit of the row that is due; the control register can still hold the bit of the row before.
      if (arr.compactColumns) {
        playerCode = playerCode.replace("c_gateoff:\n", "c_gateoff:\n  lda #$FE\n  sta v_rowbits,x\n  lda v_ctrl,x\n  and #$F7\n  sta v_ctrl,x\n")
          .replace("c_restart:\n", "c_restart:\n  lda #$F6\n  sta v_rowbits,x\n")
          // A silent restart drops the waveform of the row that is due as well.
          .replace("  lda v_ctrl,x\n  and #$06\n  jmp cr_set\n", "  lda #$06\n  sta v_rowbits,x\n  and v_ctrl,x\n  jmp cr_set\n") + `v_rowbits: .byte ${Array<number>(channels).fill(0xfe).join(",")}\n`;
      }
      playerCode = playerCode.replace("  and #$FE\n  jmp vr_wt_ctrl", `  and ${arr.compactColumns ? "v_rowbits,x" : "#$F6"}
  sta t_lo
  lda v_ctrl,x
  and #8
  ora t_lo
  jmp vr_wt_ctrl`);
      // The default restart keeps the waveform; what a restart of another instrument dropped or gave does not stay.
      if (arr.compactColumns && restarts.some((bits) => bits & (RESTART_WAVE | RESTART_SILENT))) playerCode = playerCode.replace("c_hr:\n", "c_hr:\n  lda #$FE\n  sta v_rowbits,x\n");
      // The waveform that a restart gives stays in the control register while no row is active.
      if (givenWave) {
        playerCode = playerCode.replace("  and #8\n  ora t_lo\n  jmp vr_wt_ctrl", "  and v_rowhold,x\n  ora t_lo\n  jmp vr_wt_ctrl") + `v_rowhold: .byte ${Array<number>(channels).fill(8).join(",")}\n`;
        for (const label of ["c_gateoff", "c_restart", "c_hr"]) playerCode = playerCode.replace(`${label}:\n`, `${label}:\n  lda #8\n  sta v_rowhold,x\n`);
      }
    }
  }
  if (tableEnds) playerCode = addTableEnds(playerCode, tableEnds, channels);
  if (hasLegato) {
    playerCode += LEGATO_CODE;
  }
  if (hasPortamento) {
    playerCode = playerCode.replace("init_core:\n", "init_core:\n  sta port_clock\n");
    const foldsSlide = arr.voices.some(({ events }) => events.some((event) => event.foldsSlide));
    playerCode += foldsSlide ? PORTAMENTO_CODE.replace("port_done:\n", "port_done:\n  jsr port_fold\n") + PORT_FOLD_CODE : PORTAMENTO_CODE;
  }
  if (select) {
    // init takes the song index in A (the PSID host passes the song number minus one); song_select reads it from song_sel.
    // The PRG installer enters at init_core with song_sel as assembled, which is the start song.
    if (!playerCode.includes("init:\n  lda doc_clock\n") || !playerCode.includes("  ldy #95\n  cpx #0\n")) {
      throw new Error("SIDSOURCE player code changed: the init patch points of the song selector were not found");
    }
    playerCode = playerCode.replace("init:\n  lda doc_clock\n", "init:\n  sta song_sel\n  lda doc_clock\n")
      .replace("  ldy #95\n  cpx #0\n", "  jsr song_select\n  ldy #95\n  cpx #0\n");
  }
  if (needsTimer(arr.system, arr.speed, arr.fps) && !game && !speedsDiffer) {
    // PSID hosts use the CIA latch written by init when song 1 selects CIA timing.
    // The PRG installer already sets the latch and enters at init_core.
    playerCode = playerCode.replace("  lda doc_clock\ninit_core:", `  ldx doc_clock
  lda cia_lo,x
  sta $DC04
  lda cia_hi,x
  sta $DC05
  txa
init_core:`);
  }
  if (!loop) {
    const calls = arr.totalFrames + 1;
    // Both anchors must exist; a silent miss would turn a play-once piece into a loop.
    if (!playerCode.includes("  jsr env_reset\n  pla") || !playerCode.includes("play:\n")) {
      throw new Error("SIDSOURCE player code changed: the play-once patch points were not found");
    }
    if (songs) {
      // A song that loops has the length $FFFFFF, which play_once recognises and never counts down.
      select!.copy("song_left", songs.map((part) => {
        const left = part.loop ? 0xffffff : part.arrangement.totalFrames + 1;
        return [left & 255, (left >> 8) & 255, left >> 16];
      }));
    } else {
      playerCode = playerCode.replace("  jsr env_reset\n  pla", `  jsr env_reset
  lda #${calls & 255}
  sta song_left
  lda #${(calls >> 8) & 255}
  sta song_left+1
  lda #${calls >> 16}
  sta song_left+2
  pla`);
    }
    playerCode = playerCode.replace("play:\n", "play:\n  jmp play_once\nplay_tick:\n");
    let onceCode = arr.explicitEnd ? PLAY_ONCE_CODE.replace(/  lda #0\n  sta \$D404[\s\S]*?  sta \$D418\n/, "") : PLAY_ONCE_CODE;
    if (songs?.some((part) => part.loop)) {
      onceCode = onceCode.replace("play_once:\n", "play_once:\n  lda song_left+2\n  cmp #$FF\n  bne play_once_counting\n  jmp play_tick\nplay_once_counting:\n");
    }
    playerCode += onceCode;
  }
  if (arr.startSteps) {
    // `player.start`: each of the first calls writes its listed registers and does nothing else; the song starts after them.
    // The entry of the player is a jump to the start chain. The last step rewrites that jump to the normal player, so the chain costs 3 cycles per call afterwards; init restores it.
    const label = loop ? "play" : "play_tick";
    if (!playerCode.includes(`\n${label}:\n`) || !playerCode.includes("  sta $01\n  ldy #95\n  cpx #0\n")) throw new Error("SIDSOURCE player code changed: the start patch point was not found");
    const last = arr.startSteps.length - 1;
    // The stores carry a trailing comment so that the later passes that rewrite `sta $D415` to `sta $D418` (the SID multiplexer, the filter
    // route mask and the soft-start volume ramp) leave them alone: a start write reaches the first SID exactly as listed.
    const steps = arr.startSteps.map((step, k) => `  lda st_i
  cmp #${k}
  beq st_run_${k}
  jmp st_skip_${k}
st_run_${k}:
  lda $01
  pha
  lda #$36
  sta $01
${step.map((w) => `  lda #$${hex2(w.value)}\n  sta $${((arr.chips?.[0]?.address ?? 0xd400) + w.reg).toString(16).toUpperCase()} ; start`).join("\n")}
  pla
  sta $01
  inc st_i
${k === last ? `  lda #<${label}_run\n  sta ${label}+1\n  lda #>${label}_run\n  sta ${label}+2\n` : ""}  rts
st_skip_${k}:`).join("\n");
    playerCode = playerCode.replace(`\n${label}:\n`, `\n${label}:\n  jmp st_chain\n${label}_run:\n`);
    playerCode = playerCode.replace("  sta $01\n  ldy #95\n  cpx #0\n", `  sta $01\n  lda #<st_chain\n  sta ${label}+1\n  lda #>st_chain\n  sta ${label}+2\n  lda #0\n  sta st_i\n  ldy #95\n  cpx #0\n`);
    playerCode += `\nst_chain:\n${steps}\n  jmp ${label}_run\n`;
  }
  if (arr.streamCalls) playerCode += `
c_call:
  jsr fetch
  sta tmp
  jsr fetch
  pha
  lda ptr
  sta v_retlo,x
  lda ptr+1
  sta v_rethi,x
  lda tmp
  sta ptr
  pla
  sta ptr+1
  jmp v_read
c_ret:
  lda v_retlo,x
  sta ptr
  lda v_rethi,x
  sta ptr+1
  jmp v_read
`;
  if (arr.chips?.some((chip) => chip.hasOffset)) playerCode += "\n"+`c_foff:
  jsr fetch
  sta g_so0
  jsr fetch
  sta g_so1
  jsr fetch
  sta g_so2
  jsr fetch
  sta g_sres
  jmp v_read
`;
  if (arr.idleSilent) {
    playerCode = playerCode.replace("  ldy voff,x\n  lda f_lo\n  sta $D400,y", "  lda v_inst,x\n  beq vr_after_write\n  ldy voff,x\n  lda f_lo\n  sta $D400,y");
  }
  if (arr.idleControl) {
    // The marked store becomes an indirect store through sid_io once the SID multiplexer has run (see below).
    playerCode = playerCode.replace("  ldy voff,x\n  lda f_lo\n  sta $D400,y", "  lda v_inst,x\n  bne vr_full_write\n  lda voff,x\n  clc\n  adc #4\n  tay\n  lda v_ctrl,x\n  sta $D400,y ; idle control\n  jmp vr_after_write\nvr_full_write:\n  ldy voff,x\n  lda f_lo\n  sta $D400,y");
  }
  if (arr.chips) {
    playerCode = omitUnusedVoiceEffects(playerCode, insts, hasPortamento);
    if (hasFade) playerCode = addVibratoFade(playerCode);
    playerCode = addPlayerFeatureCode(playerCode, use16, { vibrato: insts.some((inst) => inst.vibRate), fade: hasFade });
    playerCode = multiplexSids(playerCode, arr.chips, Boolean(hasFilterTable), stateBytes);
    if (arr.mirrors) playerCode = addCenterMirrors(playerCode, arr);
    if (attackAtOnce) playerCode = gateBetweenEnvelope(playerCode);
    if (arr.softVolume) playerCode = gateBeforeEnvelope(addSoftVolume(playerCode, arr.chips.length, arr.speed, loop || !!arr.explicitEnd, speedsDiffer, !!songs));
    if (arr.turbo && !game) {
      playerCode = addTurboInit(playerCode, arr.speed, turboOnly, arr.softVolume);
      if (arr.softVolume) playerCode = measureTurboStartup(playerCode);
    }
    if (arr.tuning) playerCode = addTunedLookup(playerCode, arr.tuning, arr.finePitches, arr.pitchClasses);
    if (arr.samples) playerCode = addDigiPlayer(playerCode, arr.samples, arr.chips, [CLOCK_HZ.PAL, CLOCK_HZ.NTSC], CLOCK_HZ[arr.system]);
  }
  if (shortSteps.length) {
    // A text badline can stall the two instructions around the CIA deadline. Use the border-only display while playing.
    playerCode = playerCode.replace(/(init_core:\n[\s\S]*?  sta \$01\n)/, (anchor) => `${anchor}  lda $D011
  and #$10
  beq short_screen_ready
  sta short_display
  lda $D011
  and #$6F
  sta $D011
short_screen_ready:
  lda #1
  sta $DD0D
`).replace(/(finish_song:\n[\s\S]*?  sta \$01\n)/, (anchor) => `${anchor}  lda short_display
  beq short_screen_restored
  lda $D011
  and #$6F
  ora short_display
  sta $D011
  lda #0
  sta short_display
short_screen_restored:
`).replace("vr_after_write:\n", "vr_after_write:\n  jsr short_step\n") + shortStepCode(shortSteps) + "\nshort_display: .res 1\n";
  }
  if (pulseAlternate) {
    playerCode = playerCode.replace("vr_write:\n", "vr_write:\n  jsr pt_alternate\n") + `
pt_alternate:
  ldy v_inst,x
  lda i_pt_alt_lo,y
  eor v_pwlo,x
  sta v_pwlo,x
  lda i_pt_alt_hi,y
  eor v_pwhi,x
  sta v_pwhi,x
  rts
`;
  }
  if (arr.fastIrq && !game) {
    // The timer is acknowledged by play_due. KERNAL's IRQ prologue has already saved A, X and Y.
    playerCode = playerCode.replace("irq:\n  jsr play\n  jmp $EA31", "irq:\n  jsr play\n  jmp $EA81")
      .replace("  sta $0315\n  cli", "  sta $0315\n  lda #$11\n  sta $DC0E\n  lda $DC0D\n  cli");
  }
  if (arr.rasterLine !== undefined) {
    playerCode = addRasterInstall(playerCode, arr.rasterLine);
  }
  if (arr.initWrites) playerCode = addInitWrites(playerCode, arr.initWrites, arr.chips![0]!.address);
  if (arr.globalTables) playerCode = addGlobalTables(playerCode, arr.globalTables, arr.chips!, !!arr.samples && !arr.samples.oscillator, arr.samples?.fast ? fastVolumeMask(arr.samples) : 0);
  if (arr.idleControl) playerCode = playerCode.replace("  sta $D400,y ; idle control", arr.chips ? "  sta (sid_io),y" : "  sta $D400,y");
  if (songs) {
    // The song selector copies each song's loop targets into loop_lo and loop_hi.
    playerCode = playerCode.replace("c_loop:\n  lda start_lo,x\n  sta ptr\n  lda start_hi,x", "c_loop:\n  lda loop_lo,x\n  sta ptr\n  lda loop_hi,x");
  } else if (loop && (arr.clock?.loopFrame !== undefined || arr.loopOffsets?.some(Boolean))) {
    playerCode = playerCode.replace("c_loop:\n  lda start_lo,x\n  sta ptr\n  lda start_hi,x", "c_loop:\n  lda loop_lo,x\n  sta ptr\n  lda loop_hi,x");
    const targets = streams.map((stream, i) => `(stream${i}+${stream.length === 1 ? 0 : arr.loopOffsets?.[i] ?? 0})`);
    L.push(`loop_lo: .byte ${targets.map((t) => "<" + t).join(",")}`);
    L.push(`loop_hi: .byte ${targets.map((t) => ">" + t).join(",")}`);
  }
  const ua = arr.sampler ? samplerPlayerAsm(arr.sampler.config, includeSamples) : undefined;
  if (ua) {
    // Detection, REU check and bank load run in the installer at 1 MHz, before init. Init stops every sampler voice
    // after it has mapped the I/O area in ($01 = $36), which matters in a game build that enters with another $01.
    const core = playerCode.indexOf("\ninit_core:\n");
    const io = core < 0 ? -1 : playerCode.indexOf("  lda #$36\n  sta $01\n", core);
    if (!playerCode.includes("\ndo_install:\n  sei\n") || io < 0) throw new Error("SIDSOURCE player code changed: the sampler hooks were not found");
    const after = io + "  lda #$36\n  sta $01\n".length;
    playerCode = playerCode.slice(0, after) + "  jsr ua_allstop\n" + playerCode.slice(after);
    playerCode = playerCode.replace("\ndo_install:\n  sei\n", "\ndo_install:\n  sei\n  jsr ua_install\n") + ua.code;
  }
  if (game) playerCode = toGamePlayer(playerCode, arr, loop, !!songs);
  if (arr.effects) playerCode = addEffectEngine(playerCode, arr, !loop);
  if (hasFilterTable) playerCode = addFilterStepExtensions(playerCode, filterSteps);
  if (lastingFilter) playerCode = addLastingFilterTables(playerCode, filterEnd!.restart !== undefined, clearedRoute);
  const mixedFilters = filterEnd?.restart !== undefined;
  if (mixedFilters && (use16.carriers || starts19.continues || starts19.delays)) playerCode = routeSharedFilter(playerCode);
  if (use16.carriers) playerCode = addFilterCarriers(playerCode, mixedFilters);
  if (starts19.continues || starts19.delays) playerCode = addFilterStarts(playerCode, starts19, !!arr.chips, mixedFilters);
  if (use16.holdSetValues) playerCode = holdSetFilterValues(playerCode, filterSteps.voice3Off);
  if (hasInstx) playerCode += INSTX_CODE;
  if (hasNotex) playerCode += NOTEX_CODE;
  if (arr.finePitches) playerCode = extendPitchTable(playerCode, SEMITONES + arr.finePitches.length);
  if (insts.some((i) => i.wavetable?.some((step) => step.modulated))) {
    const test = "  cmp #1\n  bne vr_abs_table_note\n";
    if (!playerCode.includes(test)) throw new Error("SIDSOURCE player code changed: the relative wavetable step was not found");
    playerCode = playerCode.replace(test, MODULATED_STEP);
  }
  const rows = arrangementRows(songs?.map((part) => part.arrangement) ?? [arr], hasPulseTable ? insts : []);
  if (rows) playerCode = addRowClocks(playerCode, rows, (label, values) => select ? select.column(label, values) : `${label}: .byte ${values[0]!.join(", ")}`);
  // Behind the clock, so that a call in which both hold the pulse table is one pause.
  if (hasPulseTable && (pulsePause || pulseGoesOn)) playerCode = addPulseHold(playerCode, pulsePause, pulseGoesOn, pulseReset);
  L.push(playerCode);
  // Constants
  if (!game) {
    L.push(`doc_clock: .byte ${clockIndex}`);
    L.push(`cia_lo: .byte <${ciaLatch(CLOCK_HZ.PAL)}, <${ciaLatch(CLOCK_HZ.NTSC)}`);
    L.push(`cia_hi: .byte >${ciaLatch(CLOCK_HZ.PAL)}, >${ciaLatch(CLOCK_HZ.NTSC)}`);
  }
  L.push(`fenv_init: .byte <${fBase}, >${fBase}, ${fDir}`);
  L.push(`fenv_step: .byte <${f.stepFixed}, >${f.stepFixed}`);
  L.push(`fenv_min: .byte <${fMin}, >${fMin}`);
  L.push(`fenv_max: .byte <${fMax}, >${fMax}`);
  L.push(`res_route: .byte ${(f.resonance & 0x0f) << 4}`);
  L.push(`fmode: .byte ${f.mode}`);
  L.push(`voff: .byte ${streams.map((_, i) => (i % 3) * 7).join(", ")}`);
  L.push(`vbit: .byte ${streams.map((_, i) => 1 << (i % 3)).join(", ")}`);
  if (!songs) {
    L.push(`start_lo: .byte ${streams.map((_, i) => `<stream${i}`).join(", ")}`);
    L.push(`start_hi: .byte ${streams.map((_, i) => `>stream${i}`).join(", ")}`);
  }
  if (select && speedsDiffer) L.push(select.column("soft_div", songs!.map((part) => [part.speed - 1])));
  if (arr.chips) {
    const chipColumn = (name: string, get: (chip: ChipArrangement, i: number) => number) =>
      L.push(select ? select.column(`chip_${name}`, songs!.map((part) => part.chips.map(get)))
        : `chip_${name}: .byte ${arr.chips!.map(get).join(", ")}`);
    chipColumn("address_lo", (chip) => chip.address & 255);
    chipColumn("address_hi", (chip) => chip.address >> 8);
    chipColumn("first_slot", (_, i) => i * 3);
    chipColumn("volume", (chip) => chip.volume);
    chipColumn("has_filter", (chip) => Number(chip.filter.used || chip.hasFilterTable));
    if (arr.chips.some((chip) => chip.owner !== undefined)) {
      chipColumn("owner", (chip) => chip.owner ?? 255);
      chipColumn("route", (chip) => chip.route ?? 0);
    }
    if (arr.chips.some((chip) => chip.filter.used || chip.hasFilterTable)) {
      const start = ({ filter }: ChipArrangement) => filter.base * 32;
      const end = ({ filter }: ChipArrangement) => Math.max(0, Math.min(2047, filter.base + filter.sweep)) * 32;
      const filterWord = (name: string, get: (chip: ChipArrangement) => number) => {
        chipColumn(name, (chip) => get(chip) & 255);
        chipColumn(`${name}_1`, (chip) => get(chip) >> 8);
      };
      filterWord("fenv_init", start);
      chipColumn("fenv_init_2", ({ filter }) => Number(filter.sweep < 0));
      if (arr.chips.some(({ filter }) => filter.stepFixed)) {
        filterWord("fenv_step", ({ filter }) => filter.stepFixed);
        filterWord("fenv_min", (chip) => Math.min(start(chip), end(chip)));
        filterWord("fenv_max", (chip) => Math.max(start(chip), end(chip)));
      }
      chipColumn("res_route", ({ filter }) => filter.resonance << 4);
      chipColumn("fmode", ({ filter }) => filter.mode);
    }
    const live = (voices: Arrangement["voices"], chips: ChipArrangement[]) => voices.map(({ events }, i) =>
      Number(events.length > 0 || (i % 3 === 0 && chips[i / 3]!.filter.used)));
    L.push(select ? select.column("voice_live", songs!.map((part) => live(part.arrangement.voices, part.chips)))
      : `voice_live: .byte ${live(arr.voices, arr.chips).join(", ")}`);
  }
  if (songs && select) {
    // The selector goes last: it copies every constant above that differs between the songs.
    const flat = songs.flatMap((part, k) => part.streams.map((stream, i) => ({ stream, at: k * channels + i,
      offset: part.loop ? part.loopOffsets[i] ?? 0 : 0 })));
    L.push(...select.asm(
      flat.map(({ at }) => `stream${at}`),
      flat.map(({ stream, at, offset }) => `(stream${at}+${stream.length === 1 ? 0 : offset})`),
    ));
  }
  L.push(`cmd_tab:`);
  const commands = ["c_gateoff", "c_hr", "c_sr", "c_vol", "c_waitl", "c_fmod", "c_loop"];
  if (hasLegato || hasPortamento || hasRestart || arr.samples) commands.push(hasLegato ? "c_legato" : "c_loop");
  if (hasPortamento || hasRestart || arr.samples) commands.push(hasPortamento ? "c_portamento" : "c_loop");
  if (hasRestart || arr.samples) commands.push(hasRestart ? "c_restart" : "c_loop");
  if (arr.samples) commands.push("c_sample");
  if (arr.chips?.some((chip) => chip.hasOffset) || arr.streamCalls) {
    while (commands.length < 11) commands.push("c_loop");
    commands.push(arr.chips?.some((chip) => chip.hasOffset) ? "c_foff" : "c_loop");
  }
  if (arr.streamCalls) commands.push("c_call", "c_ret");
  if (use16.setMask) addSetCommand(commands);
  if (hasInstx) addInstxCommand(commands);
  if (arr.sampler) {
    while (commands.length < SAMPLER_OPCODE - 0xe0) commands.push("c_loop");
    commands.push("c_ua");
  }
  if (hasNotex) {
    while (commands.length < OP.NOTEX - 0xe0) commands.push("c_loop");
    commands.push("c_notex");
  }
  if (hasInstf) {
    while (commands.length < OP.INSTF - 0xe0) commands.push("c_loop");
    commands.push("c_instf");
  }
  if (hasRegate) {
    while (commands.length < OP.REGATE - 0xe0) commands.push("c_loop");
    commands.push("c_regate", "c_regatex", "c_relate");
  }
  if (pulsePause) {
    while (commands.length < PULSE_PAUSE_OPCODE - 0xe0) commands.push("c_loop");
    commands.push(hasPulseTable ? "c_ptpause" : "v_read");
  }
  for (const name of commands) L.push(`  .byte <(${name}-1), >(${name}-1)`);

  // Instrument tables. A game build with a data origin collects the pure data (tables and streams) in a second block.
  const split = game?.dataOrigin !== undefined;
  const T: string[] = split ? [] : L;
  const arpTable: number[] = [];
  const arpStart = insts.map((inst) => {
    if (inst.arp.length === 0) return 0;
    for (let s = 0; s + inst.arp.length <= arpTable.length; s += 1) {
      if (inst.arp.every((v, i) => arpTable[s + i] === v)) return s;
    }
    const s = arpTable.length;
    arpTable.push(...inst.arp);
    return s;
  });
  if (arpTable.length > 256) throw new SidSourceValidationError("$.voices", "arpeggio tables exceed 256 entries");
  const recordLabels: string[] = [];
  const col = (name: string, values: number[]) => {
    const { slots, records } = hasInstf && name.startsWith("i_") ? recordColumn(values) : { slots: values, records: undefined };
    pushByteRows(T, name, slots.map((v) => `$${hex2(v)}`));
    if (!records) return;
    recordLabels.push(name);
    pushByteRows(T, `x${name}`, records.map((v) => `$${hex2(v)}`));
  };
  if (shortSteps.length) col("i_short_step", shortStepIds);
  if (pulseAlternate) {
    col("i_pt_alt_lo", insts.map((inst) => (inst.pulseAlternate ?? 0) & 255));
    col("i_pt_alt_hi", insts.map((inst) => (inst.pulseAlternate ?? 0) >> 8));
  }
  if (attackAtOnce) col("i_attack_start", insts.map((inst) => Number(inst.attackAtOnce === true)));
  col("i_ad", insts.map((i) => i.ad));
  col("i_sr", insts.map((i) => i.sr));
  col("i_wave", insts.map((i) => i.wave));
  col("i_pwlo", insts.map((i) => i.pw & 0xff));
  col("i_pwhi", insts.map((i) => i.pw >> 8));
  col("i_pwslo", insts.map((i) => i.pwStep & 0xff));
  col("i_pwshi", insts.map((i) => i.pwStep >> 8));
  col("i_pwminlo", insts.map((i) => i.pwMin & 0xff));
  col("i_pwminhi", insts.map((i) => i.pwMin >> 8));
  col("i_pwmaxlo", insts.map((i) => i.pwMax & 0xff));
  col("i_pwmaxhi", insts.map((i) => i.pwMax >> 8));
  col("i_vupm", insts.map((i) => i.vibUp[0]));
  col("i_vupsh", insts.map((i) => i.vibUp[1]));
  col("i_vdnm", insts.map((i) => i.vibDown[0]));
  col("i_vdnsh", insts.map((i) => i.vibDown[1]));
  col("i_vibrate", insts.map((i) => i.vibRate));
  col("i_vibdel", insts.map((i) => i.vibDelay));
  if (hasFade) {
    col("i_vfslo", insts.map((i) => (i.vibFade ?? 0) & 0xff));
    col("i_vfshi", insts.map((i) => (i.vibFade ?? 0) >> 8));
  }
  for (const [label, values] of playerFeatureColumns(use16, insts)) col(label, values);
  if (tableEnds) col("i_ends", tableEndBits(insts));
  if (rows?.pulse) col("i_ptrow", insts.map((i) => pauseCall(i.pulsePause)));
  if (pulseContinue && !hasPulseTable) col("i_ptkeep", pulseKeepColumn(insts));
  col("i_arpst", arpStart);
  col("i_arplen", insts.map((i) => i.arp.length));
  col("i_arpspd", insts.map((i) => Math.max(1, i.arpSpeed)));
  col("i_slsemi", insts.map((i) => i.slideSemis & 0xff));
  col("i_slspd", insts.map((i) => i.slideSpeed));
  col("i_slreclo", insts.map((i) => i.slideRecip & 0xff));
  col("i_slrechi", insts.map((i) => i.slideRecip >> 8));
  col("i_filt", insts.map((i) => i.filter));
  /**
   * Places the tables of one kind and returns its steps in the order of its columns. Up to 255 steps the player reads
   * them directly; more steps go to pages (see sidsource18/pagedTables.ts), padded so that a column stays one array.
   */
  const paged: Array<[string, Set<string>, boolean]> = [];
  const pagedRows: string[] = [];
  const tableLayout = <R>(prefix: string, name: string, tables: ReadonlyArray<readonly R[]>, groups: string[], maxPages = MAX_TABLE_PAGES) => {
    const plain = layOutTables(tables, groups);
    const wrapsAt = (starts: number[], count: number) => Array.from({ length: count }, (_, i) => Number(tables.some((table, t) => groups[t] === "wrap" && i >= starts[t]! && i < starts[t]! + table.length)));
    if (plain.rows.length <= TABLE_PAGE_STEPS) return { rows: plain.rows, starts: plain.starts, wraps: wrapsAt(plain.starts, plain.rows.length), tabCol: col };
    const { pages, page, starts } = layOutPages(tables, groups);
    if (pages.length > maxPages || pages.some((rows) => rows.length > TABLE_PAGE_STEPS)) {
      // Count a table once per authored name, even if several envelopes use it.
      const byName = new Map<string, number>();
      arr.instruments.forEach((_, index) => {
        const stored = compact?.numbers[index] ?? index;
        const steps = tables[stored]?.length ?? 0;
        if (!steps) return;
        const names = arr.instrumentNames?.[index];
        for (const label of names?.length ? names : [`player instrument #${stored}`]) {
          byName.set(label, Math.max(steps, byName.get(label) ?? 0));
        }
      });
      const largest = [...byName].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : a > b ? 1 : 0)).slice(0, 5);
      const detail = largest.length ? `; largest source tables: ${largest.map(([label, steps]) => `${label} (${steps} steps)`).join(", ")}` : "";
      throw new SidSourceValidationError("$.instruments", `${name} data exceeds ${maxPages * TABLE_PAGE_STEPS} steps: the instruments need ${pages.reduce((sum, rows) => sum + rows.length, 0)} different steps${detail}`);
    }
    const columns = new Set<string>();
    paged.push([prefix, columns, arr.tightPages || pagesNeedAdd(pages.length)]);
    col(`i_${prefix}pg`, page);
    const wraps = pages.flatMap((rows, p) => rows.map((_, i) => Number(tables.some((table, t) => groups[t] === "wrap" && page[t] === p && i >= starts[t]! && i < starts[t]! + table.length))));
    const tabCol = (label: string, values: number[]) => {
      let from = 0;
      columns.add(label);
      pagedColumn(label, pages.map((rows) => values.slice(from, from += rows.length)), (name, bytes) => pushByteRows(pagedRows, name, bytes.map((v) => `$${hex2(v)}`)), (line) => pagedRows.push(line), arr.tightPages);
    };
    return { rows: pages.flat(), starts, wraps, tabCol };
  };
  type WaveRow = { ctrl: number; note: number; mode: number; frames: number; hz?: number; reg?: number; setsWave: boolean };
  const waveRows = insts.map((inst) => (inst.wavetable ?? []).map((s): WaveRow => {
    const wave = s.wave === undefined ? inst.wave & 0xf0 : waveformToCtrl(String(s.wave));
    const ring = s.ring ?? Boolean(inst.wave & 4);
    const sync = s.sync ?? Boolean(inst.wave & 2);
    const ctrl = wave | (s.gate === false ? 0 : 1) | (ring ? 4 : 0) | (sync ? 2 : 0) | (s.test ? 8 : 0);
    const n = s.note === undefined ? "" : String(s.note);
    // Mode 4 (`note: hold`) keeps the frequency that the voice wrote on the previous call.
    // Mode 5 (`add`) adds register units to it.
    if (s.index !== undefined) return { ctrl, note: Number(s.index) & 255, mode: s.modulated ? 6 : 1, frames: Number(s.frames ?? 1), setsWave: s.wave !== undefined };
    const mode = s.add ? 5 : !n ? 0 : n === "hold" ? 4 : /^[+-]/.test(n) ? 1 : 2;
    const note = mode === 0 || mode >= 4 ? 0 : mode === 1 ? (Number(n) & 255) : (noteNameToMidi(n)! - 12);
    return { ctrl, note, mode: s.hz === undefined && s.reg === undefined ? mode : 3, frames: Number(s.frames ?? 1), hz: s.hz, reg: s.add ? s.add & 0xffff : s.reg, setsWave: s.wave !== undefined };
  }));
  const rawFrequency = ({ hz, reg }: WaveRow, system: "PAL" | "NTSC") => reg !== undefined ? reg : hz === undefined ? 0 : hzToSidFrequency(hz, system);
  const waveColumns = 4 + (hasRawWavePitch ? 4 : 0) + Number(use16.ctrlOverride);
  const untimedWaves = arr.compactColumns && hasWavetable
    ? buildWaveDictionary(waveRows, ({ ctrl, note, mode, hz, reg }) => JSON.stringify([ctrl, note, mode, hz, reg]), waveColumns) : undefined;
  const timedWaves = arr.compactColumns && hasWavetable
    ? buildTimedWaveDictionary(waveRows, ({ ctrl, note, mode, hz, reg, frames, setsWave }) => JSON.stringify([ctrl, note, mode, hz, reg, frames, use16.ctrlOverride && setsWave]), waveColumns, arr.tightPages, untimedWaves) : undefined;
  const dictionary = timedWaves ?? untimedWaves;
  const oneStandard = !waveRows.some((rows) => rows.some((row) => rawFrequency(row, "PAL") !== rawFrequency(row, "NTSC")));
  type StoredRow = Partial<WaveRow> & Pick<WaveRow, "frames" | "setsWave"> & { number?: number; page?: number };
  const storedRows: StoredRow[][] = dictionary
    ? waveRows.map((rows, i) => rows.map(({ frames, setsWave }, k) => ({ number: dictionary.numbers[i]![k]!, page: dictionary.page[i]!, frames: timedWaves ? 0 : frames, setsWave }))) : waveRows;
  const { rows: wt, starts: wtStart, tabCol: wtCol } = tableLayout("wt", "wavetable", storedRows, [], dictionary ? MAX_DICTIONARY_TABLE_PAGES : MAX_TABLE_PAGES);
  if (hasWavetable) {
    col("i_wtst", wtStart);
    col("i_wtlen", insts.map((i) => i.wavetable?.length ?? 0));
    col("i_wtlp", insts.map((i) => i.wavetable?.length ? (i.waveloop ?? i.wavetable.length - 1) : 0));
    const contents = (name: string, rows: readonly WaveRow[], column: (label: string, values: number[]) => void) => {
      column(`${name}_ctrl`, rows.length ? rows.map((s) => s.ctrl) : [0]);
      column(`${name}_note`, rows.length ? rows.map((s) => s.note) : [0]);
      column(`${name}_mode`, rows.length ? rows.map((s) => s.mode) : [0]);
    };
    const frequencies = (name: string, rows: readonly WaveRow[], column: (label: string, values: number[]) => void) => {
      if (hasRawWavePitch) for (const system of dictionary && oneStandard ? ["PAL"] as const : ["PAL", "NTSC"] as const) {
        const freq = rows.map((row) => rawFrequency(row, system));
        column(`${name}_raw_${system.toLowerCase()}_lo`, freq.map((v) => v & 255));
        column(`${name}_raw_${system.toLowerCase()}_hi`, freq.map((v) => v >> 8));
      }
    };
    if (dictionary) wtCol("wt_number", wt.map((s) => s.number!));
    else contents("wt", wt as WaveRow[], wtCol);
    if (!timedWaves) wtCol("wt_frames", wt.length ? wt.map((s) => s.frames) : [1]);
    // A step that sets `wave` ends the waveform part of a SET override.
    if (use16.ctrlOverride && !timedWaves) wtCol("wt_setw", wt.length ? wt.map((s) => Number(s.setsWave)) : [0]);
    if (!dictionary) frequencies("wt", wt as WaveRow[], wtCol);
    else {
      const several = dictionary.pages.length > 1;
      const columns = new Set<string>();
      const contentCol = (label: string, values: number[]) => {
        if (!several) { col(label, values); return; }
        let from = 0;
        columns.add(label);
        pagedColumn(label, dictionary.pages.map((rows) => values.slice(from, from += rows.length)), (name, bytes) => pushByteRows(pagedRows, name, bytes.map((v) => `$${hex2(v)}`)), (line) => pagedRows.push(line), arr.tightPages);
      };
      if (several) {
        col("i_wdst", insts.map(() => 0));
        col("i_wdpg", dictionary.page);
        paged.push(["wd", columns, arr.tightPages || pagesNeedAdd(dictionary.pages.length)]);
      }
      if (timedWaves) {
        contentCol("wd_frames", timedWaves.pages.flat().map((s) => s.frames));
        if (use16.ctrlOverride) contentCol("wd_setw", timedWaves.pages.flat().map((s) => Number(s.setsWave)));
      }
      contents("wd", dictionary.pages.flat(), contentCol);
      frequencies("wd", dictionary.pages.flat(), contentCol);
    }
  }
  const pulseColumns = ["pt_lo", "pt_hi", "pt_add", "pt_frames", ...(pulseCadence ? ["pt_cadence"] : []), ...(pulseWrap ? ["pt_wrap"] : []), ...(pulseFraction ? ["pt_frac"] : [])];
  const pulses = arr.compactColumns && hasPulseTable ? buildPulseDictionary(insts.map(({ pulsetable: table }) => (table?.steps ?? []).map((step) => [
    step.value & 255, (step.value >> 8) & 255, +step.add, step.frames, ...(pulseCadence ? [step.cadence ?? 1] : []), ...(pulseWrap ? [Number(table!.wrap === true)] : []), ...(pulseFraction ? [step.fraction ?? 0] : []),
  ])), pulseColumns.length) : undefined;
  for (const [enabled, prefix, name] of [
    [hasPulseTable, "pt", "pulsetable"], [hasFilterTable, "ft", "filtertable"],
  ] as const) {
    if (!enabled) continue;
    const tables = insts.map((inst) => inst[name]);
    if (pulses && prefix === "pt") {
      const { starts, rows: numbers, tabCol } = tableLayout(prefix, name, pulses.numbers, [], MAX_DICTIONARY_TABLE_PAGES);
      col("i_ptst", starts);
      col("i_ptlen", tables.map((table) => table?.steps.length ?? 0));
      col("i_ptlp", tables.map((table) => table?.loop ?? 255));
      tabCol("pt_number", numbers);
      for (const [k, label] of pulseColumns.entries()) col(label, pulses.contents.map((row) => row[k]!));
      if (pulseReset) col("i_ptreset", tables.map((table) => Number(table?.reset !== false)));
      if (pulseContinue) col("i_ptkeep", pulseKeepColumn(insts));
      continue;
    }
    // A wrapping table never shares its steps with a clamping one: `pt_wrap` and `ft_wrap` are columns of the steps.
    const { rows: steps, starts, wraps, tabCol } = tableLayout(prefix, name, tables.map((table) => table?.steps ?? []), tables.map((table) => table?.wrap ? "wrap" : ""));
    col(`i_${prefix}st`, starts);
    col(`i_${prefix}len`, tables.map((table) => table?.steps.length ?? 0));
    col(`i_${prefix}lp`, tables.map((table) => table?.loop ?? 255));
    tabCol(`${prefix}_lo`, steps.map((step) => step.value & 255));
    tabCol(`${prefix}_hi`, steps.map((step) => (step.value >> 8) & 255));
    tabCol(`${prefix}_add`, steps.map((step) => +step.add));
    tabCol(`${prefix}_frames`, steps.map((step) => step.frames));
    if (prefix === "pt" ? pulseCadence : filterCadence) tabCol(`${prefix}_cadence`, steps.map((step) => step.cadence ?? 1));
    if (prefix === "pt" ? pulseWrap : filterWrap) tabCol(`${prefix}_wrap`, wraps);
    if (prefix === "pt" && pulseFraction) tabCol("pt_frac", steps.map((step) => step.fraction ?? 0));
    if (prefix === "pt" ? pulseReset : filterReset) col(`i_${prefix}reset`, tables.map((table) => Number(table?.reset !== false)));
    if (prefix === "pt" && pulseContinue) col("i_ptkeep", pulseKeepColumn(insts));
    if (prefix === "ft") {
      tabCol("ft_res", steps.map((step) => step.resonance === undefined ? 255 : step.resonance << 4));
      tabCol("ft_type", steps.map((step) => step.type ?? 255));
      for (const [label, values] of filterStepColumns(steps, filterSteps)) tabCol(label, values);
      for (const [label, values] of filterStartColumns(tables)) col(label, values);
    }
  }
  if (hasInstf) {
    if (pulseReset || filterReset) col("i_same", tableIdentities(insts));
    L.push(instrumentRecordCode(recordLabels));
  }
  col("arptab", arpTable.length ? arpTable.map((v) => v & 0xff) : [0]);

  if (!arr.chips || insts.some((inst) => inst.slideSpeed || inst.vibRate)) {
    // Quarter-square table for the 8x8 multiply: sq(x) = floor(x * x / 4), x = 0..511.
    const squares = Array.from({ length: 512 }, (_, x) => Math.floor((x * x) / 4));
    col("sq_lo", squares.map((v) => v & 0xff));
    col("sq_hi", squares.map((v) => (v >> 8) & 0xff));
  }

  // Frequency tables C0..B7 for both clocks; init copies the right one into ftlo/fthi.
  for (const sys of ["PAL", "NTSC"] as const) {
    const values = arr.noteTable && sys === arr.system ? [...arr.noteTable] : Array.from({ length: 96 }, (_, n) => hzToSidFrequency(midiToHz(n + 12 + (arr.pitchClasses?.[n % 12] ?? 0) / 100), sys));
    for (const { midi, cents } of arr.finePitches ?? []) {
      const semitone = (arr.noteTable && sys === arr.system) || arr.pitchClasses ? values[midi - 12] : undefined;
      values.push(semitone === undefined ? hzToSidFrequency(midiToHz(midi + cents / 100), sys) : Math.min(0xffff, Math.round(semitone * 2 ** (cents / 1200))));
    }
    col(`${sys.toLowerCase()}_lo`, values.map((v) => v & 0xff));
    col(`${sys.toLowerCase()}_hi`, values.map((v) => v >> 8));
  }

  // RAM: right after the tables in a PRG; behind everything else in a game build, so the file can end where it starts.
  const R: string[] = game ? [] : L;
  const pitches = SEMITONES + (arr.finePitches?.length ?? 0);
  R.push(`ftlo: .res ${pitches}`);
  R.push(`fthi: .res ${pitches}`);
  R.push(`vars:`);
  for (const name of voiceVars) R.push(`v_${name}: .res ${channels}`);
  for (const name of GLOBAL_VARS) R.push(`${name}: .res 1`);
  for (const name of pulseVars) R.push(`v_${name}: .res ${channels}`);
  if (hasFilterTable) {
    for (const name of filterVars) R.push(`v_${name}: .res ${channels}`);
    R.push("g_ftactive: .res 1");
    if (arr.chips?.some((chip) => chip.owner !== undefined)) R.push("g_fthold: .res 1");
    if (filterAlone) R.push("g_ftalone: .res 1");
    if (starts19.continues) for (const name of PRESENT_FILTER) R.push(`${name}: .res ${arr.chips?.length ?? 1}`);
  }
  if (arr.chips?.some((chip) => chip.hasOffset)) for (const name of ["g_so0", "g_so1", "g_so2", "g_sres"]) R.push(`${name}: .res 1`);
  if (arr.startSteps) R.push("st_i: .res 1");
  arr.globalTables?.forEach(({ table }, i) => {
    const names = ["left", "posl", "posh", "mode", "add", "v15", "v16", "v17", "v18", ...(packedGlobalTable(table) ? ["rep", "retl", "reth"] : [])];
    R.push(...names.map((name) => `${globalTablePrefix(i)}${name}: .res 1`));
  });
  R.push(`vars_end:`);
  for (const [prefix] of paged) R.push(`g_${prefix}pg: .res 1`);
  // Outside vars..vars_end, so init does not clear the detection result.
  if (ua) R.push(ua.vars);
  if (arr.effects) R.push(...effectRam(channels, arr.chips!.length, arr.effects.some((effect) => effect.steps.some((step) => step.filter === "off"))));

  if (arr.effects) {
    effectTables({ effects: arr.effects, filterOff: arr.effects.some((effect) => effect.steps.some((step) => step.filter === "off")), hzToRegister: hzToSidFrequency, midiToHz },
      (label, items) => pushByteRows(T, label, items, SIDSOURCE_EFFECT_STEP_BYTES), (text) => T.push(text));
  }
  arr.globalTables?.forEach(({ table }, i) => {
    const prefix = globalTablePrefix(i);
    const packedTable = packedGlobalTable(table);
    if (packedTable) {
      pushByteRows(T, `${prefix}steps`, packedTable.steps.flat().map((v) => `$${hex2(v)}`));
      pushByteRows(T, `${prefix}data`, packedListBytes(packedTable, GLOBAL_STEP_BYTES).map((value) => value.replace(/gt_/g, prefix)));
    } else pushByteRows(T, `${prefix}data`, globalTableBytes(table).map((v) => `$${hex2(v)}`));
  });
  if (ua) T.push(ua.tables);
  // The pages follow the variables. They are large and aligned, and would push the variables under the BASIC ROM, where the
  // first instructions of a call read them before the ROM is switched off. They precede the streams because
  // `checkMemoryFit` counts everything before `stream0` from the assembled player.
  T.push(...pagedRows);
  streams.forEach((s, i) => pushByteRows(T, `stream${i}`, s.map((b) => typeof b === "string" ? b : `$${hex2(b)}`)));
  if (arr.samples) L.push(includeSamples ? digiDataAsm(arr.samples) :
    [...arr.samples.defs.keys()].map((_, i) => `digi_data${i}:`).join("\n"));
  const finish = (asm: string) => {
    const stepped = pulses ? pulseDictionaryCode(asm) : asm, keepsPulse = hasPulseTable && pulseGoesOn;
    const steps = keepsPulse ? addPulseTake(stepped, pulseReset) : stepped;
    const read = dictionary ? waveDictionaryCode(timedWaves ? timedDictionaryCode(steps, timedWaves.pages.length > 1) : steps, dictionary.pages.length > 1, oneStandard) : steps;
    const selected = paged.reduce((code, [prefix, columns, add]) => pageTableCode(code, prefix, columns, add), read);
    const filters = lastingFilter ? readLastingFilterTables(selected) : selected;
    const complete = keepsPulse ? readKeptPulseTables(filters) : filters;
    const gated = hasRegate ? addRegate(complete, channels, arr.steadyWrites ? arr.chips!.map((chip) => chip.address) : undefined) : complete;
    return arr.compactColumns ? compactInstrumentColumns(gated) : gated;
  };
  /** The write order of `player.steady_writes` and `player.gate_first`, the same in a PRG and a game build. */
  const ordered = (code: string): string => arr.steadyWrites ? steadyWrites(flattenVoices(skipStillVoices(code, Array.from({ length: channels }, (_, i) => Math.floor(i / 3) * 25 + (i % 3) * 7)), channels), arr.chips!.map((chip) => chip.address), hasRegate, arr.gateFirst, arr.gateLast, arr.writeOrder, arr.fps > HURRIED_CALLS, arr.writeGap) : arr.gateFirst && !(arr.softVolume && arr.chips) ? gateFirst(code) : code;
  if (game) {
    L.push(`game_image_end:`, ...R, `game_ram_end:`);
    if (split) L.push(`* = $${game.dataOrigin!.toString(16).toUpperCase().padStart(4, "0")}`, `game_data:`, ...T, `game_data_end:`);
    return ordered(finish(L.join("\n")));
  }
  if (ua) L.push(ua.bank);
  L.push(`prg_end:`);
  const code = finish(L.join("\n"));
  // Scores before 1.8 keep their bytes.
  const timed = catchesUp(arr) ? withCatchUp(code, arr.callSpacing) : code;
  return ordered(timed);
}

/** Above this many calls per second a single slow call can last longer than the time between two calls. */
const CATCH_UP_CALL_RATE = 90;

/** Most player calls in a row. */
const CATCH_UP_CALLS = 120;

/** Underflows of the timer since the last look, in A with its flags; the places that every call passes have it in line, which saves 12 cycles each. */
const DUE_TICKS = `  ldy $DC06
  tya
  eor #$FF
  sec
  adc due_last
  sty due_last
`;

/**
 * The host acknowledges the timer after the play call, so the timer interrupts that arrive while a call takes too long
 * become one or are lost, and the song falls behind. Timer B of the same CIA counts the underflows of the player's timer.
 * The player plays one call for each of them, also for those that arrive while it catches up, so the song keeps its tempo
 * as long as its calls are fast enough on average. CATCH_UP_CALLS limits the calls in a row, so that a song that is too
 * slow does not block the machine.
 */
const catchesUp = (arr: Arrangement): boolean => Boolean(arr.callSpacing || (arr.fps > CATCH_UP_CALL_RATE && arr.compactColumns));

function withCatchUp(code: string, spacing?: number[]): string {
  const callers = /^( {2}j(?:sr|mp)) play$/gm;
  if (code.split("\nplay:\n").length !== 2 || code.split("\ninit_core:\n").length !== 2 || !callers.test(code)) throw new Error("the player no longer has one play routine with callers");
  // `player.start` rewrites the first instruction of `play`, so the routine keeps its name and its callers move.
  return code.replace(callers, "$1 play_due").replace("\ninit_core:\n", `
init_core:
  pha
  lda #0
  sta $DC0F
  pla
`).replace("\nplay:\n", `
play_due:
  lda $DC0F
  and #$61
  cmp #$41
  beq due_counted
  lda #$FF
  sta $DC06
  sta $DC07
  sta due_last
  lda #$51
  sta $DC0F
${spacing ? `  lda #${spacing[0]}
  sta due_wait
  lda #${1 % spacing.length}
  sta due_next
 ` : ""}  lda #1
  bne due_play
due_counted:
${DUE_TICKS}  bne ${spacing ? "due_spaced" : "due_play"}
  ; The interrupt of a call that was already made up. Without one, another program calls the player at its own pace.
  lda due_more
  bne due_none
  lda #1
due_play:
  sta due_left
  lda #0
  sta due_more
  lda #${CATCH_UP_CALLS}
  sta due_limit
due_again:
  jsr play
  dec due_limit
  beq due_drop
  dec due_left
  bne due_again
  lda $DC0D
; The host reads $DC0D after the play call. An interrupt that comes just before that would be lost, and its call would come
; one distance late. Within 256 cycles of the next interrupt the player waits for it. The count ends the wait when the timer stands.
  lda $DC05
  beq due_wait_next
  ; Every underflow until now is in the count, and the next one is far.
${DUE_TICKS}  bne due_late
  rts
due_late:
  sta due_more
${spacing ? `  jsr due_calls
  beq due_done
` : ""}  sta due_left
  bne due_again
due_none:
  lda #0
  sta due_more
due_done:
  rts
due_wait_next:
  ldx #9
due_close:
  jsr due_ticks
  bne due_late
  dex
  bne due_close
  rts
${spacing ? `due_spaced:
  jsr due_calls
  bne due_play
  beq due_none
; The player calls that are due within the ticks in A, in A.
due_calls:
  tax
  lda #0
  sta due_left
due_tick:
  dec due_wait
  bne due_waits
  inc due_left
  ldy due_next
  lda due_spacing,y
  sta due_wait
  iny
  cpy #${spacing.length}
  bcc due_store
  ldy #0
due_store:
  sty due_next
due_waits:
  dex
  bne due_tick
  lda due_left
  rts
due_spacing: .byte ${spacing.join(",")}
due_wait: .res 1
due_next: .res 1
` : ""}; Underflows since the last look, in A.
due_drop:
due_ticks:
${DUE_TICKS}  rts
due_last: .res 1
due_left: .res 1
due_more: .res 1
due_limit: .res 1
play:
`);
}

const VOICE_VARS = [
  "ptrlo", "ptrhi", "wait", "note", "inst", "ctrl", "ad", "sr", "pwlo", "pwhi", "pwdir", "arppos", "arpcnt", "wtpos", "wtleft", "wtnote",
  "vibph", "vibdel", "vuplo", "vuphi", "vdnlo", "vdnhi", "sofflo", "soffmd", "soffhi", "sstlo", "sstmd", "ssthi", "sdir", "scnt",
];
const GLOBAL_VARS = [
  "g_vol", "g_cutlo", "g_cuthi", "g_edir", "g_mofflo", "g_moffmd", "g_moffhi", "g_mstlo", "g_mstmd", "g_msthi", "g_mcntlo", "g_mcnthi",
  "f_lo", "f_hi", "p0", "p1", "p2", "m_lo", "m_hi", "m_fac", "n_lo", "n_hi", "q0", "q1", "q2", "q3",
  "ma", "mb", "r_lo", "r_hi", "ysave",
  "tmp", "t_lo", "t_hi", "t_xx",
];

// The player. X holds the voice index (0..2) inside the voice routine; Y is scratch.
const PLAYER_CODE = String.raw`
do_install:
  sei
det1:
  lda $D012
det2:
  cmp $D012
  beq det2
  bmi det1
  ldx #0
  cmp #$20
  bcs det_pal
  ldx #1
det_pal:
  lda cia_lo,x
  sta $DC04
  lda cia_hi,x
  sta $DC05
  lda $DC0E
  and #$80
  ora #$11
  sta $DC0E
  txa
  jsr init_core
  ; Move BASIC's program and variables behind the player (like NEW with a raised start of BASIC),
  ; so BASIC stays usable after the SYS returns and new program lines cannot overwrite the player.
  lda #0
  sta prg_end
  sta prg_end+1
  sta prg_end+2
  lda #<(prg_end+1)
  sta $2B
  lda #>(prg_end+1)
  sta $2C
  lda #<(prg_end+3)
  sta $2D
  sta $2F
  sta $31
  lda #>(prg_end+3)
  sta $2E
  sta $30
  sta $32
  lda #<irq
  sta $0314
  lda #>irq
  sta $0315
  cli
  rts

irq:
  jsr play
  jmp $EA31

init:
  lda doc_clock
init_core:
  tax
  lda $01
  pha
  lda #$36
  sta $01
  ldy #95
  cpx #0
  bne ini_ntsc
ini_pal:
  lda pal_lo,y
  sta ftlo,y
  lda pal_hi,y
  sta fthi,y
  dey
  bpl ini_pal
  jmp ini_state
ini_ntsc:
  lda ntsc_lo,y
  sta ftlo,y
  lda ntsc_hi,y
  sta fthi,y
  dey
  bpl ini_ntsc
ini_state:
  lda #0
  ldx #$18
ini_sid:
  sta $D400,x
  dex
  bpl ini_sid
  ldx #vars_end-vars-1
ini_vars:
  sta vars,x
  dex
  bpl ini_vars
  ldx #2
ini_voice:
  lda #1
  sta v_wait,x
  lda start_lo,x
  sta v_ptrlo,x
  lda start_hi,x
  sta v_ptrhi,x
  dex
  bpl ini_voice
  lda #15
  sta g_vol
  jsr env_reset
  pla
  sta $01
  rts

play:
  lda $01
  pha
  lda #$36
  sta $01
  lda ptr
  pha
  lda ptr+1
  pha
  ldx #0
  jsr voice
  ldx #1
  jsr voice
  ldx #2
  jsr voice
  jsr globals
  pla
  sta ptr+1
  pla
  sta ptr
  pla
  sta $01
  rts

fetch:
  ldy #0
  lda (ptr),y
  inc ptr
  bne fetch_x
  inc ptr+1
fetch_x:
  rts

voice:
  dec v_wait,x
  beq v_seq
  jmp v_regs
v_seq:
  lda v_ptrlo,x
  sta ptr
  lda v_ptrhi,x
  sta ptr+1
v_read:
  jsr fetch
  cmp #$60
  bcs v_not_note
  jmp note_on
v_not_note:
  cmp #$A0
  bcs v_not_inst
  sbc #$5F ; carry is clear here, so this subtracts $60
  sta v_inst,x
  jmp v_read
v_not_inst:
  cmp #$E0
  bcs v_cmd
  sbc #$9E ; carry is clear here, so this subtracts $9F (WAIT $A0 = 1 frame)
  sta v_wait,x
  jmp v_save
v_cmd:
  sec
  sbc #$E0
  asl
  tay
  lda cmd_tab+1,y
  pha
  lda cmd_tab,y
  pha
  rts

c_gateoff:
  lda v_ctrl,x
  and #$FE
  sta v_ctrl,x
  jmp v_read
c_hr:
  lda v_ctrl,x
  and #$FE
  sta v_ctrl,x
  lda #0
  sta v_ad,x
  sta v_sr,x
  jmp v_read
c_sr:
  jsr fetch
  sta v_sr,x
  jmp v_read
c_vol:
  jsr fetch
  sta g_vol
  jmp v_read
c_waitl:
  jsr fetch
  sta v_wait,x
  jmp v_save
c_fmod:
  jsr fetch
  sta g_mstlo
  jsr fetch
  sta g_mstmd
  jsr fetch
  sta g_msthi
  jsr fetch
  sta g_mcntlo
  jsr fetch
  sta g_mcnthi
  lda #0
  sta g_mofflo
  sta g_moffmd
  sta g_moffhi
  jmp v_read
c_loop:
  lda start_lo,x
  sta ptr
  lda start_hi,x
  sta ptr+1
  cpx #0
  bne c_loop_x
  jsr env_reset
c_loop_x:
  jmp v_read

; the filter sweep restarts with the song so every pass sounds the same
env_reset:
  lda fenv_init
  sta g_cutlo
  lda fenv_init+1
  sta g_cuthi
  lda fenv_init+2
  sta g_edir
  rts

v_save:
  lda ptr
  sta v_ptrlo,x
  lda ptr+1
  sta v_ptrhi,x
  jmp v_regs

; ---- note on: A = note index ----
note_on:
  sta v_note,x
  ldy v_inst,x
  lda i_ad,y
  sta v_ad,x
  lda i_sr,y
  sta v_sr,x
  lda i_wave,y
  ora #1
  sta v_ctrl,x
  lda i_wtlen,y
  beq vn_table_done
  lda #0
  sta v_wtpos,x
  lda i_wtst,y
  tay
  lda wt_frames,y
  sta v_wtleft,x
vn_table_done:
  lda i_pwlo,y
  sta v_pwlo,x
  lda i_pwhi,y
  sta v_pwhi,x
  lda i_arpspd,y
  sta v_arpcnt,x
  lda i_vibdel,y
  sta v_vibdel,x
  lda i_slspd,y
  sta v_scnt,x
  lda #0
  sta v_pwdir,x
  sta v_arppos,x
  sta v_vibph,x
  sta v_vuplo,x
  sta v_vuphi,x
  sta v_vdnlo,x
  sta v_vdnhi,x
  ; vibrato amplitudes above and below the note: ft[n] * mant >> (8 + shift)
  lda i_vupm,y
  beq vn_slide
  ldy v_note,x
  lda ftlo,y
  sta m_lo
  lda fthi,y
  sta m_hi
  ldy v_inst,x
  lda i_vupm,y
  sta m_fac
  jsr mul
  lda i_vupsh,y
  jsr shr_p
  lda p1
  sta v_vuplo,x
  lda p2
  sta v_vuphi,x
  lda i_vdnm,y
  sta m_fac
  jsr mul
  lda i_vdnsh,y
  jsr shr_p
  lda p1
  sta v_vdnlo,x
  lda p2
  sta v_vdnhi,x
vn_slide:
  ldy v_inst,x
  lda i_slsemi,y
  bne vn_sl_on
  jmp v_read
vn_sl_on:
  ; the slide starts at note - semis (the compiler checks that it is in range)
  sta tmp
  lda v_note,x
  sec
  sbc tmp
  tay
  lda tmp
  bmi vn_sl_above
  ; start below: magnitude = ft[note] - ft[start]
  lda #0
  sta v_sdir,x
  sty tmp
  ldy v_note,x
  sec
  lda ftlo,y
  ldy tmp
  sbc ftlo,y
  sta m_lo
  ldy v_note,x
  lda fthi,y
  ldy tmp
  sbc fthi,y
  sta m_hi
  jmp vn_sl_step
vn_sl_above:
  ; start above: magnitude = ft[start] - ft[note]
  lda #1
  sta v_sdir,x
  sty tmp
  sec
  lda ftlo,y
  ldy v_note,x
  sbc ftlo,y
  sta m_lo
  ldy tmp
  lda fthi,y
  ldy v_note,x
  sbc fthi,y
  sta m_hi
vn_sl_step:
  ; offset = magnitude (16.8 fixed point); step per frame = magnitude * round(65536 / speed) / 256
  lda #0
  sta v_sofflo,x
  lda m_lo
  sta v_soffmd,x
  lda m_hi
  sta v_soffhi,x
  ldy v_inst,x
  lda i_slreclo,y
  sta n_lo
  lda i_slrechi,y
  sta n_hi
  jsr mul16
  lda q1
  sta v_sstlo,x
  lda q2
  sta v_sstmd,x
  lda q3
  sta v_ssthi,x
  jmp v_read

; ---- per-frame register output ----
v_regs:
  ldy v_inst,x
  lda i_arplen,y
  beq vr_noarp
  lda i_arpst,y
  clc
  adc v_arppos,x
  tay
  lda arptab,y
  clc
  adc v_note,x
  jmp vr_note
vr_noarp:
  lda v_note,x
vr_note:
  sta tmp
  ldy v_inst,x
  lda i_wtlen,y
  beq vr_plain_note
  lda i_wtst,y
  clc
  adc v_wtpos,x
  tay
  lda wt_ctrl,y
  sta v_ctrl,x
  lda wt_mode,y
  beq vr_plain_note
  cmp #1
  bne vr_abs_table_note
  lda v_note,x
  clc
  adc wt_note,y
  jmp vr_table_note
vr_abs_table_note:
  lda wt_note,y
vr_table_note:
  tay
  lda ftlo,y
  sta f_lo
  lda fthi,y
  sta f_hi
  jmp vr_write
vr_plain_note:
  lda tmp
  tay
  lda ftlo,y
  sta f_lo
  lda fthi,y
  sta f_hi
  ; slide: the remaining offset, applied below or above the note
  lda v_scnt,x
  bne vr_sl_on
  jmp vr_vib
vr_sl_on:
  lda v_soffmd,x
  sta t_lo
  lda v_soffhi,x
  sta t_hi
vr_sl_apply:
  lda v_sdir,x
  bne vr_sl_up
  sec
  lda f_lo
  sbc t_lo
  sta f_lo
  lda f_hi
  sbc t_hi
  sta f_hi
  bcs vr_vib
  lda #0
  sta f_lo
  sta f_hi
  jmp vr_vib
vr_sl_up:
  clc
  lda f_lo
  adc t_lo
  sta f_lo
  lda f_hi
  adc t_hi
  sta f_hi
  bcc vr_vib
  lda #$FF
  sta f_lo
  sta f_hi
vr_vib:
  lda v_vuplo,x
  ora v_vuphi,x
  beq vr_novib
  lda v_vibdel,x
  beq vr_vib_on
vr_novib:
  jmp vr_write
vr_vib_on:
  lda v_vibph,x
  and #$7F
  cmp #$40
  bcc vr_tri
  eor #$7F
vr_tri:
  asl
  sta m_fac
  lda v_vibph,x
  bmi vr_vib_dn
  lda v_vuplo,x
  sta m_lo
  lda v_vuphi,x
  sta m_hi
  jsr mul
  asl p0
  rol p1
  rol p2
  ; add round(amplitude * tri / 128): the carry holds the rounding bit
  lda p0
  cmp #$80
  lda f_lo
  adc p1
  sta f_lo
  lda f_hi
  adc p2
  sta f_hi
  bcc vr_write
  lda #$FF
  sta f_lo
  sta f_hi
  jmp vr_write
vr_vib_dn:
  lda v_vdnlo,x
  sta m_lo
  lda v_vdnhi,x
  sta m_hi
  jsr mul
  asl p0
  rol p1
  rol p2
  ; subtract round(amplitude * tri / 128): a clear carry borrows the rounding bit
  lda #$7F
  cmp p0
  lda f_lo
  sbc p1
  sta f_lo
  lda f_hi
  sbc p2
  sta f_hi
  bcs vr_write
  lda #0
  sta f_lo
  sta f_hi
vr_write:
  ldy voff,x
  lda f_lo
  sta $D400,y
  lda f_hi
  sta $D401,y
  lda v_pwlo,x
  sta $D402,y
  lda v_pwhi,x
  sta $D403,y
  lda v_ad,x
  sta $D405,y
  lda v_sr,x
  sta $D406,y
  lda v_ctrl,x
  sta $D404,y

vr_after_write:
; ---- advance modulators for the next frame ----
  ldy v_inst,x
  lda i_arplen,y
  beq va_slide
  dec v_arpcnt,x
  bne va_slide
  lda i_arpspd,y
  sta v_arpcnt,x
  lda v_arppos,x
  clc
  adc #1
  cmp i_arplen,y
  bcc va_arp_ok
  lda #0
va_arp_ok:
  sta v_arppos,x
va_slide:
  lda v_scnt,x
  beq va_vib
  dec v_scnt,x
  sec
  lda v_sofflo,x
  sbc v_sstlo,x
  sta v_sofflo,x
  lda v_soffmd,x
  sbc v_sstmd,x
  sta v_soffmd,x
  lda v_soffhi,x
  sbc v_ssthi,x
  sta v_soffhi,x
  bcs va_vib
  lda #0
  sta v_soffmd,x
  sta v_soffhi,x
va_vib:
  lda v_vibdel,x
  beq va_vib_run
  dec v_vibdel,x
  jmp va_pw
va_vib_run:
  lda v_vibph,x
  clc
  adc i_vibrate,y
  sta v_vibph,x
va_pw:
  lda i_pwslo,y
  ora i_pwshi,y
  beq va_done
  lda v_pwdir,x
  bne va_pw_down
  clc
  lda v_pwlo,x
  adc i_pwslo,y
  sta v_pwlo,x
  lda v_pwhi,x
  adc i_pwshi,y
  sta v_pwhi,x
  cmp i_pwmaxhi,y
  bcc va_done
  bne va_pw_max
  lda v_pwlo,x
  cmp i_pwmaxlo,y
  bcc va_done
va_pw_max:
  lda i_pwmaxlo,y
  sta v_pwlo,x
  lda i_pwmaxhi,y
  sta v_pwhi,x
  lda #1
  sta v_pwdir,x
  rts
va_pw_down:
  sec
  lda v_pwlo,x
  sbc i_pwslo,y
  sta v_pwlo,x
  lda v_pwhi,x
  sbc i_pwshi,y
  sta v_pwhi,x
  bcc va_pw_min
  cmp i_pwminhi,y
  bcc va_pw_min
  bne va_done
  lda v_pwlo,x
  cmp i_pwminlo,y
  beq va_pw_min
  bcs va_done
va_pw_min:
  lda i_pwminlo,y
  sta v_pwlo,x
  lda i_pwminhi,y
  sta v_pwhi,x
  lda #0
  sta v_pwdir,x
va_done:
  lda i_wtlen,y
  beq va_return
  dec v_wtleft,x
  bne va_return
  lda v_wtpos,x
  clc
  adc #1
  cmp i_wtlen,y
  bcc va_wt_next
  lda i_wtlp,y
  sta v_wtpos,x
  jmp va_wt_load
va_wt_next:
  sta v_wtpos,x
va_wt_load:
  lda i_wtst,y
  clc
  adc v_wtpos,x
  tay
  lda wt_frames,y
  sta v_wtleft,x
va_return:
  rts

;  ---- p2:p1 = round(p2:p1:p0 / 2^(8 + A)) (A = 0..15) ----
shr_p:
  sta tmp
shr_l:
  lda tmp
  beq shr_x
  lsr p2
  ror p1
  ror p0
  dec tmp
  jmp shr_l
shr_x:
  lda p0
  cmp #$80
  lda p1
  adc #0
  sta p1
  lda p2
  adc #0
  sta p2
  rts

; ---- 8x8 multiply: ma * mb -> r_hi:r_lo, using a*b = sq(a+b) - sq(|a-b|) with sq(x) = floor(x*x/4) ----
; Clobbers A and Y; preserves X, ma and mb.
mul8:
  lda ma
  clc
  adc mb
  tay
  bcc mul8_low
  lda sq_lo+256,y
  sta r_lo
  lda sq_hi+256,y
  sta r_hi
  jmp mul8_diff
mul8_low:
  lda sq_lo,y
  sta r_lo
  lda sq_hi,y
  sta r_hi
mul8_diff:
  lda ma
  sec
  sbc mb
  bcs mul8_pos
  eor #$FF
  adc #1
mul8_pos:
  tay
  sec
  lda r_lo
  sbc sq_lo,y
  sta r_lo
  lda r_hi
  sbc sq_hi,y
  sta r_hi
  rts

; ---- 16x8 multiply: m_hi:m_lo * m_fac -> p2:p1:p0 (preserves X, Y and m) ----
mul:
  sty ysave
  lda m_fac
  sta mb
  lda m_lo
  sta ma
  jsr mul8
  lda r_lo
  sta p0
  lda r_hi
  sta p1
  lda m_hi
  sta ma
  jsr mul8
  clc
  lda p1
  adc r_lo
  sta p1
  lda r_hi
  adc #0
  sta p2
  ldy ysave
  rts

; ---- 16x16 multiply: m_hi:m_lo * n_hi:n_lo -> q3:q2:q1:q0 (preserves X, Y, m and n) ----
mul16:
  sty ysave
  lda m_lo
  sta ma
  lda n_lo
  sta mb
  jsr mul8
  lda r_lo
  sta q0
  lda r_hi
  sta q1
  lda m_hi
  sta ma
  jsr mul8
  clc
  lda q1
  adc r_lo
  sta q1
  lda r_hi
  adc #0
  sta q2
  lda n_hi
  sta mb
  jsr mul8
  clc
  lda q2
  adc r_lo
  sta q2
  lda r_hi
  adc #0
  sta q3
  lda m_lo
  sta ma
  jsr mul8
  clc
  lda q1
  adc r_lo
  sta q1
  lda q2
  adc r_hi
  sta q2
  lda q3
  adc #0
  sta q3
  ldy ysave
  rts

; ---- filter, routing and volume ----
globals:
  ; cutoff = sweep position (unsigned 16-bit) + filter_mod offset (signed 24-bit), clamped to 0..2047 x 32
  clc
  lda g_cutlo
  adc g_mofflo
  sta t_lo
  lda g_cuthi
  adc g_moffmd
  sta t_hi
  lda #0
  adc g_moffhi
  sta t_xx
  bmi gl_low
  beq gl_out
  lda #$E0
  sta t_lo
  lda #$FF
  sta t_hi
  jmp gl_out
gl_low:
  lda #0
  sta t_lo
  sta t_hi
gl_out:
  lda t_lo
  lsr
  lsr
  lsr
  lsr
  lsr
  sta $D415
  lda t_hi
  sta $D416
  lda #0
  sta tmp
  ldx #2
gl_route:
  ldy v_inst,x
  lda i_filt,y
  beq gl_route_n
  lda vbit,x
  ora tmp
  sta tmp
gl_route_n:
  dex
  bpl gl_route
  lda tmp
  ora res_route
  sta $D417
  lda g_vol
  ora fmode
  sta $D418
  ; filter ramp from filter_mod
  lda g_mcntlo
  ora g_mcnthi
  beq gl_env
  clc
  lda g_mofflo
  adc g_mstlo
  sta g_mofflo
  lda g_moffmd
  adc g_mstmd
  sta g_moffmd
  lda g_moffhi
  adc g_msthi
  sta g_moffhi
  lda g_mcntlo
  bne gl_dec
  dec g_mcnthi
gl_dec:
  dec g_mcntlo
gl_env:
  lda fenv_step
  ora fenv_step+1
  beq gl_done
  lda g_edir
  bne gl_env_down
  clc
  lda g_cutlo
  adc fenv_step
  sta g_cutlo
  lda g_cuthi
  adc fenv_step+1
  sta g_cuthi
  bcs gl_env_top
  cmp fenv_max+1
  bcc gl_done
  bne gl_env_top
  lda g_cutlo
  cmp fenv_max
  bcc gl_done
gl_env_top:
  lda fenv_max
  sta g_cutlo
  lda fenv_max+1
  sta g_cuthi
  lda #1
  sta g_edir
  rts
gl_env_down:
  sec
  lda g_cutlo
  sbc fenv_step
  sta g_cutlo
  lda g_cuthi
  sbc fenv_step+1
  sta g_cuthi
  bcc gl_env_bot
  cmp fenv_min+1
  bcc gl_env_bot
  bne gl_done
  lda g_cutlo
  cmp fenv_min
  beq gl_env_bot
  bcs gl_done
gl_env_bot:
  lda fenv_min
  sta g_cutlo
  lda fenv_min+1
  sta g_cuthi
  lda #0
  sta g_edir
gl_done:
  rts
`;

// Both tables use the same cursor and signed arithmetic. A zero counter holds the
// previous register value. A new note seeds the cursor so its first call enters row 0.
/**
 * Places the tables of all instruments one after the other. The player addresses at most 255 steps per kind. Only when
 * the plain layout exceeds that, instruments share equal runs of steps: a variant that differs in its envelope, its
 * accent or its other tables then costs no table steps. Scores that fit keep the plain layout and therefore their bytes.
 */
export function layOutTables<T>(tables: readonly (readonly T[])[], groups: readonly string[] = []): { rows: T[]; starts: number[] } {
  const place = (share: boolean) => {
    const rows: T[] = [];
    const keys: string[] = [];
    const starts = tables.map(() => 0);
    // Long tables first, so that a table that is part of another finds it.
    const order = tables.map((_, i) => i);
    if (share) order.sort((a, b) => tables[b]!.length - tables[a]!.length || a - b);
    for (const i of order) {
      const table = tables[i]!;
      if (!table.length) continue;
      if (share) {
        const own = table.map((row) => `${groups[i] ?? ""}${JSON.stringify(row)}`);
        let at = keys.findIndex((_, s) => s + own.length <= keys.length && own.every((key, k) => keys[s + k] === key));
        if (at < 0) {
          // The end of the rows placed so far may already hold the first steps of this table.
          let overlap = Math.min(own.length - 1, keys.length);
          while (overlap > 0 && !own.slice(0, overlap).every((key, k) => keys[keys.length - overlap + k] === key)) overlap -= 1;
          at = keys.length - overlap;
          rows.push(...table.slice(overlap));
          keys.push(...own.slice(overlap));
        }
        starts[i] = at;
      } else {
        starts[i] = rows.length;
        rows.push(...table);
      }
    }
    return { rows, starts };
  };
  const plain = place(false);
  return plain.rows.length > 255 ? place(true) : plain;
}

function registerTableCode(prefix: "pt" | "ft", value: "pw" | "cut", min: number, max: number, cadence = false, wrap = false, fraction = false): string {
  return `
${prefix}_tick:
  lda v_${prefix}left,x
  bne ${prefix}_running
  rts
${prefix}_running:
  dec v_${prefix}left,x
  bne ${prefix}_current
  ldy v_inst,x
  lda v_${prefix}pos,x
  clc
  adc #1
  cmp i_${prefix}len,y
  bcc ${prefix}_next
  lda i_${prefix}lp,y
  cmp #$FF
  bne ${prefix}_next
  rts
${prefix}_next:
  sta v_${prefix}pos,x
  clc
  adc i_${prefix}st,y
  tay
  lda ${prefix}_frames,y
  sta v_${prefix}left,x
${cadence ? `  lda ${prefix}_cadence,y
  sta v_${prefix}clock,x
` : ""}  jmp ${prefix}_step
${prefix}_current:
${cadence ? `  dec v_${prefix}clock,x
  beq ${prefix}_advance
  rts
${prefix}_advance:
` : ""}  ldy v_inst,x
  lda i_${prefix}st,y
  clc
  adc v_${prefix}pos,x
  tay
${cadence ? `  lda ${prefix}_cadence,y
  sta v_${prefix}clock,x
` : ""}${prefix}_step:
${prefix === "ft" ? `  lda ft_res,y
  cmp #$FF
  beq ft_keep_res
  sta v_ftres,x
ft_keep_res:
  lda ft_type,y
  bmi ft_keep_type
  sta v_fttype,x
ft_keep_type:
` : ""}  lda ${prefix}_add,y
  beq ${prefix}_set
  clc
${fraction ? `  lda v_ptfrac,x
  adc pt_frac,y
  sta v_ptfrac,x
` : ""}  lda v_${value}lo,x
  adc ${prefix}_lo,y
  sta t_lo
  lda v_${value}hi,x
  adc ${prefix}_hi,y
${wrap ? `  pha
  lda ${prefix}_wrap,y
  beq ${prefix}_nowrap
  pla
  and #$${hex2(max >> 8)}
  tay
  lda t_lo
  jmp ${prefix}_write
${prefix}_nowrap:
  pla
` : ""}  bmi ${prefix}_min
  cmp #>${max}
  bcc ${prefix}_sum
  bne ${prefix}_max
  tay
  lda t_lo
  cmp #<${max}
  bcc ${prefix}_write
${prefix}_max:
  lda #<${max}
  ldy #>${max}
  bne ${prefix}_write
${prefix}_min:
  lda #${min}
  ldy #0
  jmp ${prefix}_write
${prefix}_sum:
  tay
  lda t_lo
${min ? `  bne ${prefix}_write
  cpy #0
  bne ${prefix}_write
  lda #${min}
` : ""}  jmp ${prefix}_write
${prefix}_set:
${fraction ? `  lda pt_frac,y
  sta v_ptfrac,x
` : ""}  lda ${prefix}_lo,y
  sta v_${value}lo,x
  lda ${prefix}_hi,y
  sta v_${value}hi,x
  rts
${prefix}_write:
  sta v_${value}lo,x
  tya
  sta v_${value}hi,x
  rts
`;
}

// A generated piece plays once. Stop writing the SID after the last score tick
// and detach the IRQ only when running as the installed PRG.
const PLAY_ONCE_CODE = String.raw`
play_once:
  lda song_left
  ora song_left+1
  ora song_left+2
  bne play_once_running
  rts
play_once_running:
  lda song_left
  bne play_once_low
  lda song_left+1
  bne play_once_mid
  dec song_left+2
play_once_mid:
  dec song_left+1
play_once_low:
  dec song_left
  lda song_left
  ora song_left+1
  ora song_left+2
  beq finish_song
  jmp play_tick
finish_song:
  lda $01
  pha
  lda #$36
  sta $01
  lda #0
  sta $D404
  sta $D40B
  sta $D412
  sta $D417
  lda #$0F
  sta $D418
  lda $0314
  cmp #<irq
  bne finish_done
  lda $0315
  cmp #>irq
  bne finish_done
  lda #$31
  sta $0314
  lda #$EA
  sta $0315
  ; Restore the 60 Hz KERNAL jiffy clock.
  ldx #0
  lda $02A6
  bne finish_latch
  inx
finish_latch:
  lda kernal_cia_lo,x
  sta $DC04
  lda kernal_cia_hi,x
  sta $DC05
finish_done:
  pla
  sta $01
  rts
kernal_cia_lo: .byte <16420, <17044
kernal_cia_hi: .byte >16420, >17044
song_left: .res 3
`;

const LEGATO_CODE = String.raw`
c_legato:
  jsr fetch
  sta v_note,x
  lda #0
  sta v_scnt,x
  jmp v_read
`;

const PORTAMENTO_CODE = String.raw`
; Each clock has five bytes of glide data, prepared by the compiler.
c_portamento:
  jsr fetch
  sta v_scnt,x
  jsr fetch
  sta v_sdir,x
  lda port_clock
  beq port_load
  jsr port_skip
port_load:
  lda #0
  sta v_sofflo,x
  jsr fetch
  sta v_soffmd,x
  jsr fetch
  sta v_soffhi,x
  jsr fetch
  sta v_sstlo,x
  jsr fetch
  sta v_sstmd,x
  jsr fetch
  sta v_ssthi,x
  lda port_clock
  bne port_done
  jsr port_skip
port_done:
  jmp v_read
port_skip:
  clc
  lda ptr
  adc #5
  sta ptr
  bcc port_skip_done
  inc ptr+1
port_skip_done:
  rts
port_clock: .byte 0
`;

/** Cycles of `port_fold`: the pitch of the slide and the 24-bit division of the new step. */
const PORT_FOLD_CYCLES = 1_500;

// A glide of a legato note ends on the pitch of its note. The distance that a free slide has covered becomes part of the
// glide, which therefore starts where the voice sounds, and the slide's offset is cleared.
const PORT_FOLD_CODE = String.raw`
port_fold:
  lda #0
  sta v_fslong,x
  lda v_sdir,x
  sta pf_flags
  and #1
  sta v_sdir,x
  lda v_fso0,x
  ora v_fso1,x
  ora v_fso2,x
  bne pf_on
  rts
pf_on:
  lda pf_flags
  and #4
  beq pf_heard
  ; slide_from and bend start at the pitch they name: only the slide's distance goes
  lda #0
  sta v_fso0,x
  sta v_fso1,x
  sta v_fso2,x
  rts
pf_heard:
  ldy v_note,x
  lda v_sdir,x
  beq pf_below
  clc
  lda ftlo,y
  adc v_soffmd,x
  sta pf_lo
  lda fthi,y
  adc v_soffhi,x
  sta pf_hi
  jmp pf_slid
pf_below:
  sec
  lda ftlo,y
  sbc v_soffmd,x
  sta pf_lo
  lda fthi,y
  sbc v_soffhi,x
  sta pf_hi
pf_slid:
  clc
  lda pf_lo
  adc v_fso0,x
  sta pf_lo
  lda pf_hi
  adc v_fso1,x
  sta pf_hi
  lda v_fso2,x
  adc #0
  beq pf_pitch
  ; past 0 or 65535: a wrapping slide goes round, any other stays at the end
  sta pf_over
  ldy v_inst,x
  lda i_fswr,y
  bne pf_pitch
  lda #$FF
  ldy pf_over
  bpl pf_limit
  lda #0
pf_limit:
  sta pf_lo
  sta pf_hi
pf_pitch:
  ; the new offset is the distance from the note
  ldy v_note,x
  lda #1
  sta v_sdir,x
  sec
  lda pf_lo
  sbc ftlo,y
  sta v_soffmd,x
  lda pf_hi
  sbc fthi,y
  sta v_soffhi,x
  bcs pf_clear
  lda #0
  sta v_sdir,x
  sec
  sbc v_soffmd,x
  sta v_soffmd,x
  lda #0
  sbc v_soffhi,x
  sta v_soffhi,x
pf_clear:
  lda #0
  sta v_sofflo,x
  sta v_fso0,x
  sta v_fso1,x
  sta v_fso2,x
  lda pf_flags
  and #2
  beq pf_step
  ; fixed step: va_slide counts on until the note is reached
  lda #1
  sta v_fslong,x
  lda v_scnt,x
  bne pf_rate_done
  inc v_scnt,x
pf_rate_done:
  rts
pf_step:
  ; step = offset * 256 / count
  lda #0
  sta v_sstlo,x
  lda v_soffmd,x
  sta v_sstmd,x
  lda v_soffhi,x
  sta v_ssthi,x
  lda #0
  ldy #24
pf_bit:
  asl v_sstlo,x
  rol v_sstmd,x
  rol v_ssthi,x
  rol
  bcs pf_take
  cmp v_scnt,x
  bcc pf_next
pf_take:
  sbc v_scnt,x
  inc v_sstlo,x
pf_next:
  dey
  bne pf_bit
  rts
pf_flags: .res 1
pf_over: .res 1
pf_lo: .res 1
pf_hi: .res 1
`;

const PULSE_TABLE_CODE = String.raw`
pt_start:
  lda #$FF
  sta v_ptpos,x
  ldy v_inst,x
  lda i_ptlen,y
  beq pt_stop
  lda #1
  bne pt_counter
pt_stop:
  lda #0
pt_counter:
  sta v_ptleft,x
  rts
`;

const FILTER_TABLE_CODE = String.raw`
ft_start:
  ldy v_inst,x
  lda i_ftlen,y
  beq ft_stop
  lda vbit,x
  ora g_ftactive
  sta g_ftactive
  ; Each voice remembers which voices started more recently. Inactive voices
  ; are masked out, so the next most recent active note can take over.
  lda vbit,x
  ldy #2
ft_mark_newer:
  ora v_ftnewer,y
  sta v_ftnewer,y
  lda vbit,x
  dey
  bpl ft_mark_newer
  lda #0
  sta v_ftnewer,x
  sta v_cutlo,x
  sta v_cuthi,x
  lda #$80
  sta v_ftres,x
  lda #$10
  sta v_fttype,x
  lda #$FF
  sta v_ftpos,x
  lda #1
  sta v_ftleft,x
  rts
ft_stop:
  lda vbit,x
  eor #$FF
  and g_ftactive
  sta g_ftactive
  rts

ft_globals:
  ldx #2
ft_voice:
  lda vbit,x
  and g_ftactive
  beq ft_next_voice
  jsr ft_tick
  lda v_ftnewer,x
  and g_ftactive
  bne ft_next_voice
  lda v_cutlo,x
  and #7
  sta $D415
  lda v_cutlo,x
  sta t_lo
  lda v_cuthi,x
  lsr
  ror t_lo
  lsr
  ror t_lo
  lsr
  ror t_lo
  lda t_lo
  sta $D416
  lda v_ftres,x
  ora g_ftactive
  sta $D417
  lda v_fttype,x
  ora g_vol
  sta $D418
ft_next_voice:
  dex
  bpl ft_voice
  rts
`;

function pushByteRows(out: string[], label: string, items: string[], perLine = 16): void {
  out.push(`${label}:`);
  for (let i = 0; i < items.length; i += perLine) {
    out.push(`  .byte ${items.slice(i, i + perLine).join(",")}`);
  }
}

function hex2(n: number): string {
  return (n & 0xff).toString(16).toUpperCase().padStart(2, "0");
}
