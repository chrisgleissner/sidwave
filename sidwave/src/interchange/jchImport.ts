// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// JCH NewPlayer 20.G import: an editor image becomes a SIDWave 1.3 score plus a report. See doc/interchange.md.

import { maxSidwaveMidi, sidwaveFrameRate } from "../sidwaveCompiler.js";
import { midiToNoteName } from "../sidwave.js";
import { GridScoreError, buildGridScore, type GridBar, type GridCell, type GridVoice } from "./gridScore.js";
import { JchError, parseJch, type JchEvent, type JchSong } from "./jch.js";
import { chooseRowsPerBeat, planBars } from "./modImport.js";
import { trackerSongToScore, type TrackerRow, type TrackerVoice } from "./trackerScore.js";

export interface JchImportOptions {
  title?: string; mode?: "PAL" | "NTSC"; validate?: boolean; maxRows?: number;
  /** The highest SIDWave version to write (default 1.6). Below 1.6 the voices are written out with typed losses. */
  maxVersion?: "1.3" | "1.4" | "1.5" | "1.6";
}
export interface JchImportReport {
  format: "jch";
  version: string;
  name: string;
  rows: number;
  rowsPerBeat: number;
  bars: number;
  tempo: { byte: number; groove: number[]; framesPerRow: [number, number]; changes: number };
  voices: Array<{ id: number; rows: number; notes: number; octaveShifted: number }>;
  instruments: Array<{ number: number; sidwave: string; notes: number; approximations: string[] }>;
  commands: Record<string, number>;
  /** How the song structure was written: shared sections (`timeline`), per-voice order lists (`tracks`) or the voices written out (`flat`). */
  layout: "timeline" | "tracks" | "flat";
  losses: string[];
  warnings: string[];
}
export interface JchImportResult { yaml: string; report: JchImportReport; song: JchSong }

const CMD_NAMES: Record<number, string> = { 0: "slide up", 2: "slide down", 4: "instrument with wave pointer", 6: "vibrato", 8: "portamento", 9: "set AD and SR", 10: "set AD and SR (one shot)", 12: "wave pointer", 13: "filter or pulse pointer", 14: "speed", 15: "master volume" };
const cmdKind = (a: number): number => (a >= 0xe0 ? a >> 4 : a >= 0xc0 ? 12 : a >= 0xa0 ? 10 : a >= 0x90 ? 9 : a >= 0x80 ? 8 : a >= 0x60 ? 6 : a >= 0x40 ? 4 : a >= 0x20 ? 2 : 0);
const hz = (midi: number): number => 440 * 2 ** ((midi - 69) / 12);
const reg = (midi: number): number => hz(midi) * 16777216 / 985248;
const wavePart = (c: number): { name?: string; ring: boolean; sync: boolean; test: boolean; gate: boolean } => {
  const bits = c & 0xf0;
  const names: Record<number, string> = { 0x10: "tri", 0x20: "saw", 0x40: "pulse", 0x30: "tri+saw", 0x50: "tri+pulse", 0x60: "saw+pulse", 0x70: "tri+saw+pulse" };
  const name = bits & 0x80 ? "noise" : names[bits];
  return { ...(name ? { name } : {}), ring: !!(c & 4), sync: !!(c & 2), test: !!(c & 8), gate: !!(c & 1) };
};

/**
 * The rows of a sequence. Sequences of real tunes start with an event of byte 0 $80 and note $80, which is no row: with it
 * the sequences would be 33 and 65 rows long and each order entry would start 4 to 5 frames late; without it they
 * are the 32 and 64 rows of the player.
 */
function sequenceRows(events: JchEvent[]): JchEvent[] {
  return events.length > 1 && events[0]!.b0 === 0x80 && events[0]!.note === 0x80 ? events.slice(1) : events;
}

/** The frames that a row lasts: a tempo byte of 2 or more lasts byte + 1 frames; 0 and 1 read the break-speed (groove) table. */
function jchRowFrames(song: JchSong): number[] {
  if (song.tempo >= 2) return [song.tempo + 1];
  const groove = song.groove.length === 2 ? [song.groove[1]!, song.groove[0]!] : song.groove;
  return groove.length ? groove.map((v) => Math.max(1, v + 1)) : [3];
}

/**
 * Imports the song as per-voice order lists of shared sequences (`trackerSongToScore`), so the sequences, transposition
 * and the loop of each voice stay in the score. Returns undefined when the song needs the written-out form: a speed
 * command changes the tempo of all voices at once, which the per-voice tempos of the structured form cannot express.
 */
function importJchStructure(song: JchSong, options: JchImportOptions): JchImportResult | undefined {
  const mode = options.mode ?? "PAL";
  const maxMidi = maxSidwaveMidi(mode);
  const used = new Set(song.orderLists.flatMap((list) => list.map((e) => e.sequence)));
  for (const s of used) for (const ev of song.sequences[s]!) {
    if (ev.b0 >= 0xc0 && ev.b0 - 0xc0 < 32 && cmdKind(song.commandA[ev.b0 - 0xc0]!) === 14) return undefined;
  }
  if (used.size === 0) return undefined;
  const framesPerRow = jchRowFrames(song);
  const meanFrames = framesPerRow.reduce((a, b) => a + b, 0) / framesPerRow.length;
  // The row length in beats that puts the tempo into the range of a tracker song (a row of 3 frames is a 32nd note, not a sixteenth at 250 BPM).
  const fps = sidwaveFrameRate(mode);
  const rb = [0.25, 0.125, 0.0625, 0.5, 1, 2].find((c) => { const bpm = (60 * fps * c) / meanFrames; return bpm >= 60 && bpm <= 200; }) ?? 0.25;
  const losses: string[] = [];
  const commands = new Map<string, number>();
  const instName = (n: number): string => `i${String(n).padStart(2, "0")}`;
  const patterns: Record<string, TrackerRow[]> = {};
  const pitchRange = new Map<number, { lo: number; hi: number }>();
  const usedInst = new Map<number, number>();
  const voiceReports: JchImportReport["voices"] = [];
  const voices: TrackerVoice[] = [];
  let shiftedTotal = 0;
  const fits = (n: number): boolean => n >= 12 && n <= maxMidi;
  for (const [v, list] of song.orderLists.entries()) {
    const order: TrackerVoice["order"] = [];
    let inst = 0, sounding = false, prev = -1, notes = 0, shifted = 0, rowTotal = 0, running = framesPerRow;
    for (const e of list) {
      const events = sequenceRows(song.sequences[e.sequence]!);
      if (!events.length) continue;
      // Notes that cannot be written with the order entry's transposition are written octave-folded in a pattern of their own.
      const raw = events.filter((ev) => ev.note >= 1 && ev.note < 0x7e).map((ev) => 12 + ev.note);
      const fold = raw.some((n) => !fits(n) || !fits(n + e.transpose));
      // A sequence reads the instrument, the sounding note and the previous pitch that the sequence before it left.
      const firstNote = events.findIndex((ev) => ev.note >= 1 && ev.note < 0x7e);
      const lead = firstNote < 0 ? events : events.slice(0, firstNote);
      const readsInst = firstNote >= 0 && !events.slice(0, firstNote + 1).some((ev) => ev.b0 >= 0xa0 && ev.b0 < 0xc0);
      const readsPrev = events.some((ev) => ev.b0 >= 0xc0 && ev.b0 - 0xc0 < 32 && cmdKind(song.commandA[ev.b0 - 0xc0]!) === 8);
      const readsSounding = lead.some((ev) => ev.note === 0x7e) || events.some((ev) => ev.b0 === 0x90);
      const key = `${String(e.sequence).padStart(2, "0")}${fold ? `t${e.transpose < 0 ? "m" : ""}${Math.abs(e.transpose)}` : ""}${inst && readsInst ? `_${instName(inst)}` : ""}${sounding && readsSounding ? "_s" : ""}${prev >= 0 && readsPrev ? `_${prev}` : ""}`;
      const transpose = fold ? 0 : e.transpose;
      if (!patterns[key]) {
        const rows: TrackerRow[] = [];
        let i0 = inst, snd = sounding, pv = prev;
        for (const [r, ev] of events.entries()) {
          let cmd: { a: number; b: number } | undefined;
          if (ev.b0 >= 0xa0 && ev.b0 < 0xc0) i0 = ev.b0 & 0x1f;
          else if (ev.b0 >= 0xc0 && ev.b0 - 0xc0 < 32) cmd = { a: song.commandA[ev.b0 - 0xc0]!, b: song.commandB[ev.b0 - 0xc0]! };
          const kind = cmd ? cmdKind(cmd.a) : -1;
          if (cmd) { const name = CMD_NAMES[kind] ?? `command ${cmd.a.toString(16)}`; commands.set(name, (commands.get(name) ?? 0) + 1); }
          if (ev.note >= 1 && ev.note < 0x7e) {
            let pitch = 12 + ev.note;
            if (fold) { const orig = pitch + e.transpose; pitch = orig; while (pitch < 12) pitch += 12; while (pitch > maxMidi) pitch -= 12; if (pitch !== orig) shifted++; }
            const cell: TrackerRow = { kind: "note", pitch, level: 15, inst: instName(i0) };
            if (ev.b0 === 0x90 && snd) cell.legato = true;
            if (kind === 8 && snd && pv >= 0) {
              const speedReg = ((cmd!.a & 15) << 8) | cmd!.b;
              const dist = Math.abs(reg(pitch) - reg(pv));
              if (speedReg > 0) { cell.legato = true; cell.portamento = Math.max(1, Math.min(255, Math.ceil(dist / speedReg))); }
            } else if ((kind === 0 || kind === 2) && cmd) {
              const speedReg = ((cmd.a & 15) << 8) | cmd.b;
              let n = 0;
              for (let k = r; k < events.length && !(k > r && events[k]!.note < 0x7e); k++) n++;
              const span = Math.max(1, Math.round(n * meanFrames) - 1);
              const base = pitch + transpose;
              const f0 = reg(base);
              const f1 = Math.max(1, kind === 0 ? f0 + speedReg * span : f0 - speedReg * span);
              const semis = Math.max(-12, Math.min(12, Math.round(12 * Math.log2(f1 / f0))));
              if (semis !== 0 && base + semis >= 12 && base + semis <= maxMidi) cell.bend = { to: semis, frames: Math.max(1, Math.min(255, span)) };
            } else if (kind === 6) {
              const x = cmd!.b >> 4, y = cmd!.b & 15;
              if (y > 0) cell.vibrato = { depth: Math.round(Math.max(0.1, Math.min(2.5, y * 0.15)) * 100) / 100, rate: Math.round(Math.min(12, 1 + x * 0.75) * 100) / 100 };
            }
            rows.push(cell);
            snd = true; pv = pitch;
            const shown = pitch + transpose;
            const range = pitchRange.get(i0) ?? { lo: shown, hi: shown };
            range.lo = Math.min(range.lo, shown); range.hi = Math.max(range.hi, shown);
            pitchRange.set(i0, range);
          } else if (ev.note === 0) { snd = false; rows.push({ kind: "rest" }); }
          else if (ev.note === 0x7e && snd) rows.push({ kind: "tie" });
          else rows.push({ kind: "rest" });
        }
        patterns[key] = rows;
      }
      for (const ev of events) {
        if (ev.b0 >= 0xa0 && ev.b0 < 0xc0) inst = ev.b0 & 0x1f;
        if (ev.note >= 1 && ev.note < 0x7e) { sounding = true; prev = 12 + ev.note; notes++; usedInst.set(inst, (usedInst.get(inst) ?? 0) + 1); } else if (ev.note === 0) sounding = false;
      }
      // The break-speed table advances with every row of the song and each order entry restarts the frame grid, so an entry that
      // starts at an odd row of a two-value groove plays the table rotated.
      const n = framesPerRow.length;
      const rotated = n > 1 ? framesPerRow.map((_, i) => framesPerRow[(i + rowTotal) % n]!) : framesPerRow;
      const tempo = rotated.join() === running.join() ? undefined : { framesPerRow: rotated, rowBeats: rb };
      if (tempo) running = rotated;
      rowTotal += events.length;
      order.push({ pattern: key, transpose, repeat: 1, ...(tempo ? { tempo } : {}) });
    }
    shiftedTotal += shifted;
    if (!order.length) {
      patterns.rest ??= [{ kind: "rest" }];
      order.push({ pattern: "rest", transpose: 0, repeat: 1 });
    }
    voices.push({ name: `Voice ${v + 1}`, order, loopTo: Math.min(song.orderEnds[v]?.loopTo ?? 0, order.length - 1) });
    voiceReports.push({ id: v + 1, rows: rowTotal, notes, octaveShifted: shifted });
  }
  const maxRows = Math.max(...voiceReports.map((x) => x.rows));
  if (maxRows === 0) throw new JchError("the song has no rows");
  if (shiftedTotal) losses.push(`${shiftedTotal} notes are outside the SIDWave range and were moved by octaves.`);
  if (framesPerRow.length > 1) losses.push("A groove (alternating row lengths) restarts at the start of each order entry, where the player continues it.");
  for (const [name, n] of commands) {
    if (["vibrato", "portamento", "slide up", "slide down"].includes(name)) losses.push(`Command "${name}" (${n} uses) is imported approximately.`);
    else losses.push(`Command "${name}" (${n} uses) is not imported.`);
  }
  const defs: Record<string, Record<string, unknown>> = {};
  const instReports: JchImportReport["instruments"] = [];
  for (const [n, count] of [...usedInst].sort((a, b) => a[0] - b[0])) {
    const { def, notes } = convertInstrument(song, n, pitchRange.get(n) ?? { lo: 48, hi: 48 }, maxMidi);
    defs[instName(n)] = def;
    instReports.push({ number: n, sidwave: instName(n), notes: count, approximations: notes });
    for (const x of notes) losses.push(`Instrument ${n}: ${x}`);
  }
  if (instReports.length > 63) throw new JchError(`the song uses ${instReports.length} instruments; SIDWave allows 63`);
  const title = options.title ?? (song.name || "Imported JCH song");
  const header = [`Imported from a JCH NewPlayer ${song.version} editor image by SIDWave.`, `One pattern row is ${rb} beats on a frame grid; see the import report for what was approximated or dropped.`];
  const build = (strip: string[]) => {
    const stripped: Record<string, TrackerRow[]> = {};
    for (const [k, rows] of Object.entries(patterns)) {
      stripped[k] = rows.map((row) => {
        const copy = { ...row } as unknown as Record<string, unknown>;
        for (const f of strip) delete copy[f];
        if (strip.includes("portamento")) delete copy.legato;
        return copy as unknown as TrackerRow;
      });
    }
    return trackerSongToScore({ tempo: { framesPerRow, rowBeats: rb }, voices, patterns: stripped }, {
      title, mode, header, maxVersion: options.maxVersion ?? "1.6", validate: true,
      instrumentDefs: { defs, version: "1.3" },
    });
  };
  let out: ReturnType<typeof build> | undefined;
  const dropped: string[] = [];
  for (const drop of [[], ["bend"], ["bend", "vibrato"], ["bend", "vibrato", "portamento"]]) {
    try { out = build(drop); dropped.push(...drop); break; } catch (error) {
      if (!(error instanceof GridScoreError)) throw error;
    }
  }
  if (!out) return undefined;
  for (const d of new Set(dropped)) losses.push(`SIDWave did not accept the ${d === "bend" ? "slides" : d === "vibrato" ? "vibratos" : "portamentos"} on this score; they are not imported.`);
  for (const loss of out.losses) if (!loss.field.startsWith("instruments.")) losses.push(loss.message);
  return {
    yaml: out.yaml, song,
    report: {
      format: "jch", version: song.version, name: song.name, rows: maxRows, rowsPerBeat: 1 / rb, bars: Math.ceil(maxRows * rb / 4),
      tempo: { byte: song.tempo, groove: song.groove, framesPerRow: [Math.min(...framesPerRow), Math.max(...framesPerRow)], changes: 0 },
      voices: voiceReports, instruments: instReports, commands: Object.fromEntries(commands), layout: out.layout, losses: [...new Set(losses)], warnings: [...song.warnings],
    },
  };
}

/** Imports a JCH NewPlayer 20.G editor image (PRG at $0F00 or an unpacked PSID). */
export function importJch(bytes: Uint8Array, options: JchImportOptions = {}): JchImportResult {
  const song = parseJch(bytes);
  const structured = importJchStructure(song, options);
  if (structured) return structured;
  const mode = options.mode ?? "PAL";
  const fps = sidwaveFrameRate(mode);
  const maxMidi = maxSidwaveMidi(mode);
  const maxRows = options.maxRows ?? 20_000;
  const losses: string[] = [];
  const warnings = [...song.warnings];
  const commands = new Map<string, number>();
  const count = (n: string): void => { commands.set(n, (commands.get(n) ?? 0) + 1); };
  interface Row { b0: number; note: number; trans: number }
  const channels: Row[][] = song.orderLists.map((list, v) => {
    const rows: Row[] = [];
    for (const e of list) for (const ev of song.sequences[e.sequence]!) {
      rows.push({ b0: ev.b0, note: ev.note, trans: e.transpose });
      if (rows.length > maxRows) throw new JchError(`voice ${v + 1} has more than ${maxRows} rows`);
    }
    return rows;
  });
  const R = Math.max(...channels.map((c) => c.length));
  if (R === 0) throw new JchError("the song has no rows");
  const lens = channels.map((c) => c.length).filter((n) => n > 0);
  if (new Set(lens).size > 1) losses.push(`The voices have ${channels.map((c) => c.length).join(", ")} rows; each voice loops on its own in the player, SIDWave plays one pass and pads the shorter voices with rests.`);

  // Tempo: a value of 2 or more lasts value + 1 frames; 0 and 1 read the break-speed (groove) table.
  const groove = song.groove.length === 2 ? [song.groove[1]!, song.groove[0]!] : song.groove;
  let speed = song.tempo, g = 0, changes = 0, grooved = false;
  const rowFrames: number[] = [];
  for (let r = 0; r < R; r++) {
    for (const ch of channels) {
      const row = ch[r];
      if (row && row.b0 >= 0xc0) {
        const c = row.b0 - 0xc0;
        if (c < 32 && song.commandA[c]! >> 4 === 0xe) { speed = song.commandB[c]!; changes++; g = 0; }
      }
    }
    if (speed < 2) grooved = true;
    const value = speed >= 2 ? speed : (groove.length ? groove[g++ % groove.length]! : 2);
    rowFrames.push(Math.max(1, value + 1));
  }
  if (changes) losses.push(`${changes} speed command(s) change the tempo of all voices at once; per-voice tracks cannot express that, so the voices are written out on one timeline and keep no loops.`);
  if (grooved) losses.push("A groove (alternating row lengths) is played with the mean row length of its bar.");
  const rowSeconds = rowFrames.map((f) => f / fps);
  const rpb = chooseRowsPerBeat(rowSeconds);
  const plan = planBars(rowSeconds, rpb);
  const bars: GridBar[] = plan.bars.map((b) => ({ cells: b.rows, sig: `${b.beats}/4`, tempo: Math.round(Math.max(30, Math.min(220, 60 * b.beats / b.seconds)) * 10000) / 10000 }));
  const totalCells = bars.reduce((t, b) => t + b.cells, 0);

  // Notes.
  const usedInst = new Map<number, number>();
  const voices: GridVoice[] = [];
  const voiceReports: JchImportReport["voices"] = [];
  const instName = (n: number): string => `i${String(n).padStart(2, "0")}`;
  const pitchRange = new Map<number, { lo: number; hi: number }>();
  for (const [v, rows] of channels.entries()) {
    const cells: GridCell[] = Array.from({ length: totalCells }, () => ({ kind: "rest" as const }));
    let inst = 0, sounding = false, notes = 0, shifted = 0, prevMidi = -1;
    let last = -1;
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r]!;
      let cmd: { a: number; b: number } | undefined;
      if (row.b0 >= 0xa0 && row.b0 < 0xc0) inst = row.b0 & 0x1f;
      else if (row.b0 >= 0xc0) { const c = row.b0 - 0xc0; if (c < 32) cmd = { a: song.commandA[c]!, b: song.commandB[c]! }; }
      if (cmd) {
        const kind = cmdKind(cmd.a);
        if (kind !== 14) count(CMD_NAMES[kind] ?? `command ${cmd.a.toString(16)}`);
      }
      if (row.note >= 1 && row.note < 0x7e) {
        let pitch = 12 + row.note + row.trans;
        const orig = pitch;
        while (pitch < 12) pitch += 12;
        while (pitch > maxMidi) pitch -= 12;
        if (pitch !== orig) shifted++;
        const cell: GridCell = { kind: "note", pitch, level: 15, inst: instName(inst) };
        const kind = cmd ? cmdKind(cmd.a) : -1;
        const frames = (rowFrames[r] ?? 5);
        if (row.b0 === 0x90 && sounding) cell.legato = true;
        if (kind === 8 && sounding && prevMidi >= 0) {
          const speedReg = ((cmd!.a & 15) << 8) | cmd!.b;
          const dist = Math.abs(reg(pitch) - reg(prevMidi));
          if (speedReg > 0) { cell.legato = true; cell.portamento = Math.max(1, Math.min(255, Math.ceil(dist / speedReg))); }
        } else if ((kind === 0 || kind === 2) && cmd) {
          const speedReg = ((cmd.a & 15) << 8) | cmd.b;
          let span = 0;
          for (let k = r; k < rows.length && !(k > r && rows[k]!.note < 0x7e); k++) span += rowFrames[k] ?? frames;
          span = Math.max(1, span - 1);
          const f0 = reg(pitch);
          const f1 = Math.max(1, kind === 0 ? f0 + speedReg * span : f0 - speedReg * span);
          const semis = Math.max(-12, Math.min(12, Math.round(12 * Math.log2(f1 / f0))));
          if (semis !== 0 && pitch + semis >= 12 && pitch + semis <= maxMidi) cell.bend = { to: semis, frames: Math.max(1, Math.min(255, span)) };
        } else if (kind === 6) {
          const x = cmd!.b >> 4, y = cmd!.b & 15;
          if (y > 0) cell.vibrato = { depth: Math.round(Math.max(0.1, Math.min(2.5, y * 0.15)) * 100) / 100, rate: Math.round(Math.min(12, 1 + x * 0.75) * 100) / 100 };
        }
        cells[r] = cell;
        last = r;
        notes++;
        sounding = true;
        prevMidi = pitch;
        usedInst.set(inst, (usedInst.get(inst) ?? 0) + 1);
        const range = pitchRange.get(inst) ?? { lo: pitch, hi: pitch };
        range.lo = Math.min(range.lo, pitch); range.hi = Math.max(range.hi, pitch);
        pitchRange.set(inst, range);
      } else if (row.note === 0) sounding = false;
      else if (row.note === 0x7e && sounding) cells[r] = { kind: "tie" };
      void last;
    }
    voices.push({ name: `Voice ${v + 1}`, cells });
    voiceReports.push({ id: v + 1, rows: rows.length, notes, octaveShifted: shifted });
  }
  const shiftedTotal = voiceReports.reduce((t, v) => t + v.octaveShifted, 0);
  if (shiftedTotal) losses.push(`${shiftedTotal} notes are outside the SIDWave range and were moved by octaves.`);
  for (const [name, n] of commands) {
    if (["vibrato", "portamento", "slide up", "slide down"].includes(name)) losses.push(`Command "${name}" (${n} uses) is imported approximately.`);
    else losses.push(`Command "${name}" (${n} uses) is not imported.`);
  }

  // Instruments.
  const defs: Record<string, Record<string, unknown>> = {};
  const instReports: JchImportReport["instruments"] = [];
  for (const [n, uses] of [...usedInst].sort((a, b) => a[0] - b[0])) {
    const { def, notes } = convertInstrument(song, n, pitchRange.get(n) ?? { lo: 48, hi: 48 }, maxMidi);
    defs[instName(n)] = def;
    instReports.push({ number: n, sidwave: instName(n), notes: uses, approximations: notes });
    for (const x of notes) losses.push(`Instrument ${n}: ${x}`);
  }
  if (instReports.length > 63) throw new JchError(`the song uses ${instReports.length} instruments; SIDWave allows 63`);
  const title = options.title ?? (song.name || "Imported JCH song");
  let yaml = "";
  for (const drop of ["", "bend", "vibrato", "portamento"] as const) {
    if (drop) {
      for (const v of voices) for (const c of v.cells) { delete (c as unknown as Record<string, unknown>)[drop]; if (drop === "portamento") { delete c.legato; } }
      losses.push(`SIDWave did not accept the ${drop === "bend" ? "slides" : drop === "vibrato" ? "vibratos" : "portamentos"} on this score; they are not imported.`);
    }
    try {
      yaml = buildGridScore({
        title, mode, grid: 1 / rpb, bars, voices, instruments: defs, validate: options.validate !== false,
        header: [`Imported from a JCH NewPlayer ${song.version} editor image by SIDWave.`, `One grid cell is one sequence row (${rpb} rows per beat); see the import report for what was approximated or dropped.`],
      });
      break;
    } catch (error) {
      if (!(error instanceof GridScoreError) || drop === "portamento") throw error;
    }
  }
  return {
    yaml, song,
    report: {
      format: "jch", version: song.version, name: song.name, rows: R, rowsPerBeat: rpb, bars: bars.length,
      tempo: { byte: song.tempo, groove: song.groove, framesPerRow: [Math.min(...rowFrames), Math.max(...rowFrames)], changes },
      voices: voiceReports, instruments: instReports, commands: Object.fromEntries(commands), layout: "flat", losses: [...new Set(losses)], warnings,
    },
  };
}

function convertInstrument(song: JchSong, n: number, range: { lo: number; hi: number }, maxMidi: number): { def: Record<string, unknown>; notes: string[] } {
  const inst = song.instruments[n]!;
  const notes: string[] = [];
  const def: Record<string, unknown> = { adsr: [inst.ad >> 4, inst.ad & 15, inst.sr >> 4, inst.sr & 15] };
  let base: string | undefined;
  const drum = (inst.restart & 0x40) !== 0;
  if (inst.restart & 0x0f) notes.push("the wave table dwell (low nibble of the restart byte) is ignored; each wave table row lasts one frame.");
  if ((inst.restart & 0xf0) !== 0x80) def.hard_restart = { frames: 0 };
  // Wave table: rows of (note, control); $7F jumps, $7E stops.
  const steps: Array<Record<string, unknown>> = [];
  const indexOf = new Map<number, number>();
  let loop: number | undefined;
  let clamped = 0;
  let k = inst.wavePointer;
  for (let guard = 0; guard < 128 && k < 256; guard++) {
    if (indexOf.has(k)) { loop = indexOf.get(k); break; }
    const note = song.waveNote[k]!, ctrl = song.waveCtrl[k]!;
    indexOf.set(k, steps.length);
    if (note === 0x7e) break;
    if (note === 0x7f) { loop = indexOf.get(ctrl); if (loop === undefined) notes.push("the wave table jumps outside the steps used; the jump is dropped."); break; }
    const w = wavePart(ctrl);
    let spec: string | undefined;
    if (note & 0x80) {
      const abs = drum ? Math.round(69 + 12 * Math.log2(Math.max(1, (note & 0x7f) * 256 * 985248 / 16777216) / 440)) : 12 + (note & 0x7f);
      const fit = Math.max(12, Math.min(maxMidi, abs));
      if (fit !== abs) clamped++;
      spec = midiToNoteName(fit);
    } else if (note !== 0 && note < 0x7e) {
      const off = Math.min(note, maxMidi - range.hi);
      if (off !== note) clamped++;
      if (off > 0) spec = `+${off}`;
    }
    steps.push({ ...(w.name ? { wave: w.name } : {}), ...(w.ring ? { ring: true } : {}), ...(w.sync ? { sync: true } : {}), ...(w.test ? { test: true } : {}), gate: w.gate, ...(spec ? { note: spec } : {}), frames: 1 });
    if (w.name && base === undefined) base = w.name;
    k++;
  }
  if (clamped) notes.push(`${clamped} wave table pitch offset(s) would leave the playable range for the notes this song plays on the instrument and are limited to it.`);
  // The player reads the first wave table row one call after the note starts: the first row lasts one call longer.
  if (steps.length > 1) { steps.unshift({ ...steps[0], frames: 1 }); if (loop !== undefined) loop++; }
  if (steps.length) { def.wavetable = steps; if (loop !== undefined) def.loop = loop; } else notes.push("the instrument has no wave table.");
  def.waveform = base === "tri" ? "triangle" : base === "saw" ? "sawtooth" : base === "noise" ? "noise" : "pulse";
  if (base && !["tri", "saw", "noise", "pulse"].includes(base)) def.waveform = base;
  // Pulse table.
  if (inst.pulsePointer) {
    const ps: Array<Record<string, unknown>> = [];
    const idx = new Map<number, number>();
    let p = inst.pulsePointer, pl: number | undefined;
    for (let guard = 0; guard < 32 && p + 3 < 256; guard++) {
      if (idx.has(p)) { pl = idx.get(p); break; }
      idx.set(p, ps.length);
      const xx = song.pulse[p]!, yy = song.pulse[p + 1]!, zz = song.pulse[p + 2]!, qq = song.pulse[p + 3]!;
      if (xx !== 0xff) ps.push({ set: Math.max(1, Math.min(4094, ((xx & 0x0f) << 8) | (xx & 0xf0))) });
      if (yy > 0 && (zz & 0x7f) > 0) ps.push({ add: zz & 0x80 ? -yy : yy, frames: zz & 0x7f });
      if (qq === p) break;
      p = qq;
    }
    if (ps.length) {
      def.pulsetable = { steps: ps, ...(pl === undefined ? {} : { loop: pl }) };
      if (typeof ps[0]!.set === "number") def.pulse_width = ps[0]!.set;
    }
  }
  if (inst.filterSetting & 0xf0 || inst.filterPointer) notes.push("the filter (instrument filter setting and filter table) is not imported.");
  return { def, notes };
}
