// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// Compute! Sidplayer import: runs the three command streams of a MUS file (and of its STR file) with their state
// (tempo, envelope, waveform, pulse width, vibrato, portamento, transposition, phrases and repeats), places the notes on
// a common grid and writes the score through the shared grid score builder (SIDWave 1.3). The byte layout is read by
// sidplayerMus.ts.

import { maxSidwaveMidi, sidwaveFrameRate } from "../sidwaveCompiler.js";
import { SIDWAVE_TEMPO_RANGE } from "../sidwave.js";
import { GridScoreError, buildGridScore, resolveMotion, type GridBar, type GridCell, type GridVoice } from "./gridScore.js";
import { LossCode, loss, type LossSeverity, type TypedLoss } from "./loss.js";
import { MusError, parseMus, type MusBody, type MusFile, type MusLength, type MusOp } from "./sidplayerMus.js";

export { MusError } from "./sidplayerMus.js";

export interface MusOptions {
  title?: string;
  /** Grid in quarter-note beats; it must divide a bar of four beats into whole cells. Default: the coarsest grid that holds every note start and end exactly, else the best of 1/8, 1/12, 1/16 and 1/24. */
  grid?: number;
  mode?: "PAL" | "NTSC";
  /** Compile the result to prove that SIDWave accepts it. Default true. */
  validate?: boolean;
  /** The bytes of the STR file of a stereo song whose MUS file is imported alone. */
  stereo?: Uint8Array;
}

export interface MusVoiceReport { id: number; sid: number; notes: number; tied: number; octaveShifted: number; vibrato: number; portamento: number }
export interface MusImportReport {
  format: "mus";
  stereo: boolean;
  title: string;
  credits: string[];
  voices: MusVoiceReport[];
  tempo: { initial: number; bpm: number; changes: number; beatsPerSidwaveBeat: number };
  gridBeats: number;
  bars: number;
  quantisation: { notes: number; moved: number; maxErrorMs: number };
  /** Static occurrences of each command in the voice streams, by mnemonic. */
  commands: Record<string, number>;
  instruments: number;
  losses: string[];
}
export interface MusImportResult { yaml: string; losses: TypedLoss[]; report: MusImportReport }

/** The Sidplayer counts time in jiffies of 1/60 s; a whole note lasts as many jiffies as the tempo value. */
const JIFFIES_PER_SECOND = 60;
/** The Sidplayer frequency table is tuned for the NTSC clock, and its jiffy is 1/60 s (measured against libsidplayfp). */
const SIDPLAYER_CLOCK = 1022727;

/**
 * SIDWave vibrato (depth in semitones around the note, rate in Hz) of a Sidplayer vibrato. The player runs a triangle on the
 * frequency register: every jiffy it adds or subtracts VDP register units, and it reverses the direction every 2 x VRT
 * jiffies. The register swing around the note is therefore +-VDP x VRT, and one period lasts 4 x VRT jiffies. The depth in
 * semitones depends on the note, because the swing is constant in register units.
 */
export function musVibrato(vdp: number, vrt: number, midi: number): { depth: number; rate: number } {
  const reg = (440 * 2 ** ((midi - 69) / 12) * 16777216) / SIDPLAYER_CLOCK;
  return { depth: clamp((12 * Math.log2(1 + (vdp * vrt) / reg)), 0.03, 6), rate: clamp(JIFFIES_PER_SECOND / (4 * vrt), 0.2, 12) };
}

/**
 * Portamento speed of a Sidplayer POR value in SIDWave register units of the mode per video frame. The player moves the
 * frequency register by POR units of its own table every jiffy until it reaches the target (measured against libsidplayfp).
 */
export function musPortamentoRate(por: number, mode: "PAL" | "NTSC"): number {
  const clock = mode === "PAL" ? 985248 : 1022727;
  return (por * (SIDPLAYER_CLOCK / clock) * JIFFIES_PER_SECOND) / sidwaveFrameRate(mode);
}
const DEFAULT_TEMPO = 144;
const MAX_STEPS = 1_000_000;
const MAX_NOTES = 200_000;
const MAX_BARS = 4096;
const MAX_CELLS = 400_000;
const MAX_INSTRUMENTS = 63;
const MAX_CALL_DEPTH = 32;
const MAX_STACK = 256;
const EPSILON = 1e-4;
const FILTER_TYPES = ["", "lowpass", "bandpass", "lowpass+bandpass", "highpass", "lowpass+highpass", "bandpass+highpass", "all"];
const WAVE_PARTS: Array<[number, string]> = [[1, "tri"], [2, "saw"], [4, "pulse"]];
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
/** Largest and smallest of a list that can hold hundreds of thousands of values (a spread into Math.max would overflow the call stack). */
const maxOf = (values: number[]): number => { let m = -Infinity; for (const v of values) if (v > m) m = v; return m; };
const minOf = (values: number[]): number => { let m = Infinity; for (const v of values) if (v < m) m = v; return m; };

interface Local { adsr: [number, number, number, number]; wave: number; pw: number; ring: boolean; sync: boolean; route: boolean }
interface RawNote { s: number; e: number; midi: number; tie: boolean; legato: boolean; vibrato?: { vdp: number; vrt: number }; porta: number; detune: number; part: number; local: Local }
interface Timed { j: number; order: number; kind: string; value: number }
interface VoiceRun { part: number; notes: RawNote[]; volume: Timed[]; filter: Timed[]; end: number; anomalies: string[] }

/** The waveform of a WAV command value (bits 7-5): 0 noise, then the triangle, sawtooth and pulse bits. */
function waveName(w: number): string {
  if (w === 0) return "noise";
  return WAVE_PARTS.filter(([bit]) => w & bit).map(([, n]) => n).join("+");
}

function lengthJiffies(length: MusLength, tempo: number, utility: number, utilityVoice: number): number {
  if (length.kind === "utility" || length.kind === "absolute") return utility;
  if (length.kind === "utilityVoice") return utilityVoice;
  const dotted = length.dots === 2 ? 1.75 : length.dots === 1 ? 1.5 : 1;
  return (tempo / length.denominator) * dotted * (length.triplet ? 2 / 3 : 1);
}

interface Phrase { ops: MusOp[]; pc: number }
/** A repeat in progress, a phrase call to return from, or a phrase definition that an END closes (definitions nest, and the body runs where it is defined). */
type Frame = { kind: "loop"; ops: MusOp[]; start: number; left: number } | { kind: "call"; ops: MusOp[]; ret: number } | { kind: "def" };

/**
 * State that the three voices of one player share: the phrase table (a phrase that one voice has defined can be called by
 * the others), the tempo and the utility duration, and the jiffy length. A stereo song has two players.
 */
interface Shared {
  phrases: Map<number, Phrase>;
  tempo: number; utility: number;
  tempos: Array<{ j: number; tempo: number }>; jifs: Array<{ j: number; value: number }>;
}

/**
 * The command stream of one voice as a coroutine. It runs until it has consumed the duration of one note or rest and then
 * yields, so that the scheduler can run the voice that is furthest behind. This keeps the shared tempo in time order: a
 * duration is computed with the tempo that the player holds when the voice reaches it.
 */
function* voiceSteps(ops: MusOp[], order: number, shared: Shared, run: VoiceRun, clock: { time: number }): Generator<void, void> {
  let utilityVoice = 0, transposeBy = 0, time = 0, detune = 0;
  let vdp = 0, vrt = 0, porta = 0;
  const local: Local = { adsr: [2, 0, 15, 5], wave: 4, pw: 2048, ring: false, sync: false, route: false };
  const stack: Frame[] = [];
  let cur = ops, halted = false;
  let steps = 0;
  const timed = (list: Timed[], kind: string, value: number): void => { list.push({ j: time, order, kind, value }); };
  const live = (): number => stack.reduce((n, f) => n + (f.kind === "def" ? 0 : 1), 0);
  for (let pc = 0; pc < cur.length && !halted;) {
    if (++steps > MAX_STEPS) throw new MusError(`a voice runs more than ${MAX_STEPS} commands (a repeat or phrase call that does not end)`);
    const op = cur[pc++]!;
    if (op.op === "note") {
      const duration = lengthJiffies(op.length, shared.tempo, shared.utility, utilityVoice);
      if (op.midi !== undefined && duration > 0) {
        if (run.notes.length >= MAX_NOTES) throw new MusError(`a voice plays more than ${MAX_NOTES} notes`);
        run.notes.push({
          s: time, e: time + duration, midi: op.midi + transposeBy, tie: op.tie, legato: false, porta, detune, part: run.part,
          ...(vdp > 0 && vrt > 0 ? { vibrato: { vdp, vrt } } : {}), local: { ...local, adsr: [...local.adsr] },
        });
      }
      time += duration;
      clock.time = time;
      yield;
      continue;
    }
    const v = op.value;
    switch (op.name) {
      case "atk": local.adsr[0] = v; break;
      case "dcy": local.adsr[1] = v; break;
      case "sus": local.adsr[2] = v; break;
      case "rls": local.adsr[3] = v; break;
      case "wav": local.wave = v; break;
      case "pw": local.pw = v; break;
      case "rng": local.ring = v === 1; break;
      case "snc": local.sync = v === 1; break;
      case "flt": local.route = v === 1; break;
      case "vol": timed(run.volume, "set", v); break;
      case "bmp": timed(run.volume, "bump", v ? -1 : 1); break;
      case "fm": case "res": case "fc": case "fs": timed(run.filter, op.name, v); break;
      case "tem": shared.tempo = v; shared.tempos.push({ j: time, tempo: v }); break;
      case "jif": shared.jifs.push({ j: time, value: v }); break;
      case "utl": shared.utility = v; break;
      case "utv": utilityVoice = v; break;
      case "tps": transposeBy = v; break;
      case "dtn": detune = v; break;
      case "vdp": vdp = v; break;
      case "vrt": vrt = v; break;
      case "por": porta = v; break;
      case "def":
        shared.phrases.set(v, { ops: cur, pc });
        // A definition without an END stays open for the rest of the voice; such frames do not count towards the call depth.
        if (stack.length < MAX_STACK) stack.push({ kind: "def" });
        break;
      case "cal": {
        const target = shared.phrases.get(v);
        if (target === undefined) run.anomalies.push(`phrase ${v} is called before it is defined`);
        else if (live() >= MAX_CALL_DEPTH) run.anomalies.push("phrase calls are nested too deeply");
        else { stack.push({ kind: "call", ops: cur, ret: pc }); cur = target.ops; pc = target.pc; }
        break;
      }
      case "end": {
        const top = stack[stack.length - 1];
        if (top?.kind === "def") stack.pop();
        else if (top?.kind === "call") { stack.pop(); cur = top.ops; pc = top.ret; }
        break;
      }
      case "hed": if (live() < MAX_CALL_DEPTH) stack.push({ kind: "loop", ops: cur, start: pc, left: Math.max(1, v) }); else run.anomalies.push("repeats are nested too deeply"); break;
      case "tal": {
        const top = stack[stack.length - 1];
        if (top?.kind !== "loop") { run.anomalies.push("a repeat tail has no head"); break; }
        if (--top.left > 0) pc = top.start; else stack.pop();
        break;
      }
      case "hlt": halted = true; break;
      default: break;
    }
  }
  run.end = time;
  clock.time = Infinity;
  // Ties: a tied note continues into the next note when that note starts where it ends. The same pitch extends the note; another pitch is played without a new attack.
  const merged: RawNote[] = [];
  for (const note of run.notes) {
    const prev = merged[merged.length - 1];
    if (prev?.tie && Math.abs(prev.e - note.s) < 1e-6) {
      if (prev.midi === note.midi) { prev.e = note.e; prev.tie = note.tie; continue; }
      note.legato = true;
    }
    merged.push(note);
  }
  run.notes = merged;
}

interface Segment { sec: number; q: number; bpm: number; tempo: number }

/** The speed of the jiffy for a JIF value: the jiffy lasts (1 + w / 256) / 60 s, where w is the value read as a 10-bit two's complement number made of the low byte followed by the two high bits. */
const jiffyRate = (value: number): number => { const w = ((value & 255) << 2) | (value >> 8); return 1 + (w >= 512 ? w - 1024 : w) / 256; };

/** Seconds of a jiffy count, with the jiffy length changes of the JIF commands. */
function jiffyClock(jifs: Array<{ j: number; value: number }>): (j: number) => number {
  const marks: Array<{ j: number; sec: number; r: number }> = [{ j: 0, sec: 0, r: 1 }];
  for (const e of [...jifs].sort((a, b) => a.j - b.j)) {
    const last = marks[marks.length - 1]!;
    marks.push({ j: e.j, sec: last.sec + (e.j - last.j) * last.r / JIFFIES_PER_SECOND, r: jiffyRate(e.value) });
  }
  return (j) => { let m = marks[0]!; for (const c of marks) { if (c.j <= j + 1e-9) m = c; else break; } return m.sec + (j - m.j) * m.r / JIFFIES_PER_SECOND; };
}

/** The tempo map of a player: quarter notes per minute from the tempo and jiffy length commands, in seconds. */
function tempoMap(shared: Shared, seconds: (j: number) => number): Segment[] {
  const events = [
    ...shared.tempos.map((t) => ({ j: t.j, tempo: t.tempo as number | undefined, jif: undefined as number | undefined })),
    ...shared.jifs.map((t) => ({ j: t.j, tempo: undefined as number | undefined, jif: t.value as number | undefined })),
  ].sort((a, b) => a.j - b.j);
  const map: Segment[] = [];
  let tempo = DEFAULT_TEMPO, jif = 0;
  const push = (j: number): void => {
    const sec = seconds(j);
    const bpm = 14400 / ((tempo === 0 ? 256 : tempo) * jiffyRate(jif));
    const prev = map[map.length - 1];
    if (prev && Math.abs(prev.sec - sec) < 1e-9) { prev.bpm = bpm; prev.tempo = tempo; return; }
    map.push({ sec, q: prev ? prev.q + (sec - prev.sec) * prev.bpm / 60 : 0, bpm, tempo });
  };
  push(0);
  for (const e of events) { if (e.tempo !== undefined) tempo = e.tempo; if (e.jif !== undefined) jif = e.jif; push(e.j); }
  return map;
}

const segmentAt = (map: Segment[], sec: number): Segment => { let s = map[0]!; for (const c of map) { if (c.sec <= sec + 1e-9) s = c; else break; } return s; };
const secToQ = (map: Segment[], sec: number): number => { const s = segmentAt(map, sec); return s.q + (sec - s.sec) * s.bpm / 60; };
const qToSec = (map: Segment[], q: number): number => { let s = map[0]!; for (const c of map) { if (c.q <= q + 1e-9) s = c; else break; } return s.sec + (q - s.q) * 60 / s.bpm; };

/** Value of a time-ordered global command list (volume, filter) at a time, after applying every command up to it. */
type Timeline = ((j: number) => number) & { times: number[]; values: number[] };
function timeline(events: Timed[], initial: number, apply: (value: number, e: Timed) => number): Timeline {
  const sorted = [...events].sort((a, b) => a.j - b.j || a.order - b.order);
  const times: number[] = [], values: number[] = [];
  let value = initial;
  for (const e of sorted) { value = apply(value, e); times.push(e.j); values.push(value); }
  const at = (j: number): number => {
    let lo = 0, hi = times.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (times[mid]! <= j + 1e-9) lo = mid + 1; else hi = mid; }
    return lo === 0 ? initial : values[lo - 1]!;
  };
  return Object.assign(at, { times, values });
}

/** Whether the value of a timeline changes inside (from, to), and whether it is 0 at some point of the interval. */
function changesWithin(line: Timeline, from: number, to: number): { changed: boolean; zero: boolean } {
  let changed = false, zero = line(from) === 0;
  let lo = 0, hi = line.times.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (line.times[mid]! <= from + 1e-9) lo = mid + 1; else hi = mid; }
  for (let i = lo; i < line.times.length && line.times[i]! < to - 1e-9; i++) { changed = true; if (line.values[i] === 0) zero = true; }
  return { changed, zero };
}

/** `seconds[part]` converts the jiffy count of a player to seconds; `map` is the tempo map of the first player that has tempo commands. */
interface Song { runs: VoiceRun[]; sids: number; body: MusBody[]; seconds: Array<(j: number) => number>; map: Segment[] }

function interpret(file: MusFile): Song {
  const runs: VoiceRun[] = [];
  const seconds: Array<(j: number) => number> = [];
  const shareds: Shared[] = [];
  for (const [partIndex, part] of file.parts.entries()) {
    const shared: Shared = { phrases: new Map(), tempo: DEFAULT_TEMPO, utility: 0, tempos: [], jifs: [] };
    const states = part.voices.map((voice, i) => {
      const run: VoiceRun = { part: partIndex, notes: [], volume: [], filter: [], end: 0, anomalies: [] };
      const clock = { time: 0 };
      runs.push(run);
      return { clock, gen: voiceSteps(voice.ops, partIndex * 3 + i, shared, run, clock), done: false };
    });
    // The voice that is furthest behind runs next; at equal times voice 1 comes before voice 2 and 3, as in the player.
    for (;;) {
      let next: (typeof states)[number] | undefined;
      for (const s of states) if (!s.done && (next === undefined || s.clock.time < next.clock.time)) next = s;
      if (!next) break;
      if (next.gen.next().done) next.done = true;
    }
    shareds.push(shared);
    seconds.push(jiffyClock(shared.jifs));
  }
  const lead = Math.max(0, shareds.findIndex((s) => s.tempos.length > 0 || s.jifs.length > 0));
  return { runs, sids: file.parts.length, body: file.parts, seconds, map: tempoMap(shareds[lead]!, seconds[lead]!) };
}

/** A note of a MUS or STR file as the file says it, with the sound state of its voice when it starts. */
export interface MusNoteDetail { time: number; end: number; pitch: number; voice: number; /** The note continues the previous one without a new attack (tied to it). */ legato: boolean; /** DTN value in frequency register units. */ detune: number; /** Vibrato is on, so the pitch of the voice moves around the written note. */ vibrato: boolean; /** The filter step the import gives the note (undefined when the note is not routed through the filter or the filter type is 0). */ filter?: { cutoff: number; resonance: number; type: string; /** FS value: the cutoff changes by this many 11-bit units every jiffy while the note sounds. */ fs: number }; /** VDP and VRT values of the vibrato (0 when it is off). */ vdp: number; vrt: number; /** POR value; 0 when portamento is off. */ portamento: number; adsr: [number, number, number, number]; wave: number; pulseWidth: number; ring: boolean; sync: boolean }

/** The notes of a MUS or STR file with their times in seconds, no grid and no octave shift, and the sound state of each. Voice numbers count from 0. */
export function musNoteDetails(bytes: Uint8Array): MusNoteDetail[] {
  const song = interpret(parseMus(bytes));
  const notes: MusNoteDetail[] = [];
  const filterAt = Array.from({ length: song.runs.reduce((m, r) => Math.max(m, r.part + 1), 0) }, (_, p) => filterTimelines(song, p));
  for (const [voice, run] of song.runs.entries()) {
    for (const n of run.notes) notes.push({ ...(n.local.route && filterAt[run.part]![0]!(n.s) > 0 ? { filter: { ...musFilterStep(filterAt[run.part]![0]!(n.s), filterAt[run.part]![1]!(n.s), filterAt[run.part]![2]!(n.s)), fs: filterAt[run.part]![3]!(n.s) } } : {}), time: song.seconds[run.part]!(n.s), end: song.seconds[run.part]!(n.e), pitch: n.midi, voice, legato: n.legato, detune: n.detune, vibrato: n.vibrato !== undefined, vdp: n.vibrato?.vdp ?? 0, vrt: n.vibrato?.vrt ?? 0, portamento: n.porta, adsr: n.local.adsr, wave: n.local.wave, pulseWidth: n.local.pw, ring: n.local.ring, sync: n.local.sync });
  }
  return notes.sort((a, b) => a.time - b.time || a.voice - b.voice);
}

/** The notes of a MUS or STR file with their times in seconds, as the file says them (no grid, no octave shift). Voice numbers count from 0. */
export function musNotes(bytes: Uint8Array): Array<{ time: number; end: number; pitch: number; voice: number }> {
  return musNoteDetails(bytes).map(({ time, end, pitch, voice }) => ({ time, end, pitch, voice }));
}

const CANDIDATE_GRIDS = [0.5, 0.25, 1 / 8, 1 / 12, 1 / 16, 1 / 24, 1 / 32, 1 / 48];
const FALLBACK_GRIDS = [1 / 8, 1 / 12, 1 / 16, 1 / 24];

/** A cell shorter than a video frame cannot be told apart by the player, so grids finer than that are not tried. */
function chooseGrid(times: number[], fastestBpm: number, fps: number): number {
  const playable = (grid: number): boolean => (grid * 60) / fastestBpm >= 0.9 / fps;
  const error = (grid: number): number => { let worst = 0; for (const t of times) worst = Math.max(worst, Math.abs(t / grid - Math.round(t / grid)) * grid); return worst; };
  for (const grid of CANDIDATE_GRIDS) if (playable(grid) && error(grid) <= EPSILON) return grid;
  let best = FALLBACK_GRIDS[0]!, bestError = Infinity;
  for (const grid of FALLBACK_GRIDS.filter((g, i) => i === 0 || playable(g))) { const e = error(grid); if (e < bestError - 1e-9) { best = grid; bestError = e; } }
  return best;
}

const MNEMONIC: Record<string, string> = { fm: "F-M", fx: "F-X", v3off: "3-O", pv: "P&V", pw: "P-W", ps: "P-S", fs: "F-S", fc: "F-C" };
const mnemonic = (name: string): string => MNEMONIC[name] ?? name.toUpperCase();
const EXACT = new Set(["jif", "atk", "dcy", "sus", "rls", "wav", "pw", "vol", "bmp", "tem", "utl", "utv", "tps", "def", "cal", "end", "hed", "tal", "hlt", "rng", "snc"]);
const APPROX = new Set(["vdp", "vrt", "por", "flt", "fm", "res", "fc", "fs"]);
const MARKERS = new Set(["mea", "flg", "aux"]);

/** Static occurrences of each command in the voice streams, by internal name. */
function countCommands(file: MusFile): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const part of file.parts) for (const voice of part.voices) for (const op of voice.ops) if (op.op === "cmd") counts[op.name] = (counts[op.name] ?? 0) + 1;
  return counts;
}

/** The commands in (or, with `invert`, not in) a class, as text and a total. */
const listOf = (counts: Record<string, number>, names: Set<string>, invert: boolean): { text: string; total: number } => {
  const entries = Object.entries(counts).filter(([k]) => names.has(k) !== invert).sort((a, b) => mnemonic(a[0]).localeCompare(mnemonic(b[0])));
  return { text: entries.map(([k, n]) => `${mnemonic(k)} (${n})`).join(", "), total: entries.reduce((sum, [, n]) => sum + n, 0) };
};

/**
 * The filter table step of the Sidplayer filter commands FM (type), RES and FC. The player writes FC to $D416 (the high 8
 * bits of the 11-bit cutoff), RES to the high nibble of $D417 and FM to bits 4 to 6 of $D418 (measured against
 * libsidplayfp). FM 3 (low-pass and band-pass together) becomes `lowpass+bandpass`, a SIDWave 1.6 type.
 */
export function musFilterSweep(fs: number, mode: "PAL" | "NTSC"): number {
  return clamp(Math.round((fs * JIFFIES_PER_SECOND) / sidwaveFrameRate(mode)), -2048, 2047);
}

/** Merged-by-time timelines of the filter commands of one chip: FM, RES, FC and FS. */
function filterTimelines(song: Song, part: number): Timeline[] {
  return ["fm", "res", "fc", "fs"].map((field) => timeline(song.runs.filter((r) => r.part === part).flatMap((r) => r.filter.filter((e) => e.kind === field)), 0, (_v, e) => e.value));
}

export function musFilterStep(fm: number, res: number, fc: number): { cutoff: number; resonance: number; type: string } {
  return { cutoff: clamp(fc << 3, 0, 2047), resonance: res, type: FILTER_TYPES[fm]! };
}

interface InstrumentKey { a: number; d: number; s: number; r: number; w: number; pw: number; ring: boolean; sync: boolean; f: [number, number, number, number] | null }

function instrumentDef(k: InstrumentKey, mode: "PAL" | "NTSC"): Record<string, unknown> {
  const def: Record<string, unknown> = { waveform: waveName(k.w), adsr: [k.a, k.d, k.s, k.r], hard_restart: { frames: 0 } };
  if (k.w & 4) def.pulse_width = clamp(k.pw, 2, 4094);
  if (k.ring || k.sync) def.wavetable = [{ ...(k.ring ? { ring: true } : {}), ...(k.sync ? { sync: true } : {}) }];
  if (k.f) def.filtertable = [musFilterStep(k.f[0], k.f[1], k.f[2]), ...(k.f[3] !== 0 ? [{ add: musFilterSweep(k.f[3], mode), frames: 255 }] : [])];
  return def;
}

/** Imports a Compute! Sidplayer MUS file (or a MUS file with its STR file) as SIDWave 1.3 text. See doc/interchange.md. */
export function importMus(bytes: Uint8Array, options: MusOptions = {}): MusImportResult {
  const mode = options.mode ?? "PAL";
  let file = parseMus(bytes);
  if (options.stereo !== undefined && file.parts.length === 1) file = { parts: [file.parts[0]!, ...parseMus(options.stereo).parts.slice(0, 1)] };
  const song = interpret(file);
  const voiceCount = song.runs.length;
  const noteCount = song.runs.reduce((n, r) => n + r.notes.length, 0);
  if (noteCount === 0) throw new MusError("the file holds no notes");

  // Tempo: the Sidplayer tempo value is jiffies per whole note. SIDWave tempo is limited; a faster tempo counts a longer beat.
  const bpms = song.map.map((s) => s.bpm);
  const fastest = maxOf(bpms), slowest = minOf(bpms);
  let beatQ = 1;
  while (beatQ < 64 && fastest / beatQ > SIDWAVE_TEMPO_RANGE.max) beatQ *= 2;
  const clampedTempo = fastest / beatQ > SIDWAVE_TEMPO_RANGE.max || slowest / beatQ < SIDWAVE_TEMPO_RANGE.min;

  const sq = (run: VoiceRun, j: number): number => secToQ(song.map, song.seconds[run.part]!(j));
  const points: number[] = [];
  for (const run of song.runs) for (const n of run.notes) points.push(sq(run, n.s), sq(run, n.e));
  // SIDWave patterns are at least 1/64 beat per cell, which only a very fast tempo (a long SIDWave beat) can undercut.
  // A cell that lasts less than a video frame is not played reliably either, so the grid is at least that coarse at the fastest tempo.
  let floorGrid = beatQ / 64;
  while (floorGrid < (0.9 * fastest) / (60 * sidwaveFrameRate(mode))) floorGrid *= 2;
  const gridQ = options.grid ?? Math.max(chooseGrid(points, fastest, sidwaveFrameRate(mode)), floorGrid);
  if (!(gridQ >= 1 / 48 && gridQ <= 4 * beatQ) || Math.abs(4 * beatQ / gridQ - Math.round(4 * beatQ / gridQ)) > 1e-9) throw new MusError("grid must be between 1/48 and 4 beats and divide a bar of four beats into whole cells");
  const cellsPerBar = Math.round(4 * beatQ / gridQ);
  let endQ = 0;
  for (const run of song.runs) for (const n of run.notes) endQ = Math.max(endQ, sq(run, n.e));
  const bars = Math.max(1, Math.ceil(endQ / (4 * beatQ) - 1e-9));
  if (bars > MAX_BARS) throw new MusError(`the song has ${bars} bars; at most ${MAX_BARS} are imported`);
  const totalCells = bars * cellsPerBar;
  if (totalCells * voiceCount > MAX_CELLS) throw new MusError(`the song needs ${totalCells * voiceCount} cells on grid ${gridQ}; at most ${MAX_CELLS} are imported`);

  const barTempo = (b: number): number => {
    // The tempo of a bar is the mean tempo over the bar, so that every bar line is at its true time even when the tempo changes inside the bar.
    const seconds = qToSec(song.map, (b + 1) * 4 * beatQ) - qToSec(song.map, b * 4 * beatQ);
    const bpm = 240 / seconds;
    return clamp(Math.round(bpm * 100) / 100, SIDWAVE_TEMPO_RANGE.min, SIDWAVE_TEMPO_RANGE.max);
  };
  const gridBars: GridBar[] = Array.from({ length: bars }, (_, b) => ({ cells: cellsPerBar, sig: "4/4", tempo: barTempo(b) }));
  let tempoMoved = 0;
  for (const seg of song.map.slice(1)) { const q = seg.q / (4 * beatQ); if (Math.abs(q - Math.round(q)) > 1e-6) tempoMoved++; }

  // Global state: the volume and the filter are shared by the three voices of a chip, so their commands are merged by time.
  const parts = song.sids;
  const volumeEvents = Array.from({ length: parts }, (_, p) => song.runs.filter((r) => r.part === p).flatMap((r) => r.volume));
  const volumeAt = volumeEvents.map((events) => timeline(events, 15, (v, e) => (e.kind === "set" ? e.value : clamp(v + e.value, 0, 15))));
  const filterAt = Array.from({ length: parts }, (_, p) => filterTimelines(song, p));

  const maxMidi = maxSidwaveMidi(mode);
  const fps = sidwaveFrameRate(mode);
  const keyOf = (n: RawNote, detail: number): string => {
    const fp = filterAt[n.part]!;
    const f: [number, number, number, number] | null = n.local.route && detail < 2 && fp[0]!(n.s) > 0 ? [fp[0]!(n.s), fp[1]!(n.s), fp[2]!(n.s), fp[3]!(n.s)] : null;
    const k: InstrumentKey = { a: n.local.adsr[0], d: n.local.adsr[1], s: n.local.adsr[2], r: n.local.adsr[3], w: n.local.wave, pw: detail < 1 ? n.local.pw : 2048, ring: detail < 3 && n.local.ring, sync: detail < 3 && n.local.sync, f };
    return JSON.stringify(k);
  };
  let detail = 0;
  const distinct = (): number => new Set(song.runs.flatMap((r) => r.notes.map((n) => keyOf(n, detail)))).size;
  while (distinct() > MAX_INSTRUMENTS && detail < 3) detail++;
  const uses = new Map<string, number>();
  for (const r of song.runs) for (const n of r.notes) uses.set(keyOf(n, detail), (uses.get(keyOf(n, detail)) ?? 0) + 1);
  const kept = [...uses.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, MAX_INSTRUMENTS).map(([k]) => k);
  const keptSet = new Set(kept);
  const names = new Map(kept.map((k, i) => [k, `mus${i + 1}`]));
  const nameOf = (n: RawNote): string => {
    const k = keyOf(n, detail);
    if (keptSet.has(k)) return names.get(k)!;
    const w = (JSON.parse(k) as InstrumentKey).w;
    return names.get(kept.find((c) => (JSON.parse(c) as InstrumentKey).w === w) ?? kept[0]!)!;
  };
  const instruments: Record<string, Record<string, unknown>> = Object.fromEntries(kept.map((k) => [names.get(k)!, instrumentDef(JSON.parse(k) as InstrumentKey, mode)]));
  let mergedInstruments = 0;
  for (const r of song.runs) for (const n of r.notes) if (!keptSet.has(keyOf(n, detail))) mergedInstruments++;

  // Cells.
  const glideOnly = new Set<GridCell>();
  let moved = 0, maxErrorCells = 0, octaveShifted = 0, merged = 0, volumeChanged = 0, silent = 0;
  const voiceReports: MusVoiceReport[] = [];
  const voices: GridVoice[] = song.runs.map((run, index) => {
    const cells: GridCell[] = Array.from({ length: totalCells }, () => ({ kind: "rest" as const }));
    const report: MusVoiceReport = { id: index + 1, sid: Math.floor(index / 3) + 1, notes: 0, tied: 0, octaveShifted: 0, vibrato: 0, portamento: 0 };
    const placed = run.notes.map((n) => {
      const sCell = sq(run, n.s) / gridQ, eCell = sq(run, n.e) / gridQ;
      const s = Math.round(sCell), e = Math.max(Math.round(eCell), s + 1);
      for (const [x, r] of [[sCell, s], [eCell, Math.round(eCell)]] as const) { const err = Math.abs(x - r); if (err > 1e-3) moved++; maxErrorCells = Math.max(maxErrorCells, err); }
      return { n, s, e };
    });
    const kept2: typeof placed = [];
    for (const p of placed) {
      const prev = kept2[kept2.length - 1];
      if (prev && prev.s >= p.s) { kept2.pop(); merged++; }
      const before = kept2[kept2.length - 1];
      if (before && before.e > p.s) before.e = p.s;
      kept2.push(p);
    }
    let previous: { midi: number; e: number } | undefined;
    for (const { n, s, e: rawEnd } of kept2) {
      const e = Math.min(rawEnd, totalCells);
      if (s >= totalCells || e <= s) continue;
      const level = volumeAt[n.part]!(n.s);
      const within = changesWithin(volumeAt[n.part]!, n.s, n.e);
      if (level === 0) { silent++; previous = undefined; continue; }
      if (within.changed || within.zero) volumeChanged++;
      let pitch = n.midi;
      const original = pitch;
      while (pitch < 12) pitch += 12;
      while (pitch > maxMidi) pitch -= 12;
      if (pitch !== original) { octaveShifted++; report.octaveShifted++; }
      const adjacent = previous !== undefined && previous.e === s;
      const cell: GridCell = { kind: "note", pitch, level, inst: nameOf(n) };
      if (n.vibrato) { const v = musVibrato(n.vibrato.vdp, n.vibrato.vrt, original); cell.vibrato = { depth: Math.round(v.depth * 100) / 100, rate: Math.round(v.rate * 100) / 100 }; report.vibrato++; }
      if (n.legato && adjacent) { cell.legato = true; report.tied++; }
      if (n.porta > 0 && adjacent && previous!.midi !== pitch) {
        if (!cell.legato) glideOnly.add(cell);
        cell.legato = true; cell.portaRate = musPortamentoRate(n.porta, mode); cell.portaFrom = previous!.midi; report.portamento++;
      }
      cells[s] = cell;
      for (let c = s + 1; c < e; c++) cells[c] = { kind: "tie" };
      previous = { midi: pitch, e };
      report.notes++;
    }
    voiceReports.push(report);
    return { name: index < 3 && song.sids === 1 ? `Voice ${index + 1}` : `SID ${report.sid} voice ${(index % 3) + 1}`, cells };
  });

  // Video frame at the start of every cell, for the length of glides.
  const starts: number[] = [0];
  let seconds = 0;
  for (let b = 0; b < bars; b++) {
    const cellSeconds = (60 / gridBars[b]!.tempo) * (gridQ / beatQ);
    for (let c = 0; c < cellsPerBar; c++) { seconds += cellSeconds; starts.push(Math.round(seconds * fps)); }
  }
  resolveMotion(voices, starts, instruments, mode, maxMidi);
  // A glide that could not be placed (too short a note) leaves a plain note with its own attack.
  for (const c of glideOnly) if (c.portamento === undefined) delete c.legato;
  const first = file.parts[0]!;
  const text = file.parts.flatMap((p) => p.text);
  const title = options.title ?? (first.text[0] || "Imported Sidplayer song");
  const author = first.text[1];
  const credits = text.filter((l) => l.length > 0);
  const header = [`Imported from a Compute! Sidplayer ${song.sids > 1 ? "MUS and STR file" : "MUS file"} by SIDWave.`, `One grid cell is ${gridQ * 1} quarter-note beat${gridQ === 1 ? "" : "s"}; see the import report for what was approximated or dropped.`, ...credits.slice(0, 6).map((l) => `Credit: ${l}`)];
  const sids = song.sids > 1 ? [{ id: "sid1", address: "$D400" }, { id: "sid2", address: "$D420" }] : undefined;
  const drops: string[] = [];
  let yaml = "";
  for (const drop of ["", "vibrato", "portamento"] as const) {
    if (drop) {
      for (const v of voices) for (const c of v.cells) { if (drop === "vibrato") delete c.vibrato; else if (c.portamento !== undefined) { delete c.portamento; if (glideOnly.has(c)) delete c.legato; } }
      drops.push(drop);
    }
    try {
      yaml = buildGridScore({
        title, ...(author ? { author } : {}), mode, grid: gridQ / beatQ, bars: gridBars, voices, instruments, header, validate: options.validate !== false,
        ...(sids ? { sids } : {}), ...(JSON.stringify(instruments).includes("lowpass+bandpass") ? { extra: { sidwave: 1.6 } } : {}),
      });
      break;
    } catch (error) {
      if (!(error instanceof GridScoreError) || drop === "portamento") throw error;
    }
  }
  return result(yaml, title, credits, drops);

  function result(yaml: string, title: string, credits: string[], drops: string[]): MusImportResult {
    const counts = countCommands(file);
    const losses: TypedLoss[] = [];
    const add = (code: LossCode, severity: LossSeverity, count: number, message: string): void => { losses.push(loss(code, severity, message, { count })); };
    const approx = listOf(counts, APPROX, false);
    if (approx.total) add(LossCode.MUS_COMMAND_APPROX, "approx", approx.total, `Sidplayer commands imported approximately: ${approx.text}. Vibrato depth and rate and the portamento speed are converted with assumed units; the filter becomes one filter table per note, in which a filter sweep (FS) is a constant cutoff change per frame that stops at the ends of the cutoff range instead of wrapping around.`);
    const lost = listOf(counts, new Set([...EXACT, ...APPROX, ...MARKERS]), true);
    if (lost.total) add(LossCode.MUS_COMMAND_DROPPED, "lost", lost.total, `Sidplayer commands not imported: ${lost.text}.`);
    const markers = listOf(counts, MARKERS, false);
    if (markers.total) add(LossCode.MUS_MARKERS_IGNORED, "info", markers.total, `Sidplayer commands without an effect on the sound: ${markers.text}.`);
    const anomalies = song.runs.flatMap((r) => r.anomalies);
    if (anomalies.length) add(LossCode.MUS_STRUCTURE_IGNORED, "lost", anomalies.length, `Sidplayer phrase and repeat commands that cannot be followed are ignored (${[...new Set(anomalies)].join("; ")}).`);
    if (moved) add(LossCode.MUS_TIMING_QUANTISED, "approx", moved, `${moved} note starts or ends are moved to the grid of ${gridQ} beats (largest move ${Math.round(maxErrorCells * gridQ * 60 / slowest * 1000)} ms).`);
    if (tempoMoved) add(LossCode.MUS_TEMPO_MOVED, "approx", tempoMoved, `${tempoMoved} tempo change(s) fall inside a bar; SIDWave tempo changes at section starts, so each takes effect at the next bar line.`);
    if (clampedTempo) add(LossCode.MUS_TEMPO_CLAMPED, "approx", 1, "The tempo of the song is outside the SIDWave tempo range and is limited to it.");
    if (octaveShifted) add(LossCode.MUS_PITCH_OCTAVE, "approx", octaveShifted, `${octaveShifted} notes are outside the SIDWave range and were moved by octaves.`);
    if (volumeChanged) add(LossCode.MUS_VOLUME_APPROX, "approx", volumeChanged, `${volumeChanged} notes change their volume or reach volume 0 while they sound; the volume is the master volume of the chip, SIDWave keeps the level that the note starts with.`);
    if (silent) add(LossCode.MUS_VOLUME_SILENT, "lost", silent, `${silent} notes start at volume 0 and are silent in the song; they are not imported.`);
    if (merged) add(LossCode.MUS_NOTES_MERGED, "lost", merged, `${merged} notes start in the same grid cell as the next note of their voice and are not imported.`);
    if (mergedInstruments) add(LossCode.MUS_INSTRUMENT_MERGED, "approx", mergedInstruments, `${mergedInstruments} notes use sound settings beyond the ${MAX_INSTRUMENTS} SIDWave instruments and play an instrument with the same waveform.`);
    for (const d of drops) add(LossCode.MUS_FEATURE_DROPPED, "lost", 1, `SIDWave did not accept the ${d === "vibrato" ? "vibratos" : "portamentos"} on this score; they are not imported.`);
    const initial = song.map[0]!;
    return {
      yaml, losses,
      report: {
        format: "mus", stereo: song.sids > 1, title, credits, voices: voiceReports,
        tempo: { initial: initial.tempo, bpm: Math.round(initial.bpm * 100) / 100, changes: song.map.length - 1, beatsPerSidwaveBeat: beatQ },
        gridBeats: gridQ, bars, quantisation: { notes: noteCount, moved, maxErrorMs: Math.round(maxErrorCells * gridQ * 60 / slowest * 1000) },
        commands: Object.fromEntries(Object.entries(counts).map(([k, n]) => [mnemonic(k), n]).sort((x, y) => String(x[0]).localeCompare(String(y[0])))), instruments: kept.length, losses: losses.map((l) => l.message),
      },
    };
  }
}
