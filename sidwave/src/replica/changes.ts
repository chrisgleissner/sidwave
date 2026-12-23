// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// How often a tune changes the pitch or the waveform of a voice. A replica whose player is called half as often leaves out every
// second step of a drum or a fast arpeggio. Each value it plays is one of the original, so the comparison of the registers
// accepts it, and only the sound shows the difference.
import type { TraceResult } from "../engine/types.js";

/** Writes to a voice within this time belong to one step. */
const STEP_CYCLES = 400;
/** Steps that the faster tune makes at least, and how many times as many as the other one. */
const LEAST_STEPS = 6;
const LEAST_RATIO = 1.5;

type Trace = Pick<TraceResult, "records" | "count" | "originCycle">;

/** The cycles at which the frequency or the control register of each voice gets another value, one per step. The key is 3 * SID + voice. */
export function stepsOf({ records, count, originCycle }: Trace): Map<number, number[]> {
  const steps = new Map<number, number[]>(), values = new Map<number, number>();
  let first = Infinity;
  for (let i = 0; i < count; i += 1) first = Math.min(first, records[4 * i]!);
  for (let i = 0; i < count; i += 1) {
    const register = records[4 * i + 1]!, chip = records[4 * i]! - first, value = records[4 * i + 2]!;
    if (register > 20 || ![0, 1, 4].includes(register % 7)) continue;
    const at = 32 * chip + register;
    if (values.get(at) === value) continue;
    values.set(at, value);
    const voice = 3 * chip + Math.floor(register / 7), cycle = records[4 * i + 3]! - originCycle;
    let list = steps.get(voice);
    if (!list) steps.set(voice, list = []);
    if (!list.length || cycle - list[list.length - 1]! > STEP_CYCLES) list.push(cycle);
  }
  return steps;
}

/** The voice whose steps between two cycles are the most different in number, with the steps of both tunes; undefined when none is clearly faster. */
export function fasterVoice(original: Map<number, number[]>, replica: Map<number, number[]>, from: number, to: number): { voice: number; original: number; replica: number } | undefined {
  const within = (list: number[] = []): number => list.reduce((n, cycle) => n + Number(cycle >= from && cycle < to), 0);
  let best: { voice: number; original: number; replica: number } | undefined, most = LEAST_RATIO;
  for (const voice of new Set([...original.keys(), ...replica.keys()])) {
    const [a, b] = [within(original.get(voice)), within(replica.get(voice))], ratio = Math.max(a, b) / Math.max(1, Math.min(a, b));
    if (Math.max(a, b) < LEAST_STEPS || ratio < most) continue;
    most = ratio;
    best = { voice, original: a, replica: b };
  }
  return best;
}
