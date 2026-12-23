// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// CheeseCutter 2.x export: three voices of a score, or six with a driver of the stereo editor, as a .ct song file. SIDWave does not contain
// CheeseCutter's player. The caller supplies it as `driver`: either a .ct file (its player and memory layout are reused and
// its song data is cleared) or the raw player binary of CheeseCutter (a PRG with load address $0E00). The output embeds that
// driver, so it is the driver file's licence (GPL-2.0) that applies to the .ct file, as for any song saved by CheeseCutter.

import type { ParsedSidwave } from "../sidwave.js";
import { exportEvents, type EventExportOptions, type ExportedInstrument, type ExportedNote, type ExportedWaveStep } from "./events.js";
import { InterchangeLimitError } from "./errors.js";
import { trackerVoices } from "./trackerVoices.js";
import { LossCode, loss } from "./loss.js";
import { filterTable, perCall, programOf, pulseTable, slideCommand, uniqueLosses, vibratoInSemitones, waveSteps, type ExportLoss, type FlatTable, type FlatWave } from "./exportPrograms.js";
import { gridFromFrames, planRowGrid } from "./rowGrid.js";
import { REST_ROWS, packOrders, silentOrder, voiceOrder, type PackedList } from "./trackOrder.js";
import type { FilterStep, InstrumentProgram, ProgramVibrato, PulseStep } from "./program/model.js";
import { CT, CheeseCutterError, emptyOrderList, isStereoCt, parseCheeseCutter, tableAt, writeCheeseCutter, type CtSong } from "./cheesecutter.js";

export interface CheeseCutterExportOptions extends EventExportOptions {
  /** Bytes of a CheeseCutter .ct file or of the raw player binary. Required. */
  driver: Uint8Array;
}

export interface CheeseCutterExportResult {
  bytes: Uint8Array;
  /** Video frames per row (the song speed is this value minus one). */
  framesPerRow: number;
  multiplier: number;
  maxTimingErrorFrames: number;
  rows: number;
  sequences: number;
  sequenceRows: number;
  instruments: number;
  voices: number;
  driver: "ct-file" | "player-binary";
  losses: ExportLoss[];
  warnings: string[];
}

const WAVE_BITS: Record<string, number> = { triangle: 0x10, tri: 0x10, sawtooth: 0x20, saw: 0x20, pulse: 0x40, noise: 0x80 };
const INITIAL_SEQ = [0xf0, 0xf0, 0x60, 0x00, 0xbf];

function waveByte(inst: InstrumentProgram): number {
  let byte = 0;
  for (const part of inst.waveform.split("+")) byte |= WAVE_BITS[part] ?? 0;
  if (byte === 0) byte = 0x40;
  if (inst.ring) byte |= 0x04;
  if (inst.sync) byte |= 0x02;
  return byte;
}

/**
 * Wave rows of a wavetable program. A step is a row (note column: offset or absolute note; wave column: the waveform byte with the
 * gate bit). The player holds a row for one call unless the next row has a wave column of 1 to 15, which is a delay of that many
 * calls (plus the one of the delay row itself). The first call of every note writes the instrument's restart waveform at the
 * pitch of the note before, and the program starts on the next call. A first step with the gate on therefore gives up one call
 * to the restart waveform (`restart`); without that the whole program would play one call late. The pitch of that step is not
 * heard on the first call.
 */
function waveProgram(inst: InstrumentProgram, wave: FlatWave, baseWave: number): { rows: Array<[number, number]>; loop?: number; restart?: number; lowered: boolean } | undefined {
  const steps = wave.steps.map((step) => ({ ...step, calls: Math.max(1, step.calls) }));
  let loopStep = wave.loop;
  const byteOf = (step: ExportedWaveStep): number => {
    let byte = 0;
    if (step.waveform) for (const part of step.waveform.split("+")) byte |= WAVE_BITS[part] ?? 0;
    if (byte === 0) byte = baseWave & 0xf0;
    if (step.ring ?? (!step.waveform && inst.ring)) byte |= 0x04;
    if (step.sync ?? (!step.waveform && inst.sync)) byte |= 0x02;
    if (step.test) byte |= 0x08;
    if (step.gate) byte |= 0x01;
    return byte;
  };
  let restart: number | undefined;
  const first = steps[0];
  if (first?.gate) {
    restart = byteOf(first);
    // A program that loops to its first step keeps its period: the call given to the restart moves to the end of the loop.
    if (loopStep === 0) steps.push({ ...first, calls: 1 });
    // A single step that is held forever stays in the program.
    if (loopStep === 0 || steps.length > 1 || first.calls > 1) {
      first.calls--;
      if (first.calls === 0) { steps.shift(); if (loopStep) loopStep--; }
    }
  }
  if (steps.length === 0) return undefined;
  const rows: Array<[number, number]> = [];
  const startOf: number[] = [];
  let lowered = false;
  for (const step of steps) {
    startOf.push(rows.length);
    const byte = byteOf(step);
    if (step.absolute === undefined && (step.offset ?? 0) < 0) lowered = true;
    const trans = step.absolute !== undefined ? 0x80 | Math.max(0, Math.min(0x5e, step.absolute - 12)) : Math.max(0, Math.min(0x5f, step.offset ?? 0));
    let remaining = step.calls;
    while (remaining > 0) {
      if (remaining === 1) { rows.push([trans, byte]); remaining = 0; } else if (remaining === 2) { rows.push([trans, byte], [trans, byte]); remaining = 0; } else {
        const delay = Math.min(15, remaining - 2);
        rows.push([trans, byte], [trans, delay]);
        remaining -= delay + 2;
      }
    }
    if (rows.length > 200) return undefined;
  }
  const loop = loopStep === undefined ? undefined : startOf[loopStep];
  return { rows, ...(loop === undefined ? {} : { loop }), ...(restart === undefined ? {} : { restart }), lowered };
}

/** Pulse width as the nibble-swapped byte of a pulse table entry: `$48` is `$8400`, so only the top eight bits of the width are kept. */
const pulseInit = (width: number): number => { const w = Math.max(0, Math.min(4095, Math.round(width))); return ((w >> 8) & 0x0f) | (w & 0xf0); };

export interface CtTableEntries {
  /** Four bytes per entry: duration (and direction), add or resonance, initial value, next entry. */
  entries: number[][];
  /** Steps whose value or timing the entries only approximate. */
  approximated: number;
}

/**
 * Pulse program entries (4 bytes: duration and direction, add, initial value, next). The player adds the entry's `add` on every call
 * of the entry, the call that starts it included, and an entry lasts duration + 1 calls. A `set` step is an entry with the width as
 * initial value and add 0; an `add` step is an entry without an initial value. `base` is the table index of the first entry (entry 0
 * is the player's stop entry). The last entry continues at the loop step, or stops.
 */
export function ctPulseEntries(program: InstrumentProgram, table: FlatTable<PulseStep>, base: number): CtTableEntries {
  const entries: number[][] = [];
  const starts: number[] = [];
  let approximated = 0;
  table.steps.forEach((step, i) => {
    starts[i] = entries.length;
    let remaining = Math.max(1, step.calls);
    let init = step.set !== undefined ? pulseInit(step.set) : i === 0 && !table.continue ? pulseInit(program.pulseWidth) : 0xff;
    let add = 0, sign = 0;
    if (step.set === undefined) {
      const per = perCall(step);
      const magnitude = Math.round(Math.abs(per));
      if (step.cadence && step.cadence > 1 || Math.abs(per) !== magnitude) approximated++;
      if (magnitude > 255) approximated++;
      add = Math.min(255, magnitude);
      sign = per < 0 ? 0x80 : 0;
    }
    while (remaining > 0) {
      const duration = Math.min(127, remaining - 1);
      entries.push([sign | duration, add, init, 0]);
      remaining -= duration + 1;
      init = 0xff;
    }
  });
  if (entries.length) entries[entries.length - 1]![3] = table.loop === undefined ? 0x7f : base + starts[table.loop]!;
  return { entries, approximated };
}

/**
 * Filter program entries. The player starts an entry on one call without adding, then adds `2 * add` (11-bit cutoff units) on each of
 * the following `duration` calls, so an entry lasts duration + 1 calls. An entry whose first byte has bit 7 also sets the filter type
 * (bits 4 to 6) and writes its second byte (resonance and the voices routed) to $D417; it lasts one call.
 *
 * Every step becomes entries that start at the cutoff the step has at its first call (the initial value keeps the top eight bits), so
 * a sweep that goes up and down returns to the same value on each pass. A loop whose cutoff differs from one pass to the next
 * (a sweep that keeps rising) writes no initial value inside the loop, which gives the player's own timing: one call without add per entry.
 * `mask` is the set of voices that play the instrument (bit 0 is the first voice).
 */
export function ctFilterEntries(table: FlatTable<FilterStep>, mask: number, base: number): CtTableEntries {
  const entries: number[][] = [];
  const starts: number[] = [];
  let approximated = 0;
  const clamp = (v: number): number => Math.max(0, Math.min(2047, v));
  const simulate = (from: number, to: number, start: number): number => {
    let cur = start;
    for (let i = from; i < to; i++) { const s = table.steps[i]!; cur = s.cutoff !== undefined ? clamp(s.cutoff) : clamp(cur + perCall(s) * Math.max(1, s.calls)); }
    return cur;
  };
  // Cutoff at the first call of every step, and whether the loop returns to the cutoff it started from.
  let drifts = false;
  if (table.loop !== undefined) {
    const atLoop = simulate(0, table.loop, 0);
    const afterCycle = simulate(table.loop, table.steps.length, atLoop);
    drifts = Math.abs(afterCycle - atLoop) >= 8;
  }
  let type = 0x10, resonance = 0, cur = 0;
  const init = (): number => Math.min(0xfe, Math.round(cur / 8));
  table.steps.forEach((step, i) => {
    starts[i] = entries.length;
    const useInit = !(drifts && i >= table.loop!);
    const calls = Math.max(1, step.calls);
    if (step.cutoff !== undefined) {
      cur = clamp(step.cutoff);
      if (step.type !== undefined) type = step.type & 0x70;
      if (step.resonance !== undefined) resonance = step.resonance & 15;
      entries.push([0x80 | type, (resonance << 4) | (mask & 15), useInit ? init() : 0xff, 0]);
      let remaining = calls - 1;
      while (remaining > 0) {
        const duration = Math.min(127, remaining - 1);
        entries.push([duration, 0, useInit ? init() : 0xff, 0]);
        remaining -= duration + 1;
      }
      return;
    }
    const per = perCall(step);
    if (step.cadence && step.cadence > 1) approximated++;
    let remaining = calls;
    while (remaining > 0) {
      const chunk = Math.min(128, remaining);
      if (chunk === 1) {
        // One call cannot both start an entry and add: the entry sets the cutoff of that call.
        cur = clamp(cur + per);
        entries.push([0, 0, useInit ? init() : 0xff, 0]);
        if (!useInit && per !== 0) approximated++;
      } else {
        const b1 = Math.max(-128, Math.min(127, Math.round((per * chunk) / ((chunk - 1) * 2))));
        if (Math.abs(b1 * 2 * (chunk - 1) - per * chunk) > Math.max(2, Math.abs(per * chunk) * 0.05)) approximated++;
        entries.push([chunk - 1, b1 & 0xff, useInit ? init() : 0xff, 0]);
        cur = clamp(cur + per * chunk);
      }
      remaining -= chunk;
    }
  });
  if (entries.length) entries[entries.length - 1]![3] = table.loop === undefined ? 0x7f : base + starts[table.loop]!;
  return { entries, approximated };
}

/** Throws unless every area the export writes lies inside the memory image of the driver. */
function checkWritableTables(song: CtSong): void {
  const O = CT.OFS;
  for (const [index, length, what] of [[O.sequenceLow, 128, "sequence low byte"], [O.sequenceHigh, 128, "sequence high byte"], [O.arpeggioFirst, 512, "wave"], [O.instrumentTable, 512, "instrument"], [O.commandTable, 256, "command"],
    [O.pulseProgram, 256, "pulse"], [O.filterProgram, 256, "filter"], [O.chordNotes, 128, "chord"], [O.chordStarts, 32, "chord index"], [O.songTable, 256, "song"],
    [O.orderListVoice1, 1024, "track 1"], [O.orderListVoice2, 1024, "track 2"], [O.orderListVoice3, 1024, "track 3"], [O.editorActive, 1, "editor flag"],
    ...(isStereoCt(song) ? [0, 1, 2].map((v) => [O.orderListVoice4 + v, 1024, `track ${v + 4}`]) : [])] as Array<[number, number, string]>) tableAt(song, index, length, what);
}

/** Turns the driver bytes into a song template: a parsed .ct file, or a memory image built around the raw player. */
export function driverTemplate(driver: Uint8Array): { song: CtSong; kind: "ct-file" | "player-binary" } {
  if (driver.length >= 3 && String.fromCharCode(driver[0]!, driver[1]!, driver[2]!) === CT.MAGIC) {
    const parsed = parseCheeseCutter(driver);
    checkWritableTables(parsed);
    return { song: parsed, kind: "ct-file" };
  }
  if (driver.length < 0x1000 || driver.length > CT.IMAGE) throw new CheeseCutterError(`the driver file has ${driver.length} bytes; it is neither a .ct file nor a CheeseCutter player binary`);
  if (driver[0] !== 0x00 || driver[1] !== 0x0e) throw new CheeseCutterError("the driver file is not a CheeseCutter player binary (a PRG with load address $0E00)");
  const image = new Uint8Array(CT.IMAGE);
  if (driver.length - 2 + 0x0e00 > CT.IMAGE) throw new CheeseCutterError("the player binary does not fit in the 64 KiB image");
  image.set(driver.subarray(2), 0x0e00);
  const pointers: number[] = [];
  for (let i = 0; i < CT.PTR_COUNT; i++) pointers.push(image[CT.PTR_TABLE + i * 2]! | (image[CT.PTR_TABLE + i * 2 + 1]! << 8));
  // The player of the stereo editor names itself in its version text ("cc4.07s"); the mono player has no "s".
  const stereo = /cc\d+\.\d+s/.test(String.fromCharCode(...driver.subarray(2, 0x1000)).toLowerCase());
  const song: CtSong = {
    version: stereo ? 129 : 12, ...(stereo ? { second: { sidModel: 1, fppres: 0 } } : {}), clock: 0, multiplier: 1, sidModel: 1, fppres: 0, speeds: new Uint8Array(32).fill(5), highlight: 4, highlightOffset: 0,
    title: "", author: "", release: "", message: "", instrumentNames: [], image, pointers,
    orderLists: Array.from({ length: CT.SUBTUNES }, () => [emptyOrderList(), emptyOrderList(), emptyOrderList()]), trailer: new Uint8Array(0),
  };
  const O = CT.OFS;
  checkWritableTables(song);
  for (let n = 0; n < CT.SEQUENCES; n++) {
    const p = image[pointers[O.sequenceLow]! + n]! | (image[pointers[O.sequenceHigh]! + n]! << 8);
    if (p + CT.SEQ_BYTES > CT.IMAGE || p === 0) throw new CheeseCutterError("the player binary does not contain the sequence pointer tables of a CheeseCutter 2.x player");
  }
  return { song, kind: "player-binary" };
}

/** Clears every song data area of the template image (sequences, tables, order lists) and keeps the player. */
function clearSongData(song: CtSong): void {
  const O = CT.OFS, im = song.image, p = song.pointers;
  for (let n = 0; n < CT.SEQUENCES; n++) {
    const at = im[p[O.sequenceLow]! + n]! | (im[p[O.sequenceHigh]! + n]! << 8);
    im.fill(0, at, at + CT.SEQ_BYTES);
    im.set(INITIAL_SEQ, at);
  }
  im.fill(0, p[O.arpeggioFirst]!, p[O.arpeggioFirst]! + 512);
  im.fill(0, p[O.instrumentTable]!, p[O.instrumentTable]! + 512);
  im.fill(0, p[O.commandTable]!, p[O.commandTable]! + 256);
  for (const index of [O.pulseProgram, O.filterProgram]) { im.fill(0, p[index]!, p[index]! + 256); im.set([0x7f, 0x00, 0xff, 0x7f], p[index]!); }
  im.fill(0, p[O.chordNotes]!, p[O.chordNotes]! + 128);
  im.fill(0, p[O.chordStarts]!, p[O.chordStarts]! + 32);
  im.fill(0, p[O.songTable]!, p[O.songTable]! + 256);
  song.orderLists = Array.from({ length: CT.SUBTUNES }, () => [emptyOrderList(), emptyOrderList(), emptyOrderList()]);
  song.speeds = new Uint8Array(32).fill(5);
  song.instrumentNames = [];
}

/** Exports one song of a score as a CheeseCutter 2.x file. See doc/interchange.md for the mapping and losses. */
export function exportCheeseCutter(doc: ParsedSidwave, options: CheeseCutterExportOptions): CheeseCutterExportResult {
  try {
    return writeSong(doc, options, false);
  } catch (error) {
    // Most scores fit without reserved rows, and then keep every wave program.
    if (!(error instanceof InterchangeLimitError) || error.message !== WAVE_TABLE_FULL) throw error;
    return writeSong(doc, options, true);
  }
}

const WAVE_TABLE_FULL = "the wave tables of the instruments do not fit the 255 rows of a CheeseCutter wave table";

/** `reserveWaveRows` keeps wave table rows free for the instruments that follow, at the cost of their longer wave programs. */
function writeSong(doc: ParsedSidwave, options: CheeseCutterExportOptions, reserveWaveRows: boolean): CheeseCutterExportResult {
  if (!options.driver || options.driver.length === 0) throw new RangeError("a CheeseCutter driver is required: pass a .ct file or the player binary (--driver <file>)");
  const { song, kind } = driverTemplate(options.driver);
  const score = exportEvents(doc, options);
  const losses: ExportLoss[] = [...score.losses];
  const warnings: string[] = [];
  const O = CT.OFS, im = song.image, p = song.pointers;
  clearSongData(song);

  const frameRate = score.mode === "PAL" ? 985248 / 19656 : 1022727 / 17030;
  const multiplier = Math.max(1, Math.round(score.callRate / frameRate));
  if (multiplier > 4) throw new InterchangeLimitError(`the score runs the player ${multiplier} times per frame; CheeseCutter export supports up to 4`);
  const stereo = isStereoCt(song);
  const selected = trackerVoices(score.voices, { chosen: options.voiceIds !== undefined, capacity: stereo ? 6 : 3, mono: "the player of the driver has three voices; a driver of the stereo editor (CheeseCutter 2.9-2SID) has six.", drumsLast: true });
  const { voices } = selected;
  // The player of the stereo editor always has six voices; those without notes rest.
  const channels = stereo ? 6 : 3;
  const slotOf = (v: number): number => selected.slots[v]!;
  losses.push(...selected.losses);
  if (voices.length === 0) throw new RangeError("the score has no voice to export");
  const frameOf = (seconds: number): number => Math.round(seconds * frameRate);
  const frames: number[] = [];
  for (const v of voices) for (const n of v.notes) frames.push(frameOf(n.on.time), frameOf(n.off.time));
  frames.push(frameOf(score.durationSeconds));
  // Row grid: a constant row length, or a repeating list of row lengths (the speed list of the player) that keeps the tempo.
  // A document with a frame grid (as the importers write it) is exported with its own row lengths.
  const documentGrid = doc.tempoGrid && multiplier === 1 ? gridFromFrames(doc.tempoGrid.frames, frames, Math.round(score.durationSeconds * frameRate), 3, 12) : undefined;
  const grid = documentGrid ?? planRowGrid(score, frames, { minRow: 3, maxRow: 12, maxChain: 100, frameRate });
  const rowFrames = grid.rowFrames, best = grid.error;
  if (best > 1) warnings.push(`No row length from 3 to 12 frames fits every note start and end; ${grid.chain[0]} frames per row leaves an error of up to ${best} frames.`);
  const totalRows0 = grid.totalRows;
  const rowOf = (frame: number): number => grid.rowOf(frame);
  // A score with `tracks` has an order list per voice; the voices of any other score share one length and one cut.
  const frameAt = (row: number): number => grid.starts?.[row] ?? row * grid.chain[0]!;
  const tracked = new Map(voices.map((voice, v) => [slotOf(v), voiceOrder(doc, voice, { song: options.song, rowOf, frameAt, frameRate })] as const));
  const ownOrders = [...tracked.values()].some(Boolean) ? Array.from({ length: channels }, (_, slot) => tracked.get(slot) ?? silentOrder()) : undefined;

  // Instruments: one CheeseCutter instrument per score instrument (and drum kit entry).
  const exported = new Map(score.instruments.map((i) => [i.index, i]));
  const instMap = new Map<string, number>();
  const offsetColumn = im.subarray(p[O.arpeggioFirst]!, p[O.arpeggioFirst]! + 256), waveColumn = im.subarray(p[O.arpeggioSecond]!, p[O.arpeggioSecond]! + 256);
  const instTable = im.subarray(p[O.instrumentTable]!, p[O.instrumentTable]! + 512);
  // Voices that play each instrument: the filter program routes them (its second byte holds the voice mask).
  const voiceMask = new Map<number, number>();
  voices.forEach((voice, v) => { for (const n of voice.notes) voiceMask.set(n.instrument, (voiceMask.get(n.instrument) ?? 0) | (1 << slotOf(v) % 3)); });
  const pulseTab = im.subarray(p[O.pulseProgram]!, p[O.pulseProgram]! + 256), filterTab = im.subarray(p[O.filterProgram]!, p[O.filterProgram]! + 256);
  const pulseStarts = new Map<string, number>(), filterStarts = new Map<string, number>();
  let pulseUsed = 1, filterUsed = 1;
  const putEntries = (table: Uint8Array, entries: number[][], at: number): void => { entries.forEach((e, k) => table.set(e, (at + k) * 4)); };
  let wlen = 1;
  let usedFilter = 0, vibratoNotes = 0, usedSlide = 0, pulseDropped = 0, filterDropped = 0, wavetableDropped = 0, negativeOffsets = 0, approximatedSteps = 0, droppedJumps = 0, wavePitchApprox = 0;
  const commandIds = new Map<string, number>();
  let commandRows = 1;
  const callRate = frameRate * multiplier;
  /** The row of the command table that holds a command, shared by equal commands; undefined when the table is full. */
  const commandRow = (type: number, hi: number, lo: number): number | undefined => {
    const key = `${type}:${hi}:${lo}`;
    let id = commandIds.get(key);
    if (id !== undefined) return id;
    if (commandRows >= 64) return undefined;
    id = commandRows++;
    commandIds.set(key, id);
    const table = im.subarray(p[O.commandTable]!, p[O.commandTable]! + 256);
    table[id] = type; table[0x40 + id] = hi; table[0x80 + id] = lo;
    return id;
  };
  /** Command table row of a vibrato (type 2): the second byte has the feel (0), the third the frequency in its high nibble (calls per half period - 1) and the depth divider in its low nibble. */
  const vibratoCommand = (source: ProgramVibrato, midi: number): number | undefined => {
    const vibrato = vibratoInSemitones(source, callRate, midi);
    const frq = Math.max(1, Math.min(16, Math.round(callRate / (2 * Math.max(0.05, vibrato.rateHz)))));
    const amp = Math.max(0, Math.min(15, Math.round(Math.log2(frq / Math.max(0.01, vibrato.depth))) - 1));
    const lo = ((frq - 1) << 4) | amp;
    return commandRow(2, 0, lo);
  };
  const names: string[] = [];
  const instrumentFor = (note: ExportedNote): number => {
    const key = `${note.instrument}:${note.percussion ? note.drum ?? "" : ""}`;
    let id = instMap.get(key);
    if (id !== undefined) return id;
    const inst = exported.get(note.instrument);
    const program = inst ? programOf(inst) : undefined;
    id = instMap.size;
    if (id >= CT.INSTRUMENTS) throw new InterchangeLimitError(`the score uses more than ${CT.INSTRUMENTS} instruments`);
    instMap.set(key, id);
    const wave = program ? waveByte(program) : 0x40;
    const ad = program ? (program.adsr[0] << 4) | program.adsr[1] : 0x09;
    const sr = program ? (program.adsr[2] << 4) | program.adsr[3] : 0xa4;
    const arp = program?.arpeggio && program.arpeggio.offsets.length > 1 ? program.arpeggio : undefined;
    // Wave program. A wavetable of the instrument becomes wave rows (a step that holds for several calls is a row followed by a
    // delay row); otherwise one row per arpeggio tone with a jump back to the first, or a stop row after a single row.
    // In the second attempt: the instruments after this one need at least a waveform row and a stop row each.
    const reserved = reserveWaveRows ? 2 * Math.max(0, exported.size - id - 1) : 0;
    const fitted = (flat: FlatWave | undefined) => {
      const written = flat ? waveProgram(program!, flat, wave) : undefined;
      return { flat, written: written && wlen + written.rows.length + 1 + reserved > 255 ? undefined : written };
    };
    let { flat: flatWave, written: wprogram } = fitted(program && !arp ? waveSteps(program, { slide: slideCommand(program) === undefined }) : undefined);
    // A slide that moves steps below the note, or that makes the program too long, is left out of the program of the instrument.
    if (program?.wave && flatWave?.slide && (!wprogram || wprogram.lowered)) ({ flat: flatWave, written: wprogram } = fitted(waveSteps(program, { slide: false })));
    if (flatWave && !wprogram) wavetableDropped++;
    if (flatWave && wprogram) wavePitchApprox += flatWave.approximated;
    const rows: Array<[number, number]> = wprogram ? wprogram.rows : [];
    if (wprogram?.lowered || arp?.offsets.some((offset) => offset < 0)) negativeOffsets++;
    if (!wprogram) {
      if (arp) for (const [k, offset] of arp.offsets.entries()) rows.push([Math.max(0, Math.min(0x5f, offset)), k === 0 ? wave | 1 : 0]);
      else rows.push([0x00, wave | 1]);
    }
    if (wlen + rows.length + 1 > 255) throw new InterchangeLimitError(WAVE_TABLE_FULL);
    const start = wlen;
    for (const [trans, w] of rows) { offsetColumn[wlen] = trans; waveColumn[wlen] = w; wlen++; }
    if (wprogram?.loop !== undefined) { offsetColumn[wlen] = 0x7f; waveColumn[wlen] = start + wprogram.loop; } else if (arp) { offsetColumn[wlen] = 0x7f; waveColumn[wlen] = start; } else { offsetColumn[wlen] = 0x7e; waveColumn[wlen] = 0; }
    wlen++;
    const arpDelay = arp && !wprogram ? Math.max(0, Math.min(15, arp.callsPerStep - 1)) : 0;

    // Pulse: a pulse table becomes pulse program entries. A fixed width that the top nibble holds is written in the instrument,
    // any other width as a program entry that sets it.
    let pulseByte = 0;
    const flatPulse = program ? pulseTable(program) : undefined;
    const fixedWidth = Math.max(1, Math.min(4095, program?.pulseWidth ?? 2048));
    const usesPulse = (wave & 0x40) !== 0 || flatPulse !== undefined;
    if (usesPulse) {
      const entry = flatPulse ? undefined : [[0x7f, 0, ((fixedWidth >> 8) & 0x0f) | (fixedWidth & 0xf0), 0x7f]];
      if (!flatPulse && (fixedWidth & 0xff) === 0) pulseByte = 0x80 | ((fixedWidth >> 8) & 0x0f);
      else {
        const encoded = flatPulse ? ctPulseEntries(program!, flatPulse, pulseUsed) : { entries: entry!, approximated: 0 };
        const key = JSON.stringify(encoded.entries.map((e) => [e[0], e[1], e[2], e[3] === 0 || e[3] === 0x7f ? e[3] : e[3]! - pulseUsed]));
        let at = pulseStarts.get(key);
        if (at === undefined && pulseUsed + encoded.entries.length <= 64) {
          at = pulseUsed;
          putEntries(pulseTab, encoded.entries, at);
          pulseUsed += encoded.entries.length;
          pulseStarts.set(key, at);
          approximatedSteps += encoded.approximated;
          droppedJumps += flatPulse?.droppedJumps ?? 0;
        }
        if (at !== undefined) pulseByte = at; else { pulseDropped++; pulseByte = (wave & 0x40) !== 0 ? 0x80 | ((fixedWidth >> 8) & 0x0f) : 0; }
      }
    }

    // Filter program.
    let filterByte = 0;
    const flatFilter = program ? filterTable(program) : undefined;
    if (flatFilter) {
      const mask = voiceMask.get(note.instrument) ?? 1;
      const encoded = ctFilterEntries(flatFilter, mask, filterUsed);
      const key = JSON.stringify([mask, encoded.entries.map((e) => [e[0], e[1], e[2], e[3] === 0 || e[3] === 0x7f ? e[3] : e[3]! - filterUsed])]);
      let at = filterStarts.get(key);
      if (at === undefined && filterUsed + encoded.entries.length <= 64) {
        at = filterUsed;
        putEntries(filterTab, encoded.entries, at);
        filterUsed += encoded.entries.length;
        filterStarts.set(key, at);
        approximatedSteps += encoded.approximated;
        droppedJumps += flatFilter.droppedJumps;
      }
      if (at !== undefined) filterByte = at; else filterDropped++;
    } else if (program?.filterRoute.filtered) usedFilter++;

    instTable[0 * CT.INSTRUMENTS + id] = ad;
    instTable[1 * CT.INSTRUMENTS + id] = sr;
    instTable[2 * CT.INSTRUMENTS + id] = 0x80 | arpDelay;
    instTable[3 * CT.INSTRUMENTS + id] = (wprogram?.restart ?? wave) | 1;
    instTable[4 * CT.INSTRUMENTS + id] = filterByte;
    instTable[5 * CT.INSTRUMENTS + id] = pulseByte;
    instTable[6 * CT.INSTRUMENTS + id] = 0;
    instTable[7 * CT.INSTRUMENTS + id] = start;
    names[id] = (inst?.name ?? `inst ${note.instrument}`).replace(/^lib:/, "").slice(0, 31);
    if (program && slideCommand(program) !== undefined) { /* written on the rows of its notes */ } else if (program?.slide && !(flatWave?.slide && wprogram && !flatWave.steps.some((step) => (step.offset ?? 0) < 0))) usedSlide++;
    else if (program?.slide) slidesWritten++;
    return id;
  };

  // Rows per voice (note value 0 holds, 1 releases the gate, 3.. a note; MIDI note = 12 + value).
  const maxMidi = 12 + 0x5e;
  interface Row { note: number; instrument: number; tied?: boolean; command?: number }
  const grids: Row[][] = [];
  let shifted = 0, glides = 0, dropped = 0, vibratoDelayed = 0, vibratoUnwritten = 0, vibratoRegister = 0, slidesWritten = 0;
  for (const [index, voice] of voices.entries()) {
    const v = slotOf(index);
    const voiceRows = ownOrders?.[v]!.rows ?? totalRows0;
    const rows: Row[] = Array.from({ length: voiceRows }, () => ({ note: 0, instrument: -1 }));
    const notes = [...voice.notes].sort((a, b) => a.on.tick - b.on.tick || a.id - b.id);
    let previous = -1;
    for (const [ni, note] of notes.entries()) {
      const row = Math.min(voiceRows - 1, rowOf(frameOf(note.on.time)));
      let pitch = note.pitch;
      const original = pitch;
      while (pitch < 15) pitch += 12;
      while (pitch > maxMidi) pitch -= 12;
      if (pitch !== original) shifted++;
      if (note.effects?.bend) glides++;
      if (rows[row]!.note !== 0) { dropped++; continue; }
      // A legato note that changes the pitch is a tie note: pitch and instrument change without a new envelope. A tie note at the
      // same pitch would only lengthen the note before it, so such a note keeps its own start.
      const instrument = instrumentFor(note);
      rows[row] = { note: pitch - 12, instrument, ...(note.effects?.legato && previous >= 0 && previous !== pitch - 12 ? { tied: true } : {}) };
      previous = pitch - 12;
      const next = notes[ni + 1];
      const offRow = Math.max(row + 1, rowOf(frameOf(note.off.time)));
      const nextRow = next ? rowOf(frameOf(next.on.time)) : voiceRows;
      if (offRow < nextRow && offRow < voiceRows && rows[offRow]!.note === 0) rows[offRow] = { note: 1, instrument: -1 };
      // Vibrato: a command on the note's row. A command on a later row would make the importer read a second, legato note, so the
      // start delay of the vibrato is not kept.
      const source = exported.get(note.instrument);
      const vibrato = source ? programOf(source).vibrato : undefined;
      const slide = source ? slideCommand(programOf(source)) : undefined;
      if (slide !== undefined) {
        const command = commandRow(slide > 0 ? 0 : 1, Math.abs(slide) >> 8, Math.abs(slide) & 255);
        if (command === undefined) usedSlide++; else rows[row]!.command = command;
      }
      if (vibrato) {
        const command = vibratoCommand(vibrato, original);
        if (command === undefined) vibratoUnwritten++;
        else { rows[row]!.command = command; vibratoNotes++; if (vibrato.delayCalls > 0) vibratoDelayed++; if (vibrato.kind === "register") vibratoRegister++; }
      }
    }
    // A row without an event keeps the state of the row before it. At the loop point that can be the last note of the song, so
    // a voice that is silent there releases it.
    const loopRow = ownOrders?.[v]!.loopRow ?? 0;
    const before = rows.slice(0, loopRow).reverse().find((x) => x.note !== 0);
    if (ownOrders && loopRow < voiceRows && rows[loopRow]!.note === 0 && (!before || before.note === 1)) rows[loopRow] = { note: 1, instrument: -1 };
    grids[v] = rows;
  }
  for (let v = 0; v < channels; v++) grids[v] ??= Array.from({ length: ownOrders?.[v]!.rows ?? totalRows0 }, () => ({ note: 0, instrument: -1 }));
  if (dropped) warnings.push(`${dropped} note(s) fall on a row that already holds a note and are dropped.`);
  if (shifted) losses.push(loss(LossCode.PITCH_OCTAVE, "approx", `${shifted} notes are outside the CheeseCutter range D#0 to A#7 and were moved by octaves.`, { count: shifted }));
  if (glides) losses.push(loss(LossCode.GLIDE_DROPPED, "lost", `${glides} glides and portamento notes are exported as plain notes.`, { count: glides }));
  if (usedFilter) losses.push(loss(LossCode.FILTER_DROPPED, "lost", "Filter routing of instruments without a filter table is not exported.", { count: usedFilter }));
  if (filterDropped) losses.push(loss(LossCode.FILTER_DROPPED, "lost", `${filterDropped} filter table(s) do not fit the 63 entries of the filter program and are not exported.`, { count: filterDropped }));
  if (vibratoDelayed) losses.push(loss(LossCode.BEND_APPROXIMATED, "approx", `${vibratoDelayed} vibrato(s) start after a delay in the score; the command table has no delay, so they start with the note.`, { count: vibratoDelayed }));
  if (vibratoUnwritten) losses.push(loss(LossCode.VIBRATO_DROPPED, "lost", `${vibratoUnwritten} vibrato(s) cannot be written (the command table is full) and are not exported.`, { count: vibratoUnwritten }));
  if (vibratoRegister) losses.push(loss(LossCode.BEND_APPROXIMATED, "approx", `${vibratoRegister} vibrato(s) in register units (SIDWave depth_reg) are converted to semitones at the pitch of each note.`, { count: vibratoRegister }));
  if (vibratoNotes) losses.push(loss(LossCode.BEND_APPROXIMATED, "approx", "Vibrato fade is not kept; a vibrato is one command per note with the depth and rate rounded to the steps of the command table.", { count: vibratoNotes }));
  if (slidesWritten) losses.push(loss(LossCode.BEND_APPROXIMATED, "approx", `${slidesWritten} slide(s) are written as wave table steps of whole semitones.`, { count: slidesWritten }));
  if (usedSlide) losses.push(loss(LossCode.SLIDE_DROPPED, "lost", "Instrument slides are not exported (a CheeseCutter wave table adds semitones only upwards, so a slide that starts below the note cannot be written as wave steps, and a slide in register units needs a free row of the command table).", { count: usedSlide }));
  if (wavetableDropped) losses.push(loss(LossCode.WAVETABLE_DROPPED, "lost", `${wavetableDropped} wavetable program(s) do not fit the wave table and are exported as their waveform.`, { count: wavetableDropped }));
  if (wavePitchApprox) losses.push(loss(LossCode.WAVETABLE_DROPPED, "approx", `${wavePitchApprox} wavetable step(s) use a register pitch, a hold or a glide that the wave table cannot hold and play the note's pitch.`, { count: wavePitchApprox }));
  if (negativeOffsets) losses.push(loss(LossCode.WAVETABLE_DROPPED, "approx", `${negativeOffsets} instrument(s) with wavetable or arpeggio offsets below the note: a CheeseCutter wave table adds only upwards, so those steps play the note itself.`, { count: negativeOffsets }));
  if (pulseDropped) losses.push(loss(LossCode.PULSE_MODULATION, "approx", `${pulseDropped} pulse table(s) do not fit the 63 entries of the pulse program; those instruments keep their fixed pulse width.`, { count: pulseDropped }));
  if (approximatedSteps) losses.push(loss(LossCode.PULSE_MODULATION, "approx", `${approximatedSteps} pulse or filter step(s) are rounded: an add per call is a whole number up to 255 (pulse) or an even number up to 254 (filter), a cadence is averaged, and a filter step of one call sets its cutoff.`, { count: approximatedSteps }));
  if (droppedJumps) losses.push(loss(LossCode.PULSE_MODULATION, "lost", `${droppedJumps} jump step(s) inside a pulse or filter table are not exported; only a jump at the end (a loop) is.`, { count: droppedJumps }));
  losses.push(loss(LossCode.INSTRUMENT_SIMPLIFIED, "approx", "Hard restart settings, level and chip volume changes are not exported; every instrument uses a two-call hard restart with zero ADSR."));
  losses.push(loss(LossCode.TIMING_ROW_GRID, "approx", "Rows are whole multiples of the row length; note starts and ends are moved to the nearest row."));
  const offGrid = ownOrders?.filter((order) => order.error > 0) ?? [];
  if (offGrid.length) losses.push(loss(LossCode.TIMING_ROW_GRID, "approx", `The length or the loop point of ${offGrid.length} voice(s) is not on a row line; they are moved by up to ${Math.max(...offGrid.map((order) => order.error))} frame(s), so these voices drift against the others at every repeat.`, { count: offGrid.length }));
  if (grid.chain.length > 1) losses.push(loss(LossCode.TEMPO_QUANTISED, "info", `The beat is not a whole number of rows of whole frames: the song uses a speed list of ${grid.chain.length} row lengths (${grid.chain.join(", ")} frames) with the mean ${Math.round(grid.rowFrames * 1000) / 1000} frames per row.`, { count: grid.chain.length }));

  // Sequences: identical chunks share one sequence. The chunk length grows until the order lists and the 128 sequences suffice.
  let chosen: { chunk: number; sequences: Uint8Array[]; lists: PackedList[] } | undefined;
  /** Sequence bytes of `cells`: four per row, and an end mark when the sequence is shorter than 64 rows. */
  const encode = (cells: Row[], transpose = 0): Uint8Array => {
    const raw = new Uint8Array(cells.length * 4 + (cells.length < 64 ? 1 : 0));
    cells.forEach((cell, r) => {
      raw[r * 4] = cell.instrument >= 0 ? 0xc0 + cell.instrument : 0xf0;
      raw[r * 4 + 1] = cell.tied ? CT.TIE_MARK : 0xf0;
      raw[r * 4 + 2] = 0x60 + (cell.note >= 3 ? cell.note - transpose : cell.note);
      raw[r * 4 + 3] = cell.command ?? 0;
    });
    if (cells.length < 64) raw[cells.length * 4] = CT.END_MARK;
    return raw;
  };
  if (ownOrders) {
    const packed = packOrders(ownOrders, {
      longest: 64, sequences: CT.SEQUENCES,
      encode: (v, from, to, transpose) => encode(grids[v]!.slice(from, to), transpose),
      inRange: (v, from, to, transpose) => transpose > -0x20 && transpose < 0x50 && grids[v]!.slice(from, to).every((x) => x.note < 3 || (x.note - transpose >= 3 && x.note - transpose <= 0x5e)),
      rest: () => encode(Array.from({ length: REST_ROWS }, () => ({ note: 1, instrument: -1 }))),
    });
    if (packed && packed.lists.every((list) => list.entries.length <= 511)) chosen = { chunk: 64, ...packed };
  } else for (const chunk of [16, 32, 64]) {
    const chunks = Math.ceil(totalRows0 / chunk);
    const sequences: Uint8Array[] = [];
    const seen = new Map<string, number>();
    const lists: PackedList[] = [];
    let ok = chunks <= 511;
    for (const rows of grids) {
      const entries: PackedList["entries"] = [];
      for (let k = 0; ok && k < chunks; k++) {
        // The last sequence ends with the song, so the last note keeps its length without a release row.
        const raw = encode(rows.slice(k * chunk, Math.min((k + 1) * chunk, totalRows0)));
        const key = Buffer.from(raw).toString("latin1");
        let id = seen.get(key);
        if (id === undefined) { id = sequences.length; if (id >= CT.SEQUENCES) { ok = false; break; } sequences.push(raw); seen.set(key, id); }
        entries.push({ sequence: id, transpose: 0 });
      }
      lists.push({ entries, loop: 0 });
    }
    if (ok) { chosen = { chunk, sequences, lists }; break; }
  }
  if (!chosen) throw new InterchangeLimitError(`the score needs more than ${CT.SEQUENCES} distinct sequences or 511 order list entries, even with sequences of 64 rows; a score whose beats are not a whole number of frames long (for example 125.3114 BPM on PAL is 24 frames per beat) repeats its sequences exactly, other tempos drift against the row grid and need many more`);
  for (const [n, raw] of chosen.sequences.entries()) {
    const at = im[p[O.sequenceLow]! + n]! | (im[p[O.sequenceHigh]! + n]! << 8);
    im.set(raw, at);
  }
  const songTable = p[O.songTable]!;
  for (let v = 0; v < channels; v++) {
    const list = emptyOrderList();
    const { entries, loop } = chosen.lists[v]!;
    entries.forEach((entry, i) => { list[i * 2] = 0xa0 + entry.transpose; list[i * 2 + 1] = entry.sequence; });
    // The end marker holds the loop point as a byte position in the list.
    list[entries.length * 2] = 0xf0 | ((loop * 2) >> 8); list[entries.length * 2 + 1] = (loop * 2) & 255;
    // A stereo song has its second SID in the next subtune and in the next eight bytes of the song table.
    const chip = Math.floor(v / 3), at = p[(chip ? O.orderListVoice4 : O.orderListVoice1) + v % 3]!;
    song.orderLists[chip]![v % 3] = list;
    im.set(list, at);
    im[songTable + chip * 8 + v % 3 * 2] = at & 255;
    im[songTable + chip * 8 + v % 3 * 2 + 1] = at >> 8;
  }
  // A constant row length is the song speed (frames per row minus one). A speed below 2 makes the player take the row lengths from
  // a list at the start of the chord table instead, ended by a value of $80 or more, which wraps to its first entry.
  const speed = grid.chain.length > 1 ? 1 : grid.chain[0]! - 1;
  if (grid.chain.length > 1) {
    const chord = im.subarray(p[O.chordNotes]!, p[O.chordNotes]! + 128);
    grid.chain.forEach((rowLength, k) => { chord[k] = rowLength - 1; });
    chord[grid.chain.length] = 0x80;
  }
  for (let chip = 0; chip < channels / 3; chip++) { im[songTable + chip * 8 + 6] = speed; im[songTable + chip * 8 + 7] = 7; }
  im[p[O.speedTable]!] = speed;
  im[p[O.speedSettings]!] = speed;
  song.speeds.fill(speed, 0, channels / 3);
  song.multiplier = multiplier;
  song.clock = score.mode === "PAL" ? 0 : 1;
  song.title = score.title.slice(0, 32);
  song.author = (score.author ?? "").slice(0, 32);
  song.release = "";
  song.message = "Exported by SIDWave";
  song.instrumentNames = names;
  const bytes = writeCheeseCutter(song);
  return {
    bytes, framesPerRow: rowFrames, multiplier, maxTimingErrorFrames: best, rows: totalRows0, sequences: chosen.sequences.length, sequenceRows: chosen.chunk,
    instruments: instMap.size, voices: voices.length, driver: kind, losses: uniqueLosses(losses), warnings,
  };
}
