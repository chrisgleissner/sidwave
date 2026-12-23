// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// SID Factory II driver 14: wave, pulse and filter tables as in driver 11, with a very short gate off.
//
// The gate closes one frame before a note. With flag $80 it closes two frames before the note and the ADSR registers are
// 0 for these frames. All tables start in the first frame of the note. A row of the pulse or filter table with the count
// n plays for n + 1 frames (a count above $80 for one frame).
//
// A pulse row that jumps to itself does not end the program: the driver adds the row to the pulse width as if it were an
// add row and continues at the next row. The import does the same.

import type { FilterStep, PulseStep, TableProgram } from "../program/model.js";
import { LossCode, loss, type TypedLoss } from "../loss.js";
import { SF2, type Sf2Song } from "../sf2.js";
import { adsrOf, signed12, tableRow, waveFields, waveProgram, waveTableFrames, type Sf2DriverDescription } from "./model.js";

const JUMP = 0x7f;
const rowFrames = (count: number): number => (count <= 0x80 ? count + 1 : 1);

/** Follows a table row by row from `start`. `read` returns the steps of a row and the next row, or no row at the end. */
function walkTable<S>(start: number, read: (row: number) => { steps: S[]; next: number | undefined }): { steps: S[]; loop?: number } {
  const steps: S[] = [];
  const seen = new Map<number, number>();
  for (let row: number | undefined = start; row !== undefined;) {
    const loop = seen.get(row);
    if (loop !== undefined) return { steps, ...(loop < steps.length ? { loop } : {}) };
    seen.set(row, steps.length);
    const { steps: more, next } = read(row);
    steps.push(...more);
    row = next;
  }
  return { steps };
}

/** Joins an add step to the step before it when both add the same, except at the loop step. */
function joinAdds<S extends PulseStep | FilterStep>(table: { steps: S[]; loop?: number }): { steps: S[]; loop?: number } {
  const steps: S[] = [];
  let loop: number | undefined;
  table.steps.forEach((step, i) => {
    const last = steps[steps.length - 1];
    if (i === table.loop) loop = steps.length;
    else if (last && step.add !== undefined && last.add === step.add) { last.calls += step.calls; return; }
    steps.push({ ...step });
  });
  return { steps, ...(loop === undefined ? {} : { loop }) };
}

function pulseTable(song: Sf2Song, start: number): TableProgram<PulseStep> {
  const table = walkTable<PulseStep>(start, (row) => {
    const [high, low, count] = tableRow(song, SF2.TABLE.Pulse, row) as [number, number, number];
    const next = (row + 1) & 0xff, value = ((high & 0x0f) << 8) | low;
    if (high === JUMP && count !== row) return { steps: [], next: count };
    if (high & 0x80) return { steps: [{ set: value, calls: rowFrames(count) }], next };
    return { steps: [{ add: signed12(value), calls: high === JUMP ? 1 : rowFrames(count) }], next };
  });
  return { ...joinAdds(table), reset: true, wrap: true };
}

function filterTable(song: Sf2Song, start: number, losses: TypedLoss[]): TableProgram<FilterStep> | undefined {
  let silent = false;
  const table = walkTable<FilterStep>(start, (row) => {
    const [high, low, last] = tableRow(song, SF2.TABLE.Filter, row) as [number, number, number];
    const next = (row + 1) & 0xff, value = ((high & 0x0f) << 8) | low;
    if (high === JUMP) return { steps: [], next: last === row ? undefined : last };
    if (high & 0x80) {
      const type = high & 0x70;
      if (type === 0) silent = true;
      return { steps: [{ cutoff: value >> 1, resonance: last >> 4, ...(type ? { type } : {}), route: last & 7, calls: 1 }], next };
    }
    // The table adds 12-bit values and the SID has 11 bits: the change of the whole row is spread over its frames.
    const calls = rowFrames(last), total = Math.trunc((signed12(value) * calls) / 2);
    const add = Math.trunc(total / calls), rest = total - add * calls;
    return { steps: [...(rest ? [{ add: add + Math.sign(rest), calls: Math.abs(rest) }] : []), { add, calls: calls - Math.abs(rest) }], next };
  });
  if (silent) losses.push(loss(LossCode.FILTER_APPROXIMATED, "approx", "a filter row without a passband, which mutes the routed tracks, keeps the filter type that was set before it"));
  return table.steps.length ? { ...joinAdds(table), reset: true } : undefined;
}

export const DRIVER_14: Sf2DriverDescription = {
  major: 14, name: "14",
  columns: [[SF2.TABLE.Commands, 3], [SF2.TABLE.Instruments, 6], [SF2.TABLE.Wave, 2], [SF2.TABLE.Pulse, 3], [SF2.TABLE.Filter, 3], [SF2.TABLE.Tempo, 1], [SF2.TABLE.Init, 2]],
  tables: { tempo: SF2.TABLE.Tempo, init: SF2.TABLE.Init },
  command(song, index) {
    const [type, x, y] = tableRow(song, SF2.TABLE.Commands, index) as [number, number, number];
    const value = (x << 8) | y;
    if ((type & 0x0f) === 0) return { effect: { kind: "slide", add: value >= 0x8000 ? value - 0x10000 : value } };
    if ((type & 0x0f) === 1) return { effect: { kind: "vibrato", period: x + 1, units: y } };
    return undefined;
  },
  instrument(song, number, use) {
    const [ad, sr, flags, filter, pulse, wave] = tableRow(song, SF2.TABLE.Instruments, number) as [number, number, number, number, number, number];
    const adsr = adsrOf(ad, sr);
    const losses: TypedLoss[] = [];
    const pulseProgram = pulseTable(song, pulse);
    const filterProgram = flags & 0x40 ? filterTable(song, filter, losses) : undefined;
    return {
      program: {
        adsr, hardRestart: flags & 0x80 ? { calls: 2, adsr: [0, 0, 0, 0], test: false } : { calls: 1, adsr, test: false }, filterRoute: { filtered: false },
        ...waveFields(waveProgram(waveTableFrames(song, SF2.TABLE.Wave, wave))), pulseWidth: (pulseProgram.steps[0] as PulseStep).set ?? 0x800, pulse: pulseProgram,
        ...(filterProgram ? { filter: filterProgram } : {}),
        ...(use.slide ? { slide: { kind: "register", add: use.slide, wrap: true } } : {}),
      },
      losses,
    };
  },
};
