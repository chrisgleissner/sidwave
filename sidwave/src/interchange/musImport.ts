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
import type { Loss } from "./loss.js";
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
export interface MusImportResult { yaml: string; losses: Loss[]; report: MusImportReport }

/** The Sidplayer counts time in jiffies of 1/60 s; a whole note lasts as many jiffies as the tempo value. */
const JIFFIES_PER_SECOND = 60;
const DEFAULT_TEMPO = 144;
const MAX_STEPS = 1_000_000;
const MAX_NOTES = 200_000;
const MAX_BARS = 4096;
const MAX_CELLS = 400_000;
const MAX_INSTRUMENTS = 63;
const MAX_CALL_DEPTH = 32;
const EPSILON = 1e-4;
const FILTER_TYPES = ["", "lowpass", "bandpass", "lowpass", "highpass", "lowpass+highpass", "bandpass+highpass", "all"];
const WAVE_PARTS: Array<[number, string]> = [[1, "tri"], [2, "saw"], [4, "pulse"]];
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

interface Local { adsr: [number, number, number, number]; wave: number; pw: number; ring: boolean; sync: boolean; route: boolean }
interface RawNote { s: number; e: number; midi: number; tie: boolean; legato: boolean; vibrato?: { depth: number; rate: number }; porta: number; local: Local }
interface Timed { j: number; order: number; kind: string; value: number }
interface VoiceRun { notes: RawNote[]; tempos: Array<{ j: number; tempo: number }>; volume: Timed[]; filter: Timed[]; end: number; anomalies: string[] }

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

/** Runs the command stream of one voice and returns its notes with their start and end in jiffies. */
function runVoice(ops: MusOp[], voiceOrder: number, initialTempo: number): VoiceRun {
  const run: VoiceRun = { notes: [], tempos: [], volume: [], filter: [], end: 0, anomalies: [] };
  let tempo = initialTempo, utility = 0, utilityVoice = 0, transposeBy = 0, time = 0;
  let vdp = 0, vrt = 0, porta = 0;
  const local: Local = { adsr: [0, 0, 15, 0], wave: 1, pw: 2048, ring: false, sync: false, route: false };
  const phrases = new Map<number, number>();
  const stack: Array<{ kind: "loop"; start: number; left: number } | { kind: "call"; ret: number }> = [];
  let steps = 0;
  const timed = (list: Timed[], kind: string, value: number): void => { list.push({ j: time, order: voiceOrder, kind, value }); };
  for (let pc = 0; pc < ops.length;) {
    if (++steps > MAX_STEPS) throw new MusError(`a voice runs more than ${MAX_STEPS} commands (a repeat or phrase call that does not end)`);
    const op = ops[pc++]!;
    if (op.op === "note") {
      const duration = lengthJiffies(op.length, tempo, utility, utilityVoice);
      if (op.midi !== undefined && duration > 0) {
        if (run.notes.length >= MAX_NOTES) throw new MusError(`a voice plays more than ${MAX_NOTES} notes`);
        run.notes.push({
          s: time, e: time + duration, midi: op.midi + transposeBy, tie: op.tie, legato: false, porta,
          ...(vdp > 0 && vrt > 0 ? { vibrato: { depth: clamp(vdp * 0.05, 0.03, 6), rate: clamp(JIFFIES_PER_SECOND / vrt, 0.2, 12) } } : {}), local: { ...local, adsr: [...local.adsr] },
        });
      }
      time += duration;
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
      case "fm": case "res": case "fc": timed(run.filter, op.name, v); break;
      case "tem": tempo = v; run.tempos.push({ j: time, tempo }); break;
      case "utl": utility = v; break;
      case "utv": utilityVoice = v; break;
      case "tps": transposeBy = v; break;
      case "vdp": vdp = v; break;
      case "vrt": vrt = v; break;
      case "por": porta = v; break;
      case "def": phrases.set(v, pc); break;
      case "cal": {
        const target = phrases.get(v);
        if (target === undefined) run.anomalies.push(`phrase ${v} is called before it is defined`);
        else if (stack.length >= MAX_CALL_DEPTH) run.anomalies.push("phrase calls are nested too deeply");
        else { stack.push({ kind: "call", ret: pc }); pc = target; }
        break;
      }
      case "end": {
        const top = stack[stack.length - 1];
        if (top?.kind === "call") { stack.pop(); pc = top.ret; }
        break;
      }
      case "hed": if (stack.length < MAX_CALL_DEPTH) stack.push({ kind: "loop", start: pc, left: Math.max(1, v) }); else run.anomalies.push("repeats are nested too deeply"); break;
      case "tal": {
        const top = stack[stack.length - 1];
        if (top?.kind !== "loop") { run.anomalies.push("a repeat tail has no head"); break; }
        if (--top.left > 0) pc = top.start; else stack.pop();
        break;
      }
      case "hlt": pc = ops.length; break;
      default: break;
    }
  }
  run.end = time;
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
  return run;
}

/** The first tempo command that a voice executes before its first note, else undefined. */
function leadingTempo(body: MusBody): number | undefined {
  for (const voice of body.voices) {
    for (const op of voice.ops) {
      if (op.op === "note") break;
      if (op.name === "tem") return op.value;
    }
  }
  return undefined;
}

interface Segment { sec: number; q: number; bpm: number }

function tempoMap(runs: VoiceRun[], fallback: number): Segment[] {
  const source = runs.find((r) => r.tempos.length)?.tempos ?? [];
  const list: Array<{ sec: number; tempo: number }> = [];
  if (!source.length || source[0]!.j > 0) list.push({ sec: 0, tempo: fallback });
  for (const t of source) {
    const sec = t.j / JIFFIES_PER_SECOND;
    if (list.length && list[list.length - 1]!.sec === sec) list[list.length - 1]!.tempo = t.tempo; else list.push({ sec, tempo: t.tempo });
  }
  const map: Segment[] = [];
  let q = 0;
  for (const [i, t] of list.entries()) {
    if (i > 0) { const p = map[i - 1]!; q = p.q + (t.sec - p.sec) * p.bpm / 60; }
    map.push({ sec: t.sec, q, bpm: 14400 / (t.tempo === 0 ? 256 : t.tempo) });
  }
  return map;
}

const segmentAt = (map: Segment[], sec: number): Segment => { let s = map[0]!; for (const c of map) { if (c.sec <= sec + 1e-9) s = c; else break; } return s; };
const secToQ = (map: Segment[], sec: number): number => { const s = segmentAt(map, sec); return s.q + (sec - s.sec) * s.bpm / 60; };
const qToSec = (map: Segment[], q: number): number => { let s = map[0]!; for (const c of map) { if (c.q <= q + 1e-9) s = c; else break; } return s.sec + (q - s.q) * 60 / s.bpm; };

/** Value of a time-ordered global command list (volume, filter) at a time, after applying every command up to it. */
function timeline(events: Timed[], initial: number, apply: (value: number, e: Timed) => number): (j: number) => number {
  const sorted = [...events].sort((a, b) => a.j - b.j || a.order - b.order);
  const times: number[] = [], values: number[] = [];
  let value = initial;
  for (const e of sorted) { value = apply(value, e); times.push(e.j); values.push(value); }
  return (j) => {
    let lo = 0, hi = times.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (times[mid]! <= j + 1e-9) lo = mid + 1; else hi = mid; }
    return lo === 0 ? initial : values[lo - 1]!;
  };
}

interface Song { runs: VoiceRun[]; sids: number; body: MusBody[]; defaultTempo: number; map: Segment[] }

function interpret(file: MusFile): Song {
  const defaultTempo = file.parts.map(leadingTempo).find((t) => t !== undefined) ?? DEFAULT_TEMPO;
  const runs: VoiceRun[] = [];
  for (const part of file.parts) for (const voice of part.voices) runs.push(runVoice(voice.ops, runs.length, defaultTempo === 0 ? 256 : defaultTempo));
  return { runs, sids: file.parts.length, body: file.parts, defaultTempo, map: tempoMap(runs, defaultTempo === 0 ? 256 : defaultTempo) };
}

/** The notes of a MUS or STR file with their times in seconds, as the file says them (no grid, no octave shift). Voice numbers count from 0. */
export function musNotes(bytes: Uint8Array): Array<{ time: number; end: number; pitch: number; voice: number }> {
  const song = interpret(parseMus(bytes));
  const notes: Array<{ time: number; end: number; pitch: number; voice: number }> = [];
  for (const [voice, run] of song.runs.entries()) for (const n of run.notes) notes.push({ time: n.s / JIFFIES_PER_SECOND, end: n.e / JIFFIES_PER_SECOND, pitch: n.midi, voice });
  return notes.sort((a, b) => a.time - b.time || a.voice - b.voice);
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
const EXACT = new Set(["atk", "dcy", "sus", "rls", "wav", "pw", "vol", "bmp", "tem", "utl", "utv", "tps", "def", "cal", "end", "hed", "tal", "hlt", "rng", "snc"]);
const APPROX = new Set(["vdp", "vrt", "por", "flt", "fm", "res", "fc"]);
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

interface InstrumentKey { a: number; d: number; s: number; r: number; w: number; pw: number; ring: boolean; sync: boolean; f: [number, number, number] | null }

function instrumentDef(k: InstrumentKey): Record<string, unknown> {
  const def: Record<string, unknown> = { waveform: waveName(k.w), adsr: [k.a, k.d, k.s, k.r], hard_restart: { frames: 0 } };
  if (k.w & 4) def.pulse_width = clamp(k.pw, 2, 4094);
  if (k.ring || k.sync) def.wavetable = [{ ...(k.ring ? { ring: true } : {}), ...(k.sync ? { sync: true } : {}) }];
  if (k.f) def.filtertable = [{ cutoff: clamp(k.f[2] << 3, 0, 2047), resonance: k.f[1], type: FILTER_TYPES[k.f[0]] }];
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
  let beatQ = 1;
  while (beatQ < 64 && Math.max(...bpms) / beatQ > SIDWAVE_TEMPO_RANGE.max) beatQ *= 2;
  const clampedTempo = Math.max(...bpms) / beatQ > SIDWAVE_TEMPO_RANGE.max || Math.min(...bpms) / beatQ < SIDWAVE_TEMPO_RANGE.min;

  const sq = (j: number): number => secToQ(song.map, j / JIFFIES_PER_SECOND);
  const points: number[] = [];
  for (const run of song.runs) for (const n of run.notes) points.push(sq(n.s), sq(n.e));
  // SIDWave patterns are at least 1/64 beat per cell, which only a very fast tempo (a long SIDWave beat) can undercut.
  // A cell that lasts less than a video frame is not played reliably either, so the grid is at least that coarse at the fastest tempo.
  let floorGrid = beatQ / 64;
  while (floorGrid < (0.9 * Math.max(...bpms)) / (60 * sidwaveFrameRate(mode))) floorGrid *= 2;
  const gridQ = options.grid ?? Math.max(chooseGrid(points, Math.max(...bpms), sidwaveFrameRate(mode)), floorGrid);
  if (!(gridQ >= 1 / 48 && gridQ <= 4 * beatQ) || Math.abs(4 * beatQ / gridQ - Math.round(4 * beatQ / gridQ)) > 1e-9) throw new MusError("grid must be between 1/48 and 4 beats and divide a bar of four beats into whole cells");
  const cellsPerBar = Math.round(4 * beatQ / gridQ);
  const endQ = Math.max(...song.runs.flatMap((r) => r.notes.map((n) => sq(n.e))));
  const bars = Math.max(1, Math.ceil(endQ / (4 * beatQ) - 1e-9));
  if (bars > MAX_BARS) throw new MusError(`the song has ${bars} bars; at most ${MAX_BARS} are imported`);
  const totalCells = bars * cellsPerBar;
  if (totalCells * voiceCount > MAX_CELLS) throw new MusError(`the song needs ${totalCells * voiceCount} cells on grid ${gridQ}; at most ${MAX_CELLS} are imported`);

  const barTempo = (b: number): number => {
    const bpm = segmentAt(song.map, qToSec(song.map, b * 4 * beatQ)).bpm / beatQ;
    return clamp(Math.round(bpm * 100) / 100, SIDWAVE_TEMPO_RANGE.min, SIDWAVE_TEMPO_RANGE.max);
  };
  const gridBars: GridBar[] = Array.from({ length: bars }, (_, b) => ({ cells: cellsPerBar, sig: "4/4", tempo: barTempo(b) }));
  let tempoMoved = 0;
  for (const seg of song.map.slice(1)) { const q = seg.q / (4 * beatQ); if (Math.abs(q - Math.round(q)) > 1e-6) tempoMoved++; }

  // Global state: the volume and the filter are shared by the three voices of a chip, so their commands are merged by time.
  const volumeAt = timeline(song.runs.flatMap((r) => r.volume), 15, (v, e) => (e.kind === "set" ? e.value : clamp(v + e.value, 0, 15)));
  const filterAt = ["fm", "res", "fc"].map((field) => timeline(song.runs.flatMap((r) => r.filter.filter((e) => e.kind === field)), 0, (_v, e) => e.value));

  const maxMidi = maxSidwaveMidi(mode);
  const fps = sidwaveFrameRate(mode);
  const keyOf = (n: RawNote, detail: number): string => {
    const f: [number, number, number] | null = n.local.route && detail < 2 && filterAt[0]!(n.s) > 0 ? [filterAt[0]!(n.s), filterAt[1]!(n.s), filterAt[2]!(n.s)] : null;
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
  const instruments: Record<string, Record<string, unknown>> = Object.fromEntries(kept.map((k) => [names.get(k)!, instrumentDef(JSON.parse(k) as InstrumentKey)]));
  let mergedInstruments = 0;
  for (const r of song.runs) for (const n of r.notes) if (!keptSet.has(keyOf(n, detail))) mergedInstruments++;

  // Cells.
  let moved = 0, maxErrorCells = 0, octaveShifted = 0, merged = 0;
  const voiceReports: MusVoiceReport[] = [];
  const voices: GridVoice[] = song.runs.map((run, index) => {
    const cells: GridCell[] = Array.from({ length: totalCells }, () => ({ kind: "rest" as const }));
    const report: MusVoiceReport = { id: index + 1, sid: Math.floor(index / 3) + 1, notes: 0, tied: 0, octaveShifted: 0, vibrato: 0, portamento: 0 };
    const placed = run.notes.map((n) => {
      const sCell = sq(n.s) / gridQ, eCell = sq(n.e) / gridQ;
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
      let pitch = n.midi;
      const original = pitch;
      while (pitch < 12) pitch += 12;
      while (pitch > maxMidi) pitch -= 12;
      if (pitch !== original) { octaveShifted++; report.octaveShifted++; }
      const adjacent = previous !== undefined && previous.e === s;
      const cell: GridCell = { kind: "note", pitch, level: Math.max(1, volumeAt(n.s)), inst: nameOf(n) };
      if (n.vibrato) { cell.vibrato = { depth: Math.round(n.vibrato.depth * 100) / 100, rate: Math.round(n.vibrato.rate * 100) / 100 }; report.vibrato++; }
      if (n.legato && adjacent) { cell.legato = true; report.tied++; }
      if (n.porta > 0 && adjacent && previous!.midi !== pitch) { cell.legato = true; cell.portaRate = n.porta; cell.portaFrom = previous!.midi; report.portamento++; }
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
      for (const v of voices) for (const c of v.cells) { if (drop === "vibrato") delete c.vibrato; else { delete c.portamento; delete c.legato; } }
      drops.push(drop);
    }
    try {
      yaml = buildGridScore({
        title, ...(author ? { author } : {}), mode, grid: gridQ / beatQ, bars: gridBars, voices, instruments, header, validate: options.validate !== false,
        ...(sids ? { sids } : {}),
      });
      break;
    } catch (error) {
      if (!(error instanceof GridScoreError) || drop === "portamento") throw error;
    }
  }
  return result(yaml, title, credits, drops);

  function result(yaml: string, title: string, credits: string[], drops: string[]): MusImportResult {
    const counts = countCommands(file);
    const losses: Loss[] = [];
    const add = (code: string, severity: Loss["severity"], count: number, message: string): void => { losses.push({ stage: "read", code, severity, count, message }); };
    const approx = listOf(counts, APPROX, false);
    if (approx.total) add("mus.command.approx", "approx", approx.total, `Sidplayer commands imported approximately: ${approx.text}. Vibrato depth and rate and the portamento speed are converted with assumed units; the filter becomes one static filter table per note.`);
    const lost = listOf(counts, new Set([...EXACT, ...APPROX, ...MARKERS]), true);
    if (lost.total) add("mus.command.dropped", "lost", lost.total, `Sidplayer commands not imported: ${lost.text}.`);
    const markers = listOf(counts, MARKERS, false);
    if (markers.total) add("mus.markers.ignored", "info", markers.total, `Sidplayer commands without an effect on the sound: ${markers.text}.`);
    const anomalies = song.runs.flatMap((r) => r.anomalies);
    if (anomalies.length) add("mus.structure.ignored", "lost", anomalies.length, `Sidplayer phrase and repeat commands that cannot be followed are ignored (${[...new Set(anomalies)].join("; ")}).`);
    if (moved) add("mus.timing.quantised", "approx", moved, `${moved} note starts or ends are moved to the grid of ${gridQ} beats (largest move ${Math.round(maxErrorCells * gridQ * 60 / Math.min(...bpms) * 1000)} ms).`);
    if (tempoMoved) add("mus.tempo.moved", "approx", tempoMoved, `${tempoMoved} tempo change(s) fall inside a bar; SIDWave tempo changes at section starts, so each takes effect at the next bar line.`);
    if (clampedTempo) add("mus.tempo.clamped", "approx", 1, "The tempo of the song is outside the SIDWave tempo range and is limited to it.");
    if (octaveShifted) add("mus.pitch.octave", "approx", octaveShifted, `${octaveShifted} notes are outside the SIDWave range and were moved by octaves.`);
    if (merged) add("mus.notes.merged", "lost", merged, `${merged} notes start in the same grid cell as the next note of their voice and are not imported.`);
    if (mergedInstruments) add("mus.instrument.merged", "approx", mergedInstruments, `${mergedInstruments} notes use sound settings beyond the ${MAX_INSTRUMENTS} SIDWave instruments and play an instrument with the same waveform.`);
    for (const d of drops) add("mus.feature.dropped", "lost", 1, `SIDWave did not accept the ${d === "vibrato" ? "vibratos" : "portamentos"} on this score; they are not imported.`);
    const initial = song.map[0]!;
    return {
      yaml, losses,
      report: {
        format: "mus", stereo: song.sids > 1, title, credits, voices: voiceReports,
        tempo: { initial: song.defaultTempo, bpm: Math.round(initial.bpm * 100) / 100, changes: song.map.length - 1, beatsPerSidwaveBeat: beatQ },
        gridBeats: gridQ, bars, quantisation: { notes: noteCount, moved, maxErrorMs: Math.round(maxErrorCells * gridQ * 60 / Math.min(...bpms) * 1000) },
        commands: Object.fromEntries(Object.entries(counts).map(([k, n]) => [mnemonic(k), n]).sort((x, y) => String(x[0]).localeCompare(String(y[0])))), instruments: kept.length, losses: losses.map((l) => l.message),
      },
    };
  }
}
