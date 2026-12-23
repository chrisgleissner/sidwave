// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// The register trace of a tune as what each voice sounds like over time: one row per grid step and voice, with the
// envelope level that the ADSR registers produce. Two tunes with different players become comparable this way, because
// the grid does not depend on when, how often or in which order a player writes.

import type { TraceResult } from "../engine/types.js";

export const CLOCK: Record<"PAL" | "NTSC", number> = { PAL: 985_248, NTSC: 1_022_727 };
/**
 * Grid step in seconds. A player that is called 300 times per second changes the pitch every 3.3 ms, and one that is
 * called 400 times every 2.5 ms, so a coarser grid skips values and sees different ones in two equal tunes.
 */
export const STEP_SECONDS = 0.002;
/** A stream in the volume register that repeats one value for this long is silent. */
const HELD_SECONDS = 0.0125;
/** The number of grid steps that last this long. */
export const stepsIn = (seconds: number): number => Math.round(seconds / STEP_SECONDS);
/** Writes to one register closer than this belong to a sample stream, not to a player call. */
const STREAM_GAP = 700;
const STREAM_WRITES = 48;

/** Cycles per envelope step for each rate nibble (attack; decay and release take three times as long to fall). */
const RATE = [9, 32, 63, 95, 149, 220, 267, 313, 392, 977, 1954, 3126, 3907, 11_720, 19_532, 31_251];
/** The envelope falls more slowly at low levels: the number of rate periods per step below each level. */
const slowdown = (level: number): number => level > 93 ? 1 : level > 54 ? 2 : level > 26 ? 4 : level > 14 ? 8 : level > 6 ? 16 : 30;

export interface VoiceRow {
  freq: Uint16Array;
  pulse: Uint16Array;
  ctrl: Uint8Array;
  ad: Uint8Array;
  sr: Uint8Array;
  /** Envelope level 0..255 at the end of the step. */
  env: Float32Array;
  /** Highest envelope level within the step. */
  peak: Float32Array;
  /** 1 where the samples of the voice move by less than a step of a 4-bit sample, such as at the end of a sound. */
  faint: Uint8Array;
  /** 1 where the voice plays a sample stream through its oscillator; its registers then say nothing about a note. */
  stream: Uint8Array;
}

export interface ChipRow {
  voices: [VoiceRow, VoiceRow, VoiceRow];
  cutoff: Uint16Array;
  resonance: Uint8Array;
  route: Uint8Array;
  mode: Uint8Array;
  volume: Uint8Array;
  /** 1 where the volume register plays a sample stream. */
  stream: Uint8Array;
  /** The volume around which the samples move by a single step, 255 elsewhere. */
  faint: Uint8Array;
}

export interface Onset {
  /** Grid position in seconds, exact to the write. */
  time: number;
  step: number;
}

export interface Timeline {
  clock: "PAL" | "NTSC";
  steps: number;
  chips: ChipRow[];
  /** Gate-on times per global voice (0-based). */
  onsets: Onset[][];
}

export const freqHz = (freq: number, clock: "PAL" | "NTSC"): number => (freq * CLOCK[clock]) / 16_777_216;

/** Marks the writes that belong to a dense stream of one register. */
function streamWrites(times: number[]): Uint8Array {
  const marks = new Uint8Array(times.length);
  for (let start = 0; start < times.length;) {
    let end = start + 1;
    while (end < times.length && times[end]! - times[end - 1]! < STREAM_GAP) end += 1;
    if (end - start >= STREAM_WRITES) marks.fill(1, start, end);
    start = end;
  }
  return marks;
}

/** Sample values that lie this close together are silence. */
const QUIET_STREAM = 2;
/** Sample values that lie this close together are faint: about 30 dB below the full range. */
const FAINT_STREAM = 8;

export function buildTimeline(trace: Pick<TraceResult, "records" | "count" | "clock" | "originCycle">, seconds: number): Timeline {
  const { records, count, clock, originCycle } = trace;
  const hz = CLOCK[clock];
  const stepCycles = hz * STEP_SECONDS;
  const steps = Math.floor(seconds / STEP_SECONDS);
  const ids = [...new Set(Array.from({ length: count }, (_, i) => records[4 * i]!))].sort((a, b) => a - b);
  const perRegister = new Map<string, number[]>();
  const slot = new Int32Array(count);
  const chipOf = new Uint8Array(count);
  for (let i = 0; i < count; i += 1) {
    chipOf[i] = ids.indexOf(records[4 * i]!);
    const key = `${chipOf[i]}:${records[4 * i + 1]}`;
    let list = perRegister.get(key);
    if (!list) perRegister.set(key, list = []);
    slot[i] = list.length;
    list.push(records[4 * i + 3]!);
  }
  const marks = new Map([...perRegister].map(([key, times]) => [key, streamWrites(times)]));
  const voice = (): VoiceRow => ({ freq: new Uint16Array(steps), pulse: new Uint16Array(steps), ctrl: new Uint8Array(steps), ad: new Uint8Array(steps),
    sr: new Uint8Array(steps), env: new Float32Array(steps), peak: new Float32Array(steps), stream: new Uint8Array(steps), faint: new Uint8Array(steps) });
  const chips = ids.map((): ChipRow => ({ voices: [voice(), voice(), voice()], cutoff: new Uint16Array(steps), resonance: new Uint8Array(steps),
    route: new Uint8Array(steps), mode: new Uint8Array(steps), volume: new Uint8Array(steps), stream: new Uint8Array(steps), faint: new Uint8Array(steps).fill(255) }));
  const onsets: Onset[][] = ids.flatMap(() => [[], [], []] as Onset[][]);

  const regs = ids.map(() => new Uint8Array(32));
  const env = ids.map(() => [0, 1, 2].map(() => ({ level: 0, peak: 0, attack: false, at: originCycle, stream: -1 })));
  const volumeStream = ids.map(() => -1);
  /** Lowest and highest sample of each voice in each step; the lowest is 255 without samples. */
  const moves = ids.map(() => [0, 1, 2].map(() => ({ low: new Uint8Array(steps).fill(255), high: new Uint8Array(steps) })));
  /** Lowest and highest volume sample in each step; the lowest is 255 without samples. */
  const held = ids.map(() => ({ low: new Uint8Array(steps).fill(255), high: new Uint8Array(steps) }));

  /** Advances one envelope to `cycle` with the registers that were valid since its last update. */
  const advance = (c: number, v: number, cycle: number) => {
    const e = env[c]![v]!;
    const r = regs[c]!;
    const gate = r[v * 7 + 4]! & 1;
    let left = cycle - e.at;
    e.at = cycle;
    const ad = r[v * 7 + 5]!, sr = r[v * 7 + 6]!;
    const sustain = (sr >> 4) * 17;
    while (left > 0) {
      if (gate && e.attack) {
        const need = (255 - e.level) * RATE[ad >> 4]!;
        if (need > left) { e.level += left / RATE[ad >> 4]!; e.peak = Math.max(e.peak, e.level); return; }
        left -= need; e.level = 255; e.peak = 255; e.attack = false;
        continue;
      }
      const floor = gate ? sustain : 0;
      if (e.level <= floor) return;
      const period = RATE[gate ? ad & 15 : sr & 15]! * slowdown(e.level);
      const stop = Math.max(floor, e.level > 93 ? 93 : e.level > 54 ? 54 : e.level > 26 ? 26 : e.level > 14 ? 14 : e.level > 6 ? 6 : 0);
      const need = (e.level - stop) * period;
      if (need > left) { e.level -= left / period; return; }
      left -= need; e.level = stop;
    }
  };

  /**
   * The pitch and the pulse width that each voice holds for the longest time of a step. Some players write a register twice
   * in a call, and what it holds for half a millisecond in between is not heard.
   */
  const longest = ids.map(() => [0, 1, 2].map(() => [0, 2].map(() => ({ since: originCycle, time: 0, value: 0 }))));
  /** Counts what a register pair has held since its last change; called before the change and at the end of the step. */
  const hold = (c: number, v: number, pair: number, cycle: number) => {
    const held = longest[c]![v]![pair]!, r = regs[c]!, o = v * 7 + 2 * pair;
    if (cycle - held.since > held.time) { held.time = cycle - held.since; held.value = r[o]! | (r[o + 1]! << 8); }
    held.since = cycle;
  };

  /** The last sample of each voice, the time of the one before that counted, and the distance of two samples. */
  const latest = ids.map(() => [0, 1, 2].map(() => ({ value: -1, at: -Infinity, kept: -Infinity, period: 0 })));

  /** Of each voice the last write of its samples, when that one turned the gate on: the start of a note unless samples follow. */
  const gateOn = ids.map(() => [0, 1, 2].map((): { cycle: number; step: number } | undefined => undefined));

  let i = 0;
  for (let step = 0; step < steps; step += 1) {
    const end = originCycle + (step + 1) * stepCycles;
    for (const voices of longest) for (const pairs of voices) for (const held of pairs) held.time = 0;
    const inStream = new Set<string>();
    /**
     * Lowest and highest sample of each stream in this step: a stream that repeats one value is silent. The player can
     * write the register too, between two samples. That value ends within the period of a sample and does not count.
     */
    const span = new Map<string, [number, number]>();
    for (; i < count && records[4 * i + 3]! < end; i += 1) {
      const c = chipOf[i]!, reg = records[4 * i + 1]!, value = records[4 * i + 2]!, cycle = records[4 * i + 3]!;
      if (reg > 24) continue;
      const stream = marks.get(`${c}:${reg}`)![slot[i]!]!;
      if (reg === 24) {
        if (stream) { volumeStream[c] = cycle; inStream.add(`${c}`); const { low, high } = held[c]!; low[step] = Math.min(low[step]!, value & 15); high[step] = Math.max(high[step]!, value & 15); regs[c]![24] = (value & 0xf0) | (regs[c]![24]! & 15); } else regs[c]![24] = value;
        continue;
      }
      if (reg > 20) { regs[c]![reg] = value; continue; }
      const v = Math.floor(reg / 7);
      if (stream && (reg % 7 === 4 || reg % 7 === 1)) {
        const key = `${c}:${v}`;
        inStream.add(key);
        if (reg % 7 === 1) {
          const last = latest[c]![v]!, own = last.at - last.kept, both = cycle - last.kept;
          const between = both <= 1.15 * last.period && Math.abs(own - last.period) > Math.abs(both - last.period);
          if (!between && last.value >= 0) {
            const seen = span.get(key);
            if (!seen) span.set(key, [last.value, last.value]); else { seen[0] = Math.min(seen[0], last.value); seen[1] = Math.max(seen[1], last.value); }
          }
          gateOn[c]![v] = undefined;
          latest[c]![v] = { value, at: cycle, ...(between ? { kept: last.kept, period: last.period } : { kept: last.at, period: own < STREAM_GAP ? own : 0 }) };
        }
        if (reg % 7 === 4) gateOn[c]![v] = value & 1 && !(regs[c]![reg]! & 1) ? { cycle, step } : undefined;
        regs[c]![reg] = value;
        continue;
      }
      if (reg % 7 >= 4) advance(c, v, cycle);
      if (reg % 7 === 4 && value & 1 && !(regs[c]![reg]! & 1)) {
        env[c]![v]!.attack = true;
        onsets[c * 3 + v]!.push({ time: (cycle - originCycle) / hz, step });
      }
      if (reg % 7 < 4) hold(c, v, reg % 7 >> 1, cycle);
      regs[c]![reg] = value;
    }
    ids.forEach((_, c) => {
      const r = regs[c]!, chip = chips[c]!;
      for (let v = 0; v < 3; v += 1) {
        const note = gateOn[c]![v];
        if (note && end - note.cycle > STREAM_GAP) {
          onsets[c * 3 + v]!.push({ time: (note.cycle - originCycle) / hz, step: note.step });
          env[c]![v]!.attack = true;
          gateOn[c]![v] = undefined;
        }
        advance(c, v, end);
        const row = chip.voices[v]!, o = v * 7;
        for (const pair of [0, 1]) hold(c, v, pair, end);
        row.freq[step] = longest[c]![v]![0]!.value;
        row.pulse[step] = longest[c]![v]![1]!.value & 4095;
        row.ctrl[step] = r[o + 4]!;
        row.ad[step] = r[o + 5]!;
        row.sr[step] = r[o + 6]!;
        const streams = inStream.has(`${c}:${v}`);
        const seen = span.get(`${c}:${v}`);
        if (seen) { moves[c]![v]!.low[step] = seen[0]; moves[c]![v]!.high[step] = seen[1]; }
        // An oscillator that stands still puts out a constant level, which nobody hears.
        const silent = !streams && row.freq[step] === 0, e = env[c]![v]!;
        row.env[step] = silent ? 0 : e.level;
        row.peak[step] = silent ? 0 : e.peak;
        e.peak = e.level;
        row.stream[step] = Number(streams);
      }
      chip.cutoff[step] = (r[21]! & 7) | (r[22]! << 3);
      chip.resonance[step] = r[23]! >> 4;
      chip.route[step] = r[23]! & 7;
      chip.mode[step] = r[24]! >> 4;
      // Samples move the volume all the time. What they do to the voices is part of the sound of the samples.
      chip.volume[step] = inStream.has(`${c}`) ? 15 : r[24]! & 15;
      chip.stream[step] = Number(inStream.has(`${c}`));
    });
  }
  // Samples of a voice are silent where they move little around a step, so that a quiet wave does not count as pauses.
  moves.forEach((voices, c) => voices.forEach(({ low, high }, v) => {
    const row = chips[c]!.voices[v]!, around = stepsIn(HELD_SECONDS / 2);
    const stream = row.stream.slice();
    for (let t = 0; t < steps; t += 1) {
      if (!stream[t]) continue;
      let least = 255, most = 0;
      for (let u = Math.max(0, t - around); u <= Math.min(steps - 1, t + around); u += 1) if (stream[u]) { least = Math.min(least, low[u]!); most = Math.max(most, high[u]!); }
      if (most - least <= FAINT_STREAM) row.faint[t] = 1;
      if (most - least <= QUIET_STREAM) { row.stream[t] = 0; row.env[t] = 0; row.peak[t] = 0; }
    }
  }));
  // A stream that repeats one value for longer than a period of its lowest tone is silent and holds that volume. One that
  // moves by a single step, such as the last samples of a sound, is faint.
  held.forEach(({ low, high }, c) => {
    const chip = chips[c]!;
    for (const range of [1, 0]) for (let from = 0; from < steps;) {
      let to = from + 1, least = low[from]!, most = high[from]!;
      if (least < 255) while (to < steps && low[to]! < 255 && Math.max(most, high[to]!) - Math.min(least, low[to]!) <= range) { least = Math.min(least, low[to]!); most = Math.max(most, high[to]!); to += 1; }
      if (least < 255 && most - least <= range && to - from >= stepsIn(HELD_SECONDS)) { if (range) chip.faint.fill(least, from, to); else { chip.stream.fill(0, from, to); chip.volume.fill(least, from, to); } }
      from = to;
    }
  });
  return { clock, steps, chips, onsets };
}
