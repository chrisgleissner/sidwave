// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// GoatTracker import: GTS!, GTS2 and GTS3-GTS5 song files become a SIDWave 1.3 score plus a report. One import path:
// every version is first converted to the GTS5 model (goattracker.ts), as GoatTracker's own loader does.

import { midiToNoteName } from "../sidwave.js";
import { maxSidwaveMidi, sidwaveFrameRate } from "../sidwaveCompiler.js";
import { InterchangeInputError } from "./errors.js";
import { GT, GoatTrackerError, parseGoatTracker, patternLength, type GtInstrument, type GtSong } from "./goattracker.js";
import { IMPORT_DRUMS } from "./gm.js";
import { canonicalWaveform, type NoteChange, type ProgramLoss, type ProgramVibrato } from "./program/model.js";
import { GridScoreError } from "./gridScore.js";
import { trackerSongToScore, type TrackerOrderEntry, type TrackerRow, type TrackerTempo, type TrackerVoice } from "./trackerScore.js";

export interface GoatTrackerImportOptions {
  title?: string;
  /** Subsong, 1-based. Default 1. */
  song?: number;
  mode?: "PAL" | "NTSC";
  validate?: boolean;
  /** Longest import in pattern rows per channel. Default 100,000. */
  maxRows?: number;
  /**
   * The speed multiplier the song is played with (GoatTracker `-S`, player calls per video frame), 1 to 4. The song
   * file does not store it. Default 1. Above 1 the score gets `speed` and table times are kept in calls.
   */
  speed?: number;
  /** The hard-restart ADSR the song is played with (GoatTracker `-A`), as `$ADSR`. Default 0x0F00. */
  hardRestartAdsr?: number;
  /** Read instruments that look like the exported library drums as drum hits (default true). */
  drumHits?: boolean;
  /**
   * Pattern rows per beat the song was written with (1 to 32). The file does not store it. Default: the first of 4, 2, 8
   * and 1 on which every complete bar plays between 30 and 220 BPM.
   */
  rowsPerBeat?: number;
  /** The highest SIDWave version the score may declare (default 1.6). Below 1.6 the 1.6 forms fall back, with typed losses. */
  maxVersion?: "1.3" | "1.4" | "1.5" | "1.6";
}

export interface GoatTrackerImportReport {
  format: "goattracker";
  magic: string;
  family: GtSong["family"];
  conversions: string[];
  song: number;
  songs: number;
  rows: number;
  rowsPerBeat: number;
  bars: number;
  voices: Array<{ id: number; channel: number; notes: number; octaveShifted: number; retriggeredTonePortamento: number }>;
  instruments: Array<{ number: number; name: string; sidwave: string; notes: number; approximations: string[] }>;
  tempo: { initialTicksPerRow: number; changes: number; changesNotAtBarLine: number; funkTempo: number; perChannelTempo: number; ticksPerRowRange: [number, number]; clamped: number; singleDrift: number };
  loop: { channel: number; entry: number }[];
  commands: Record<string, number>;
  losses: string[];
  warnings: string[];
  /** How the order lists were written: shared sections on a timeline, per-voice tracks, or flattened below 1.6. */
  layout: string;
  /** The SIDWave version the score declares. */
  version: string;
  /** The losses of the score builder, with their kinds and field paths. */
  typedLosses: ProgramLoss[];
}
export interface GoatTrackerImportResult { yaml: string; report: GoatTrackerImportReport }

const CMD_NAMES = ["", "portamento up", "portamento down", "tone portamento", "vibrato", "set AD", "set SR", "set waveform", "set wavetable pointer", "set pulse pointer",
  "set filter pointer", "set filter control", "set filter cutoff", "master volume", "funk tempo", "tempo"];

const slug = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 16);
const signed7 = (v: number): number => (v < 0x40 ? v : v - 128);
const signed8 = (v: number): number => (v < 0x80 ? v : v - 256);
const wavePart = (wave: number): { name?: string; ring: boolean; sync: boolean; test: boolean; gate: boolean; lossy: boolean } => {
  const bits = wave & 0xf0;
  const names: Record<number, string> = { 0x10: "tri", 0x20: "saw", 0x40: "pulse", 0x30: "tri+saw", 0x50: "tri+pulse", 0x60: "saw+pulse", 0x70: "tri+saw+pulse" };
  const lossy = (bits & 0x80) !== 0 && (bits & 0x70) !== 0;
  const name = bits & 0x80 ? "noise" : names[bits];
  return { ...(name ? { name } : {}), ring: !!(wave & 4), sync: !!(wave & 2), test: !!(wave & 8), gate: !!(wave & 1), lossy };
};
const FILTER_TYPES: Record<number, string> = { 0x10: "lowpass", 0x20: "bandpass", 0x40: "highpass", 0x50: "lowpass+highpass", 0x60: "bandpass+highpass", 0x70: "all", 0x30: "bandpass" };

/** Imports a GoatTracker song file as SIDWave text. See doc/interchange.md for the mapping and losses. */
export function importGoatTracker(bytes: Uint8Array, options: GoatTrackerImportOptions = {}): GoatTrackerImportResult {
  const first = importWith(bytes, options, false);
  // A row length that changes after the start of a voice cannot be written for per-voice order lists or inside a shared
  // pattern. When the mean row length alone stays within 3 calls of the rows of the whole song, the song is imported with it.
  if (!first.report.typedLosses.some((loss) => loss.kind === "value" && /tempo/.test(loss.message))) return first;
  const single = importWith(bytes, options, true);
  return single.report.tempo.singleDrift <= 3 ? single : first;
}

function importWith(bytes: Uint8Array, options: GoatTrackerImportOptions, singleTempo: boolean): GoatTrackerImportResult {
  const song = parseGoatTracker(bytes);
  const mode = options.mode ?? "PAL";
  const speed = options.speed ?? 1;
  if (!Number.isInteger(speed) || speed < 1 || speed > 4) throw new RangeError("speed must be an integer from 1 to 4");
  const hrAdsr = options.hardRestartAdsr ?? 0x0f00;
  if (!Number.isInteger(hrAdsr) || hrAdsr < 0 || hrAdsr > 0xffff) throw new RangeError("hardRestartAdsr must be a 16-bit value");
  // Calls per second: GoatTracker counts its tempo in player calls, `speed` per video frame.
  const fps = sidwaveFrameRate(mode) * speed;
  const maxRows = options.maxRows ?? 100_000;
  const songNumber = options.song ?? 1;
  if (!Number.isInteger(songNumber) || songNumber < 1) throw new RangeError("song must be a positive integer");
  if (song.songs.length === 0) throw new GoatTrackerError("the file has no songs");
  if (songNumber > song.songs.length) throw new RangeError(`song ${songNumber} does not exist; the file has ${song.songs.length}`);
  const lists = song.songs[songNumber - 1]!;
  const warnings: string[] = [];
  const losses: string[] = [];
  const commands = new Map<string, number>();
  const count = (name: string, n = 1) => commands.set(name, (commands.get(name) ?? 0) + n);
  const allow16 = (options.maxVersion ?? "1.6") === "1.6";
  const loopEntries: number[] = [];

  // The order list of each channel: one unit per played pattern (a REPEAT entry gives several units), and the flat rows of
  // the first pass, which carry the tempo commands.
  interface Row { note: number; inst: number; cmd: number; data: number; trans: number }
  interface Unit { number: number; trans: number; start: number; length: number; endPos: number; entry: number; offset: number }
  const channels: Row[][] = [];
  const units: Unit[][] = [];
  const loops: GoatTrackerImportReport["loop"] = [];
  const loopUnits: number[] = [];
  for (let c = 0; c < GT.MAX_CHN; c++) {
    const list = lists[c]!;
    const rows: Row[] = [];
    const channelUnits: Unit[] = [];
    let trans = 0;
    let pos = 0;
    let loopEntry = -1;
    for (let guard = 0; guard < 100_000 && pos < list.length; guard++) {
      const entry = list[pos]!;
      if (entry === GT.LOOPSONG) { loopEntry = list[pos + 1] ?? 0; break; }
      if (entry >= GT.TRANSDOWN) { trans = entry - GT.TRANSUP; pos++; continue; }
      let repeat = 0;
      if (entry >= GT.REPEAT) { repeat = entry - GT.REPEAT; pos++; }
      const number = list[pos]!;
      if (number >= GT.MAX_PATT || number >= GT.REPEAT) throw new GoatTrackerError(`channel ${c + 1}: order list entry ${pos} is not a pattern (${number})`);
      const pattern = song.patterns[number];
      const length = patternLength(pattern);
      for (let play = 0; play <= repeat; play++) {
        if (length > 0) channelUnits.push({ number, trans, start: rows.length, length, endPos: pos, entry: pos, offset: 0 });
        for (let r = 0; r < length; r++) {
          rows.push(pattern ? { note: pattern[r * 4]!, inst: pattern[r * 4 + 1]!, cmd: pattern[r * 4 + 2]!, data: pattern[r * 4 + 3]!, trans }
            : { note: GT.REST, inst: 0, cmd: 0, data: 0, trans });
        }
        if (rows.length > maxRows) throw new GoatTrackerError(`the song has more than ${maxRows} rows in channel ${c + 1}`);
      }
      pos++;
    }
    if (loopEntry >= 0) loops.push({ channel: c + 1, entry: loopEntry });
    // The loop position is a position in the order list; the loop continues at the first pattern at or after it.
    const loopUnit = loopEntry > 0 ? channelUnits.findIndex((u) => u.endPos >= loopEntry) : 0;
    loopUnits.push(Math.max(0, loopUnit));
    channels.push(rows);
    units.push(channelUnits);
  }
  let totalRows = 0;
  for (const c of channels) totalRows = Math.max(totalRows, c.length);
  if (totalRows === 0) throw new GoatTrackerError("the song has no rows");

  // Tempo per row (ticks per row), global: the commands of all channels, read row by row.
  const stl = song.ltable[GT.STBL]!, str = song.rtable[GT.STBL]!;
  const last = song.instruments[GT.MAX_INSTR - 1]!;
  let ticks = last.ad >= 2 && !last.ptr[GT.WTBL] ? last.ad : 6;
  const initialTicks = ticks;
  const funk = { l: 9, r: 6 };
  let funkOn = false;
  let funkStart = 0;
  const rowTicks: number[] = [];
  let funkRows = 0, perChannel = 0;
  for (let r = 0; r < totalRows; r++) {
    for (let c = 0; c < GT.MAX_CHN; c++) {
      const row = channels[c]![r];
      if (!row) continue;
      if (row.cmd === GT.CMD_SETTEMPO) {
        const data = row.data;
        if (data >= 0x80) { perChannel++; count("tempo per channel"); continue; }
        if (data >= 3) { ticks = data; funkOn = false; } else if (data === 2) { ticks = 3; funkOn = false; } else { funkOn = true; funkStart = r; }
      } else if (row.cmd === GT.CMD_FUNKTEMPO) {
        if (row.data) { funk.l = stl[row.data - 1] ?? 9; funk.r = str[row.data - 1] ?? 6; }
        // A funk command restarts the alternation of its two row lengths.
        funkOn = true; funkStart = r;
      }
    }
    if (funkOn) funkRows++;
    rowTicks.push(funkOn ? ((r - funkStart) % 2 === 0 ? funk.l : funk.r) : ticks);
  }
  // Rows per beat so that every bar tempo is within 30..220 BPM.
  const bpmOf = (t: number, rpb: number): number => 60 * fps / (rpb * t);
  let minT = Infinity, maxT = 0;
  for (const t of rowTicks) { if (t < minT) minT = t; if (t > maxT) maxT = t; }
  // A bar plays at the mean row length of its rows, so a candidate fits when every bar mean is in range, even when
  // single rows of a bar are shorter (rows of 3 and 4 calls alternate at 200 BPM with 4 rows per beat).
  const barMeansFit = (candidate: number): boolean => {
    // A trailing partial bar holds the last rows only and does not decide the grid.
    for (let at = 0; at < rowTicks.length; at += 4 * candidate) {
      const bar = rowTicks.slice(at, at + 4 * candidate);
      if (bar.length < 4 * candidate && at > 0) break;
      const bpm = bpmOf(bar.reduce((sum, t) => sum + t, 0) / bar.length, candidate);
      if (bpm > 220 || bpm < 30) return false;
    }
    return true;
  };
  let rowsPerBeat = 4;
  if (options.rowsPerBeat !== undefined) {
    if (!Number.isInteger(options.rowsPerBeat) || options.rowsPerBeat < 1 || options.rowsPerBeat > 32) throw new RangeError("rowsPerBeat must be an integer from 1 to 32");
    rowsPerBeat = options.rowsPerBeat;
  } else {
    for (const candidate of [4, 2, 8, 1]) {
      if (barMeansFit(candidate)) { rowsPerBeat = candidate; break; }
    }
  }
  const barRows = 4 * rowsPerBeat;
  const barCount = Math.ceil(totalRows / barRows);
  const rowBeats = 1 / rowsPerBeat;
  // The bar length in rows that a pattern is cut into: 4 beats, or 3, 2 or 5 beats when only that divides the pattern.
  const barSize = (length: number): number => {
    for (const beats of [4, 3, 2, 5]) if (length % (beats * rowsPerBeat) === 0) return Math.min(length, beats * rowsPerBeat);
    return barRows;
  };
  // A pattern longer than a bar is written as one pattern per bar: SIDWave measures bars, and a per-voice order list has
  // no metre of its own. Each part is a unit of its own, played from the state that the part before it leaves.
  for (let c = 0; c < units.length; c++) {
    const before = units[c]!;
    const after: Unit[] = [];
    const first: number[] = [];
    for (const unit of before) {
      first.push(after.length);
      const size = barSize(unit.length);
      for (let from = 0; from < unit.length;) {
        // The last part may be up to 5 beats, so that a rest of less than 2 beats does not become a bar of its own.
        const rest = unit.length - from;
        const length = rest <= 5 * rowsPerBeat && rest > size ? rest : Math.min(size, rest);
        after.push({ ...unit, start: unit.start + from, length, offset: unit.offset + from });
        from += length;
      }
    }
    units[c] = after;
    loopUnits[c] = first[loopUnits[c]!] ?? 0;
  }
  // A regime is a stretch of rows whose lengths repeat with a period of 1 to 8 rows (a constant tempo, a funk tempo, or
  // the alternating lengths that a tracker writes with a tempo command on every row). It is the unit of the row clock.
  // A pattern is shared by order entries, so a regime has to start and end at pattern starts. Rows whose lengths change
  // inside a pattern play at the mean length of the pattern, as a repeating cycle of whole frame counts.
  interface Regime { ticks: number[]; start: number }
  const starts = new Set<number>();
  for (const channelUnits of units) for (const unit of channelUnits) starts.add(unit.start);
  const regimes: Regime[] = [];
  const changeRows: number[] = [];
  let smoothedRows = 0;
  let singleDrift = 0;
  const push = (regime: Regime, length: number): void => {
    // A stretch that continues the cycle of the stretch before it belongs to the same regime.
    const before = regimes[regimes.length - 1];
    let used = regime;
    if (before && before.ticks.join() === regime.ticks.join() && (regime.start - before.start) % before.ticks.length === 0) used = before;
    else if (regime.start > 0) changeRows.push(regime.start);
    for (let k = 0; k < length; k++) regimes.push(used);
  };
  if (singleTempo) {
    // One repeating row length for the whole song: the cycle that has the mean row length. Its running total may differ
    // from the rows of the song by `singleDrift` calls at most.
    const cycle = meanCycle(rowTicks.reduce((sum, t) => sum + t, 0) / totalRows);
    const regime: Regime = { ticks: cycle, start: 0 };
    let exact = 0, mean = 0;
    for (let r = 0; r < totalRows; r++) {
      regimes.push(regime);
      exact += rowTicks[r]!; mean += cycle[r % cycle.length]!;
      singleDrift = Math.max(singleDrift, Math.abs(exact - mean));
    }
  }
  for (let at = 0; !singleTempo && at < totalRows;) {
    let period = 1, length = 0;
    for (let p = 1; p <= MAX_CYCLE && at + p <= totalRows; p++) {
      let run = p;
      while (at + run < totalRows && rowTicks[at + run] === rowTicks[at + run - p]) run++;
      if (run > length) { period = p; length = run; }
    }
    let end = at + length;
    while (end < totalRows && end > at && !starts.has(end)) end--;
    if (end > at || at + length >= totalRows) {
      if (end <= at) end = at + length;
      push({ ticks: rowTicks.slice(at, at + period), start: at }, end - at);
      at = end;
      continue;
    }
    // The lengths change inside a pattern: the mean length of the rows up to the next pattern start, as a cycle.
    let stop = at + 1;
    while (stop < totalRows && !starts.has(stop)) stop++;
    const mean = rowTicks.slice(at, stop).reduce((sum, t) => sum + t, 0) / (stop - at);
    push({ ticks: stop - at <= MAX_CYCLE ? rowTicks.slice(at, stop) : meanCycle(mean), start: at }, stop - at);
    smoothedRows += stop - at;
    at = stop;
  }
  if (singleTempo) losses.push(`The row lengths of the song vary by up to ${singleDrift} calls around their mean; SIDWave keeps one tempo for per-voice order lists, so the song plays at the mean row length.`);
  else if (smoothedRows) losses.push(`${smoothedRows} rows have a row length that changes inside a pattern; SIDWave keeps the tempo of a pattern, so the pattern repeats its row lengths from its first row.`);
  const tempoChanges = changeRows.length;
  if (perChannel) losses.push(`${perChannel} per-channel tempo commands (values 0x80 and above) are not imported; all channels follow the global tempo.`);

  const framesCycle = (cycle: number[]): number[] => {
    // A row of t calls lasts t / speed video frames. When that is no whole number the frame counts alternate.
    if (speed === 1) return cycle.slice();
    const sum = cycle.reduce((a, b) => a + b, 0);
    const copies = speed / gcd(sum, speed);
    if (cycle.length * copies > MAX_CYCLE) return meanCycle(sum / cycle.length / speed);
    const out: number[] = [];
    let calls = 0;
    for (let i = 0; i < cycle.length * copies; i++) {
      const before = calls;
      calls += cycle[i % cycle.length]!;
      out.push(Math.max(1, Math.floor(calls / speed) - Math.floor(before / speed)));
    }
    return out;
  };
  // SIDWave plays 30 to 220 BPM; a row length outside that range is limited to it.
  const videoFps = fps / speed;
  const lowFrames = Math.ceil((60 * videoFps * rowBeats) / 220 - 1e-9), highFrames = Math.floor((60 * videoFps * rowBeats) / 30 + 1e-9);
  const clampedRegimes = new Set<Regime>();
  const tempoAt = (r: number): TrackerTempo => {
    const info = regimes[r]!;
    const raw = framesCycle(info.ticks);
    const cycle = raw.map((frames) => clampTo(frames, lowFrames, highFrames));
    if (cycle.some((frames, k) => frames !== raw[k])) clampedRegimes.add(info);
    
    const phase = (r - info.start) % cycle.length;
    return { framesPerRow: [...cycle.slice(phase), ...cycle.slice(0, phase)], rowBeats };
  };

  // Walk each channel's units. A pattern becomes one TrackerRow list per distinct state that the rows depend on (the
  // instrument carried in, whether a note is sounding, the pitch to glide from, the tempo changes inside the pattern,
  // the transposition when a note would leave the playable range); channels share the variants.
  const outerCommands = commands, outerLosses = losses;
  // A per-note vibrato gives the instrument a compiled variant for each depth and rate, and every variant carries its own
  // copy of the wavetable. A song whose variants exceed the 255 wavetable steps of the compiler is imported again without them.
  const attempt = (noteVibrato: boolean, setAdsr: boolean): GoatTrackerImportResult => {
  const commands = new Map(outerCommands);
  const losses = [...outerLosses];
  const count = (name: string, n = 1) => commands.set(name, (commands.get(name) ?? 0) + n);
  const usedInstr = new Map<number, number>();
  const pitchRange = new Map<number, { low: number; high: number }>();
  const instrumentNames = new Map<number, string>();
  const drumOwners = new Map<string, number>();
  const maxMidi = maxSidwaveMidi(mode);
  const patterns: Record<string, TrackerRow[]> = {};
  const variants = new Map<string, Variant>();
  const variantCount = new Map<string, number>();
  const events = new Map<string, number>();
  const bump = (key: string, n = 1): void => { events.set(key, (events.get(key) ?? 0) + n); };
  const voiceReports: GoatTrackerImportReport["voices"] = [];
  const trackerVoices: TrackerVoice[] = [];
  for (let c = 0; c < GT.MAX_CHN; c++) {
    let state: ChannelState = { inst: 1, sounding: false, lastPitch: undefined, slide: false, vibrato: false };
    let notes = 0, shifted = 0, toneporta = 0;
    const order: TrackerOrderEntry[] = [];
    const channelUnits = units[c]!;
    channelUnits.forEach((unit, index) => {
      const whole = song.patterns[unit.number];
      const pattern = whole && unit.offset > 0 || whole && unit.length * 4 < whole.length ? whole.subarray(unit.offset * 4, (unit.offset + unit.length) * 4) : whole;
      const dep = dependencies(pattern, unit.length);
      const changes: string[] = [];
      for (let k = 1; k < unit.length; k++) {
        if (regimes[unit.start + k] !== regimes[unit.start + k - 1]) changes.push(`${k}:${regimes[unit.start + k]!.ticks.join(",")}:${(unit.start + k - regimes[unit.start + k]!.start) % regimes[unit.start + k]!.ticks.length}`);
        const row = channels[c]![unit.start + k]!;
        if ((row.cmd === GT.CMD_PORTAUP || row.cmd === GT.CMD_PORTADOWN) && row.note >= GT.FIRSTNOTE && row.note <= GT.LASTNOTE) changes.push(`${k}:ticks${rowTicks[unit.start + k]}`);
      }
      const first = channels[c]![unit.start]!;
      if ((first.cmd === GT.CMD_PORTAUP || first.cmd === GT.CMD_PORTADOWN) && first.note >= GT.FIRSTNOTE && first.note <= GT.LASTNOTE) changes.push(`0:ticks${rowTicks[unit.start]}`);
      const lowest = Math.min(...Array.from({ length: unit.length }, (_, k) => noteOf(pattern, k)).filter((n) => n >= GT.FIRSTNOTE && n <= GT.LASTNOTE), Infinity);
      const highest = Math.max(...Array.from({ length: unit.length }, (_, k) => noteOf(pattern, k)).filter((n) => n >= GT.FIRSTNOTE && n <= GT.LASTNOTE), -Infinity);
      const outside = lowest !== Infinity && (lowest - GT.FIRSTNOTE + 12 + unit.trans < 12 || highest - GT.FIRSTNOTE + 12 + unit.trans > maxMidi);
      const bake = outside || (dep.pitch && state.lastPitch !== undefined);
      const key = [unit.number, unit.offset, dep.inst ? state.inst : "", dep.sounding ? `${state.sounding ? 1 : 0}${state.slide ? "s" : ""}${state.vibrato ? "v" : ""}` : "", dep.pitch ? state.lastPitch ?? "" : "",
        bake ? unit.trans : "", changes.join(";")].join("|");
      let variant = variants.get(key);
      if (!variant) {
        const built = buildRows({ song, pattern, length: unit.length, trans: bake ? unit.trans : 0, bake, maxMidi, state, fps, speed, allow16, noteVibrato, setAdsr, names: instrumentNames,
          tempoOf: (k) => (k > 0 && regimes[unit.start + k] !== regimes[unit.start + k - 1] ? tempoAt(unit.start + k) : undefined),
          ticksOf: (k) => rowTicks[unit.start + k]! });
        const n = (variantCount.get(`${unit.number}:${unit.offset}`) ?? 0) + 1;
        variantCount.set(`${unit.number}:${unit.offset}`, n);
        const name = `p${unit.number.toString(16).padStart(2, "0")}${unit.offset ? `_b${unit.offset / barRows}` : ""}${n > 1 ? `_${n}` : ""}`;
        variant = { name, baked: bake, ...built };
        variants.set(key, variant);
        patterns[name] = variant.rows;
      }
      state = variant.end;
      for (const [name, n] of variant.events) bump(name, n);
      for (const note of variant.notes) {
        const raw = note.p0 + unit.trans;
        let pitch = raw;
        while (pitch < 12) pitch += 12;
        while (pitch > maxMidi) pitch -= 12;
        if (pitch !== raw) shifted++;
        usedInstr.set(note.inst, (usedInstr.get(note.inst) ?? 0) + 1);
        const range = pitchRange.get(note.inst) ?? { low: pitch, high: pitch };
        range.low = Math.min(range.low, pitch); range.high = Math.max(range.high, pitch);
        pitchRange.set(note.inst, range);
      }
      notes += variant.notes.length;
      toneporta += variant.retriggered;
      // The plays of one REPEAT entry in the same state merge into one entry (entries of the order list stay apart, so voices keep their common structure); a tempo change starts an entry of its own.
      const tempo = unit.start > 0 && regimes[unit.start] !== regimes[unit.start - 1] ? tempoAt(unit.start) : undefined;
      const transpose = variant.baked ? 0 : unit.trans;
      const previous = order[order.length - 1];
      if (previous && !tempo && index !== loopUnits[c] && channelUnits[index - 1]!.entry === unit.entry && previous.pattern === variant.name && previous.transpose === transpose) previous.repeat++;
      else order.push({ pattern: variant.name, transpose, repeat: 1, ...(tempo ? { tempo } : {}) });
      if (index === loopUnits[c]) loopEntries[c] = order.length - 1;
    });
    if (!channelUnits.length) {
      patterns.rest = Array.from({ length: barRows }, () => ({ kind: "rest" as const }));
      order.push({ pattern: "rest", transpose: 0, repeat: 1 });
    }
    trackerVoices.push({ name: `Channel ${c + 1}`, order, loopTo: loopEntries[c] ?? 0 });
    voiceReports.push({ id: c + 1, channel: c + 1, notes, octaveShifted: shifted, retriggeredTonePortamento: toneporta });
  }
  // Drum hits: an instrument with a drum's name and the drum signature that is played at one pitch only.
  if (options.drumHits !== false) {
    for (const [number, range] of pitchRange) {
      if (range.low !== range.high) continue;
      const written = instrumentName(song, number, instrumentNames);
      const drum = drumInstrument(song, number, drumOwners, instrumentNames);
      if (!drum) continue;
      for (const rows of Object.values(patterns)) for (const row of rows) {
        if (row.kind === "note" && row.inst === written) { delete row.inst; row.drum = drum.letter; row.drumInst = drum.lib; }
      }
    }
  }
  const lengths = channels.map((ch) => ch.length);
  const shiftedTotal = voiceReports.reduce((n, v) => n + v.octaveShifted, 0);
  if (shiftedTotal) losses.push(`${shiftedTotal} notes are outside the SIDWave range and were moved by octaves.`);
  const porta = voiceReports.reduce((n, v) => n + v.retriggeredTonePortamento, 0);
  if (porta) losses.push(`${porta} tone portamento notes follow no sounding note and are played as new notes (no glide).`);
  const handled = new Set(["tempo", "funk tempo", "tempo per channel"]);
  for (const [name, n] of events) {
    if (name.startsWith("cmd:")) {
      const command = name.slice(4);
      count(command, n);
      continue;
    }
    if (name.startsWith("loss:")) losses.push(name.slice(5).replace("{n}", String(n)));
  }
  for (const [name, n] of commands) {
    if (handled.has(name)) continue;
    if (UNIMPORTED.has(name)) losses.push(`Pattern command "${name}" (${n} uses) is not imported.`);
  }

  // Instrument definitions.
  const defs: Record<string, Record<string, unknown>> = {};
  const instReports: GoatTrackerImportReport["instruments"] = [];
  for (const [number, uses] of [...usedInstr].sort((a, b) => a[0] - b[0])) {
    const converted = convertInstrument(song, number, { fps, speed, hrAdsr, allow16 }, pitchRange.get(number)!, maxMidi);
    const name = instrumentNames.get(number)!;
    defs[name] = converted.def;
    instReports.push({ number, name: song.instruments[number]!.name, sidwave: name, notes: uses, approximations: converted.notes });
    for (const note of converted.notes) losses.push(`Instrument ${number}: ${note}`);
  }
  if (instReports.length > 63) throw new GoatTrackerError(`the song uses ${instReports.length} instruments; SIDWave allows 63`);

  const title = options.title ?? (song.name || "Imported GoatTracker song");
  const tempoStart = tempoAt(0);
  const built = trackerSongToScore({ tempo: tempoStart, ...(speed > 1 ? { speed } : {}), voices: trackerVoices, patterns }, {
    title, ...(song.author ? { author: song.author } : {}), mode, instrumentDefs: { defs, version: allow16 ? "1.6" : "1.3" }, ...(options.maxVersion ? { maxVersion: options.maxVersion } : {}),
    header: [`Imported from a ${song.family} song file (${song.magic}) by SIDWave.`, `One pattern row is ${rowsPerBeat === 1 ? "one beat" : `1/${rowsPerBeat} of a beat`}; see the import report for what was approximated or dropped.`,
      ...(song.copyright ? [`Copyright text of the source: ${song.copyright.replace(/[\r\n]/g, " ")}`] : [])],
    validate: options.validate !== false,
  });
  for (const loss of built.losses) losses.push(loss.message);
  if (clampedRegimes.size) losses.push(`${clampedRegimes.size} stretch(es) of the song have a row length outside the SIDWave tempo range of 30 to 220 BPM and are limited to it.`);
  const yaml = built.yaml;
  if (new Set(lengths).size > 1) warnings.push(`The channels have ${lengths.join(", ")} rows in their first pass; each channel loops on its own.`);
  return {
    yaml,
    report: {
      format: "goattracker", magic: song.magic, family: song.family, conversions: song.conversions, song: songNumber, songs: song.songs.length,
      rows: totalRows, rowsPerBeat, bars: barCount, voices: voiceReports, instruments: instReports,
      tempo: { initialTicksPerRow: initialTicks, changes: tempoChanges, changesNotAtBarLine: changeRows.filter((r) => r % barRows !== 0).length, funkTempo: funkRows, perChannelTempo: perChannel, ticksPerRowRange: [minT, maxT], clamped: clampedRegimes.size, singleDrift },
      loop: loops, commands: Object.fromEntries(commands), losses: [...new Set(losses)], warnings,
      layout: built.layout, version: built.version, typedLosses: built.losses,
    },
  };
  };
  const tooMany = (error: unknown): boolean => error instanceof GridScoreError && /exceeds 255 steps/.test(error.message);
  try { return attempt(true, true); } catch (error) {
    if (!tooMany(error)) throw error;
  }
  try {
    const result = attempt(true, false);
    result.report.losses.push("The AD and SR commands (5xx, 6xx) are not imported: each distinct envelope is a compiled variant of the instrument with its own copy of the wavetable, and together they would exceed the 255 wavetable steps that SIDWave allows.");
    return result;
  } catch (error) {
    if (!tooMany(error)) throw error;
  }
  const result = attempt(false, false);
  result.report.losses.push("The AD, SR and vibrato commands (4xy, 5xx, 6xx) are not imported: the compiled variants of the instruments would exceed the 255 wavetable steps that SIDWave allows.");
  return result;
}


/** The commands that the import reads but cannot place: they name positions in the tables of an instrument. */
const UNIMPORTED = new Set(["set wavetable pointer", "set pulse pointer", "set filter pointer"]);
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
/** The longest frame grid that SIDWave accepts (tempo.frames). */
const MAX_CYCLE = 16;
/** A repeating cycle of whole numbers, at most MAX_CYCLE long, that averages `mean`: the differences of a running total. */
function meanCycle(mean: number): number[] {
  let best = 1, bestError = Infinity;
  for (let p = 1; p <= MAX_CYCLE; p++) { const error = Math.abs(Math.round(mean * p) / p - mean); if (error < bestError - 1e-9) { best = p; bestError = error; } }
  const total = Math.round(mean * best);
  return Array.from({ length: best }, (_, k) => Math.max(1, Math.floor(((k + 1) * total) / best) - Math.floor((k * total) / best)));
}
const noteOf = (pattern: Uint8Array | undefined, k: number): number => (pattern ? pattern[k * 4]! : GT.REST);
const clampTo = (value: number, low: number, high: number): number => Math.max(low, Math.min(high, value));
const round2 = (value: number): number => Math.round(value * 100) / 100;
/** The SID frequency register of a MIDI note at the PAL clock. */
const pitchFreq = (midi: number): number => Math.round(440 * 2 ** ((midi - 69) / 12) * 16777216 / 985248);

/** What a channel carries from one pattern into the next. */
interface ChannelState {
  inst: number;
  sounding: boolean;
  /** Pitch of the last note (after octave folding), the start of a tone portamento. */
  lastPitch: number | undefined;
  /** A slide or vibrato from a command on the previous row is running; the next row without such a command stops it. */
  slide: boolean;
  vibrato: boolean;
}
interface Variant {
  name: string;
  /** The transposition is part of the written pitches. */
  baked: boolean;
  rows: TrackerRow[];
  end: ChannelState;
  notes: Array<{ p0: number; inst: number }>;
  retriggered: number;
  events: Map<string, number>;
}

/**
 * Which parts of the incoming state the rows of a pattern depend on: the instrument carried in (a note before the first
 * instrument number), a sounding note (a rest or key-on before the first note), and the pitch to glide from (a tone
 * portamento on the first note).
 */
function dependencies(pattern: Uint8Array | undefined, length: number): { inst: boolean; sounding: boolean; pitch: boolean } {
  let inst = false, sounding = false, pitch = false;
  for (let k = 0; k < length; k++) {
    const note = noteOf(pattern, k), number = pattern ? pattern[k * 4 + 1]! : 0, cmd = pattern ? pattern[k * 4 + 2]! : 0;
    const isNote = note >= GT.FIRSTNOTE && note <= GT.LASTNOTE;
    if (number) break;
    if (isNote || cmd) { inst = true; break; }
  }
  for (let k = 0; k < length; k++) {
    const note = noteOf(pattern, k);
    if ((note >= GT.FIRSTNOTE && note <= GT.LASTNOTE) || note === GT.KEYOFF) break;
    if (note === GT.REST || note === GT.KEYON) { sounding = true; break; }
  }
  for (let k = 0; k < length; k++) {
    const note = noteOf(pattern, k);
    if (note >= GT.FIRSTNOTE && note <= GT.LASTNOTE) { pitch = (pattern ? pattern[k * 4 + 2]! : 0) === GT.CMD_TONEPORTA; break; }
  }
  return { inst, sounding, pitch };
}

/** True when the wavetable of an instrument has a step that sets the pitch (an offset other than 0 or an absolute note). */
function hasPitchSteps(song: GtSong, number: number): boolean {
  const pointer = song.instruments[number]?.ptr[GT.WTBL] ?? 0;
  if (!pointer) return false;
  const left = song.ltable[GT.WTBL]!, right = song.rtable[GT.WTBL]!;
  for (let k = pointer - 1; k < GT.MAX_TABLELEN && left[k] !== 0xff; k++) {
    if (left[k]! >= 0x10 && left[k]! < 0xf0 && right[k] !== 0x80 && right[k] !== 0) return true;
  }
  return false;
}

/** The vibrato that a speed-table entry describes: the swing and its rate, in register units or in semitones. */
function speedTableVibrato(song: GtSong, pointer: number, fps: number): { absolute: boolean; depthRegister: number; quarterCalls: number; semitones: number; rateHz: number } | undefined {
  if (!pointer) return undefined;
  const cmp = song.ltable[GT.STBL]![pointer - 1]!, step = song.rtable[GT.STBL]![pointer - 1]!;
  const half = (cmp & 0x7f) / 2 + 1;
  const absolute = cmp < 0x80;
  const semitones = absolute ? step * half / semitonesPerRegister() : half / 2 ** step;
  if (!(semitones > 0.01 && step > 0)) return undefined;
  return { absolute, depthRegister: Math.max(1, Math.round(step * half)), quarterCalls: Math.max(1, Math.round(half)), semitones, rateHz: fps / (4 * half) };
}
const toProgramVibrato = (v: NonNullable<ReturnType<typeof speedTableVibrato>>): ProgramVibrato => (v.absolute
  ? { kind: "register", depth: v.depthRegister, quarterCalls: v.quarterCalls, delayCalls: 0 }
  : { kind: "semitone", depth: clampTo(round2(v.semitones), 0.03, 6), rateHz: clampTo(round2(v.rateHz), 0.2, 12), delayCalls: 0 });

/** The register units per player call of a speed-table entry (portamento up, down and tone portamento). */
function tableSpeed(song: GtSong, pointer: number, pitch: number | undefined): number {
  if (!pointer) return 0;
  const left = song.ltable[GT.STBL]![pointer - 1]!, right = song.rtable[GT.STBL]![pointer - 1]!;
  const speed = (left << 8) | right;
  if (speed < 0x8000) return speed;
  const base = pitch ?? 60;
  return (pitchFreq(base + 1) - pitchFreq(base)) >> right;
}

interface BuildContext {
  song: GtSong;
  pattern: Uint8Array | undefined;
  length: number;
  trans: number;
  bake: boolean;
  maxMidi: number;
  state: ChannelState;
  fps: number;
  speed: number;
  allow16: boolean;
  /** Write a vibrato command on a note row as a per-note vibrato. */
  noteVibrato: boolean;
  /** Write the AD and SR commands as envelope changes. */
  setAdsr: boolean;
  names: Map<number, string>;
  /** The tempo that starts at row k when it differs from the row before. */
  tempoOf(k: number): TrackerTempo | undefined;
  ticksOf(k: number): number;
}

/**
 * The rows of one pattern played from `state`. A row with a note is a note cell (a tone portamento is a legato note, a
 * vibrato or slide command a per-note vibrato or bend). A rest or key-on row after a sounding note is a tie, and a
 * command on it is a mid-note change (`set`). GoatTracker runs a command for the length of one row, so the row after it
 * stops the slide or restores the instrument's vibrato. A command on a note row that changes a register at the note's
 * first call has no SIDWave form (a `set` needs a tie), so it applies on the next row when that is a tie.
 */
function buildRows(ctx: BuildContext): Omit<Variant, "name" | "baked"> {
  const { song, pattern } = ctx;
  const st: ChannelState = { ...ctx.state };
  const rows: TrackerRow[] = [];
  const notes: Variant["notes"] = [];
  const events = new Map<string, number>();
  const ev = (key: string, n = 1): void => { events.set(key, (events.get(key) ?? 0) + n); };
  let retriggered = 0;
  let ad = song.instruments[st.inst]?.ad ?? 0, sr = song.instruments[st.inst]?.sr ?? 0;
  let pending: NoteChange | undefined;
  const instrumentVibrato = (): ProgramVibrato | false => {
    const v = speedTableVibrato(song, song.instruments[st.inst]?.ptr[GT.STBL] ?? 0, ctx.fps);
    return v ? toProgramVibrato(v) : false;
  };
  /** The register change of a command that sets chip state (5, 6, 7, B, C, D). */
  const registerChange = (cmd: number, data: number): NoteChange | undefined => {
    switch (cmd) {
      case GT.CMD_SETAD: ad = data; return ctx.setAdsr ? { call: 0, adsr: [ad >> 4, ad & 15, sr >> 4, sr & 15] } : undefined;
      case GT.CMD_SETSR: sr = data; return ctx.setAdsr ? { call: 0, adsr: [ad >> 4, ad & 15, sr >> 4, sr & 15] } : undefined;
      case GT.CMD_SETWAVE:
        if (data & 0x0e) ev("loss:The ring, sync and test bits of the waveform command (7xx, {n} uses) are not imported; the waveform and gate are.");
        return { call: 0, wave: canonicalWaveform(data & 0xf0), gate: (data & 1) !== 0 };
      case GT.CMD_SETFILTERCTRL: return { call: 0, filter: { resonance: data >> 4, route: data & 7 } };
      case GT.CMD_SETFILTERCUTOFF: return { call: 0, filter: { cutoff: data << 3 } };
      case GT.CMD_SETMASTERVOL: return data < 0x10 ? { call: 0, volume: data } : undefined;
      default: return undefined;
    }
  };
  for (let k = 0; k < ctx.length; k++) {
    const note = noteOf(pattern, k);
    const number = pattern ? pattern[k * 4 + 1]! : 0, cmd = pattern ? pattern[k * 4 + 2]! : 0, data = pattern ? pattern[k * 4 + 3]! : 0;
    if (number) {
      if (number >= GT.MAX_INSTR) throw new GoatTrackerError(`pattern row ${k}: instrument ${number} is above the limit of ${GT.MAX_INSTR - 1}`);
      st.inst = number;
    }
    if (cmd) ev(`cmd:${CMD_NAMES[cmd] ?? `command ${cmd}`}`);
    const tempo = ctx.tempoOf(k);
    const row: TrackerRow = { kind: "rest" };
    const dropPending = (): void => { if (pending) { ev("loss:{n} command(s) on a note row (AD, SR, waveform, filter or volume) cannot apply at the first call of the note; they are dropped because no tie follows.", 1); pending = undefined; } };
    if (note >= GT.FIRSTNOTE && note <= GT.LASTNOTE) {
      dropPending();
      const p0 = note - GT.FIRSTNOTE + 12;
      let pitch = p0;
      if (ctx.bake) {
        pitch = p0 + ctx.trans;
        while (pitch < 12) pitch += 12;
        while (pitch > ctx.maxMidi) pitch -= 12;
      }
      // A glide of at least two calls is a legato note with a portamento. An instant change (speed 0 or a short glide)
      // stays a new note: the compiled legato note and the GoatTracker tone portamento differ on the first frames.
      const portaSpeed = cmd === GT.CMD_TONEPORTA ? tableSpeed(song, data, st.lastPitch) : 0;
      const glideCalls = portaSpeed > 0 && st.lastPitch !== undefined ? clampTo(Math.ceil(Math.abs(pitchFreq(pitch) - pitchFreq(st.lastPitch)) / portaSpeed), 1, 255 * ctx.speed) : 0;
      const glide = cmd === GT.CMD_TONEPORTA && st.sounding && glideCalls >= 2 && !hasPitchSteps(song, st.inst);
      if (cmd === GT.CMD_TONEPORTA && !glide) retriggered++;
      Object.assign(row, { kind: "note", pitch, level: 15, inst: instrumentName(song, st.inst, ctx.names) });
      notes.push({ p0, inst: st.inst });
      st.vibrato = false;
      st.slide = false;
      if (glide) {
        row.legato = true;
        row.portamento = glideCalls;
      } else { ad = song.instruments[st.inst]!.ad; sr = song.instruments[st.inst]!.sr; }
      if (cmd === GT.CMD_VIBRATO) {
        const v = ctx.noteVibrato ? speedTableVibrato(song, data, ctx.fps) : undefined;
        if (v) {
          row.vibrato = { depth: clampTo(round2(v.semitones), 0.03, 6), rate: clampTo(round2(v.rateHz), 0.2, 12) };
          st.vibrato = true;
        }
      } else if (cmd === GT.CMD_PORTAUP || cmd === GT.CMD_PORTADOWN) {
        const per = tableSpeed(song, data, pitch) * (cmd === GT.CMD_PORTAUP ? 1 : -1);
        // The bend has to end inside the note, which loses its last calls to the hard restart before the next note.
        let held = ctx.ticksOf(k);
        for (let j = k + 1; j < ctx.length && (noteOf(pattern, j) === GT.REST || noteOf(pattern, j) === GT.KEYON); j++) held += ctx.ticksOf(j);
        const calls = Math.max(1, Math.min(ctx.ticksOf(k), held - 3));
        const target = pitchFreq(pitch) + per * calls;
        if (per !== 0 && target > 0 && hasPitchSteps(song, st.inst)) {
          ev("loss:The portamento commands (1xx, 2xx, {n} uses) on a note of an instrument whose wavetable changes the pitch are not imported; SIDWave does not combine a bend with wavetable pitch steps.");
        } else if (per !== 0 && target > 0) {
          // A bend moves by whole semitones; a slide that is shorter than half a semitone is left out.
          const to = Math.round(12 * Math.log2(target / pitchFreq(pitch)));
          if (to !== 0) row.bend = { to, frames: calls };
          ev("loss:The portamento commands (1xx, 2xx, {n} uses) on a note row are written as a bend of whole semitones over the row, or left out when shorter than half a semitone.");
        }
      } else if ((cmd >= GT.CMD_SETAD && cmd <= GT.CMD_SETWAVE) || (cmd >= GT.CMD_SETFILTERCTRL && cmd <= GT.CMD_SETMASTERVOL)) {
        pending = registerChange(cmd, data);
      }
      st.sounding = true;
      st.lastPitch = pitch;
    } else if (note === GT.KEYOFF) {
      dropPending();
      st.sounding = false; st.slide = false; st.vibrato = false;
    } else if ((note === GT.REST || note === GT.KEYON) && st.sounding) {
      row.kind = "tie";
      const change: NoteChange = { call: 0 };
      if (pending) { Object.assign(change, pending); pending = undefined; ev("loss:{n} command(s) on a note row (AD, SR, waveform, filter or volume) cannot apply at the first call of the note; they apply from the next row."); }
      const slides = cmd === GT.CMD_PORTAUP || cmd === GT.CMD_PORTADOWN;
      const own = registerChange(cmd, data);
      if (own) Object.assign(change, own);
      if (slides) {
        const per = tableSpeed(song, data, st.lastPitch) * (cmd === GT.CMD_PORTAUP ? 1 : -1);
        change.slide = per === 0 ? false : { kind: "register", add: per, wrap: false };
      } else if (st.slide) change.slide = false;
      if (cmd === GT.CMD_VIBRATO && ctx.noteVibrato) {
        const v = speedTableVibrato(song, data, ctx.fps);
        change.vibrato = v ? toProgramVibrato(v) : false;
      } else if (st.vibrato) change.vibrato = instrumentVibrato();
      st.slide = slides && change.slide !== false;
      st.vibrato = cmd === GT.CMD_VIBRATO && change.vibrato !== false;
      if (Object.keys(change).length > 1) row.set = change;
    } else if (note === GT.REST || note === GT.KEYON) {
      dropPending();
    }
    if (tempo) row.tempo = tempo;
    rows.push(row);
  }
  if (pending) ev("loss:{n} command(s) on a note row (AD, SR, waveform, filter or volume) cannot apply at the first call of the note; they are dropped because no tie follows.");
  return { rows, end: st, notes, retriggered, events };
}

const DRUM_LETTERS = new Map(Object.values(IMPORT_DRUMS).map((d) => [d.lib, d.letter]));

/**
 * The wavetable the export writes for a library drum: it starts with a row that sets an absolute pitch and ends with a
 * jump to 0 (stop). A pitched instrument that happens to be called "Kick" starts with the played note (0x00) or an offset.
 */
function hasDrumSignature(song: GtSong, number: number): boolean {
  const start = song.instruments[number]?.ptr[GT.WTBL];
  if (!start) return false;
  const seg = segment(song.ltable[GT.WTBL]!, start);
  const first = song.rtable[GT.WTBL]![seg.first]!;
  return seg.hasJump && song.rtable[GT.WTBL]![seg.end] === 0 && first > 0x80 && first < 0xe0;
}

/**
 * The library drum an instrument stands for: the instrument is named like one (kick, snare, clap, tom, crash, open_hat,
 * hat; this is the name the export gives a drum instrument) and has the wavetable signature above. The first instrument with that name is the drum, so the
 * score's kit letter plays an instrument named after the drum; another instrument with the same name stays a plain one.
 */
function drumInstrument(song: GtSong, number: number, owners: Map<string, number>, names: Map<number, string>): { lib: string; letter: string } | undefined {
  const lib = slug(song.instruments[number]?.name ?? "");
  const letter = DRUM_LETTERS.get(lib);
  if (letter === undefined || !hasDrumSignature(song, number)) return undefined;
  const owner = owners.get(lib) ?? owners.set(lib, number).get(lib);
  if (owner !== number) return undefined;
  names.set(number, lib);
  return { lib, letter };
}

function instrumentName(song: GtSong, number: number, names: Map<number, string>): string {
  let name = names.get(number);
  if (!name) {
    const base = slug(song.instruments[number]?.name ?? "");
    name = `i${String(number).padStart(2, "0")}${base ? `_${base}` : ""}`;
    names.set(number, name);
  }
  return name;
}

/** Table segment from a 1-based pointer to its 0xff jump entry (inclusive), as GoatTracker's gettablepartlen(). */
function segment(l: Uint8Array, start: number): { first: number; end: number; hasJump: boolean } {
  let e = start - 1;
  while (e < GT.MAX_TABLELEN && l[e] !== 0xff) e++;
  return { first: start - 1, end: Math.min(e, GT.MAX_TABLELEN - 1), hasJump: e < GT.MAX_TABLELEN };
}

function semitonesPerRegister(): number {
  // Frequency register units per semitone at C4 (PAL clock); used to express vibrato speeds in semitones.
  return 261.6256 * (2 ** (1 / 12) - 1) * 16777216 / 985248;
}

function convertInstrument(song: GtSong, number: number, player: { fps: number; speed: number; hrAdsr: number; allow16: boolean }, range: { low: number; high: number }, maxMidi: number): { def: Record<string, unknown>; notes: string[] } {
  const { fps, speed, hrAdsr, allow16 } = player;
  const inst: GtInstrument = song.instruments[number]!;
  const notes: string[] = [];
  let tooLong = 0;
  /** A step lasts at most 255 frames; a longer one is counted and reported. */
  const dur = (step: Record<string, unknown>, calls: number, always?: boolean): Record<string, unknown> => {
    if (calls > 255 * speed) tooLong++;
    return duration(step, calls, speed, always);
  };
  const def: Record<string, unknown> = { adsr: [inst.ad >> 4, inst.ad & 15, inst.sr >> 4, inst.sr & 15] };
  const wl = song.ltable[GT.WTBL]!, wr = song.rtable[GT.WTBL]!;
  // First-frame values 0x00, 0xFE and 0xFF keep the waveform; they name none.
  const first = wavePart(inst.firstwave >= 0xfe ? 0 : inst.firstwave);
  let baseWave: string | undefined = first.name;
  // Wavetable.
  if (inst.ptr[GT.WTBL]) {
    const seg = segment(wl, inst.ptr[GT.WTBL]);
    const steps: Array<Record<string, unknown>> = [];
    const indexOf = new Map<number, number>();
    let lastNote: string | undefined;
    let commandSteps = 0, lossyNoise = 0, outside = 0, clampedOffsets = 0;
    // The row the table's jump names: it keeps its own step, so a loop does not replay the step before it.
    const jumpTarget = seg.hasJump && wr[seg.end] ? wr[seg.end]! - 1 : -1;
    for (let k = seg.first; k < seg.end; k++) {
      const left = wl[k]!, right = wr[k]!;
      let noteSpec: string | undefined = lastNote;
      if (right !== 0x80) {
        if (right < 0x80) {
          let off = signed7(right);
          const clampedOff = Math.max(12 - range.low, Math.min(maxMidi - range.high, off));
          if (clampedOff !== off) { off = clampedOff; clampedOffsets++; }
          noteSpec = off === 0 ? undefined : `${off < 0 ? "-" : "+"}${Math.abs(off)}`;
        } else {
          const absolute = 12 + (right & 0x7f);
          if (absolute > maxMidi) clampedOffsets++;
          noteSpec = midiToNoteName(Math.min(maxMidi, absolute));
        }
      }
      if (left <= 0x0f && right === 0x80 && steps.length && k !== jumpTarget) {
        // A delay row that keeps waveform and pitch lengthens the step before it by its delay plus its own call.
        steps[steps.length - 1]!.frames = (steps[steps.length - 1]!.frames as number) + left + 1;
        indexOf.set(k, steps.length - 1);
      } else if (left <= 0x0f) {
        const delay = left;
        const target = steps.length;
        if (delay > 0) {
          if (steps.length && k !== jumpTarget) steps[steps.length - 1]!.frames = (steps[steps.length - 1]!.frames as number) + delay;
          else steps.push({ frames: delay });
        }
        indexOf.set(k, k === jumpTarget ? target : steps.length);
        steps.push({ ...(noteSpec ? { note: noteSpec } : {}), frames: 1 });
        lastNote = noteSpec;
      } else if (left >= 0xf0 && left <= 0xfe) {
        commandSteps++;
        indexOf.set(k, steps.length);
        steps.push({ frames: 1 });
      } else {
        const w = wavePart(left < 0xe0 ? left : left & 0x0f);
        if (w.lossy) lossyNoise++;
        indexOf.set(k, steps.length);
        steps.push({
          ...(w.name ? { wave: w.name } : {}), ...(w.ring ? { ring: true } : {}), ...(w.sync ? { sync: true } : {}), ...(w.test ? { test: true } : {}),
          gate: w.gate, ...(noteSpec ? { note: noteSpec } : {}), frames: 1,
        });
        lastNote = noteSpec;
        if (w.name && baseWave === undefined) baseWave = w.name;
      }
      if (steps.length > 255) { notes.push("the wavetable has more than 255 steps and is cut."); break; }
    }
    if (commandSteps) notes.push(`${commandSteps} wavetable command step(s) (portamento, vibrato, register or pointer commands) are not imported; the step is a one-frame pause.`);
    if (lossyNoise) notes.push(`${lossyNoise} wavetable step(s) combine noise with another waveform; they use noise alone.`);
    if (clampedOffsets) notes.push(`${clampedOffsets} wavetable pitch offset(s) would leave the playable range for the notes this song plays on the instrument (${midiToNoteName(range.low)} to ${midiToNoteName(range.high)}); they are limited to the range.`);
    if (steps.length === 0) notes.push("the wavetable is empty.");
    else {
      for (const step of steps) Object.assign(step, dur(step, step.frames as number, true));
      def.wavetable = steps;
      if (seg.hasJump && wr[seg.end]) {
        const target = wr[seg.end]! - 1;
        if (target >= seg.first && target < seg.end && indexOf.has(target)) def.loop = indexOf.get(target)!;
        else outside++;
      }
      if (outside) notes.push("the wavetable jumps outside its own steps; the jump is not imported and the last step holds.");
    }
  } else notes.push("the instrument has no wavetable (GoatTracker never sets the pitch for such an instrument); it plays the note with its first waveform.");
  def.waveform = baseWave === "tri" ? "triangle" : baseWave === "saw" ? "sawtooth" : baseWave === "noise" ? "noise" : "pulse";
  if (baseWave && !["tri", "saw", "noise", "pulse"].includes(baseWave)) def.waveform = baseWave;
  // Pulse table.
  if (inst.ptr[GT.PTBL]) {
    const pl = song.ltable[GT.PTBL]!, pr = song.rtable[GT.PTBL]!;
    const seg = segment(pl, inst.ptr[GT.PTBL]);
    const steps: Array<Record<string, unknown>> = [];
    const indexOf = new Map<number, number>();
    const calls: number[] = [];
    for (let k = seg.first; k < seg.end; k++) {
      // A modulation row of speed 0 directly after a set step only holds it: it lengthens that step. After a modulation
      // step it is a step of its own (`add: 0`), so the modulation does not continue through the hold.
      if (pl[k]! > 0 && pl[k]! < 0x80 && pr[k] === 0 && steps.length && typeof steps[steps.length - 1]!.set === "number") { calls[calls.length - 1]! += pl[k]!; indexOf.set(k, steps.length - 1); continue; }
      indexOf.set(k, steps.length);
      if (pl[k]! >= 0x80) {
        const value = ((pl[k]! & 0x0f) << 8) | pr[k]!;
        steps.push({ set: Math.max(1, Math.min(4094, value)) });
        calls.push(1);
      } else if (pl[k]! > 0) { steps.push({ add: signed8(pr[k]!) }); calls.push(pl[k]!); }
    }
    steps.forEach((step, i) => Object.assign(step, dur(step, lastHolds(steps, i, seg.hasJump && pr[seg.end]) ? speed : calls[i]!)));
    if (steps.length) {
      const target = seg.hasJump && pr[seg.end] ? pr[seg.end]! - 1 : -1;
      const loop = indexOf.get(target);
      if (target >= 0 && loop === undefined) notes.push("the pulse table jumps outside its own steps; the jump is not imported.");
      def.pulsetable = { steps, ...(loop === undefined ? {} : { loop }) };
      const firstStep = steps[0]!;
      if (typeof firstStep.set === "number") def.pulse_width = firstStep.set;
    }
  }
  // Filter table.
  if (inst.ptr[GT.FTBL]) {
    const fl = song.ltable[GT.FTBL]!, fr = song.rtable[GT.FTBL]!;
    const seg = segment(fl, inst.ptr[GT.FTBL]);
    const steps: Array<Record<string, unknown>> = [];
    const indexOf = new Map<number, number>();
    let cutoff = 0, resonance = 8, type = "lowpass";
    let routedOther = false;
    const calls: number[] = [];
    // A parameter row takes no call of its own when no cutoff row follows it: the next step carries its type and
    // resonance (gt2reloc differential: the next row runs in the same player call).
    let pending: Record<string, unknown> | undefined;
    for (let k = seg.first; k < seg.end; k++) {
      if (!pending && fl[k]! > 0 && fl[k]! < 0x80 && fr[k] === 0 && steps.length && typeof steps[steps.length - 1]!.cutoff === "number") { calls[calls.length - 1]! += fl[k]!; indexOf.set(k, steps.length - 1); continue; }
      indexOf.set(k, steps.length);
      calls.push(fl[k]! > 0 && fl[k]! < 0x80 ? fl[k]! : 1);
      if (fl[k]! >= 0x80) {
        let t = FILTER_TYPES[fl[k]! & 0x70] ?? "lowpass";
        if ((fl[k]! & 0x70) === 0x30) {
          if (allow16) t = "lowpass+bandpass";
          else notes.push("a filter step selects low-pass plus band-pass, which needs sidwave 1.6; it uses band-pass.");
        }
        type = t; resonance = fr[k]! >> 4;
        // SIDWave 1.6 keeps the routing mask; before it a step routes the voice of its instrument only.
        const mask = fr[k]! & 7;
        const routing = allow16 ? { route: [1, 2, 3].filter((channel) => mask & (1 << (channel - 1))) } : {};
        if (!allow16 && mask !== 0 && mask !== 1 && mask !== 2 && mask !== 4) routedOther = true;
        let step: Record<string, unknown>;
        if (k + 1 < seg.end && fl[k + 1] === 0x00) { cutoff = fr[k + 1]! << 3; indexOf.set(k + 1, steps.length); step = { cutoff, resonance, type, ...routing }; k++; }
        else { pending = { resonance, type, ...routing }; calls.pop(); continue; }
        steps.push(step);
      } else if (fl[k]! === 0x00) { cutoff = fr[k]! << 3; steps.push({ ...pending, cutoff, resonance, type }); pending = undefined; }
      else { steps.push({ ...pending, add: signed8(fr[k]!) * 8 }); pending = undefined; }
    }
    // Parameters at the end of a table, or before a jump: a step that keeps the running cutoff.
    if (pending) { steps.push({ add: 0, ...pending }); calls.push(1); }
    steps.forEach((step, i) => Object.assign(step, dur(step, lastHolds(steps, i, seg.hasJump && fr[seg.end]) ? speed : calls[i]!)));
    if (steps.length) {
      const target = seg.hasJump && fr[seg.end] ? fr[seg.end]! - 1 : -1;
      const loop = indexOf.get(target);
      if (target >= 0 && loop === undefined) notes.push("the filter table jumps outside its own steps; the jump is not imported.");
      def.filtertable = { steps, ...(loop === undefined ? {} : { loop }) };
      if (routedOther) notes.push("the filter routing selects several voices; SIDWave routes the voice of this instrument only.");
    }
  }
  // Vibrato (speed table) and hard restart.
  if (inst.ptr[GT.STBL]) {
    const v = speedTableVibrato(song, inst.ptr[GT.STBL], fps);
    if (v) {
      const delay = inst.vibdelay > 1 ? { delay: Math.min(255, Math.max(1, Math.round(inst.vibdelay / speed))) } : {};
      if (v.absolute && allow16) {
        // The register swing is exact: the compiler recovers the quarter period from the rate with six decimals.
        def.vibrato = { depth_reg: v.depthRegister, rate: Math.round(fps / (4 * v.quarterCalls) * 1e6) / 1e6, ...delay };
      } else {
        def.vibrato = { depth: clampTo(round2(v.semitones), 0.03, 6), rate: clampTo(round2(v.rateHz), 0.2, 12), ...delay };
        if (v.absolute) notes.push("vibrato is approximated by a triangle of the same speed and period, expressed in semitones at C4 (the GoatTracker vibrato depends on the note).");
      }
    }
  }
  // Hard restart: the gate timer is its length in calls; a first-frame waveform with TEST is a restart with TEST.
  const g = inst.gatetimer & 0x3f;
  if (inst.gatetimer & 0x40) def.legato = true;
  if (inst.gatetimer & 0x80) def.hard_restart = { frames: 0 };
  else if (g > 0) {
    const frames = Math.max(1, Math.round(g / speed));
    if (frames * speed !== g) notes.push(`the gate timer of ${g} calls is not a whole number of frames at speed ${speed}; the hard restart lasts ${frames} frames.`);
    const test = inst.firstwave < 0xfe && (inst.firstwave & 0x08) !== 0;
    def.hard_restart = { frames, adsr: [hrAdsr >> 12, (hrAdsr >> 8) & 15, (hrAdsr >> 4) & 15, hrAdsr & 15], ...(test ? { test: true } : {}) };
  }
  if (tooLong) notes.push(`${tooLong} table step(s) last more than 255 frames, which is the longest SIDWave step; they are limited to 255 frames.`);
  return { def, notes };
}

/**
 * The duration of a table step of `calls` player calls in SIDWave units: `frames` (calls per frame is `speed`) when
 * speed divides it, else `calls`. An `add` per call becomes an add per frame (the compiler divides it by speed again).
 * Set steps of pulse and filter tables leave out a duration of one frame; wavetable and add steps always state it.
 * Durations above 255 frames are cut to 255.
 */
/** True for the last set step of a table that does not loop: it holds, so its length does not matter. */
function lastHolds(steps: Array<Record<string, unknown>>, i: number, loops: unknown): boolean {
  return !loops && i === steps.length - 1 && steps[i]!.add === undefined;
}

function duration(step: Record<string, unknown>, calls: number, speed: number, always = typeof step.add === "number"): Record<string, unknown> {
  delete step.frames;
  const capped = Math.min(255 * speed, calls);
  if (capped % speed !== 0) return { calls: Math.min(255, capped) };
  if (typeof step.add === "number") step.add *= speed;
  return !always && capped === speed ? {} : { frames: capped / speed };
}

export { InterchangeInputError };
