// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// SID Factory II drivers 15 and 16 (the "tiny" drivers): a wave table and a linear pulse sweep per instrument.
//
// A note starts two frames after its row, with the gate off until then. Up to driver 15.01 and in driver 16 only the
// sustain/release register is 0 in this time; from driver 15.02 on the ADSR is $0F00. The first frame of a note opens the
// gate without a waveform and leaves the frequency of the note before; the wave table and the pulse sweep start in the
// second frame. Driver 16 has the same tables and ignores commands. The tempo table has the id 3 in these drivers.

import { SF2 } from "../sf2.js";
import { adsrOf, linearSweep, swappedPulse, tableRow, waveFields, waveProgram, waveTableFrames, type Sf2DriverDescription } from "./model.js";
import { shortCommand } from "./driver12.js";

const TEMPO = 3;

const tinyDriver = (major: number, extra: Partial<Sf2DriverDescription>): Sf2DriverDescription => ({
  major, name: String(major),
  columns: [[SF2.TABLE.Commands, 2], [SF2.TABLE.Instruments, 5], [SF2.TABLE.Wave, 2], [TEMPO, 1]],
  tables: { tempo: TEMPO },
  instrument(song, number, use) {
    const [ad, sr, pulse, sweep, wave] = tableRow(song, SF2.TABLE.Instruments, number) as [number, number, number, number, number];
    const rows = waveTableFrames(song, SF2.TABLE.Wave, use.waveRow ?? wave);
    const pulseWidth = swappedPulse(pulse);
    const table = linearSweep(pulseWidth, swappedPulse(sweep));
    return {
      program: {
        adsr: adsrOf(ad, sr), filterRoute: { filtered: false },
        hardRestart: { calls: 2, adsr: song.driver.major === 15 && song.driver.minor >= 2 ? [0, 15, 0, 0] : adsrOf(ad, 0), test: false },
        ...waveFields(waveProgram((n) => (n === 0 ? { control: 0x01, pitch: "hold" } : rows(n)))), pulseWidth, ...(table ? { pulse: table } : {}),
        ...(use.slide ? { slide: { kind: "register", add: use.slide, wrap: true } } : {}),
      },
      losses: [],
    };
  },
  ...extra,
});

export const DRIVER_15 = tinyDriver(15, {
  command(song, index) {
    const [high, low] = tableRow(song, SF2.TABLE.Commands, index) as [number, number];
    return high >> 4 === 3 && song.driver.minor >= 2 ? { waveRow: low } : shortCommand(song, index);
  },
});
export const DRIVER_16 = tinyDriver(16, {});
