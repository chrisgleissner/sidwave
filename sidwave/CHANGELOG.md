# Changelog

All notable changes to `sidwave` are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Before 1.0.0, a minor version may contain breaking changes.

## Unreleased

## 0.14.1 - 2026-12-23

### Fixed

- `reconstruct --audible`: samples that a tune plays in the volume register of a second or later SID are recovered on that SID. They were written without a SID and played on the first one, and the report did not mention it.
- `reconstruct --audible`: the report names samples that the score leaves out, because the tune also plays samples in another place or because a score for all SIDs does not compile.
- The warning about the master volume and the finding `DIGI-SHARED` no longer appear for `samples.method: oscillator`, which does not use the volume register.

## 0.14.0 - 2026-12-23

SIDWave 1.8 adds the constructs that current SID players use and shorter ways to write them. A 1.7 score compiles to the same PRG as before; a 1.8 score starts with `sidwave: 1.8`.

### Added

- Language 1.8, for writing: instrument `extends`; ramps `{ to, frames, curve }` and `every` in pulse and filter tables; `note: chord`, `cents` and `add` in wavetables; chord notes (`C4:m7`); drum attacks in front of a note (`k&C2`, `hit`); fields for one note (`with`); tuplets, feel, ornaments, free metres and fermatas. `data/sound/sidwave.md` has an example for each.
- Language 1.8, for the player: wavetables of up to 8,160 steps in total, whose equal steps are stored once (4,080 in 1.7), and up to 481 instruments (255 in 1.7); instruments that differ only in the hard restart count once, and the player leaves out instrument data that the song does not use; `player.steady_writes`, which writes each SID register at the same time in every player call; `call_rate`, a player call rate in Hz that is not a multiple of the frame rate; `tuning` in scores with `tracks`; noise combined with other waveforms in wavetable steps (`wave: noise+tri`); a pulse width that runs on across notes (`pulsetable: { continue: true }`); a `global_table` of up to 8,192 steps (2,048 in 1.7), whose repeated passages the player stores once; a `global_table` for each entry of `sids`; notes that are shorter than their own hard restart, as long as the note before leaves room for it; samples in the volume register together with a `global_table` that sets `d418`.
- A 1.8 song with more than 90 player calls per second keeps its tempo when player calls take longer than the time between two calls, as long as they are fast enough on average.
- `hard_restart.regate` switches the gate off and on again within the call of an attack, for notes that start in every player call or without a gap; it can hold the gate off for a time in cycles, with its own envelope. `hard_restart.start_level` starts a slow attack at a raised level.
- With `player.steady_writes` the player skips the calculation for voices whose tables stand still, and it keeps the current step of the wavetable and the pulse table. Scores with two or three SIDs need up to a third less CPU time.
- `call_spacing` runs the player at uneven distances that repeat, for tunes that call it twice per frame a quarter of a frame apart, for example. SIDs can lie at `$DE00` to `$DFE0`.
- `samples.method: oscillator` plays 8-bit samples at up to 8 kHz through the oscillator of one voice, next to the notes of the other voices and through the filter if wanted. The voice can also play notes: a sample then takes it from its start to its end. Samples can be played in slices, in part, reversed, and one directly after another. `levels` gives the sample values as they are.
- Pulse table steps take fractions, such as `add: 64.5`, so a sweep between two whole speeds needs one step instead of one step per call.
- The player for several SIDs with `player.steady_writes` checks each voice with its own code and sends envelopes, filters and volumes only when they change. It takes about 20 % less time per call, so scores with 400 calls per second for two SIDs fit at 1 MHz more often.
- A player call that ends just before the next timer interrupt no longer loses that interrupt. The next call came one distance late.
- Audible recovery keeps the full call rate of fast tunes where it can: only the voices that change in most calls change every second call. It also writes the registers directly when `steady_writes` would make more calls late.
- The player for several SIDs with `steady_writes` needs up to 160 cycles less per call. Steps that hold a pitch no longer write it again, a running pulse sweep checks its range faster, the memory is switched once per call, and calls that are due are counted once.
- The time of samples with `method: oscillator` or `volume_fast` counts only in the calls in which a sample can play, so more scores fit at 1 MHz with a high sample rate.
- `replica` names the voice and both rates when a difference in the sound comes from a voice whose pitch or waveform one of the tunes changes more often.
- Recovery keeps a pitch that alternates between two values after the gate goes off when the step up is more than a seventeenth and the step down is less. It kept only the step up before.
- A score with more than 255 instruments and many pulse table steps compiles again. It failed with "the pulse table step is no longer read in two places".
- `hard_restart.late_start: true` lets the attack of a note begin about 33 ms after the gate, as it does in tunes where the envelope counter of the SID misses it. Recovery takes from the original whether each attack begins at once or late.
- `release_start: at_once` or `late` on an instrument decides whether the release begins with the gate or about 33 ms after it. Without it, the state of the envelope counter decides, and equal notes end in either way. Recovery sets it where the score would differ from the tune, and the judge names a release that begins at another time.
- `player.write_order` sets the order in which a call writes the voices of each SID, with the filter and the volume before or behind them, for example `[filter, 3, 2, 1]`. With several SIDs it can list all voices, for example `[3, 6, 2, 5, 1, 4, filter]`. Recovery sets it when a tune does not write the voices in the order 1, 2, 3.
- `player.write_gap` sets the cycles from the writes of one voice to those of the next in a call. It decides which overtones cancel when two SIDs play the same note. Recovery takes it from a tune with several SIDs.
- Recovery turns samples of a voice down to its sustain level also where that is below 4; they played at full level before. It also measures in the finished score when each sample sounds, and cuts its start so that it begins when the one of the tune does.
- Recovery keeps the pitches of a tune that plays its samples at a few rates close to each other. It used the mean of them for all.
- Recovery finds the call rate of a player that the interrupts for samples delay to less than one call per frame. The score left out calls before, which moved notes and left gaps in samples.
- Recovery places the pieces of a recording in the order of time, so that a piece no longer starts one call late behind another one.
- A player with `steady_writes` and up to 200 calls per second writes every register in every call, so the time between the writes to two SIDs is always the same. Noise that both SIDs play stays in step.
- `hard_restart.regate` does nothing when the gate of the voice is already off. It delayed the writes of that call before.
- `player.gate_last: true` writes the control register of a voice about 50 cycles behind its envelope, as many tunes do. A note with an attack of 1 and a longer release then begins 33 ms late, as it does in those tunes. Recovery sets it when a tune writes in this order.
- A player with `steady_writes` takes less time for voices whose pulse width moves, most of all in fractions of a register step.
- A score that does not fit in memory stores the lengths of its wavetable steps in the compact wavetable also when it has more than 255 different steps. Each step then takes one byte instead of two.
- Recovery keeps the level of samples that a tune turns down with the envelope of their voice.
- Recovery keeps the pitch steps of a drum that play while the restart of the next note has begun.
- Recovery keeps every step of a fast pitch sweep that a voice plays with the gate off and a release of 0. It left out steps of less than a semitone.
- Recovery puts the distances of `call_spacing` at the right calls when the score begins with `player.start`.
- `replica` counts a note that starts less than a millisecond behind the last sample of its voice. It reported such a note as missing.
- Recovery keeps the length and the pitch of samples that a voice plays at rates that are close together, such as 141 and 150 cycles per sample.
- Recovery separates the player calls of a tune whose samples slow the player down so much that no pause marks the start of a call.
- The compact wavetables of 1.8 also serve scores in which a pattern sets the waveform (`set: { wave: ... }`). A step then takes one byte instead of three.
- A sample of `method: volume_fast` or `method: oscillator` takes about 20 to 35 bytes less player code. Scores with looping samples or fewer than four sample starts keep the earlier code.
- A score that does not fit in memory because of the unused gap before its large instrument tables is laid out without that gap.
- Recovery leaves out the shortest samples of a tune that has more than the 255 a score can define. Before, the score did not compile, and the recovery lost all samples and every SID but the first.
- When a score for all SIDs of a tune does not compile and only the first SID is recovered, the report names the reason.
- Recovery finds samples on a voice whose rate the tune changes, and brings them to one rate. Such samples were left out before.
- Recovered samples of a tune that rests at the end of its value range are no longer cut off at the highest value.
- `player.gate_first: release` writes the control register before the envelope only where the gate goes off. With `false`, `steady_writes` now writes the envelope first there too, as documented, and audible recovery takes the order from the tune. A note could sound 33 ms too long before.
- `hard_restart.start_level` takes effect at once after a note with a slow release. The player wrote the sustain/release of the new note before the gate went on, and the envelope chip then began the attack 33 ms late.
- Audible recovery tells about 800 player calls per second apart when some of them end shortly before the next one. It took the whole tune for one call before.
- `replica` compares tunes for several SIDs also with the chips on separate channels. The same high note on two chips cancels or adds up in one channel, depending on 0.2 ms between their attacks, and was reported as a difference.
- `replica` measures a level difference from the level that counts as silent. Two slow attacks that passed this level a moment apart were reported as a difference of more than 20 dB.
- `replica` names the voice when an attack begins late although all registers agree, with the time from the gate to the rise of the envelope in both tunes.
- `hard_restart.wave` accepts every waveform of a wavetable step in 1.8, for example `noise+saw` with `test: true`, which changes the sound of the noise after the attack. Audible recovery writes it when the restart calls of a tune have a waveform of their own.
- A default hard restart keeps the waveform of its note again when the restart before it had `wave: none`.
- Recovery of a program that copies all its registers to the SID without a pause no longer stops with an error: the copies are not taken for samples.
- `samples.bits: 4` halves the size of oscillator samples: a sample is stored as the steps between its 8-bit values. Audible recoveries use it when the samples of a tune do not fit otherwise.
- `samples.method: volume_fast` plays 4-bit samples through the volume register at 4 to 10 kHz in about half the CPU time of `volume`, next to three voices of notes.
- The steps of pulse tables and the length of wavetable steps are stored in a dictionary. Large scores need less memory and less time per call.
- `samples.on_voice` accepts the first voice of a SID.
- `player.gate_first` writes the control register of a voice before its envelope. Many tunes do, and a short note after one with a fast release then starts at once.
- A sample definition `{ of: name, skip: n }` with `volume_fast` plays another sample from sample `n` on and shares its memory.
- The package subpath `sidwave/replica` exports `judgeReplica`, `formatReplica` and `abxPage`, the functions behind `sidwave replica`.
- `sidwave replica <original.sid> <score>` judges whether a score, played as a SID program, can be told apart from a tune: identical, transparent or audible, a score of 0 to 100, and the differences by class, voice, instrument and place. `--abx` writes a blind listening test. `--corpus` with `--reconstruct` and `--ledger` measures a list of tunes and the change since the last run. `doc/analysis.md` describes the measure and a refinement loop.
- `sidwave reconstruct --audible` recovers a 1.8 score that aims at the sound of a tune instead of the same player calls, including samples that a voice or the volume register plays.
- SID Factory II import of songs for drivers 12 to 16. Each driver has a module in `src/interchange/sf2Drivers/`; instruments go through the shared instrument model and the order lists through `trackerSongToScore`. Losses are typed. NP20 and unknown drivers are still refused, and the error now carries a typed loss (`Sf2Error.loss`, code `driver.unsupported`) (#64).
- SID Factory II and CheeseCutter export: a score with `tracks` is written with an order list per voice (own length, loop entry and transpositions; passages that differ only in transposition share a sequence). Before, all voices were flat sequences of one length. The event export has `voices[].loop` for such a score.
- SID-Wizard export and import: tempo changes at section starts, as orderlist tempo commands or tempo programs on every track. Before, the export folded them into one tempo (`tempo.folded`).
- Slides of instruments with a wave program of their own are exported by the CheeseCutter, SID Factory II, SID-Wizard, Furnace and GoatTracker exporters where the format holds the steps, and slides in register units as slide commands in CheeseCutter, SID Factory II and GoatTracker. The GoatTracker importer reads the last form as `slide`.
- Furnace import: cutoff, resonance, filter mode and their macros become a filter table, and the vibrato effect `04xy` a vibrato.
- Six voices on two SIDs: export and import of GoatTracker Stereo and GTUltra songs (`.sng` with six order lists), SID-Wizard `.sws` modules and CheeseCutter stereo songs (revision 129, with a driver of the stereo editor). `sidwave convert` writes a six-channel file for a score with more than three voices; `--voices 3` keeps a song for one SID. Before, the exporters wrote the first three voices of the first SID, and stereo CheeseCutter files were refused.

### Changed

- A score with `samples` can be written as a SID file. The file is an RSID, because samples need the interrupts of a real C64. Before, `compile -o tune.sid` refused such a score, and the local engine played it without its samples.
- An unknown language version is refused with the advice to use 1.8.
- `Sf2ImportReport.losses` holds typed losses next to sentences (`Array<string | TypedLoss>`).
- For a target without drums (`sidwave convert` to CheeseCutter, SID-Wizard, SID Factory II and Furnace), a drum voice is kept only when no pitched voice needs its place.

### Fixed

- Import of GoatTracker, CheeseCutter and SID Factory II songs: a song whose effect variants need more than 255 instruments is imported with fewer variants. The larger wavetables of this release would have let such a song pass the first limit and fail at this one.
- In 1.8, `hard_restart.wave: none` also drops the waveform when a wavetable step with `gate: false` ended the note before the restart. A 1.7 score keeps its bytes and with them the waveform.
- SID-Wizard vibrato depth: the export wrote and the import read about twice the depth that the SID-Wizard player plays.
- SID-Wizard export: a track without a voice had only an end mark, and the player read patterns from memory outside the module. It has empty patterns now.
- Furnace export: high pass and band pass were exchanged in the instrument flags; filter type and resonance changes inside a filter table are written as macros.
- Furnace import: macro steps are converted from module ticks to player calls when the two rates differ.

## 0.13.0 - 2026-12-12

This release reads only SIDWave 1.7. The language versions 1.0 to 1.6 are retired; `npm i sidwave@0.12.1` installs the last release that reads them. No 1.7 behaviour changes.

### Removed

- Language versions 1.0 to 1.6. A score or library that declares one of them, has no `sidwave:` line or uses the 1.0 `song:` block is rejected with a message that names `sidwave: 1.7` and sidwave 0.12.1. A 1.2 to 1.6 score compiles to the same output after its header is changed to `sidwave: 1.7`. Before this change, the 975 scores of versions 1.2 to 1.6 in the compatibility corpus were compiled with the header changed to 1.7: 973 gave the same PRG (with and without looping), PSID and game bytes as under their own version. The other 2 had been rejected as over the cycle budget under 1.2 and 1.4 and compile under 1.7, because from 1.5 on the compiler measures the player on the bundled 6502 emulator. A 1.0 or 1.1 score has other timing and parsing rules and must be ported by hand.
- Composer 1, the version 1 generator, which wrote SIDWave 1.1 scores, with `sidwave generate --composer 1`, `--bars` and `--minutes`. `sidwave generate` and `generateSidwave` always use the profile composer (composer 2), which writes a different score. `generateSidwave({ composer: 1 })` and `--composer 1` are refused with a message that names sidwave 0.12.1. In 0.12 a `generateSidwave` call without `composer` ran composer 1, and `preset` was required; such a call (without `composer`, with `preset`, `steps`, `intervals`, `tempoMs` or `waveform`) is now refused, so that its score does not change without notice: pass `composer: 2`. With `composer: 2` these options are still accepted and ignored as in 0.12 (`preset: "classic"` silently, the others with a warning); they are deprecated. A composed score is extended with `sidwave complete <score> --op continue --bars <n>`.
- The byte-frozen compatibility corpus (`test/compat`, about 7 MB), its scripts (`scripts/compat-*.mjs`) and the `compat-guard` CI job. The corpus pinned the output of every language version, which is no longer needed when one version is read. The `harness-guard` CI job keeps the check that the revert-proof harness changes only in a pull request that says so in its title.
- `scripts/evaluate-composer.mjs` and `data/compose/composer-eval.{md,json}`, which compared composer 2 with composer 1. `scripts/list-profiles.mjs` writes `data/compose/profiles.md`.
- The `retarget` optimisation `enable-stream-subroutines`, which raised a score to `sidwave: 1.2`.
- `sidwave convert --max-version`, the `maxVersion` option of `convert` and of the importers, and the typed losses of kind `version` (with `ProgramLoss.requires`, `ProgramScore.version`, `NoteChangeSet.version`, `TrackerScore.version`, the `flat` value of `TrackerLayout` and `GoatTrackerImportReport.version`). Every importer and `convert` writes SIDWave 1.7 with `sidwave: "1.7"`, in the forms that 1.6 and 1.7 allow: `tracks`, the frame-grid tempo, `set`, `depth_reg`, register-unit slides, `note: hold`, shared tables, filter routing and `lowpass+bandpass`. `--max-version` is refused with a usage error that names sidwave 0.12.1; use that release to write a score in an older version.
- Node.js 20 support: `engines.node` is `>=22.12` (was `>=20.19`), and CI tests Node.js 22 and 24 and Bun. Node.js 20 reached its end of life on 30 April 2026. Since the tracker exporters and the GoatTracker structure import, conversion on Node.js 20 exceeded the CPU budgets of the conversion tests.

### Changed

- The language specification (`data/sound/sidwave.md`) is one topic-ordered reference for SIDWave 1.7 instead of a chapter per version. Each feature has one compiling example, `data/sound/sidwave-quick.md` is a short card for language models, and the design rationale moved to `doc/design/language-rationale.md`. `test/sidwaveSpecExamples.test.mjs` checks that every example compiles and passes the schema, that together the examples use every field and enumeration value of the schema, and that the specification names every alias, lint code and built-in instrument.
- The schema accepts only `sidwave: 1.7`, lists the combined waveforms (`tri+pulse`, `saw+pulse`, `tri+saw`, `tri+saw+pulse`) and the instrument fields `ring` and `sync`, and rejects unknown instrument fields, as the parser does. A test checks that the schema and the parser accept the same keys at the top level, in a voice and in an instrument.
- Every shipped example, fixture and generated score declares `sidwave: 1.7`. The 1.0 example `fuer_elise` is ported to the 1.7 top-level form; its length and notes are unchanged. `test/golden/example-hashes.json` records the PRG and PSID hashes of the examples, so that a later language version shows that it leaves 1.7 output unchanged.
- `isModern`, `isV13`, `isV15`, `isV16` and `isV17` always return true and are deprecated; `SIDWAVE_MAX_SPEED_15` is a deprecated alias of `SIDWAVE_MAX_SPEED`. They will be removed before 1.0.0.

### Added

- Exports `SIDWAVE_WAVEFORM_ALIASES`, `SIDWAVE_REST_TOKENS`, `SIDWAVE_TIE_TOKENS`, `SIDWAVE_CHORD_QUALITIES` and `SIDWAVE_LINT_CODES`, the tables the parser and the linter use.
- GoatTracker import keeps the song structure and the pattern commands: order lists with transpose, repeat and restart become shared sections or per-voice tracks with `loop_to`, tempo commands (including funk tempo) become the exact frame grid, portamento, vibrato, AD, SR, waveform, filter and volume commands become mid-note changes and legato portamento, absolute speed-table vibrato is written as `depth_reg`, and the filter table keeps low-pass plus band-pass and the routing mask.
- `SIDWAVE_VERSION`, `SIDWAVE_RETIRED_VERSIONS`, `SIDWAVE_LAST_RELEASE_FOR_RETIRED`, `SIDWAVE_KEYS` and `checkVersion` in the `sidwave` module.

### Changed

- SID Factory II and CheeseCutter import build the score through `trackerSongToScore`. Each order list entry stays an entry (a shared pattern per sequence and entry state, with its transposition), each voice keeps its own list and loop point (`tracks`, or a `timeline` when the voices share one structure), and the tempo is an exact frame grid (`tempo: { frames }`, at most 16 counts) instead of a mean BPM per bar. The report no longer lists padded tracks, a loop that is not at the start, or a mean tempo. The first frame of a note is a `note: hold` wavetable step (except for SF2 instruments with an arpeggio, and instruments that a slide bends), and the frequency table stored in the SID Factory II driver or the CheeseCutter player is written as `tuning.registers`.

## 0.12.1 - 2026-12-10

### Fixed

- A sampler definition is no longer limited to 0x18000 samples. That limit applies to CIA2 digis, whose data must fit below $D000. Sampler samples live in the REU, so the limit is the 24-bit length register of a definition, and a bank is still refused when it runs past the end of the 16 MB REU. The CIA digi limit and its message are unchanged.

## 0.12.0 - 2026-12-10

SIDWave language version 1.7 is added. A score without `sampler:` compiles to the same bytes as before, and a 1.7 document without `sampler:` compiles to the same bytes as the same document declared as 1.6.

### Added

- Ultimate Audio sampler (`sidwave: 1.7`): a top-level `sampler:` block with sample definitions (WAV, raw, `synth` or `kit` sources, 8 or 16 bits, 1 to 48 kHz, loops, deterministic conversion), sampler instruments (key zones, volume, pan, envelope, `release: play_out`, choke groups, `cut_ms`, transpose) and the REU bank (`base`, `load: embed | external`). Sampler voices `{ id: u1, sampler: [0, 1], patterns }` play `groove` and `drums` patterns with per-note `vol` and `pan` (values or ramps) on fixed hardware voices 0-6. See `doc/ultimate-sampler.md` and the 1.7 chapter of `data/sound/sidwave.md`.
- PRG player: one stream command (`$F0`) for starts and register writes, sampler detection and an REU size check before any sampler write, an embedded bank copied with REU DMA, and a SID-only fallback when the sampler or the REU is missing. Game build with `load: external`, exporting `sidwave_sampler_detect` and `sidwave_sampler_present`, with the bank in the contract.
- `sidwaveSamplerEvents` returns the sampler register writes of a song per player call without building a PRG; the compile option `samplerOriginBeats` keeps the voice of a hit stable across windows of one piece. `traceDocument` returns the sampler writes (`samplerStarts`, `samplerWrites`, `samplerInitWrites`, `samplerSpans`) and takes `sampler: "present" | "absent"`.
- `render` mixes the sampler with a model of the FPGA voice and mixer logic and the firmware mixer settings, in stereo by default, with `--channels`, `--no-sampler`, `--sampler-gain`, `--sampler-volume` and `--sampler-pan`. The level against the SID comes from a calibration in `data/sampler/calibration.json` (gain, pan matrix with crosstalk, volume law, 16-bit correction and SID-model factor per target and mixer setting, with evidence and provenance), which the render summary names; `--sampler-gain` adds to it. The C64U calibrations were measured on a C64 Ultimate (firmware 1.2.1, FPGA 126) at two mixer settings, all channels 0 dB and Center (the default) and SID Noel's mixer; other targets use the FPGA and firmware model. `trace` prints sampler writes as rows with `sid` = `ua`. `verify` compares the sampler writes per player call.
- `compile --no-sampler` (compile option `sampler: "off"`) builds the SID-only program; `compile` writes `<name>.ua.bin` and `<name>.ua.json` for `load: external`. Package subpath `sidwave/sampler`.
- A PSID of a score with `sampler:` is refused with "the Ultimate Audio sampler needs PRG or game output"; local `play` plays its SID voices only.
- Example `examples/sampler/bells_and_drums.yaml`.

## 0.11.1 - 2026-12-05

No SIDWave language version is added. The compiled bytes of committed scores are unchanged.

### Fixed

- A voice with a filter table on a SID without `filter.owner` (for example the unison or echo copy of a voice whose SID is the filter owner) made the player run the owner filter routine with voice index $FF. Table updates then wrote 255 bytes past the voice state arrays, into the voice streams, so other voices played wrong notes, wrong ADSR values or ran away. A SID without an owner now keeps the newest-voice filter routine (`ft_shared`) as in scores without any owner. The player code changes only for a score that has a `filter.owner` and also a voice with a filter table on a SID without an owner. Centre mirror SIDs do not count. All committed scores compile to the same bytes as before.

## 0.11.0 - 2026-12-04

Before 1.0.0, a minor version may contain breaking changes. This release has one: the parser now rejects a non-boolean `accented`, `glide` or `legato` (see "Changed"). No SIDWave language version is added. The compiled bytes of committed scores are unchanged.

### Added

- Tracker song structure on import. `trackerSongToScore` (`src/interchange/trackerScore.ts`) turns per-voice order lists of shared patterns, with transpose, repeat, loop point and row tempo, into a score in the lowest SIDWave version that expresses the song (`timeline` when all voices share one order structure, otherwise `tracks`). `programToScore` writes the SIDWave 1.6 forms, grid cells accept a `set` change, and `sidwave convert --max-version` limits the version of the result (#79).
- SID-Wizard, JCH and Furnace import use that builder. SID-Wizard and JCH keep order lists, transposition, loops and tempo programs with the 1.6 frame-grid tempo. SID-Wizard imports ADSR, waveform, cutoff and main-volume effects; Furnace imports waveform, pulse width, cutoff, resonance and vibrato effects (#85).
- `sidwave verify --align-calls <n>` (library option `alignCalls`) delays the candidate render by `n` player calls before the audio comparison, to compensate the start-up latency of a reference player (#78).
- GoatTracker import reads instruments named like a library drum (`kick`, `snare`, `clap`, `tom`, `crash`, `open_hat`, `hat`) as drums, so their notes become kit hits (#82).
- GoatTracker import options `--rows-per-beat`, `--speed` and `--hard-restart-adsr` (library options `rowsPerBeat`, `speed`, `hardRestartAdsr`). `convert --verify` passes them from the export. Import reads gate timer bit 6 as `legato` and reports steps longer than 255 frames (#57).
- Release workflow creates a GitHub Release for each published tag, with release notes for the earlier tags (#76).

### Changed

- GoatTracker export builds each instrument from its compiled instrument program: wavetable, pulse table, filter table, speed-table vibrato and hard restart. Identical tables are stored once, and unrepresentable features are reported as typed losses. Rows are chosen per beat and each row gets the number of player calls that keeps the beat length, so a 140 BPM score plays at 139.88 BPM instead of 125.31 BPM. The result reports `tempo`, `multiplier` and `hardRestartAdsr` (#57).
- Compute! Sidplayer (MUS) import converts vibrato, portamento and filter sweep with units measured against libsidplayfp register traces, and imports filter mode 3 as `lowpass+bandpass`. A score that uses it is declared `sidwave: 1.6`; other MUS imports stay 1.3 (#81).
- `sidwave reconstruct` compares register state by time instead of by call index, measures the play period of players that write on only some calls, and writes recovered grooves as compact token strings. 0 of 24 development tunes are register-state exact (#86).
- Parser: `accented`, `glide` and `legato` on groove entries must be booleans, as the schema already required. Previously only `legato` on note entries was checked and other values were interpreted by truthiness. No committed score used a non-boolean value (#77).
- Specification corrections in `data/sound/sidwave.md` found by a fact check: chord symbols in motifs, unison lag figures, digi NMI cycle counts, zero-page use with several SIDs, effect `freq` range, tempo and speed limits, library and import versions, and other statements (#87).

### Fixed

- The linear-scaling timing test of `restrictIrToVoice` compares the fastest of five runs per size, so a single garbage collection pause cannot fail it (#76).

## 0.10.0 - 2026-12-01

### Added

- SIDWave 1.6 (`sidwave: 1.6`). Every score of 1.0 to 1.5 still compiles to the same bytes, and a 1.6 score that uses no 1.6 construct compiles to the bytes of the same text declared as 1.5. See the "SIDWave 1.6" chapter of `data/sound/sidwave.md` (#49, #54, #72).
  - `set` on a tie or legato note changes ADSR, waveform, pulse width, vibrato or filter in the middle of a note without retriggering the gate (player command `SET`, `$EE`) (#72).
  - Named `tables`, `{ use, step }` references and `jump` steps for wave, pulse and filter tables (#54).
  - Filter type `lowpass+bandpass`, and per-step `route` and `voice3_off` in filter tables (#54).
  - Register-unit modulation: `vibrato.depth_reg`, `portamento: { add }` and `slide: { add, wrap }` (#72).
  - Wavetable step `note: hold` keeps the frequency from before the step (#72).
  - Exact frame-grid tempo `tempo: { frames, row }`, and a tempo range of 30 to 900 BPM (#54).
  - Up to 255 instruments, selected with the new stream command INSTX (`$EF`); the limit stays 63 below 1.6 (#54).
  - `tracks:` (also `songs[].tracks`): one order list, `loop_to`, `loop: false` and tempo per voice, with the lint finding `TRACK-DRIFT` (#73).
- Compute! Sidplayer import: `sidwave convert song.mus` reads MUS files, with their STR file as the second chip, into a SIDWave 1.3 score. Read only. Checked against libsidplayfp on 11 songs of the CGSC collection (#43).
- MIDI and MusicXML import accept `--sids N`, read compressed `.mxl` files, expand repeat signs and endings, record key signatures in the comment header, and can give a drum part two voices (#44).
- `sidwave convert --verify` reports the agreement of waveform, pulse width and cutoff per voice, measured note by note on the register traces of both scores (#42).
- Importers and exporters report typed losses with `loss(code, severity, detail)` and the `LossCode` table, instead of codes derived from the wording of a sentence (#42).
- Shared instrument-program model for the converters (`src/interchange/program/`: `programFromScore`, `programToScore`); exported instruments carry it as `ExportedInstrument.program` (#45).
- CI job `differential`: the tracker differential tests (GoatTracker, CheeseCutter, SID Factory II, SID-Wizard, JCH) run against third-party tools and songs that are fetched at test time and pinned by SHA-256. Nothing third-party is committed (#50).
- Backward-compatibility harness: the compiled bytes of every committed and inline score of SIDWave 1.0 to 1.5 are frozen in `test/compat/manifest.json`, with a CI guard (`compat-guard`) and a coverage baseline (#46).

### Changed

- `sidwave reconstruct` places the rows of a recovered score at absolute player-call positions. The play period comes from the PSID header for VBI tunes and otherwise from the measured call times, and the report gives the call rate. Tests run at 20 s and 60 s (#52).
- The differential tests assert agreement at the measured value minus 0.01 instead of loose bounds (#50).
- `sidwave/test/compat/frozen-through.txt` is raised to 1.6: the compatibility entries of SIDWave 1.6 are frozen from this release.

### Fixed

- `sidwave reconstruct` no longer produces a pattern with a negative length after a note that spans several blocks (#52).
- `sidwave.schema.json` now accepts `calls` on a pulse table `add` step and `accented` and `glide` in a groove note object; three committed scores failed the schema before (#53).
- For a MIDI source, `convert --verify` compares drum hits by the kit pitch, so imported drum hits no longer count as mismatches (#44).
## 0.9.1 - 2026-11-29

### Fixed

- In SIDWave 1.2 and later scores, the hard-restart minimum note length, the `slide_from` target check and the `gate_off` check now use the full length of a note including its `~` ties, also ties at the start of the next section. Before, they used only the note's own groove entry, so a one- or two-frame groove grid was rejected even for long tied notes (#37).

## 0.9.0 - 2026-11-27

First npm release.

### Added

- ABC 2.1 subset import (`.abc`) through `sidwave convert` and the library function `importAbc`: tune selection by `X:` number, keys and modes, voices, repeats with variant endings, ties, broken rhythm, tuplets and fields changed in the tune body, with counted losses for skipped notation and for notes beyond the voices. See `doc/interchange.md`.
- `sidwave convert score.yaml score.bas` writes a Commodore BASIC V2 program with checksummed DATA records that plays up to three voices on the SID at `$D400`: for each note of the score the pitch, waveform, pulse width and envelope that the compiled player uses, timed with the jiffy clock `TI`. Notes in passages that are too dense for BASIC are delayed and reported, a program larger than BASIC RAM exits 5 with a `--seconds` value that fits, and `--seconds` writes the first part of a score. See `doc/interchange.md` for the measured timing error and the losses.
- `sidwave play <file>` plays a score, a PSID or RSID file, or any input that `convert` reads: through the local libsidplayfp engine into an installed audio player (default), through VICE (`--target vice`), or through the Ultimate REST API (`--target u64 --host <h>`, password from `SIDWAVE_U64_PASSWORD`). `--song`, `--solo`, `--mute`, `--from-bar` and `--loop-section` select what is played.
- `sidwave watch <score>` recompiles the score on every save, reports errors and lint findings with line and column, and restarts playback. `--no-play` only checks; `--json` prints one object per event.
- Library entry point `sidwave/play`. The engine render request has a new option `onSamples`, which streams the PCM in slices and waits for the consumer.
- `compile --target game --format asm [--asm 64tass|acme|kickass|ca65]` writes a self-contained assembler include with the player and data bytes, the symbols and a header describing the call API. `--symbols` also accepts `64tass`. `--reloc` writes a verified page relocation table, with separate tables for moving the player and a separate data block, and `--max-cycles n` writes nothing and exits 5 when a play call needs more than `n` cycles. Library: `renderSidwaveGameInclude`, `sidwaveRelocationTable`, the `maxCycles` option and `SidwaveGameCycleLimitError`. See `doc/authoring.md`.
- Song names with line breaks or other control characters can no longer leave the comment lines of the symbol files.
- `sidwave sid info|edit|player`, `sidwave songlengths lookup|verify|write` and `sidwave stil parse|query` for HVSC work, and the library entry point `sidwave/hvsc` (`editSidHeader`, `writeSonglengthsEntry`, `verifySonglengths`, `lookupSonglengthEntries`, `parseStil`, `queryStil`, `identifySidPlayer`). `sid edit` patches only the bytes of the named header fields (title, author, released, songs, start song, speed, clock, SID models, second and third SID, flags, version, addresses, relocation range), validates the result against the PSID specification, raises the header version with a warning when a field needs it, and prints the old and new Songlengths MD5 keys; `--dry-run` shows the field changes. `songlengths write` adds or updates an entry in Songlengths.md5 or Songlengths.txt and changes only the lines it touches, including `--from-md5` to carry the times of an edited file over. `songlengths verify` checks every entry against the files of an HVSC tree. `sid player` reads a SIDId signature file from a path the user gives (none is shipped). `--hvsc` defaults to `HVSC_ROOT`. See `doc/hvsc.md`.
- `legacyMd5ForSonglengths` (the key of the old Songlengths.txt format) and `scanSonglengths` (entry offsets for format-preserving edits). `lookupStil` and `STIL_MAX_CHARS` moved to the module `stil.ts` and are still exported from `sidwave/analyze`. `parseSonglengths` is about twice as fast on the full HVSC file (140 ms instead of 280 ms CPU on a cold start).
- JCH NewPlayer 20.G import: `sidwave import` reads the editor image (PRG or unpacked PSID loaded at `$0F00`, mark `20.G`): order lists, sequences, instruments, wave and pulse tables, tempo and groove, with vibrato, portamento and slides approximated. Library: `parseJch`, `importJch`. `sidwave convert song.mod song.sid` and the same for JCH images work through the format registry (`formats/mod.ts`, `formats/jch.ts`).
- ProTracker MOD import: `sidwave import tune.mod` reads 31-sample (`M.K.`, `M!K!`, `FLT4`, `FLT8`, `4CHN`, `6CHN`, `8CHN`, `nnCH`, ...) and 15-sample modules, follows jumps, breaks, loops, delays, speed and tempo, reduces four or more channels to three voices per SID (`--sids n` keeps more), maps samples to waveforms, ADSR and library drums, maps arpeggio, slides, tone portamento, vibrato, volume, note cut and delay, reports every unmapped effect by count, and with `--quality` measures note F1, onset error and duration overlap against the notes of the MOD. Library: `parseMod`, `importMod`, `measureModQuality`, `playRows`, `analyzeSample`. Mappings, losses and measurements are in `doc/interchange.md`.
- SID-Wizard files: `sidwave import` reads `.swm`, `.sws` and `.swi` (`--subtune`), `sidwave export --format swm` writes a module for the expressible subset and `--format swi --instrument` an instrument file. Library: `parseSwm`, `writeSwm`, `parseSwi`, `writeSwi`, `importSwm`, `importSwi`, `exportSwm`, `exportSwi`. Mappings, losses and the comparison with the SID-Wizard player are in `doc/interchange.md`.
- `sidwave reconstruct <trace> --from vice-dump|siddump` recovers a score from a VICE `-sounddev dump` text (exact register writes) or a siddump table (approximate, one row per frame), and `sidwave export <score> --format vice-dump` writes the SID writes of a compiled score in the VICE dump text format. Library: `parseViceDump`, `parseSiddump`, `exportViceDump`, `reconstructFromTrace`.
- Added `sidwave convert <in> [<out>]`: converts between SIDWave scores, MIDI, MusicXML, GoatTracker, Furnace, PRG, PSID, WAV and the event list in one step. The input format is detected from the content. The report lists every loss with a code, a severity and a count; `--strict`, `--dry-run`, `--verify` (note F1, onset error, octave shifts, voices dropped), `--keep-score`, `--report` and `--voices` are available. A `.sid` input is read by reconstruct.
- Formats are discovered from `interchange/formats/`: a new format is one new file. SID-Wizard (`sidwizard`, read and write), VICE dump (`vice-dump`, read by reconstruct and write) and siddump (read by reconstruct) are registered there.
- Added `sidwave formats` and `sidwave info <file>`, and `convert()`, `detectFormat()` and `listFormats()` at the package root.
- Added the conversion test matrix: every importer and exporter pair on committed fixtures, with golden losses, per-pair quality thresholds in `doc/interchange.md`, typed errors for truncated and corrupted files, and a chain-equals-two-step identity check.
- Added SID Factory II `.sf2` import and export for driver 11.xx (`sidwave import song.sf2`, `sidwave export score.yaml --driver sf2driver11_05.prg`). Import is found by the file id or extension; export needs a user-supplied driver, because SIDWave does not ship the driver. Drivers 12 to 16 and NP20 are refused with a message that points to `sidwave reconstruct`. Verified against the driver inside the driver 11 example songs.
- `sidwave convert` reads and writes CheeseCutter (`.ct`) and SID Factory II (`.sf2`); a target of these formats needs `--driver <file>`. SID Factory II export writes instrument wavetables as wave table rows and arpeggio, vibrato and local ADSR as commands on the notes, so songs that import also export, and the last note of a song keeps its length. The stereo `.ct` message names what is not supported yet.
- Added CheeseCutter 2.x `.ct` import and export (`sidwave import song.ct`, `sidwave export score.yaml --driver song.ct`). Import is found by magic or extension; export needs a user-supplied driver (a `.ct` file or the player binary), because SIDWave does not ship CheeseCutter's player. Verified against the player inside the example songs.
- Added `sidwave/retarget` and `sidwave retarget`: convert a score between PAL and NTSC, 6581 and 8580, and SID counts. Every change is reported as exact, approximate or dropped with measured numbers (timing per event kind, filter cutoff deviation, voices kept and dropped).
- `sidwave retarget` accepts `--budget-bytes`, `--budget-cycles` and `--allow-changes`: music-preserving steps run first and are checked on the register trace, lossy steps only on request, and a budget that cannot be met gives exit 1 with the best numbers reached.
- npm package `sidwave`: language, parser, lint, compiler to PRG and PSID, generator, examples and the `sidwave` command. It is extracted from c64bridge with the history of the moved files.
- Added `sidwave/sid-file` and `sidwave/songlengths`: PSID/RSID v1-v4 reader and writer, HVSC Songlengths.md5 parser.
- Added `sidwave/engine` (libsidplayfp-wasm render and cycle-exact trace, optional peer dependency) and `sidwave/verify` (T0, T1 and A0 comparison).
- Added the game build (`compileSidwave` with `target: "game"`, `sidwave compile --target game`): the player at a chosen origin with optional separate data, symbol files, a register contract and cycles measured on a bundled 6502 interpreter. Existing PRG and PSID output is unchanged.
- A committed launcher `bin/sidwave.js`. Previously `npx sidwave` failed in a fresh clone: npm creates the workspace bin link during `npm ci`, before `dist/` exists, and does not create a link whose target is missing. The launcher exists in the clone, so the link is always created and loads `dist/bin.js` once the build has run.
- `sidwave verify`, `render`, `trace` and `sid-info` commands (`sid-info` is now an alias of `sid info`); `--json` on every command; `--progress`, `--max-seconds`, `--max-records`, `--max-bytes`; SIGINT cancellation. Library functions `verifyTunes`, `renderTune`, `traceTune`, `sidInfo`, `loadTune`, `classifyError`.
- Verification level A1 (`compareAudioA1`, `data/verify/a1-rules.json`): a windowed audio comparison with thresholds fitted on score-level mutations. Status: approximate (held-out false accepts 15.3 %, false rejects 22.2 %; see `data/verify/a1-limitations.md`). `scripts/calibrate-a1.mjs` and the mutation generator are included.
- `sidwave reconstruct` and `reconstructSid` (`sidwave/reconstruct`): recover a SIDWave score from a SID tune, recompile it and compare the two traces call by call. The report carries the horizon, call rate, unsupported features, strict and register-state F-diff verdicts and language-extension candidates with reproducers. Exit 1 with `ok: false` when the strict F-diff is not exact.
- `sidwave export` and `sidwave import` and the library entry point `sidwave/export`: structured event export (`sidwave.events/1`), Standard MIDI File import and export, MusicXML (partwise) import and export, GoatTracker `.sng` import (`GTS!`, `GTS2`, `GTS3` to `GTS5`) and GTS5 export, Furnace `.fur` import and export (C64 chip), and `sidwave render --stems`. Each mapping and its losses are in `doc/interchange.md`. The GoatTracker importer is checked against `gt2reloc` of GoatTracker 2.77; the Furnace export has not been loaded by Furnace itself.
- Composer 2, opt-in with `generateSidwave({ composer: 2, profile })`: 33 profiles with form, functional harmony, melody, motif development, counterpoint with a rule checker (`checkCounterpoint`), groove and drum patterns, and instrumentation on at most three voices per SID under a measured cycle budget. The default generator and its output are unchanged (`test/composeBaseline.test.mjs` pins them).
- `sidwave complete` and `completeScore`: continue, harmonise, accompany and fill-section on an existing score. Target voices must be free; protected voices keep their SID register writes, verified by tracing both scores. `verifyProtected`, `analyseScore`, `measureScore`, `traceDocument` are exported. The result lists what is not compared (the ring-out tail when new entries follow, and the hard restart before a continued voice).
- `scripts/evaluate-composer.mjs` and `data/compose/` (profile list, evaluation of composer 2 against the version 1 generator on proxy measures).
- `sidwave analyze` and `analyzeScore`/`analyzeSid` (`sidwave/analyze`): structural analysis of a score or SID tune (key and mode, metre, form, motifs, voice use, techniques, resources). Every fact is marked `observed` (trace or score) or `inferred` (method named).
- `sidwave compare` and `compare`: F-diff (total, per class, per voice), the verification ladder with the A1 calibration status, and the semantic diff of two scores.
- `sidwave isolate` and `isolateVoice`: one voice alone (or all but one) as a WAV by reconstruct-and-recompile, with the coupling (filter, sync, ring, sample playback) that makes the result non-additive.
- `sidwave preserve` and `createPreservation`/`verifyPreservation`: a preservation bundle (score, checksums, configuration, tool identities, horizon, verdict, ambiguities, rights) with a manifest `preservation.json` that verifies offline. The original SID is stored only with `--include-original --rights-permitted`.
- `sidwave extract-instruments` and `extractInstruments`: the instruments of a score or of a reconstruction as a SIDWave 1.4 library with provenance; `checkInstrumentReuse` compares an extracted instrument in a new score with the source.
- Documentation: `doc/analysis.md`, `doc/preservation.md`.
- `sidwave transform`, `format`, `diff`, `merge` and `generate`: the transformation library (transpose by voice or section, tempo, instrument swap, quantise, humanise, section order), canonical formatting with `--check` and `--write` for CI and pre-commit hooks, a semantic diff (exit 1 when the scores differ, `--json`), a three-way merge (exit 1 on conflicts, lists each conflict), and generation from a style, profile and seed with `--prg` and `--sid`. `sidwave diff --git` is a git external diff driver and `sidwave merge` works as a git merge driver; both are documented in `doc/authoring.md` and the merge driver is tested in a temporary repository.
- `diffSidwave(a, b, read, { compile: false })` skips the compile of both scores (`compiledEqual` is null); `sidwave diff` uses it unless `--compile` is given. `TransformValidation` has a new value `"arrange"` (parse the result and run every check of the compiler without assembling the note data) and `TransformOptions.inputChecked`; `sidwave transform` checks with `arrange` by default (`--validate parse|arrange|compile`) and parses the input once for a chain of operations.
- `mergeSidwave` kept the comments of the ours side only when the keys of its result happened to be in the same order as in the merged data; it now compares the in-place result to the merged data regardless of key order, so comments survive a merge in which both sides changed values.
- `bin.js` starts `--version` and the authoring commands without loading the other commands (the full command line takes about 0.2 s of CPU to load; `--version` now takes 0.03 s, `format --help` 0.1 s). An unknown command suggests the closest known one.
- `checkSidwaveCompiles` (`sidwave/compiler`): every check of `compileSidwaveToPrg` without assembling the note data (score rules, instrument table limits, the memory size and the `cpu: turbo` cycle budget), in about 70 % of the compile time; the default check of `sidwave transform`.
- The bundled example scores in `data/sound/examples` are now in canonical format (`sidwave format --check` passes). Their PRG and PSID output is byte-identical and every comment is kept; a comment at the end of a line moved to its own line. The scores of `learn/` keep their layout, because the tutorial quotes them verbatim.
- Sound effects too large for the 64 KB address space are reported as a score error (`$.effects`) by the PRG compile and the game build, instead of an assembler address error.
- CPU budgets for the authoring commands in `test/performanceBudgets.test.mjs`, and entries in `scripts/bench-perf.mjs`.
- SIDWave 1.5 (`sidwave: 1.5`): `player.soft_start`, `player.idle_writes` (true, false or `control`), `player.start`, `tuning` (`cents` and exact `registers` for single notes), wavetable steps with `reg`, pulse tables with width 0 and `wrap`, `speed` up to 8 and pattern rows down to 1/128 beat. A score that uses none of them compiles to the same bytes as under 1.4; each construct in an older document is an error that names the version and the field. See the chapter "Why a language change" in `data/sound/sidwave.md`. Asset libraries may declare `sidwave: 1.5`; `extract-instruments`, `checkInstrumentReuse` and `replaceWithImports` keep the version of a 1.5 source.
- SIDWave 1.5: `global_table`, per-call values of `$D415` to `$D418` with linear `$D416` sweeps and a loop, the wavetable waveform `none` (control register without waveform bits), `player.init` (register writes of init) and empty `player.start` steps. A 1.5 score whose static cycle estimate exceeds the 1 MHz budget is measured on the bundled 6502 emulator and compiles without `cpu: turbo` when the measured worst call fits. Recovery of a tune with two or three SIDs declares `sids` with the header addresses and recovers the voices of all of them, and `hard_restart.wave: none` writes the test bit without waveform bits. Recovery emits them; a recovered score keeps a `global_table` only when it is closer to the tune. A table that sets `d418` cannot be combined with `samples`, and event-based exports report the table as not exported. Recovery recovers the first SID alone when a further SID is at an address a score cannot declare ($DE00 to $DFE0) or the score for all SIDs does not compile. `player.init` and `player.start` write the first SID at its declared address.
- `scripts/reconstruct-corpus.mjs` runs `sidwave reconstruct` over the 24 development tunes of the corpus manifest (held-out tunes are never run), caches the original traces and results by content, and writes `data/reconstruct/dev-report.json` and `dev-report.md` (verdicts, first differences, root-cause classes, score size, run time per minute of music). `reconstructSid` also returns the recompiled PSID and the phase timings.
- Recovery: exact note registers (`tuning.registers`) and exact `reg` pitch steps for instruments with a fixed pitch table, pulse tables with width 0 and wrap, a speed above 4, `player.soft_start: false` when the tune has no volume ramp, `player.idle_writes: false` or `control` for voices that stay unwritten, or write only their control register, until their first note, and `player.start` for the writes before the first note.
- SIDWave 1.4 (`sidwave: 1.4`): several songs that share one player (`songs`), sound effects that play over the music (`effects`, entry `sfx`) with two example game programs, and asset libraries (`imports`, `sidwave lock`, `sidwave bundle`). Eight tutorial scores and `doc/tutorial.md`.

### Changed

- `convert` and `export` exit 5 (limit) instead of 3 when a score exceeds a fixed capacity of the target format, such as the 124 orderlist entries of SID-Wizard.
- `sidwave convert` and `sidwave info` detect a 15-sample MOD named `.mod` without `--from`.
- `sidwave convert` accepts `--sids 1-10` for MOD input; with another input it is a usage error.
- A JCH NewPlayer image of an unsupported version is detected, so `import` and `convert` report the unsupported version instead of an unknown format.
- MOD import reports the largest onset error in milliseconds when the speed or tempo changes inside a bar, instead of "up to one row".
- MOD import chooses the rows per beat by the fewest clamped bars, then the fewest mistimed rows.
- MOD sample analysis is faster and is cached by sample content.
- MOD sample names identify drums only as whole words (`Kickstart` and `Bride` are no longer drums).
- GoatTracker and Furnace export count time in video frames. A score with `speed: 2` or more was written at twice the intended tempo; the multispeed rounding is now reported as `timing.multispeed`.
- MIDI export writes drum hits on channel 10 (General MIDI percussion), and MusicXML export writes them as a separate unpitched percussion part, so that importing the file again keeps them as drum hits. The MIDI and MusicXML output changes for the shipped examples that contain drum hits: `chiptune_drive` (1.1 and 1.2), `funk_bass`, `stereo_echo`, `acid_line`, `ambient_filter` (1.1 and 1.2), `generated_ambient` and the reconstruct regression score `generator-seed1-silent-pitch`. Scores without drum hits give byte-identical output.
- MIDI, MusicXML, GoatTracker and Furnace import no longer report static sentences as losses. A loss is reported only when content was dropped, with its count (unread MIDI events, unread notation marks).
- `sidwave convert --verify` compares the output with the score after the import on note F1 (pitch, drum identity), pitch-only F1, duration overlap, voice agreement and drum identity, with an onset tolerance of one frame (20 ms) for formats without a grid, and half a row or grid cell plus 10 ms for row-based and quantising formats. For a MIDI source it also reports the same measures against the notes of the MIDI file itself (`sourceVsOutput`).
- Recovery clamps an instrument's hard restart to its shortest note in the emitted patterns, so scores with short notes at speed 5 and above compile. `player.start` writes are exact with the default `soft_start` (they bypass the volume ramp). Known limit: at speed 8 the first note is one call shorter than in the tune.
- `sidwave reconstruct`: a recovered score that the compiler rejects for its instrument-variant or table-step limit is repaired in recovery (least used instruments lose tables and vibrato, binary search, deterministic), so compiled examples reconstruct to a compiling score at 20 s and 60 s. An invalid recovered score is reported as `internalError` and exits with the `internal` category (70). The summary says when only the first 10 s were compared. After the start, `player.start` adds at most 10 cycles per call (measured at speed 1; the player entry is switched once), and the cycle estimate counts the start calls.
- Recovery (`reconstructSid`): the recovered score now compiles for more tunes. The block layout no longer produces negative pattern lengths, a hard restart is limited to eight frames and to the note length, notes outside the playable range, notes longer than 32 beats and notes shorter than a frame are limited or dropped and reported, and a table budget (63 instrument shapes, 255 steps per table kind) keeps the most used instruments complete. Loop folding of table steps is linear in the number of steps (was cubic), and the recovery step takes about 1.5 s per minute of music in the development report (was 10 s before the linear fold).
- Breaking (command line): an invalid score or unreadable input exits 3 (was 1 or 2), an unwritable output exits 3 (was 2), a failed verdict is the only exit 1; `--json` prints `{ ok, command, result | error: { category, message, details } }`; the engine yields to the event loop while rendering.
- Licence: GPL-2.0-or-later with the SIDWave Player Exception (`LICENSE-EXCEPTION.md`), replacing GPL-2.0-only.
- The dependency on `6502-toolkit` is `^0.9.0`.
- `compileSidwaveToSid` accepts a `Uint8Array` for the PRG argument. This widens the parameter type (`Buffer` is a `Uint8Array`); callers are not affected. The compiler results (`CompileResult.prg`, `sid`) remain `Buffer`, because `sidwave` is a Node.js package and its callers use `Buffer` methods on them.
- `engines.node` is `>=20.19` (was `>=24`).
- Published files include `CHANGELOG.md` and `bin`.

### Fixed

- The frame-state IR of reconstruction splits two player calls that are closer than the burst gap (speed 7 and 8). The first row of a recovered speed-8 score now has the length of the original.
- MOD import: the pitch of a looped sample now follows the cycle length of its loop. Before, every sample was treated as having a 64-point cycle, so a 32-point cycle was imported one octave low and other cycle lengths were off by the matching interval. `analyzeSample` reports the measured length as `loopCycle`. Evenly spaced pulses of a pulse wave are counted, so that a changing pulse width does not set the pitch. When the cycle of an audible loop cannot be measured reliably (noise, a chord, a quiet or very short tail, no clear period), the notes keep the 64-point pitch, the report lists the sample in `losses` and `analyzeSample` sets `loopUnmeasured`.
- MOD import: the sample finetune now moves the pitch in the ProTracker direction (nibble 0 to 7 raises it, 8 to 15 lowers it, in eighths of a semitone). Before, the sign was inverted, so a finetune of 4 or more in either direction could move a note by one or two semitones from the pitch the Amiga plays.

### Performance

- Compiling a score is 1.8 times faster over all examples (up to 2.6 times on `chiptune_drive`): the filter cutoff in Hz no longer scans all 2048 register codes on every lookup (now a precomputed table and a cache), stream compression compares integers instead of strings, and instrument variants are memoised. `lint`, `transpose`, `diff` and `merge` are faster by the same factor because they compile. `diff` also compiles only one side when both texts hold equal data. A1 comparison is 2.3 times faster (one half-size FFT per real window, no `Math.hypot`); the band energies were identical to the previous ones on every fixture tested. Similarity and quality analysis are 2 to 3 times faster (cached chroma tables and mono mix, a half-size FFT per frame). Parsing scores with synthesised samples is faster (the resampling kernel is computed once for integer rate ratios). Compiler output, PSID, game build and fixtures are byte-identical.
- Added `scripts/bench-perf.mjs` (CPU and wall time per operation, JSON report), `doc/performance.md` (budgets) and `test/performanceBudgets.test.mjs` (CPU-time regression tests).

### Documentation

- Name written as SIDWave in prose (README files, the language specification, the licence texts, the JSON Schema title, package descriptions, `--help` text and code comments). The npm package name, the `sidwave` command, file names, code identifiers, schema `$id` URLs, YAML keys, and error, lint and output messages (including `Invalid SIDWAVE at ...`) keep their spelling.

### Compatibility

- Language versions 1.0 to 1.3 are carried over from c64bridge. Byte-hash tests compare the compiled output of frozen SIDWave 1.0, 1.1 and 1.2 scores with the output of the c64bridge 1.3.x releases that shipped them.
