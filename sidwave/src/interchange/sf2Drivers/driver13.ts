// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// SID Factory II driver 13: a pulse sweep, an octave arpeggio, a dive and a noise attack per instrument.
//
// A note starts two frames after its row, with the gate off and the ADSR registers at 0 until then. Frames of the note:
// - Noise (flag $10): the second and third frame play noise instead of the waveform.
// - Dive (flag $40): the high byte of the frequency falls by one in every frame after the first.
// - Arpeggio (flag $80): the note is raised by the low nibble of the flags in every frame in which a counter that runs
//   through the whole song has a bit of byte 6 set. The arpeggio therefore starts at a different point in each note.
// - Pulse: the high nibble of byte 3 is added to the middle nibble of the pulse width in every frame after the first. After
//   (byte 4 & $7F) + 1 frames the sweep turns round, or with bit 7 of byte 4 it starts again at the width without the
//   middle nibble.

import type { PulseStep, TableProgram } from "../program/model.js";
import { SF2, type Sf2Song } from "../sf2.js";
import { adsrOf, swappedPulse, tableRow, waveFields, waveProgram, type Sf2DriverDescription } from "./model.js";
import { shortCommand } from "./driver12.js";

const FLAG = { ARPEGGIO: 0x80, DIVE: 0x40, UNTRANSPOSED: 0x20, NOISE: 0x10 } as const;
const instrumentRow = (song: Sf2Song, number: number): number[] => tableRow(song, SF2.TABLE.Instruments, number);

/** The frame period of the arpeggio: the counter bits up to the highest one that the instrument tests. */
function arpeggioPeriod(song: Sf2Song, number: number): number {
  const row = instrumentRow(song, number), mask = row[6]!;
  if (!(row[5]! & FLAG.ARPEGGIO) || (row[5]! & 0x0f) === 0) return 1;
  let period = 1;
  while (period <= mask) period *= 2;
  return period;
}

function pulseSweep(shape: number, range: number): TableProgram<PulseStep> | undefined {
  const add = shape & 0xf0, frames = range & 0x7f, start = swappedPulse(shape);
  if (add === 0) return undefined;
  if (!(range & 0x80)) return { steps: [{ set: start, calls: 1 }, { add, calls: frames + 1 }, { add: -add, calls: frames + 1 }], loop: 1, reset: true, wrap: true };
  const again: PulseStep = { set: (shape & 0x0f) << 8, calls: 1 };
  return { steps: [{ set: start, calls: 1 }, ...(frames ? [{ add, calls: frames }] : []), again], loop: 1, reset: true, wrap: true };
}

export const DRIVER_13: Sf2DriverDescription = {
  major: 13, name: "13",
  columns: [[SF2.TABLE.Commands, 2], [SF2.TABLE.Instruments, 7], [SF2.TABLE.Tempo, 1], [SF2.TABLE.Init, 2]],
  tables: { tempo: SF2.TABLE.Tempo, init: SF2.TABLE.Init },
  keepsPulse: true,
  command: shortCommand,
  ownSlide: (song, number) => (instrumentRow(song, number)[5]! & FLAG.DIVE ? -0x100 : 0),
  untransposed: (song, number) => (instrumentRow(song, number)[5]! & FLAG.UNTRANSPOSED) !== 0,
  framePeriod: arpeggioPeriod,
  instrument(song, number, use) {
    const [ad, sr, control, shape, range, flags, mask] = instrumentRow(song, number) as [number, number, number, number, number, number, number];
    const period = arpeggioPeriod(song, number), phase = use.phase ?? 0;
    const wave = waveProgram((n) => {
      const noise = (flags & FLAG.NOISE) !== 0 && (n === 1 || n === 2);
      const raised = period > 1 && ((phase + n) & mask) !== 0;
      return { control: noise ? 0x80 | (control & 1) : control, ...(raised ? { pitch: { rel: flags & 0x0f } } : {}), state: `${flags & FLAG.NOISE ? Math.min(n, 3) : 0}:${(phase + n) % period}` };
    });
    const slide = (use.slide ?? 0) + (flags & FLAG.DIVE ? -0x100 : 0);
    const pulse = pulseSweep(shape, range);
    return {
      program: {
        adsr: adsrOf(ad, sr), hardRestart: { calls: 2, adsr: [0, 0, 0, 0], test: false }, filterRoute: { filtered: false },
        ...waveFields(wave), pulseWidth: swappedPulse(shape), ...(pulse ? { pulse } : {}),
        ...(slide ? { slide: { kind: "register", add: slide, wrap: !(flags & FLAG.DIVE) } } : {}),
      },
      losses: [],
    };
  },
};
