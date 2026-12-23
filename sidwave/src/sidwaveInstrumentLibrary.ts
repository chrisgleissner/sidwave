// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// The built-in instruments (`lib:<name>`), as the parser stores instruments.

/** Original recipes using transient noise, pitch steps and PWM from data/sound/sid-programming-best-practices.md. */
export const SIDWAVE_INSTRUMENT_LIBRARY: Record<string, Record<string, any>> = {
  kick: {
    waveform: "noise", adsr: [0, 0, 12, 4],
    wavetable: [{ wave: "noise", note: "C6", frames: 1 }, { wave: "pulse", note: "C3" }, { wave: "pulse", note: "C2" }, { wave: "tri", note: "C1" }],
  },
  snare: {
    waveform: "noise", adsr: [0, 2, 8, 5],
    wavetable: [{ wave: "noise", note: "A6", frames: 2 }, { wave: "noise", note: "C6" }, { wave: "pulse", note: "C4" }, { wave: "tri", note: "C3" }],
  },
  hat: {
    waveform: "noise", adsr: [0, 0, 4, 2],
    wavetable: [{ wave: "noise", note: "G7" }, { wave: "noise", note: "C7" }, { wave: "noise", note: "C7", gate: false }],
  },
  bass_pluck: {
    waveform: "triangle", adsr: [0, 8, 0, 4],
    wavetable: [{ wave: "pulse", note: "+12" }, { wave: "tri" }],
  },
  filter_bass: {
    waveform: "saw", adsr: [0, 7, 9, 3],
    filtertable: { steps: [{ value: 1450, add: false, frames: 1, resonance: 8, type: 0x10 }, { value: -36, add: true, frames: 24 }] },
  },
  lead_pwm: {
    waveform: "pulse", pulse_width: 0.3, adsr: [1, 4, 10, 3],
    pulsetable: { steps: [{ value: 819, add: false, frames: 1 }, { value: 38, add: true, frames: 16 }, { value: -38, add: true, frames: 16 }], loop: 1 },
  },
  chip_arp_major: {
    waveform: "pulse", adsr: [0, 3, 8, 2], loop: 0,
    wavetable: ["+0", "+4", "+7", "+12"].map((note) => ({ note, frames: 2 })),
  },
  chip_arp_minor: {
    waveform: "pulse", adsr: [0, 3, 8, 2], loop: 0,
    wavetable: ["+0", "+3", "+7", "+12"].map((note) => ({ note, frames: 2 })),
  },
  bell_ring: {
    waveform: "tri", adsr: [0, 4, 7, 5], ring: true,
    wavetable: [{ wave: "tri", note: "+12" }, { wave: "tri" }],
  },
  sync_lead: {
    waveform: "saw", adsr: [0, 4, 9, 3], sync: true,
    wavetable: [{ wave: "saw", note: "+12", frames: 2 }, { wave: "saw" }],
  },
  pad_slow: {
    waveform: "tri", adsr: [5, 4, 11, 7],
    filtertable: { steps: [
      { value: 500, add: false, frames: 1, type: 0x10 },
      { value: 12, add: true, frames: 32 },
      { value: -12, add: true, frames: 32 },
    ], loop: 1 },
  },
  tom: {
    waveform: "tri", adsr: [0, 5, 6, 4],
    wavetable: [{ wave: "noise", note: "D5" }, { wave: "tri", note: "+12" }, { note: "+5" }, { note: "+0" }],
  },
  clap: {
    waveform: "noise", adsr: [0, 3, 9, 4],
    wavetable: [{ note: "E6" }, { gate: false }, { note: "G6" }, { gate: false }, { note: "D6", frames: 3 }],
  },
  open_hat: {
    waveform: "noise", adsr: [0, 6, 5, 6],
    wavetable: [{ note: "A7" }, { note: "F7", frames: 3 }, { note: "D7", frames: 8 }, { gate: false }],
  },
  crash: {
    waveform: "noise", adsr: [0, 8, 7, 9],
    wavetable: [{ note: "G7", frames: 3 }, { note: "F#6", frames: 12 }, { note: "D6", frames: 20 }, { gate: false }],
  },
  octave_bass: {
    waveform: "saw", adsr: [0, 5, 10, 3],
    wavetable: [{ note: "+12", frames: 2 }, { note: "+0", frames: 3 }], loop: 0,
  },
  wide_pwm_pad: {
    waveform: "pulse", adsr: [5, 5, 12, 7], pulse_width: 0.18,
    pulsetable: { steps: [{ value: 737, add: false, frames: 1 }, { value: 24, add: true, frames: 100 },
      { value: -24, add: true, frames: 100 }], loop: 1 },
  },
  pluck_arp: {
    waveform: "pulse", adsr: [0, 6, 3, 4], pulse_width: 1024,
    wavetable: [{ note: "+0" }, { note: "+7" }, { note: "+12" }, { wave: "tri", note: "+7" }], loop: 0,
  },
  noise_lead_attack: {
    waveform: "saw", adsr: [0, 4, 11, 4],
    wavetable: [{ wave: "noise", note: "G6" }, { wave: "saw" }],
  },
};

/** The recipes that `lib:<name>` selects. */
export const MODERN_LIBRARY = {
  ...SIDWAVE_INSTRUMENT_LIBRARY,
  kick: { waveform: "tri", adsr: [0, 9, 0, 0], wavetable: [
    { note: "E3", slide_to: "G#1", frames: 5 }, { gate: false, note: "G#1" },
  ] },
  snare: { waveform: "noise", adsr: [0, 8, 0, 0], wavetable: [
    { wave: "tri", note: "G3" }, { wave: "noise", note: "A6", frames: 5 },
  ] },
  hat: { ...SIDWAVE_INSTRUMENT_LIBRARY.hat, adsr: [0, 4, 0, 0] },
  ...Object.fromEntries(["tom", "clap", "open_hat", "crash"].map((name) => {
    const recipe = SIDWAVE_INSTRUMENT_LIBRARY[name]!;
    return [name, { ...recipe, adsr: [recipe.adsr[0], recipe.adsr[1], 0, recipe.adsr[3]] }];
  })),
  filter_bass: { ...SIDWAVE_INSTRUMENT_LIBRARY.filter_bass, filtertable: { steps: [
    { value: 0, hz: "1.2kHz", add: false, frames: 1, resonance: 8, type: 0x10 },
    { value: 0, hz: "900Hz", add: false, frames: 2 }, { value: 0, hz: "600Hz", add: false, frames: 2 },
    { value: 0, hz: "300Hz", add: false, frames: 1 },
  ] } },
  pad_slow: { ...SIDWAVE_INSTRUMENT_LIBRARY.pad_slow, legato: true, hard_restart: { frames: 0 }, filtertable: { steps:
    [400, 800, 1200, 1600, 2000, 1600, 1200, 800].map((hz) => ({ value: 0, hz: hz + "Hz", add: false, frames: 8 })),
    loop: 0, reset: false } },
  wide_pwm_pad: { ...SIDWAVE_INSTRUMENT_LIBRARY.wide_pwm_pad, legato: true, hard_restart: { frames: 0 } },
} as Record<string, Record<string, any>>;
