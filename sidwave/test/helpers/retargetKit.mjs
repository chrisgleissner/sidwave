/**
 * A PAL score at speed 2 whose measured worst player call (about 7,530 cycles) fits the 8,778 cycles that a stock PAL
 * machine has per call, but not the 7,497 of a stock NTSC machine: retargeting it to NTSC must declare cpu: turbo.
 */
export const TURBO_AT_NTSC = `sidwave: "1.7"
title: Turbo at NTSC
tempo: 120
speed: 2
voices:
${["A4@v C5@w E5@w G5@v", "A4@w C5@v E5@v G5@w", "A4@v C5@w E5@v G5@v"].map((groove, i) => `  - { id: ${i + 1}, instrument: p, patterns: { a: { length: 1, bars: 1, groove: "${groove}" } } }`).join("\n")}
instruments:
  v: { waveform: pulse, vibrato: { depth: 0.4, rate: 5 }, pulsetable: [{ set: 100 }, { add: 3, calls: 200 }], filtertable: [{ cutoff: 100, type: lowpass, resonance: 4 }, { add: 3, calls: 200 }] }
  p: { waveform: pulse, pulsetable: [{ set: 100 }, { add: 3, calls: 200 }] }
  w: { waveform: pulse, wavetable: [{ wave: pulse, calls: 2 }, { wave: tri, note: "+12" }], vibrato: { depth: 0.4, rate: 5 } }
timeline:
  - { section: Main, bars: 1, layers: { v1: a, v2: a, v3: a } }
`;
