// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.

/**
 * The Ultimate Audio sampler (SIDWave 1.7, doc/ultimate-sampler.md): sample definitions and their conversion to signed
 * PCM, sampler instruments, the REU bank, the resolution of sampler voices to register writes per player call, and the
 * player code. Register facts: c64bridge data/ultimate/hardware.md (A:SMP-*), 1541ultimate fpga/io/sampler.
 */

import { createHash } from "node:crypto";
import { readPcmFile, renderSynth, resamplePcm, synthesizeSample, SAMPLE_KITS, type SidwaveReadOptions } from "./sidwavePcm.js";
import { isRestToken, isTieToken, noteNameToMidi, sectionBarBeats, SidwaveValidationError, type ParsedSidwave, type SidwavePattern } from "./sidwave.js";
import { entryFrame, timelinePatternPasses, type TimelineClock } from "./sidwaveForm.js";

/** Ticks per second of the sampler's rate counter. */
export const SAMPLER_CLOCK = 6_250_000;
/** Offset of the sampler registers in the C64 address space. */
export const SAMPLER_BASE = 0xdf20;
/** Voices reachable from the C64: voice n is at $DF20 + 32n for n = 0-6 (voice 7 would be at $E000). */
export const SAMPLER_VOICES = 7;
export const SAMPLER_VOICE_STRIDE = 32;
/** The REU starts at this address in the sampler's address space (A:SMP-024). */
export const SAMPLER_REU_ADDRESS = 0x1000000;
/** Smallest divider SIDWave uses: the range 100-1776 was measured on a C64U (A:SMP-029). */
export const SAMPLER_MIN_DIVIDER = 100;
export const SAMPLER_MAX_DIVIDER = 0xffff;
/** Zero samples after every definition, so a voice that reaches its length rests at level 0. */
export const SAMPLER_TAIL = 16;
/** The stream command byte of the sampler (`$E0-$EF` are taken). */
export const SAMPLER_OPCODE = 0xf0;

/** Register offsets inside one voice. */
export const SAMPLER_REG = {
  control: 0x00, volume: 0x01, pan: 0x02, start: 0x04, length: 0x09, divider: 0x0e, repeatA: 0x11, repeatB: 0x15, irqClear: 0x1f,
} as const;

export type SamplerTarget = "c64u" | "u64e2" | "u64" | "u2plus" | "u2" | "u2plusl";
/**
 * k of the period formula divider + 1 + f*k (f = 1 for 8-bit, 2 for 16-bit data), per device (A:SMP-029..033).
 * Measured: c64u, u64, u2plusl. From the source only: u64e2, u2plus, u2.
 */
export const SAMPLER_FETCH_TICKS: Record<SamplerTarget, number> = { c64u: 0.5, u64e2: 0.5, u64: 0.75, u2plus: 0.8, u2: 1, u2plusl: 1 };
const TARGETS = Object.keys(SAMPLER_FETCH_TICKS) as SamplerTarget[];

export function samplerPeriod(divider: number, bits: 8 | 16, target: SamplerTarget = "c64u"): number {
  return divider + 1 + (bits === 16 ? 2 : 1) * SAMPLER_FETCH_TICKS[target];
}

/** Playback rate in Hz of a divider. */
export function samplerRate(divider: number, bits: 8 | 16, target: SamplerTarget = "c64u"): number {
  return SAMPLER_CLOCK / samplerPeriod(divider, bits, target);
}

/** The divider whose rate is nearest to `hz` (rounded in the period). May lie outside the usable range. */
export function samplerDivider(hz: number, bits: 8 | 16, target: SamplerTarget = "c64u"): number {
  return Math.round(SAMPLER_CLOCK / hz - 1 - (bits === 16 ? 2 : 1) * SAMPLER_FETCH_TICKS[target]);
}

/**
 * Stops every reachable voice and clears all voice IRQs: control 0 and volume 0 for voices 0-6 (a stopped voice keeps
 * its last level otherwise), then `$FF` to voice 0's `+$1F`. Offsets from `$DF20`. A host program writes it on seek,
 * wrap or stop; the player's init writes it when the sampler is present.
 */
export const SAMPLER_ALL_STOP: ReadonlyArray<readonly [number, number]> = [
  ...Array.from({ length: SAMPLER_VOICES }, (_, v) => [[v * SAMPLER_VOICE_STRIDE, 0], [v * SAMPLER_VOICE_STRIDE + 1, 0]] as const).flat(),
  [SAMPLER_REG.irqClear, 0xff],
];

// ---------------------------------------------------------------------------------------------------------------------
// Types

export interface SamplerDefinition {
  name: string;
  /** Position in declaration order: the index of the player's tables. */
  index: number;
  bits: 8 | 16;
  /** Rate the stored PCM plays at without repitching: the rate of `divider` on the target. */
  rate: number;
  divider: number;
  /** MIDI note (fractional for cents) at which the stored sample sounds. */
  root?: number;
  /** Loop in stored samples, end exclusive. */
  loop?: { start: number; end: number };
  /** Signed PCM as the sampler reads it, including the zero tail. */
  data: Uint8Array;
  /** Samples including the tail. */
  sampleCount: number;
  stats: { source: "file" | "synth" | "kit"; sourceRate: number; peak: number; rms: number; clippedSamples: number };
}

export interface SamplerInstrument {
  name: string;
  zones: Array<{ def: number; lo: number; hi: number }>;
  volume: number;
  pan: number;
  env?: { a: number; d: number; s: number; r: number };
  release: "stop" | "play_out";
  choke?: string;
  cutMs: number;
  transpose: number;
}

export interface SamplerVoiceDecl {
  id: string;
  /** Hardware voices this score voice owns, in the order of the slot rule. */
  pool: number[];
  instrument?: string;
  patterns: Record<string, SidwavePattern>;
}

export interface SamplerConfig {
  target: SamplerTarget;
  base: number;
  load: "embed" | "external";
  maxCents: number;
  defs: SamplerDefinition[];
  instruments: Map<string, SamplerInstrument>;
  voices: SamplerVoiceDecl[];
  /** Beat position of the score's beat 0 in a longer piece (compile option `samplerOriginBeats`). */
  originBeats?: number;
}

// ---------------------------------------------------------------------------------------------------------------------
// Parsing of the `sampler:` block

const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
const fail = (path: string, message: string): never => { throw new SidwaveValidationError(path, message); };

function keys(raw: unknown, path: string, allowed: string[]): Record<string, any> {
  if (!isObject(raw)) fail(path, `expected a mapping with ${allowed.join(", ")}`);
  for (const key of Object.keys(raw as object)) if (!allowed.includes(key)) fail(`${path}.${key}`, `unknown field; expected one of ${allowed.join(", ")}`);
  return raw as Record<string, any>;
}

function num(raw: unknown, path: string, min: number, max: number, integer = false): number {
  const n = typeof raw === "string" && raw.trim() !== "" && !/^0x/i.test(raw) ? Number(raw) : typeof raw === "string" && /^0x[0-9a-f]+$/i.test(raw) ? Number.parseInt(raw.slice(2), 16) : raw;
  if (typeof n !== "number" || !Number.isFinite(n)) return fail(path, `expected a number, got ${JSON.stringify(raw)}`);
  if (integer && !Number.isInteger(n)) fail(path, `expected a whole number, got ${n}`);
  if (n < min) fail(path, `${n} is below the minimum ${min}`);
  if (n > max) fail(path, `${n} is above the maximum ${max}`);
  return n;
}

/** A note such as `A4`, `C#3`, `Bb2-30c` or `A4+12c`, or a MIDI number, as a (fractional) MIDI note. */
export function parseSamplerNote(raw: unknown, path: string): number {
  if (typeof raw === "number") return num(raw, path, 0, 127);
  const m = typeof raw === "string" ? /^\s*([A-Ga-g][#b]?-?\d+)\s*(?:([+-]\d+(?:\.\d+)?)c)?\s*$/.exec(raw) : null;
  const midi = m ? noteNameToMidi(m[1]!) : undefined;
  if (midi === undefined) return fail(path, `expected a note such as A4, C#3 or A4+12c, got ${JSON.stringify(raw)}`);
  return midi + (m![2] ? Number(m![2]) / 100 : 0);
}

const DEF_KEYS = ["file", "file_rate", "synth", "kit", "bits", "rate", "root", "gain_db", "normalize", "trim", "loop", "dither"];
const INSTRUMENT_KEYS = ["sample", "zones", "volume", "pan", "env", "release", "choke", "cut_ms", "transpose"];
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

/** A deterministic uniform generator (one fixed seed per definition, derived from its name). */
function generator(name: string): () => number {
  let state = createHash("sha256").update(name).digest().readUInt32LE(0) || 1;
  return () => {
    state ^= state << 13; state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5; state >>>= 0;
    return state / 0x100000000;
  };
}

function convertDefinition(name: string, index: number, raw: unknown, path: string, target: SamplerTarget, options: SidwaveReadOptions): SamplerDefinition {
  const spec = keys(raw, path, DEF_KEYS);
  const sources = (["file", "synth", "kit"] as const).filter((key) => spec[key] !== undefined);
  if (sources.length !== 1) fail(path, "provide exactly one source: file, synth or kit");
  const source = sources[0]!;
  const bits = spec.bits === undefined ? 8 : num(spec.bits, `${path}.bits`, 8, 16, true);
  if (bits !== 8 && bits !== 16) fail(`${path}.bits`, "expected 8 or 16");
  // The per-definition length register has 24 bits (bytes); the bank lives in REU memory, not below $D000.
  const maxSamples = Math.floor(0xffffff / (bits / 8)) - SAMPLER_TAIL;
  if (spec.file_rate !== undefined && source !== "file") fail(`${path}.file_rate`, "file_rate requires file");
  const requestedRate = spec.rate === undefined ? undefined : num(spec.rate, `${path}.rate`, 1000, 48_000);
  if (source === "synth" && requestedRate === undefined) fail(`${path}.rate`, "a synth source needs a rate");
  let data: Float64Array;
  let sourceRate: number;
  try {
    if (source === "file") {
      if (typeof spec.file !== "string" || !spec.file) fail(`${path}.file`, "expected a host path");
      ({ data, rate: sourceRate } = readPcmFile(spec.file, spec.file_rate as number | undefined, options.readFile, options.maxFileBytes));
      if (!data.length) fail(`${path}.file`, "the file contains no audio frames");
    } else if (source === "kit") {
      if (!SAMPLE_KITS.includes(spec.kit)) fail(`${path}.kit`, `expected one of ${SAMPLE_KITS.join(", ")}`);
      sourceRate = 32_000;
      data = synthesizeSample(spec.kit, sourceRate);
    } else {
      sourceRate = Math.round(requestedRate!);
      data = renderSynth(spec.synth, sourceRate, maxSamples);
    }
  } catch (error) {
    if (error instanceof SidwaveValidationError) throw error;
    return fail(path, error instanceof Error ? error.message : String(error));
  }
  const width = bits / 8;
  const wanted = requestedRate ?? Math.min(sourceRate, 48_000);
  const divider = samplerDivider(wanted, bits as 8 | 16, target);
  if (divider < SAMPLER_MIN_DIVIDER || divider > SAMPLER_MAX_DIVIDER) {
    fail(`${path}.rate`, `${wanted} Hz needs divider ${divider}, outside ${SAMPLER_MIN_DIVIDER}-${SAMPLER_MAX_DIVIDER}`);
  }
  const rate = samplerRate(divider, bits as 8 | 16, target);

  // Trim on the source, then remove DC.
  let start = 0, end = data.length;
  if (spec.trim === true) {
    while (start < end && Math.abs(data[start]!) < 0.001) start++;
    while (end > start && Math.abs(data[end - 1]!) < 0.001) end--;
    if (start === end) fail(`${path}.trim`, "the sample is silent below -60 dBFS");
  } else if (spec.trim !== undefined && spec.trim !== false) {
    const trim = keys(spec.trim, `${path}.trim`, ["start_ms", "end_ms"]);
    const total = data.length * 1000 / sourceRate;
    const from = trim.start_ms === undefined ? 0 : num(trim.start_ms, `${path}.trim.start_ms`, 0, total);
    const to = trim.end_ms === undefined ? total : num(trim.end_ms, `${path}.trim.end_ms`, from, total);
    start = Math.round(from * sourceRate / 1000);
    end = Math.max(start + 1, Math.round(to * sourceRate / 1000));
  }
  let pcm: Float64Array = data.slice(start, end);
  const dc = pcm.reduce((sum, x) => sum + x, 0) / pcm.length;
  for (let i = 0; i < pcm.length; i++) pcm[i] = pcm[i]! - dc;

  let loop: { start: number; end: number } | undefined;
  if (spec.loop === true) loop = { start: 0, end: pcm.length };
  else if (spec.loop !== undefined && spec.loop !== false) {
    const l = keys(spec.loop, `${path}.loop`, ["start", "end"]);
    const ls = num(l.start, `${path}.loop.start`, 0, data.length, true) - start;
    const le = num(l.end, `${path}.loop.end`, 0, data.length, true) - start;
    if (ls < 0 || le > pcm.length || ls >= le) fail(`${path}.loop`, `the loop must satisfy start < end and lie inside the trimmed sample (source samples ${start}-${end})`);
    loop = { start: ls, end: le };
  }

  try {
    pcm = resamplePcm(pcm, sourceRate, rate, maxSamples);
  } catch (error) {
    return fail(path, error instanceof Error ? error.message : String(error));
  }
  const scale = rate / sourceRate;
  const count = pcm.length;
  if (loop) {
    const ls = Math.min(count - 1, Math.round(loop.start * scale));
    loop = { start: ls, end: Math.max(ls + 1, Math.min(count, Math.round(loop.end * scale))) };
  }
  let peak = 0;
  for (const x of pcm) peak = Math.max(peak, Math.abs(x));
  const normalize = spec.normalize === undefined ? false : spec.normalize;
  if (typeof normalize !== "boolean") fail(`${path}.normalize`, "expected true or false");
  const gainDb = spec.gain_db === undefined ? 0 : num(spec.gain_db, `${path}.gain_db`, -96, 48);
  const gain = (normalize && peak ? 1 / peak : 1) * 10 ** (gainDb / 20);
  const dither = spec.dither ?? (bits === 8 ? "tpdf" : "none");
  if (dither !== "none" && dither !== "tpdf") fail(`${path}.dither`, "expected none or tpdf");
  const full = bits === 8 ? 127 : 32767;
  const rand = generator(name);
  const out = new Uint8Array((count + SAMPLER_TAIL) * width);
  const view = new DataView(out.buffer);
  // Resampling a full-scale source can overshoot by a fraction of a dB; up to 0.1 dB is limited and counted, more is an error.
  let clipped = 0, limited = 0, sum = 0, outPeak = 0;
  for (let i = 0; i < count; i++) {
    const x = pcm[i]! * gain;
    if (Math.abs(x) > 1.0116) clipped++;
    else if (Math.abs(x) > 1) limited++;
    const noise = dither === "tpdf" ? rand() - rand() : 0;
    const q = Math.max(-full - 1, Math.min(full, Math.round(x * full + noise)));
    sum += (q / full) ** 2;
    outPeak = Math.max(outPeak, Math.abs(q / full));
    if (bits === 8) view.setInt8(i, q); else view.setInt16(i * 2, q, true);
  }
  if (clipped) fail(`${path}.gain_db`, `${clipped} samples clip at this gain (peak ${(20 * Math.log10(peak * gain)).toFixed(2)} dBFS); lower gain_db`);
  const root = spec.root === undefined ? undefined : parseSamplerNote(spec.root, `${path}.root`);
  return {
    name, index, bits: bits as 8 | 16, rate, divider, ...(root === undefined ? {} : { root }), ...(loop ? { loop } : {}),
    data: out, sampleCount: count + SAMPLER_TAIL,
    stats: { source, sourceRate, peak: outPeak, rms: Math.sqrt(sum / count), clippedSamples: limited },
  };
}

function parseInstrument(name: string, raw: unknown, path: string, defs: Map<string, SamplerDefinition>): SamplerInstrument {
  const spec = keys(raw, path, INSTRUMENT_KEYS);
  const def = (value: unknown, at: string) => {
    if (typeof value !== "string" || !defs.has(value)) return fail(at, `sample ${JSON.stringify(value)} is not defined in sampler.defs`);
    return defs.get(value)!.index;
  };
  if ((spec.sample === undefined) === (spec.zones === undefined)) fail(path, "give either sample or zones");
  let zones: SamplerInstrument["zones"];
  if (spec.sample !== undefined) zones = [{ def: def(spec.sample, `${path}.sample`), lo: 0, hi: 127 }];
  else {
    if (!Array.isArray(spec.zones) || !spec.zones.length || spec.zones.length > 128) fail(`${path}.zones`, "expected a list of 1 to 128 zones");
    zones = (spec.zones as unknown[]).map((z, i) => {
      const at = `${path}.zones[${i}]`;
      const zone = keys(z, at, ["sample", "lo", "hi"]);
      const lo = zone.lo === undefined ? 0 : Math.round(parseSamplerNote(zone.lo, `${at}.lo`));
      const hi = zone.hi === undefined ? 127 : Math.round(parseSamplerNote(zone.hi, `${at}.hi`));
      if (lo > hi) fail(at, "lo is above hi");
      return { def: def(zone.sample, `${at}.sample`), lo, hi };
    });
    const sorted = [...zones].sort((a, b) => a.lo - b.lo);
    for (let i = 1; i < sorted.length; i++) if (sorted[i]!.lo <= sorted[i - 1]!.hi) fail(`${path}.zones`, "zones overlap");
  }
  let env: SamplerInstrument["env"];
  if (spec.env !== undefined) {
    const e = keys(spec.env, `${path}.env`, ["a", "d", "s", "r"]);
    env = {
      a: e.a === undefined ? 0 : num(e.a, `${path}.env.a`, 0, 60_000), d: e.d === undefined ? 0 : num(e.d, `${path}.env.d`, 0, 60_000),
      s: e.s === undefined ? 1 : num(e.s, `${path}.env.s`, 0, 1), r: e.r === undefined ? 0 : num(e.r, `${path}.env.r`, 0, 60_000),
    };
  }
  const release = spec.release ?? "stop";
  if (release !== "stop" && release !== "play_out") fail(`${path}.release`, "expected stop or play_out");
  if (release === "play_out" && zones.some((z) => !([...defs.values()].find((d) => d.index === z.def)!.loop))) {
    fail(`${path}.release`, "play_out needs looped samples");
  }
  if (spec.choke !== undefined && (typeof spec.choke !== "string" || !NAME.test(spec.choke))) fail(`${path}.choke`, "expected a group name");
  return {
    name, zones,
    volume: spec.volume === undefined ? 32 : num(spec.volume, `${path}.volume`, 0, 63, true),
    pan: spec.pan === undefined ? 8 : num(spec.pan, `${path}.pan`, 0, 15, true),
    ...(env ? { env } : {}), release,
    ...(spec.choke === undefined ? {} : { choke: spec.choke }),
    cutMs: spec.cut_ms === undefined ? 0 : num(spec.cut_ms, `${path}.cut_ms`, 0, 40),
    transpose: spec.transpose === undefined ? 0 : num(spec.transpose, `${path}.transpose`, -48, 48, true),
  };
}

/** Parses the top-level `sampler:` block (everything but the voices, which the score parser adds). */
export function parseSamplerBlock(raw: unknown, options: SidwaveReadOptions = {}): SamplerConfig {
  const path = "$.sampler";
  const spec = keys(raw, path, ["target", "bank", "max_cents", "defs", "instruments"]);
  const target = (spec.target ?? "c64u") as SamplerTarget;
  if (!TARGETS.includes(target)) fail(`${path}.target`, `expected one of ${TARGETS.join(", ")}`);
  const bank = spec.bank === undefined ? {} : keys(spec.bank, `${path}.bank`, ["base", "load"]);
  const base = bank.base === undefined ? 0 : num(bank.base, `${path}.bank.base`, 0, 0xffffff, true);
  const load = bank.load ?? "embed";
  if (load === "uci") fail(`${path}.bank.load`, "uci loading is not yet available; use embed or external");
  if (load !== "embed" && load !== "external") fail(`${path}.bank.load`, "expected embed or external");
  const maxCents = spec.max_cents === undefined ? 5 : num(spec.max_cents, `${path}.max_cents`, 0, 100);
  if (!isObject(spec.defs) || !Object.keys(spec.defs).length) fail(`${path}.defs`, "expected a mapping of 1 to 255 sample definitions");
  const entries = Object.entries(spec.defs as Record<string, unknown>);
  if (entries.length > 255) fail(`${path}.defs`, "expected at most 255 definitions");
  const defs = new Map<string, SamplerDefinition>();
  entries.forEach(([name, value], i) => {
    if (!NAME.test(name)) fail(`${path}.defs.${name}`, "invalid sample name");
    defs.set(name, convertDefinition(name, i, value, `${path}.defs.${name}`, target, options));
  });
  const instruments = new Map<string, SamplerInstrument>();
  if (spec.instruments !== undefined) {
    if (!isObject(spec.instruments)) fail(`${path}.instruments`, "expected a mapping");
    for (const [name, value] of Object.entries(spec.instruments as Record<string, unknown>)) {
      if (!NAME.test(name)) fail(`${path}.instruments.${name}`, "invalid instrument name");
      instruments.set(name, parseInstrument(name, value, `${path}.instruments.${name}`, defs));
    }
  }
  const config: SamplerConfig = { target, base, load, maxCents, defs: [...defs.values()], instruments, voices: [] };
  const size = samplerBankLayout(config).size;
  if (base + size > 0x1000000) fail(`${path}.bank.base`, `the bank needs ${size} bytes from REU offset $${base.toString(16)}, past the end of a 16 MB REU`);
  return config;
}

/** The instrument a `sample:<x>` reference names: an instrument `<x>`, else the definition `<x>` with default fields. */
export function samplerInstrument(config: SamplerConfig, reference: string, path: string): SamplerInstrument {
  if (!reference.startsWith("sample:")) return fail(path, `a sampler voice plays sample:<instrument>, not ${JSON.stringify(reference)}`);
  const name = reference.slice(7);
  const own = config.instruments.get(name);
  if (own) return own;
  const def = config.defs.find((d) => d.name === name);
  if (!def) return fail(path, `sample:${name} names no sampler instrument and no definition`);
  return { name, zones: [{ def: def.index, lo: 0, hi: 127 }], volume: 32, pan: 8, release: "stop", cutMs: 0, transpose: 0 };
}

// ---------------------------------------------------------------------------------------------------------------------
// Bank

export interface SamplerBankEntry {
  name: string;
  /** Byte offset in the bank. */
  offset: number;
  /** Sampler start address: $1000000 + base + offset. */
  address: number;
  /** Bytes, including the zero tail. */
  length: number;
  bits: 8 | 16;
  rate: number;
  divider: number;
  root?: number;
  /** Loop in bytes (repeat A, repeat B). */
  loop?: { start: number; end: number };
  sha256: string;
}

export interface SamplerBank {
  /** REU offset of the bank. */
  base: number;
  bytes: Uint8Array;
  entries: SamplerBankEntry[];
}

const align = (n: number) => (n + 255) & ~255;

function samplerBankLayout(config: Pick<SamplerConfig, "defs" | "base">): { offsets: number[]; size: number } {
  const offsets: number[] = [];
  let next = 0;
  for (const def of config.defs) { offsets.push(next); next = align(next + def.data.length); }
  const last = config.defs.length - 1;
  return { offsets, size: last < 0 ? 0 : offsets[last]! + config.defs[last]!.data.length };
}

/**
 * Every definition in declaration order, each aligned to 256 bytes, whether or not the score plays it: windows of one
 * score that share `sampler.defs` get the same addresses.
 */
export function buildSamplerBank(config: Pick<SamplerConfig, "defs" | "base">): SamplerBank {
  const { offsets, size } = samplerBankLayout(config);
  const bytes = new Uint8Array(size);
  const entries = config.defs.map((def, i) => {
    bytes.set(def.data, offsets[i]!);
    const width = def.bits / 8;
    return {
      name: def.name, offset: offsets[i]!, address: SAMPLER_REU_ADDRESS + config.base + offsets[i]!, length: def.data.length,
      bits: def.bits, rate: def.rate, divider: def.divider, ...(def.root === undefined ? {} : { root: def.root }),
      ...(def.loop ? { loop: { start: def.loop.start * width, end: def.loop.end * width } } : {}),
      sha256: createHash("sha256").update(def.data).digest("hex"),
    };
  });
  return { base: config.base, bytes, entries };
}

// ---------------------------------------------------------------------------------------------------------------------
// Hits and allocation

export interface SamplerHit {
  scoreVoice: string;
  voice: number;
  frame: number;
  /** Frame at which the note's length ends (the release starts). */
  noteEnd: number;
  beat: number;
  instrument: SamplerInstrument;
  def: SamplerDefinition;
  /** Played MIDI note, or undefined for an unpitched hit. */
  note?: number;
  divider: number;
  /** Pitch error of the divider in cents. */
  cents: number;
  volume: number;
  pan: number;
  volRamp?: { from: number; to: number };
  panRamp?: { from: number; to: number };
  path: string;
}

const EPSILON = 1e-9;

function ramp(raw: unknown, path: string, max: number): { from: number; to: number } | number | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw === "number") return num(raw, path, 0, max, true);
  const r = keys(raw, path, ["from", "to"]);
  return { from: num(r.from, `${path}.from`, 0, max, true), to: num(r.to, `${path}.to`, 0, max, true) };
}

/**
 * Resolves the sampler voices of a document (one song view) to hits in absolute player calls, with every section,
 * sequence item, repeat and loop target resolved as for digi voices. The hardware voice of a hit depends only on the
 * hit: the score voice's single voice, or with several, `pool[floor(4 * (beat + origin)) mod n]`.
 */
export function samplerHits(doc: ParsedSidwave, clock: TimelineClock): SamplerHit[] {
  const config = doc.sampler;
  if (!config) return [];
  const out: SamplerHit[] = [];
  const origin = config.originBeats ?? 0;
  for (const voice of config.voices) {
    for (const entry of clock.sections) {
      const ref = entry.section.layers[voice.id];
      if (ref === undefined) continue;
      const base = `$.timeline[${entry.index}].layers.${voice.id}`;
      const meter = sectionBarBeats(entry.section, doc.song.meter);
      for (const pass of timelinePatternPasses(ref, voice.patterns, entry.startBeat, entry.endBeat, meter, base)) {
        if (!pass.pattern) continue;
        const pattern = voice.patterns[pass.pattern]! as SidwavePattern & { groove?: unknown[]; length?: number };
        if (!Array.isArray(pattern.groove)) fail(`${base}`, `sampler voice ${voice.id} plays groove and drums patterns only`);
        const length = Number(pattern.length ?? 1);
        let beat = pass.beat;
        let last: SamplerHit | undefined;
        for (const [k, item] of pattern.groove!.entries()) {
          const object = isObject(item) ? item : undefined;
          const span = object?.len !== undefined ? Number(object.len) : length;
          if (beat >= entry.endBeat - EPSILON) break;
          const at = `${base} (pattern ${pass.pattern}, item ${k + 1})`;
          const token = typeof item === "string" ? item : typeof object?.note === "string" ? object.note : undefined;
          if (token !== undefined && isTieToken(token)) {
            if (last) last.noteEnd = clock.frameAt(Math.min(entry.endBeat, beat + span), true);
          } else if (!(typeof item === "string" && isRestToken(item)) && !(object && typeof object.note === "string" && isRestToken(object.note))) {
            const reference = (object?.inst as string | undefined) ?? voice.instrument;
            if (!reference) fail(at, `sampler voice ${voice.id} needs an instrument (inst: sample:<name> or the voice's instrument)`);
            const instrument = samplerInstrument(config, reference!, at);
            const kit = !!object?.kitNote;
            let note: number | undefined;
            if (!kit && token !== undefined) {
              const midi = noteNameToMidi(token);
              if (midi === undefined) fail(at, `expected a note, rest or tie, got ${JSON.stringify(token)}`);
              note = midi! + (pass.transpose ?? 0) + instrument.transpose;
            } else if (!kit && typeof object?.note === "number") note = object.note + (pass.transpose ?? 0) + instrument.transpose;
            const zoneNote = note === undefined ? undefined : Math.round(note);
            const zone = zoneNote === undefined ? instrument.zones[0]! : instrument.zones.find((z) => z.lo <= zoneNote && zoneNote <= z.hi);
            if (!zone) fail(at, `no zone of instrument ${instrument.name} covers note ${zoneNote}`);
            const def = config.defs[zone!.def]!;
            let divider = def.divider;
            let cents = 0;
            if (note !== undefined) {
              if (def.root === undefined) fail(at, `sample ${def.name} has no root note, so it cannot play note ${token ?? note}`);
              const hz = def.rate * 2 ** ((note - def.root!) / 12);
              divider = samplerDivider(hz, def.bits, config.target);
              if (divider < SAMPLER_MIN_DIVIDER || divider > SAMPLER_MAX_DIVIDER) {
                fail(at, `note ${token ?? note} of sample ${def.name} needs ${hz.toFixed(0)} Hz, divider ${divider}, outside ${SAMPLER_MIN_DIVIDER}-${SAMPLER_MAX_DIVIDER}`);
              }
              cents = 1200 * Math.log2(samplerRate(divider, def.bits, config.target) / hz);
              if (Math.abs(cents) > config.maxCents + 1e-9) {
                fail(at, `note ${token ?? note} of sample ${def.name} is ${cents.toFixed(1)} cents off (divider ${divider}); allowed: sampler.max_cents ${config.maxCents}. Use a lower stored rate or a closer root`);
              }
            }
            const level = object?.level === undefined ? 15 : Number(object.level);
            const accent = object?.accented ? 1.25 : 1;
            const vol = ramp(object?.vol, `${at}.vol`, 63);
            const pan = ramp(object?.pan, `${at}.pan`, 15);
            const volume = typeof vol === "number" ? vol : Math.min(63, Math.round(instrument.volume * level / 15 * accent));
            const slot = voice.pool.length === 1 ? 0 : Math.floor(4 * (beat + origin) + 0.001) % voice.pool.length;
            const hit: SamplerHit = {
              scoreVoice: voice.id, voice: voice.pool[(slot + voice.pool.length) % voice.pool.length]!, frame: entryFrame(clock, beat, item),
              noteEnd: clock.frameAt(Math.min(entry.endBeat, beat + span), true), beat, instrument, def, ...(note === undefined ? {} : { note }),
              divider, cents, volume: typeof vol === "object" ? vol.from : volume,
              pan: typeof pan === "number" ? pan : typeof pan === "object" ? pan.from : instrument.pan,
              ...(typeof vol === "object" ? { volRamp: vol } : {}), ...(typeof pan === "object" ? { panRamp: pan } : {}), path: at,
            };
            out.push(hit);
            last = hit;
          }
          beat += span;
        }
      }
    }
  }
  return out.sort((a, b) => a.frame - b.frame);
}

/** One start in a frame: what the stream command `$F0, $80 + voice, def, divider` does. */
export interface SamplerStart { voice: number; def: number; divider: number; volume: number; pan: number }

/** The register work of one player call, in this order: `pre` writes, the starts (each with its volume and pan), `post` writes. */
export interface SamplerFrame { pre: Array<[number, number]>; starts: SamplerStart[]; post: Array<[number, number]> }

export interface SamplerSpan { voice: number; start: number; end: number; scoreVoice: string; sample: string; note?: number }

export interface SamplerEvents {
  frames: Map<number, SamplerFrame>;
  spans: SamplerSpan[];
  hits: SamplerHit[];
}

const stopWrites = (voice: number): Array<[number, number]> => [[voice * 32 + SAMPLER_REG.control, 0], [voice * 32 + SAMPLER_REG.volume, 0]];

function controlByte(def: SamplerDefinition): number {
  return 0x01 | (def.loop ? 0x02 : 0) | (def.bits === 16 ? 0x10 : 0);
}

/**
 * Register work per player call for hits in [0, totalFrames). A hit ends at its natural end, at the next hit on its
 * voice, at a choke, or at the end of the pass; the voice stops there (a new start on the same voice needs no stop,
 * because every start writes control 0 first). At the last frame every voice that still sounds is stopped.
 */
export function samplerFrames(config: SamplerConfig, hits: SamplerHit[], totalFrames: number, fps: number): SamplerEvents {
  const frames = new Map<number, SamplerFrame>();
  const frame = (f: number) => {
    let entry = frames.get(f);
    if (!entry) frames.set(f, entry = { pre: [], starts: [], post: [] });
    return entry;
  };
  const kept = hits.filter((h) => h.frame < totalFrames);
  // Choke groups: the hardware voices of every score voice that plays an instrument of the group.
  const groupVoices = new Map<string, Set<number>>();
  for (const h of kept) if (h.instrument.choke) {
    const pool = config.voices.find((v) => v.id === h.scoreVoice)!.pool;
    const set = groupVoices.get(h.instrument.choke) ?? new Set<number>();
    pool.forEach((v) => set.add(v));
    groupVoices.set(h.instrument.choke, set);
  }
  const chokes: Array<{ frame: number; voices: number[] }> = [];
  for (const h of kept) if (h.instrument.choke) {
    const voices = [...groupVoices.get(h.instrument.choke)!].filter((v) => v !== h.voice).sort((a, b) => a - b);
    if (voices.length) chokes.push({ frame: h.frame, voices });
  }
  for (const c of chokes) for (const v of c.voices) frame(c.frame).pre.push(...stopWrites(v));

  const spans: SamplerSpan[] = [];
  const byVoice = new Map<number, SamplerHit[]>();
  for (const h of kept) byVoice.set(h.voice, [...(byVoice.get(h.voice) ?? []), h]);
  const msFrames = (ms: number) => ms * fps / 1000;
  for (const [voice, list] of byVoice) {
    list.sort((a, b) => a.frame - b.frame);
    for (let i = 0; i < list.length; i++) {
      const h = list[i]!;
      const next = list[i + 1];
      if (next && next.frame === h.frame) fail(next.path, `two hits on sampler voice ${voice} in the same player call ${h.frame}`);
      const { def, instrument } = h;
      const playRate = samplerRate(h.divider, def.bits, config.target);
      const env = instrument.env;
      const looped = !!def.loop;
      const natural = (samples: number) => Math.ceil(samples / playRate * fps - EPSILON);
      // Natural end: the frame after the last one in which the voice sounds.
      let end: number;
      let releaseControl: number | undefined;
      if (looped) {
        const releaseEnd = h.noteEnd + (env ? Math.ceil(msFrames(env.r) - EPSILON) : 0);
        if (instrument.release === "play_out") {
          releaseControl = h.noteEnd;
          const elapsed = (h.noteEnd - h.frame) / fps * playRate;
          const span = def.loop!.end - def.loop!.start;
          const position = elapsed < def.loop!.end ? elapsed : def.loop!.start + ((elapsed - def.loop!.end) % span);
          end = Math.max(releaseEnd, h.noteEnd + natural(def.sampleCount - position));
          if (env) end = Math.min(end, releaseEnd);
        } else end = releaseEnd;
      } else {
        end = h.frame + Math.max(1, natural(def.sampleCount));
        if (env) end = Math.min(end, h.noteEnd + Math.ceil(msFrames(env.r) - EPSILON));
      }
      end = Math.max(end, h.frame + 1);
      let cut = Math.min(end, next?.frame ?? Infinity, totalFrames);
      for (const c of chokes) if (c.frame > h.frame && c.frame < cut && c.voices.includes(voice)) cut = c.frame;
      const isCut = cut < end;
      spans.push({ voice, start: h.frame, end: cut, scoreVoice: h.scoreVoice, sample: def.name, ...(h.note === undefined ? {} : { note: h.note }) });

      // Volume and pan per frame.
      const noteFrames = Math.max(1, h.noteEnd - h.frame);
      const levelAt = (k: number) => {
        const t = k - h.frame;
        const base = h.volRamp ? h.volRamp.from + (h.volRamp.to - h.volRamp.from) * Math.min(1, t / noteFrames) : h.volume;
        if (!env) return base;
        const shape = (tt: number) => {
          const a = msFrames(env.a), d = msFrames(env.d);
          if (tt < a) return tt / a;
          if (tt < a + d) return 1 - (1 - env.s) * (tt - a) / d;
          return env.s;
        };
        if (k < h.noteEnd) return base * shape(t);
        const r = msFrames(env.r);
        const atRelease = shape(h.noteEnd - h.frame);
        return r <= 0 ? 0 : base * atRelease * Math.max(0, 1 - (k - h.noteEnd) / r);
      };
      const cutFrames = isCut && instrument.cutMs > 0 ? Math.min(2, Math.max(1, Math.round(msFrames(instrument.cutMs)))) : 0;
      const volumeAt = (k: number) => {
        let v = levelAt(k);
        if (cutFrames && k >= cut - cutFrames) v *= (cut - k) / (cutFrames + 1);
        return Math.max(0, Math.min(63, Math.round(v)));
      };
      const panAt = (k: number) => h.panRamp
        ? Math.round(h.panRamp.from + (h.panRamp.to - h.panRamp.from) * Math.min(1, (k - h.frame) / noteFrames)) : h.pan;
      const startVolume = volumeAt(h.frame);
      frame(h.frame).starts.push({ voice, def: def.index, divider: h.divider, volume: startVolume, pan: panAt(h.frame) });
      let volume = startVolume, pan = panAt(h.frame);
      for (let k = h.frame + 1; k < cut; k++) {
        const writes: Array<[number, number]> = [];
        if (releaseControl === k) writes.push([voice * 32 + SAMPLER_REG.control, 0x02 | (def.bits === 16 ? 0x10 : 0)]);
        const v = volumeAt(k);
        if (v !== volume) { writes.push([voice * 32 + SAMPLER_REG.volume, v]); volume = v; }
        const p = panAt(k);
        if (p !== pan) { writes.push([voice * 32 + SAMPLER_REG.pan, p]); pan = p; }
        if (writes.length) frame(k).pre.push(...writes);
      }
      // Stop, unless a new start on this voice in the same call stops it, or a choke already did.
      if (cut === totalFrames) frame(totalFrames - 1).post.push(...stopWrites(voice));
      else if (cut !== next?.frame && !chokes.some((c) => c.frame === cut && c.voices.includes(voice))) frame(cut).pre.push(...stopWrites(voice));
    }
  }
  // Repeated writes in one call (two chokes of the same group) are written once.
  for (const entry of frames.values()) {
    const seen = new Set<string>();
    entry.pre = entry.pre.filter(([o, v]) => { const key = `${o}:${v}`; if (seen.has(key)) return false; seen.add(key); return true; });
    entry.starts.sort((a, b) => a.voice - b.voice);
  }
  return { frames: new Map([...frames].sort((a, b) => a[0] - b[0])), spans: spans.sort((a, b) => a.start - b.start || a.voice - b.voice), hits: kept };
}

/** The register writes of a start, in the player's order (offsets from $DF20). */
export function samplerStartWrites(config: Pick<SamplerConfig, "defs" | "base">, start: SamplerStart, bank = buildSamplerBank(config)): Array<[number, number]> {
  const def = config.defs[start.def]!;
  const entry = bank.entries[start.def]!;
  const b = start.voice * SAMPLER_VOICE_STRIDE;
  const bytes = (value: number, n: number) => Array.from({ length: n }, (_, i) => (value >>> (8 * (n - 1 - i))) & 0xff);
  const repeatA = entry.loop ? entry.loop.start : 0xffffff;
  const repeatB = entry.loop ? entry.loop.end : 0xffffff;
  const writes: Array<[number, number]> = [[b + SAMPLER_REG.control, 0]];
  bytes(entry.address, 4).forEach((v, i) => writes.push([b + SAMPLER_REG.start + i, i === 0 ? v & 3 : v]));
  bytes(entry.length, 3).forEach((v, i) => writes.push([b + SAMPLER_REG.length + i, v]));
  bytes(repeatA, 3).forEach((v, i) => writes.push([b + SAMPLER_REG.repeatA + i, v]));
  bytes(repeatB, 3).forEach((v, i) => writes.push([b + SAMPLER_REG.repeatB + i, v]));
  writes.push([b + SAMPLER_REG.divider, start.divider >> 8], [b + SAMPLER_REG.divider + 1, start.divider & 0xff]);
  writes.push([b + SAMPLER_REG.control, controlByte(def)]);
  return writes;
}

/** All writes of one call in order: pre, every start, the starts' volume and pan, post. */
export function samplerFrameWrites(config: Pick<SamplerConfig, "defs" | "base">, entry: SamplerFrame, bank = buildSamplerBank(config)): Array<[number, number]> {
  return [
    ...entry.pre,
    ...entry.starts.flatMap((s) => samplerStartWrites(config, s, bank)),
    ...entry.starts.flatMap((s) => [[s.voice * 32 + SAMPLER_REG.volume, s.volume], [s.voice * 32 + SAMPLER_REG.pan, s.pan]] as Array<[number, number]>),
    ...entry.post,
  ];
}

/** Stream commands of one call: `$F0, $80 + v, def, divider hi, lo` per start and `$F0, n, (offset, value) x n` for the rest. */
export function samplerFrameCommands(entry: SamplerFrame): number[][] {
  const commands: number[][] = [];
  const regs = (writes: Array<[number, number]>) => {
    for (let i = 0; i < writes.length; i += 127) {
      const chunk = writes.slice(i, i + 127);
      commands.push([SAMPLER_OPCODE, chunk.length, ...chunk.flat()]);
    }
  };
  regs(entry.pre);
  for (const s of entry.starts) commands.push([SAMPLER_OPCODE, 0x80 | s.voice, s.def, s.divider >> 8, s.divider & 0xff]);
  regs([...entry.starts.flatMap((s) => [[s.voice * 32 + SAMPLER_REG.volume, s.volume], [s.voice * 32 + SAMPLER_REG.pan, s.pan]] as Array<[number, number]>), ...entry.post]);
  return commands;
}

/**
 * Upper bound of the cycles of one stream command, with headroom: a start is charged 360 cycles and a register command
 * 50 + 85 n. The PRG measures about half of that for the sampler writes themselves (the test "the cycle estimate
 * bounds the measured sampler cost" checks the bound on the trace interpreter).
 */
export function samplerCommandCycles(command: number[]): number {
  return command[1]! & 0x80 ? 360 : 50 + 85 * command[1]!;
}

// ---------------------------------------------------------------------------------------------------------------------
// Player code

/** REU address ranges of an embedded bank, split so that no transfer crosses a 512 KB boundary (A:REU-074) or exceeds 64 KB. */
export function samplerDmaChunks(base: number, size: number): Array<{ offset: number; reu: number; length: number }> {
  const chunks: Array<{ offset: number; reu: number; length: number }> = [];
  for (let offset = 0; offset < size;) {
    const reu = base + offset;
    const length = Math.min(size - offset, 0x10000, 0x80000 - (reu & 0x7ffff));
    chunks.push({ offset, reu, length });
    offset += length;
  }
  return chunks;
}

/** REU offsets that the top address of the bank aliases to in a smaller power-of-two REU (128 KB to 8 MB). */
export function samplerAliasAddresses(top: number): number[] {
  const out: number[] = [];
  for (let size = 0x20000; size <= 0x800000; size *= 2) if (size <= top && !out.includes(top & (size - 1))) out.push(top & (size - 1));
  return out;
}

const hex = (n: number, w = 2) => `$${n.toString(16).toUpperCase().padStart(w, "0")}`;

/** The DMA routine and the sampler detection, up to the REU check (see {@link samplerPlayerAsm}). */
const UA_HEAD = `
ua_dma:
  ldy #0
ua_dma_l:
  lda ua_dmatab,x
  sta $DF02,y
  inx
  iny
  cpy #7
  bne ua_dma_l
  lda ua_dmatab,x
  sta $DF01
  rts

ua_install:
  ; Ultimate Audio detection (A:SMP-012..014): 256 reads each of $DF21 and $DF23 must give $10, and of $DF20 and $DF22 $00.
  lda #0
  sta ua_present
  ldx #0
ua_det:
  lda $DF21
  cmp #$10
  bne ua_absent
  lda $DF23
  cmp #$10
  bne ua_absent
  lda $DF20
  ora $DF22
  bne ua_absent
  dex
  bne ua_det
  jmp ua_reu
ua_absent:
  rts
ua_reu:
  ; REU check: save the bytes at the top of the bank and at its aliases, stash markers, read the top back, restore.
  lda #0
  sta $DF0A
`;

/** The register stores of a start: table of the definition (Y) to the register of the voice (X). */
const UA_START_STORES = ([["ua_a0", 0x24], ["ua_a1", 0x25], ["ua_a2", 0x26], ["ua_a3", 0x27], ["ua_l0", 0x29], ["ua_l1", 0x2a], ["ua_l2", 0x2b],
  ["ua_ra0", 0x31], ["ua_ra1", 0x32], ["ua_ra2", 0x33], ["ua_rb0", 0x35], ["ua_rb1", 0x36], ["ua_rb2", 0x37]] as const)
  .map(([table, reg]) => `  lda ${table},y\n  sta $DF${reg.toString(16).toUpperCase()},x`).join("\n");

/** The end of `ua_install`, the all-stop routine and the stream command (see {@link samplerPlayerAsm}). */
const UA_TAIL = `  lda #1
  sta ua_present
  rts

ua_allstop:
  ldy ua_present
  beq ua_as_done
  pha
  ldy #${6 * 32}
ua_as_loop:
  lda #0
  sta $DF20,y
  sta $DF21,y
  tya
  sec
  sbc #32
  tay
  bcs ua_as_loop
  lda #$FF
  sta $DF3F
  pla
ua_as_done:
  rts

c_ua:
  jsr fetch
  cmp #$80
  bcs ua_start
  sta ua_n
ua_regs:
  jsr fetch
  sta ua_o
  jsr fetch
  ldy ua_present
  beq ua_skip
  ldy ua_o
  sta $DF20,y
ua_skip:
  dec ua_n
  bne ua_regs
  jmp v_read
ua_start:
  and #7
  tay
  lda ua_vbase,y
  sta ua_o
  jsr fetch
  sta ua_s
  jsr fetch
  sta ua_dh
  jsr fetch
  sta ua_dl
  lda ua_present
  beq ua_done
  stx ua_x
  ldx ua_o
  ldy ua_s
  lda #0
  sta $DF20,x
${UA_START_STORES}
  lda ua_dh
  sta $DF2E,x
  lda ua_dl
  sta $DF2F,x
  lda ua_ct,y
  sta $DF20,x
  ldx ua_x
ua_done:
  jmp v_read
`;

/**
 * Detection, REU check and bank load (`ua_install`, called before init at 1 MHz), the all-stop routine (`ua_allstop`,
 * called by init) and the stream command (`c_ua`). Every routine tests `ua_present`.
 */
export function samplerPlayerAsm(config: SamplerConfig, includeBank: boolean): { code: string; vars: string; tables: string; bank: string } {
  const bank = buildSamplerBank(config);
  const top = config.base + Math.max(1, bank.bytes.length) - 1;
  const aliases = samplerAliasAddresses(top);
  const checks = [top, ...aliases];
  // Each DMA is 8 bytes of ua_dmatab: $DF02-$DF08 (C64 address, REU address, length) and the $DF01 command.
  const transfers: string[] = [];
  const dma = (command: number, c64: string, reu: number, length: number) => {
    transfers.push(`  .byte <(${c64}), >(${c64}), ${hex(reu & 0xff)}, ${hex((reu >> 8) & 0xff)}, ${hex(reu >> 16)}, ${hex(length & 0xff)}, ${hex((length >> 8) & 0xff)}, ${hex(command)}`);
    return `  ldx #${(transfers.length - 1) * 8}\n  jsr ua_dma`;
  };
  // The fixed parts of the code are module constants (UA_HEAD, UA_TAIL); this function writes only the transfers.
  const lines: string[] = [];
  checks.forEach((reu, i) => lines.push(`  lda #0\n  sta ua_save+${i}`, dma(0x91, `ua_save+${i}`, reu, 1)));
  lines.push("  lda #$5A\n  sta ua_mark", dma(0x90, "ua_mark", top, 1), "  lda #$A5\n  sta ua_mark");
  for (const reu of aliases) lines.push(dma(0x90, "ua_mark", reu, 1));
  lines.push("  lda #0\n  sta ua_mark", dma(0x91, "ua_mark", top, 1), "  lda ua_mark\n  pha");
  for (const i of [...checks.keys()].reverse()) lines.push(dma(0x90, `ua_save+${i}`, checks[i]!, 1));
  lines.push("  pla\n  cmp #$5A\n  beq ua_load\n  rts\nua_load:");
  const chunks = config.load === "embed" ? samplerDmaChunks(config.base, bank.bytes.length) : [];
  for (const c of chunks) lines.push(dma(0x90, `ua_bank+${c.offset}`, c.reu, c.length === 0x10000 ? 0 : c.length));
  const code = `${UA_HEAD}${lines.join("\n")}\n${UA_TAIL}`;
  const column = (label: string, values: number[]) => `${label}: .byte ${values.map((v) => hex(v)).join(", ")}`;
  const entries = bank.entries;
  const byte = (value: number, shift: number) => (value >>> shift) & 0xff;
  const vars = [
    `ua_present: .byte 0`, `ua_n: .byte 0`, `ua_o: .byte 0`, `ua_s: .byte 0`, `ua_dh: .byte 0`, `ua_dl: .byte 0`, `ua_x: .byte 0`, `ua_mark: .byte 0`,
    `ua_save: .byte ${checks.map(() => "0").join(", ")}`,
  ].join("\n");
  const tables = [
    `ua_dmatab:`, ...transfers,
    column("ua_vbase", Array.from({ length: 8 }, (_, v) => (v % SAMPLER_VOICES) * 32)),
    column("ua_a0", entries.map((e) => byte(e.address, 24) & 3)), column("ua_a1", entries.map((e) => byte(e.address, 16))),
    column("ua_a2", entries.map((e) => byte(e.address, 8))), column("ua_a3", entries.map((e) => byte(e.address, 0))),
    column("ua_l0", entries.map((e) => byte(e.length, 16))), column("ua_l1", entries.map((e) => byte(e.length, 8))), column("ua_l2", entries.map((e) => byte(e.length, 0))),
    column("ua_ra0", entries.map((e) => byte(e.loop ? e.loop.start : 0xffffff, 16))), column("ua_ra1", entries.map((e) => byte(e.loop ? e.loop.start : 0xffffff, 8))),
    column("ua_ra2", entries.map((e) => byte(e.loop ? e.loop.start : 0xffffff, 0))),
    column("ua_rb0", entries.map((e) => byte(e.loop ? e.loop.end : 0xffffff, 16))), column("ua_rb1", entries.map((e) => byte(e.loop ? e.loop.end : 0xffffff, 8))),
    column("ua_rb2", entries.map((e) => byte(e.loop ? e.loop.end : 0xffffff, 0))),
    column("ua_ct", config.defs.map(controlByte)),
  ].join("\n");
  const rows: string[] = [];
  if (includeBank && config.load === "embed") {
    rows.push("ua_bank:");
    for (let i = 0; i < bank.bytes.length; i += 32) rows.push(`  .byte ${[...bank.bytes.subarray(i, i + 32)].join(",")}`);
  } else if (config.load === "embed") rows.push("ua_bank:");
  return { code, vars, tables, bank: rows.join("\n") };
}

/**
 * A host model of the cartridge I/O the start code talks to, for running it on an emulated 6502: the Ultimate Audio
 * register reads that detection checks (`$DF21`/`$DF23` read `$10`, `$DF20`/`$DF22` read `$00`; with `sampler: false`
 * the area reads as open bus, `$FF`) and an REU of `reuBytes` bytes (0: none) that executes stash (`$90`) and fetch
 * (`$91`) commands written to `$DF01` with the addresses in `$DF02-$DF08`. REU addresses wrap at the REU size, as a
 * smaller REU aliases. Pass `read` and `write` as the CPU's hooks.
 */
export function samplerDeviceModel(options: { sampler?: boolean; reuBytes?: number } = {}) {
  const sampler = options.sampler ?? true;
  const size = options.reuBytes ?? 0x1000000;
  const reu = new Uint8Array(size);
  const regs = new Uint8Array(16);
  let mem: Uint8Array | undefined;
  const commands: number[] = [];
  return {
    reu,
    commands,
    /** The CPU memory, needed for DMA. */
    attach(memory: Uint8Array) { mem = memory; },
    read(address: number): number | undefined {
      if (address >= 0xdf20 && address <= 0xdfff) return sampler ? ((address & 1) ? 0x10 : 0x00) : 0xff;
      if (address >= 0xdf00 && address < 0xdf10 && size === 0) return 0xff;
      return undefined;
    },
    write(address: number, value: number): void {
      if (address < 0xdf00 || address >= 0xdf10 || size === 0) return;
      regs[address - 0xdf00] = value;
      if (address !== 0xdf01 || !mem) return;
      commands.push(value);
      const c64 = regs[2]! | (regs[3]! << 8);
      const at = regs[4]! | (regs[5]! << 8) | (regs[6]! << 16);
      const length = (regs[7]! | (regs[8]! << 8)) || 0x10000;
      for (let i = 0; i < length; i++) {
        const r = (at + i) % size;
        const m = (c64 + i) & 0xffff;
        if ((value & 3) === 0) reu[r] = mem[m]!; else if ((value & 3) === 1) mem[m] = reu[r]!;
      }
    },
  };
}

/** Bytes of the embedded bank in a PRG (0 for `load: external`). */
export function samplerEmbeddedBytes(config: SamplerConfig | undefined): number {
  return config && config.load === "embed" ? buildSamplerBank(config).bytes.length : 0;
}

/** Checks the invariants the player relies on: repeat B below the length for every looped definition (A:SMP-019). */
export function checkSamplerBank(config: SamplerConfig): void {
  for (const entry of buildSamplerBank(config).entries) {
    if (entry.loop && !(entry.loop.end < entry.length)) fail(`$.sampler.defs.${entry.name}.loop`, "repeat B must lie below the length");
  }
}
