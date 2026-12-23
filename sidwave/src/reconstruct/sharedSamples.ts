// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// Samples of a tune that repeats its sounds at many distances and in many combinations. Such a stream has few equal
// blocks, but most of it was heard before. It is stored once, and a trigger starts in the middle of what is stored.

/** Samples that are compared to find an earlier place. */
const WINDOW = 24;
/** Earlier places that are tried for one window. */
const MAX_PLACES = 48;
/** Most starts, each of which is a sample definition with a trigger. */
const MAX_STARTS = 250;
/** Samples behind a recording that another one follows, because that one may start a little late. */
const TAIL = 24;

export interface SharedSamples {
  /** The recordings. Each ends with the volume of the pauses, or goes on for a moment with what follows. */
  recordings: Uint8Array[];
  /** The places where the score starts to play, with the calls in which it does. `recording` -1 is the end of a sound. */
  starts: Array<{ recording: number; skip: number; at: number[] }>;
}

/**
 * Splits a stream at the player calls. `callOf` gives the player call of a sample. In each call where the stored samples no
 * longer go on as the tune does, the score starts at the earlier place that matches for the longest time, or a new recording
 * begins. Undefined when that takes more starts than a score can have.
 */
export function shareSamples(values: Uint8Array, rest: number, callOf: (sample: number) => number): SharedSamples | undefined {
  const first: number[] = [];
  for (let i = 0; i < values.length; i += 1) {
    const call = Math.floor(callOf(i) + 1e-6);
    while (first.length <= call) first.push(i);
  }
  first.push(values.length);
  const recordings: number[][] = [], indexed: number[] = [], places = new Map<string, Array<[number, number]>>();
  const starts = new Map<string, { recording: number; skip: number; at: number[] }>();
  const windowAt = (data: ArrayLike<number>, at: number): string | undefined => {
    let text = "", moves = false;
    for (let k = at; k < at + WINDOW; k += 1) { text += String.fromCharCode(data[k]!); moves ||= data[k] !== data[at]; }
    return moves ? text : undefined;
  };
  const index = (recording: number): void => {
    const data = recordings[recording]!;
    for (; indexed[recording]! + WINDOW <= data.length; indexed[recording]! += 1) {
      const key = windowAt(data, indexed[recording]!);
      if (key === undefined) continue;
      const list = places.get(key);
      if (!list) places.set(key, [[recording, indexed[recording]!]]);
      else if (list.length < MAX_PLACES) list.push([recording, indexed[recording]!]);
    }
  };
  const start = (recording: number, skip: number, call: number): void => {
    const key = `${recording}:${skip}`, known = starts.get(key);
    if (known) known.at.push(call);
    else starts.set(key, { recording, skip, at: [call] });
  };
  /** How many samples from `at` on sound the same as a recording from `skip` on, which ends with the volume of the pauses. */
  const matching = (recording: number, skip: number, at: number): number => {
    const data = recordings[recording]!;
    let n = 0;
    while (at + n < values.length && (data[skip + n] ?? rest) === values[at + n]) n += 1;
    return n;
  };
  /** The recording that is being written, and the one that still sounds. */
  let open = -1, sounding: { recording: number; from: number } | undefined;
  /** Ends the open recording: what follows it is stored for a moment. */
  const close = (at: number): void => {
    if (open >= 0) for (let k = at; k < Math.min(values.length, at + TAIL); k += 1) recordings[open]!.push(values[k]!);
    open = -1;
  };
  for (let call = 0; call + 1 < first.length;) {
    const at = first[call]!, next = first[call + 1]!;
    if (next === at) { call += 1; continue; }
    let quiet = true;
    for (let k = at; k < next && quiet; k += 1) quiet = values[k] === rest;
    if (quiet) {
      // A recording that has not ended would go on here.
      if (sounding && sounding.from + at < recordings[sounding.recording]!.length) start(-1, 0, call);
      sounding = undefined;
      open = -1;
      call += 1;
      continue;
    }
    let from = at;
    while (from < next + (next - at) && from + WINDOW < values.length && windowAt(values, from) === undefined) from += 1;
    let longest = 0, place: [number, number] | undefined;
    const key = from + WINDOW <= values.length ? windowAt(values, from) : undefined;
    for (const [recording, position] of (key === undefined ? undefined : places.get(key)) ?? []) {
      const skip = position - (from - at);
      if (skip < 0) continue;
      const n = matching(recording, skip, at);
      if (n > longest) { longest = n; place = [recording, skip]; }
    }
    let end = call;
    while (end + 1 < first.length && first[end + 1]! <= at + longest) end += 1;
    if (place && end > call) {
      // A match in the open recording counts on the pause behind its end.
      if (place[0] === open) open = -1;
      else close(at);
      // The player starts at whole bytes, which hold two samples.
      const skip = place[1] - place[1] % 2;
      start(place[0], skip, call);
      sounding = { recording: place[0], from: skip - at };
      call = end;
      continue;
    }
    if (open < 0) {
      open = recordings.length;
      recordings.push([]);
      indexed.push(0);
      start(open, 0, call);
    }
    for (let k = at; k < next; k += 1) recordings[open]!.push(values[k]!);
    index(open);
    sounding = undefined;
    call += 1;
  }
  if (starts.size > MAX_STARTS) return undefined;
  return {
    recordings: recordings.map((data) => {
      let length = data.length;
      while (length > 2 && data[length - 1] === rest && data[length - 2] === rest) length -= 1;
      return Uint8Array.from(data.slice(0, length));
    }),
    starts: [...starts.values()].sort((a, b) => a.at[0]! - b.at[0]!),
  };
}
