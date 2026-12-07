// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.

/**
 * Host model of the Ultimate Audio sampler output (SIDWave 1.7): the voice state machine, the per-voice volume and
 * pan stage and the saturating stereo sum of the FPGA, then the firmware audio mixer's sampler channels. It plays the
 * register writes a score produces per player call, so a render hears what the trace shows.
 *
 * The balance between the sampler and the SID render is not calibrated against a C64 Ultimate recording. The render
 * reports it as `uncalibrated`, and `gainDb` moves the sampler against the SID.
 */

import { SAMPLER_CLOCK, SAMPLER_REG, SAMPLER_VOICE_STRIDE, SAMPLER_VOICES, samplerPeriod, type SamplerTarget } from "./sidwaveSampler.js";

/** Firmware mixer pan curve (index 0-10, "Left 5" to "Right 5"). */
const PAN_CURVE = [0, 40, 79, 116, 150, 181, 207, 228, 243, 253, 256];

/** Firmware mixer volume steps: index 0 = off, 24 = 0 dB (0x80), 30 = +6 dB. */
const VOLUME_STEPS = [
  0x00, 0x01, 0x02, 0x04, 0x06, 0x08, 0x10, 0x12, 0x14, 0x17, 0x1a, 0x1d, 0x20, 0x24, 0x28, 0x2d,
  0x33, 0x39, 0x40, 0x48, 0x51, 0x5b, 0x66, 0x72, 0x80, 0x90, 0xa1, 0xb5, 0xcb, 0xe4, 0xff,
];

export interface SamplerMixerSettings {
  /** Firmware "Vol Sampler L/R" index 0-30 (default 24, 0 dB). */
  volume?: number;
  /** Firmware "Pan Sampler L" and "Pan Sampler R" index 0-10 (defaults 2, "Left 3", and 8, "Right 3"). */
  panLeft?: number;
  panRight?: number;
  /** Gain of the sampler against the SID render in dB (default 0). */
  gainDb?: number;
}

export interface SamplerRenderInput {
  target: SamplerTarget;
  /** The bank as the sampler sees it at REU address $1000000 + base. */
  bank: Uint8Array;
  base: number;
  /** Register writes per player call, offsets from $DF20. */
  frames: ReadonlyMap<number, ReadonlyArray<readonly [number, number]>>;
  /** Player calls per second. */
  fps: number;
}

export interface SamplerRender {
  left: Float32Array;
  right: Float32Array;
  /** Output samples where the 21-bit voice sum saturated. */
  saturated: number;
}

interface Voice {
  regs: Uint8Array;
  state: "idle" | "playing" | "finished";
  position: number;
  out: number;
  /** Next output change, in sampler clock ticks. */
  next: number;
  /** The sample fetched for the next change. */
  fetched: number;
}

const u24 = (r: Uint8Array, at: number) => (r[at]! << 16) | (r[at + 1]! << 8) | r[at + 2]!;

/**
 * Renders the sampler's stereo output at `sampleRate` for `seconds`, as floats with 1.0 = 16-bit full scale. The voice
 * model follows the FPGA: an enable from idle starts at byte 0 with output 0 for one period, each period outputs the
 * sample fetched in the previous one, the position after a fetch equal to repeat B jumps to repeat A while enable and
 * repeat are set, the position equal to the length finishes the voice, and a stopped voice keeps its last output.
 */
export function renderSampler(input: SamplerRenderInput, sampleRate: number, seconds: number, settings: SamplerMixerSettings = {}): SamplerRender {
  const total = Math.max(0, Math.round(seconds * sampleRate));
  const left = new Float32Array(total);
  const right = new Float32Array(total);
  const voices: Voice[] = Array.from({ length: SAMPLER_VOICES }, () => ({ regs: new Uint8Array(32), state: "idle", position: 0, out: 0, next: 0, fetched: 0 }));
  const bankStart = input.base;
  const fetchByte = (address: number) => {
    const at = address - bankStart;
    return at >= 0 && at < input.bank.length ? input.bank[at]! : 0;
  };
  const sixteen = (r: Uint8Array) => (r[SAMPLER_REG.control]! & 0x30) === 0x10;
  const fetch = (v: Voice) => {
    const r = v.regs;
    const start = ((r[SAMPLER_REG.start]! & 3) << 24 | u24(r, SAMPLER_REG.start + 1)) - 0x1000000;
    if (sixteen(r)) {
      const lo = fetchByte(start + v.position);
      const hi = fetchByte(start + v.position + 1);
      v.fetched = ((hi << 24) >> 16) | lo;
      v.position += 2;
    } else {
      v.fetched = (fetchByte(start + v.position) << 24) >> 16;
      v.position += 1;
    }
  };
  const period = (r: Uint8Array) => samplerPeriod((r[SAMPLER_REG.divider]! << 8) | r[SAMPLER_REG.divider + 1]!, sixteen(r) ? 16 : 8, input.target);
  const write = (offset: number, value: number, tick: number) => {
    const n = Math.floor(offset / SAMPLER_VOICE_STRIDE);
    if (n >= SAMPLER_VOICES) return;
    const v = voices[n]!;
    const reg = offset % SAMPLER_VOICE_STRIDE;
    v.regs[reg] = value;
    if (reg !== SAMPLER_REG.control) return;
    const enable = (value & 1) !== 0;
    const repeat = (value & 2) !== 0;
    if (v.state === "idle" && enable) {
      v.state = "playing";
      v.position = 0;
      v.out = 0;
      fetch(v);
      v.next = tick + period(v.regs);
    } else if (v.state === "playing" && !enable && !repeat) v.state = "idle";
    else if (v.state === "finished" && !enable) v.state = "idle";
  };
  const advance = (v: Voice, tick: number) => {
    while (v.state === "playing" && v.next <= tick) {
      const r = v.regs;
      v.out = v.fetched;
      const enable = (r[SAMPLER_REG.control]! & 1) !== 0;
      const repeat = (r[SAMPLER_REG.control]! & 2) !== 0;
      if (v.position === u24(r, SAMPLER_REG.repeatB)) {
        if (enable && repeat) v.position = u24(r, SAMPLER_REG.repeatA);
      } else if (v.position === u24(r, SAMPLER_REG.length)) {
        v.state = "finished";
        break;
      }
      fetch(v);
      v.next += period(r);
    }
  };
  const frames = [...input.frames.keys()].sort((a, b) => a - b);
  let frameIndex = 0;
  const ticksPerSample = SAMPLER_CLOCK / sampleRate;
  const ticksPerFrame = SAMPLER_CLOCK / input.fps;
  const mixerVolume = VOLUME_STEPS[settings.volume ?? 24]! / 0x80;
  const panL = settings.panLeft ?? 2;
  const panR = settings.panRight ?? 8;
  // Firmware mixer: a channel panned to index p reaches the left output with PAN_CURVE[10 - p] and the right with PAN_CURVE[p].
  const gain = 10 ** ((settings.gainDb ?? 0) / 20) * mixerVolume / 256;
  const lToLeft = PAN_CURVE[10 - panL]! * gain, lToRight = PAN_CURVE[panL]! * gain;
  const rToLeft = PAN_CURVE[10 - panR]! * gain, rToRight = PAN_CURVE[panR]! * gain;
  const LIMIT = (1 << 20) - 1;
  let saturated = 0;
  for (let i = 0; i < total; i++) {
    const tick = i * ticksPerSample;
    while (frameIndex < frames.length && frames[frameIndex]! * ticksPerFrame <= tick) {
      const frame = frames[frameIndex++]!;
      const at = frame * ticksPerFrame;
      for (const v of voices) advance(v, at);
      for (const [offset, value] of input.frames.get(frame)!) write(offset, value, at);
    }
    let accL = 0, accR = 0, clip = false;
    for (const v of voices) {
      advance(v, tick);
      const r = v.regs;
      const scaled = (v.out * (r[SAMPLER_REG.volume]! & 63)) >> 5;
      const pan = r[SAMPLER_REG.pan]! & 15;
      const pl = pan & 8 ? 7 - (pan & 7) : 7;
      const pr = pan & 8 ? 7 : pan & 7;
      accL += scaled * pl;
      accR += scaled * pr;
      if (accL > LIMIT) { accL = LIMIT; clip = true; } else if (accL < -LIMIT - 1) { accL = -LIMIT - 1; clip = true; }
      if (accR > LIMIT) { accR = LIMIT; clip = true; } else if (accR < -LIMIT - 1) { accR = -LIMIT - 1; clip = true; }
    }
    if (clip) saturated++;
    // Top 18 bits of the 21-bit sum, then 18-bit full scale to 1.0.
    const sl = (accL >> 3) / 131072;
    const sr = (accR >> 3) / 131072;
    left[i] = sl * lToLeft + sr * rToLeft;
    right[i] = sl * lToRight + sr * rToRight;
  }
  return { left, right, saturated };
}
