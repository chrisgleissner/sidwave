// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.

// reconstructSid: trace a SID tune, recover a SIDWave score, compile it, trace it again and compare the two
// traces call by call (F-diff).

import { sampleShifts } from "./sampleTiming.js";
import { attacksOf, envelopeStarts, type Attack } from "../replica/attacks.js";
import { WHOLE_TUNE_RECORDS } from "../engine/types.js";
import YAML from "yaml";
import { formatSidwave } from "../format/sidwaveFormat.js";
import { MAX_SAMPLE_BYTES, findSampleStream, recoverSamples, withoutStream, type RecoveredSamples, type SampleStream } from "./oscillatorSamples.js";
import { parseSidFile, type SidFile } from "../sidFile.js";
import { SidwaveValidationError, parseSidwave, type WriteOrder } from "../sidwave.js";
import { compileSidwaveBytes } from "../sidwaveOps.js";
import { checkSidwaveCompiles, lateCallShare } from "../sidwaveCompiler.js";
import { psidClock, type SidEngine, type TraceResult } from "../engine/libsidplayfp.js";
import { fdiff, REGISTER_CLASSES, type FDiffResult, type RegisterClass } from "./fdiff.js";
import { buildIr, joinBusyVoices, joinCalls, type FrameIr, type IrCall, type IrOptions, type IrClock } from "./ir.js";
import { CALL_RATE_TOLERANCE, callGrid, leadingCalls, recoverScore, turned, withGlobalTable, type LanguageExtension, type RecoveredScore, type RecoverOptions, type UnsupportedFeature } from "./recover.js";

/** What a user needs to know about a recovered score that does not fit one call period at 1 MHz. */
export const TURBO_MESSAGE = "does not run at 1 MHz; the saved file needs `cpu: turbo` and Ultimate Turbo Registers";

/** The score text with `cpu: turbo` added as a top-level field (a warning comment precedes it). */
export function withTurbo(text: string): string {
  return `${text.replace(/\n*$/, "\n")}# Warning: ${TURBO_MESSAGE}.\ncpu: turbo\n`;
}

/** The longest horizon when the caller gives none: the design's 180 s cap. */
export const DEFAULT_HORIZON_SECONDS = 180;

export interface ReconstructOptions {
  /** Subtune, 1-based as in the PSID header. Default: the header's start song. */
  song?: number;
  /** Horizon in seconds. Default 180. */
  seconds?: number;
  engine: SidEngine;
  /** Recover what a listener hears, as a SIDWave 1.8 score; see RecoverOptions.audible. */
  audible?: boolean;
  title?: string;
  /**
   * "staged" (default): the recompiled score is traced for the first PROBE_SECONDS first; the retrace over the whole horizon
   * runs only when that probe is register-state exact or strict exact. "full": always trace the whole horizon.
   * Emulating both traces is most of the CPU time of a reconstruction, and a score that differs in the first seconds
   * rarely matches later.
   */
  verify?: "staged" | "full";
}

/** Seconds of the first, cheap verification trace of the recompiled score. */
export const PROBE_SECONDS = 10;

function recoverySummary(recovered: RecoveredScore): ReconstructReport["recovery"] {
  return {
    speed: recovered.speed, tempo: recovered.tempo, firstCall: recovered.firstCall, rows: recovered.rows, callGrid: recovered.callGrid,
    tuningCents: recovered.tuningCents, noteCount: recovered.noteCount, phantomNotes: recovered.phantomNotes, instrumentCount: recovered.instrumentCount,
    patternCount: recovered.patternCount, structure: recovered.structure, tuningEvidence: recovered.tuningEvidence,
    languageVersion: recovered.languageVersion, softStartOff: recovered.softStartOff,
  };
}

/**
 * How far a candidate score is from the tune: its register-class differences, with every call of the tune that was not
 * compared counted as differing in all classes. Without that term a recompiled trace that loses the call alignment, and so
 * compares almost nothing, would look closest.
 */
export function candidateCost(fd: { differingCalls: number; comparedCalls: number; expectedCalls: number }): number {
  return fd.differingCalls + REGISTER_CLASSES.length * Math.max(0, fd.expectedCalls - fd.comparedCalls);
}

/** The calls of an IR that start within `seconds` of the call at `first` (the alignment point), together with the calls before it. */
export function trimIr(ir: FrameIr, first: number, seconds: number): FrameIr {
  const base = ir.calls[Math.min(first, ir.calls.length - 1)]?.startCycle ?? 0;
  const limit = base + seconds * ir.clockHz;
  let end = ir.calls.length;
  for (let i = Math.max(0, first); i < ir.calls.length; i++) if (ir.calls[i]!.startCycle > limit) { end = i; break; }
  return { ...ir, calls: ir.calls.slice(0, end) };
}

export interface FDiffSummary {
  /** The alignment that gave the fewest differing calls: first compared call of the original and of the recompiled trace. */
  alignment: { expectedCall: number; observedCall: number };
  /** True when the alignment is the standard one: the init call of each trace skipped. Any other alignment is never a strict pass. */
  standardAlignment: boolean;
  /** False when the recovered score did not compile; the classes then count every compared call as differing. */
  compileOk: boolean;
  equal: boolean;
  comparedCalls: number;
  expectedCalls: number;
  observedCalls: number;
  /** Sum over the classes of the calls that differ in that class: a call that differs in two classes counts twice. */
  differingCalls: number;
  /** Number of compared calls with a difference in any class (each call counted once). Use "K of M calls differ" with this and comparedCalls. */
  callsWithDifference: number;
  classes: Record<RegisterClass, { differingCalls: number; matchShare: number; first?: { call: number; timeSeconds: number; voice?: number; register?: number; expected?: number; observed?: number } }>;
  first?: { class: RegisterClass; call: number; timeSeconds: number; voice?: number; register?: number; expected?: number; observed?: number; detail?: string };
  callCountMismatch?: { expected: number; observed: number };
}

export interface ReconstructReport {
  horizon: { seconds: number; cycles: number; calls: number; clock: IrClock; song: number };
  callRate: { periodCycles: number; callsPerFrame: number; callsPerFrameExact: number; irregularShare: number };
  unsupported: UnsupportedFeature[];
  /** F-diff of the complete IRs: register state, in-call control write order, call timing. */
  fdiff: FDiffSummary;
  /** F-diff of the register state after each call only: in-call control write order is ignored. A tune that does not rewrite the control register in every call still matches here. */
  fdiffState: FDiffSummary;
  /**
   * Strict verdict: the recovered score compiled, the standard alignment was used, the call counts match and the
   * complete F-diff (register state, in-call order of control writes, call timing) shows no difference. The exit code
   * of `sidwave reconstruct` follows this value.
   */
  strictExact: boolean;
  /**
   * Secondary, weaker value: the register state after every call matches in every class except call timing.
   * It ignores (1) the order and number of control-register writes inside a call, so a test-bit pulse ($09 then $41)
   * equals a single $41 write, although the two sound different, (2) which registers a call writes, and (3) the
   * cycle at which each call starts. Do not read it as audio equality.
   */
  registerStateExact: boolean;
  languageExtensions: LanguageExtension[];
  recovery: Pick<RecoveredScore, "speed" | "tempo" | "firstCall" | "rows" | "callGrid" | "tuningCents" | "noteCount" | "phantomNotes" | "instrumentCount" | "patternCount" | "structure" | "tuningEvidence" | "languageVersion" | "softStartOff">;
  /**
   * Present when the recovered score fails validation or compilation: a defect of the recovery (it must never return such a
   * score) or a language limit it did not respect. `field` is the path of the offending field when the message names one.
   */
  internalError?: { field?: string; message: string };
  /** How far the recompiled score was verified: the whole horizon, or only the first `probeSeconds` because the probe already differed. */
  verification?: { mode: "full" | "probe"; seconds: number };
  compile?: {
    ok: boolean;
    error?: string;
    /** The compiler's message when the recovered score needs more cycles per call than 1 MHz allows; the score was then compiled with `cpu: turbo`. */
    cycleBudgetExceeded?: string;
    /**
     * Present when the recovered score does not run at 1 MHz. The returned score text then carries `cpu: turbo` so that the
     * file compiles as it is; it needs Ultimate Turbo Registers on hardware. Such a result is never a strict match and is
     * left out of the A1 counts.
     */
    turboFallback?: { scoreIncludesTurbo: true; message: string };
  };
}

/** Wall time (ms) and process CPU time (ms) of the phases of reconstructSid. CPU time covers the whole process, so concurrent work in the same process is included. */
export interface ReconstructTimings {
  traceMs: number;
  irMs: number;
  recoverMs: number;
  compileMs: number;
  retraceMs: number;
  fdiffMs: number;
  totalMs: number;
  totalCpuMs: number;
}

export interface ReconstructResult {
  score: string;
  report: ReconstructReport;
  /** The PSID of the recompiled score; absent when the score did not compile. */
  compiled?: Uint8Array;
  timings: ReconstructTimings;
}

export function summariseFdiff(result: FDiffResult, alignment: { expectedCall: number; observedCall: number }, standardAlignment = true): FDiffSummary {
  const classes = {} as FDiffSummary["classes"];
  let differing = 0;
  for (const c of REGISTER_CLASSES) {
    const s = result.classes[c];
    differing += s.differingCalls;
    classes[c] = {
      differingCalls: s.differingCalls,
      matchShare: s.matchShare,
      ...(s.first ? { first: { call: s.first.call, timeSeconds: s.first.timeSeconds, voice: s.first.voice, register: s.first.register, expected: s.first.expected, observed: s.first.observed } } : {}),
    };
  }
  return {
    alignment, standardAlignment, compileOk: true, equal: result.equal, comparedCalls: result.alignment.compared,
    expectedCalls: result.alignment.expectedCalls, observedCalls: result.alignment.observedCalls,
    differingCalls: differing, callsWithDifference: result.callsWithDifference, classes,
    ...(result.first ? { first: { class: result.first.class, call: result.first.call, timeSeconds: result.first.timeSeconds, voice: result.first.voice, register: result.first.register, expected: result.first.expected, observed: result.first.observed, detail: result.first.detail } } : {}),
    ...(result.callCountMismatch ? { callCountMismatch: result.callCountMismatch } : {}),
  };
}

/**
 * F-diff of two IRs at the alignment (of three candidates) with the fewest differing calls. `alignBy` "time" pairs the
 * calls by start cycle instead of by index (see `fdiff`).
 */
export function bestFdiff(expected: FrameIr, observed: FrameIr, firstExpected = 0, alignBy: "call" | "time" = "call"): FDiffSummary {
  let best: FDiffSummary | undefined;
  const firstObserved = leadingCalls(observed);
  // The first candidate skips the init call of each trace; the others cover tunes whose first call is not an init.
  const candidates: Array<readonly [number, number]> = [[firstExpected, firstObserved], [0, 0], [0, 1], [1, 0], [1, 1]];
  for (const [e, o] of candidates) {
    if (e >= expected.calls.length || o >= observed.calls.length) continue;
    const summary = summariseFdiff(fdiff(expected, observed, { alignExpected: e, alignObserved: o, alignBy }),{ expectedCall: e, observedCall: o }, e === candidates[0]![0] && o === candidates[0]![1]);
    const score = summary.differingCalls + (summary.callCountMismatch ? 1 : 0);
    const bestScore = best ? best.differingCalls + (best.callCountMismatch ? 1 : 0) : Infinity;
    if (score < bestScore) best = summary;
    // The standard alignment is the only one that can give a strict pass; when it already shows no difference the others cannot do better.
    if (best && best.differingCalls === 0 && !best.callCountMismatch && best.standardAlignment) break;
  }
  return best!;
}

/**
 * Builds the IR of a trace. SID indices without writes are removed (the engine numbers the chips of a tune
 * that was started with an explicit song selection from 1), so that the used chips are numbered 0, 1, ...
 */
/** The IR with the in-call control write sequences removed, so that only the register state after each call is compared. */
export function stateOnlyIr(ir: FrameIr): FrameIr {
  return { ...ir, calls: ir.calls.map((c) => ({ ...c, sids: c.sids.map((sid) => ({ ...sid, control: [[], [], []] as [number[], number[], number[]] })) })) };
}

export function irOfTrace(trace: { records: Float64Array; clock: IrClock; horizonCycles: number; originCycle: number }, options: Pick<IrOptions, "splitRepeats" | "burstGapCycles"> = {}): FrameIr {
  const used = new Set<number>();
  for (let i = 0; i < trace.records.length; i += 4) used.add(trace.records[i]!);
  const order = [...used].sort((a, b) => a - b);
  let records = trace.records;
  if (order.some((sid, i) => sid !== i)) {
    records = Float64Array.from(trace.records);
    for (let i = 0; i < records.length; i += 4) records[i] = order.indexOf(records[i]!);
  }
  return buildIr(records, { clock: trace.clock, horizonCycles: trace.horizonCycles, originCycle: trace.originCycle, ...options });
}

/**
 * The play period of a PSID song whose header selects VBI timing: one call per frame. The host calls the play routine
 * once per frame, so calls that wrote nothing are frames, not a slower call rate. Undefined for an RSID (its own
 * interrupt), a CIA-timed song (the timer latch can change while the tune plays) and a tune whose calls are closer
 * together than a frame (a play routine that waits for further raster lines).
 */
export function vbiPlayPeriod(file: SidFile, song: number, ir: FrameIr): number | undefined {
  if (file.magic !== "PSID") return undefined;
  const bit = Math.min(song, 32) - 1;
  if ((file.speed >>> bit) & 1) return undefined;
  if (ir.periodCycles && ir.periodCycles < (1 - CALL_RATE_TOLERANCE) * ir.frameCycles) return undefined;
  return ir.frameCycles;
}

/** Most by which the interrupts for samples make the calls of a player slower than one per frame. */
const MOST_DELAY = 0.08;
/** The distances around the most usual one that are tried, as a share of it, their number to each side, and the share of the calls that has to follow the best one. */
const PERIOD_REACH = 0.015, PERIOD_STEPS = 150, ON_PERIOD = 0.6;

/**
 * The distance of the calls of a player that the interrupts for samples delay, so that it makes fewer than one call per
 * frame. At one call per frame the score would leave out a call now and then, which moves the notes and is a hole in a sample.
 * It is the one at which most calls lie at the same place of their period, because single calls can be missing or be seen as
 * two. Undefined when the calls are not that much slower or follow no such distance.
 */
export function delayedPeriod({ calls, frameCycles }: Pick<FrameIr, "calls" | "frameCycles">): number | undefined {
  if (calls.length < 2) return undefined;
  const distances = calls.slice(1).map((call, i) => call.startCycle - calls[i]!.startCycle).sort((a, b) => a - b), median = distances[distances.length >> 1]!;
  let best = 0, period = median;
  for (let step = -PERIOD_STEPS; step <= PERIOD_STEPS; step += 1) {
    const tried = median * (1 + PERIOD_REACH * step / PERIOD_STEPS);
    let x = 0, y = 0;
    for (const { startCycle } of calls) { const turn = 2 * Math.PI * (startCycle - calls[0]!.startCycle) / tried; x += Math.cos(turn); y += Math.sin(turn); }
    const together = Math.hypot(x, y) / calls.length;
    if (together > best) { best = together; period = tried; }
  }
  const slower = period / frameCycles - 1;
  return slower > CALL_RATE_TOLERANCE && slower <= MOST_DELAY && best >= ON_PERIOD ? period : undefined;
}

/** How far a score ends behind the memory that a tune can use; 0 when it fits or fails for another reason. */
function bytesPastLimit(text: string): number {
  try {
    compileSidwaveBytes(parseSidwave(withTurbo(text)), { format: "sid", loop: true });
  } catch (error) {
    const end = error instanceof Error ? /would end at \$([0-9A-F]+), past the \$D000 limit/.exec(error.message) : null;
    if (end) return Math.max(1, parseInt(end[1]!, 16) - 0xd000);
  }
  return 0;
}

/** Fewest player calls per second of a tune whose calls are joined when its score needs more than 1 MHz. */
const JOINED_RATE = 120;
/** Most player calls per second that a score can have. */
const MOST_CALLS = 480;

/** Sample rates that are tried when the player and the samples need more than 1 MHz. */
const FITTING_RATES = [9_000, 8_000, 7_000, 6_000, 5_000];

function needsTurbo(text: string): boolean {
  try {
    checkSidwaveCompiles(parseSidwave(text), { loop: true });
  } catch (error) {
    return error instanceof Error && /use cpu: turbo/.test(error.message);
  }
  return false;
}

/** Whether nine of ten writes repeat the value of their register, as in an interrupt for samples that plays none. */
const mostlyRepeats = (trace: TraceResult): boolean => withoutRepeats(trace).count < trace.count / 10;

/** Writes per register of a call, on average, above which a group of writes is several calls, and the shorter gaps that can split it. */
const JOINED_CALLS = 2.5;
const SHORT_GAPS = [1_000, 600];
/** Used only when the last of them still leaves calls joined. */
const SHORTEST_GAP = 400;

function writesPerRegister({ calls }: Pick<FrameIr, "calls">): number {
  let writes = 0, registers = 0;
  for (const call of calls) {
    writes += call.writes;
    for (const { written } of call.sids) for (let bits = written; bits; bits &= bits - 1) registers += 1;
  }
  return registers ? writes / registers : 0;
}

/** Share of the calls behind which one or more calls are missing, although their registers were written again. Below `FEW_SWALLOWED` it does not matter. */
const FEW_SWALLOWED = 0.01;

/** The share of calls that hold the writes of further calls: the next one comes late, and their registers have several values. */
function swallowedCalls({ calls }: FrameIr): number {
  const distances = calls.slice(1).map((call, i) => call.startCycle - calls[i]!.startCycle);
  const usual = [...distances].sort((a, b) => a - b)[distances.length >> 1] ?? 0;
  return distances.filter((distance, i) => distance > 1.6 * usual && writesPerRegister({ calls: [calls[i]!] }) > 1.6).length / Math.max(1, distances.length);
}

/** The player calls of a tune, also where the pause between two of them is shorter than usual. */
export function playerCalls(trace: Parameters<typeof irOfTrace>[0]): FrameIr {
  let calls = irOfTrace(trace, { splitRepeats: true }), used = Infinity;
  // A player that is called eight times per frame can pause for less than the usual gap between two calls. The calls are then
  // joined, and most registers are written several times in each.
  for (const gap of SHORT_GAPS) {
    if (writesPerRegister(calls) <= JOINED_CALLS) break;
    const split = irOfTrace(trace, { splitRepeats: true, burstGapCycles: gap });
    if (writesPerRegister(split) < JOINED_CALLS) { calls = split; used = gap; }
  }
  // The pause can also be too short only where the player has much to do.
  const swallowed = swallowedCalls(calls);
  if (swallowed <= FEW_SWALLOWED) return calls;
  // A longer gap than the one in use would join the calls again.
  const shorter = [...SHORT_GAPS, SHORTEST_GAP].find((gap) => gap < used);
  if (shorter === undefined) return calls;
  const split = irOfTrace(trace, { splitRepeats: true, burstGapCycles: shorter });
  return swallowedCalls(split) < swallowed / 4 ? split : calls;
}

/** The trace without the writes that repeat the value of their register. */
function withoutRepeats(trace: TraceResult): TraceResult {
  const values = new Map<number, number>(), kept: number[] = [];
  for (let i = 0; i < trace.count; i += 1) {
    const [sid, reg, value, cycle] = trace.records.subarray(4 * i, 4 * i + 4) as unknown as [number, number, number, number];
    if (values.get(sid * 32 + reg) === value) continue;
    values.set(sid * 32 + reg, value);
    kept.push(sid, reg, value, cycle);
  }
  return { ...trace, records: Float64Array.from(kept), count: kept.length / 4 };
}

/** The document of a recovered score whose player writes each register as soon as it knows the value. */
function withoutSteadyWrites(recovered: RecoveredScore): Record<string, unknown> {
  const { steady_writes: steady, gate_first: gateFirst, gate_last: _last, write_order: _order, write_gap: _gap, ...rest18 } = (recovered.document.player ?? {}) as Record<string, unknown>;
  // Only the copy of `steady_writes` can order the end of a note on its own.
  const others = { ...rest18, ...(gateFirst === true ? { gate_first: true } : {}) };
  const player = { ...others, ...(steady && recovered.idleWrites !== undefined ? { idle_writes: recovered.idleWrites } : {}) };
  const { player: __, ...rest } = recovered.document;
  const spacing = rest.call_spacing as number[] | undefined;
  return { ...rest, ...(steady && spacing ? { call_spacing: turned(spacing, 1) } : {}), ...(Object.keys(player).length ? { player } : {}) };
}

/** Share of late calls above which `steady_writes` is compared with the other way to write. */
const FEW_LATE_CALLS = 0.01;

/**
 * The score without `steady_writes` when more of its calls are in time then. Sending the copy of the registers takes time,
 * and a call that comes late writes all registers late.
 */
export function withFewerLateCalls(recovered: RecoveredScore): RecoveredScore {
  if (!(recovered.document.player as { steady_writes?: boolean } | undefined)?.steady_writes) return recovered;
  const document = withoutSteadyWrites(recovered), text = formatSidwave(YAML.stringify(document));
  try {
    const late = lateCallShare(parseSidwave(recovered.text));
    if (late === undefined || late <= FEW_LATE_CALLS) return recovered;
    const other = lateCallShare(parseSidwave(text));
    return other !== undefined && other < late ? { ...recovered, document, text } : recovered;
  } catch (error) {
    // A score that does not compile is reported where it is compared with the tune.
    if (!(error instanceof Error)) throw error;
    return recovered;
  }
}

/** The recovered score with its `samples` block. */
function withSamples(recovered: RecoveredScore, samples: RecoveredSamples, { sid, voice }: Pick<SampleStream, "sid" | "voice">): RecoveredScore {
  // Samples in the volume register play on the first SID unless each trigger names another one; `on_voice` names the SID of a voice.
  const own = (recovered.document.sids as Array<{ id: string }> | undefined)?.[sid]?.id;
  const block = voice === undefined && sid && own ? { ...samples.block, triggers: (samples.block.triggers as object[]).map((trigger) => ({ ...trigger, sid: own })) } : samples.block;
  // The interrupt of the samples writes the same registers, so the player cannot send them from a copy.
  const document = { ...withoutSteadyWrites(recovered), samples: block };
  const unsupported = recovered.unsupported.filter((u) => u.kind !== "non_periodic_writes");
  if (samples.dropped) unsupported.push({ kind: "samples", detail: `${samples.dropped.toFixed(1)} s of samples do not fit in memory and were left out`, evidence: { bytes: samples.bytes } });
  return { ...recovered, document, text: formatSidwave(YAML.stringify(document)), unsupported };
}

/** Cycles around a gate in which a write belongs to the same player call and voice. */
const SAME_VOICE_CYCLES = 400;
/** Attacks with a new sustain/release that show in which order a tune writes. */
const LEAST_ATTACKS = 4;

/**
 * How a tune orders the gate and the sustain/release of a voice: true when it changes the envelope of its attacks after it has
 * switched on the gate, and seldom before; `release` when it does so only where the gate goes off.
 */
export function gateOrder({ records, count }: Pick<TraceResult, "records" | "count">): boolean | "release" {
  const voices = new Map<number, { release: number; gate: number; changed: number; on: number; off: number }>();
  let before = 0, after = 0, releasedBefore = 0, releasedAfter = 0;
  for (let i = 0; i < count; i += 1) {
    const register = records[4 * i + 1]!, value = records[4 * i + 2]!, cycle = records[4 * i + 3]!;
    if (register > 20 || (register % 7 !== 4 && register % 7 !== 6)) continue;
    const key = records[4 * i]! * 3 + Math.floor(register / 7);
    let voice = voices.get(key);
    if (!voice) voices.set(key, voice = { release: 0, gate: 0, changed: -Infinity, on: -Infinity, off: -Infinity });
    if (register % 7 === 4) {
      if (value & 1 && !voice.gate) { voice.on = cycle; if (cycle - voice.changed < SAME_VOICE_CYCLES) before += 1; }
      if (!(value & 1) && voice.gate) { voice.off = cycle; if (cycle - voice.changed < SAME_VOICE_CYCLES) releasedBefore += 1; }
      voice.gate = value & 1;
    } else {
      if (value !== voice.release) { voice.changed = cycle; if (voice.gate && cycle - voice.on < SAME_VOICE_CYCLES) after += 1; if (!voice.gate && cycle - voice.off < SAME_VOICE_CYCLES) releasedAfter += 1; }
      voice.release = value;
    }
  }
  if (after >= LEAST_ATTACKS && after > 4 * before) return true;
  return releasedAfter > releasedBefore ? "release" : false;
}

/** Cycles without a write that separate two calls of a tune. */
const CALL_GAP = 1200;
/** Calls that write all voices and show in which order a tune does so. */
const LEAST_CALLS = 50;

/**
 * The order in which a tune writes its voices in most calls, with the filter before or behind them. The oscillators of two
 * voices are that far apart when both start in one call. The voices of all SIDs are listed when the tune does not write one
 * SID after the other. Undefined for the order of the player: the place of the filter alone cannot be heard.
 */
export function voiceOrder(trace: Pick<TraceResult, "records" | "count">): WriteOrder | undefined {
  // The numbers of the SIDs depend on the engine.
  const ids = new Set<number>();
  for (let i = 0; i < trace.count; i += 1) ids.add(trace.records[4 * i]!);
  const chips = [...ids].sort((a, b) => a - b), all = chips.length > 1 ? usualOrder(trace, chips) : undefined;
  if (all) {
    const voices = all.filter((part) => part !== "filter") as number[];
    // One SID after the other, each in the same order, is the order of one SID.
    if (!voices.every((voice, i) => voice === voices[i % 3]! + 3 * Math.floor(i / 3))) return all;
  }
  const own = usualOrder(trace, chips.slice(0, 1));
  return own?.filter((part) => part !== "filter").join() === "1,2,3" ? undefined : own;
}

/** Limits of `player.write_gap`. */
const LEAST_GAP = 80, MOST_GAP = 600;
/** Pairs of voices that start a note in one call and show the time between them. */
const LEAST_STARTS = 8;

/**
 * The usual time from one voice to the next in the calls of a tune with several SIDs, where both voices start a note. Two SIDs
 * often play the same note, and this time then decides which of its overtones they cancel. A player often takes longer for a
 * voice that starts a note than for one that goes on, so the other calls do not count. Undefined for a tune with one SID and
 * for one whose voices rarely start together.
 */
export function voiceGap({ records, count }: Pick<TraceResult, "records" | "count">, order: WriteOrder = [1, 2, 3]): number | undefined {
  const ids = new Set<number>();
  for (let i = 0; i < count; i += 1) ids.add(records[4 * i]!);
  const chips = [...ids].sort((a, b) => a - b), voices = order.filter((part) => part !== "filter") as number[];
  // Where a voice comes in the calls of the player.
  const place = (chip: number, voice: number): number => voices.length > 3 ? voices.indexOf(3 * chip + voice + 1) : 3 * chip + voices.indexOf(voice + 1);
  const gaps: number[] = [], control = new Map<number, number>();
  let call = new Map<number, { cycle: number; starts: boolean; at: number }>(), last = -Infinity;
  const finish = (): void => {
    // A tune can leave out the voices between them, so the time counts per place.
    const started = [...call.values()].filter(({ starts }) => starts);
    for (let i = 1; i < started.length; i += 1) {
      const places = started[i]!.at - started[i - 1]!.at;
      if (places > 0) gaps.push(Math.round((started[i]!.cycle - started[i - 1]!.cycle) / places));
    }
    call = new Map();
  };
  for (let i = 0; i < count; i += 1) {
    const id = records[4 * i]!, register = records[4 * i + 1]!, value = records[4 * i + 2]!, cycle = records[4 * i + 3]!;
    if (register > 24) continue;
    if (cycle - last > CALL_GAP) finish();
    last = cycle;
    if (register > 20 || register % 7 !== 4) continue;
    // The oscillator runs from the moment in which the test bit goes off, or a note starts with the gate.
    const key = 32 * id + register, before = control.get(key) ?? 0;
    const starts = (before & 8) > (value & 8) || (value & 9) > (before & 9);
    const known = call.get(key);
    // A voice counts with its last start in the call.
    if (!known || starts) { call.delete(key); call.set(key, { cycle, starts, at: place(chips.indexOf(id), (register - 4) / 7) }); }
    control.set(key, value);
  }
  finish();
  if (chips.length < 2 || gaps.length < LEAST_STARTS) return undefined;
  const usual = gaps.sort((a, b) => a - b)[gaps.length >> 1]!;
  return usual < LEAST_GAP ? undefined : Math.min(MOST_GAP, usual);
}

/** The order in which more than half of the calls that write all voices of these SIDs write them. */
function usualOrder({ records, count }: Pick<TraceResult, "records" | "count">, chips: readonly number[]): WriteOrder | undefined {
  const orders = new Map<string, { times: number; filterFirst: number }>();
  let order: number[] = [], last = -Infinity, calls = 0;
  const finish = (): void => {
    const voices = order.filter((part) => part !== 0);
    if (voices.length === 3 * chips.length) {
      const known = orders.get(voices.join()) ?? { times: 0, filterFirst: 0 };
      orders.set(voices.join(), { times: known.times + 1, filterFirst: known.filterFirst + Number(order[0] === 0) });
      calls += 1;
    }
    order = [];
  };
  for (let i = 0; i < count; i += 1) {
    const chip = chips.indexOf(records[4 * i]!), register = records[4 * i + 1]!, cycle = records[4 * i + 3]!;
    if (chip < 0 || register > 24) continue;
    if (cycle - last > CALL_GAP) finish();
    last = cycle;
    const part = register > 20 ? 0 : 3 * chip + 1 + Math.floor(register / 7);
    if (!order.includes(part)) order.push(part);
  }
  finish();
  const found = [...orders].find(([, { times }]) => 2 * times > calls);
  if (!found || calls < LEAST_CALLS) return undefined;
  const voices = found[0].split(",").map(Number);
  return 2 * found[1].filterFirst > found[1].times ? ["filter", ...voices] : [...voices, "filter"];
}

/** The calls, where each of the attacks and releases says whether it began at once or 33 ms late. */
export function withEnvelopeStarts(ir: FrameIr, attacks: readonly Attack[], releases: readonly Attack[], originCycle: number): FrameIr {
  const calls = ir.calls.map((call) => ({ ...call, sids: call.sids.map((sid) => ({ ...sid })) }));
  const each = (starts: readonly Attack[], tell: (sid: IrCall["sids"][number], voice: 0 | 1 | 2, late: boolean) => void): void => {
    let at = 0;
    for (const { chip, voice, cycle, late } of [...starts].sort((a, b) => a.cycle - b.cycle)) {
      while (at + 1 < calls.length && calls[at + 1]!.startCycle <= cycle + originCycle) at += 1;
      const sid = calls[at]?.sids[chip];
      if (sid) tell(sid, voice as 0 | 1 | 2, late);
    }
  };
  each(attacks, (sid, voice, late) => { sid.attacks = { ...sid.attacks, [voice]: { ...sid.attacks?.[voice], late } }; });
  each(releases, (sid, voice, late) => { sid.releases = { ...sid.releases, [voice]: late }; });
  return { ...ir, calls };
}

/** Attacks and releases on the wrong side that are worth a second recovery. */
const LEAST_WRONG_STARTS = 4;
/** Recoveries that correct them. */
const START_ROUNDS = 4;
/** Cycles that an attack of the score can be away from the one of the tune, and attacks whose distances are tried as the lag. */
const SAME_ATTACK_CYCLES = 6_000;
const LAG_ATTACKS = 6;

/**
 * The attacks and releases of a tune that begin at once where those of its score begin 33 ms late, or the other way round.
 * Undefined for a score that does not compile.
 */
async function wrongStarts(text: string, tune: TraceResult, engine: ReconstructOptions["engine"], request: { seconds: number; clock: IrClock }): Promise<{ attacks: Attack[]; releases: Attack[] } | undefined> {
  let sid: Uint8Array;
  try {
    sid = new Uint8Array(compileSidwaveBytes(parseSidwave(text), { format: "sid", loop: true }).bytes);
  } catch (error) {
    // It is reported where the score is compared with the tune.
    if (!(error instanceof SidwaveValidationError)) throw error;
    return undefined;
  }
  const own = envelopeStarts(tune), others = envelopeStarts(await engine.trace({ sid, ...request, maxRecords: WHOLE_TUNE_RECORDS }));
  return { attacks: differentStarts(own.attacks, others.attacks), releases: differentStarts(own.releases, others.releases) };
}

/** Times that the samples are cut again. */
const SAMPLE_ROUNDS = 2;

/** How far the samples of a score are from those of the tune, against its notes. Undefined without samples or without notes that show the lag. */
async function sampleDistance(text: string, tune: TraceResult, stream: SampleStream, starts: ReadonlyArray<{ name: string; from: number }>, engine: ReconstructOptions["engine"], request: { seconds: number; clock: IrClock }): Promise<ReturnType<typeof sampleShifts> | undefined> {
  if (!starts.length) return undefined;
  let sid: Uint8Array;
  try {
    sid = new Uint8Array(compileSidwaveBytes(parseSidwave(text), { format: "sid", loop: true }).bytes);
  } catch (error) {
    // It is reported where the score is compared with the tune.
    if (!(error instanceof SidwaveValidationError)) throw error;
    return undefined;
  }
  const trace = await engine.trace({ sid, ...request, maxRecords: WHOLE_TUNE_RECORDS }), own = findSampleStream(trace, request.clock === "NTSC" ? 1_022_727 : 985_248);
  const lags = attackPairs(attacksOf(tune), attacksOf(trace)).map(([attack, other]) => other.cycle - attack.cycle).sort((a, b) => a - b);
  return own && lags.length >= LEAST_ATTACKS ? sampleShifts(stream, own, starts, lags[lags.length >> 1]!) : undefined;
}

/** The attacks of `own` whose counterpart in `others` begins on the other side. The two lists can be shifted against each other. */
export function differentStarts(own: readonly Attack[], others: readonly Attack[]): Attack[] {
  return attackPairs(own, others).filter(([attack, other]) => attack.late !== other.late).map(([attack]) => attack);
}

/** The attacks of two tunes that belong together, at the lag that fits most of them. */
function attackPairs(own: readonly Attack[], others: readonly Attack[]): Array<[Attack, Attack]> {
  const byVoice = new Map<string, Attack[]>();
  for (const attack of others) {
    const key = `${attack.chip}:${attack.voice}`, list = byVoice.get(key);
    if (list) list.push(attack); else byVoice.set(key, [attack]);
  }
  const pairs = (lag: number): Array<[Attack, Attack]> => own.flatMap((attack): Array<[Attack, Attack]> => {
    const list = byVoice.get(`${attack.chip}:${attack.voice}`) ?? [];
    let low = 0, high = list.length;
    while (low < high) { const mid = (low + high) >> 1; if (list[mid]!.cycle < attack.cycle + lag - SAME_ATTACK_CYCLES) low = mid + 1; else high = mid; }
    const found = list[low];
    return found && found.cycle <= attack.cycle + lag + SAME_ATTACK_CYCLES ? [[attack, found]] : [];
  });
  let best: Array<[Attack, Attack]> = [];
  for (const attack of own.slice(0, LAG_ATTACKS)) for (const other of others.filter(({ chip, voice }) => chip === attack.chip && voice === attack.voice).slice(0, LAG_ATTACKS)) {
    const found = pairs(other.cycle - attack.cycle);
    if (found.length > best.length) best = found;
  }
  return best;
}

/** Cycles that a gate has to follow the sustain/release to be written last: an attack that counts to 32 is missed then. */
const LATE_GATE = 32;

/** Whether at least half of the gates that go on with a new sustain/release follow it by `LATE_GATE` cycles or more. */
export function gateFollows({ records, count }: Pick<TraceResult, "records" | "count">): boolean {
  const voices = new Map<number, { release: number; gate: number; changed: number }>();
  let near = 0, far = 0;
  for (let i = 0; i < count; i += 1) {
    const register = records[4 * i + 1]!, value = records[4 * i + 2]!, cycle = records[4 * i + 3]!;
    if (register > 20 || (register % 7 !== 4 && register % 7 !== 6)) continue;
    const key = records[4 * i]! * 3 + Math.floor(register / 7);
    let voice = voices.get(key);
    if (!voice) voices.set(key, voice = { release: 0, gate: 0, changed: -Infinity });
    if (register % 7 === 6) {
      if (value !== voice.release) voice.changed = cycle;
      voice.release = value;
    } else {
      const gap = cycle - voice.changed;
      if (value & 1 && !voice.gate && gap < SAME_VOICE_CYCLES) { if (gap < LATE_GATE) near += 1; else far += 1; }
      voice.gate = value & 1;
    }
  }
  return far >= LEAST_ATTACKS && far >= near;
}

/** Changes within `SOUND_SAMPLES` samples that make a stream a sound; a single one is a volume that the tune sets. */
const SOUND_CHANGES = 8;
const SOUND_SAMPLES = 64;

/**
 * The calls with one more at the start of the first sound of a stream, and its number, when the sound starts long before the
 * first call of the player. The score starts with its first call, so what sounds before it would be lost.
 */
function withSampleStart(ir: FrameIr, { values, cycles }: SampleStream, originCycle: number): { ir: FrameIr; firstCall?: number } {
  const first = ir.calls[leadingCalls(ir)], changes: number[] = [];
  let sound = -1;
  for (let i = 1; i < values.length && sound < 0; i += 1) {
    if (values[i] === values[i - 1]) continue;
    changes.push(i);
    if (changes.length >= SOUND_CHANGES && i - changes[changes.length - SOUND_CHANGES]! < SOUND_SAMPLES) sound = changes[changes.length - SOUND_CHANGES]!;
  }
  if (!first || sound < 0) return { ir };
  const startCycle = Math.round(cycles[sound]! + originCycle), at = ir.calls.findIndex((call) => call.startCycle > startCycle), held = ir.calls[at - 1];
  if (!held || first.startCycle - startCycle < 1.5 * ir.frameCycles) return { ir };
  const sids = held.sids.map((sid) => ({ regs: sid.regs, written: 0, control: [[], [], []] as [number[], number[], number[]] }));
  const calls = [...ir.calls.slice(0, at), { index: at, startCycle, endCycle: startCycle, writes: 0, sids }, ...ir.calls.slice(at)];
  return { ir: { ...ir, calls: calls.map((call, index) => ({ ...call, index })) }, firstCall: at };
}

export async function reconstructSid(sidBytes: Uint8Array, options: ReconstructOptions): Promise<ReconstructResult> {
  const file: SidFile = parseSidFile(sidBytes);
  const song = options.song ?? file.startSong;
  const seconds = options.seconds ?? DEFAULT_HORIZON_SECONDS;
  const clock: IrClock = psidClock(sidBytes) ?? "PAL";
  const t0 = performance.now();
  const cpu0 = process.cpuUsage();
  const trace = await options.engine.trace({ sid: sidBytes, song, seconds, clock, maxRecords: WHOLE_TUNE_RECORDS });
  const t1 = performance.now();
  // A sample stream is recovered on its own; the notes come from the voices without it.
  const stream = options.audible ? findSampleStream(trace, trace.clock === "NTSC" ? 1_022_727 : 985_248) : undefined;
  const music = stream ? withoutStream(trace, stream) : trace;
  // A score plays the samples of one place. Those of another SID or voice are left out, and the report says so.
  const other = stream && findSampleStream(music, trace.clock === "NTSC" ? 1_022_727 : 985_248);
  const placeOf = ({ sid, voice }: SampleStream): string => voice === undefined ? `the volume register of SID ${sid + 1}` : `voice ${sid * 3 + voice + 1}`;
  const leftOut: UnsupportedFeature[] = other ? [{ kind: "samples", detail: `the tune also plays samples through ${placeOf(other)}; the score has only those of ${placeOf(stream)}`, evidence: { sid: other.sid + 1 } }] : [];
  let original = options.audible ? playerCalls(music) : irOfTrace(music);
  const traced = (trace.horizonCycles - trace.originCycle) / original.clockHz;
  // A program that copies its registers to the SID all the time leaves no pause between two player calls. Without the
  // copies that change nothing, the calls show.
  if (options.audible && !stream && music.count > 1000 * traced && (original.calls.length < 10 * traced || ((writesPerRegister(original) > JOINED_CALLS || original.unsupported.writes > music.count / 2) && mostlyRepeats(music)))) original = irOfTrace(withoutRepeats(music), { splitRepeats: true });
  // The interrupt that plays samples falls between the envelope and the gate or not, so the player cannot keep a time between them.
  if (stream) original = withEnvelopeStarts(original, attacksOf(trace), [], trace.originCycle);
  const voices = options.audible ? voiceOrder(trace) : undefined;
  const gap = options.audible && !stream ? voiceGap(trace, voices) : undefined;
  const gateFirst = options.audible && gateOrder(trace), order: Partial<Pick<RecoverOptions, "gateFirst" | "gateLast" | "writeOrder" | "writeGap">> = { ...(gap ? { writeGap: gap } : {}), ...(gateFirst ? { gateFirst } : {}), ...(options.audible && gateFirst !== true && gateFollows(trace) ? { gateLast: true } : {}), ...(voices ? { writeOrder: voices } : {}) };
  const sampleStart = stream ? withSampleStart(original, stream, trace.originCycle) : undefined;
  if (sampleStart) original = sampleStart.ir;
  const t2 = performance.now();
  const addresses = [0xd400, file.secondSidAddress, file.thirdSidAddress];
  const sids: NonNullable<RecoverOptions["sids"]> = [];
  for (let i = 0; i < addresses.length && addresses[i] !== undefined; i++) {
    const model = String(file.sidModels[i]);
    sids.push({ address: addresses[i]!, ...(model === "6581" || model === "8580" ? { model } : {}) });
  }
  // A player whose samples keep the CPU busy is called once per frame; its few register writes do not show the period.
  // A tune with a call in most frames whose rate measures close to the frame has a timer of its own, and keeps that rate.
  const frames = traced * original.clockHz / original.frameCycles;
  const slow = stream && original.calls.length < 1.5 * frames;
  const ownRate = slow && original.calls.length > 0.8 * frames
    && Math.abs(callGrid(original, 0, undefined, true).playPeriodCycles / original.frameCycles - 1) <= CALL_RATE_TOLERANCE;
  const playPeriodCycles = vbiPlayPeriod(file, song, original) ?? (slow && !ownRate ? delayedPeriod(original) ?? original.frameCycles : undefined);
  let recovered = recoverScore(original, { title: options.title, ...(options.audible ? { audible: true } : {}), sids, ...(playPeriodCycles ? { playPeriodCycles } : {}), ...(sampleStart?.firstCall === undefined ? {} : { firstCall: sampleStart.firstCall }), ...order });
  if (order.writeGap && needsTurbo(recovered.text)) {
    // The time between the voices is left out where the calls need it.
    delete order.writeGap;
    recovered = recoverScore(original, { title: options.title, audible: true, sids, ...(playPeriodCycles ? { playPeriodCycles } : {}), ...order });
  }
  // A player that is called more often than 1 MHz allows for this one: two to four of its calls become one.
  const tick = recovered.callGrid.playPeriodCycles;
  if (options.audible && original.clockHz / tick > JOINED_RATE && !recovered.document.call_spacing && (original.clockHz / tick > MOST_CALLS || needsTurbo(recovered.text))) {
    // The voices that change in most calls are the first to change less often.
    const calmer = original.clockHz / tick <= MOST_CALLS ? joinBusyVoices(original, tick) : undefined;
    const same = calmer ? recoverScore(calmer, { title: options.title, audible: true, sids, ...order }) : undefined;
    if (calmer && same && !needsTurbo(same.text)) {
      original = calmer;
      recovered = same;
    } else for (const size of [2, 3, 4]) {
      if (original.clockHz / tick / size > MOST_CALLS) continue;
      const joined = joinCalls(original, size, tick);
      const slower = recoverScore(joined, { title: options.title, audible: true, sids, ...order });
      if (needsTurbo(slower.text)) continue;
      original = joined;
      recovered = slower;
      break;
    }
  }
  // One filter serves all voices of a tune, so an audible recovery writes it as one table instead of once per instrument.
  const finished = (score: RecoveredScore): RecoveredScore => {
    const whole = withGlobalTable(original, score) ?? score;
    return stream ? whole : withFewerLateCalls(whole);
  };
  if (options.audible) recovered = finished(recovered);
  if (options.audible && !stream) {
    // The score is told how those attacks and releases begin that are on the other side than in the tune. That moves the
    // counters of the ones behind them, so it is repeated with all that were found, and the best score is kept.
    const request = { seconds, clock }, told = { attacks: new Map<string, Attack>(), releases: new Map<string, Attack>() };
    const all = (starts: { attacks: Attack[]; releases: Attack[] }): number => starts.attacks.length + starts.releases.length;
    let wrong = await wrongStarts(recovered.text, trace, options.engine, request);
    let least = wrong ? all(wrong) : 0;
    for (let round = 0; round < START_ROUNDS && wrong && all(wrong) >= LEAST_WRONG_STARTS; round += 1) {
      const known = told.attacks.size + told.releases.size;
      for (const kind of ["attacks", "releases"] as const) for (const start of wrong[kind]) told[kind].set(`${start.chip}:${start.voice}:${start.cycle}`, start);
      if (told.attacks.size + told.releases.size === known) break;
      const calls = withEnvelopeStarts(original, [...told.attacks.values()], [...told.releases.values()], trace.originCycle);
      const other = finished(recoverScore(calls, { title: options.title, audible: true, sids, ...order }));
      wrong = await wrongStarts(other.text, trace, options.engine, request);
      if (wrong && all(wrong) < least) { least = all(wrong); recovered = other; }
    }
  }
  if (stream) {
    const tick = recovered.callGrid.playPeriodCycles, spacing = recovered.document.call_spacing as number[] | undefined;
    const ticks = spacing?.reduce((sum, gap) => sum + gap, 0) ?? 1;
    const callCycles = tick * ticks / (spacing?.length ?? 1);
    // The rows of the score are player calls from `firstCall` on, also the calls without a register write.
    // A tune of samples alone has no such call; its score starts with the recording.
    const first = !original.calls[recovered.firstCall] ? 0 : original.calls[recovered.firstCall]!.startCycle - trace.originCycle + recovered.startOffset + (recovered.rowStart - recovered.firstCall) * callCycles;
    /** The number of the call at a time after the first one, with its fraction. */
    const callAt = (cycles: number): number => {
      if (!spacing) {
        // Calls can come late, for example behind an interrupt that plays samples. A sample keeps its distance from the call
        // before it, and with it from the notes of that call.
        const at = cycles + first + trace.originCycle, { rowOfCall, firstCall, rowStart } = recovered;
        let low = -1, high = rowOfCall.length;
        while (high - low > 1) { const mid = (low + high) >> 1; if (original.calls[firstCall + mid]!.startCycle <= at) low = mid; else high = mid; }
        if (low < 0) return cycles / callCycles;
        const row = rowOfCall[low]! - (rowStart - firstCall), next = high < rowOfCall.length ? rowOfCall[high]! - rowOfCall[low]! : Infinity;
        return row + Math.min((at - original.calls[firstCall + low]!.startCycle) / callCycles, Math.max(0, next - 0.001));
      }
      const round = Math.floor(cycles / tick / ticks);
      let left = cycles / tick - round * ticks, call = round * spacing.length;
      for (const gap of spacing) { if (left < gap) return call + left / gap; left -= gap; call += 1; }
      return call;
    };
    const silent = recovered, moved = new Map<string, number>();
    let starts: RecoveredSamples["starts"] = [], usedRate = Infinity;
    let room = MAX_SAMPLE_BYTES;
    /** The score with the samples at `maxRate` or, when the memory is short, at a lower rate. */
    const sampled = (maxRate: number): RecoveredScore | undefined => {
      for (let tries = 0; tries < 4 && room > 0; tries += 1) {
        const samples = recoverSamples(stream, original.clockHz, callCycles, (cycle) => callAt(cycle - first), room, maxRate, moved);
        if (!samples) return undefined;
        const score = withSamples(silent, samples, stream);
        const excess = bytesPastLimit(score.text);
        if (!excess) { starts = samples.starts; usedRate = maxRate; return score; }
        room = samples.bytes - excess - 256;
      }
      return undefined;
    };
    recovered = sampled(Infinity) ?? silent;
    // Samples of a tune that keeps the CPU busy play at the highest rate that leaves the player enough time.
    if (/method: "?(?:volume_fast|oscillator)/.test(recovered.text) && needsTurbo(recovered.text)) {
      for (const rate of FITTING_RATES) {
        const slower = sampled(rate);
        if (slower && !needsTurbo(slower.text)) { recovered = slower; break; }
      }
    }
    // The score itself shows how far each of its samples is from the tune, and the definitions are cut again by that.
    // Samples in the volume register follow each other without a pause more often; a piece that ends early leaves a gap there.
    let from = starts ?? [], nearest = stream.voice === undefined ? undefined : await sampleDistance(recovered.text, trace, stream, from, options.engine, { seconds, clock });
    for (let round = 0; round < SAMPLE_ROUNDS && nearest?.shifts.size; round += 1) {
      for (const [name, by] of nearest.shifts) moved.set(name, (moved.get(name) ?? 0) + by);
      const again = sampled(usedRate);
      if (!again || needsTurbo(again.text) !== needsTurbo(recovered.text)) break;
      from = starts ?? [];
      const distance = await sampleDistance(again.text, trace, stream, from, options.engine, { seconds, clock });
      if (!distance || distance.distance >= nearest.distance) break;
      recovered = again;
      nearest = distance;
    }
  }
  const t3 = performance.now();
  const timings: ReconstructTimings = { traceMs: t1 - t0, irMs: t2 - t1, recoverMs: t3 - t2, compileMs: 0, retraceMs: 0, fdiffMs: 0, totalMs: 0, totalCpuMs: 0 };
  let compiledBytes: Uint8Array | undefined;
  let cycleBudgetExceeded: string | undefined;
  let scoreText = recovered.text;
  const report: ReconstructReport = {
    horizon: { seconds, cycles: trace.horizonCycles, calls: original.calls.length, clock: trace.clock, song },
    callRate: {
      periodCycles: original.periodCycles, callsPerFrame: original.callsPerFrame,
      callsPerFrameExact: original.callsPerFrameExact, irregularShare: original.jitter.irregularShare,
    },
    unsupported: [...recovered.unsupported, ...leftOut],
    fdiff: undefined as unknown as FDiffSummary,
    fdiffState: undefined as unknown as FDiffSummary,
    strictExact: false,
    registerStateExact: false,
    languageExtensions: recovered.extensions,
    recovery: recoverySummary(recovered),
  };
  try {
    const staged = (options.verify ?? "staged") === "staged" && seconds > PROBE_SECONDS;
    const compare = async (bytes: Uint8Array, horizonSeconds: number, trim: boolean) => {
      const tr0 = performance.now();
      const trace = await options.engine.trace({ sid: bytes, seconds: trim ? horizonSeconds + 1 : horizonSeconds, clock, maxRecords: WHOLE_TUNE_RECORDS });
      const recompiled = irOfTrace(trace);
      const first = leadingCalls(recompiled);
      const exp = trim ? trimIr(original, recovered.firstCall, horizonSeconds) : original;
      const obs = trim ? trimIr(recompiled, first, horizonSeconds) : recompiled;
      const fd = bestFdiff(exp, obs, recovered.firstCall);
      // The register state is compared at equal times: a player that writes the SID on only some of its calls has no IR
      // call for the others, so call i of the two traces is not the same player call.
      const state = fd.equal && fd.standardAlignment ? fd : bestFdiff(stateOnlyIr(exp), stateOnlyIr(obs), recovered.firstCall, "time");
      timings.retraceMs += performance.now() - tr0;
      return { fd, state };
    };
    /** Compiles a candidate score and compares its trace (the probe horizon when staged). */
    const attempt = async (candidate: RecoveredScore) => {
      const tc0 = performance.now();
      let text = candidate.text;
      let exceeded: string | undefined;
      let compiled;
      try {
        compiled = compileSidwaveBytes(parseSidwave(text), { format: "sid", loop: true });
      } catch (error) {
        // The player needs more cycles per call than one call period holds at 1 MHz. The score is compiled for a faster CPU
        // (`cpu: turbo`) so that the F-diff can still show what else differs; the report says so and the result is never a strict pass at 1 MHz.
        if (!(error instanceof Error) || !/use cpu: turbo/.test(error.message)) throw error;
        text = withTurbo(candidate.text);
        compiled = compileSidwaveBytes(parseSidwave(text), { format: "sid", loop: true });
        exceeded = error.message;
      }
      const bytes = new Uint8Array(compiled.bytes);
      timings.compileMs += performance.now() - tc0;
      return { candidate, text, exceeded, bytes, result: await compare(bytes, staged ? PROBE_SECONDS : seconds, staged) };
    };
    let best: Awaited<ReturnType<typeof attempt>>;
    try {
      best = await attempt(recovered);
    } catch (error) {
      // The voices of several SIDs can exceed a limit of one score (instrument variants, table steps, memory). The first SID alone is then recovered.
      if (!(error instanceof SidwaveValidationError) || !recovered.document.sids) throw error;
      recovered = recoverScore(original, { title: options.title, ...(options.audible ? { audible: true } : {}), ...(playPeriodCycles ? { playPeriodCycles } : {}) });
      // Without the reason nobody can tell a limit of the language from a fault of the recovery.
      const reason = `the score for all SIDs does not compile: ${error.message}`;
      recovered = { ...recovered, unsupported: recovered.unsupported.map((entry) => entry.kind === "multi_sid" ? { ...entry, detail: `${entry.detail}; ${reason}` } : entry) };
      if (stream) leftOut.push({ kind: "samples", detail: `the samples of ${placeOf(stream)} are left out: ${reason}`, evidence: { sid: stream.sid + 1 } });
      scoreText = recovered.text;
      best = await attempt(recovered);
    }
    // When filter or volume differ, a second candidate writes those registers from a global_table; the closer one is kept.
    if (!options.audible && best.result.fd.classes.filter.differingCalls + best.result.fd.classes.volume.differingCalls > 0) {
      const alternative = withGlobalTable(original, recovered);
      if (alternative) {
        try {
          const other = await attempt(alternative);
          const cost = (a: typeof best) => candidateCost(a.result.fd) + (a.exceeded ? 1 : 0);
          if (cost(other) < cost(best) && (!other.exceeded || best.exceeded)) best = other;
        } catch (error) {
          // The alternative does not compile (memory, cycles): the first candidate stands.
          if (!(error instanceof Error)) throw error;
        }
      }
    }
    recovered = best.candidate;
    report.unsupported = [...recovered.unsupported, ...leftOut];
    report.languageExtensions = recovered.extensions;
    report.recovery = recoverySummary(recovered);
    scoreText = best.text;
    cycleBudgetExceeded = best.exceeded;
    compiledBytes = best.bytes;
    let result = best.result;
    const stateExact = (r: typeof result) => r.state.standardAlignment && !r.state.callCountMismatch
      && REGISTER_CLASSES.every((c) => c === "timing" || r.state.classes[c].differingCalls === 0);
    let verifiedSeconds = seconds;
    if (staged) {
      if (stateExact(result) || (result.fd.equal && result.fd.standardAlignment)) result = await compare(best.bytes, seconds, false);
      else verifiedSeconds = PROBE_SECONDS;
    }
    const tc3 = performance.now();
    report.verification = { mode: verifiedSeconds === seconds ? "full" : "probe", seconds: verifiedSeconds };
    report.fdiff = result.fd;
    report.fdiffState = result.state;
    report.compile = {
      ok: true,
      ...(cycleBudgetExceeded ? { cycleBudgetExceeded, turboFallback: { scoreIncludesTurbo: true as const, message: TURBO_MESSAGE } } : {}),
    };
    timings.fdiffMs = performance.now() - tc3;
    report.strictExact = report.fdiff.equal && report.fdiff.standardAlignment && !report.fdiff.callCountMismatch && !cycleBudgetExceeded && verifiedSeconds === seconds;
    report.registerStateExact = stateExact(result) && verifiedSeconds === seconds;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    report.compile = { ok: false, error: message };
    if (/^Invalid SIDWAVE/.test(message)) report.internalError = { field: /^Invalid SIDWAVE at (\$[^:]*):/.exec(message)?.[1], message };
    report.fdiff = summariseFdiff(fdiff(original, original), { expectedCall: 0, observedCall: 0 });
    report.fdiff.equal = false;
    report.fdiff.compileOk = false;
    report.fdiff.differingCalls = report.fdiff.comparedCalls * REGISTER_CLASSES.length;
    report.fdiff.callsWithDifference = report.fdiff.comparedCalls;
    for (const c of REGISTER_CLASSES) report.fdiff.classes[c] = { differingCalls: report.fdiff.comparedCalls, matchShare: 0 };
    report.fdiffState = report.fdiff;
  }
  const cpu = process.cpuUsage(cpu0);
  timings.totalMs = performance.now() - t0;
  timings.totalCpuMs = (cpu.user + cpu.system) / 1000;
  return { score: scoreText, report, ...(compiledBytes ? { compiled: compiledBytes } : {}), timings };
}
