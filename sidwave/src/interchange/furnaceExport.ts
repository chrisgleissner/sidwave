// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// Furnace export: the first three voices of a score as a Furnace module (format version 228, C64 6581 chip).

import type { ParsedSidwave } from "../sidwave.js";
import { sidwaveFrameRate } from "../sidwaveCompiler.js";
import { exportEvents, type EventExportOptions, type ExportedNote } from "./events.js";
import { InterchangeLimitError } from "./errors.js";
import { CHIP_C64_6581, writeFurnace, type FurWriteInstrument, type FurWriteMacro, type FurWriteSong } from "./furnace.js";
import { filterTable, perCall, programOf, pulseTable, uniqueLosses, vibratoInSemitones, waveSteps, type ExportLoss, type FlatTable } from "./exportPrograms.js";
import { LossCode, loss } from "./loss.js";
import { waveformBits, type FilterStep, type InstrumentProgram, type ProgramVibrato, type PulseStep } from "./program/model.js";

export interface FurnaceExportResult {
  bytes: Uint8Array;
  ticksPerRow: number;
  tickRate: number;
  maxTimingErrorCalls: number;
  rows: number;
  patterns: number;
  instruments: number;
  voices: number;
  losses: ExportLoss[];
  warnings: string[];
}

/** Pattern lengths tried, longest first; a pattern is a multiple of a bar (16 rows) so that the last pattern adds at most one bar of padding. */
const PATTERN_LENGTHS = [64, 32, 16];
const BITS: Record<string, number> = { triangle: 1, tri: 1, saw: 2, pulse: 4, noise: 8 };
/** Furnace macro numbers on the C64 chip. */
const MACRO = { arpeggio: 1, duty: 2, wave: 3, cutoff: 8, filterMode: 5, resonance: 6 } as const;

/** The table values per player call: pulse width or cutoff, from the start value and the steps (an add applies on every call of its step). */
function simulate(steps: Array<{ calls: number; set?: number; cutoff?: number; add?: number; cadence?: number }>, start: number, limit: number, wrap: boolean): { values: number[]; startOf: number[] } {
  const values: number[] = [], startOf: number[] = [];
  let cur = start;
  for (const step of steps) {
    startOf.push(values.length);
    const target = step.set ?? step.cutoff;
    for (let k = 0; k < Math.max(1, step.calls); k++) {
      if (target !== undefined) cur = target;
      else if (!step.cadence || step.cadence <= 1 || k % step.cadence === 0) cur += step.add ?? 0;
      cur = wrap ? ((cur % (limit + 1)) + limit + 1) % (limit + 1) : Math.max(0, Math.min(limit, cur));
      values.push(cur);
    }
  }
  return { values, startOf };
}

/** A macro of per-tick values from per-call values: the table's first pass, one value per tick (or per `speed` ticks when it exceeds 255). */
function macroOf(code: number, perCallValues: number[], loopCall: number | undefined, ticksPerCall: number, bytes: 1 | 2 | 4): FurWriteMacro {
  const ticks = Math.max(1, Math.round(perCallValues.length * ticksPerCall));
  const speed = Math.max(1, Math.ceil(ticks / 255));
  const length = Math.ceil(ticks / speed);
  const values = Array.from({ length }, (_, i) => perCallValues[Math.min(perCallValues.length - 1, Math.floor((i * speed) / ticksPerCall + 1e-3))]!);
  const loop = loopCall === undefined ? undefined : Math.min(length - 1, Math.round((loopCall * ticksPerCall) / speed));
  return { code, values, ...(loop === undefined ? {} : { loop }), speed, bytes };
}

/** Furnace vibrato effect 04xy: x is the speed (a phase step of x/64 of a cycle per tick) and y the depth in sixteenths of a semitone. */
function vibratoEffect(source: ProgramVibrato, tickRate: number, callRate: number, midi: number): number | undefined {
  const vibrato = vibratoInSemitones(source, callRate, midi);
  const speed = Math.max(1, Math.min(15, Math.round((vibrato.rateHz * 64) / tickRate)));
  const depth = Math.max(1, Math.min(15, Math.round(vibrato.depth * 16)));
  return (speed << 4) | depth;
}

/** Exports one song of a score as a Furnace module. See doc/interchange.md for the mapping and losses. */
export function exportFurnace(doc: ParsedSidwave, options: EventExportOptions = {}): FurnaceExportResult {
  const score = exportEvents(doc, options);
  const losses: ExportLoss[] = [...score.losses];
  const warnings: string[] = [];
  // The module plays one tick per video frame; the call rate of a multispeed score (speed 2 to 4) does not apply.
  const fps = sidwaveFrameRate(score.mode);
  if (Math.abs(score.callRate - fps) > 0.01) losses.push(loss(LossCode.TIMING_MULTISPEED, "approx", `The score calls its player ${Math.round(score.callRate / fps * 100) / 100} times per frame (multispeed); the module plays one tick per frame, so note times are rounded to frames.`));
  const voices = options.voiceIds ? score.voices.slice(0, 3) : score.voices.filter((v) => v.sid === 0).slice(0, 3);
  if (voices.length === 0) throw new RangeError("the score has no voice on the first SID");
  if (!options.voiceIds && score.voices.length > voices.length) losses.push(`Only the first three voices of the first SID are exported (the score has ${score.voices.length} voices).`);
  // Tempo: a module may run at any tick rate, so a row of whole ticks has the exact length of a sixteenth note: the tick rate is the
  // ticks per row divided by the row length in seconds. It is used when it stays near the frame rate and every note start and end
  // is within one tick of a row line; otherwise the module runs one tick per frame and the row length is the best fit.
  let tickRate = fps;
  let ticks = 3, best = Infinity;
  const rowSeconds = 60 / ((score.tempoMap[0]?.bpm ?? 120) * 4);
  const seconds: number[] = [score.durationSeconds];
  for (const v of voices) for (const n of v.notes) seconds.push(n.on.time, n.off.time);
  const errorAt = (rate: number, t: number): number => { let m = 0; for (const x of seconds) { const f = Math.round(x * rate); m = Math.max(m, Math.abs(f - t * Math.round(f / t))); } return m; };
  const wanted = Math.max(1, Math.min(12, Math.round(rowSeconds * fps)));
  const tempoRate = wanted / rowSeconds;
  if (score.tempoMap.length === 1 && tempoRate >= fps * 0.8 && tempoRate <= fps * 1.25 && errorAt(tempoRate, wanted) <= 1) { tickRate = tempoRate; ticks = wanted; best = errorAt(tempoRate, wanted); }
  const frameOf = (time: number): number => Math.round(time * tickRate);
  const frames: number[] = [frameOf(score.durationSeconds)];
  for (const v of voices) for (const n of v.notes) frames.push(frameOf(n.on.time), frameOf(n.off.time));
  const errorOf = (t: number): number => { let m = 0; for (const f of frames) m = Math.max(m, Math.abs(f - t * Math.round(f / t))); return m; };
  if (best === Infinity) for (let t = 12; t >= 1; t--) { const e = errorOf(t); if (e <= 1) { ticks = t; best = e; break; } if (e < best) { best = e; ticks = t; } }
  if (best > 1) warnings.push(`No row length from 1 to 12 ticks fits every note start and end; ${ticks} ticks per row leaves an error of up to ${best} ticks.`);
  const ticksPerCall = tickRate / score.callRate;
  const rows = Math.max(1, Math.ceil(frameOf(score.durationSeconds) / ticks));
  // The longest pattern length that divides the row count, else the shortest that keeps the order list within its 256 entries.
  const PATTERN_ROWS = PATTERN_LENGTHS.find((n) => rows % n === 0) ?? PATTERN_LENGTHS.slice().reverse().find((n) => rows <= 256 * n) ?? 64;
  if (rows > 256 * PATTERN_ROWS) throw new InterchangeLimitError(`the score has ${rows} rows; a Furnace order list holds at most ${256 * PATTERN_ROWS}`);

  const exported = new Map(score.instruments.map((i): [number, InstrumentProgram & { name?: string }] => [i.index, { ...programOf(i), ...(i.name === undefined ? {} : { name: i.name }) }]));
  const instMap = new Map<string, number>();
  const instruments: FurWriteInstrument[] = [];
  const count = { filterRouteOnly: 0, slides: 0, gateOff: 0, wavePitch: 0, rounded: 0, jumps: 0, vibratoRegister: 0, vibratoDelay: 0, vibrato: 0, slidesWritten: 0 };
  const instrumentFor = (note: ExportedNote): number => {
    const key = `${note.instrument}:${note.percussion ? note.drum ?? "" : ""}`;
    let id = instMap.get(key);
    if (id !== undefined) return id;
    const inst = exported.get(note.instrument);
    id = instruments.length;
    if (id >= 256) throw new InterchangeLimitError("the score uses more than 256 instruments");
    instMap.set(key, id);
    let flags1 = 0;
    for (const part of (inst?.waveform ?? "pulse").split("+")) flags1 |= BITS[part] ?? 0;
    if (!(flags1 & 0x0f)) flags1 |= 4;
    flags1 &= 0x0f;
    let flags2 = (inst?.ring ? 0x40 : 0) | (inst?.sync ? 0x80 : 0);
    let duty = Math.max(0, Math.min(4095, inst?.pulseWidth ?? 2048));
    let cutoffRes: number | undefined;
    const macros: FurWriteMacro[] = [];
    const arp = inst?.arpeggio && inst.arpeggio.offsets.length > 1 ? inst.arpeggio : undefined;
    if (inst) {
      // Wave program: waveform and pitch macros, one value per tick (an arpeggio takes the pitch macro when there is no wave program).
      const wave = arp ? undefined : waveSteps(inst);
      if (wave) {
        count.wavePitch += wave.approximated;
        const base = (waveformBits(inst.waveform) ?? 0x40) >> 4;
        const waveValues: number[] = [], pitchValues: number[] = [], startOf: number[] = [];
        for (const step of wave.steps) {
          startOf.push(waveValues.length);
          const bits = step.waveform ? (waveformBits(step.waveform) ?? 0) >> 4 : 0;
          if (!step.gate) count.gateOff++;
          const pitch = step.absolute !== undefined ? 0x40000000 | (step.absolute + 48) : step.offset ?? 0;
          for (let k = 0; k < Math.max(1, step.calls); k++) { waveValues.push(bits || base); pitchValues.push(pitch); }
        }
        const loopCall = wave.loop === undefined ? undefined : startOf[wave.loop];
        macros.push(macroOf(MACRO.wave, waveValues, loopCall, ticksPerCall, 1));
        if (pitchValues.some((v) => v !== 0)) macros.push(macroOf(MACRO.arpeggio, pitchValues, loopCall, ticksPerCall, 4));
      }
      // Pulse program: an absolute duty macro (instrument flag 0x80 of the first byte).
      const pulse = pulseTable(inst);
      if (pulse) {
        count.jumps += pulse.droppedJumps;
        const sim = simulate(pulse.steps.map((step) => ({ calls: step.calls, ...(step.set === undefined ? { add: perCall(step) } : { set: step.set }) })), inst.pulseWidth, inst.pulse?.wrap ? 4095 : 4094, inst.pulse?.wrap === true);
        if (pulse.continue || (pulse.steps as PulseStep[]).some((step) => (step.cadence ?? 1) > 1)) count.rounded++;
        duty = sim.values[0] ?? duty;
        flags1 |= 0x80;
        macros.push(macroOf(MACRO.duty, sim.values, pulse.loop === undefined ? undefined : sim.startOf[pulse.loop], ticksPerCall, 2));
      }
      // Filter program: an absolute cutoff macro, the filter switched on for the voice, the type and resonance of the first step.
      const filter = filterTable(inst);
      if (filter) {
        count.jumps += filter.droppedJumps;
        const first = (filter.steps as FilterStep[])[0]!;
        const sim = simulate(filter.steps.map((step) => ({ calls: step.calls, ...(step.cutoff === undefined ? { add: perCall(step) } : { cutoff: step.cutoff }) })), first.cutoff ?? 0, 2047, false);
        if ((filter.steps as FilterStep[]).some((step) => (step.cadence ?? 1) > 1)) count.rounded++;
        const type = ((filter.steps as FilterStep[]).find((step) => step.type !== undefined)?.type ?? 0x10) >> 4;
        const resonance = (filter.steps as FilterStep[]).find((step) => step.resonance !== undefined)?.resonance ?? 0;
        flags1 |= 0x10 | 0x40;
        // The flag byte has low, high and band pass in bits 0, 1 and 2; the SID register and the filter mode macro have low, band and high.
        flags2 |= 0x10 | (type & 1) | ((type & 2) << 1) | ((type & 4) >> 1);
        cutoffRes = ((sim.values[0] ?? 0) & 0xfff) | ((resonance & 15) << 12);
        const loopCall = filter.loop === undefined ? undefined : sim.startOf[filter.loop];
        macros.push(macroOf(MACRO.cutoff, sim.values, loopCall, ticksPerCall, 2));
        // A type or resonance that changes inside the table takes a macro of its own.
        const held = (read: (step: FilterStep) => number | undefined, start: number): number[] => {
          let value = start;
          return (filter.steps as FilterStep[]).flatMap((step) => { value = read(step) ?? value; return Array.from({ length: Math.max(1, step.calls) }, () => value); });
        };
        const types = held((step) => (step.type === undefined ? undefined : (step.type >> 4) & 7), type), resonances = held((step) => step.resonance, resonance);
        if (types.some((v) => v !== types[0])) macros.push(macroOf(MACRO.filterMode, types, loopCall, ticksPerCall, 1));
        if (resonances.some((v) => v !== resonances[0])) macros.push(macroOf(MACRO.resonance, resonances, loopCall, ticksPerCall, 1));
      } else if (inst.filterRoute.filtered) count.filterRouteOnly++;
      if (inst.slide && !wave?.slide) count.slides++; else if (inst.slide) count.slidesWritten++;
    }
    instruments.push({
      name: (inst?.name ?? `inst ${note.instrument}`).replace(/^lib:/, "").slice(0, 40), flags1, flags2,
      ad: inst ? (inst.adsr[0] << 4) | inst.adsr[1] : 0x09, sr: inst ? (inst.adsr[2] << 4) | inst.adsr[3] : 0xa4,
      duty,
      ...(arp ? { arp: { values: arp.offsets, speed: arp.callsPerStep } } : {}),
      ...(cutoffRes === undefined ? {} : { cutoffRes }),
      ...(macros.length ? { macros } : {}),
    });
    return id;
  };

  const channelRows: Array<Array<{ note: number; ins: number; vol: number; fx?: [number, number] }>> = [];
  let shifted = 0;
  for (const voice of voices) {
    const data = Array.from({ length: rows }, () => ({ note: -1, ins: -1, vol: -1 }));
    const notes = [...voice.notes].sort((a, b) => a.on.tick - b.on.tick || a.id - b.id);
    for (const [i, note] of notes.entries()) {
      const row = Math.min(rows - 1, Math.round(frameOf(note.on.time) / ticks));
      let pitch = note.pitch;
      while (pitch + 48 > 179) { pitch -= 12; shifted++; }
      if (data[row]!.note >= 0) { warnings.push(`Two notes fall on row ${row}; the later one is dropped.`); continue; }
      const ins = instrumentFor(note);
      const vibrato = exported.get(note.instrument)?.vibrato;
      const effect = vibrato ? vibratoEffect(vibrato, tickRate, score.callRate, note.pitch) : undefined;
      if (vibrato?.kind === "register") count.vibratoRegister++;
      if (effect !== undefined) { count.vibrato++; if (vibrato!.delayCalls > 0) count.vibratoDelay++; }
      data[row] = { note: pitch + 48, ins, vol: -1, ...(effect === undefined ? {} : { fx: [0x04, effect] as [number, number] }) };
      const next = notes[i + 1];
      const offRow = Math.min(rows - 1, Math.max(row + 1, Math.round(frameOf(note.off.time) / ticks)));
      const nextRow = next ? Math.round(frameOf(next.on.time) / ticks) : rows;
      if (offRow < nextRow && data[offRow]!.note < 0) data[offRow] = { note: 180, ins: -1, vol: -1 };
    }
    channelRows.push(data);
  }
  while (channelRows.length < 3) channelRows.push(Array.from({ length: rows }, () => ({ note: -1, ins: -1, vol: -1 })));
  if (shifted) losses.push(loss(LossCode.PITCH_OCTAVE, "approx", `${shifted} notes were moved down by octaves to fit the Furnace note range.`, { count: shifted }));
  if (count.filterRouteOnly) losses.push(loss(LossCode.FILTER_DROPPED, "lost", "Filter routing of instruments without a filter table is not exported.", { count: count.filterRouteOnly }));
  if (count.slidesWritten) losses.push(loss(LossCode.BEND_APPROXIMATED, "approx", `${count.slidesWritten} slide(s) are written as pitch macro steps of whole semitones.`, { count: count.slidesWritten }));
  if (count.slides) losses.push(loss(LossCode.SLIDE_DROPPED, "lost", "Instrument slides are not exported.", { count: count.slides }));
  if (count.vibratoRegister) losses.push(loss(LossCode.BEND_APPROXIMATED, "approx", `${count.vibratoRegister} note(s) have a vibrato in register units (SIDWave depth_reg); it is converted to semitones at the pitch of the note for the vibrato effect.`, { count: count.vibratoRegister }));
  if (count.vibratoDelay) losses.push(loss(LossCode.BEND_APPROXIMATED, "approx", `${count.vibratoDelay} vibrato(s) start after a delay in the score; the vibrato effect starts with the note.`, { count: count.vibratoDelay }));
  if (count.vibrato) losses.push(loss(LossCode.BEND_APPROXIMATED, "approx", "Vibrato fade is not kept; the vibrato effect (04xy) has the speed and depth rounded to 15 steps each.", { count: count.vibrato }));
  if (count.gateOff) losses.push(loss(LossCode.WAVETABLE_DROPPED, "approx", `${count.gateOff} wavetable step(s) switch the gate off, which a waveform macro cannot do; the gate follows the note.`, { count: count.gateOff }));
  if (count.wavePitch) losses.push(loss(LossCode.WAVETABLE_DROPPED, "approx", `${count.wavePitch} wavetable step(s) use a register pitch, a hold or a glide that the arpeggio macro cannot hold and play the note's pitch.`, { count: count.wavePitch }));
  if (count.rounded) losses.push(loss(LossCode.PULSE_MODULATION, "approx", `${count.rounded} pulse or filter table(s) have an add that applies every few calls; the macro holds the resulting values per tick.`, { count: count.rounded }));
  if (count.jumps) losses.push(loss(LossCode.PULSE_MODULATION, "lost", `${count.jumps} jump step(s) inside a pulse or filter table are not exported; only a jump at the end (a loop) is.`, { count: count.jumps }));
  losses.push(loss(LossCode.INSTRUMENT_SIMPLIFIED, "approx", "Level and chip volume changes and the hard restart settings are not exported."));
  losses.push(loss(LossCode.TIMING_ROW_GRID, "approx", "Rows are whole multiples of the row length; note starts and ends are moved to the nearest row."));
  if (Math.abs(tickRate - fps) > 1e-6) losses.push(loss(LossCode.TEMPO_QUANTISED, "info", `The module runs at ${Math.round(tickRate * 1000) / 1000} ticks per second (the frame rate is ${Math.round(fps * 1000) / 1000}) so that a row of ${ticks} ticks has the length of a sixteenth note at the score's tempo; macro values are one per tick.`));

  const chunks = Math.ceil(rows / PATTERN_ROWS);
  const patterns: FurWriteSong["patterns"] = [[], [], []];
  const orders: number[][] = Array.from({ length: chunks }, () => []);
  for (let c = 0; c < 3; c++) {
    const seen = new Map<string, number>();
    for (let k = 0; k < chunks; k++) {
      const slice = channelRows[c]!.slice(k * PATTERN_ROWS, (k + 1) * PATTERN_ROWS);
      while (slice.length < PATTERN_ROWS) slice.push({ note: -1, ins: -1, vol: -1 });
      const key = JSON.stringify(slice);
      let id = seen.get(key);
      if (id === undefined) { id = patterns[c]!.length; patterns[c]!.push(slice); seen.set(key, id); }
      orders[k]![c] = id;
    }
  }
  const bytes = writeFurnace({ name: score.title, author: score.author ?? "", chip: CHIP_C64_6581, tickRate, speed: ticks, patternLength: PATTERN_ROWS, orders, patterns, instruments });
  return { bytes, ticksPerRow: ticks, tickRate, maxTimingErrorCalls: best, rows, patterns: patterns.reduce((n, p) => n + p.length, 0), instruments: instruments.length, voices: voices.length, losses: uniqueLosses(losses), warnings };
}
