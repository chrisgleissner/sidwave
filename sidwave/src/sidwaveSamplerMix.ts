// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.

/**
 * Host model of the Ultimate Audio sampler output (SIDWave 1.7): the voice state machine, the per-voice volume and
 * pan stage and the saturating stereo sum of the FPGA, then the firmware audio mixer's sampler channels. It plays the
 * register writes a score produces per player call, so a render hears what the trace shows.
 *
 * The level of the sampler against the SID render comes from a calibration (data/sampler/calibration.json): a measured
 * gain, pan matrix, volume law and 16-bit correction at one firmware mixer setting, with the device, firmware, date and
 * method it was measured with. `gainDb` in the settings adds to the calibrated level.
 */

import { readFileSync } from "node:fs";
import { SAMPLER_CLOCK, SAMPLER_REG, SAMPLER_VOICE_STRIDE, SAMPLER_VOICES, samplerPeriod, type SamplerTarget } from "./sidwaveSampler.js";

/** Firmware mixer setting of the sampler channels. */
export interface SamplerMixerSetting {
  /** "Vol Sampler L/R" index 0-30. */
  volume: number;
  /** "Pan Sampler L" and "Pan Sampler R" index 0-10. */
  panLeft: number;
  panRight: number;
}

/**
 * How the sampler output relates to the SID render at one mixer setting. Linear gains map the sampler's 18-bit
 * output channel at full scale to the render's float output, where 1.0 is the full scale of the SID render.
 */
export interface SamplerCalibration {
  id: string;
  /** The target it was measured on, or "any" for the model. */
  target: SamplerTarget | "any";
  /** "measured" on a device, or "model" (FPGA and firmware source, no level measurement). */
  evidence: "measured" | "model";
  /** The mixer setting of the measurement. */
  mixer: SamplerMixerSetting;
  /** Gain in dB applied to the matrix (default 0). */
  gainDb?: number;
  /**
   * Measured gains from the sampler's left and right channels to the left and right outputs, crosstalk included.
   * Absent: the firmware pan model at `mixer`.
   */
  matrix?: { leftToLeft: number; leftToRight: number; rightToLeft: number; rightToRight: number };
  /** Points [register volume 0-63, linear gain relative to volume 32]; linear between points. Absent: volume / 32. */
  volumeLaw?: Array<[number, number]>;
  /** Level of a 16-bit voice against an 8-bit voice with the same full-scale content, in dB (default 0). */
  sixteenBitDb?: number;
  /**
   * The SID model of the render the matrix refers to, and the factor for a render of the other model (the SID render
   * level differs between models, the sampler does not).
   */
  sidModel?: "6581" | "8580";
  otherSidModelScale?: number;
  provenance: { device: string; firmware: string; date: string; method: string; [key: string]: unknown };
}

export interface SamplerCalibrationSet {
  /** Per target, the id of the calibration used when none matches the mixer setting. */
  defaults: Partial<Record<SamplerTarget, string>>;
  calibrations: SamplerCalibration[];
}

let shipped: SamplerCalibrationSet | undefined;

/** The calibrations shipped in data/sampler/calibration.json. */
export function samplerCalibrations(): SamplerCalibrationSet {
  shipped ??= checkSamplerCalibrations(JSON.parse(readFileSync(new URL("../data/sampler/calibration.json", import.meta.url), "utf8")));
  return shipped;
}

/** Checks a calibration set and returns it; throws with the path of the first problem. */
export function checkSamplerCalibrations(value: unknown): SamplerCalibrationSet {
  const fail = (path: string, message: string): never => { throw new Error(`sampler calibration ${path}: ${message}`); };
  const isMap = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  const finite = (v: unknown, path: string) => (typeof v === "number" && Number.isFinite(v) ? v : fail(path, "expected a number"));
  const index = (v: unknown, path: string, max: number) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max ? v as number : fail(path, `expected an integer 0-${max}`));
  if (!isMap(value) || !isMap(value.defaults) || !Array.isArray(value.calibrations)) return fail("$", "expected { defaults, calibrations }");
  const ids = new Set<string>();
  value.calibrations.forEach((c: unknown, i) => {
    const at = `$.calibrations[${i}]`;
    if (!isMap(c) || typeof c.id !== "string" || !c.id) return fail(at, "expected an object with an id");
    if (ids.has(c.id)) fail(`${at}.id`, `duplicate id ${c.id}`);
    ids.add(c.id);
    if (c.evidence !== "measured" && c.evidence !== "model") fail(`${at}.evidence`, "expected measured or model");
    if (!isMap(c.mixer)) return fail(`${at}.mixer`, "expected { volume, panLeft, panRight }");
    index(c.mixer.volume, `${at}.mixer.volume`, 30); index(c.mixer.panLeft, `${at}.mixer.panLeft`, 10); index(c.mixer.panRight, `${at}.mixer.panRight`, 10);
    if (c.gainDb !== undefined) finite(c.gainDb, `${at}.gainDb`);
    if (c.sixteenBitDb !== undefined) finite(c.sixteenBitDb, `${at}.sixteenBitDb`);
    if (c.sidModel !== undefined && c.sidModel !== "6581" && c.sidModel !== "8580") fail(`${at}.sidModel`, "expected 6581 or 8580");
    if (c.otherSidModelScale !== undefined && (finite(c.otherSidModelScale, `${at}.otherSidModelScale`) <= 0 || c.sidModel === undefined)) {
      fail(`${at}.otherSidModelScale`, "must be positive and needs sidModel");
    }
    if (c.matrix !== undefined) {
      if (!isMap(c.matrix)) fail(`${at}.matrix`, "expected an object");
      for (const k of ["leftToLeft", "leftToRight", "rightToLeft", "rightToRight"]) {
        if (finite((c.matrix as Record<string, unknown>)[k], `${at}.matrix.${k}`) < 0) fail(`${at}.matrix.${k}`, "must not be negative");
      }
    }
    if (c.volumeLaw !== undefined) {
      if (!Array.isArray(c.volumeLaw) || c.volumeLaw.length < 2) fail(`${at}.volumeLaw`, "expected at least two [volume, gain] points");
      let last = -1;
      (c.volumeLaw as unknown[]).forEach((p, k) => {
        if (!Array.isArray(p) || p.length !== 2) fail(`${at}.volumeLaw[${k}]`, "expected [volume, gain]");
        const v = index((p as unknown[])[0], `${at}.volumeLaw[${k}][0]`, 63);
        if (v <= last) fail(`${at}.volumeLaw[${k}]`, "volumes must increase");
        last = v;
        if (finite((p as unknown[])[1], `${at}.volumeLaw[${k}][1]`) < 0) fail(`${at}.volumeLaw[${k}][1]`, "must not be negative");
      });
    }
    if (!isMap(c.provenance)) return fail(`${at}.provenance`, "expected { device, firmware, date, method }");
    for (const k of ["device", "firmware", "date", "method"]) if (typeof c.provenance[k] !== "string") fail(`${at}.provenance.${k}`, "expected a string");
    if (c.evidence === "measured" && c.target === "any") fail(`${at}.target`, "a measured calibration names its target");
  });
  for (const [target, id] of Object.entries(value.defaults)) if (!ids.has(id as string)) fail(`$.defaults.${target}`, `no calibration ${String(id)}`);
  return value as unknown as SamplerCalibrationSet;
}

/**
 * The calibration for `target` at `mixer`: a calibration of that target measured at exactly that setting, else the
 * target's default. `exact` says whether the calibration's own mixer setting was used; otherwise the firmware model
 * carries it from its setting to `mixer`.
 */
export function selectSamplerCalibration(set: SamplerCalibrationSet, target: SamplerTarget, mixer: SamplerMixerSetting): { calibration: SamplerCalibration; exact: boolean } {
  const same = (m: SamplerMixerSetting) => m.volume === mixer.volume && m.panLeft === mixer.panLeft && m.panRight === mixer.panRight;
  const fits = (c: SamplerCalibration) => c.target === target || c.target === "any";
  const exact = set.calibrations.find((c) => c.target === target && c.evidence === "measured" && same(c.mixer))
    ?? set.calibrations.find((c) => fits(c) && same(c.mixer) && c.id === set.defaults[target]);
  if (exact) return { calibration: exact, exact: true };
  const fallback = set.calibrations.find((c) => c.id === set.defaults[target]) ?? set.calibrations.find((c) => c.target === "any");
  if (!fallback) throw new Error(`sampler calibration: none for target ${target}`);
  return { calibration: fallback, exact: same(fallback.mixer) };
}

/** The mixer setting of a render: the given indexes, the rest from the mixer setting of the target's default calibration. */
export function samplerMixerSetting(set: SamplerCalibrationSet, target: SamplerTarget, settings: Partial<SamplerMixerSetting> = {}): SamplerMixerSetting {
  const fallback = set.calibrations.find((c) => c.id === set.defaults[target])?.mixer ?? { volume: 24, panLeft: 5, panRight: 5 };
  return { volume: settings.volume ?? fallback.volume, panLeft: settings.panLeft ?? fallback.panLeft, panRight: settings.panRight ?? fallback.panRight };
}

/** The firmware mixer gains from the sampler's channels to the outputs at `mixer` (the pan curve and volume step). */
export function samplerMixerModel(mixer: SamplerMixerSetting): { leftToLeft: number; leftToRight: number; rightToLeft: number; rightToRight: number } {
  const volume = VOLUME_STEPS[mixer.volume]! / 0x80 / 256;
  return {
    leftToLeft: PAN_CURVE[10 - mixer.panLeft]! * volume, leftToRight: PAN_CURVE[mixer.panLeft]! * volume,
    rightToLeft: PAN_CURVE[10 - mixer.panRight]! * volume, rightToRight: PAN_CURVE[mixer.panRight]! * volume,
  };
}

/**
 * The gains from the sampler's channels to the outputs at `mixer` under `calibration`: its measured matrix (or the
 * model at its setting), carried to `mixer` element by element with the model's ratio, times its gain and `extraDb`.
 */
export function calibratedSamplerMatrix(calibration: SamplerCalibration, mixer: SamplerMixerSetting, extraDb = 0, sidModel?: "6581" | "8580") {
  const at = samplerMixerModel(mixer);
  const base = samplerMixerModel(calibration.mixer);
  const measured = calibration.matrix ?? base;
  const other = sidModel !== undefined && calibration.sidModel !== undefined && sidModel !== calibration.sidModel ? calibration.otherSidModelScale ?? 1 : 1;
  const gain = 10 ** (((calibration.gainDb ?? 0) + extraDb) / 20) * other;
  const carry = (k: keyof typeof at) => (base[k] > 0 ? measured[k] * at[k] / base[k] : at[k] === 0 ? 0 : measured[k] > 0 ? measured[k] : at[k]) * gain;
  return { leftToLeft: carry("leftToLeft"), leftToRight: carry("leftToRight"), rightToLeft: carry("rightToLeft"), rightToRight: carry("rightToRight") };
}

/** The volume law of `calibration` as 64 linear factors (register volume 0-63, 1.0 at 32), or undefined for the model. */
function volumeTable(calibration: SamplerCalibration): Float64Array | undefined {
  const law = calibration.volumeLaw;
  if (!law) return undefined;
  const table = new Float64Array(64);
  for (let v = 0; v < 64; v++) {
    let k = 0;
    while (k < law.length - 2 && law[k + 1]![0] < v) k++;
    const [v0, g0] = law[k]!, [v1, g1] = law[k + 1]!;
    table[v] = Math.max(0, g0 + (g1 - g0) * (v - v0) / (v1 - v0));
  }
  return table;
}

/** Firmware mixer pan curve (index 0-10, "Left 5" to "Right 5"). */
const PAN_CURVE = [0, 40, 79, 116, 150, 181, 207, 228, 243, 253, 256];

/** Firmware mixer volume steps: index 0 = off, 24 = 0 dB (0x80), 30 = +6 dB. */
const VOLUME_STEPS = [
  0x00, 0x01, 0x02, 0x04, 0x06, 0x08, 0x10, 0x12, 0x14, 0x17, 0x1a, 0x1d, 0x20, 0x24, 0x28, 0x2d,
  0x33, 0x39, 0x40, 0x48, 0x51, 0x5b, 0x66, 0x72, 0x80, 0x90, 0xa1, 0xb5, 0xcb, 0xe4, 0xff,
];

export interface SamplerMixerSettings {
  /** Firmware "Vol Sampler L/R" index 0-30 (24 = 0 dB). Default: the setting of the target's default calibration. */
  volume?: number;
  /** Firmware "Pan Sampler L" and "Pan Sampler R" index 0-10 (5 = Center). Default: as `volume`. */
  panLeft?: number;
  panRight?: number;
  /** Gain in dB added to the calibrated level of the sampler against the SID render (default 0). */
  gainDb?: number;
  /** The calibration set to use (default: the shipped one). */
  calibrations?: SamplerCalibrationSet;
  /** SID model of the SID render the sampler is mixed with (selects the calibration's model factor). */
  sidModel?: "6581" | "8580";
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
  /** The mixer setting rendered. */
  mixer: SamplerMixerSetting;
  /** The calibration used, and whether it was measured at the requested mixer setting. */
  calibration: { id: string; evidence: SamplerCalibration["evidence"]; exact: boolean; provenance: SamplerCalibration["provenance"] };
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
  const set = settings.calibrations ?? samplerCalibrations();
  const mixer = samplerMixerSetting(set, input.target, settings);
  const { calibration, exact } = selectSamplerCalibration(set, input.target, mixer);
  // Firmware mixer: a channel panned to index p reaches the left output with PAN_CURVE[10 - p] and the right with
  // PAN_CURVE[p]; a measured matrix replaces that at the calibration's own setting.
  const m = calibratedSamplerMatrix(calibration, mixer, settings.gainDb ?? 0, settings.sidModel);
  const lToLeft = m.leftToLeft, lToRight = m.leftToRight, rToLeft = m.rightToLeft, rToRight = m.rightToRight;
  const law = volumeTable(calibration);
  const sixteenGain = 10 ** ((calibration.sixteenBitDb ?? 0) / 20);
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
      const volume = r[SAMPLER_REG.volume]! & 63;
      let scaled = law ? Math.trunc(v.out * law[volume]!) : (v.out * volume) >> 5;
      if (sixteenGain !== 1 && sixteen(r)) scaled = Math.trunc(scaled * sixteenGain);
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
  return { left, right, saturated, mixer, calibration: { id: calibration.id, evidence: calibration.evidence, exact, provenance: calibration.provenance } };
}
