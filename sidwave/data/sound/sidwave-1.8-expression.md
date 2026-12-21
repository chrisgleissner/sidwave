# Genre and expression features (draft for SIDWave 1.8)

All fields and notations here need `sidwave: 1.8`. A score that declares 1.7 and uses one of them fails with a message
that names the field. Beats are quarter notes. Every example compiles.

## Cents: quarter tones, scales and detuned instruments

A note takes an offset in cents behind its name, from `-100c` to `+100c`; the note field `cents` means the same. An
instrument field `detune` shifts all its notes. `tuning.cents` with note names retunes these names in every octave.
The offsets add up. Vibrato, glides, arpeggios and chords work on such notes as on any other.

```yaml
sidwave: 1.8
title: Quarter tones
tempo: 96
tuning: { cents: { B: -50 } }
instruments:
  reed: { waveform: pulse, pulse_width: 0.3, adsr: [2, 4, 11, 4], detune: 4, vibrato: { depth: 0.2, rate: 5, delay: 12 } }
voices:
  - id: 1
    instrument: reed
    patterns:
      a: { length: 0.5, groove: "D4 E4-50c F4 G4 | A4 B4 C5 ~" }
timeline: [{ bars: 2, meter: 2/4, layers: { v1: a } }]
```

The player stores each used offset with the semitones from its lowest to its highest note and has room for 160 such
pitches. `tuning.cents` with note names takes none of them, so use it for the scale and note cents for the exceptions.

## Lengths, tuplets and fractions

These notations work in grooves; a motif keeps its plain tokens. In pattern text `*n` behind a note, rest or tie is its length in steps of the pattern (`length`): `C4*3`, `-*2`,
`E4*1.5`, `D4*1/2`. `[ ]` puts its notes into one step in equal parts, and `[ ]*2` into two steps. Tuplets nest.
`length` and `len` take fractions such as `1/3`. A decimal that rounds one, such as `0.333`, counts as the fraction.

```yaml
sidwave: 1.8
title: Tuplets
tempo: 120
instruments: { lead: { waveform: saw, adsr: [0, 5, 8, 3] } }
voices:
  - id: 1
    instrument: lead
    patterns:
      a: { groove: "[C5 D5 E5] G4*1.5 A4*1/2 [B4 C5 D5 E5 F5] | [E5 D5 C5]*2 (C5 B4)" }
      b: { length: 1/3, groove: "C4 E4 G4 C5 G4 E4 F4*3 G4*3" }
timeline: [{ bars: 3, layers: { v1: a b } }]
```

## Time signatures

`meter` takes 1 to 32 over 2, 4, 8 or 16. `groups` states the accents; without it a metre in eighths or sixteenths has
groups of three, or of two with a last group of three.

```yaml
sidwave: 1.8
title: Eleven eighths
tempo: 220
meter: { sig: 11/8, groups: [2, 2, 3, 2, 2] }
instruments: { oud: { waveform: tri+pulse, adsr: [0, 8, 0, 0] } }
voices:
  - { id: 1, instrument: oud, patterns: { a: { length: 0.5, groove: "D4! E4 F4! G4 A4! G4 F4 E4! F4 D4! ~ |" } } }
timeline: [{ layers: { v1: a } }]
```

## Swing and feel

`swing` of a voice, or of a pattern with a groove or drums, replaces the swing of the song for it, from 0.25 to 0.75; 0.5 is even, and lower values
bring the second note of a pair forward. As for the song, `swing_unit` is the length of one note of the pair. `feel` lists
player calls by which the steps of the pattern sound late (positive) or early (negative), and repeats. The note field
`late` moves one note.

```yaml
sidwave: 1.8
title: Laid back
tempo: 88
kit: { k: "lib:kick", s: "lib:snare", h: "lib:hat" }
instruments: { bass: { waveform: saw, adsr: [0, 6, 9, 2] } }
voices:
  - { id: 1, instrument: bass, swing: 0.62, patterns: { a: { length: 0.25, groove: "C2 - C2 C2 - G1 - C2 - C2 - Bb1 C2 - - -" } } }
  - { id: 2, patterns: { h: { length: 0.25, feel: [0, 2, -1, 1], drums: { steps: "hhhhhhhhhhhhhhhh" } } } }
  - { id: 3, patterns: { d: { groove: ["k", { note: s, late: 2 }, "k", { note: s, late: 3 }] } } }
timeline: [{ bars: 1, layers: { v1: a, v2: h, v3: d } }]
```

## Grace notes, trills, rolls and bends

`{B4 C5}D5` plays grace notes in front of D5; they take their time from it, at most an eighth of a beat each. A mordent or turn
is a group of grace notes. The other ornaments are fields of a note:

| Field | Value | Meaning |
|---|---|---|
| `grace` | note or list of notes | The same as `{ }` in pattern text. |
| `trill` | note, semitones, or `{ to, rate }` | Alternates with the other note; `rate` is in notes per beat (8). Ends on the main note. |
| `roll` | 2..64 | Divides the note into equal strokes. |
| `bend` | `{ to, beats }` or a list | Glides to each `to` in turn, within its `beats`; the last pitch lasts. |

`bend.to` is a note, with cents if wanted, or a number of semitones from the note, such as `-0.5`. A path also continues a
tie: `{ note: "~", bend: ... }`. A glide in beats follows the tempo; `{ to, frames }` stays available for one point.

```yaml
sidwave: 1.8
title: Ornaments
tempo: 100
kit: { h: "lib:hat" }
instruments: { flute: { waveform: tri, adsr: [2, 4, 12, 4], wavetable: [{ wave: noise, note: C7 }, { wave: tri, note: "+0" }] } }
voices:
  - id: 1
    instrument: flute
    patterns:
      a:
        groove:
          - "{B4}C5"
          - { note: B4, grace: [D5, C5] }
          - { note: A4, trill: { to: B4, rate: 6 }, len: 2 }
          - { note: D5, len: 4, bend: [{ to: E5, beats: 1 }, { to: E5, beats: 1 }, { to: D5-40c, beats: 1.5 }] }
  - { id: 2, patterns: { h: { groove: [h, { note: h, roll: 3 }, h, { note: h, roll: 6 }] } } }
timeline: [{ bars: 2, layers: { v1: a, v2: h } }]
```

A wavetable step without `note`, or with a note relative to the played one (`+0`, `+7`), keeps vibrato, slide, portamento and
bend. A step with a fixed note does not; a noise attack with a fixed note may stand in front. The lint reports `MOD-DEAD`
when the table ends on a fixed note.

## Staccato

`gate_off` (frames of silence at the end of the note) is also a field of an instrument and of a pattern. The note
overrides the pattern, and the pattern the instrument. A note too short for the shared value keeps one sounding call.

```yaml
sidwave: 1.8
title: Staccato
tempo: 132
instruments: { strings: { waveform: saw, adsr: [1, 4, 10, 2], gate_off: 8 } }
voices:
  - { id: 1, instrument: strings, patterns: { short: { groove: "C4 E4 G4 E4" }, long: { gate_off: 0, groove: "C4 E4 G4 E4" } } }
timeline: [{ layers: { v1: short long } }]
```

## Tempo changes and fermatas

`tempo: { from, to }` of a section changes the tempo over the section; without `from` it starts at the song tempo. The
note field `fermata` makes every voice wait for that many beats at the end of the note; a rest takes it as well.

```yaml
sidwave: 1.8
title: Slowing down
tempo: 120
instruments: { organ: { waveform: pulse, adsr: [1, 0, 12, 4] } }
voices:
  - { id: 1, instrument: organ, patterns: { a: { groove: "C5 B4 A4 G4" }, z: { groove: [F4, E4, { note: D4, fermata: 1.5 }, C4] } } }
  - { id: 2, instrument: organ, patterns: { b: { length: 0.5, groove: "C3 E3 G3 E3 F3 A3 G3 B2" } } }
timeline:
  - { bars: 1, layers: { v1: a, v2: b } }
  - { bars: 1, tempo: { from: 110, to: 60 }, layers: { v1: z, v2: b } }
```

## Slices of a sample

`slices: 8` of a sample definition `loop` defines `loop.1` to `loop.8`, equal parts of it. Only the parts that the score
plays take memory. A definition can also play one part (`slice: 3/8`, or `start_ms` and `end_ms`) and play backwards
(`reverse: true`).

```yaml
sidwave: 1.8
title: Chopped
tempo: 150
sids: [{ id: main, address: $D400, model: "6581" }]
kit: { p: "sample:loop.1", s: "sample:loop.2", x: "sample:back", h: "sample:half" }
samples:
  rate: 4000
  defs:
    loop: { kit: snare, slices: 2 }
    back: { kit: kick, reverse: true, start_ms: 10, end_ms: 90 }
    half: { kit: hat, slice: 1/2 }
voices:
  - { id: d1, digi: main, patterns: { a: { length: 0.5, groove: "p s h p s p [s s s] x" } } }
timeline: [{ bars: 1, layers: { d1: a } }]
```
