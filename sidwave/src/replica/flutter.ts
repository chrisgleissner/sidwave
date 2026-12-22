// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// Registers that jump many times per second. The ear hears them as one timbre, whose colour follows from how often a
// voice jumps and how long it stays at each value. The comparison of single moments cannot see that: with a tolerance of
// 5 ms a value of 2.5 ms and one of 5 ms are equal, and so are jumps at 400 and at 200 Hz.

import type { TraceResult } from "../engine/types.js";
import type { Difference } from "./differences.js";
import { CLOCK, stepsIn, type Timeline } from "./timeline.js";

/** Length of the parts that are compared. */
const WINDOW_SECONDS = 0.5;
/** Slower jumps are heard one by one, and the comparison of the moments judges them. */
const JUMPS_PER_SECOND = 40;
/** Largest share by which the number of jumps may differ. */
const RATE_SHARE = 0.2;
/** A register that holds a value for a shorter time is being written in two halves. */
const LEAST_CYCLES = 300;
/** Envelope level below which a voice does not count. */
const QUIET = 12;

interface Quantity { name: string; unit: string; /** Smallest jump. */ jump: number; /** Largest difference of the mean value; for a pulse width 4 % of the period. */ mean: number; value(freq: number, pulse: number, control: number): number | undefined }
/** A voice without a waveform, or whose oscillator the TEST bit stops, has no pitch and no pulse width. */
const sounds = (control: number): boolean => (control & 0xf0) !== 0 && !(control & 8);
const QUANTITIES: Quantity[] = [
  { name: "pitch", unit: "semitones", jump: 1, mean: 0.75, value: (freq, _, control) => freq && sounds(control) ? 12 * Math.log2(freq) : undefined },
  { name: "pulse width", unit: "register units", jump: 100, mean: 160, value: (_, pulse, control) => sounds(control) && control & 0x40 ? pulse : undefined },
  { name: "share of noise", unit: "of the time", jump: 1, mean: 0.08, value: (_, __, control) => sounds(control) ? Number((control & 0x80) !== 0) : undefined },
];

/** Jumps and mean value of each quantity in one window of a voice. */
interface Part { jumps: number; time: number; sum: number }

type Trace = Pick<TraceResult, "records" | "count" | "clock" | "originCycle">;

function partsOf(trace: Trace, chips: number, windows: number): Part[][][] {
  const { records, count, clock, originCycle } = trace, length = WINDOW_SECONDS * CLOCK[clock];
  const ids = [...new Set(Array.from({ length: count }, (_, i) => records[4 * i]!))].sort((a, b) => a - b);
  const parts = Array.from({ length: 3 * chips }, () => QUANTITIES.map(() => Array.from({ length: windows }, (): Part => ({ jumps: 0, time: 0, sum: 0 }))));
  const state = parts.map(() => ({ regs: new Uint8Array(7), since: originCycle, last: QUANTITIES.map((): number | undefined => undefined) }));
  const hold = (voice: number, until: number): void => {
    const own = state[voice]!, held = until - own.since;
    if (held < LEAST_CYCLES) return;
    const [low, high, pulseLow, pulseHigh, control] = own.regs;
    QUANTITIES.forEach(({ jump, value }, q) => {
      const now = value(low! | high! << 8, (pulseLow! | pulseHigh! << 8) & 0xfff, control!);
      if (now === undefined) return;
      // Counted in windows: rounding could otherwise find the end of a window in that same window for ever.
      let from = Math.max(own.since, originCycle);
      for (let window = Math.floor((from - originCycle) / length); from < until && window < windows; window += 1) {
        const to = Math.max(from, Math.min(until, originCycle + (window + 1) * length)), part = parts[voice]![q]![window]!;
        part.time += to - from;
        part.sum += now * (to - from);
        from = to;
      }
      const part = parts[voice]![q]![Math.floor((own.since - originCycle) / length)];
      if (part && own.last[q] !== undefined && Math.abs(now - own.last[q]!) >= jump) part.jumps += 1;
      own.last[q] = now;
    });
    own.since = until;
  };
  for (let i = 0; i < count; i += 1) {
    const chip = ids.indexOf(records[4 * i]!), reg = records[4 * i + 1]!, value = records[4 * i + 2]!, cycle = records[4 * i + 3]!;
    if (reg > 20 || reg % 7 > 4 || chip >= chips) continue;
    const voice = 3 * chip + Math.floor(reg / 7), own = state[voice]!;
    if (own.regs[reg % 7] === value) continue;
    hold(voice, cycle);
    own.regs[reg % 7] = value;
  }
  state.forEach((_, voice) => hold(voice, originCycle + windows * length));
  return parts;
}

/** The parts of the tune in which a voice jumps at another speed, or stays at its values for other times. */
export function compareFlutter(a: Trace, b: Trace, original: Timeline, replica: Timeline): Difference[] {
  const steps = stepsIn(WINDOW_SECONDS), windows = Math.floor(Math.min(original.steps, replica.steps) / steps), chips = Math.min(original.chips.length, replica.chips.length);
  const [x, y] = [partsOf(a, chips, windows), partsOf(b, chips, windows)], result: Difference[] = [];
  for (let voice = 0; voice < 3 * chips; voice += 1) for (let window = 0; window < windows; window += 1) {
    const rows = [original, replica].map(({ chips: all }) => all[Math.floor(voice / 3)]!.voices[voice % 3]!);
    let heard = 0;
    for (let t = window * steps; t < (window + 1) * steps; t += 1) if (rows.every(({ env, stream }) => env[t]! > QUIET && !stream[t])) heard += 1;
    if (heard < 0.8 * steps) continue;
    QUANTITIES.forEach(({ name, unit, mean }, q) => {
      const [m, n] = [x[voice]![q]![window]!, y[voice]![q]![window]!], most = Math.max(m.jumps, n.jumps);
      if (most < JUMPS_PER_SECOND * WINDOW_SECONDS || !m.time || !n.time) return;
      const rate = Math.abs(m.jumps - n.jumps) / most / RATE_SHARE, apart = n.sum / n.time - m.sum / m.time, times = Math.max(rate, Math.abs(apart) / mean);
      if (times <= 1) return;
      const text = ({ jumps, sum, time }: Part): string => `${name} jumps ${Math.round(jumps / WINDOW_SECONDS)} times per second, mean ${Math.round(100 * sum / time) / 100}`;
      result.push({ class: "flutter", sid: Math.floor(voice / 3) + 1, voice: voice + 1, start: window * WINDOW_SECONDS, end: (window + 1) * WINDOW_SECONDS,
        amount: Math.round(1000 * apart) / 1000, unit, times, original: text(m), replica: text(n) });
    });
  }
  return result;
}
