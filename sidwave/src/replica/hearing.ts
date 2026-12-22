// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// How different two renderings sound, moment by moment. The measure compares what the ear receives rather than the
// waveform: the energy in 48 critical bands, spread by the masking of louder neighbours, as loudness (a power law).
// The phase of the oscillators, which differs between two plays of one tune on a C64, does not enter.

import { fft } from "../verify/a1.js";

export const HEARING_RATE = 44_100;
const WINDOW = 1024;
export const HEARING_HOP = 1024;
const BANDS = 48;
const LOW_HZ = 40;
const HIGH_HZ = 15_000;
/** Loudness of the quietest audible band relative to a full-scale one: about 70 dB below it. */
const THRESHOLD = 1e-7;

const erb = (hz: number) => 21.4 * Math.log10(1 + 0.00437 * hz);
const inverse = (e: number) => (10 ** (e / 21.4) - 1) / 0.00437;

const EDGES = Array.from({ length: BANDS + 1 }, (_, i) => inverse(erb(LOW_HZ) + ((erb(HIGH_HZ) - erb(LOW_HZ)) * i) / BANDS));
/** Share of the energy of band `from` that masks band `to`: 24 dB per critical band downwards, 10 dB upwards. */
const PER_BAND = (erb(HIGH_HZ) - erb(LOW_HZ)) / BANDS;
const UP = 10 ** (-1.0 * PER_BAND);
const DOWN = 10 ** (-2.4 * PER_BAND);

/**
 * Loudness, as a share of the mean of the tune, below which a moment counts as quiet: 28 dB below the mean level. The end
 * of a release differs by a few steps of the output there, which the notes before it mask.
 */
const QUIET_SHARE = 0.2;

/** Band loudness per hop, `BANDS` values each. */
export interface Loudness { frames: number; values: Float32Array }

/**
 * The three resolutions: low bands need a window of several periods, or the phase of a bass note would count as a change
 * of its level. Each works on the signal decimated by `step` with the same transform length.
 */
const LAYERS = [{ step: 8, below: 500 }, { step: 2, below: 3000 }, { step: 1, below: Infinity }];

/** The signal low-passed and reduced by `step`. */
function decimate(samples: Int16Array, offset: number, length: number, step: number): Float64Array {
  let x = Float64Array.from({ length }, (_, i) => (samples[offset + i] ?? 0) / 32768);
  for (; step > 1; step /= 2) {
    // Half-band filter: enough stop-band for the bands that this layer supplies.
    const y = new Float64Array(x.length >> 1);
    const at = (i: number) => x[i < 0 ? 0 : i >= x.length ? x.length - 1 : i] ?? 0;
    for (let i = 0; i < y.length; i += 1) {
      const c = 2 * i;
      y[i] = 0.5 * at(c) + 0.3045 * (at(c - 1) + at(c + 1)) - 0.0727 * (at(c - 3) + at(c + 3)) + 0.0182 * (at(c - 5) + at(c + 5));
    }
    x = y;
  }
  return x;
}

export function loudness(samples: Int16Array, offset = 0, length = samples.length - offset): Loudness {
  const window = Float64Array.from({ length: WINDOW }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / WINDOW));
  const frames = Math.max(0, Math.floor((length - WINDOW) / HEARING_HOP) + 1);
  const values = new Float32Array(frames * BANDS);
  const re = new Float64Array(WINDOW), im = new Float64Array(WINDOW), energy = new Float64Array(frames * BANDS);
  for (const { step, below } of LAYERS) {
    const above = LAYERS.reduce((max, layer) => layer.below < below ? Math.max(max, layer.below) : max, 0);
    const bands = Array.from({ length: BANDS }, (_, b) => b).filter((b) => EDGES[b + 1]! <= below && EDGES[b + 1]! > above);
    const x = decimate(samples, offset, length, step);
    const scale = WINDOW / (HEARING_RATE / step);
    for (let f = 0; f < frames; f += 1) {
      // All layers are centred on the same moment.
      const from = Math.round((f * HEARING_HOP + WINDOW / 2) / step - WINDOW / 2);
      for (let i = 0; i < WINDOW; i += 1) { re[i] = (x[from + i] ?? 0) * window[i]!; im[i] = 0; }
      fft(re, im);
      for (const b of bands) {
        // A bin contributes the share of it that lies in the band, so that narrow low bands are not empty.
        const low = EDGES[b]! * scale, high = EDGES[b + 1]! * scale;
        let sum = 0;
        for (let k = Math.floor(low - 0.5); k <= Math.ceil(high + 0.5); k += 1) {
          const share = Math.min(k + 0.5, high) - Math.max(k - 0.5, low);
          if (share > 0 && k > 0 && k < WINDOW / 2) sum += share * (re[k]! ** 2 + im[k]! ** 2);
        }
        energy[f * BANDS + b] = (sum * 4) / (WINDOW * WINDOW);
      }
    }
  }
  const spread = new Float64Array(BANDS);
  for (let f = 0; f < frames; f += 1) {
    let carry = 0;
    for (let b = 0; b < BANDS; b += 1) { carry = Math.max(carry * UP, energy[f * BANDS + b]!); spread[b] = carry; }
    carry = 0;
    for (let b = BANDS - 1; b >= 0; b -= 1) { carry = Math.max(carry * DOWN, energy[f * BANDS + b]!); spread[b] = Math.max(spread[b]!, carry); }
    for (let b = 0; b < BANDS; b += 1) values[f * BANDS + b] = (spread[b]! + THRESHOLD) ** 0.25 - THRESHOLD ** 0.25;
  }
  return { frames, values };
}

/**
 * The perceived difference per hop, 0 for equal sounds and 1 for a sound against silence: the summed loudness
 * difference relative to the loudness of the louder of the two. Each hop is compared with its best match among the
 * neighbouring hops, so that a shift of a few milliseconds, which the timeline judges, does not count here. Quiet
 * moments are weighed against the average loudness of the tune.
 */
export function perceivedDifference(a: Loudness, b: Loudness, reach = 1): Float32Array {
  const frames = Math.max(a.frames, b.frames);
  const result = new Float32Array(frames);
  const total = (l: Loudness, f: number) => { let sum = 0; if (f >= 0 && f < l.frames) for (let k = 0; k < BANDS; k += 1) sum += l.values[f * BANDS + k]!; return sum; };
  let mean = 0;
  for (let f = 0; f < a.frames; f += 1) mean += total(a, f);
  const floor = Math.max(1e-6, (QUIET_SHARE * mean) / Math.max(1, a.frames));
  const distance = (x: Loudness, f: number, y: Loudness, g: number) => {
    let sum = 0;
    for (let k = 0; k < BANDS; k += 1) sum += Math.abs((f < x.frames ? x.values[f * BANDS + k]! : 0) - (g >= 0 && g < y.frames ? y.values[g * BANDS + k]! : 0));
    return sum;
  };
  for (let f = 0; f < frames; f += 1) {
    let ab = Infinity, ba = Infinity;
    for (let d = -reach; d <= reach; d += 1) { ab = Math.min(ab, distance(a, f, b, f + d)); ba = Math.min(ba, distance(b, f, a, f + d)); }
    result[f] = Math.max(ab, ba) / Math.max(floor, total(a, f), total(b, f));
  }
  return result;
}
