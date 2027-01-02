# 0003. SIDSource 1.9: what the version adds, and how its parts work together

Date: 2027-01-01

Status: Accepted

Decision record: [ADR-0023](../adr/0023-sidsource-1.9.md)

## Need

Songs of trackers need several constructs that SIDSource 1.8 does not have. Built one by one they would get different words, units and orders. This spec lists the known gaps, decides each, and holds every rule of the version once. The other specs have the need, the figures and the text of one part, and refer to the rules here.

Summary:

- **1.9 only adds.** Every form of 1.8 keeps its meaning and its bytes, also with 1.9 in the first line. Where this spec names no new form, the text of 1.8 ([`sidsource.md`](../../sidsource/data/sound/sidsource.md)) decides.
- **Parts:** `tables_end` ([0001](0001-tables-until-the-next-attack.md)), `row_pause` of the pitch ([0002](0002-pitch-rests-on-the-row.md)) and of pulse tables with `pause` and `continue` ([0011](0011-pause-of-a-pulse-table.md)), `continue`, `delay` and `wrap` of filter tables and the filter `type: none` ([0004](0004-filter-tables-that-go-on.md)), `set` on new notes and rests and `late` on rests ([0006](0006-changes-on-every-entry.md)), `period` and `rise` of a vibrato ([0007](0007-exact-vibrato-and-late-slides.md)), and here: copyright, fractions, and rows of a part of a frame.
- **Looked at and left out**, each with its evidence: an envelope in a wavetable step ([0005](0005-envelope-in-a-wavetable.md)), key tracking ([0008](0008-key-tracking.md)), a growing vibrato ([0007](0007-exact-vibrato-and-late-slides.md)), a second form for a filter change and `late` on ties ([0006](0006-changes-on-every-entry.md)), a tempo of a pattern ([0009](0009-tempo-of-a-pattern.md)). 1.8 can say each of them, within the limits that these specs name.
- **Later:** FM voices ([0010](0010-fm-voices.md)), the version after 1.9.
- **Changes that would break a score** are not in 1.9. They are [a list](#breaking-changes-for-a-later-major-version) for a later major version.
- The maintainer accepted all parts on 2027-01-01. Nothing is built, except prototypes of 0001, 0002 and 0011.

The rules were written as a program, the reference. [How the reference was checked](#how-the-reference-was-checked) says what was measured with it and what was not.

## Songs

GT: GoatTracker, 336 songs, of which 240 or 323 were counted where the table says so. SW, SF2: 117 and 65 decoded songs of SID-Wizard and SID Factory II. The numbers are needs and not gains, and a song can have several.

| Gap | Songs | Decision |
| --- | --- | --- |
| Tables go on after the gate closes | 245 of 288 GT; 113 and 84 of 117 SW; 62 of 74 SF2. 40 of 105 measured songs pass only with it | `tables_end` |
| Pitch rests in the first call of a row | 65 pass without, 117 with it, of 288 GT | `tempo.row_pause` |
| Pulse table rests in one call of each row, or once | 335 of 336 GT pass in a model, compared with themselves, with both, 134 without | `row_pause` of the instrument, `set: { pulsetable: pause }` |
| Pulse table goes on across an attack | 40 of 336 GT fall below the limit without it; two more give no text, because each continued sweep needs an instrument | `pulsetable: continue` |
| Rows of a part of a frame | 11 of 336 GT | fraction in `tempo.frames` |
| Filter table from the present values; one call after the gate; through the end of its range | 47 of 240; 9 of 20; 6 of 240 GT | `continue`, `delay`, `wrap` of the filter table |
| A voice in the filter without a mode | 7 of 435 SF2, 2 of 78 SW, 0 of 336 GT | `type: none` |
| Filter change on a new note; volume change on a new note; either of them before the first note | 55, 33 and 36 of 323 GT | `set` on new notes and rests |
| Filter change by a voice while the table of another one moves the filter | 9 of 336 GT | the same `set` in the voice whose table runs: an existing form on a held note, new in 1.9 on a note and a rest. This voice must still have the table after the release and the new note of its entry ([0006](0006-changes-on-every-entry.md#decision)) |
| Rest that begins before its pattern | 80 of 240 GT | `late` on rests |
| Vibrato: period in calls; above 12 Hz; to one side | 164 of 336 GT; 42 of 323 GT and 20 of 117 SW; 12 of 117 SW | `period`, `rise` |
| Vibrato that grows | 11 of 117 SW | existing form: `add` steps in a wavetable. A pitch program of the instrument is rewritten with them, and may need a version for some pitches where a `note` step resets the pitch |
| Envelope in a wavetable | 15 of 336 GT (613 places) | existing form: a tie with `set: { adsr }` |
| Key tracking | 60 of 117 SW play a note with it | existing form: an instrument for each pitch |
| Copyright line | 231 of 231 GT | `copyright` |
| Released gate that opens again without an attack | 5 of 65 SF2 | existing form: ties with `set: { gate: false }` and `set: { gate: true }` |
| Slide under a wavetable that sets the pitch | reported for 17 of 65 SF2 | existing form: `set: { slide: { add } }` adds to the steps. The importer's message concerns `bend` |
| Envelope during the hard restart | 11 of 240 GT | existing form: `with: { hard_restart: { adsr } }` on the next note |
| Rows that differ between voices | at most 18 of 336 GT | existing form: `tracks.v2.tempo` |
| Filter, volume, vibrato or table command in a wavetable | 1, 2, 1 and 2 of 240 GT | existing form: `set` on a tie |
| Noise with a second waveform by a command | 1 of 336 GT | existing form: a wavetable with one step |
| Rows that change their length in the song | 91 of 336 GT | existing form: sections, and `tracks` for the voices |
| FM sound | 17 of 61,722 files of HVSC | 0010, later |

Each existing form was played by the compiler of today; the values are in [Scenarios](#scenarios). It is not shown that SID Factory II adds a slide to the pitch of its wave table: in 11 of its songs with slide commands no trace has this movement.

Limits that need no text:

- **Filter offsets, a defect of the player.** The specification says `clamp(table value + filter_mod offset + section offset)`. The player ignores both offsets while a filter table runs. Record [0021](../adr/0021-changes-before-version-1.md) calls this the correction of a defect. It is a change of its own and not a part of 1.9. It can change scores that have both: `filter_mod` is in 3 committed scores, and 22 of 107 committed score files name a section filter and a filter table (found by text search, so an upper limit).
- **More than one call a frame.** `slide.add`, `portamento.add` and `add` of a wavetable act in each call at `speed` above 1, and the specification says in each frame. 10 committed and 12 converted scores are written against it. The same change of its own has to decide this.
- A glide of more than 255 calls is refused (13 of 337 GT). B7 is refused on PAL, also when `tuning.registers` gives it a value. A frame grid outside 30 to 900 BPM is refused (12 SF2). `call_rate` together with `songs` is refused.

Left out: free register writes ([ADR-0006](../adr/0006-no-register-lists.md)); slides in cents, because `add` says each of them in register units; external input through the filter (17 of 323 GT), because nothing is connected to it; the pause of DMC, Music Assembler and Future Composer in the call that reads an event, because no importer reads these formats.

## What was tried

Each spec says why the existing text is not enough. For the parts that are defined here: 1.8 refuses `copyright` and writes a fixed text into the field "released" of a SID file. `length`, `len` and `bend.beats` take `"1/12"` in 1.8, and `tempo.row` and other lengths take a number only, so a writer has to write `row: 0.08333333333333333`. `tempo.frames` takes whole frames, so rows of 7 calls at `speed: 2` cannot be written as a grid.

## Scenarios

Existing forms, played by the compiler of 1.8:

```gherkin
Scenario: a gate that opens again
  Given a pulse table that adds 16, rows of 8 calls, and the entries C3, a tie with set: { gate: false }, a tie with set: { gate: true }
  Then the gate closes in call 8 and opens in call 16, and the width goes on adding 16 in each call

Scenario: a slide under a wavetable
  Given the wavetable steps +0, +4, +7 in a loop and a tie with set: { slide: { add: 10 } }
  Then the steps go on, and each round is 30 units higher

Scenario: an envelope of its own in the restart
  Given a note with with: { hard_restart: { frames: 2, adsr: [1, 2, 3, 4] } }
  Then the envelope before it is 1 2 3 4 for two calls

Scenario: noise with a second waveform
  Given the table n: { steps: [{ wave: noise+saw+pulse, test: true }] } and a tie with set: { wavetable: { use: n, step: 0 } }
  Then the control register is $E9 from this call on, and the pulse table goes on

Scenario: an envelope in the middle of a drum
  Given adsr [0, 9, 15, 0], hard_restart { frames: 0 }, rows of 8 calls of 1/4 beat, and twice the entries { note: C3, len: 1/16 }, { note: "~", len: 3/16, set: { adsr: [0, 4, 6, 3] } }
  Then the envelope is 0 9 15 0 in calls 0, 1, 8 and 9, and 0 4 6 3 in all others

Scenario: a vibrato that grows
  Given the wavetable { note: "+0" } and steps of one call each with add: 12, 14, -16, -18, -20, -22, 24, 26, 28, 30
  Then the distance from the note in calls 0 to 10 is 0, 12, 26, 10, -8, -28, -50, -26, 0, 28, 58

Scenario: a filter without a mode, when the voice has no filter table
  Given a table in voice 1 and, later, a tie in voice 2 with set: { cutoff: 500, resonance: 8, route: [2] }
  Then from this call on the cutoff is 500, $D417 is $82 and no mode is on

Scenario: a section volume and a set in one call
  Given a section whose volume is 12 on the SID, and a tie with set: { volume: 9 } in its first call
  Then the volume is 12 from this call on
```

Parts of this spec, calculated by hand:

```gherkin
Scenario: a field of 1.9 in an older score
  Given a score with sidsource: 1.8 and tables_end in an instrument
  Then it is refused with "$.instruments.lead.tables_end: tables_end needs sidsource: 1.9; change the version in the first line"

Scenario: only the header changes
  Given any score of version 1.8
  When its first line says 1.9
  Then it compiles to the same bytes

Scenario: rows of half a frame
  Given speed 2, tempo { frames: [7/2], row_pause: { pitch: 0 } } and slide { add: 20 }
  Then the distance from the note in calls 0 to 8 is 0, 10, 20, 30, 40, 50, 60, 60, 70
  And at speed 1 the score is refused with "tempo.frames: 7/2 frames are 3.5 player calls; a time needs a whole number of calls"

Scenario: two releases in one call
  Given voice 1 with a filter table from 900 and voice 2 with one from 400, both adding 8, and a rest in both voices in call 16
  Then the table of voice 2 goes on after the release, in whichever order the file names the voices

Scenario: numbers that a computer would round
  Given speed 2 and tempo { frames: [9007199254740993/9007199254740992] }
  Then the score is refused with "tempo.frames: the numbers of a fraction are at most 65535"

Scenario: a fraction is the number
  Given row: 1/12 in one score and row: 0.08333333333333333 in another
  Then both compile to the same bytes

Scenario: the copyright line
  Given copyright: 2027 Example Label
  Then the field "released" of the SID file is "2027 Example Label", and the player has the same bytes as without it
```

## Text

Three songs that use the parts. They play in the reference.

```yaml
sidsource: 1.9
title: Last Tram
copyright: 2027 Example Label
tempo: { frames: [6], row: 1/4, row_pause: { pitch: 0 } }
instruments:
  drum:
    waveform: pulse
    adsr: [0, 9, 15, 0]
    wavetable: [{ wave: noise, note: C6, frames: 2 }, { wave: pulse, note: G2 }]
  bass:
    waveform: saw
    adsr: [0, 8, 8, 4]
    filtertable: [{ cutoff: 360, resonance: 11 }, { add: 18, frames: 30 }]
  lead:
    waveform: pulse
    adsr: [1, 9, 9, 6]
    pulsetable: [{ set: 700 }, { add: 24, frames: 60 }, { add: -24, frames: 60 }]
    row_pause: { pulsetable: 2 }
    tables_end: { pulsetable: hard_restart }
    vibrato: { depth_reg: 40, period: 6, delay: 10 }
voices:
  - id: 1
    instrument: lead
    patterns: { tune: { length: 1/4, groove: ["E4 ~ G4 ~ A4 ~ ~ ~", "G4 ~ E4 ~ D4 ~ ~ ~"] } }
  - id: 2
    instrument: bass
    patterns: { walk: { length: 1/4, groove: ["A1 - A2 - G1 - G2 -", "E2 - E3 - C2 - D2 -"] } }
  - id: 3
    instrument: drum
    patterns: { beat: { length: 1/4, groove: "C4 - - - C4 - C4 - C4 - - - C4 - - C4" } }
timeline:
  - { bars: 2, layers: { v1: tune, v2: walk, v3: beat } }
```

```yaml
sidsource: 1.9
title: Harbour Fog
tempo: { frames: [12], row: 1/4 }
instruments:
  pad:
    waveform: pulse
    adsr: [9, 8, 10, 11]
    pulse_width: 1400
    filtertable: { continue: true, steps: [{ add: 2, frames: 120 }, { add: -3, frames: 80 }] }
  flute: { waveform: tri, adsr: [4, 6, 11, 8], vibrato: { depth_reg: 20, period: 10, delay: 20 } }
voices:
  - id: 1
    instrument: pad
    patterns:
      chords:
        length: 4
        groove:
          - { note: A3, set: { cutoff: 500, resonance: 6, route: [1], volume: 10 } }
          - F3
          - { note: C4, set: { volume: 13 } }
          - G3
  - id: 2
    instrument: flute
    patterns: { song: { length: 1, groove: ["- - E4 C5", "A4*2 - F4", "G4*3 E4", "D4*2", { note: "-", late: -6 }, "-"] } }
timeline:
  - { bars: 4, layers: { v1: chords, v2: song } }
```

```yaml
sidsource: 1.9
title: Airlock
tempo: { frames: [7, 5], row: 1/4 }
instruments:
  alarm: { waveform: pulse, adsr: [0, 0, 15, 4], vibrato: { depth_reg: 40, period: 8, rise: 4 } }
  dive:
    waveform: saw
    adsr: [0, 10, 10, 6]
    slide: { add: -60 }
    filtertable: { delay: 2, wrap: true, steps: [{ cutoff: 1800, type: bandpass, resonance: 12 }, { add: 24, frames: 90 }] }
voices:
  - { id: 1, instrument: alarm, patterns: { a: { length: 2, groove: ["A4 -"] } } }
  - { id: 2, instrument: dive, patterns: { a: { length: 2, groove: ["C6", { note: "-", set: { resonance: 15 } }] } } }
timeline:
  - { bars: 1, layers: { v1: a, v2: a } }
```

## Meaning

### Words

| Word | Idea | Where |
| --- | --- | --- |
| `tables_end` | the event that ends a table | instrument |
| `row_pause` | the movement stands still in one call of each row: `n` calls before the next row, 0 is the first call | `tempo` for the pitch, instrument for the pulse table |
| `pause` | the pulse table stands still for one call | `set.pulsetable` |
| `continue` | go on with what is there | filter table (the values); `pulsetable: continue` (the whole table) |
| `delay` | frames until something starts after the attack | vibrato (1.8), filter table |
| `wrap: true` | count through the end of the range | pulse table (1.8), filter table |
| `late` | player calls by which an entry moves | note, rest |

**The text of 1.8 decides** wherever this section does not name a new form: how a value is read, what `extends` and `with` replace, which voices a filter table routes, what `set` changes, and when a table of `filter.owner` stops.

### Times

- **Frames.** `delay` of a filter table, `period` and `rise` of a vibrato and each value of `tempo.frames` is a whole number or a fraction `a/b` of whole numbers. `a * speed` has to be divisible by `b`. `a` and `b` are at most 65535. A decimal number with a part behind the point is refused. `late` and `row_pause` count player calls.
- **Beats.** In a 1.9 score the lengths in beats that take only a number in 1.8 also take `a/b` with whole numbers and `b` above 0: `row`, `swing_unit`, `delay_beats`, `hold_beats`, `fermata`, `length_beats`, `filter_env.speed`, the beats of `filter_mod`, `beat` and `at_beat`. YAML reads `1/12` as text, so no quotes are needed. Fields that take fractions in 1.8 (`length`, `len`, `bend.beats`) are read as in 1.8.
- **Rows.** A row is one step of the frame grid that the voice plays: that of its track, else of the section, else of the song. The rows start with row 0 at the start, at each section, and again at the loop target, also in the first pass. A pattern that ends inside a row does not move the rows.
- **Pauses of rows.** A row of `n` calls or fewer, or of one call, has no pause. A score is refused when a grid that plays the field has no row that can have it, and when the tempo is no frame grid. For the pulse table this counts for each grid in which a note of the instrument starts.

### Three clocks

| Clock | What counts on it |
| --- | --- |
| Every call | steps of the wavetable and the filter table, `delay` of a filter table, `gate_off`, `hard_restart`, `late`, everything in beats |
| Calls in which the pitch moves: all calls behind an attack that are no pause, also the first call of a legato note or a tie, and the calls after the release | `delay`, `period`, `rise` and `fade` of a vibrato, `slide`, `portamento`, `glide`, `bend.frames`, `slide_from` |
| Calls in which the pulse table moves: all but its pauses | the steps of the pulse table |

A `bend` or `slide_from` that needs more moving calls than there are up to the next note or rest is refused, as today. `bend.beats` is refused beside `tempo.row_pause`, because it counts on the first clock.

### The order of a call

The voices of a SID are played in the order of their channels, whatever the order in the file. Each voice completes its call before the next one:

1. the pitch moves, when the call is on the second clock. So a legato note starts behind the movement of its call;
2. a rest, `gate_off` or the first call of a hard restart;
3. a new note, or a filter table whose `delay` is over;
4. `set`;
5. the wavetable and the pulse table take their step.

Then each SID takes the step of its filter tables and writes the filter, and last the volume. A section `volume` that changes in this call wins over a `set`. The writes of a call keep the order and the gaps that `player` sets today; the specs of 1.9 name only the values at its end.

It follows that a higher voice, which is the one on the higher `channel` of the SID, wins in one call, that a table starts before the `set` of its own entry, and that a first step which names a value wins over that `set`.

### Tables and their end

`tables_end` names the event for the wavetable, the pulse table and the filter table:

| Value | The table stands still from |
| --- | --- |
| `release` (default) | the events of 1.8: rest, `gate_off` and hard restart for the wavetable and the pulse table; for the filter table the release of 1.8 |
| `hard_restart` | the first call of the hard restart before the next note |
| `next_attack` | nothing; the next attack replaces it |

- In the call in which a wavetable stops it takes the step that is due, as in 1.8. Pulse and filter tables take none.
- A pulse table with `reset: false` or `alternate` goes on until the next attack, as in 1.8. `release` or `hard_restart` for it is refused, also when `set` starts it.
- `gate: false` in a step and `set: { gate: false }` are no release.
- After a release the gate stays closed, also when a step says `gate: true`.
- `hard_restart.wave` and `hard_restart.test` win over the wavetable during the restart.
- The instrument of the note that sounds decides, not that of the next note.

### Pulse tables

- A table never moves the width in the call in which a note with `pulsetable: continue` starts; otherwise a table acts in the call in which it starts, and no pause holds that call. A table that `reset: false` keeps does not start, so a pause holds it.
- `row_pause` is a field of the instrument and counts for the table that runs under its notes, whoever started it.
- `set: { pulsetable: pause }` holds the table in the call of the entry. If this call is a pause already, it is one pause.
- `pulsetable: continue` in an instrument keeps the width of the voice and the running table with its step, also one that stands still after a release or a restart. A voice starts at width 0 and without a table. `pulse_width` of such an instrument has no effect.

The three forms that keep something:

| Form | Width at the attack | Step at the attack | First call |
| --- | --- | --- | --- |
| `pulsetable: { continue: true, steps }` (1.8) | kept | first step of its own table | moves |
| `pulsetable: { reset: false, steps }` (1.8) | `pulse_width` | kept, when the instrument is the same | moves |
| `pulsetable: continue` | kept | kept, also from another instrument | stands still |

### The filter

Which table drives the filter, who is routed, and what a release does is the section "Filter" of "When things happen" in the text of 1.8. New are:

- **`tables_end`.** `filtertable: hard_restart` and `next_attack` leave out the release: the filter is not handed back. With `hard_restart` the table stands still from the first call of the restart.
- **`continue: true`** starts the table from the present filter. The source is the table that drives the filter at the moment of the start: after the entries of the lower voices in this call, including a filter that they handed back and their `set`, and before the filter steps of the call. The cutoff, resonance, mode and voices in the filter all come from this one table. If it has no `route`, its voices are those that 1.8 filters at that moment. They stay the only ones: the new voice is added only when `route` names it, and it stays when it was among them. A table that a note of this same call started has no values before its first step, except those that a `set` gave it or that it took over with its own `continue`; the next voice reads these. The fields that it does not have yet come from the last filter that a table wrote to the chip, in the call before or earlier. So do all fields when no table drives any more. A table that got the filter back in this call and lost it again before its step has written nothing and is not the source. Before any table it is cutoff 1024, resonance 8, low-pass and no `route`. Offsets of a section or of `filter_mod` do not belong to it. Copied voices do not keep a table as a written `route` does.
- **`delay`** counts from the attack; until it is over the older tables go on, and the present filter is read when it is over. A waiting table is cancelled by the next attack of its voice, by the first call of the hard restart before it, and by a `set.filtertable` of its voice. A rest does not cancel it.
- A table with `delay` is refused in `set.filtertable`, because `set` starts a table in the call of its entry.
- **`wrap: true`** counts modulo 2048 instead of stopping at 0 and 2047.
- **`type: none`** in a step and in `set` switches the mode off. A voice in the filter is then silent. It belongs to its table, or to the voice that holds the filter by `set`, and stays there until a step or a `set` names another type. A table that a note starts has its own type, which is low-pass when none is named, and a table that gets the filter back has its own again. `set.filtertable` moves the table that runs, as in 1.8, and keeps its mode, also `none`, until a step or the `set` names a type. `continue` copies `none` like any other mode.

### `set` on new notes and rests, `late` on rests

- On a new note and on a rest `set` takes `cutoff`, `resonance`, `type`, `route`, `voice3_off`, `filtertable` and `volume`, with the meaning that they have on a tie in 1.8: they change the filter table that runs on this voice, and without one the voice takes the filter over. Which table runs is decided after the release, the handing back and the new note of the entry. So a rest keeps its table only when no older table of another voice takes the filter back. A table that waits does not run yet, and `set` does not cancel it. The fields of the voice stay refused there: on a note `with` says them, and a rest has no sounding note.
- `set` acts once, at the start of its entry. An echo, unison or follow voice makes the same change on the SID on which it plays, in the call of its source, as on a tie in 1.8.
- `late` on a rest moves its start, and with it the end of the entry before. If `gate_off` of the note before is earlier, the gate closes there. As with a note, a negative `late` at the loop target moves nothing in front of the target.
- An entry that `late` moves to or past the start of the entry before or behind it is refused, when one of the two is a rest with `late`.

### Vibrato

- `period` is a whole swing and comes to an even number of calls. `rise` is the length of the first rise, from 0 to half of the period. Without it a quarter of the period. 0 begins downwards.
- With `H` calls in half a period each moving call changes the pitch by `2 * depth_reg / H`, and a first rise of `n + 1/2` calls begins with half a step. The sum is rounded down to a register unit.
- `period` needs `depth_reg`, and excludes `rate` and `fade`. `rise` needs `period`.
- The new fields are allowed wherever 1.8 takes a vibrato: in an instrument, in `with`, in the `fx` of a pattern, in a note and in `set`. Only the `vibrato` of a note is merged, as in 1.8, over that of its instrument, or of its pattern when the instrument has none. In this merge `rate` removes `period` and `rise`, `period` removes `rate` and `fade`, and `depth` and `depth_reg` replace each other. Everywhere else a vibrato is replaced as a whole.

### What happens together

The reference played every pair of 39 features, and each feature with a loop, a section boundary and a change of the grid, in one small score: 858 combinations. 856 play. Two are refused:

| Refused | Message |
| --- | --- |
| `tables_end: hard_restart` or `release` beside a pulse table with `reset: false` | `tables_end hard_restart beside a pulse table with reset: false, which goes on until the next attack` |
| A jump between tables with and without `wrap` | as for pulse tables today |

For the others three properties hold in that score: the order of the voices in the file does not matter, `C3*2` plays as `C3 ~`, and a pattern can be cut in two.

### Copyright

`copyright` is a text at the top level, for the field "released" of the SID file. Without it the fixed text of today stays. `songs` cannot have their own. Characters and limits are those of `title` and `author`. SID version 5 packs the three texts into 96 bytes: if they do not fit, `copyright` is shortened first, then the author, then the title, each with a warning. Other formats take it where they have a place, or name it as lost.

### Raising a header

An older score is always read by the rules of its own version and never has to be rewritten. `sidsource upgrade` is an optional command. It changes the version in the first line, rewrites the forms that changed between the two versions, and keeps comments and layout. The result plays the same registers, or the command names the place and writes nothing. For 1.8 to 1.9 it changes the first line only.

### How the reference was checked

The reference is a program of about 200 lines without a 6502 player. What was measured with it:

- **Against the compiler of 1.8, small scores.** 666 scores written by a program or by hand, 90 of them with 59 calls and 576 with 151, the 25 registers of each SID at the end of each call, among them 17 scores of a reviewer. Registers of a voice before its first note are left out. In all but one the registers are equal in each call; in that one a wrapping slide that `set` replaces below 0 differs. The same scores with 1.9 in the first line give the same result.
- **Not covered by the reference:** `bend` in beats, `alternate` pulse tables, a vibrato with `fade`, copies (echo, unison, follow), volume and filter of a section; `filter_env`, `filter_mod`, effects, samples, several songs, and the writes inside a call. It refuses the first five of these groups. For these only the text of 1.8 speaks, and a player has to show that their bytes stay.
- **Against the compiler of 1.8, real songs.** 101 converted GoatTracker songs, 2,000 calls: in 100 the 25 registers are equal in each call. These are texts against texts, not against the original songs. In one the text holds lengths with 8 digits, which are one call short at the end of a long track.
- **Against hand calculations.** 126 scenarios of this version, calculated by hand or from the source of a tracker. 22 of them are refusals.
- **Broken on purpose.** 107 copies of the reference with one broken rule each, 21 of them planted by two reviewers: all are found by the scores and scenarios above. This says that these rules are tested, and not that every rule is. Each review so far planted faults that the scenarios of its time missed: 13 of 20, and then 6 of 12.
- **Known difference.** A written `hard_restart` freezes a pulse table with `reset: false` in the player of 1.8, against its text. The reference follows the text. This is a defect of its own and does not belong to 1.9.
- **Not shown.** There is no player for 1.9, except the prototypes of 0001, 0002 and 0011. Copies and section volumes were played with the compiler of 1.8 only.

## Default

Every field is absent by default, and the program then does what 1.8 does. Nothing of 1.8 changes, so raising a header changes no byte.

### Breaking changes for a later major version

These would make the language shorter or clearer. All but one have a workaround or need none; for `reset: false` the later form is not decided. So they do not justify a new major version now ([ADR-0021](../adr/0021-changes-before-version-1.md)). Scores: committed (of 159) / converted texts (of 322). "-": not counted.

| Today | Later | Benefit | Workaround in 1.9 | Scores |
| --- | --- | --- | --- | --- |
| `set: { cutoff: 600 }` of a voice without a filter table takes the filter over | changes what it names in the filter that sounds | a filter command stands in the voice where the composer hears it | the same `set` in the voice whose table runs, when it still has the table after the release and the new note of its entry | 1 / 67 |
| a `set` of the filter without `type`, in a voice without a filter table and on a SID without `filter_env`, switches the mode off | only `type: none` does | a voice without a mode is written, not implied | write `type: none` | - |
| `waveform` in an instrument, `wave` in a step | `wave` | one word | none needed | 146 / 322 |
| `sawtooth`, `triangle`; `.`, `r`, `rest`; `_`; chord aliases; layer keys `2`, `voice2` | one spelling each | fewer spellings to read | the formatter writes one | 33 / 1, 2 / 0, - |
| `calls`, and `late`, `row_pause`, `wait` in calls | frames with fractions | one unit for short times | fractions in new fields | 8 / 12 |
| vibrato `rate` with `depth_reg`, rounded to four calls | `period` | no hidden rounding | `period` | 1 / 244 |
| `slide.speed` in frames, `pwm_sweep.speed` in Hz, `filter_env.speed` in beats | `frames`, `rate`, `beats` | a word names its unit | none needed | 2 / 0 (`pwm_sweep`) |
| `loop` beside the wavetable of an instrument | inside the table | one place | the place inside works too | 20 / 252 |
| `reset: false` beside `continue` | not decided: `reset: false` sets the width and moves in the call of the attack, `pulsetable: continue` does neither | fewer forms that look alike | none | 41 / 0 |
| `set.portamento` | `portamento` of the note | one place | use the second | 0 / 0 |
| `tables_end: release` as the default | `next_attack` | shorter converted texts | write the field | - / 322 |

**1.9 beside a 2.0 with these changes.** 2.0 would have about ten words and two exceptions less (a filter `set` that depends on the voice, the unit of `calls`). The lines of a song hardly change: the word `waveform` is the only frequent one, and `tables_end` takes at most one line for each instrument. No song becomes more exact. The recommendation is 1.9.

## Validation

- `sidsource: 1.9` or `"1.9"`. A field of 1.9 in an older score is refused at its place with the version that it needs. Forms that an older version refuses keep their error. A library has the rules of its own header.
- The schema gets 1.9 in `languageVersion` and the new fields, and `language-fields.json` gets each field with its record. `sidsource.md` marks them "since 1.9".
- YAML reads `1.10` as 1.1. The version after 1.9 needs quotes, or the number 2.0.

## Cost

Each part adds its bytes only to a score that uses it. "Measured" is a prototype on one score with three voices; the others are estimates.

| Part | Bytes | Cycles a call, at most |
| --- | --- | --- |
| `tables_end` | 90 measured, 20 more for the other values | 197 measured in the longest call, 225 in the mean |
| `row_pause` of the pitch, of pulse tables | 76 and 86 measured | 105 and 93 measured |
| `pause`, `pulsetable: continue` | 15 each | 10 |
| filter table (`continue`, `delay`, `wrap`) | 60 | 25 |
| `set`, `late` | 0 to 90 | not estimated |
| vibrato (`period`, `rise`) | 60 | 30 for each voice |
| copyright, fractions | 0 | 0 |

Before the code of a part is merged, its bytes and cycles are measured against the same score without it. One score cannot show every peak, so there are four, each with three SIDs: nine attacks in one call; nine held notes whose pitch and pulse table move; three filter tables whose `delay` ends in one call; nine rests with `set`. A part passes when the score with the part stays inside the time of a call at the highest speed at which the score without it does. A 1.8 score with nine attacks has a peak of 14,135 cycles, and a call has 19,656 cycles at speed 1 and 4,914 at speed 4, so the first score is measured at speed 1. The speeds of the others, and all cycles of the combinations, are not measured.

## Decision

One version with all parts, each with its own record.

- **Each part in a version of its own:** every client would follow several versions, and the parts would be designed without each other.
- **Version 2.0 with the breaking changes:** see [above](#breaking-changes-for-a-later-major-version). No song gains by it.
- **The new meaning on the old form `set: { cutoff }`:** it would change valid scores, among them a complete `set` of all fields.
- **A second form `set: { filter: {...} }` for the new meaning:** [ADR-0021](../adr/0021-changes-before-version-1.md) excludes a second spelling beside an old form, and 9 of 336 songs need the meaning ([0006](0006-changes-on-every-entry.md)).
- **A mode "like a tracker" in the header:** the text would no longer say what sounds.
- **`calls` beside `frames` for the new times:** a fraction of a frame says the same at every speed.
