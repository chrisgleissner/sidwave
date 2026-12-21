// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// SID Factory II driver 12: one waveform and one pulse width per instrument, slide and vibrato commands, no tables.
//
// A note starts two frames after its row. In these two frames the gate is off and the envelope keeps its values.

import { SF2, type Sf2Song } from "../sf2.js";
import { adsrOf, swappedPulse, tableRow, waveFields, waveProgram, type Sf2Command, type Sf2DriverDescription } from "./model.js";

/**
 * The commands of drivers 12, 13 and 15: 0X XX slides up and 1X XX slides down by a 12-bit speed, 2X -Y is a vibrato of
 * X + 1 frames per direction that moves by the distance to the next semitone divided by 2^Y in each frame.
 */
export function shortCommand(song: Sf2Song, index: number): Sf2Command | undefined {
  const [high, low] = tableRow(song, SF2.TABLE.Commands, index) as [number, number];
  const speed = ((high & 0x0f) << 8) | low;
  switch (high >> 4) {
    case 0: return { effect: { kind: "slide", add: speed } };
    case 1: return { effect: { kind: "slide", add: -speed } };
    case 2: return { effect: { kind: "vibrato", period: (high & 0x0f) + 1, shift: low & 0x0f } };
    default: return undefined;
  }
}

export const DRIVER_12: Sf2DriverDescription = {
  major: 12, name: "12",
  columns: [[SF2.TABLE.Commands, 2], [SF2.TABLE.Instruments, 4], [SF2.TABLE.Tempo, 1], [SF2.TABLE.Init, 2]],
  tables: { tempo: SF2.TABLE.Tempo, init: SF2.TABLE.Init },
  command: shortCommand,
  instrument(song, number, use) {
    const [ad, sr, control, pulse] = tableRow(song, SF2.TABLE.Instruments, number) as [number, number, number, number];
    const adsr = adsrOf(ad, sr);
    return {
      program: {
        adsr, hardRestart: { calls: 2, adsr, test: false }, filterRoute: { filtered: false },
        ...waveFields(waveProgram(() => ({ control, state: "hold" }))), pulseWidth: swappedPulse(pulse),
        ...(use.slide ? { slide: { kind: "register", add: use.slide, wrap: true } } : {}),
      },
      losses: [],
    };
  },
};
