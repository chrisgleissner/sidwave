// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// Classified differences between two timelines, in units of what a trained listener can just hear.

import { cutoffHz } from "../sidwaveFilterModel.js";
import { STEP_SECONDS, freqHz, stepsIn, type ChipRow, type Onset, type Timeline } from "./timeline.js";

/** Cutoff in Hz below which two cutoffs count as the same. */
const LEAST_CUTOFF = 150;

export type DifferenceClass =
  | "missing_note" | "extra_note" | "wrong_note" | "timing" | "pitch" | "waveform" | "pulse_width" | "level"
  | "cutoff" | "resonance" | "filter_mode" | "filter_route" | "sample" | "flutter" | "sound";

/**
 * Smallest difference of each quantity that counts, chosen at or below the just noticeable difference that listening
 * tests report for trained listeners: about 5 cents for a tone, 1.5 dB for a level that changes, 10 ms for an onset.
 */
export const THRESHOLDS = {
  timingSeconds: 0.012,
  pitchCents: 5,
  /** Noise has no pitch; a change of its colour is heard at larger steps. */
  noiseCents: 40,
  /** Share of the narrower side of the pulse, and the least number of register units. */
  pulseShare: 0.08,
  pulseUnits: 24,
  levelDb: 1.5,
  cutoffCents: 100,
  resonanceSteps: 1,
} as const;

/** Both tunes may write the same change up to 10 ms apart. */
const REACH = stepsIn(0.01);
/** A difference shorter than 15 ms is a transition, not a sound. */
const LEAST_STEPS = stepsIn(0.015);
/** Differences of one class closer than 40 ms are one event. */
const JOIN_STEPS = stepsIn(0.04);
const MATCH_SECONDS = 0.08;
/** Envelope levels at or below this are silent next to the other voices. */
const SILENT = 5;

export interface Difference {
  class: DifferenceClass;
  /** Global voice, 1-based. Absent for the filter and for a difference of the whole sound. */
  voice?: number;
  sid: number;
  start: number;
  end: number;
  /** Largest difference, in `unit`; `times` is that value over the threshold. */
  amount: number;
  unit: string;
  times: number;
  original: string;
  replica: string;
}

const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
export function pitchName(hz: number): string {
  if (!(hz > 0)) return "none";
  const midi = 69 + 12 * Math.log2(hz / 440);
  const near = Math.round(midi);
  const cents = Math.round((midi - near) * 100);
  return `${NAMES[((near % 12) + 12) % 12]}${Math.floor(near / 12) - 1}${cents ? `${cents > 0 ? "+" : ""}${cents}c` : ""}`;
}

export function waveName(ctrl: number): string {
  const waves = [[0x10, "tri"], [0x20, "saw"], [0x40, "pulse"], [0x80, "noise"]] as const;
  const names = waves.filter(([bit]) => ctrl & bit).map(([, name]) => name);
  const flags = [[0x02, "sync"], [0x04, "ring"], [0x08, "test"]] as const;
  return [names.join("+") || "none", ...flags.filter(([bit]) => ctrl & bit).map(([, name]) => name)].join(" ");
}

const db = (level: number): number => 20 * Math.log10((level + 0.5) / 255.5);

/**
 * The chip without the faint samples that the other tune does not play: its volume register holds one value there, or has
 * already reached the end of the sound. Faint samples that both play stay samples. The same holds for the samples of a voice.
 */
function withoutFaintSamples(chip: ChipRow, other: ChipRow): ChipRow {
  const stream = chip.stream.slice(), volume = chip.volume.slice();
  for (let t = 0; t < stream.length; t += 1) if (stream[t] && !other.stream[t] && chip.faint[t] !== 255) { stream[t] = 0; volume[t] = chip.faint[t]!; }
  const voices = chip.voices.map((voice, v) => {
    const drop = voice.stream.map((on, t) => Number(on > 0 && voice.faint[t]! > 0 && !other.voices[v]!.stream[t]));
    if (!drop.some(Boolean)) return voice;
    const heard = (value: number, t: number): number => drop[t] ? 0 : value;
    return { ...voice, stream: voice.stream.map(heard), env: voice.env.map(heard), peak: voice.peak.map(heard) };
  }) as ChipRow["voices"];
  return { ...chip, stream, volume, voices };
}

/** Pairs the onsets of two voices, nearest first in time order. */
export function matchOnsets(a: Onset[], b: Onset[]): { pairs: Array<[number, number]>; missing: number[]; extra: number[] } {
  const pairs: Array<[number, number]> = [], missing: number[] = [], extra: number[] = [];
  let j = 0;
  a.forEach((onset, i) => {
    while (j < b.length && b[j]!.time < onset.time - MATCH_SECONDS) extra.push(j++);
    let best = -1;
    for (let k = j; k < b.length && b[k]!.time <= onset.time + MATCH_SECONDS; k += 1) {
      if (best < 0 || Math.abs(b[k]!.time - onset.time) < Math.abs(b[best]!.time - onset.time)) best = k;
    }
    // The next original note may be the better partner of this one.
    if (best >= 0 && i + 1 < a.length && Math.abs(a[i + 1]!.time - b[best]!.time) < Math.abs(onset.time - b[best]!.time) && best === j) best = -1;
    if (best < 0) { missing.push(i); return; }
    while (j < best) extra.push(j++);
    pairs.push([i, best]);
    j = best + 1;
  });
  while (j < b.length) extra.push(j++);
  return { pairs, missing, extra };
}

interface Judgement { times: number; amount: number }
const SAME: Judgement = { times: 0, amount: 0 };

export function compareTimelines(a: Timeline, b: Timeline, models: Array<"6581" | "8580">): Difference[] {
  const steps = Math.min(a.steps, b.steps);
  const found: Difference[] = [];
  const chips = Math.max(a.chips.length, b.chips.length);
  for (let c = 0; c < chips; c += 1) {
    const own = a.chips[c], other = b.chips[c];
    if (!own || !other) {
      const has = (own ?? other)!;
      for (let v = 0; v < 3; v += 1) if (has.voices[v]!.env.some((e) => e > SILENT)) {
        found.push({ class: own ? "missing_note" : "extra_note", voice: c * 3 + v + 1, sid: c + 1, start: 0, end: steps * STEP_SECONDS, amount: 1, unit: "voice", times: 99,
          original: own ? "plays" : "silent", replica: own ? "silent" : "plays" });
      }
      continue;
    }
    const x = withoutFaintSamples(own, other), y = withoutFaintSamples(other, own);
    const model = models[c] ?? "8580";
    const sounds = (chip: ChipRow, v: number, t: number): boolean => {
      const row = chip.voices[v]!;
      if (chip.stream[t] || row.stream[t]) return false;
      return row.env[t]! > SILENT && (row.ctrl[t]! & 0xf0) !== 0 && !(row.ctrl[t]! & 8) && chip.volume[t]! > 0
        && !(v === 2 && chip.mode[t]! & 8 && !(chip.route[t]! & 4));
    };
    const level = (chip: ChipRow, v: number, t: number): number => sounds(chip, v, t) ? chip.voices[v]!.env[t]! * (chip.volume[t]! / 15) : 0;

    /**
     * Whether the values of a register pair that moves pass each other within 5 ms, in both directions: a slide that takes
     * a step every few milliseconds, and is one step ahead or behind, sounds the same. A vibrato of up to a third of a
     * semitone may be 12 ms ahead or behind.
     */
    const passes = (own: Uint16Array, other: Uint16Array, t: number): boolean => {
      const between = (from: Uint16Array, to: Uint16Array, seconds: number, widest: number): boolean => {
        let least = Infinity, most = 0;
        for (let u = Math.max(0, t - stepsIn(seconds)); u <= Math.min(steps - 1, t + stepsIn(seconds)); u += 1) { least = Math.min(least, to[u]!); most = Math.max(most, to[u]!); }
        return from[t]! >= least && from[t]! <= most && most <= widest * least;
      };
      return (between(own, other, 0.005, Infinity) && between(other, own, 0.005, Infinity)) || (between(own, other, 0.012, 1.02) && between(other, own, 0.012, 1.02));
    };
    for (let v = 0; v < 3; v += 1) {
      const p = x.voices[v]!, q = y.voices[v]!;
      const voice = c * 3 + v;
      const covered = new Uint8Array(steps);
      const cover = (from: number, to: number, bits: number) => { for (let t = Math.max(0, from); t < Math.min(steps, to); t += 1) covered[t]! |= bits; };
      const add = (d: Omit<Difference, "voice" | "sid">) => { found.push({ ...d, voice: voice + 1, sid: c + 1 }); };
      const ao = a.onsets[voice]!.filter((o) => o.step < steps), bo = b.onsets[voice]!.filter((o) => o.step < steps);
      const { pairs, missing, extra } = matchOnsets(ao, bo);
      const nextStart = (list: Onset[], i: number) => list[i + 1]?.step ?? steps;
      // A note without a partner counts only when it sounds and the other tune does not sound the same there.
      const lone = (list: Onset[], i: number, own: ChipRow, other: ChipRow, kind: "missing_note" | "extra_note") => {
        const from = list[i]!.step;
        let to = from, heard = 0;
        for (; to < nextStart(list, i) && to - from < stepsIn(2); to += 1) { if (level(own, v, to) > 2 * SILENT) heard += 1; else if (heard > 0 && to - from > stepsIn(0.02)) break; }
        if (heard < LEAST_STEPS) return;
        let alike = 0;
        for (let t = from; t < to; t += 1) {
          if (level(other, v, t) > SILENT && Math.abs(1200 * Math.log2((own.voices[v]!.freq[t]! + 1) / (other.voices[v]!.freq[t]! + 1))) < 30 && Math.abs(db(level(own, v, t)) - db(level(other, v, t))) < 6) alike += 1;
        }
        // The same sound without a new attack is a difference of level, not of notes. A note can start silent (frequency 0), so only
        // the steps in which it is heard count.
        if (alike > heard / 2) return;
        cover(from, to, 1);
        const name = pitchName(freqHz(own.voices[v]!.freq[Math.min(steps - 1, from + stepsIn(0.02))]!, a.clock));
        add({ class: kind, start: from * STEP_SECONDS, end: to * STEP_SECONDS, amount: 1, unit: "note", times: 20,
          original: kind === "missing_note" ? name : "no note", replica: kind === "missing_note" ? "no note" : name });
      };
      for (const i of missing) lone(ao, i, x, y, "missing_note");
      for (const i of extra) lone(bo, i, y, x, "extra_note");
      for (const [i, j] of pairs) {
        const from = ao[i]!.step, to = nextStart(ao, i);
        const shift = bo[j]!.time - ao[i]!.time;
        if (Math.abs(shift) > THRESHOLDS.timingSeconds && level(x, v, Math.min(steps - 1, from + stepsIn(0.015))) > SILENT) {
          cover(Math.min(from, bo[j]!.step) - stepsIn(0.005), Math.max(from, bo[j]!.step) + stepsIn(0.015), 1);
          add({ class: "timing", start: ao[i]!.time, end: ao[i]!.time + Math.abs(shift), amount: Math.round(shift * 10_000) / 10, unit: "ms", times: Math.abs(shift) / THRESHOLDS.timingSeconds,
            original: `${ao[i]!.time.toFixed(3)} s`, replica: `${bo[j]!.time.toFixed(3)} s` });
        }
        // The pitch over the note decides whether it is another note or the same one out of tune. A slide that is a few
        // milliseconds late is neither, so the nearest pitch within 5 ms counts.
        const cents: number[] = [];
        const nearest = (t: number): number => {
          let least = Infinity;
          for (let u = Math.max(0, t - stepsIn(0.005)); u <= Math.min(steps - 1, t + stepsIn(0.005)); u += 1) {
            const n = q.freq[u] ? 1200 * Math.log2(q.freq[u]! / p.freq[t]!) : Infinity;
            if (Math.abs(n) < Math.abs(least)) least = n;
          }
          return least;
        };
        for (let t = from + stepsIn(0.01); t < Math.min(to, from + stepsIn(0.3), steps); t += 1) {
          if (sounds(x, v, t) && sounds(y, v, t) && !((p.ctrl[t]! | q.ctrl[t]!) & 0x80) && p.freq[t] && q.freq[t]) cents.push(nearest(t));
        }
        if (cents.length < stepsIn(0.02)) continue;
        const middle = [...cents].sort((m, n) => m - n)[cents.length >> 1]!;
        const steady = cents.filter((n) => Math.abs(n - middle) < 30).length;
        if (Math.abs(middle) >= 60 && steady > 0.8 * cents.length) {
          cover(from, to, 2);
          const at = Math.min(steps - 1, from + stepsIn(0.03));
          add({ class: "wrong_note", start: from * STEP_SECONDS, end: to * STEP_SECONDS, amount: Math.round(middle / 10) / 10, unit: "semitones", times: Math.abs(middle) / THRESHOLDS.pitchCents,
            original: pitchName(freqHz(p.freq[at]!, a.clock)), replica: pitchName(freqHz(q.freq[at]!, b.clock)) });
        }
      }

      type Judge = (t: number, u: number) => Judgement;
      const both = (t: number, u: number) => sounds(x, v, t) && sounds(y, v, u);
      /**
       * Whether the level of `chip` at `t` lies between those of `other` from 5 ms before to 5 ms after `t`. The peak of a
       * fast attack can lie between two steps of the grid.
       */
      const onCurve = (chip: ChipRow, other: ChipRow, t: number): boolean => {
        const own = level(chip, v, t), near: number[] = [];
        for (let u = Math.max(0, t - stepsIn(0.005)); u <= Math.min(steps - 1, t + stepsIn(0.005)); u += 1) near.push(level(other, v, u), sounds(other, v, u) ? other.voices[v]!.peak[u]! * (other.volume[u]! / 15) : 0);
        return own >= Math.min(...near) && own <= Math.max(...near);
      };
      const judges: Array<[DifferenceClass, string, Judge, (chip: ChipRow, t: number, clock: Timeline["clock"]) => string, number]> = [
        ["pitch", "cents", (t, u) => {
          if (!both(t, u)) return SAME;
          const f = p.freq[t]!, g = q.freq[u]!;
          if (f === g || (t === u && passes(p.freq, q.freq, t))) return SAME;
          if (!f || !g) return { times: 99, amount: 9999 };
          const cents = 1200 * Math.log2(g / f);
          return { times: Math.abs(cents) / ((p.ctrl[t]! & 0x80) ? THRESHOLDS.noiseCents : THRESHOLDS.pitchCents), amount: Math.round(cents) };
        }, (chip, t, clock) => pitchName(freqHz(chip.voices[v]!.freq[t]!, clock)), 3],
        ["waveform", "bits", (t, u) => {
          if (!sounds(x, v, t) && !sounds(y, v, u)) return SAME;
          // Ring modulation changes the triangle only.
          const heard = (ctrl: number) => ctrl & (ctrl & 0x10 ? 0xfe : 0xfa);
          const change = heard(p.ctrl[t]!) ^ heard(q.ctrl[u]!);
          return change && Math.max(p.env[t]!, q.env[u]!) > SILENT ? { times: 10, amount: change } : SAME;
        }, (chip, t) => waveName(chip.voices[v]!.ctrl[t]!), 1],
        ["pulse_width", "units", (t, u) => {
          if (!both(t, u) || !(p.ctrl[t]! & q.ctrl[u]! & 0x40)) return SAME;
          const m = p.pulse[t]!, n = q.pulse[u]!;
          if (t === u && passes(p.pulse, q.pulse, t)) return SAME;
          // A pulse and its inverse sound the same.
          const amount = Math.min(Math.abs(m - n), Math.abs(4096 - m - n));
          const limit = Math.max(THRESHOLDS.pulseUnits, THRESHOLDS.pulseShare * Math.min(m, 4096 - m));
          return { times: amount / limit, amount: n - m };
        }, (chip, t) => String(chip.voices[v]!.pulse[t]), 1],
        ["level", "dB", (t, u) => {
          const m = level(x, v, t), n = level(y, v, u);
          const loud = Math.max(m, n);
          if (loud <= SILENT) return SAME;
          // A fast attack or release passes through all levels within a step or two, and the grid meets it at another level in each tune.
          if (t === u && onCurve(x, y, t) && onCurve(y, x, t)) return SAME;
          // All silent levels are the same, so a level just above them is not far from one just below them.
          const change = db(Math.max(n, SILENT)) - db(Math.max(m, SILENT));
          // Changes of a quiet tail are heard later than those of a loud note.
          return { times: Math.abs(change) / (loud > 60 ? THRESHOLDS.levelDb : loud > 20 ? 2 * THRESHOLDS.levelDb : 5 * THRESHOLDS.levelDb), amount: Math.round(change * 10) / 10 };
        }, (chip, t) => { const row = chip.voices[v]!; return `level ${Math.round(level(chip, v, t))} with ADSR ${row.ad[t]!.toString(16).padStart(2, "0")}${row.sr[t]!.toString(16).padStart(2, "0")}`.toUpperCase().replace("LEVEL", "level").replace("WITH", "with"); }, 1],
        ["sample", "stream", (t, u) => p.stream[t] === q.stream[u] ? SAME : { times: 20, amount: 1 }, (chip, t) => chip.voices[v]!.stream[t] ? "samples on this voice" : "no samples", 0],
      ];
      for (const [kind, unit, judge, show, mask] of judges) {
        for (const run of runs(steps, judge, (t) => (covered[t]! & mask) === 0)) {
          add({ class: kind, start: run.from * STEP_SECONDS, end: run.to * STEP_SECONDS, amount: run.amount, unit, times: run.times, original: show(x, run.peak, a.clock), replica: show(y, run.peak, b.clock) });
        }
      }
    }

    // The filter counts only while a voice that sounds goes through it.
    const filtered = (chip: ChipRow, t: number): number => { let bits = 0; for (let v = 0; v < 3; v += 1) if (chip.route[t]! & (1 << v) && level(chip, v, t) > SILENT) bits |= 1 << v; return bits; };
    const heard = (t: number) => { let bits = 0; for (let v = 0; v < 3; v += 1) if (level(x, v, t) > SILENT || level(y, v, t) > SILENT) bits |= 1 << v; return bits; };
    const active = (t: number, u: number) => filtered(x, t) !== 0 && filtered(y, u) !== 0 && (x.mode[t]! & 7) !== 0 && (y.mode[u]! & 7) !== 0;
    const chipJudges: Array<[DifferenceClass, string, (t: number, u: number) => Judgement, (chip: ChipRow, t: number) => string]> = [
      ["cutoff", "cents", (t, u) => {
        if (!active(t, u) || x.cutoff[t] === y.cutoff[u] || (t === u && passes(x.cutoff, y.cutoff, t))) return SAME;
        // Below the lowest notes of a tune a cutoff lets hardly anything through, or everything, wherever it is.
        const change = 1200 * Math.log2(Math.max(LEAST_CUTOFF, cutoffHz(y.cutoff[u]!, model)) / Math.max(LEAST_CUTOFF, cutoffHz(x.cutoff[t]!, model)));
        return { times: Math.abs(change) / THRESHOLDS.cutoffCents, amount: Math.round(change) };
      }, (chip, t) => `${chip.cutoff[t]} (${Math.round(cutoffHz(chip.cutoff[t]!, model))} Hz)`],
      ["resonance", "steps", (t, u) => active(t, u) ? { times: Math.abs(y.resonance[u]! - x.resonance[t]!) / (THRESHOLDS.resonanceSteps + 0.01), amount: y.resonance[u]! - x.resonance[t]! } : SAME, (chip, t) => String(chip.resonance[t])],
      ["filter_mode", "bits", (t, u) => (filtered(x, t) || filtered(y, u)) && (x.mode[t]! ^ y.mode[u]!) & 7 ? { times: 10, amount: (x.mode[t]! ^ y.mode[u]!) & 7 } : SAME,
        (chip, t) => ["off", "lowpass", "bandpass", "lowpass+bandpass", "highpass", "lowpass+highpass", "bandpass+highpass", "all"][chip.mode[t]! & 7]!],
      ["filter_route", "voices", (t, u) => { const change = (x.route[t]! ^ y.route[u]!) & heard(t); return change ? { times: 10, amount: change } : SAME; },
        (chip, t) => `voices ${[1, 2, 3].filter((n) => chip.route[t]! & (1 << (n - 1))).join(",") || "none"}`],
      ["sample", "stream", (t, u) => x.stream[t] === y.stream[u] ? SAME : { times: 20, amount: 1 }, (chip, t) => chip.stream[t] ? "samples in the volume register" : "no samples"],
    ];
    for (const [kind, unit, judge, show] of chipJudges) for (const run of runs(steps, judge, () => true)) {
      found.push({ class: kind, sid: c + 1, start: run.from * STEP_SECONDS, end: run.to * STEP_SECONDS, amount: run.amount, unit, times: run.times, original: show(x, run.peak), replica: show(y, run.peak) });
    }
  }
  return found.sort((m, n) => m.start - n.start || (m.voice ?? 0) - (n.voice ?? 0));
}

/**
 * The spans in which `judge` finds a difference above the threshold in both directions of time: a value counts as
 * equal when the other tune has it within REACH steps.
 */
function runs(steps: number, judge: (t: number, u: number) => Judgement, open: (t: number) => boolean): Array<{ from: number; to: number; peak: number; amount: number; times: number }> {
  const result: Array<{ from: number; to: number; peak: number; amount: number; times: number; steps: number }> = [];
  let current: (typeof result)[number] | undefined;
  for (let t = 0; t < steps; t += 1) {
    if (!open(t)) continue;
    const here = judge(t, t);
    if (here.times <= 1) continue;
    let forward = here.times, backward = here.times;
    for (let d = -REACH; d <= REACH; d += 1) {
      const u = t + d;
      if (u < 0 || u >= steps || d === 0) continue;
      forward = Math.min(forward, judge(t, u).times);
      backward = Math.min(backward, judge(u, t).times);
    }
    const times = Math.max(forward, backward);
    if (times <= 1) continue;
    if (current && t - current.to <= JOIN_STEPS) {
      current.to = t + 1;
      current.steps += 1;
      if (times > current.times) { current.times = times; current.peak = t; current.amount = here.amount; }
    } else {
      current = { from: t, to: t + 1, peak: t, amount: here.amount, times, steps: 1 };
      result.push(current);
    }
  }
  return result.filter((run) => run.steps >= LEAST_STEPS);
}
