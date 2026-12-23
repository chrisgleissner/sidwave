// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// SID Factory II export (driver 11.xx): the first three voices of a score as an .sf2 song. SIDWave does not contain the driver.
// The caller supplies it as `driver`: an .sf2 file (its driver is reused and its song data cleared) or a driver PRG such as
// sf2driver11_05.prg from the SID Factory II distribution. The output embeds that driver, so the driver's licence (GPL-2.0)
// applies to the file, as for every song the editor saves.

import type { ParsedSidwave } from "../sidwave.js";
import { exportEvents, type EventExportOptions, type ExportedNote } from "./events.js";
import { InterchangeLimitError } from "./errors.js";
import { LossCode, loss } from "./loss.js";
import { filterTable, perCall, programOf as instrumentProgram, pulseTable, slideCommand, uniqueLosses, vibratoInSemitones, waveSteps, type ExportLoss, type FlatTable, type FlatWave } from "./exportPrograms.js";
import { barStartFrames, gridFromFrames, gridKeepsTempo, planRowGrid } from "./rowGrid.js";
import { REST_ROWS, packOrders, silentOrder, voiceOrder, type VoiceOrder } from "./trackOrder.js";
import type { FilterStep, InstrumentProgram, PulseStep } from "./program/model.js";
import { SF2, Sf2Error, orderListAddress, packSequence, parseSf2, requireDriver11Layout, sequenceAddress, setCell, tableOf, writeSf2, type Sf2Event } from "./sf2.js";
import { SEMITONE_STEP, driver11Tables } from "./sf2Import.js";

export interface Sf2ExportOptions extends EventExportOptions {
  /** Bytes of an .sf2 file or of a driver PRG. Required. */
  driver: Uint8Array;
}

export interface Sf2ExportResult {
  bytes: Uint8Array;
  driver: string;
  /** Video frames per row (the tempo table value is this minus one). */
  framesPerRow: number;
  maxTimingErrorFrames: number;
  rows: number;
  sequences: number;
  sequenceRows: number;
  instruments: number;
  voices: number;
  losses: ExportLoss[];
  warnings: string[];
}

const WAVE_BITS: Record<string, number> = { triangle: 0x10, tri: 0x10, sawtooth: 0x20, saw: 0x20, pulse: 0x40, noise: 0x80 };
const waveByte = (inst: InstrumentProgram): number => {
  let byte = 0;
  for (const part of inst.waveform.split("+")) byte |= WAVE_BITS[part] ?? 0;
  if (byte === 0) byte = 0x40;
  if (inst.ring) byte |= 0x04;
  if (inst.sync) byte |= 0x02;
  return byte;
};

/** An instrument program with the index of the compiled instrument. */
type Inst = InstrumentProgram & { index: number };

interface WaveProgram { rows: Array<[number, number]>; /** Row the closing jump goes back to. */ loop: number; oscReset: boolean; lowered: boolean }

/**
 * Wave table rows of an instrument: one [waveform byte, semitone byte] row per frame, followed in the table by a jump to row
 * `loop`. A last step that is held forever takes one row. A leading one-call step that only sets the test bit is the
 * driver's oscillator reset (instrument flag 0x10). Undefined when the program is longer than the table.
 */
function waveProgram(inst: InstrumentProgram, wave: FlatWave, base: number): WaveProgram | undefined {
  let steps = wave.steps;
  let loopStep = wave.loop;
  const first = steps[0]!;
  const oscReset = steps.length > 1 && loopStep !== 0 && !!first.test && first.gate && !first.waveform && !first.offset && first.absolute === undefined && first.calls === 1;
  if (oscReset) { steps = steps.slice(1); if (loopStep !== undefined) loopStep--; }
  const target = loopStep ?? steps.length - 1;
  const rows: Array<[number, number]> = [];
  let loop = 0, lowered = false;
  for (const [i, step] of steps.entries()) {
    let byte = 0;
    if (step.waveform) for (const part of step.waveform.split("+")) byte |= WAVE_BITS[part] ?? 0;
    if (byte === 0) byte = base & 0xf0;
    if (step.ring ?? (!step.waveform && inst.ring)) byte |= 0x04;
    if (step.sync ?? (!step.waveform && inst.sync)) byte |= 0x02;
    if (step.test) byte |= 0x08;
    if (step.gate) byte |= 0x01;
    // 0x7F in the waveform column is the jump.
    if (byte === 0x7f) byte &= ~0x02;
    if (step.absolute === undefined && (step.offset ?? 0) < 0) lowered = true;
    const semis = step.absolute !== undefined ? 0x80 + Math.max(0, Math.min(0x5f, step.absolute - 12)) : Math.max(0, Math.min(0x7f, step.offset ?? 0));
    if (i === target) loop = rows.length;
    const held = i === steps.length - 1 && target === i;
    for (let k = 0; k < (held ? 1 : Math.max(1, step.calls)); k++) rows.push([byte, semis]);
    if (rows.length > 255) return undefined;
  }
  return { rows, loop, oscReset, lowered };
}


export interface Sf2TableRows { rows: number[][]; approximated: number }

/**
 * Pulse table rows (three bytes: `8X YY` sets the width, `0X YY` adds a signed 12-bit value per call, and the last byte is the
 * number of calls the row lasts; `7F -- row` jumps). `base` is the table row of the first row. The table ends with a jump to the
 * loop step, or to itself, which stops it.
 */
export function sf2PulseRows(program: InstrumentProgram, table: FlatTable<PulseStep> | undefined, base: number): Sf2TableRows {
  const rows: number[][] = [];
  const starts: number[] = [];
  let approximated = 0;
  if (!table) {
    const width = Math.max(1, Math.min(4095, program.pulseWidth));
    rows.push([0x80 | (width >> 8), width & 0xff, 1], [0x7f, 0, base + 1]);
    return { rows, approximated };
  }
  table.steps.forEach((step, i) => {
    starts[i] = rows.length;
    let remaining = Math.max(1, step.calls);
    if (step.set !== undefined) {
      const width = Math.max(0, Math.min(4095, step.set));
      const first = Math.min(255, remaining);
      rows.push([0x80 | (width >> 8), width & 0xff, first]);
      remaining -= first;
      while (remaining > 0) { const n = Math.min(255, remaining); rows.push([0, 0, n]); remaining -= n; }
      return;
    }
    const per = perCall(step);
    const add = Math.max(-2048, Math.min(2047, Math.round(per)));
    if (add !== per) approximated++;
    // The first step of a table that adds starts from the instrument's pulse width.
    if (i === 0 && !table.continue) { const width = Math.max(0, Math.min(4095, program.pulseWidth)); rows.push([0x80 | (width >> 8), width & 0xff, 1]); remaining -= 1; }
    while (remaining > 0) { const n = Math.min(255, remaining); rows.push([(add >> 8) & 0x0f, add & 0xff, n]); remaining -= n; }
  });
  rows.push([0x7f, 0, table.loop === undefined ? base + rows.length : base + starts[table.loop]!]);
  return { rows, approximated };
}

/**
 * Filter table rows (three bytes: `9X`..`FX YY` sets the passband (bits 4 to 6) and a 12-bit cutoff and takes the resonance and routed
 * voices in the last byte; `0X YY` adds a signed 12-bit value per call for the number of calls in the last byte; `7F -- row` jumps).
 * The cutoff is the 11-bit SID value doubled.
 */
export function sf2FilterRows(table: FlatTable<FilterStep>, mask: number, base: number): Sf2TableRows {
  const rows: number[][] = [];
  const starts: number[] = [];
  let approximated = 0;
  let type = 0x10, resonance = 0;
  table.steps.forEach((step, i) => {
    starts[i] = rows.length;
    const calls = Math.max(1, step.calls);
    if (step.cutoff !== undefined || i === 0) {
      if (step.type !== undefined) type = step.type & 0x70;
      if (step.resonance !== undefined) resonance = step.resonance & 15;
      const cutoff = Math.max(0, Math.min(2047, step.cutoff ?? 0)) * 2;
      rows.push([0x80 | type | (cutoff >> 8), cutoff & 0xff, (resonance << 4) | (mask & 15)]);
      let remaining = calls - 1;
      while (remaining > 0) { const n = Math.min(255, remaining); rows.push([0, 0, n]); remaining -= n; }
      if (step.cutoff === undefined) approximated++;
      return;
    }
    const per = perCall(step);
    const add = Math.max(-2048, Math.min(2047, Math.round(per * 2)));
    if (Math.abs(add - per * 2) > 1 || (step.cadence ?? 1) > 1) approximated++;
    let remaining = calls;
    while (remaining > 0) { const n = Math.min(255, remaining); rows.push([(add >> 8) & 0x0f, add & 0xff, n]); remaining -= n; }
  });
  rows.push([0x7f, 0, table.loop === undefined ? base + rows.length : base + starts[table.loop]!]);
  return { rows, approximated };
}

/** Exports one song of a score as a SID Factory II file. See doc/interchange.md for the mapping and losses. */
export function exportSf2(doc: ParsedSidwave, options: Sf2ExportOptions): Sf2ExportResult {
  if (!options.driver || options.driver.length === 0) throw new RangeError("a SID Factory II driver is required: pass an .sf2 file or a driver file such as sf2driver11_05.prg (--driver <file>)");
  const song = parseSf2(options.driver);
  if (song.driver.major !== 11) throw new Sf2Error(`the driver is ${song.driver.major}.${String(song.driver.minor).padStart(2, "0")}; the export supports driver 11.xx only; pass a driver 11 file such as sf2driver11_05.prg from the SID Factory II distribution`);
  requireDriver11Layout(song);
  const t = driver11Tables(song) as { [K in keyof ReturnType<typeof driver11Tables>]: NonNullable<ReturnType<typeof driver11Tables>[K]> };
  if (song.music.tracks < 3) throw new Sf2Error("the driver has fewer than three tracks");
  const score = exportEvents(doc, options);
  const losses: ExportLoss[] = [...score.losses];
  const warnings: string[] = [];
  const im = song.image;

  // A driver PRG carries the address of sequence 0 only; every sequence slot follows at the sequence size.
  for (let n = 0; n < song.music.sequenceCount; n++) {
    const at = song.music.sequence0 + n * song.music.sequenceSize;
    if (at + song.music.sequenceSize > 0xd000) throw new Sf2Error(`sequence slot ${n} at $${at.toString(16)} would not fit below $D000`);
    im[song.music.sequencePointersLow + n] = at & 255; im[song.music.sequencePointersHigh + n] = at >> 8;
  }
  // The order list pointers of a file with several songs select the song that was current when it was saved. The output
  // holds one song, so it uses the order lists of the first song.
  for (let v = 0; v < song.music.tracks; v++) {
    const at = song.music.orderList1 + v * song.music.orderListSize;
    if (at + song.music.orderListSize > 0x10000) throw new Sf2Error(`the order list of track ${v + 1} at $${at.toString(16)} does not fit in the image`);
    im[song.music.orderListPointersLow + v] = at & 255; im[song.music.orderListPointersHigh + v] = at >> 8;
  }
  // Clear the song data of the template.
  const clear = (id: number): void => { const tb = tableOf(song, id)!; im.fill(0, tb.address, tb.address + tb.columns * tb.rows); };
  for (const id of [SF2.TABLE.Commands, SF2.TABLE.Instruments, SF2.TABLE.Wave, SF2.TABLE.Pulse, SF2.TABLE.Filter, SF2.TABLE.Arp, SF2.TABLE.Tempo, SF2.TABLE.HR, SF2.TABLE.Init]) clear(id);
  for (let n = 0; n < song.music.sequenceCount; n++) { const at = sequenceAddress(song, n); im.fill(0, at, at + song.music.sequenceSize); im.set([0x80, 0x00, SF2.SEQ_END], at); }
  for (let v = 0; v < song.music.tracks; v++) { const at = orderListAddress(song, v); im.fill(0, at, at + song.music.orderListSize); im.set([0xa0, 0x00, 0xff, 0x00], at); }

  const frameRate = score.mode === "PAL" ? 985248 / 19656 : 1022727 / 17030;
  if (Math.round(score.callRate / frameRate) > 1) throw new InterchangeLimitError("the score runs the player more than once per frame; SID Factory II driver 11 updates once per frame");
  // Track n of the driver plays voice (n % 3) + 1 of SID n / 3 (multi-SID drivers have 6, 9 or 12 tracks).
  const slotOf = (v: { sid: number; channel: number }): number => v.sid * 3 + v.channel - 1;
  const voices = score.voices.filter((v) => slotOf(v) < song.music.tracks);
  if (score.voices.length > voices.length) losses.push(`Only the ${song.music.tracks} tracks of the driver are exported; the score has voices on SID ${Math.max(...score.voices.map((v) => v.sid)) + 1} and the driver has ${song.music.tracks / 3} SID${song.music.tracks === 3 ? "" : "s"}. Use a multi-SID driver such as sf2driver11_05_2sid.prg for more.`);
  if (voices.length === 0) throw new RangeError("the score has no voice on a SID the driver plays");
  const frameOf = (seconds: number): number => Math.round(seconds * frameRate);
  const frames: number[] = [];
  for (const v of voices) for (const n of v.notes) frames.push(frameOf(n.on.time), frameOf(n.off.time));
  frames.push(frameOf(score.durationSeconds));
  const errorOf = (tf: number): number => { let m = 0; for (const f of frames) m = Math.max(m, Math.abs(f - tf * Math.round(f / tf))); return m; };
  // Songs of the driver use tempo lists with 2-frame rows (such as 3, 2, 3, 3) and uneven lists (3, 3, 5). Such a list is used only when it
  // places the notes more exactly than the best grid of rows of at least 3 frames; otherwise the 3-frame grid keeps notes longer.
  const plain = planRowGrid(score, frames, { minRow: 3, maxRow: 12, maxChain: 100, frameRate });
  const short = plain.error > 0 || score.tempoMap.length > 1 ? planRowGrid(score, frames, { minRow: 3, minListRow: 2, listSearch: true, maxRow: 12, maxChain: 100, frameRate }) : plain;
  // A score with a tempo per bar (read from a song with an uneven list) keeps its tempo only with a list, even when a constant grid is as exact.
  // A document with a frame grid (as the importers write it) is exported with its own row lengths.
  const documentGrid = doc.tempoGrid && Math.abs(score.callRate - frameRate) < 0.01 ? gridFromFrames(doc.tempoGrid.frames, frames, Math.round(score.durationSeconds * frameRate), 2, 12) : undefined;
  const planned = short.error < plain.error || (score.tempoMap.length > 1 && short.chain.length > 1 && short.error <= plain.error && !gridKeepsTempo(score, plain, frameRate) && gridKeepsTempo(score, short, frameRate)) ? short : plain;
  const grid = documentGrid ?? planned;
  const rowFrames = grid.rowFrames, best = grid.error, chain = grid.chain;
  // Bar starts in frames (for the cut points of sequences below).
  const barStarts = barStartFrames(score, frameRate);
  if (best > 1) warnings.push(`No row length from 3 to 12 frames fits every note start and end; ${chain[0]} frames per row leaves an error of up to ${best} frames.`);
  const rowOf = (frame: number): number => grid.rowOf(frame);
  const totalRows = grid.totalRows;
  // A score with `tracks` has an order list per voice; the voices of any other score share one length and one cut.
  const frameAt = (row: number): number => grid.starts?.[row] ?? row * chain[0]!;
  const orderOf = new Map(voices.map((v) => [slotOf(v), voiceOrder(doc, v, { song: options.song, rowOf, frameAt, frameRate })] as const));
  const ownOrders = [...orderOf.values()].some(Boolean) ? Array.from({ length: song.music.tracks }, (_, slot) => orderOf.get(slot) ?? silentOrder()) : undefined;
  const rowsIn = (slot: number): number => ownOrders?.[slot]!.rows ?? totalRows;

  // Tempo and init tables: song 1 starts at tempo row 0 with full volume.
  if (chain.length + 1 > t.tempo!.rows) throw new InterchangeLimitError("the tempo table of the driver is too small for the row length of the score");
  chain.forEach((c, k) => setCell(song, t.tempo!, k, 0, c - 1)); setCell(song, t.tempo!, chain.length, 0, 0x7f);
  setCell(song, t.init, 0, 0, 0); setCell(song, t.init, 0, 1, 0x0f);
  // Hard restart row 0: zero ADSR, like the SIDWave default.
  setCell(song, t.hr, 0, 0, 0); setCell(song, t.hr, 0, 1, 0);

  // Instruments. Notes that differ only in effects (arpeggio, vibrato, local ADSR) share one driver instrument; the effects are
  // written as per-note commands, the way the driver expresses them. The importer expands every effect variant of an
  // instrument into an instrument of its own, so a score read from a song can hold many more instruments than the driver.
  const exported = new Map(score.instruments.map((i): [number, Inst] => [i.index, { ...instrumentProgram(i), index: i.index }]));
  const allNotes = voices.flatMap((v) => v.notes);
  const baseKey = (inst: Inst | undefined, withAdsr: boolean): string => inst ? `${waveByte(inst)}:${inst.pulseWidth ?? ""}:${withAdsr ? inst.adsr.join(",") : ""}` : "none";
  const adsrCount = new Map<string, number>();
  for (const n of allNotes) { const inst = exported.get(n.instrument); if (inst) { const k = `${baseKey(inst, false)}|${inst.adsr.join(",")}`; adsrCount.set(k, (adsrCount.get(k) ?? 0) + 1); } }
  const baseAdsr = new Map<string, [number, number, number, number]>();
  for (const n of allNotes) { const inst = exported.get(n.instrument); if (!inst) continue; const bk = baseKey(inst, false); const cur = baseAdsr.get(bk); if (!cur || (adsrCount.get(`${bk}|${inst.adsr.join(",")}`) ?? 0) > (adsrCount.get(`${bk}|${cur.join(",")}`) ?? 0)) baseAdsr.set(bk, inst.adsr); }
  // Wave programs of the instruments (an arpeggio is written as a command instead).
  const programs = new Map<number, WaveProgram>();
  const slideWritten = new Set<number>();
  let tooLong = 0, waveApprox = 0;
  for (const inst of exported.values()) {
    let flat = waveSteps(inst, { slide: slideCommand(inst) === undefined });
    if (!flat || (inst.arpeggio && inst.arpeggio.offsets.length > 1)) continue;
    let program = waveProgram(inst, flat, waveByte(inst));
    // A slide that moves steps below the note, or that makes the program too long, is left out of the program of the instrument.
    if (inst.wave && flat.slide && (!program || program.lowered)) { flat = waveSteps(inst, { slide: false }); program = flat && waveProgram(inst, flat, waveByte(inst)); }
    if (!flat) continue;
    waveApprox += flat.approximated;
    if (program && flat.slide) slideWritten.add(inst.index);
    if (program) programs.set(inst.index, program); else tooLong++;
  }
  const uses = new Map<number, number>();
  for (const n of allNotes) uses.set(n.instrument, (uses.get(n.instrument) ?? 0) + 1);
  const plainRows = (inst: Inst | undefined): Array<[number, number]> => [[(inst ? waveByte(inst) : 0x40) | 1, 0]];
  const droppedPrograms = new Set<number>();
  const programOf = (inst: Inst | undefined): WaveProgram | undefined => (inst && !droppedPrograms.has(inst.index) ? programs.get(inst.index) : undefined);
  const tablesKey = (inst: Inst | undefined): string => (inst ? JSON.stringify([pulseTable(inst)?.steps, pulseTable(inst)?.loop, filterTable(inst)?.steps, filterTable(inst)?.loop]) : "");
  const programKey = (inst: Inst | undefined): string => { const p = programOf(inst); return p ? JSON.stringify([p.rows, p.loop, p.oscReset]) : JSON.stringify([plainRows(inst), 0, false]); };
  const instrumentKey = (inst: Inst | undefined, adsr: boolean): string => `${baseKey(inst, adsr)}|${programKey(inst)}|${tablesKey(inst)}`;
  /** Decides whether the ADSR is part of the instrument, then leaves out the least used wave programs until the tables suffice. */
  let withAdsr = true;
  const plan = (adsr: boolean): void => {
    droppedPrograms.clear();
    const used = [...uses.keys()];
    withAdsr = adsr && new Set(used.map((i) => instrumentKey(exported.get(i), true))).size <= t.instr.rows;
    for (;;) {
      const instruments = new Set(used.map((i) => instrumentKey(exported.get(i), withAdsr))).size;
      const rows = [...new Set(used.map((i) => programKey(exported.get(i))))].reduce((n, k) => n + (JSON.parse(k) as [unknown[]])[0].length + 1, 0);
      if (instruments <= t.instr.rows && rows <= t.wave.rows) return;
      const rest = used.filter((i) => programs.has(i) && !droppedPrograms.has(i)).sort((x, y) => uses.get(x)! - uses.get(y)! || y - x);
      if (rest.length === 0) return;
      droppedPrograms.add(rest[0]!);
    }
  };
  plan(true);
  const instMap = new Map<string, number>();
  const waveStarts = new Map<string, number>();
  let wlen = 0, plen = 1, flen = 0, commandRows = 0, arpLength = 0, commandsDropped = 0;
  let usedFilter = 0, usedSlide = 0, slidesWritten = 0, filterDropped = 0, stepsApproximated = 0, jumpsDropped = 0;
  const pulseStarts = new Map<string, number>(), filterStarts = new Map<string, number>();
  // The voices that play each instrument are the channels of its filter program.
  const filterMask = new Map<number, number>();
  for (const voice of voices) for (const n of voice.notes) filterMask.set(n.instrument, (filterMask.get(n.instrument) ?? 0) | (1 << (voice.channel - 1)));
  setCell(song, t.pulse!, 0, 0, 0x7f); setCell(song, t.pulse!, 0, 1, 0); setCell(song, t.pulse!, 0, 2, 0);
  const instrumentFor = (note: ExportedNote): number => {
    const inst = exported.get(note.instrument);
    const key = instrumentKey(inst, withAdsr);
    let id = instMap.get(key);
    if (id !== undefined) return id;
    id = instMap.size;
    if (id >= t.instr!.rows) throw new InterchangeLimitError(`the score uses more than ${t.instr!.rows} instruments`);
    instMap.set(key, id);
    const wave = inst ? waveByte(inst) : 0x40;
    const adsr = inst ? (withAdsr ? inst.adsr : baseAdsr.get(baseKey(inst, false)) ?? inst.adsr) : undefined;
    const ad = adsr ? (adsr[0] << 4) | adsr[1] : 0x09;
    const sr = adsr ? (adsr[2] << 4) | adsr[3] : 0xa4;
    // Wave program (one row that holds the waveform when there is none); an arpeggio command replaces the semitone value of a
    // row whose value is 0. Instruments with the same program share its rows.
    const program = programOf(inst);
    const rowsKey = programKey(inst);
    let start = waveStarts.get(rowsKey);
    if (start === undefined) {
      const rows = program?.rows ?? plainRows(inst);
      if (wlen + rows.length + 1 > t.wave.rows) throw new InterchangeLimitError(`the wave tables of the instruments do not fit the ${t.wave.rows} rows of the driver's wave table`);
      start = wlen;
      for (const [byte, semis] of rows) { setCell(song, t.wave, wlen, 0, byte); setCell(song, t.wave, wlen, 1, semis); wlen++; }
      setCell(song, t.wave, wlen, 0, 0x7f); setCell(song, t.wave, wlen, 1, start + (program?.loop ?? 0)); wlen++;
      waveStarts.set(rowsKey, start);
    }
    // Pulse: a pulse table, or the fixed width of a pulse waveform as a one-row program; identical programs share their rows.
    let pulseRow = 0;
    const flatPulse = inst ? pulseTable(inst) : undefined;
    if (inst && (flatPulse || (wave & 0x40))) {
      const rows = sf2PulseRows(inst, flatPulse, plen);
      const pkey = JSON.stringify(rows.rows.map((r) => (r[0] === 0x7f ? [r[0], r[1], r[2]! - plen] : r)));
      let at = pulseStarts.get(pkey);
      if (at === undefined) {
        if (plen + rows.rows.length > t.pulse!.rows) throw new InterchangeLimitError(`the pulse tables of the instruments do not fit the ${t.pulse!.rows} rows of the driver's pulse table`);
        at = plen;
        rows.rows.forEach((r, k) => r.forEach((v, c) => setCell(song, t.pulse!, at! + k, c, v)));
        plen += rows.rows.length;
        pulseStarts.set(pkey, at);
        stepsApproximated += rows.approximated;
        jumpsDropped += flatPulse?.droppedJumps ?? 0;
      }
      pulseRow = at;
    }
    // Filter program: instrument flag 0x40 and the first row; the voices that play the instrument are routed.
    let filterRow = 0, flags = program?.oscReset ? 0x90 : 0x80;
    const flatFilter = inst ? filterTable(inst) : undefined;
    if (inst && flatFilter) {
      const mask = filterMask.get(note.instrument) ?? 1;
      const rows = sf2FilterRows(flatFilter, mask, flen);
      const fkey = JSON.stringify([mask, rows.rows.map((r) => (r[0] === 0x7f ? [r[0], r[1], r[2]! - flen] : r))]);
      let at = filterStarts.get(fkey);
      if (at === undefined && flen + rows.rows.length <= t.filter!.rows) {
        at = flen;
        rows.rows.forEach((r, k) => r.forEach((v, c) => setCell(song, t.filter!, at! + k, c, v)));
        flen += rows.rows.length;
        filterStarts.set(fkey, at);
        stepsApproximated += rows.approximated;
        jumpsDropped += flatFilter.droppedJumps;
      }
      if (at === undefined) filterDropped++; else { filterRow = at; flags |= 0x40; }
    } else if (inst?.filterRoute.filtered) usedFilter++;
    const ti = t.instr!;
    setCell(song, ti, id, 0, ad); setCell(song, ti, id, 1, sr); setCell(song, ti, id, 2, flags); setCell(song, ti, id, 3, filterRow); setCell(song, ti, id, 4, pulseRow); setCell(song, ti, id, 5, start);
    if (inst && slideCommand(inst) !== undefined) { /* written on the rows of its notes */ } else if (inst?.slide && !slideWritten.has(inst.index)) usedSlide++;
    else if (inst?.slide) slidesWritten++;
    return id;
  };
  // Commands: a row of the command table per distinct (type, XX, YY); arpeggios also take rows of the arpeggio table.
  const commandIds = new Map<string, number>();
  const arpStarts = new Map<string, number>();
  const commandFor = (type: number, xx: number, yy: number): number | undefined => {
    const key = `${type}:${xx}:${yy}`;
    let id = commandIds.get(key);
    if (id !== undefined) return id;
    if (commandRows >= t.cmd!.rows) return undefined;
    id = commandRows++;
    commandIds.set(key, id);
    setCell(song, t.cmd!, id, 0, type); setCell(song, t.cmd!, id, 1, xx); setCell(song, t.cmd!, id, 2, yy);
    return id;
  };
  const clampedArps = new Set<string>();
  const arpCommand = (arp: { offsets: number[]; callsPerStep: number }): number | undefined => {
    const offsets = arp.offsets.map((o) => Math.max(0, Math.min(0x6f, o)));
    if (offsets.some((o, i) => o !== arp.offsets[i])) clampedArps.add(arp.offsets.join(","));
    const calls = Math.max(1, Math.min(256, arp.callsPerStep));
    const key = offsets.join(",");
    let start = arpStarts.get(key);
    if (start === undefined) {
      if (arpLength + offsets.length + 1 > t.arp!.rows) return undefined;
      start = arpLength;
      for (const o of offsets) setCell(song, t.arp!, arpLength++, 0, o);
      setCell(song, t.arp!, arpLength++, 0, 0x70);
      arpStarts.set(key, start);
    }
    return commandFor(3, calls - 1, start);
  };
  const fps = score.mode === "PAL" ? 985248 / 19656 : 1022727 / 17030;
  // The inverse of `sf2Vibrato`: XX from the rate, then the divider 2^YY from the depth at that XX.
  const vibratoCommand = (v: { depthSemitones: number; rateHz: number }): number | undefined => {
    const xx = Math.max(1, Math.min(255, Math.round(fps / (2 * v.rateHz)) - 1));
    const ratio = 2 ** (Math.max(0.03, v.depthSemitones) / 12) - 1;
    const yy = Math.max(0, Math.min(15, Math.round(Math.log2(((xx + 1) * SEMITONE_STEP) / ratio) - 1)));
    return commandFor(1, xx, yy);
  };

  // Rows per voice: note 0 releases, 1..0x6F is a note, 0x7E holds.
  const maxMidi = 12 + 0x6f;
  interface Row { note: number; instrument: number; command?: number }
  let grids: Row[][] = [];
  let shifted = 0, glides = 0, dropped = 0, vibratoRegister = 0;
  /** `lists` holds the bytes of each order list; the loop position follows the end marker. */
  let chosen: { chunk: number; sequences: Uint8Array[]; lists: number[][] } | undefined;
  let effects = true;
  // Effect commands and per-note ADSR changes can make repeated passages differ and need more sequences than the driver
  // holds (128). The second attempt leaves the effect commands out.
  for (effects of [true, false]) {
  grids = Array.from({ length: song.music.tracks });
  shifted = 0; glides = 0; dropped = 0; commandsDropped = 0; vibratoRegister = 0;
  if (!effects) {
    // Local ADSR variants are separate instruments of the score and break the repeats: fold them into the most used ADSR of their instrument.
    plan(false); instMap.clear(); waveStarts.clear(); wlen = 0; plen = 0;
    for (const id of [SF2.TABLE.Instruments, SF2.TABLE.Wave, SF2.TABLE.Pulse]) { const tb = tableOf(song, id)!; im.fill(0, tb.address, tb.address + tb.columns * tb.rows); }
  }
  for (const voice of voices) {
    const voiceRows = rowsIn(slotOf(voice));
    const rows: Row[] = Array.from({ length: voiceRows }, () => ({ note: 0x7f, instrument: -1 }));
    const notes = [...voice.notes].sort((a, b) => a.on.tick - b.on.tick || a.id - b.id);
    for (const [ni, note] of notes.entries()) {
      const row = Math.min(voiceRows - 1, rowOf(frameOf(note.on.time)));
      let pitch = note.pitch;
      const original = pitch;
      while (pitch < 13) pitch += 12;
      while (pitch > maxMidi) pitch -= 12;
      if (pitch !== original) shifted++;
      if (note.effects?.bend) glides++;
      if (rows[row]!.note !== 0x7f) { dropped++; continue; }
      const inst = exported.get(note.instrument);
      const instrument = instrumentFor(note);
      // Every note sets its instrument, which ends an arpeggio in the driver, and a new note ends a vibrato. So each note that
      // has an effect carries its command and no command is needed to end one. A row holds one command, and the driver has one
      // pitch effect at a time: arpeggio first, then vibrato, then a local ADSR (which lasts for the note).
      const arp = inst?.arpeggio && inst.arpeggio.offsets.length > 1 ? inst.arpeggio : undefined;
      const baseAd = withAdsr ? undefined : baseAdsr.get(baseKey(inst, false));
      const localAdsr = inst && baseAd && inst.adsr.join(",") !== baseAd.join(",") ? inst.adsr : undefined;
      let command: number | undefined;
      if (effects) {
        const wanted: Array<() => number | undefined> = [];
        if (arp) wanted.push(() => arpCommand(arp));
        const slide = inst ? slideCommand(inst) : undefined;
        if (slide !== undefined) wanted.push(() => commandFor(0, (slide >> 8) & 255, slide & 255));
        if (inst?.vibrato) { const vib = vibratoInSemitones(inst.vibrato, fps, original); if (inst.vibrato.kind === "register") vibratoRegister++; wanted.push(() => vibratoCommand({ depthSemitones: vib.depth, rateHz: vib.rateHz })); }
        if (localAdsr) wanted.push(() => commandFor(8, (localAdsr[0] << 4) | localAdsr[1], (localAdsr[2] << 4) | localAdsr[3]));
        for (const make of wanted) {
          if (command === undefined) { command = make(); if (command !== undefined) continue; }
          commandsDropped++;
        }
      }
      rows[row] = { note: pitch - 12, instrument, ...(command === undefined ? {} : { command }) };
      const next = notes[ni + 1];
      const offRow = Math.max(row + 1, rowOf(frameOf(note.off.time)));
      const nextRow = next ? rowOf(frameOf(next.on.time)) : voiceRows;
      if (offRow < nextRow && offRow < voiceRows && rows[offRow]!.note === 0x7f) rows[offRow] = { note: 0, instrument: -1 };
    }
    grids[slotOf(voice)] = rows;
  }
  for (let slot = 0; slot < grids.length; slot++) grids[slot] ??= Array.from({ length: rowsIn(slot) }, () => ({ note: 0x7f, instrument: -1 }));
  // 0x7f marks "nothing here": a hold of the previous note (0x7E) or silence (0) depending on what precedes it.
  for (const rows of grids) {
    let sounding = false;
    for (const r of rows) {
      if (r.note === 0x7f) r.note = sounding ? 0x7e : 0;
      else sounding = r.note !== 0;
    }
  }
  if (dropped) warnings.push(`${dropped} note(s) fall on a row that already holds a note and are dropped.`);
  if (shifted) losses.push(loss(LossCode.PITCH_OCTAVE, "approx", `${shifted} notes are outside the SID Factory II range C#0 to B7 and were moved by octaves.`, { count: shifted }));
  if (glides) losses.push(loss(LossCode.GLIDE_DROPPED, "lost", `${glides} glides and portamento notes are exported as plain notes.`, { count: glides }));
  if (usedFilter) losses.push(loss(LossCode.FILTER_DROPPED, "lost", "Filter routing of instruments without a filter table is not exported.", { count: usedFilter }));
  if (filterDropped) losses.push(loss(LossCode.FILTER_DROPPED, "lost", `${filterDropped} filter table(s) do not fit the filter table of the driver and are not exported.`, { count: filterDropped }));
  if (!effects) losses.push(loss(LossCode.COMMAND_DROPPED, "lost", "Arpeggio, vibrato, slide and local ADSR commands are not exported: with them the score needs more sequences than the driver holds."));
  if (commandsDropped) losses.push(loss(LossCode.COMMAND_DROPPED, "lost", `${commandsDropped} effect command(s) (arpeggio, slide, vibrato or local ADSR) were dropped: a row holds one command, or the command or arpeggio table is full.`, { count: commandsDropped }));
  if (vibratoRegister) losses.push(loss(LossCode.BEND_APPROXIMATED, "approx", `${vibratoRegister} note(s) have a vibrato in register units (SIDWave depth_reg); it is converted to semitones at the pitch of the note for the driver's vibrato command.`, { count: vibratoRegister }));
  if (effects && clampedArps.size) losses.push(loss(LossCode.WAVETABLE_DROPPED, "approx", `${clampedArps.size} arpeggio(s) have offsets below the note or above 111 semitones, which the driver's arpeggio table cannot hold; those steps are limited to the range.`, { count: clampedArps.size }));
  if (slidesWritten) losses.push(loss(LossCode.BEND_APPROXIMATED, "approx", `${slidesWritten} slide(s) are written as wave table steps of whole semitones.`, { count: slidesWritten }));
  if (usedSlide) losses.push(loss(LossCode.SLIDE_DROPPED, "lost", "Instrument slides are not exported.", { count: usedSlide }));
  if (tooLong || droppedPrograms.size) losses.push(loss(LossCode.WAVETABLE_DROPPED, "lost", `The wavetable steps of ${tooLong + droppedPrograms.size} instrument(s) do not fit the driver's ${t.instr.rows} instruments or ${t.wave.rows} wave table rows; those instruments play their plain waveform.`, { count: tooLong + droppedPrograms.size }));
  if (waveApprox) losses.push(loss(LossCode.WAVETABLE_DROPPED, "approx", `${waveApprox} wavetable step(s) use a register pitch, a hold or a glide that the wave table cannot hold and play the note's pitch.`, { count: waveApprox }));
  const lowered = [...programs].filter(([i, p]) => p.lowered && !droppedPrograms.has(i)).length;
  if (lowered) losses.push(loss(LossCode.WAVETABLE_DROPPED, "approx", `${lowered} instrument(s) have wavetable steps below the note, which the driver's wave table cannot hold; those steps play the note itself.`, { count: lowered }));
  if (stepsApproximated) losses.push(loss(LossCode.PULSE_MODULATION, "approx", `${stepsApproximated} pulse or filter step(s) are rounded: an add per call is a whole number (pulse) or half the 12-bit step (filter), and a cadence is averaged.`, { count: stepsApproximated }));
  if (jumpsDropped) losses.push(loss(LossCode.PULSE_MODULATION, "lost", `${jumpsDropped} jump step(s) inside a pulse or filter table are not exported; only a jump at the end (a loop) is.`, { count: jumpsDropped }));
  losses.push(loss(LossCode.INSTRUMENT_SIMPLIFIED, "approx", "Hard restart settings, level and chip volume changes and the title and author are not exported; every instrument uses the hard restart of table row 0 with zero ADSR."));
  losses.push(loss(LossCode.TIMING_ROW_GRID, "approx", "Rows are whole multiples of the row length; note starts and ends are moved to the nearest row."));
  const offGrid = ownOrders?.filter((order) => order.error > 0) ?? [];
  if (offGrid.length) losses.push(loss(LossCode.TIMING_ROW_GRID, "approx", `The length or the loop point of ${offGrid.length} voice(s) is not on a row line; they are moved by up to ${Math.max(...offGrid.map((order) => order.error))} frame(s), so these voices drift against the others at every repeat.`, { count: offGrid.length }));
  if (chain.length > 1) losses.push(loss(LossCode.TEMPO_QUANTISED, "info", `The beat is not a whole number of rows of whole frames: the tempo table has ${chain.length} row lengths (${chain.join(", ")} frames) with the mean ${Math.round(rowFrames * 1000) / 1000} frames per row.`, { count: chain.length }));

  // Sequences: identical chunks share one sequence; the chunk length grows until the order lists and the sequence slots suffice.
  chosen = undefined;
  /** Packs the tracks cut at `cuts` (row indices per track, ascending, starting at 0): identical segments share a sequence. */
  const pack = (cuts: number[][], longest: number): typeof chosen => {
    const sequences: Uint8Array[] = [];
    const seen = new Map<string, number>();
    const lists: number[][] = [];
    for (const [v, rows] of grids.entries()) {
      const order: number[] = [];
      const c = cuts[v]!;
      if (c.length > song.music.orderListSize - 3) return undefined;
      for (let k = 0; k < c.length; k++) {
        const from = c[k]!, to = c[k + 1] ?? totalRows;
        const events: Sf2Event[] = [];
        for (let r = from; r < to; r++) { const x = rows[r] ?? { note: 0, instrument: -1 }; events.push({ instrument: x.instrument >= 0 ? x.instrument : 0x80, command: x.command ?? 0x80, note: x.note, tied: false }); }
        const packed = packSequence(events);
        if (packed.length > song.music.sequenceSize) return undefined;
        const id0 = Buffer.from(packed).toString("latin1");
        let id = seen.get(id0);
        if (id === undefined) { id = sequences.length; if (id >= song.music.sequenceCount) return undefined; sequences.push(packed); seen.set(id0, id); }
        order.push(id);
      }
      lists.push([0xa0, ...order, 0xff, 0x00]);
    }
    return { chunk: longest, sequences, lists };
  };
  /** Packs a score with `tracks`: every voice has its own entries, transpositions and loop position. */
  const packOwn = (orders: VoiceOrder[], longest: number): typeof chosen => {
    const eventsOf = (rows: Row[], transpose: number): Sf2Event[] => rows.map((x) => ({ instrument: x.instrument >= 0 ? x.instrument : 0x80, command: x.command ?? 0x80, note: isNote(x.note) ? x.note - transpose : x.note, tied: false }));
    const isNote = (note: number): boolean => note >= 1 && note <= 0x6f;
    const packed = packOrders(orders, {
      longest, sequences: song.music.sequenceCount,
      encode: (v, from, to, transpose) => {
        const bytes = packSequence(eventsOf(grids[v]!.slice(from, to), transpose));
        return bytes.length > song.music.sequenceSize ? undefined : bytes;
      },
      inRange: (v, from, to, transpose) => transpose >= -0x20 && transpose <= 0x4f && grids[v]!.slice(from, to).every((x) => !isNote(x.note) || isNote(x.note - transpose)),
      rest: () => packSequence(Array.from({ length: REST_ROWS }, () => ({ instrument: 0x80, command: 0x80, note: 0, tied: false }))),
    });
    if (!packed) return undefined;
    const lists = packed.lists.map(({ entries, loop }) => {
      const bytes: number[] = [];
      let current: number | undefined, position = 0;
      entries.forEach((entry, i) => {
        // The loop position is the transposition byte of its entry, because the transposition at the end of the list can be another one.
        if (i === loop) { position = bytes.length; current = undefined; }
        if (entry.transpose !== current) { bytes.push(0xa0 + entry.transpose); current = entry.transpose; }
        bytes.push(entry.sequence);
      });
      return [...bytes, 0xff, position];
    });
    return lists.some((bytes) => bytes.length > song.music.orderListSize) ? undefined : { chunk: longest, sequences: packed.sequences, lists };
  };
  if (ownOrders) {
    for (const longest of [64, 128, 256]) { chosen = packOwn(ownOrders, longest); if (chosen) break; }
    if (chosen) break;
    continue;
  }
  const uniform = (chunk: number): number[][] => grids.map(() => Array.from({ length: Math.ceil(totalRows / chunk) }, (_, k) => k * chunk));
  // 16, 32 and 64 rows first.
  for (const chunk of [16, 32, 64]) { chosen = pack(uniform(chunk), chunk); if (chosen) break; }
  if (!chosen) {
    // Repeated passages rarely start at multiples of a fixed length: the song's own sequences are whole bars (a bar of 16 ticks at
    // 2.75 frames per tick is 14.67 rows, so a bar does not take a power of two rows). Cut at every k-th bar start instead.
    for (const bars of [1, 2, 4, 8]) {
      const at = [...new Set(barStarts.filter((_, i) => i % bars === 0).map((f) => rowOf(Math.round(f))).filter((r) => r < totalRows))].sort((x, y) => x - y);
      if (at[0] !== 0) at.unshift(0);
      const longest = Math.max(...at.map((x, i) => (at[i + 1] ?? totalRows) - x));
      chosen = pack(grids.map(() => at), longest);
      if (chosen) break;
    }
  }
  if (chosen) break;
  }
  if (!chosen) throw new InterchangeLimitError(`the score needs more than ${song.music.sequenceCount} distinct sequences or more order list entries than the driver holds; a score whose beats are a whole number of frames long (125.3114 BPM on PAL is 24 frames per beat) repeats its sequences exactly, other tempos drift against the row grid and need many more`);
  let end = song.end;
  for (const [n, packed] of chosen.sequences.entries()) { const at = sequenceAddress(song, n); im.set(packed, at); end = Math.max(end, at + packed.length); }
  for (let v = 0; v < song.music.tracks; v++) {
    const at = orderListAddress(song, v);
    const bytes = chosen.lists[v]!;
    im.set(bytes, at);
    end = Math.max(end, at + bytes.length);
  }
  // The editor's own data (comments, preferences) is not written: clear the pointer so the editor does not read stale data.
  if (song.loadAddress <= 0x0ffb && end > 0x0ffc) { im[0x0ffb] = 0; im[0x0ffc] = 0; }
  song.end = end;
  return {
    bytes: writeSf2(song), driver: `${song.driver.major}.${String(song.driver.minor).padStart(2, "0")}.${String(song.driver.revision).padStart(2, "0")}`, framesPerRow: rowFrames, maxTimingErrorFrames: best, rows: totalRows, sequences: chosen.sequences.length,
    sequenceRows: chosen.chunk, instruments: instMap.size, voices: voices.length, losses: uniqueLosses(losses), warnings,
  };
}
