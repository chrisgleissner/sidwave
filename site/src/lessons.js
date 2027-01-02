// The three steps of "Your first tune in five minutes". A test compiles every score.

const head = (title, tempo) => `sidsource: 1.9
title: ${title}
tempo: ${tempo}
`;

export const LESSONS = [
  {
    short: "A note",
    title: "Play a note",
    what: "One voice, one note, four beats.",
    change: "Turn C4 into G4, or pulse into triangle.",
    score: `${head("One note", 93.98)}voices:
  - id: 1
    # or saw, triangle, noise
    waveform: pulse
    # 0.5 is a square wave
    pulse_width: 0.4
    # attack decay sustain release
    adsr: [1, 9, 8, 9]
    patterns:
      tune: { length: 4, groove: "C4" }
timeline:
  - { section: Tune, bars: 1, layers: { v1: tune } }
`,
  },
  {
    short: "A melody",
    title: "Make a melody",
    what: "“~” holds, “-” rests, “|” ends a bar.",
    change: "Replace a “~” with a note of your own.",
    score: `${head("A melody", 107.41)}voices:
  - id: 1
    waveform: pulse
    pulse_width: 0.4
    adsr: [1, 6, 9, 6]
    patterns:
      tune:
        length: 1         # one beat for each entry
        bars: 4
        groove: "A4 C5 E5 ~ | D5 C5 B4 ~ | C5 A4 G4 A4 | E4 ~ ~ -"
timeline:
  - { section: Tune, bars: 4, layers: { v1: tune } }
`,
  },
  {
    short: "Take it home",
    title: "Loop it and take it to your C64",
    what: "Drums alone, then the band; “loop_to” is where it starts again.",
    change: "Set loop_to to intro, so that the drum opening returns.",
    score: `${head("My first tune", 107.41)}instruments:
  lead: { waveform: pulse, pulse_width: 0.2, adsr: [2, 8, 9, 8] }
  bass: { waveform: saw, adsr: [0, 7, 6, 3] }
  k: { waveform: pulse, adsr: [0, 8, 0, 0], wavetable: [{ wave: noise, note: A6 }, { wave: pulse, note: A3, slide_to: D2, frames: 3 }] }
  s: { waveform: noise, adsr: [0, 7, 0, 0], wavetable: [{ wave: noise, note: C6 }, { wave: noise, note: A5, frames: 2 }] }
voices:
  - { id: 1, instrument: lead, patterns: { tune: { length: 1, bars: 2, groove: "A4 C5 E5 ~ | D5 C5 B4 ~" } } }
  - { id: 2, instrument: bass, patterns: { low: { length: 0.5, bars: 2, groove: "A2 A2 A3 A2 A2 A3 A2 E2 G2 G2 G3 G2 G2 G3 G2 B2" } } }
  - id: 3
    patterns:
      beat: { length: 0.5, bars: 1, drums: { kit: { k: k, s: s }, steps: "k...s..." } }
sections:
  intro: { bars: 1, layers: { v3: beat } }
  band: { bars: 4, layers: { v1: tune, v2: low, v3: beat } }
timeline: [intro, band]
loop_to: band
`,
  },
];
