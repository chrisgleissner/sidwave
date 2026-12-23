// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// When the envelope of a voice really begins to rise after the gate goes on. The chip counts cycles up to the period of the
// present rate, and a counter that is already past the period of a new rate goes on to 32768 first. The order and the time of
// the writes to the gate and to the envelope registers therefore decide whether an attack starts at once or 33 ms later,
// although the registers hold the same values after the call.
import type { TraceResult } from "../engine/types.js";

/** Cycles per envelope step for each rate; a decay and a release take more periods for a step at low levels. */
const PERIODS = [9, 32, 63, 95, 149, 220, 267, 313, 392, 977, 1954, 3126, 3907, 11_720, 19_532, 31_251];
const periodsPerStep = (level: number): number => level > 93 ? 1 : level > 54 ? 2 : level > 26 ? 4 : level > 14 ? 8 : level > 6 ? 16 : 30;
const COUNTER_CYCLES = 0x7fff;
/** An attack counts as begun when the envelope has risen by this many of its 255 levels. */
const RISE = 8;

export interface Attack {
  /** Number of the SID in the order of the trace, from 0. */
  chip: number;
  voice: number;
  /** Cycle in which the gate goes on, from the origin of the trace. */
  cycle: number;
  /** Cycles until the envelope has risen. */
  wait: number;
  /** The counter of the envelope had passed the period of the attack, which then began 33 ms late. */
  late: boolean;
}

/** A release counts when the note is above this level, and when its rate takes less than this many cycles for a step. */
const HEARD_LEVEL = 20, SLOW_RELEASE = 4_000;

/** All attacks of a trace in the order of their gates. An attack whose gate goes off before the envelope rises is left out. */
export const attacksOf = (trace: Pick<TraceResult, "records" | "count" | "originCycle">): Attack[] => envelopeStarts(trace).attacks;

/**
 * The attacks of a trace, and its releases, which have the same fields: `cycle` is when the gate goes off and `wait` the time
 * until the envelope begins to fall. A decay is mostly slower than the release behind it, so its counter is often past the
 * period of the release, and the note then holds its level for 33 ms more.
 */
export function envelopeStarts(trace: Pick<TraceResult, "records" | "count" | "originCycle">): { attacks: Attack[]; releases: Attack[] } {
  const { records, count, originCycle } = trace;
  const voices = new Map<number, ReturnType<typeof fresh>>();
  const fresh = (chip: number, voice: number) => ({ chip, voice, ctrl: 0, ad: 0, sr: 0, attack: false, level: 0, counter: 0, slow: 0, at: originCycle, on: -1, off: -1, from: 0 });
  const attacks: Attack[] = [], releases: Attack[] = [];
  const chips: number[] = [];
  const advance = (v: ReturnType<typeof fresh>, cycle: number): void => {
    const gate = v.ctrl & 1;
    while (v.at < cycle) {
      const period = PERIODS[!gate ? v.sr & 15 : v.attack ? v.ad >> 4 : v.ad & 15]!;
      const wait = (v.counter < period ? 0 : COUNTER_CYCLES) + period - v.counter;
      if (v.at + wait > cycle) { v.counter += cycle - v.at; v.at = cycle; return; }
      v.at += wait;
      v.counter = 0;
      if (!gate && v.off >= 0) {
        if (period < SLOW_RELEASE) releases.push({ chip: v.chip, voice: v.voice, cycle: v.off - originCycle, wait: v.at - v.off, late: v.at - v.off > COUNTER_CYCLES / 2 });
        v.off = -1;
      }
      if (gate && v.attack) {
        v.slow = 0;
        v.level = Math.min(255, v.level + 1);
        if (v.on >= 0 && v.level >= Math.min(255, v.from + RISE)) { attacks.push({ chip: v.chip, voice: v.voice, cycle: v.on - originCycle, wait: v.at - v.on, late: v.at - v.on - RISE * period > COUNTER_CYCLES / 2 }); v.on = -1; }
        if (v.level === 255) v.attack = false;
      } else if (v.level === 0 || (gate && v.level === (v.sr >> 4) * 17)) {
        // The level stays, and only the counter goes on.
        v.counter = (cycle - v.at) % period;
        v.at = cycle;
      } else if (++v.slow >= periodsPerStep(v.level)) { v.slow = 0; v.level -= 1; }
    }
  };
  for (let i = 0; i < count; i += 1) {
    const register = records[4 * i + 1]!, value = records[4 * i + 2]!;
    if (register > 20 || register % 7 < 4) continue;
    const id = records[4 * i]!;
    if (!chips.includes(id)) chips.push(id);
    const key = 3 * id + Math.floor(register / 7);
    let v = voices.get(key);
    if (!v) voices.set(key, v = fresh(id, Math.floor(register / 7)));
    advance(v, records[4 * i + 3]!);
    if (register % 7 === 5) v.ad = value;
    else if (register % 7 === 6) v.sr = value;
    else {
      if (value & 1 && !(v.ctrl & 1)) { v.attack = true; v.on = v.at; v.from = v.level; v.off = -1; }
      else if (!(value & 1)) { v.on = -1; if (v.ctrl & 1 && v.level > HEARD_LEVEL) v.off = v.at; }
      v.ctrl = value;
    }
  }
  chips.sort((x, y) => x - y);
  const ordered = (starts: Attack[]): Attack[] => starts.map((start) => ({ ...start, chip: chips.indexOf(start.chip) })).sort((x, y) => x.cycle - y.cycle);
  return { attacks: ordered(attacks), releases: ordered(releases) };
}

/** Gates of one note in two tunes are at most this far apart, and attacks that differ by less sound the same (cycles). */
const SAME_NOTE = 8_000, LATE_ATTACK = 5_000;

/** The attack or release from cycle `from` to `to` that begins at the most different time in the two tunes. */
export function lateAttack(a: readonly Attack[], b: readonly Attack[], from: number, to: number): { original: Attack; replica: Attack } | undefined {
  let worst: { original: Attack; replica: Attack } | undefined;
  for (const original of a) {
    if (original.cycle < from || original.cycle > to) continue;
    const replica = b.find((x) => x.chip === original.chip && x.voice === original.voice && Math.abs(x.cycle - original.cycle) <= SAME_NOTE);
    if (!replica) continue;
    const late = Math.abs(replica.wait - original.wait);
    if (late > LATE_ATTACK && (!worst || late > Math.abs(worst.replica.wait - worst.original.wait))) worst = { original, replica };
  }
  return worst;
}
