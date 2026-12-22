// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// Recovers 8-bit samples that a tune plays through the oscillator of a voice: one write of the frequency high byte per
// sample, thousands of times per second. The stream is cut into blocks of one player call. Blocks that always follow
// each other are joined, so a recording that the tune plays several times is stored once.

import type { TraceResult } from "../engine/types.js";
import { oscillatorPeriod } from "../sidwave18/oscillatorDigi.js";

/** Shortest and longest sample period, share of the writes that must have it, and least writes per second of a stream. */
const MIN_PERIOD = 60;
const MAX_PERIOD = 400;
const PERIOD_SHARE = 0.9;
const MIN_WRITES_PER_SECOND = 1500;
/** A block whose values stay within this distance of each other is silence. */
const QUIET_SPAN = 2;
/** Samples after the end of a piece that are kept, so that the next piece can start late without a gap. */
const TAIL = 24;
/** Most player calls in one piece: when the memory is short, a long recording is left out in part instead of as a whole. */
const MAX_PIECE_BLOCKS = 50;
/** Largest sample memory of a score. */
export const MAX_SAMPLE_BYTES = 0xb800;

export interface SampleStream {
  sid: number;
  voice: number;
  /** Cycles between two samples. */
  period: number;
  values: Uint8Array;
  /** Cycle of each value. */
  cycles: Float64Array;
}

/** The voice that plays a sample stream, with its values; undefined when no voice does. */
export function findSampleStream(trace: TraceResult, clockHz: number): SampleStream | undefined {
  const { records, count } = trace;
  const lists = new Map<number, number[]>();
  // The engine numbers the SIDs from an arbitrary start.
  let firstSid = Infinity;
  for (let i = 0; i < count; i += 1) firstSid = Math.min(firstSid, records[4 * i]!);
  for (let i = 0; i < count; i += 1) {
    const reg = records[4 * i + 1]!;
    if (reg !== 1 && reg !== 8 && reg !== 15) continue;
    const key = (records[4 * i]! - firstSid) * 32 + reg;
    let list = lists.get(key);
    if (!list) lists.set(key, list = []);
    list.push(i);
  }
  const seconds = (trace.horizonCycles - trace.originCycle) / clockHz;
  for (const [key, list] of lists) {
    if (list.length < MIN_WRITES_PER_SECOND * Math.min(seconds, 2)) continue;
    const gaps = new Map<number, number>();
    for (let k = 1; k < list.length; k += 1) {
      const gap = records[4 * list[k]! + 3]! - records[4 * list[k - 1]! + 3]!;
      gaps.set(gap, (gaps.get(gap) ?? 0) + 1);
    }
    const common = [...gaps].sort((a, b) => b[1] - a[1])[0]!;
    if (common[0] < MIN_PERIOD || common[0] > MAX_PERIOD) continue;
    let near = 0;
    for (const [gap, n] of gaps) if (Math.abs(gap - common[0]) <= 8) near += n;
    if (near < PERIOD_SHARE * list.length) continue;
    return { sid: Math.floor(key / 32), voice: Math.floor((key % 32) / 7), period: common[0], ...onSampleGrid(records, list, common[0], trace.originCycle) };
  }
  return undefined;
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

/** The trace without the writes of one voice. */
export function withoutVoice(trace: TraceResult, sid: number, voice: number): TraceResult {
  const kept: number[] = [];
  let firstSid = Infinity;
  for (let i = 0; i < trace.count; i += 1) firstSid = Math.min(firstSid, trace.records[4 * i]!);
  for (let i = 0; i < trace.count; i += 1) {
    const reg = trace.records[4 * i + 1]!;
    if (trace.records[4 * i]! - firstSid === sid && reg < 21 && Math.floor(reg / 7) === voice) continue;
    kept.push(trace.records[4 * i]!, reg, trace.records[4 * i + 2]!, trace.records[4 * i + 3]!);
  }
  return { ...trace, records: Float64Array.from(kept), count: kept.length / 4 };
}

export interface RecoveredSamples {
  /** The `samples` block of the score. */
  block: Record<string, unknown>;
  bytes: number;
  /** Seconds of the stream that did not fit in memory. */
  dropped: number;
}

/** Writes a stream as sample definitions with their player calls. `callOf` gives the player call at a cycle of the trace. */
export function recoverSamples(stream: SampleStream, clockHz: number, callCycles: number, callOf: (cycle: number) => number, room = MAX_SAMPLE_BYTES): RecoveredSamples | undefined {
  const { values, cycles, period } = stream;
  const size = Math.max(16, Math.round(callCycles / period));
  // Blocks are compared by their text; the offset with the fewest different blocks is the one the tune uses.
  let text = "";
  for (let i = 0; i < values.length; i += 8192) text += String.fromCharCode(...values.subarray(i, i + 8192));
  const cut = (offset: number): string[] => {
    const blocks: string[] = [];
    for (let i = offset; i + size <= text.length; i += size) blocks.push(text.slice(i, i + size));
    return blocks;
  };
  let offset = 0, least = Infinity;
  for (let o = 0; o < size; o += 1) {
    const n = new Set(cut(o)).size;
    if (n < least) { least = n; offset = o; }
  }
  const blocks = cut(offset);
  const quiet = (block: string): boolean => {
    let low = 255, high = 0;
    for (let i = 0; i < block.length; i += 1) { const v = block.charCodeAt(i); if (v < low) low = v; if (v > high) high = v; }
    return high - low <= QUIET_SPAN;
  };
  const sounding = blocks.map((block) => !quiet(block));
  // Two blocks are joined when the first is always followed by the second and the second always follows the first.
  const after = new Map<string, Set<string>>(), before = new Map<string, Set<string>>();
  const note = (map: Map<string, Set<string>>, key: string, value: string) => { const set = map.get(key); if (set) set.add(value); else map.set(key, new Set([value])); };
  blocks.forEach((block, i) => {
    if (!sounding[i]) return;
    note(after, block, i + 1 < blocks.length && sounding[i + 1] ? blocks[i + 1]! : "");
    note(before, block, i && sounding[i - 1] ? blocks[i - 1]! : "");
  });
  const joined = (i: number): boolean => i > 0 && sounding[i - 1]! && sounding[i]! && blocks[i] !== blocks[i - 1]
    && after.get(blocks[i - 1]!)!.size === 1 && before.get(blocks[i]!)!.size === 1;
  const pieces = new Map<string, { name: string; at: number[]; levels: Uint8Array; blocks: number }>();
  for (let i = 0, end = 0; i < blocks.length; i = Math.max(end, i + 1)) {
    if (!sounding[i]) continue;
    end = i + 1;
    while (end < blocks.length && joined(end) && end - i < MAX_PIECE_BLOCKS) end += 1;
    const from = offset + i * size;
    const key = text.slice(from, offset + end * size);
    let piece = pieces.get(blocks[i]!);
    if (!piece) {
      const next = end < blocks.length && sounding[end] ? TAIL : 0;
      piece = { name: `s${pieces.size + 1}`, at: [], levels: values.slice(from, from + key.length + next), blocks: end - i };
      pieces.set(blocks[i]!, piece);
    } else if (end - i > piece.blocks) {
      // The first time the piece was cut off by the end of the trace.
      piece.levels = values.slice(from, from + key.length);
      piece.blocks = end - i;
    }
    const at = callOf(cycles[from]!);
    if (at >= 0 && piece.at[piece.at.length - 1] !== at) piece.at.push(at);
  }
  // When the memory is short, the pieces that sound longest per byte stay.
  let bytes = 0, dropped = 0;
  const kept = [...pieces.values()].filter((piece) => piece.at.length).sort((a, b) => b.at.length - a.at.length || a.at[0]! - b.at[0]!).filter((piece) => {
    if (bytes + piece.levels.length + 1 > room) { dropped += piece.at.length * piece.blocks * size * period / clockHz; return false; }
    bytes += piece.levels.length + 1;
    return true;
  }).sort((a, b) => a.at[0]! - b.at[0]!);
  if (!kept.length) return undefined;
  const rate = Math.min(8000, Math.round(clockHz / period));
  // The score's period is the nearest one its player can use.
  const played = oscillatorPeriod(clockHz, rate);
  return {
    bytes, dropped,
    block: {
      method: "oscillator", on_voice: stream.sid * 3 + stream.voice + 1, rate,
      defs: Object.fromEntries(kept.map(({ name, levels }) => [name, { levels: Buffer.from(played === period ? levels : resample(levels, period / played)).toString("base64") }])),
      triggers: kept.map(({ name, at }) => ({ sample: name, at })),
    },
  };
}

function resample(levels: Uint8Array, factor: number): Uint8Array {
  return Uint8Array.from({ length: Math.max(1, Math.round(levels.length * factor)) }, (_, i) => {
    const at = i / factor, k = Math.min(levels.length - 1, Math.floor(at)), f = at - k;
    return Math.round(levels[k]! * (1 - f) + levels[Math.min(levels.length - 1, k + 1)]! * f);
  });
}
