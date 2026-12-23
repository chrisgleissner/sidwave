// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// The order list of each voice of a score with `tracks`, on the row grid of a tracker export. Every voice of such a score has its
// own length and its own loop target, which is what an order list per voice holds.

import { patternBeats, type ParsedSidwave } from "../sidwave.js";
import { songDoc } from "../sidwaveSongs.js";
import type { ExportedVoice } from "./events.js";

/** One order list entry before it is split to the length of a sequence. */
export interface VoicePart {
  /** First row of the entry, from the start of the voice. */
  row: number;
  rows: number;
  /** Semitones that the score adds to the pattern of this entry; the sequence can be stored without them. */
  transpose: number;
}

export interface VoiceOrder {
  /** Rows of the first pass. */
  rows: number;
  /** Row where the voice continues after its last row; equal to `rows` when the voice plays once and then rests. */
  loopRow: number;
  once: boolean;
  parts: VoicePart[];
  /** Distance, in frames, from the end and the loop target of the voice to their row lines. */
  error: number;
}

export interface VoiceOrderOptions {
  song?: number;
  /** The row whose start is nearest to a frame, and the start of a row. */
  rowOf: (frame: number) => number;
  frameAt: (row: number) => number;
  frameRate: number;
}

/**
 * The order list of `voice` when the score has `tracks`, or undefined for a score with a timeline and for a voice without a
 * track. The parts start at the items of the track, which are the entries of the order list the score was written from.
 */
export function voiceOrder(doc: ParsedSidwave, voice: ExportedVoice, options: VoiceOrderOptions): VoiceOrder | undefined {
  const view = doc.songs ? songDoc(doc, options.song ?? 0) : doc;
  const track = view.tracks?.[`v${voice.id}`];
  if (!track || !voice.loop) return undefined;
  const patterns = view.voices.find((v) => v.id === voice.id)?.patterns ?? {};
  const end = Math.round(voice.loop.end * options.frameRate), start = Math.round(voice.loop.start * options.frameRate);
  const rows = Math.max(1, options.rowOf(end));
  const starts = [0];
  for (const item of track.items) starts.push(starts[starts.length - 1]! + (item.pattern ? patternBeats(patterns[item.pattern]!) : view.song.meter));
  const beats = starts[starts.length - 1]!;
  const rowAt = (item: number): number => Math.round((starts[item]! / beats) * rows);
  const parts: VoicePart[] = [];
  track.items.forEach((item, i) => {
    const row = rowAt(i), length = rowAt(i + 1) - row;
    if (length > 0) parts.push({ row, rows: length, transpose: item.transpose });
  });
  const loopRow = voice.loop.once ? rows : Math.min(rows - 1, rowAt(track.loopTo));
  const error = Math.max(Math.abs(options.frameAt(rows) - end), voice.loop.once ? 0 : Math.abs(options.frameAt(loopRow) - start));
  return { rows, loopRow, once: !!voice.loop.once, parts, error };
}

/** The parts split at the loop row and to at most `longest` rows, which is the length of a sequence. */
export function splitParts(order: VoiceOrder, longest: number): VoicePart[] {
  return order.parts.flatMap((part) => {
    const out: VoicePart[] = [];
    let row = part.row;
    const end = part.row + part.rows;
    while (row < end) {
      const stop = Math.min(end, row + longest, order.loopRow > row ? order.loopRow : Infinity);
      out.push({ row, rows: stop - row, transpose: part.transpose });
      row = stop;
    }
    return out;
  });
}

/** The order of a voice that is silent: one sequence of rests that repeats. */
export const silentOrder = (rows = 64): VoiceOrder => ({ rows, loopRow: 0, once: false, parts: [{ row: 0, rows, transpose: 0 }], error: 0 });

/** Rows of the rest sequence that a voice without a loop repeats after its last entry. */
export const REST_ROWS = 16;

export interface PackOptions {
  /** Longest sequence in rows. */
  longest: number;
  /** Number of sequences the format holds. */
  sequences: number;
  /** The bytes of rows `from` to `to` of a voice with `transpose` taken off its notes; undefined when they do not fit a sequence. */
  encode: (voice: number, from: number, to: number, transpose: number) => Uint8Array | undefined;
  /** True when every note of the rows is still in range with `transpose` taken off. */
  inRange: (voice: number, from: number, to: number, transpose: number) => boolean;
  /** The bytes of `REST_ROWS` silent rows. */
  rest: () => Uint8Array;
}

export interface PackedList { entries: Array<{ sequence: number; transpose: number }>; /** Entry the voice continues at after the last one. */ loop: number }

/** Writes every voice as an order list of sequences that identical passages share, also when they differ in transposition. */
export function packOrders(orders: VoiceOrder[], options: PackOptions): { sequences: Uint8Array[]; lists: PackedList[] } | undefined {
  const sequences: Uint8Array[] = [];
  const seen = new Map<string, number>();
  const add = (bytes: Uint8Array): number => {
    const key = bytes.join();
    let id = seen.get(key);
    if (id === undefined) { id = sequences.length; sequences.push(bytes); seen.set(key, id); }
    return id;
  };
  const lists = orders.map((order, voice): PackedList => {
    const entries: PackedList["entries"] = [];
    let loop = 0;
    const put = (from: number, to: number, wanted: number): void => {
      const transpose = options.inRange(voice, from, to, wanted) ? wanted : 0;
      const bytes = options.encode(voice, from, to, transpose);
      if (bytes === undefined) {
        const middle = from + Math.ceil((to - from) / 2);
        put(from, middle, wanted); put(middle, to, wanted);
        return;
      }
      entries.push({ sequence: add(bytes), transpose });
    };
    for (const part of splitParts(order, options.longest)) {
      if (part.row === order.loopRow) loop = entries.length;
      put(part.row, part.row + part.rows, part.transpose);
    }
    if (order.once) { loop = entries.length; entries.push({ sequence: add(options.rest()), transpose: 0 }); }
    return { entries, loop };
  });
  return sequences.length > options.sequences ? undefined : { sequences, lists };
}
