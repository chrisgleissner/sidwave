// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// Recovers samples that a tune plays through the oscillator of a voice (8 bits, one write of the frequency high byte per
// sample) or through the volume register (4 bits), thousands of times per second. The stream is cut into blocks of one player call. Blocks that always follow
// each other are joined, so a recording that the tune plays several times is stored once.

import { shareSamples } from "./sharedSamples.js";
import type { TraceResult } from "../engine/types.js";
import { FAST_VOLUME_MAX_RATE, FAST_VOLUME_MIN_RATE } from "../sidwave18/fastVolumeDigi.js";
import { OSCILLATOR_MAX_RATE, oscillatorPeriod, oscillatorRest, oscillatorTop, runCycles } from "../sidwave18/oscillatorDigi.js";
import { packedBytes } from "../sidwave18/packedSamples.js";

/** Shortest and longest sample period, share of the writes that must have it, and least writes per second of a stream. */
const MIN_PERIOD = 60;
const MAX_PERIOD = 400;
const PERIOD_SHARE = 0.9;
const MIN_WRITES_PER_SECOND = 1500;
/** A block whose values stay within this distance of each other is silence. */
const QUIET_SPAN = 2;
/** A longer pause between two writes to the volume register is not part of the sample period. */
const MAX_VOLUME_GAP = 1000;
/** Share of the writes to the volume register that change it in a tune that plays samples there. */
const LEAST_MOVES = 0.02;
/** Writes in quick succession, and their share of all volume writes, above which the volume register plays samples. */
const LEAST_VOLUME_WRITES = 1_000;
const VOLUME_SHARE = 0.6;
/** Samples after the end of a piece that are kept, so that the next piece can start late without a gap. */
const TAIL = 24;
/** Most player calls in one piece: when the memory is short, a long recording is left out in part instead of as a whole. */
const MAX_PIECE_BLOCKS = 50;
/** Lowest rate to which a stream is reduced when the memory is short. */
const LEAST_RATE = 4000;
/** Largest sample memory of a score. */
export const MAX_SAMPLE_BYTES = 0xb800;

export interface SampleStream {
  sid: number;
  /** The voice whose oscillator plays the samples; undefined when the volume register does. */
  voice?: number;
  /** The volume that the tune holds in the pauses between its samples, for a stream in the volume register. */
  rest?: number;
  /** Cycles between two samples. */
  period: number;
  values: Uint8Array;
  /** Cycle of each value. */
  cycles: Float64Array;
  /** The first and last write of each sound, for a voice that plays notes in between. */
  spans?: Array<[number, number]>;
}

/** The sample stream of a tune, with its values; undefined when it plays none. */
export function findSampleStream(trace: TraceResult, clockHz: number): SampleStream | undefined {
  const { records, count } = trace;
  const lists = new Map<number, number[]>();
  // The engine numbers the SIDs from an arbitrary start.
  let firstSid = Infinity;
  for (let i = 0; i < count; i += 1) firstSid = Math.min(firstSid, records[4 * i]!);
  for (let i = 0; i < count; i += 1) {
    const reg = records[4 * i + 1]!;
    if (reg !== 1 && reg !== 8 && reg !== 15 && reg !== 24) continue;
    const key = (records[4 * i]! - firstSid) * 32 + reg;
    let list = lists.get(key);
    if (!list) lists.set(key, list = []);
    list.push(i);
  }
  const seconds = (trace.horizonCycles - trace.originCycle) / clockHz;
  // Samples of a voice come first: such a tune can also write its volume often.
  for (const [key, all] of [...lists].sort(([a], [b]) => Number(a % 32 === 24) - Number(b % 32 === 24))) {
    let list = all;
    if (list.length < (key % 32 === 24 ? LEAST_VOLUME_WRITES : MIN_WRITES_PER_SECOND * Math.min(seconds, 2))) continue;
    const gaps = new Map<number, number>();
    for (let k = 1; k < list.length; k += 1) {
      const gap = records[4 * list[k]! + 3]! - records[4 * list[k - 1]! + 3]!;
      gaps.set(gap, (gaps.get(gap) ?? 0) + 1);
    }
    if (key % 32 === 24) {
      // A player that mixes its samples in software writes at uneven distances, so the period is the mean distance.
      let cycles = 0, near = 0;
      for (const [gap, n] of gaps) if (gap <= MAX_VOLUME_GAP) { cycles += gap * n; near += n; }
      // Between short samples the player's own volume writes make up a part of the list.
      if (near < LEAST_VOLUME_WRITES || near < VOLUME_SHARE * list.length || cycles / near > MAX_PERIOD) continue;
      // An interrupt that runs without a sample repeats one value.
      let moves = 0;
      for (let k = 1; k < list.length; k += 1) if ((records[4 * list[k]! + 2]! ^ records[4 * list[k - 1]! + 2]!) & 15) moves += 1;
      if (moves < LEAST_MOVES * list.length) continue;
      const { period, ...grid } = onOneRate(records, list, cycles / near, clockHz / FAST_VOLUME_MAX_RATE, trace.originCycle);
      return { sid: Math.floor(key / 32), period, cycles: grid.cycles, values: grid.values.map((value) => value & 15), rest: restingVolume(records, list) };
    }
    const common = [...gaps].sort((a, b) => b[1] - a[1])[0]!;
    if (common[0] < MIN_PERIOD || common[0] > MAX_PERIOD) continue;
    // With characters or sprites on the screen the video chip delays the interrupt by up to about 20 cycles. The period is
    // then the mean distance.
    let near = 0, wide = 0, total = 0;
    for (const [gap, n] of gaps) {
      if (Math.abs(gap - common[0]) <= 8) near += n;
      if (Math.abs(gap - common[0]) <= 0.2 * common[0]) { wide += n; total += gap * n; }
    }
    // A program that copies its registers to the SID all the time also writes at even distances.
    if (!movesLikeSamples(records, list)) continue;
    // A tune can also play its samples at a few pitches that are close to each other. Their mean would fit none of them.
    const least = clockHz / OSCILLATOR_MAX_RATE, rated = voiceOnOneRate(records, list, least, trace.originCycle);
    const changing = wide < PERIOD_SHARE * list.length || (rated?.rates ?? 0) > 1 ? rated : undefined;
    if (wide < PERIOD_SHARE * list.length && !changing) continue;
    const period = changing?.period ?? (near < PERIOD_SHARE * list.length ? total / wide : common[0]);
    if (!changing) list = withoutExtraWrites(records, list, period);
    const found = { sid: Math.floor(key / 32), voice: Math.floor((key % 32) / 7), period };
    const spans = sampleSpans(trace, list, firstSid + found.sid, found.voice, found.period);
    if (!spans) {
      const grid = changing ?? onSampleGrid(records, list, found.period, trace.originCycle);
      return { ...found, ...grid, values: atSustainLevel(trace, firstSid + found.sid, found.voice, found.period, grid) };
    }
    const own = list.filter((i) => spans.some(([from, to]) => records[4 * i + 3]! >= from && records[4 * i + 3]! <= to));
    const grid = changing ? voiceOnOneRate(records, own, least, trace.originCycle) : { period, ...onSampleGrid(records, own, period, trace.originCycle) };
    if (!grid) continue;
    found.period = grid.period;
    // The voice goes back to its notes, so a pause follows the last sound, which can end within a call.
    const end = grid.values.length, pause = Math.ceil(clockHz / 25 / found.period);
    const values = new Uint8Array(end + pause).fill(grid.values[end - 1] ?? 0), cycles = new Float64Array(end + pause);
    values.set(atSustainLevel(trace, firstSid + found.sid, found.voice, found.period, grid));
    cycles.set(grid.cycles);
    for (let k = end; k < cycles.length; k += 1) cycles[k] = cycles[end - 1]! + (k - end + 1) * found.period;
    return { ...found, spans, values, cycles };
  }
  return undefined;
}

/** Writes in a row, and how many of them have to change the value, for a stream that is a sound and not a register that is written again and again. */
const MOVING_WRITES = 64;
const LEAST_CHANGES = 10;

function movesLikeSamples(records: Float64Array, list: number[]): boolean {
  const changes = (k: number): number => Number(records[4 * list[k]! + 2] !== records[4 * list[k - 1]! + 2]);
  for (let k = 1, within = 0; k < list.length; k += 1) {
    within += changes(k) - (k > MOVING_WRITES ? changes(k - MOVING_WRITES) : 0);
    if (within >= LEAST_CHANGES) return true;
  }
  return false;
}

/** The writes without those that the player makes between two samples, such as a frequency of 0 once per frame. */
function withoutExtraWrites(records: Float64Array, list: number[], period: number): number[] {
  const at = (k: number): number => records[4 * list[k]! + 3]!;
  let kept = -Infinity;
  return list.filter((_, k) => {
    const both = k + 1 < list.length ? at(k + 1) - kept : Infinity;
    // Of two writes in one period, the one that is a period behind the last sample is the sample.
    if (both <= 1.15 * period && Math.abs(at(k) - kept - period) > Math.abs(both - period)) return false;
    kept = at(k);
    return true;
  });
}

/**
 * The volume that is held longest in the pauses of a stream; full volume for a stream without pauses. In a pause the tune
 * writes nothing, or its interrupt goes on and repeats one value.
 */
function restingVolume(records: Float64Array, list: number[]): number {
  const held = new Array<number>(16).fill(0);
  const at = (k: number): number => records[4 * list[k]! + 3]!, volume = (k: number): number => records[4 * list[k]! + 2]! & 15;
  for (let k = 1, first = 0; k <= list.length; k += 1) {
    if (k < list.length && volume(k) === volume(first)) continue;
    // The value is held until the write that changes it.
    const cycles = at(Math.min(k, list.length - 1)) - at(first);
    // The few writes before the first sample are the start of the program, not a pause.
    if (cycles > 4 * MAX_VOLUME_GAP && k > MIN_WRITES_PER_SECOND / 10) held[volume(first)]! += cycles;
    first = k;
  }
  const longest = Math.max(...held);
  return longest ? held.indexOf(longest) : 15;
}

/** Fewest samples in a row that count as a sound of a voice that also plays notes, and fewest attacks of such notes. */
const SPAN_SAMPLES = 64;
const SPAN_MARGIN = 700;
const LEAST_ATTACKS = 4;
/** Cycles for which a held pulse, sawtooth or noise is a note as well, however few attacks there are. Samples use the triangle. */
const LEAST_SOUNDING = 1_000_000;

/**
 * The times in which a voice plays samples, from the first write of a sound to the last, when it plays notes in between.
 * Undefined for a voice that only plays samples.
 */
function sampleSpans({ records, count }: TraceResult, list: number[], sid: number, voice: number, period: number): Array<[number, number]> | undefined {
  const at = (k: number): number => records[4 * list[k]! + 3]!;
  const spans: Array<[number, number]> = [];
  for (let k = 1, first = 0; k <= list.length; k += 1) {
    if (k < list.length && at(k) - at(k - 1) < 3 * period) continue;
    if (k - first >= SPAN_SAMPLES) spans.push([at(first), at(k - 1)]);
    first = k;
  }
  // The control register opens the gate with a waveform several times outside the sounds.
  let attacks = 0, gate = 0, next = 0, sounding = 0, since = -1;
  for (let i = 0; i < count; i += 1) {
    if (records[4 * i] !== sid || records[4 * i + 1] !== voice * 7 + 4) continue;
    const cycle = records[4 * i + 3]!, value = records[4 * i + 2]!;
    while (next < spans.length && spans[next]![1] + 2 * period < cycle) next += 1;
    if (since >= 0) sounding += cycle - since;
    since = -1;
    if (next < spans.length && cycle >= spans[next]![0] - 2 * period) { gate = 1; continue; }
    if (value & 1 && value & 0xe0) since = cycle;
    const sounds = value & 1 && value & 0xf0 ? 1 : 0;
    if (sounds && !gate) attacks += 1;
    gate = sounds;
  }
  return attacks >= LEAST_ATTACKS || sounding >= LEAST_SOUNDING ? spans : undefined;
}

/** The decay rates that reach the sustain level within a twentieth of a second, and the lowest sustain level that is looked at: at 0 there is no sound to scale. */
const FAST_DECAY = 4;
const LEAST_SUSTAIN = 1;

/**
 * The samples of a voice with the level of its envelope. A tune can turn a sample down with a short decay to a sustain level
 * below 15. The player of the score keeps the envelope at its highest level, so the values move less instead, around the one
 * that gives the middle of the triangle. During a slow decay the level hardly falls and is left as it is.
 */
function atSustainLevel({ records, count, originCycle }: TraceResult, sid: number, voice: number, period: number, { values, cycles }: Pick<SampleStream, "values" | "cycles">): Uint8Array {
  const middle = Math.min(255, 2 ** 14 / runCycles(period)), levels = values.slice();
  let decay = 15, sustain = 15, next = 0;
  for (let i = 0; i <= count; i += 1) {
    if (i < count && (records[4 * i] !== sid || records[4 * i + 1] !== voice * 7 + 5 && records[4 * i + 1] !== voice * 7 + 6)) continue;
    const until = i < count ? records[4 * i + 3]! - originCycle : Infinity;
    const gain = decay <= FAST_DECAY && sustain >= LEAST_SUSTAIN ? sustain / 15 : 1;
    for (; next < levels.length && cycles[next]! < until; next += 1) if (gain < 1) levels[next] = Math.round(middle + (values[next]! - middle) * gain);
    if (i === count) break;
    if (records[4 * i + 1] === voice * 7 + 5) decay = records[4 * i + 2]! & 15;
    else sustain = records[4 * i + 2]! >> 4;
  }
  return levels;
}

/**
 * One value per sample period. A tune that stops its sample interrupt between two sounds leaves a pause, which becomes
 * repetitions of the last value, so that the position in the list is the time.
 */
function onSampleGrid(records: Float64Array, list: number[], period: number, origin: number): Pick<SampleStream, "values" | "cycles"> {
  const values: number[] = [], cycles: number[] = [];
  let last = 0;
  for (const i of list) {
    const value = records[4 * i + 2]!, cycle = records[4 * i + 3]! - origin;
    if (cycles.length) {
      const held = values[values.length - 1]!;
      for (let missed = Math.round((cycle - last) / period) - 1, from = last, k = 1; k <= missed; k += 1) { values.push(held); cycles.push(from + k * period); }
    }
    values.push(value);
    cycles.push(cycle);
    last = cycle;
  }
  return { values: Uint8Array.from(values), cycles: Float64Array.from(cycles) };
}

/** Writes over which the distance of the samples is measured, and the change of it that starts a new section. */
const RATE_SPAN = 16;
const RATE_CHANGE = 0.025;

/** The sections of a stream with a constant distance between the samples, as the index of their first write. */
function rateSections(at: Float64Array, span = RATE_SPAN, change = RATE_CHANGE): number[] {
  const starts = [0];
  const mean = (from: number, to: number): number => (at[to]! - at[from]!) / (to - from);
  for (let k = 1; k < at.length; k += 1) {
    const start = starts[starts.length - 1]!;
    if (at[k]! - at[k - 1]! > MAX_VOLUME_GAP) { starts.push(k); continue; }
    if (k - start < span || k + 2 * span >= at.length || at[k + 2 * span]! - at[k]! > 2 * span * MAX_PERIOD) continue;
    const old = mean(start, k), next = mean(k + span, k + 2 * span);
    if (Math.abs(mean(k, k + span) / old - 1) < change || Math.abs(next / old - 1) < change) continue;
    // The change lies where the distances before it fit the old value best and those behind it the new one.
    let best = k, least = Infinity;
    for (let j = k; j <= k + span; j += 1) {
      let error = 0;
      for (let i = k; i < k + 2 * span; i += 1) error += Math.abs(at[i + 1]! - at[i]! - (i < j ? old : next));
      if (error < least) { least = error; best = j; }
    }
    starts.push(best);
    k = best;
  }
  return starts;
}

/**
 * The samples of the volume register at one distance. A tune can change the rate of its interrupt to change the pitch of
 * a sound, but the player has one rate, so the sections with another rate are written at the highest one that the tune
 * uses for a twentieth of its time or more.
 */
function onOneRate(records: Float64Array, list: number[], mean: number, least: number, origin: number): { period: number; values: Uint8Array; cycles: Float64Array } {
  const at = Float64Array.from(list, (i) => records[4 * i + 3]! - origin);
  const starts = rateSections(at);
  const sections = starts.map((from, i) => {
    const to = starts[i + 1] ?? at.length, joins = to < at.length && at[to]! - at[to - 1]! <= MAX_VOLUME_GAP;
    const cycles = to - from > 1 ? (joins ? at[to]! - at[from]! : (at[to - 1]! - at[from]!) * (to - from) / (to - from - 1)) : mean;
    return { from, to, cycles, distance: cycles / (to - from) };
  });
  const total = sections.reduce((sum, { cycles }) => sum + cycles, 0);
  let period = mean, share = 0;
  for (const { cycles, distance } of [...sections].sort((a, b) => a.distance - b.distance)) {
    share += cycles;
    if (share < total / 20) continue;
    if (distance < mean * (1 - RATE_CHANGE)) period = distance;
    break;
  }
  period = Math.max(period, least);
  if (sections.every(({ distance, cycles }) => Math.abs(distance / period - 1) < RATE_CHANGE || cycles < RATE_SPAN * period)) return { period, ...onSampleGrid(records, list, period, origin) };
  const values: number[] = [], cycles: number[] = [];
  for (const { from, to, cycles: length, distance } of sections) {
    const last = cycles[cycles.length - 1];
    if (last !== undefined) for (let k = 1, missed = Math.round((at[from]! - last) / period) - 1; k <= missed; k += 1) { values.push(values[values.length - 1]!); cycles.push(last + k * period); }
    const same = Math.abs(distance / period - 1) < 0.01, n = same ? to - from : Math.max(1, Math.round(length / period));
    for (let k = 0; k < n; k += 1) {
      // The last value stays through a pause behind the section.
      const i = same ? from + k : k === n - 1 ? to - 1 : Math.min(to - 1, from + Math.floor((k + 0.5) * period / distance));
      values.push(records[4 * list[i]! + 2]!);
      cycles.push(same ? at[i]! : at[from]! + k * period);
    }
  }
  return { period, values: Uint8Array.from(values), cycles: Float64Array.from(cycles) };
}

/** Samples that one score can define. */
const MAX_DEFINITIONS = 255;
/** The same for a voice. The video chip delays its interrupt, so the distances vary more. */
const VOICE_RATE_SPAN = 64;
const VOICE_RATE_CHANGE = 0.08;
/** Sections whose rates differ by less than this share play at one rate. A larger share would change their length and pitch. */
const SAME_VOICE_RATE = 0.01;
/** Fewest samples at a rate that counts as one of the tune, and not as a short part that the video chip delays. */
const LEAST_RATE_WRITES = 1_000;

/**
 * The samples of a voice at one distance, for a tune that changes the rate of its interrupt. The rate is the one that the tune
 * uses for most of its writes. Sections whose rates differ only by the jitter of the interrupt are treated as one rate, so that a
 * sound that comes back has the same values. Undefined when the writes are not at even distances.
 */
function voiceOnOneRate(records: Float64Array, list: number[], least: number, origin: number): { period: number; values: Uint8Array; cycles: Float64Array; rates: number } | undefined {
  const at = Float64Array.from(list, (i) => records[4 * i + 3]! - origin), starts = rateSections(at, VOICE_RATE_SPAN, VOICE_RATE_CHANGE);
  const sections = starts.map((from, i) => { const to = starts[i + 1] ?? at.length; return { from, to, distance: to - from > 1 ? (at[to - 1]! - at[from]!) / (to - from - 1) : 0 }; });
  let near = 0;
  for (const { from, to, distance } of sections) for (let k = from + 1; k < to; k += 1) if (Math.abs(at[k]! - at[k - 1]! - distance) <= 0.2 * distance) near += 1;
  if (near < PERIOD_SHARE * list.length) return undefined;
  // The rates of the tune, the most used one first.
  const rates: Array<{ distance: number; writes: number }> = [];
  for (const { from, to, distance } of [...sections].sort((a, b) => b.to - b.from - a.to + a.from)) {
    const known = rates.find((rate) => Math.abs(distance / rate.distance - 1) < SAME_VOICE_RATE), writes = to - from;
    if (!known) { rates.push({ distance, writes }); continue; }
    known.distance = (known.distance * known.writes + distance * writes) / (known.writes + writes);
    known.writes += writes;
  }
  rates.sort((a, b) => b.writes - a.writes);
  if (rates[0]!.distance < MIN_PERIOD || rates[0]!.distance > MAX_PERIOD) return undefined;
  const period = Math.max(least, rates[0]!.distance), values: number[] = [], cycles: number[] = [];
  for (const { from, to, distance: measured } of sections) {
    const last = cycles[cycles.length - 1];
    if (last !== undefined) for (let k = 1, missed = Math.round((at[from]! - last) / period) - 1; k <= missed; k += 1) { values.push(values[values.length - 1]!); cycles.push(last + k * period); }
    const rate = rates.reduce((best, other) => Math.abs(measured / other.distance - 1) < Math.abs(measured / best.distance - 1) ? other : best), ratio = period / rate.distance, same = Math.abs(ratio - 1) < SAME_VOICE_RATE;
    // The output is the value times the cycles that the oscillator runs, which the highest value limits.
    let highest = 1;
    for (let k = from; k < to; k += 1) highest = Math.max(highest, records[4 * list[k]! + 2]!);
    const gain = same ? 1 : Math.min(255 / highest, runCycles(rate.distance) / runCycles(period));
    for (let k = 0, n = same ? to - from : Math.max(1, Math.round((to - from) / ratio)); k < n; k += 1) {
      const i = same ? from + k : Math.min(to - 1, from + Math.floor((k + 0.5) * ratio));
      values.push(Math.round(records[4 * list[i]! + 2]! * gain));
      cycles.push(same ? at[i]! : at[from]! + k * period);
    }
  }
  return { period, values: Uint8Array.from(values), cycles: Float64Array.from(cycles), rates: rates.filter(({ writes }) => writes >= LEAST_RATE_WRITES).length };
}

/** The trace without the writes of a sample stream. Of a stream in the volume register the filter modes stay, with the volume of the pauses. */
export function withoutStream(trace: TraceResult, { sid, voice, rest = 15, spans }: Pick<SampleStream, "sid" | "voice" | "rest" | "spans">): TraceResult {
  let mode = -1;
  const kept: number[] = [];
  let firstSid = Infinity;
  for (let i = 0; i < trace.count; i += 1) firstSid = Math.min(firstSid, trace.records[4 * i]!);
  for (let i = 0; i < trace.count; i += 1) {
    const reg = trace.records[4 * i + 1]!;
    const own = trace.records[4 * i]! - firstSid === sid;
    if (own && reg < 21 && Math.floor(reg / 7) === voice) {
      const cycle = trace.records[4 * i + 3]!;
      // The writes that prepare a sound and those that end it belong to it.
      if (!spans || spans.some(([from, to]) => cycle > from - SPAN_MARGIN && cycle < to + SPAN_MARGIN)) continue;
    }
    let value = trace.records[4 * i + 2]!;
    if (own && voice === undefined && reg === 24) {
      if (value >> 4 === mode) continue;
      mode = value >> 4;
      value = value & 0xf0 | rest;
    }
    kept.push(trace.records[4 * i]!, reg, value, trace.records[4 * i + 3]!);
  }
  return { ...trace, records: Float64Array.from(kept), count: kept.length / 4 };
}

export interface RecoveredSamples {
  /** The `samples` block of the score. */
  block: Record<string, unknown>;
  bytes: number;
  /** Seconds of the stream that did not fit in memory. */
  dropped: number;
  /** The samples of the stream with which the definitions start in the tune. */
  starts?: Array<{ name: string; from: number }>;
}

/**
 * The starts of blocks of `size` samples when each sound has its own grid: a sound begins with the first change after
 * `size` samples or more that stay within `span`, and ends with the next such pause. With `rest` only a pause at that value
 * counts, because the player goes back to it behind a sound.
 */
function soundGrid(values: Uint8Array, size: number, span: number, rest?: number): number[] {
  const starts: number[] = [];
  /** First sample of the current stretch without a change, and its lowest and highest value. */
  let still = 0, low = values[0] ?? 0, high = low, sound = -1;
  for (let i = 1; i <= values.length; i += 1) {
    const value = values[i] ?? 0;
    if (i < values.length && Math.max(high, value) - Math.min(low, value) <= span) {
      low = Math.min(low, value);
      high = Math.max(high, value);
      if (sound >= 0 && i - still + 1 >= size && (rest === undefined || value === rest)) {
        for (let at = sound; at < still; at += size) starts.push(at);
        sound = -1;
      }
      continue;
    }
    if (sound < 0) sound = still === 0 && i < size ? 0 : i;
    still = i;
    low = high = value;
  }
  if (sound >= 0) for (let at = sound; at + size <= values.length; at += size) starts.push(at);
  return starts;
}

/** Writes a stream as sample definitions with their player calls. `callOf` gives the player call at a cycle of the trace, with the part of the call that has passed. `moved` gives samples by which a definition starts earlier in the recording, or later when negative. */
export function recoverSamples(stream: SampleStream, clockHz: number, callCycles: number, callOf: (cycle: number) => number, room = MAX_SAMPLE_BYTES, maxRate = Infinity, moved: ReadonlyMap<string, number> = new Map()): RecoveredSamples | undefined {
  const { values, cycles, period, voice } = stream;
  const volume = voice === undefined;
  /** Bytes of a number of samples in memory. */
  let packed = false;
  const stored = (samples: number): number => volume ? Math.ceil(samples / 2) + 1 : packed ? packedBytes(samples) : samples + 1;
  const size = Math.max(16, Math.round(callCycles / period));
  const span = volume ? 0 : QUIET_SPAN;
  // Blocks are compared by their text; the cut with the fewest different blocks is the one the tune uses: a fixed grid
  // for a tune that never stops its samples, or a grid that starts again with each sound.
  let text = "";
  for (let i = 0; i < values.length; i += 8192) text += String.fromCharCode(...values.subarray(i, i + 8192));
  const block = (from: number): string => text.slice(from, from + size);
  let starts: number[] = [], least = Infinity;
  const consider = (cut: number[]) => {
    const n = new Set(cut.map(block)).size;
    if (n < least) { least = n; starts = cut; }
  };
  consider(soundGrid(values, size, span, volume ? stream.rest : undefined));
  for (let o = 0; o < size; o += 1) consider(Array.from({ length: Math.max(0, Math.floor((text.length - o) / size)) }, (_, i) => o + i * size));
  const blocks = starts.map(block);
  const quiet = (block: string): boolean => {
    let low = 255, high = 0;
    for (let i = 0; i < block.length; i += 1) { const v = block.charCodeAt(i); if (v < low) low = v; if (v > high) high = v; }
    return high - low <= span;
  };
  // In the volume register a held value other than the one of the pauses counts as sound, because the change between the
  // two is a click.
  const sounding = blocks.map((text) => !quiet(text) || (volume && text.charCodeAt(0) !== stream.rest));
  /** Whether block `i` and the one behind it follow each other without a pause. */
  const runsOn = (i: number): boolean => i + 1 < blocks.length && sounding[i]! && sounding[i + 1]! && starts[i + 1] === starts[i]! + size;
  // Two blocks are joined when the first is always followed by the second and the second always follows the first.
  const after = new Map<string, Set<string>>(), before = new Map<string, Set<string>>();
  const note = (map: Map<string, Set<string>>, key: string, value: string) => { const set = map.get(key); if (set) set.add(value); else map.set(key, new Set([value])); };
  blocks.forEach((block, i) => {
    if (!sounding[i]) return;
    note(after, block, runsOn(i) ? blocks[i + 1]! : "");
    note(before, block, i && runsOn(i - 1) ? blocks[i - 1]! : "");
  });
  const joined = (i: number): boolean => i > 0 && runsOn(i - 1) && blocks[i] !== blocks[i - 1]
    && after.get(blocks[i - 1]!)!.size === 1 && before.get(blocks[i]!)!.size === 1;
  /** Of each start of a piece that goes on with another piece without a pause: the start of that piece, and its length in calls. */
  const goesOn = new Map<number, { from: number; calls: number }>();
  let latest = { from: 0, end: -1, calls: 0 };
  /** The starts of the pieces behind which another one follows without a pause. */
  const goesOnAt = new Set<number>();
  const pieces = new Map<string, { name: string; at: number[]; levels: Uint8Array; blocks: number; ends?: boolean; plays: number[]; follows?: boolean; tail?: number }>();
  for (let i = 0, end = 0; i < blocks.length; i = Math.max(end, i + 1)) {
    if (!sounding[i]) continue;
    end = i + 1;
    while (end < blocks.length && joined(end) && end - i < MAX_PIECE_BLOCKS) end += 1;
    const from = starts[i]!;
    const key = text.slice(from, from + (end - i) * size);
    let piece = pieces.get(blocks[i]!);
    if (!piece) {
      // Behind the last block of a sound comes what is left of the sound before the next one starts its own grid.
      const tail = runsOn(end - 1) ? TAIL : 0, next = tail ? 0 : volume ? Math.max(0, Math.min(size, (starts[end] ?? values.length) - starts[end - 1]! - size)) : 0;
      piece = { name: `s${pieces.size + 1}`, at: [], levels: values.slice(from, from + key.length + next), blocks: end - i, plays: [], follows: before.get(blocks[i]!)!.size > 1, tail };
      pieces.set(blocks[i]!, piece);
    } else if (end - i > piece.blocks) {
      // The first time the piece was cut off by the end of the trace.
      piece.levels = values.slice(from, from + key.length);
      piece.blocks = end - i;
      piece.tail = 0;
    }
    const early = -callOf(cycles[from]!);
    if (early > 0) {
      // The part of a sound that the score can still play when the sound starts before the first call.
      const levels = values.slice(from + Math.round(early * callCycles / period), from + key.length);
      if (levels.length > period / callCycles && !pieces.has("early")) pieces.set("early", { name: `s${pieces.size + 1}`, at: [0], levels, blocks: end - i, plays: [] });
      continue;
    }
    const follows = after.get(blocks[end - 1]!)!;
    piece.ends = (volume || stream.spans !== undefined) && follows.size === 1 && follows.has("");
    piece.plays.push(from);
    if (runsOn(end - 1)) goesOnAt.add(from);
    if (latest.end === from) goesOn.set(from, latest);
    latest = { from, end: from + (end - i) * size, calls: (end - i) * size * period / callCycles };
  }
  // The piece that follows may start a little late, so a piece goes on with the samples behind it. They are those that follow
  // it everywhere: with another sound behind it, or a pause, the start of the wrong one would be heard. The last value is
  // held when a sound always follows.
  for (const piece of pieces.values()) {
    if (!piece.tail || !piece.plays.length) continue;
    const behind = piece.plays.map((from) => values.subarray(from + piece.levels.length, from + piece.levels.length + piece.tail!));
    let shared = 0;
    while (shared < piece.tail && behind.every((next) => next[shared] === behind[0]![shared])) shared += 1;
    const tail = behind[0]!.slice(0, shared);
    const held = piece.plays.every((from) => goesOnAt.has(from)) ? piece.tail - tail.length : 0;
    piece.levels = Uint8Array.from([...piece.levels, ...tail, ...new Array<number>(held).fill(tail[tail.length - 1] ?? piece.levels[piece.levels.length - 1]!)]);
  }
  /** Where the score plays the start of a piece, in calls. */
  const playedAt = new Map<number, number>();
  // A piece that goes on with another one starts where the score ends that one.
  const callAt = (from: number): number => {
    const last = goesOn.get(from), played = last && playedAt.get(last.from);
    return played === undefined ? callOf(cycles[from]!) : played + last!.calls;
  };
  const leads = new Map<string, Uint8Array>();
  const place = (piece: { at: number[]; name: string }, from: number): void => {
    const lead = leads.get(piece.name)!.length * period / callCycles, at = Math.round(callAt(from) - lead);
    playedAt.set(from, at + lead);
    if (at >= 0 && piece.at[piece.at.length - 1] !== at) piece.at.push(at);
  };
  for (const piece of pieces.values()) {
    // A piece that starts within a call starts with the call, behind the samples that lie in between, unless different
    // sounds can come before it. The place within the call is the one that most of its starts are close to.
    const phase = (from: number): number => (callAt(from) + 0.01) % 1;
    let usual = piece.plays[0]!, best = Infinity;
    if (!piece.follows) for (const from of piece.plays.slice(0, 64)) {
      const distance = piece.plays.reduce((sum, other) => { const d = Math.abs(phase(other) - phase(from)); return sum + Math.min(d, 1 - d); }, 0);
      if (distance < best - 1e-6) { best = distance; usual = from; }
    }
    const lead = piece.follows || usual === undefined ? new Uint8Array(0) : values.slice(Math.max(0, usual - Math.floor(phase(usual) * callCycles / period)), usual);
    leads.set(piece.name, lead);
    for (const from of piece.plays) place(piece, from);
    if (piece.ends) {
      // The last block is filled up with the value that the stream stops on.
      let length = piece.levels.length;
      while (length > 1 && piece.levels[length - 2] === piece.levels[length - 1]) length -= 1;
      piece.levels = piece.levels.slice(0, length);
    }
    if (lead.length) piece.levels = Uint8Array.from([...lead, ...piece.levels]);
    const by = moved.get(piece.name) ?? 0;
    if (by < 0) piece.levels = piece.levels.slice(Math.min(-by, piece.levels.length - 1));
    else if (by > 0) {
      // Where different sounds come before it, the first value is held.
      const end = usual === undefined ? 0 : usual - lead.length, before = piece.follows ? new Uint8Array(0) : values.slice(Math.max(0, end - by), Math.max(0, end));
      piece.levels = Uint8Array.from([...new Array<number>(by - before.length).fill(before[0] ?? piece.levels[0]!), ...before, ...piece.levels]);
    }
  }
  // A piece can follow one that first plays later in the tune, so its place is known only when all are placed in the order of time.
  playedAt.clear();
  for (const piece of pieces.values()) if (piece.plays.length) piece.at = [];
  for (const [from, piece] of [...pieces.values()].flatMap((piece) => piece.plays.map((from) => [from, piece] as const)).sort(([a], [b]) => a - b)) place(piece, from);
  // When the memory is short, the whole stream plays at a lower rate, down to the lowest one that still sounds like it.
  const full = Math.min(volume ? FAST_VOLUME_MAX_RATE : 8000, Math.round(clockHz / period));
  const need = (): number => [...pieces.values()].reduce((sum, { at, levels }) => sum + (at.length ? stored(levels.length) : 0), 0);
  if (volume && need() > room) {
    const shared = sharedBlock(stream, clockHz, (sample) => callOf(cycles[sample]!), room, Math.min(full, maxRate));
    // Its many short parts are worth it only for a clear gain.
    if (shared && shared.needed < 0.9 * need()) return shared.samples;
  }
  // A score holds a limited number of samples. The ones that sound for the shortest time are left out first, before the rate
  // is chosen, so that the others get their memory.
  let dropped = 0;
  const sounds = (piece: { at: number[]; blocks: number }): number => piece.at.length * piece.blocks;
  for (const [key, piece] of [...pieces].filter(([, { at }]) => at.length).sort(([, a], [, b]) => sounds(b) - sounds(a)).slice(MAX_DEFINITIONS)) {
    dropped += sounds(piece) * size * period / clockHz;
    pieces.delete(key);
  }
  // Before the rate goes down, samples of a voice are stored as steps of 4 bits.
  packed = !volume && need() > room;
  const needed = need();
  const highest = packed ? Math.min(full, Math.floor(clockHz / oscillatorPeriod(clockHz, full, true))) : full;
  const rate = Math.max(LEAST_RATE, Math.min(highest, maxRate, needed > room ? Math.floor(full * room / needed * 0.995) : full));
  if (rate < full) for (const piece of pieces.values()) piece.levels = resample(piece.levels, rate / full);
  // What still does not fit is left out: the pieces that sound longest per byte stay.
  let bytes = 0;
  const kept = [...pieces.values()].filter((piece) => piece.at.length).sort((a, b) => b.at.length - a.at.length || a.at[0]! - b.at[0]!).filter((piece) => {
    if (bytes + stored(piece.levels.length) > room) { dropped += piece.at.length * piece.blocks * size * period / clockHz; return false; }
    bytes += stored(piece.levels.length);
    return true;
  }).sort((a, b) => a.at[0]! - b.at[0]!);
  if (!kept.length) return undefined;
  // One call starts one sample. Of two pieces that begin in the same call the longer one stays.
  const taken = new Set<number>();
  for (const piece of [...kept].sort((a, b) => b.levels.length - a.levels.length)) piece.at = piece.at.filter((at) => !taken.has(at) && taken.add(at));
  const triggers = kept.filter(({ at }) => at.length).map(({ name, at }) => ({ sample: name, at }));
  const begins = kept.flatMap(({ name, plays }) => plays.map((from) => ({ name, from })));
  if (volume) {
    const factor = period * full / clockHz;
    const nibbles = (levels: Uint8Array): string => {
      const data = Math.abs(factor - 1) < 0.001 ? levels : resample(levels, factor);
      return Buffer.from(Uint8Array.from({ length: Math.ceil(data.length / 2) }, (_, i) => data[2 * i]! << 4 | (data[2 * i + 1] ?? data[2 * i]!))).toString("base64");
    };
    return { bytes, dropped, starts: begins, block: { ...(rate >= FAST_VOLUME_MIN_RATE ? { method: "volume_fast" } : {}), rate, defs: Object.fromEntries(kept.map(({ name, levels }) => [name, { b64: nibbles(levels) }])), triggers } };
  }
  // The score's period is the nearest one its player can use.
  const played = oscillatorPeriod(clockHz, rate, packed);
  // At another period the oscillator runs for another time, so the same value has another output. The values are scaled to the
  // output of the tune, around the value at which the stream rests, which becomes the one at which the score's player rests.
  const share = runCycles(period) / runCycles(played), top = oscillatorTop(played), counts = new Uint32Array(256);
  for (const value of values) counts[value]! += 1;
  // A stream that never pauses has no such value; its mean takes the place.
  const most = Math.max(...counts), rest = most > values.length / 20 ? counts.indexOf(most) : values.reduce((sum, value) => sum + value, 0) / values.length;
  // A tune can rest at the end of its range. The values then move only as far as they stay in the range of the player: a
  // sound that is cut off is worse than a step to the resting value. A wider range loses the same at both ends.
  const used = [...counts.keys()].filter((value) => counts[value]! > 0), low = used[0]! * share, high = used[used.length - 1]! * share;
  const shift = high - low > top - 1 ? (1 + top - low - high) / 2 : Math.max(1 - low, Math.min(top - high, oscillatorRest(played) - rest * share));
  const scaled = (levels: Uint8Array): Uint8Array => levels.map((value) => Math.max(1, Math.min(top, Math.round(value * share + shift))));
  return {
    bytes, dropped, starts: begins,
    block: {
      method: "oscillator", on_voice: stream.sid * 3 + voice + 1, ...(packed ? { bits: 4 } : {}), rate,
      defs: Object.fromEntries(kept.map(({ name, levels }) => [name, { levels: Buffer.from(rate === full && played === period ? levels : scaled(resample(levels, period * full / rate / played))).toString("base64") }])),
      triggers,
    },
  };
}

/** Two samples in each byte, the first one in the high half. */
const nibbleText = (data: Uint8Array): string => Buffer.from(Uint8Array.from({ length: Math.ceil(data.length / 2) }, (_, i) => data[2 * i]! << 4 | (data[2 * i + 1] ?? data[2 * i]!))).toString("base64");

/** The samples of a volume stream as recordings that several definitions share, and the memory they need at the full rate. */
function sharedBlock(stream: SampleStream, clockHz: number, callOf: (sample: number) => number, room: number, highest: number): { needed: number; samples: RecoveredSamples } | undefined {
  const rest = stream.rest ?? stream.values[0] ?? 15, shared = shareSamples(stream.values, rest, callOf), own = clockHz / stream.period;
  if (!shared) return undefined;
  const bytesAt = (rate: number): number => shared.recordings.reduce((sum, data) => sum + Math.ceil(data.length * rate / own / 2) + 2, 4);
  const rate = Math.round(Math.min(highest, own, own * room / bytesAt(own) * 0.995));
  if (rate < FAST_VOLUME_MIN_RATE) return undefined;
  const factor = rate / own, defs: Record<string, Record<string, unknown>> = {}, triggers: Array<{ sample: string; at: number[] }> = [];
  shared.recordings.forEach((data, i) => { defs[`s${i + 1}`] = { b64: nibbleText(Math.abs(factor - 1) < 0.001 ? data : resample(data, factor)) }; });
  for (const { recording, skip, at } of shared.starts) {
    const base = `s${recording + 1}`, from = 2 * Math.round(skip * factor / 2);
    const name = recording < 0 ? "off" : from ? `${base}-${from}` : base;
    if (recording < 0) defs.off = { b64: nibbleText(Uint8Array.of(rest, rest)) };
    else if (from) defs[name] = { of: base, skip: from };
    const known = triggers.find(({ sample }) => sample === name);
    if (known) known.at = [...known.at, ...at].sort((a, b) => a - b);
    else triggers.push({ sample: name, at });
  }
  return { needed: bytesAt(own), samples: { bytes: bytesAt(rate), dropped: 0, block: { method: "volume_fast", rate, defs, triggers } } };
}

/** The levels at `factor` times their rate. A lower rate takes the mean of the samples that fall together. */
function resample(levels: Uint8Array, factor: number): Uint8Array {
  if (factor < 0.95) return Uint8Array.from({ length: Math.max(1, Math.floor(levels.length * factor)) }, (_, i) => {
    let sum = 0;
    const from = i / factor, to = Math.min(levels.length, (i + 1) / factor);
    for (let k = Math.floor(from); k < to; k += 1) sum += levels[k]! * (Math.min(k + 1, to) - Math.max(k, from));
    return Math.round(sum / (to - from));
  });
  return Uint8Array.from({ length: Math.max(1, Math.round(levels.length * factor)) }, (_, i) => {
    const at = i / factor, k = Math.min(levels.length - 1, Math.floor(at)), f = at - k;
    return Math.round(levels[k]! * (1 - f) + levels[Math.min(levels.length - 1, k + 1)]! * f);
  });
}
