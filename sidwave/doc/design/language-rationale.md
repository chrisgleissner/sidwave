# SIDWave language design rationale

This document records why SIDWave constructs exist and why alternatives were rejected. It is not shipped with the
npm package and is not part of the language reference; the reference is
[data/sound/sidwave.md](../../data/sound/sidwave.md). The sections were moved from the specification when it was
rewritten for SIDWave 1.7. They describe the reasoning at the time each construct was added, so they refer to the
language version that introduced it (1.4 for songs, effects and libraries, 1.5 and 1.6 for the reconstruction
constructs) and to measurements made then. Test files and data files named here are in the sidwave repository.

Most 1.5 and 1.6 constructs were added so that a score recovered from an existing SID tune (`sidwave reconstruct`)
can reproduce the register writes of the original. Their sections follow one pattern:

- **Reproducer**: a tune or register pattern that the previous language version could not express.
- **Why the previous version cannot express it**: the missing construct.
- **Evidence**: how often the pattern occurred in the development tunes.
- **Design**: what was added.
- **Rejected alternative**: what was considered instead, and why it was not chosen.

## Songs

**Observed need.** A game or demo ships several songs (a title tune, an in-game loop, a game-over jingle) that use
one set of instruments and patterns. Reproducer: `data/sound/examples/game_songs.yaml` written as three SIDWave 1.3
documents (one `timeline` each) compiles to three PRGs of 2111, 2292 and 2082 bytes, 6485 bytes in total. Each PRG
holds its own copy of the 6502 player, the instrument tables, the frequency tables and the variables, and a game
has to load, place and start three players.

**Why 1.3 cannot express it.** A document is one song: `timeline`, `loop_to`, `end`, `length_bars`, `tempo` and
`speed` each exist once. A timeline can switch between sections but only in a fixed order, so a game that wants
"play the in-game loop now" has no way to ask for it. Concatenating the three timelines into one would play them
one after another and share one loop point and one tempo. Writing three documents duplicates the player and every
shared edit has to be made three times.

**Design.** An optional top-level `songs` list. Instruments, voices, patterns and named `sections` are shared. Every
song has its own `timeline` and may set its own `loop`, `tempo` and `speed`. The player holds one block of code and
one instrument table; `init` selects the song. When `songs` is absent, the document is one song exactly as in 1.3.

**Rejected alternative.** Several documents in one YAML stream (`---`). It duplicates instruments and patterns,
so a shared edit must be made in every document, and the compiler would have to find out which parts the documents
share. A `songs` list states the sharing.

**Lint.** `UNUSED-PATTERN` (a voice pattern that no song plays), `UNUSED-SECTION` (a named section that no song
uses) and `SONG-SILENT` (a song whose layers never play a pattern) are reported for documents with `songs`. Other
findings carry the name of the song in front of their position. A song without a timeline, or with an empty one, is
an error rather than a finding.

**Player cost.** Measured on the bundled emulator with the same 3-voice song once, twice and eight times in one
document (full song and one loop of each, `init` of each song included); the 1.3 row is the same song without `songs`:

| Songs | PRG bytes | Bytes beyond the streams | Worst play call (cycles) | Worst `init` (cycles) |
| --- | --- | --- | --- | --- |
| 1.3 document, one song | 2111 | 0 | 1795 | 4190 |
| 1 | 2111 | 0 | 1795 | 4190 |
| 2 | 2561 | 102 | 1805 | 4445 |
| 8 | 4763 | 216 | 1797 | 4370 |


## Effects

**Observed need.** A game plays a short sound when something happens (a shot when the fire button goes down, a
bounce when a sprite hits the screen edge) on top of music that keeps playing. Reproducer: the title tune of
`data/sound/examples/game_songs.yaml` is playing and the player fires. The sound has to start within one frame of the
button press, take one voice for a few frames, and give that voice back to the music, which has to be at the
position it would have reached without the sound.

**Why 1.3 and the 1.4 songs cannot express it.** A 1.3 score is a fixed sequence of play calls. A PRG has the three
entries install, `init` and `play`, and a game build has `init`, `play` and `stop`; none of them takes an event
(`test/sidwave14Effects`: "evidence for the need"). A sound written into the timeline plays at one fixed position of
the song, not when the player presses a button. Songs are no substitute: the sound would be a fourth song, started with
`init`, and `init` resets the whole player, so the title tune stops and starts over from its first play call when the
game calls `init(0)` again (the same test plays 100 calls of the title, switches to a shot song for 8 calls and back,
and the title writes its first call's registers again, not those of call 100). Two players, one for the music and one
for the effects, cannot share the three voices of one SID without writing over each other.

**Design.** An optional top-level `effects` mapping from the effect name to `{ priority, voices, steps }`. The player
gets a second, small program, the effect engine, and a new entry `sfx`: A = effect index, Y = the voice (1 to 3) or $FF
for any allowed voice. An effect owns a voice from the play call after `sfx` until its last step has run. While it
does, the music keeps running (its notes, tables and loops advance as always) but writes the seven registers of that
voice into a shadow instead of the SID; when the effect ends, the shadow is copied to the SID in the same play call,
so the music continues at the position it has reached. When the document defines no effects the player has no engine
and its bytes do not change.

**Rejected alternative.** Effects as songs (above): `init` resets the player, so starting an effect stops the music.
A variant that keeps the player running and only switches the stream pointers of one voice would put the effect into
the voice's command stream, where it cannot be started at an arbitrary frame and has no priorities. The effect engine
is separate from the streams.

**Player cost.** Measured on the bundled emulator (`src/sidwaveEmulator.ts`) with the three songs of `game_songs.yaml`
(three voices, the 1.4 song selector) at origin $1000; "worst play call" is the highest cycle count of one call over a full
pass plus one loop of every song, with the given number of effects started on every call:


## Player options: `player.soft_start` and `player.idle_writes`

**Reproducer.** A tune that sets the master volume to 15 in its first call and keeps it there. Recovered as a 1.4 score
and compiled, the 1.4 player writes volume 1, 2, ... 15 over its first 15 frames (`$D418`), so every call of the first
15 frames differs in the volume class.

**Why 1.4 cannot express it.** The soft-start ramp is part of every modern player (`softVolume`); no field switches it off.

**Evidence.** All 24 development tunes start at volume 15 without a ramp, so 24 of 24 differ at the first volume write.

**Design.** `player: { soft_start: false }` removes the ramp code; the default is `true`, which keeps the 1.4 bytes. The
player writes the chip volume of the song from its first call.

**Rejected alternative.** A volume ramp length in frames. No tune needs a ramp of a different length, and a ramp table is the
trace dump that the language avoids.

**Reproducer.** A tune in which one voice plays no note for the first seconds and whose player never writes that voice's
frequency registers. The 1.4 player writes the frequency registers of every voice in every call, including a voice that has
not started a note, so those registers differ from the tune in the pitch class from call 0.

**Why 1.4 cannot express it.** The frequency write of an idle voice is part of the player's voice loop; no field switches it
off. A rest or a silent note still writes the frequency.

**Evidence.** The development tunes show the difference at call 0 or in the first calls of a voice that starts silent (see
`data/reconstruct/dev-report.md`).

**Design.** `player: { idle_writes: false }` makes the player skip the frequency registers of a voice until it has an
instrument, that is, until the voice has played its first note. The default is `true`, which keeps the 1.4 bytes. Recovery
emits `false` when a voice's registers stay unwritten until its first note. The field belongs to the `player` object, which
accepts only `soft_start`, `idle_writes`, `steady_writes` (1.8), `start` and `init`; any other key is an error.

**Rejected alternative.** Initialising the registers of idle voices from the score. That adds a start-up write per voice for
no musical content, and a tune that never writes them still differs.


## Player options: `player.start`

**Reproducer.** A tune whose player, in its first calls and before any note, writes the test bit to the control registers
(`$08` to `$D404`, `$D40B`, `$D412`) and sets `$D417`. After the init call, the 1.4 player writes nothing in those calls.

**Why 1.4 cannot express it.** The language has no construct for register writes that are not part of a note, an
instrument or a global effect.

**Evidence.** Several development tunes write the test bit or filter registers in the first call after the init, before
any gate-on; the per-tune first differences are in `data/reconstruct/dev-report.md`.

**Design.** `player: { start: [ [ { reg: $D404, value: 8 }, ... ], ... ] }` lists the writes of up to 8 player calls, up to
32 writes per call, registers `$D400` to `$D418` of the first SID, in the given order. In each of these calls the player
writes only the listed registers and does nothing else; the song starts in the call after the last list. Recovery lists only
calls before the first gate-on of any voice. The option is limited to that start-up phase so that it cannot hold music.

**Rejected alternative.** An `init` register list written by the init routine instead of in play calls. The original writes
in play calls, and the F-diff compares call by call, so a write in the init call would be in the wrong call.


## Tuning: `tuning.cents` and `tuning.registers`

**Reproducer.** Gate-on frequency registers that no equal-temperament note produces under any single detune, for example
a player whose own note table holds values a few units away from the 16-bit equal-temperament registers.

**Why 1.4 cannot express it.** A voice `detune` shifts all notes of one voice by the same cents. A note table that is not
equal temperament (every entry off by its own amount) needs one register per note. Per-voice detune cannot express it, and a
score-level cents shift cannot either.

**Evidence.** The baseline run reports an exact-frequency candidate for 24 of 24 tunes.

**Design.** A top-level `tuning` with `cents` (-100 to 100, a shift of every note) and `registers`, a mapping from note
names (C0 to B7) to exact 16-bit register values (integer or `$hhhh`). Both replace entries of the 96-entry note table that
the player copies at init, for the clock of the document's `mode`. Nothing else in the player changes. Arpeggios, wavetable
note steps and the vibrato base use the same table. `tuning: {}` or an absent field keeps the equal-temperament table.

**Deviation from the S5 design.** The design proposed a note literal `f$1CD6` wherever a note name is accepted. A literal would
add a per-note payload to the stream and to the player's note start; the observed need is a player's note table, which a
table override expresses with no player change and no per-note cost. The literal is not implemented. A per-call exact
register is available as the wavetable step `reg` below.

**Rejected alternative.** Free tuning in cents per score only: it cannot express a table whose entries are not a constant
distance from equal temperament.


## Wavetable step `reg`

**Reproducer.** A percussion note whose frequency steps through values that are not notes (for example `$10C3`, `$430F`,
`$2187`, `$191E`) on consecutive calls.

**Why 1.4 cannot express it.** A wavetable step has a note (absolute or relative) or a linear `slide_to`; neither can write
an arbitrary register value.

**Evidence.** 21 of 24 tunes report a pitch-table candidate.

**Design.** A wavetable step may carry `reg: $hhhh` (or an integer 0 to 65535) instead of `note`. It reuses the raw-pitch
path that `slide_to` already uses, so the player code is unchanged; the value is the same on PAL and NTSC. `reg` cannot be
combined with `note` or `slide_to`.

**Rejected alternative.** A free-form per-call pitch list: it is a register dump, and the wavetable already has the step
structure.


## Pulse tables: width 0 and `wrap`

**Reproducer.** A pulse table that sets the width to 0, or whose `add` steps leave 1..4094 and continue modulo 4096.

**Why 1.4 cannot express it.** `set` accepts 1 to 4094 and fractions above 0, and `add` clamps to 1..4094.

**Evidence.** 20 of 24 tunes report a pulse-table construct the language cannot write.

**Design.** In 1.5, `set: 0` is accepted. A pulse table in mapping form may set `wrap: true`; its `add` steps then wrap
modulo 4096 instead of clamping. The player gains a short wrap branch only when a table uses `wrap`.

**Rejected alternative.** Explicit per-call widths: they are a dump of the trace.


## Speed up to 8 and rows of 1/128 beat

**Reproducer.** A tune whose player runs five or six times per frame (CIA timer set to a fraction of the frame).

**Why 1.4 cannot express it.** `speed` is limited to 1 to 4, and a pattern length or `len` is at least 1/64 beat, which at
speed 5 or more is less than one player call at tempos up to 220.

**Evidence.** 10 of 24 tunes call their player more than 4.5 times per frame (speeds 5, 6 and 8).

**Design.** In 1.5, `speed` is 1 to 8 and pattern length and groove `len` are at least 1/128 beat. A note still lasts at least
one frame (`speed` calls). The compiler's cycle budget check still applies: at the higher speeds the 1.4 player needs more cycles per
call than one call period holds at 1 MHz, and such a score is rejected with `use cpu: turbo` unless the measurement described under
"Cycle budget" shows that it fits.

**Rejected alternative.** Mapping a multi-speed tune onto a slower grid: the call timing then differs.


## Global registers: `global_table`

**Reproducer.** A tune whose player writes `$D417` or `$D418` with values that change independently of the notes: a
routing bit set in the middle of a note, a volume that is rewritten per call, or a cutoff sweep that runs while no voice
uses the filter.

**Why 1.4 cannot express it.** The player computes `$D415` to `$D418` from the SID's filter settings and from the filter
table of the sounding note. Nothing sets them on a timeline of their own.

**Evidence.** Filter and volume were among the most frequent differing classes of the 24 development tunes.

**Design.**

**Rejected alternative.** A filter table that belongs to a voice cannot describe a register that changes while that voice
plays no note, and it cannot describe `$D418` at all.


## Mid-note changes: `set` on a tie

**Reproducer.** A GoatTracker 2 note that holds for four rows while command `5xx` lowers the attack/decay on row 2
and command `Cxx` moves the cutoff on row 3. The note is not retriggered.

**Why 1.5 cannot express it.** A tie continues the note unchanged. Any change of ADSR, waveform, pulse width,
vibrato or filter needs a new note, which retriggers the gate, or a table, which belongs to the instrument and runs
from the attack.

**Evidence.** Every tracker listed above has commands that change a held note: GoatTracker `4xy`-`Dxx`, the SID
Factory II and CheeseCutter command tables, SID-Wizard small and big FX, JCH NewPlayer and DMC sound-change commands.
The importers drop these commands today.

**Design.** A groove entry in object form with `note: "~"` and a `set` mapping:

**Rejected alternative.** A separate effect column per pattern, as in trackers. It would give two ways to change a
note (columns and ties) and does not fit the per-entry groove.

**Player.** A stream opcode `SET` (`$EE`) with a field mask, followed by the field bytes. The handler and each field's
code are assembled only when a voice stream contains a SET with that field. The encoding is
`$EE mask [inst] [ad sr] [and or] [pwlo pwhi] [fmask [cutlo cuthi] [res] [type]]`; the player handles the mask bits
from bit 0 upwards and reads the operands in the same order:


## Named tables, references and jumps

**Reproducer.** A GoatTracker 2 song in which three drum instruments share one wavetable tail through a `$FF xx` jump,
and the lead instrument starts its pulse table at row 1 of a table that another instrument starts at row 0.

**Why 1.5 cannot express it.** Every instrument owns its tables. A table runs from step 0 and has one `loop` at its end;
there is no jump inside a table, no jump into another table and no way to share a table between instruments.

**Evidence.** GoatTracker wave, pulse and filter tables with jumps and pointers; SID Factory II, CheeseCutter and JCH
tables shared by instruments; SID-Wizard tables with jumps; NinjaTracker and DMC tables.

**Design.**

**Rejected alternative.** Copying the shared steps into each instrument. That is what importers do today; it loses the
structure and multiplies the steps.

**Player.** None. The compiler linearises every reference into the existing per-instrument table (a prefix and one
loop, which is always possible because tables have no conditions). From the start step it follows the steps in playing
order, through every jump and the table's `loop`; the first step that it reaches a second time becomes the loop
target. A table that ends without a loop also ends in the linearised table (a wavetable holds its last step). The loop
of a linearised wavetable becomes the instrument's `loop`. A pulse or filter table keeps the `reset` of the table it
starts in. A jump into a pulse table whose `wrap` differs, or into a pulse or filter table whose `reset` differs, is
an error, because a linearised table has one `wrap` and one `reset`.


## Filter: low-pass + band-pass, per-step routing and voice-3 mute

**Reproducer.** A GoatTracker filter table row `$B0` (low-pass + band-pass) that also routes voices 1 and 3 through the
filter, and a Hubbard-style tune that sets `$D418` bit 7 to mute voice 3 while it modulates the filter.

**Why 1.5 cannot express it.** The filter types do not include `$30`; the routing of a filter table follows the voice
that plays it; and no construct writes the voice-3 mute bit.

**Evidence.** GoatTracker filter table rows `$80`-`$F0`; the SID Factory II, CheeseCutter and JCH filter tables with a
routing mask; SID-Wizard filter control; Hubbard and Galway voice-3-off effects.

**Design.** `type: lowpass+bandpass` (`$30`) is accepted wherever a filter type is accepted: filtertable steps,
`global_fx.filter_env` and `set`. A filtertable step may set `route: [1, 3]`, the local channels of the SID routed
through the filter (`$D417` low nibble); it carries forward like `resonance`. A filtertable step may set
`voice3_off: true` or `false` (`$D418` bit 7). `voice3_off` is state of the SID, not of the voice: it defaults to
false and keeps its value until a filtertable step changes it.

**Rejected alternative.** A separate routing table. The routing changes together with the cutoff and resonance in every
tracker that has it, so it belongs in the filter-table step.

**Player.** The route and voice-3 code is added to the filter-table code only when a table uses it.


## Modulation in register units

**Reproducer.** A GoatTracker speed-table vibrato with an absolute depth of 40 frequency units, and a `1xx` slide of
24 units per frame.

**Why 1.5 cannot express it.** Vibrato depth is in semitones, portamento is a number of calls and `slide` reaches a
target interval. A depth or a slide that is constant in register units changes in semitones with the note and cannot
be written exactly.

**Evidence.** GoatTracker absolute speed-table vibrato and `1xx`/`2xx`/`3xx`; the SID Factory II, CheeseCutter and JCH
slide and vibrato commands; Hubbard vibrato, which is based on the frequency difference to the next note.

**Design.**

**Rejected alternative.** Converting register units to semitones at import. The result depends on the note and is not
exact.

**Player.** A register-unit vibrato and a free slide, each assembled only when an instrument (or a `set` variant)
uses it. `portamento: { add }` needs no new code.


## Exact frame-grid tempo

**Reproducer.** A GoatTracker song with funk tempo 6/5: the rows alternate between 6 and 5 frames.

**Why 1.5 cannot express it.** `tempo` is in BPM and the compiler rounds note onsets to frames. A tempo of 6/5 frames
per row has no BPM that reproduces the alternation, and `swing` scales the beats rather than counting frames.

**Evidence.** GoatTracker funk tempo (song tempo and the `E` command); SID Factory II and CheeseCutter tempo tables;
SID-Wizard tempo programs; JCH and DMC frame speeds.

**Design.** `tempo` accepts `{ frames: [f1, ..., fn], row: r }` at the top level, in sections, in timeline entries, in
songs and in tracks. `frames` has 1 to 16 integers from 1 to 255; `row` is in beats and defaults to 0.25. Row k starts
at the sum of `frames[i mod n]` for i < k, counted from the start of the entry, in video frames multiplied by `speed`.
The BPM for reports and exports is `60 × fps × row / mean(frames)`; it must lie in the 1.6 tempo range of 30 to 900
BPM, like a number tempo. A frame grid excludes `swing` and `tempo: { to }`
in the same entry, and `row` must divide every pattern length played under it. A section without its own tempo plays
on the grid of the document or song; a section with a number tempo leaves the grid.

**Rejected alternative.** A separate `speed_table` field. A frame grid is another way to give the tempo, so it is a form
of `tempo` and uses its existing places.

**Player.** None. The grid is applied when the streams are compiled, so it costs no player bytes or cycles. Every
timeline entry starts the program at row 0, and so does the loop target. An entry without a tempo of its own plays on
the grid of the document or the song. An entry with a number tempo or a ramp keeps the BPM timing and starts where
the previous entry ends. The hold of `end` continues the grid of the last entry. In the emulator trace of
`test/fixtures/sidwave-1.6/frame_grid.yaml` (`frames: [11, 10]`, `row: 0.5`, 143.2 BPM) the frequency changes at play
calls 0, 11, 21, 32, 42 and so on, and the song loops after 168 calls (test/sidwave16Compile).


## Per-voice order lists

**Reproducer.** A JCH or SID Factory II song in which voice 1 loops after 3 patterns, voice 2 after 4 and voice 3 after
1, with patterns of different lengths.

**Why 1.5 cannot express it.** The timeline is bar-synchronous: every section has one length for all voices, and the
song loops all voices to the same point.

**Evidence.** JCH and SID Factory II per-track order lists with independent loops; CheeseCutter and SID-Wizard track
lists; DMC sequences; Hubbard per-voice tracks with transposition; GoatTracker order lists with a restart position per
channel.

**Design.** `tracks` replaces `timeline`, `sections`, `loop_to`, `end` and `length_bars`, and excludes them and `songs`.
A song may have `tracks` instead of `timeline`. Each key is a voice key as in `layers`. `play` uses the 1.2 sequence
syntax (refs, `+N`/`-N`, `*count`, `-` for one bar of silence, `( ... )*count`), and each ref plays its pattern once for
its natural length, which need not be whole bars. `loop_to` (a 1-based item of the expanded list, or a pattern name) is
where the voice continues after its last item; the default is 1. `loop: false` plays the list once and then silences
the voice. A track may set its own `tempo`, a number or a frame grid.

**Rejected alternative.** Sections with per-voice lengths. They would keep the bar grid that the order lists do not
have.

**Player.** The player already loops each voice stream to its own offset; no change is expected.


## Wavetable step `note: hold`

**Reproducer.** The first frame of a GoatTracker, CheeseCutter or SID Factory II note, in which the player sets the new
waveform but writes the new note's frequency one frame later.

**Why 1.5 cannot express it.** Every wavetable step writes a frequency: the note, an offset, an absolute note or `reg`.

**Design.** `{ note: hold }`, with `wave`, the flags and `frames` or `calls` if needed, keeps the frequency register from
before the step. On the first step of an attack this is the previous note's pitch. It cannot be combined with
`slide_to` or `reg`.

**Player.** Wavetable mode 4. Each call stores the frequency that it writes; a `hold` step writes the stored value
again and skips the pitch, the vibrato and the slide. The store and the mode test are assembled only when a step uses
`hold`. Before the first note of a voice the stored frequency is 0.


## Cost of the 1.6 player features

Measured on the bundled 6502 emulator (`test/helpers/sidwaveEmulator.mjs`) with three voices that play the same
instrument (wavetable, pulse table and filter table) on PAL; "bytes" is the PRG growth including code, instrument
columns, stream bytes and per-voice state. "Set call" is the growth of the call that executes the SET on all three
voices, including the stream read that follows it.

| Feature | Bytes | Worst play call | Set call | Estimate per voice |
|---|---|---|---|---|
| `depth_reg` vibrato | +276 | +440 | | 150 per call |
| `slide: { add }` | +141 | +322 | | 120 per call |
| `note: hold` | +37 | -121 (a held step skips the pitch) | | 40 per call |
| `portamento: { add }` | +529 (PORTAMENTO command) | +1841 | | as `portamento: N` |
| `set.adsr` | +166 | | +795 | 200 + 30 (instrument) + 70 |
| `set.wave` and flags | +248 | +213 | +1074 | + 160; with a wavetable also 75 per call for the override |
| `set.pulse_width` | +172 | | +827 | + 80 |
| `set.vibrato` (`depth`) | +1796 | +2249 | +4118 | + 1200 |
| `set.vibrato` (`depth_reg`) | +534 | +236 | +1328 | + 1200 |
| `set.wavetable` | +136 | | +753 | + 60 |
| `set.pulsetable` | +131 | | +968 | + 130 |
| `set` cutoff, resonance, type on a running table | +208 | +614 | +1310 | + 280 |
| `set.filtertable` | +193 | +8 | +1280 | + 280 |
| `set` filter values with `route` (held table) | +319 | +63 | +1424 | + 280 |
| `set.volume` | +72 | | +558 | as SETVOL |
| all fields at once | +2033 | +4141 | +6010 | |

`estimatePlayerCycles` charges the per-call costs for each voice whose instruments or `set` variants use the feature,
and `200` cycles plus the field costs for each SET; a test checks that the estimate bounds every measured call.


## More than 63 instruments

**Reproducer.** A GoatTracker 2 or SID Factory II song with more than 63 instruments, or a score whose voice, pattern
and effect combinations make more than 63 compiled instruments.

**Why 1.5 cannot express it.** The stream command INST is `$60` plus the instrument index, so a stream can select only
the indices 0 to 63. Index 0 is the player's neutral placeholder, which leaves 63 instruments.

**Design.** No new syntax. In 1.6 the compiled instrument table holds up to 255 entries. The error for more is
`more than 255 distinct voice/pattern/effect combinations; reuse patterns or effects`; below 1.6 the limit and the
error stay at 63.

**Player.** The indices 64 to 255 are selected with the two-byte command INSTX (`$EF nn`). The compiler emits it only
for those indices and adds its handler only when a stream uses it, so a score with at most 63 instrument entries keeps
its bytes. The handler takes 9 bytes, and the command table grows to 16 entries (2 bytes for each entry added). Each
selection of an index from 64 takes 2 stream bytes instead of 1, and the play call that reads it takes 59 cycles more
than one that reads INST (measured on the bundled 6502 emulator). The emulator trace of
`test/fixtures/sidwave-1.6/many_instruments.yaml` shows the attack/decay value of each of its 70 instruments at the
note that selects it (test/sidwave16Compile).


## Asset libraries

**Observed need.** A drum kit, a bass instrument or a sound effect set that several scores share is copied into each
score today. Reproducer: the `kick`, `hat` and (in three of them) `snare` instruments are written out separately in
`chiptune_drive.yaml`, `drum_and_bass.yaml`, `metal_sync.yaml` and `stereo_echo.yaml`; a fix to one copy does not reach
the others, a copy has no record of where it came from or under which licence it may be used, and nothing detects that
two copies have drifted apart. A composer who wants to publish a kit has no unit to publish.

**Why 1.4 so far cannot express it.** The only names a score can refer to outside its own `instruments` are the
built-in `lib:` instruments, a fixed list that ships with the compiler (see "Built-in instruments"). YAML anchors and
aliases work inside one file only. There is no way to name another file, to say which version of it is meant, or to
check that its content is what the author tested.

**Design.** A library is a SIDWave file with `sidwave: 1.4`, `1.5` or `1.6`, a `library` block, and the maps `instruments`, `patterns`
and `effects`. It has no voices, timeline or SID map. A library may import other libraries. A
1.5 or 1.6 construct inside a library item needs a score of at least that version: the check applies to the score that imports the item.

**Rejected alternative.** Letting a score name any URL and fetching it was rejected: the compiler would make network
requests while reading a document, a score would change its meaning when the remote file changes, and a bundle could not
be compiled offline. Merging library names into the score's own names without a namespace was rejected because the
reader could not tell which `kick` plays when a score and a library both define one. Libraries that carry a whole voice
with a timeline were rejected because the timeline is the arrangement, which belongs to the score.

**Cost.** None at run time. The player, the tables and the streams come from the expanded document, so a score with
imports and the same score written out give identical PRG and PSID bytes (`test/sidwave14Libs.test.mjs`, "compiles to the
bytes of the flattened score"). Only the items a score refers to are included, so an unused library adds nothing.
