# Your first tune {#first-tune}

**What you will hear** is a melody starting on a long E, then the same melody with a bass. You will add a second
part and play both parts in order.

## A melody

In the folder from chapter 2, save this text as `melody.yaml`. Keep the indentation. Then run the command below it
in the terminal. Leave it running while you edit the score. Each save is heard at once.

{{score 04-melody.yaml}}

``` sh
npx sidsource live melody.yaml
```

`sidsource: 1.9` names the score language version. `title` names the piece. `tempo` counts beats per minute.
A *beat* is the steady pulse you tap your foot to. `sids` specifies one chip at the standard address `$D400`,
using the newer SID model, `8580`.

`voices` gives voice 1 a *pattern*, a list of notes named `first`. Its `groove` lists the notes. A *bar* groups
four beats here. Each quoted line covers one bar. The hyphen before the quotes starts a list item.
`timeline` tells voice 1 (`v1`) to play `first` for four bars, then start again.

## Notes, holds and rests

A note has a letter from `A` to `G` and an octave number. A `#` after the letter raises the pitch one semitone,
the distance to the next piano key, black or white. `A4` is one *octave* above `A3`. It has twice the frequency.

`length: 0.5` gives each note, hold or rest half a beat. Eight fill a bar.

| Entry | Meaning |
|---|---|
| `E5` | Start this note. |
| `~` | Hold the note that sounds for one more entry. |
| `-` | Release the current note and start no new one. |
| `|` | End of a bar. It takes no time. |

So the first bar, `E5 ~ ~ A4 C5 ~ B4 A4`, is a long E lasting three entries, a short A, a C held for two, then B and A.

{{figure first-score: The first four bars. Above each bar is the text of the score, below it the notes the compiler made from it: a higher block is a higher note, a longer block a longer note.}}

With bar lines present, SIDSource checks each bar's length. Delete one `~` in the third bar of `first` and save.
The terminal reports `group 3`, the third bar of that pattern. Restore the `~` and save before continuing.

{{figure bar-error: The message for a bar that is half a beat short.}}

## A bass

Voice 2 plays low notes under the melody. In `melody.yaml`, replace the `timeline:` line and everything below it
with this block. Keep voice 2 aligned with voice 1.

{{score 04-bass.yaml}}

{{experiment add-bass figure}}

`waveform: saw` gives voice 2 a buzzing tone. The bass uses low notes and notes an octave higher. The `layers`
map puts the two patterns in the same four bars, so the voices play together. Save to hear them.

{{figure first-voices: The first two bars of each voice, rendered alone by the SID emulation. Each swelling shape is one note.}}

## An answer

Add four more bars to each voice. Under voice 1's `patterns`, paste this block after `first` and before `- id: 2`.
Align `second:` with `first:`.

{{score 04-answer.yaml 1}}

Under voice 2's `patterns`, paste this block after `low` and before `timeline:`. Align `down:` with `low:`.

{{score 04-answer.yaml 2}}

The `#` in `G#4` raises the note a semitone. Outside quotes, a `#` at the start of a line or after a space
starts a comment.

## Sections

A named *section* gives the voices their patterns for a group of bars. Replace `timeline:` and the line below it
with the block below.

{{score 04-answer.yaml 3}}

`timeline` now lists the sections by name, in order. `level` sets how loud a section is, with the marks of written
music: `mf` is medium loud and `ff` very loud. The answer is louder than the opening.

{{experiment add-answer figure}}

## Take it to the C64 {#to-the-c64}

Save `melody.yaml` to hear the eight-bar tune. Press Ctrl-C in the terminal, then run the command below.

``` sh
npx sidsource compile melody.yaml
```

SIDSource writes `melody.prg` in the same folder. Open it in VICE or use the C64 steps in [Setting up](#setting-up)
with this file.

## One thing to change {.unlisted}

{{experiment repeat-opening body}}

::: depth
## In depth

A note sets a 16-bit frequency register: register = frequency × 16777216 / clock. On PAL, with a clock of 985248 Hz,
A4 = 440 Hz is register 7493 (`$1D45`). Notes run from C0 to B7. The highest one a PAL machine can play is A#7.

A voice without instrument fields plays a pulse wave of width 2048, half of the 4096 steps, with ADSR `22A3`. Before
each new note the player runs a hard restart of 2 frames. One PAL frame is 19.95 ms.

At `tempo: 125.31` a beat is 24 frames and an entry of `length: 0.5` is 12 frames. SIDSource starts notes on player
calls. `lint` reports when a quarter of a beat does not fit a whole number of calls and gives nearby tempos that do.

A level scales the sustain value that is written when a note starts: `mf` multiplies it by 10/15 and `ff` leaves it
as it is. A sustain of 10, the default, becomes 7 under `mf`. A held note keeps its level.
:::
