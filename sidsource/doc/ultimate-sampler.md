# Ultimate Audio sampler

Language version `sidsource: 1.7`, package release 0.12.0.

## Summary

SIDSource plays digitised samples through the Ultimate Audio sampler of the C64 Ultimate, the Ultimate 64 family and the
U2+ family (registers at `$DF20-$DFFF`, 7 reachable voices, signed 8- or 16-bit PCM read from the REU), next to the
existing CIA2 `$D418` volume digis. The feature is additive:

- Score language (`sidsource: 1.7`): a top-level `sampler:` block holds sample definitions (WAV, raw, synth or kit sources,
  converted deterministically to signed PCM), sampler instruments (sample or key zones, volume, pan, envelope, loop
  release, choke group, cut ramp) and the bank layout (REU base). Sampler voices `{ id: u1, sampler: [0, 1], patterns }`
  mirror the digi voices `{ id: d1, digi: sid2, patterns }` and use the same patterns, timeline, sections and songs.
- Allocation is a pure function of each hit: every score voice owns a fixed, disjoint set of hardware voices. The
  host-side function `sidSourceSamplerEvents` turns a song into register writes per player call, with no PRG size
  limit; the compiler encodes the same writes into the player streams, and a test checks that the traced PRG writes
  equal them in every call.
- PRG: open-bus-safe detection, REU size check, bank embedded in the PRG and copied to the REU by DMA (or preloaded by
  the program that runs the music), SID-only fallback. Game build: the same stream command, detection exported. PSID:
  refused with a clear error.
- Tools: `traceDocument` returns the sampler writes in separate arrays plus the sounding spans; `trace` prints them;
  `render` mixes the sampler with a model taken from the FPGA source, at the level of a calibration against the SID;
  `verify` compares sampler writes per player call. Local `play` plays the SID voices only.
- A score without `sampler:` compiles to byte-identical output in every target.

## Evidence levels

Sources: c64bridge `data/ultimate/hardware.md` (section "Ultimate Audio sampler", items `A:SMP-*`), `multisid.md`,
`reu.md`, `converters.md`; FPGA source `1541ultimate/fpga/io/sampler/vhdl_source/sampler2.vhd` and `sampler_accu.vhd`;
firmware `software/io/audio/sampler.h` and `software/u64/u64_config.cc`; SID Noel `docs/STATE.md` (section "Ultimate
Audio sampler", C64U captures).

| Fact | Level |
| --- | --- |
| Register map, voice n at `$DF20 + 32n`, voices 0-6 reachable, voice 7 not | documented (SMP-004/005), source |
| Reads: odd offsets `$10`, even offsets IRQ status; open bus when the mapping is off; the 256-read check separates the cases | hardware-verified on C64U 1.2.1 (SMP-010..014) |
| Period = divider + 1 + f*k ticks of 6.25 MHz, f = 1 (8-bit) or 2 (16-bit); k = 1/2 (C64U, U64 Elite II), 3/4 (U64 MK1), 4/5 (U2+), 1 (U2, U2+L) | hardware-verified for C64U, U64 MK1, U2+L (SMP-029/031/033); U64 Elite II and U2+ source only (SMP-030/032) |
| Sampler address = `$1000000 + REU offset` | documented (SMP-024) |
| 8-bit data is the high byte of the 16-bit path; 16-bit data is little-endian; both signed | source (`sampler2.vhd` fetch tags), documented (SMP-016) |
| A voice starts (position 0, divider reload) only on the idle-to-enable transition; a finished voice keeps its state until enable is cleared | source (`sampler2.vhd` states `idle`, `finished`) |
| Mix: `scaled = (s16 * volume) >> 5`; pan 0-7: L = 7, R = pan; pan 8-15: L = 15 - pan, R = 7; voices summed with saturation in 21 bits; output = top 18 bits | source (`sampler_accu.vhd`); volume and pan consistent with a C64U capture (SID Noel `docs/STATE.md`, release 1.0.2: volume 16, 32, 63 give rms 1 : 2.0 : 3.94; pan 0 to pan 8 raises the left output by 1.32, the model with the default mixer pans gives 1.33); saturation not measured |
| Repeat: when the next fetch position equals repeat B and enable and repeat are set, the position jumps to repeat A; at that step the length test is skipped | source; not verified (SMP-019) |
| With repeat set, clearing only enable lets a looping voice play on to its length (`release: play_out`) | source; not verified (SMP-035) |
| A stopped voice holds its last sample level; volume 0 silences it | source; not verified (SMP-035) |
| Firmware mixer items `Vol Sampler L/R` (31 steps, table `volume_ctrl`), `Pan Sampler L/R` (11 steps, table `pan_ctrl`, defaults `Left 3` / `Right 3`) | source (`u64_config.cc:295-320,445-470`), documented (MSID-028) |
| Level of the sampler relative to the UltiSIDs at the mixer | measured on the C64U (firmware 1.2.1, FPGA 126, 2026-12-07) at two mixer settings; see "Calibration" below. Volume is linear (volume 16 and 63 give 0.5000 and 1.9687 of volume 32), voice 3 equals voice 0, 16 and 8 bit agree to 0.001 dB, idle voices add no measurable DC |
| End-of-sample IRQ, interleave | source; not verified (SMP-015/018); not used |

## Score syntax

Accepted only with `sidsource: 1.7`. A 1.6 or earlier document that uses `sampler:` or a sampler voice is rejected with
`requires sidsource: 1.7`. A 1.7 document without them compiles to the same bytes as the same document marked 1.6.

```yaml
sidsource: 1.9
sampler:
  target: c64u                       # rate formula: c64u (default), u64e2, u64, u2plus, u2, u2plusl
  bank: { base: 0xC00000, load: embed }   # REU offset of the bank; load: embed (default) | external
  max_cents: 5                       # largest allowed pitch error of the divider quantisation (default 5)
  defs:
    bell:  { file: samples/bell.wav, bits: 16, rate: 22050, root: A4+12c }
    organ: { file: samples/organ.wav, rate: 16000, root: C3, loop: { start: 4410, end: 13230 }, trim: true }
    kick:  { kit: kick, rate: 22050 }
  instruments:
    bell:  { sample: bell, volume: 40, pan: 6, env: { a: 0, d: 0, s: 1, r: 300 } }
    organ: { sample: organ, env: { a: 80, d: 200, s: 0.7, r: 400 }, release: play_out }
    piano: { zones: [{ sample: pno_c3, hi: B3 }, { sample: pno_c5, lo: C4 }] }
    hat_c: { sample: hat_closed, choke: hats }
    hat_o: { sample: hat_open, choke: hats, cut_ms: 20 }
voices:
  - { id: u1, sampler: 0, patterns: { beat: { length: 0.5, drums: { kit: { k: "sample:kick", h: "sample:hat_c", o: "sample:hat_o" }, steps: "k.h.k.o." } } } }
  - { id: u2, sampler: [1, 2], instrument: sample:bell, patterns: { tune: { groove: [{ note: E5, len: 1, level: 0.8, pan: 2 }, { note: G5, len: 2, vol: { from: 10, to: 50 } }] } } }
```

### Sample definitions (`sampler.defs`)

At most 255 definitions, names as for `samples.defs`. Each takes one source, as in `samples.defs`: `file` (WAV
8/16/24-bit or float32, mono or stereo, stereo averaged; raw `.u8` or `.s16` with `file_rate`), `synth`, or `kit`. The
`--allow-dir` and 16 MiB limits apply.

| Field | Meaning |
| --- | --- |
| `bits` | 8 (default) or 16 |
| `rate` | Hz of the stored PCM, 1,000 to 48,000. Default: the source rate, limited to 48,000. The stored PCM is resampled to the rate its divider plays on the target (`6,250,000 / (divider + 1 + f*k)`), so the unpitched sample keeps its pitch |
| `root` | note at which the stored sample sounds (`A4`, `C#3`, optional cents `A4+12c`, `Bb2-30c`). Needed to play notes |
| `gain_db` | gain in dB, default 0 (the input level). Resampling a full-scale source can overshoot slightly: a peak up to 0.1 dB above full scale is limited to full scale and counted (`stats.clippedSamples`); more is an error |
| `normalize` | `true`: scale to peak full scale before `gain_db` |
| `trim` | `true`: remove leading and trailing samples below -60 dBFS; `{ start_ms, end_ms }`: cut explicitly |
| `loop` | `{ start, end }` in samples of the source file as it is before `trim` (the positions a wave editor shows), end exclusive; both must lie inside the trimmed part; mapped to stored samples. `true` loops the whole trimmed sample |
| `dither` | `none` (default for 16-bit) or `tpdf` with a fixed seed (default for 8-bit) |

Conversion: mono mix, DC removal, band-limited resampling (`resamplePcm`), gain, quantisation to signed 8-bit or signed
16-bit little-endian, then a tail of 16 zero samples, so a voice that reaches its length rests at level 0. The same
input always gives the same bytes.

Low stored rates: a lower rate needs fewer REU bytes but loses the treble above rate/2, and the divider step grows in
cents at high playback rates (one divider step is 1200 * log2((d + 2.5) / (d + 1.5)) cents; at a playback rate of
40 kHz on the C64U, divider 155, that is 11 cents). The compiler reports the pitch error of every played note and fails
when one exceeds `max_cents`.

### Sampler instruments (`sampler.instruments`)

| Field | Meaning |
| --- | --- |
| `sample` | a name in `sampler.defs` |
| `zones` | instead of `sample`: `[{ sample, lo, hi }]`, notes inclusive, `lo`/`hi` optional at the ends; zones must not overlap. Resolved per note at compile time |
| `volume` | 0-63, default 32 (unity in the FPGA: `sample * volume / 32`) |
| `pan` | 0 (left) to 15 (right), default 8 (both sides at full level) |
| `env` | `{ a, d, s, r }`: attack, decay, release in ms, sustain 0-1; written as volume changes, at most one write per frame, only when the 6-bit value changes. Default: none |
| `release` | for looped samples: `stop` (default; the release envelope ends with a stop) or `play_out` (at note end only the enable bit is cleared, so the voice leaves the loop and plays to its length; source-derived) |
| `choke` | group name. A hit of an instrument in the group stops the hardware voices of every other score voice that plays an instrument of the group |
| `cut_ms` | 0 (default) to 40: when a later hit, a choke or the song end cuts this hit, its volume ramps to 0 over this time before the cut (at most 2 frames) |
| `transpose` | semitones added to every note |

`sample:<x>` in a kit or `inst:` names an instrument; when there is no instrument `<x>`, the definition `<x>` is used
with default instrument fields. This keeps the meaning `sample:<name>` has for digi voices.

### Sampler voices and allocation

`{ id: u<n>, sampler: <0-6> | [<0-6>, ...], instrument: sample:<x>, patterns }`.

- `id` matches `^u[1-9][0-9]*$` and is unique; layers name it like `d1`.
- `sampler` lists the hardware voices this score voice owns. The sets of all sampler voices are disjoint, so together
  they use at most the 7 reachable voices; overlap is a compile error.
- Polyphony is the number of owned voices. With one voice, every hit takes it and cuts the previous hit. With n voices,
  a hit at absolute beat b takes voice `pool[floor(4 * (b + origin) + 0.001) mod n]`: consecutive sixteenths alternate.
  `origin` is 0 for a whole score; a program that compiles windows of a longer piece passes the window's start beat as
  the compile option `samplerOriginBeats`, so a hit gets the same voice in every window. Two hits on the same voice cut
  each other, as with one voice.
- Patterns: `drums` (letters map to `sample:` instruments) and `groove`. Notes repitch through the divider,
  `rate = rate_root * 2^((note - root) / 12)`. A note outside the divider range or above `max_cents` is an error naming
  the note; a note on a definition without `root` is an error. Drum hits play unpitched unless the item has `note`.
- Per note: `len` (the release starts at its end; a one-shot without envelope plays to its end), `level` (1-15 or a
  mark, as for SID voices; the volume is scaled by level / 15), `accented` (volume x 1.25, at most 63), `vol` (0-63, or
  `{ from, to }`: a volume ramp over the note for fades and swells), `pan` (0-15, or `{ from, to }`).
- Sections, sequences, repeats, songs and `loop_to` resolve exactly as for digi voices. Section transposition applies to
  pitched sampler notes, never to drum hits. Sampler voices are not available with `tracks:` in 0.12.0.
- At the last frame before a song starts, at the loop point and at the end, the compiler stops every owned voice, so no
  sample sounds across a song boundary.

## Register writes

`sidSourceSamplerEvents(doc, { song?, samplerOriginBeats? })` (`src/sidSourceCompiler.ts`, exported from the package root;
the definitions, bank and write helpers are in `src/sidSourceSampler.ts`, exported as `sidsource/sampler`) resolves the
timeline of one song to hits, assigns voices and returns `{ totalFrames, fps, frames: Map<call, [offset, value][]>,
spans: [{ voice, start, end, scoreVoice, sample, note }], bank, notes }`, with offsets relative to `$DF20`. It has no
size limit; a program that plays its own register stream allocates the whole piece once and merges by absolute call.
In one call the order is: stops and cut ramps, automation (volume, pan, release), starts, then the volume and pan of
the starts.

A start writes, in this order: control 0 (so the next enable is an idle-to-enable transition and the position restarts;
a finished one-shot keeps enable = 1 and would otherwise stay silent), start address (4 bytes), length (3), repeat A
(3), repeat B (3), divider (2), control (enable, repeat, 16-bit mode), volume, pan. Repeat A and B are written on every
start: a one-shot writes `$FFFFFF` for both, so a stale repeat B from an earlier looped hit cannot make the voice play
past the end of its sample. The compiler asserts repeat B < length for every looped definition (SMP-019).

A stop writes control 0 and volume 0. `SAMPLER_ALL_STOP` (exported) is control 0 and volume 0 for voices 0-6 and `$FF`
to `$DF3F` (clear all voice IRQs); the PRG init writes the same writes (voices from 6 down to 0, then the IRQ clear),
and a host program writes it on seek, wrap or stop.

## Player

One new stream command, byte `$F0` (`$E0-$EF` are taken; the command table grows to 17 entries only in scores with the
sampler), placed in the event stream of the first voice with the existing event ordering:

| Form | Bytes | Action |
| --- | --- | --- |
| `$F0, $80 + v, s, dh, dl` | 5 | start hardware voice v with definition s and divider dh:dl, in the order above |
| `$F0, n, (o, v) x n` | 2 + 2n | n single register writes (n = 1-127): volume, pan, stops, release |

The definition fields come from 15 tables indexed by the definition number (start 4, length 3, repeat A 3, repeat B 3,
control 1, the divider is in the command), so up to 255 definitions need no 16-bit indexing. Every handler tests
`sampler_present` and, when it is 0, only skips its bytes (SID-only fallback).

Start code of the PRG, before `init`, at 1 MHz and with no sampler write before it:

1. Detection: 256 reads each of `$DF21` and `$DF23` must all be `$10`, and 256 reads each of `$DF20` and `$DF22` must
   all be `$00` (SMP-012..014). A pending sampler IRQ from a program that ran before makes the even reads non-zero, so
   detection then fails and the music plays SID-only; this is documented, not worked around, because writing `+$1F`
   before detection would write to whatever is mapped at `$DF3F`.
2. REU size check: the bytes at `base + size - 1` and at each power-of-two alias of it below are fetched, distinct
   markers are stashed, the top address is fetched back, and the saved bytes are restored. A wrong read back means the
   REU is missing or too small: SID-only.
3. `load: embed`: the PCM follows the player in the PRG and is stashed to the REU with REC DMA, split so no transfer
   crosses a 512 KB boundary (REU-074). An embedded bank is limited by the RAM the player leaves free (about 40 KB).
   `load: external`: nothing is copied; the program that runs the music has placed the bank. `load: uci` is reserved
   and rejected with "not yet available".
4. `init` writes `SAMPLER_ALL_STOP` when the sampler is present.

Required device settings, which SIDSource never changes: `Map Ultimate Audio $DF20-DFFF = Enabled`, `RAM Expansion
Unit = Enabled` with a size of at least `base + bank size`, `Vol Sampler L/R` not `OFF`.

## Bank

`buildSamplerBank(doc)` returns `{ base, bytes, entries: [{ name, offset, address, length, bits, rate, divider, root, loop, sha256 }] }`.
Every definition is stored in declaration order, aligned to 256 bytes, whether or not the score plays it, so windows
of one score that share `sampler.defs` get the same addresses. The sampler address is `$1000000 + base + offset`;
`base + size <= $1000000` is checked. `compile` writes the bank as `<name>.ua.bin` and the manifest as
`<name>.ua.json` next to a PRG with `load: external`.

## Cycle cost

The cycle estimator charges 330 cycles per start command and 45 + 80 n per register command with n writes, and adds
them to its per-call budget, so an overfull call is a compile error as for any other stream command. The compile
summary reports the worst estimated sampler cost per call as `sampler.worstCyclesPerCall`. A call that starts all 7
voices and writes 14 volume and pan values costs about 2,900 cycles, 15 % of a PAL frame at 1 MHz; ordinary scores
stay far below. Without a sampler each command costs its fetches, about 30 cycles per byte pair. A score without
`sampler:` has no extra code and no extra cycles.

## Trace

- `traceDocument(doc, { sampler?: "present" | "absent" })`: default `present` for a score with the sampler. The
  interpreter sets `sampler_present` like the start code would and records writes to `$DF20-$DFFF` in
  `samplerStarts` / `samplerWrites` (`(offset from $DF20) << 8 | value`, indexed per call like `starts` / `writes`).
  `writes` keeps only SID writes, so existing consumers see unchanged data. `samplerInitWrites` holds the writes of
  init. `samplerSpans` lists, per hardware voice, the calls from a start to its stop or end
  (`{ voice, start, end, scoreVoice, sample, note }`), so a consumer can restrict splices and seeks to calls where no
  sample sounds.
- CLI `trace`: for a score with the sampler, rows with `sid` = `ua`, `address` = offset from `$DF20`, `value`, and
  `cycle` = the cycle at which the player call starts (the CLI trace runs the SID-only PSID in libsidplayfp and takes
  the sampler writes from `sidSourceSamplerEvents`, so their cycle inside the call is not known). They come before the
  SID rows of the same cycle. Output for every other score is unchanged.

## Render mixer

`render` renders the SID part with libsidplayfp (the score compiled without its sampler voices, which plays as the
SID-only fallback) and adds the sampler from the writes per call, each call applied at its start time
(`renderSampler`, `src/sidSourceSamplerMix.ts`):

1. Voice model after `sampler2.vhd`: an idle-to-enable transition loads position 0 and the divider; each period of
   `divider + 1 + f*k` ticks of 6.25 MHz (per `sampler.target`) the next sample is fetched; repeat and length behave as in
   the source; a stopped or finished voice holds its last sample. A start that does not pass through control 0 does not
   restart the voice, as on the hardware.
2. Mix after `sampler_accu.vhd`, in integers: `(s16 * vol) >> 5`, pan factors, sum with 21-bit saturation, top 18 bits.
   Headroom: three centred voices at volume 63 with full-scale samples exceed the 21-bit sum and clip, in the model as
   in the FPGA; keep volumes near 32 when several voices play loud material.
3. Firmware mixer: `Vol Sampler L/R` and `Pan Sampler L/R` with the `volume_ctrl` and `pan_ctrl` tables (firmware
   defaults 0 dB, `Left 3` / `Right 3`); options `--sampler-volume` and `--sampler-pan`. The render's default is the
   mixer setting of the target's default calibration: for the C64U 0 dB and Center (`c64u-neutral`).
4. Output: the held voice output is read at each output sample time (deterministic, no interpolation).
5. Level against the SID: set by a calibration from `data/sampler/calibration.json`. Each calibration belongs to a
   target and a firmware mixer setting (`volume`, `panLeft`, `panRight`) and holds:
   - `matrix`: the gains from the sampler's left and right channels to the left and right outputs, crosstalk
     included, for an 18-bit full-scale channel, in units of the SID render's full scale. Without it the firmware pan
     model at the calibration's setting is used.
   - `gainDb`: a gain applied to the matrix.
   - `volumeLaw`: points `[register volume, gain relative to volume 32]`, linear between points. Without it the FPGA's
     `vol / 32` applies.
   - `sixteenBitDb`: the level of a 16-bit voice against an 8-bit voice with the same full-scale content.
   - `evidence` (`measured` or `model`) and `provenance` (device, firmware, date, method and the conditions of the
     measurement).

   The render uses a measured calibration of the target at the requested mixer setting when there is one. Otherwise
   it uses the target's default calibration and carries it to the requested setting with the ratio of the firmware
   model at the two settings. `--sampler-gain <dB>` (default 0) adds to the calibrated level. The render summary names
   the calibration, its evidence and provenance, and whether it was measured at this setting (`sampler.calibration`).
   It also counts output samples clipped to 16 bits (`sampler.clipped`) and samples where the 21-bit sum saturated
   (`sampler.saturated`).

   Calibration. The shipped calibrations were measured on a C64 Ultimate (firmware 1.2.1, FPGA 126, UltiSID filter
   curve 8580 Lo, CPU 64 MHz) on 2026-12-07 by the SID Noel project. Stimuli: 440 Hz full-scale sine samples (8 and
   16 bit) at volume 63, 32 and 16 and pan 0, 4, 8, 12 and 15 on voices 0 and 3, against a one-voice 440 Hz triangle
   on UltiSID 1 and 2 (`$D418` = 15, filter off, sustain 15). Measure: rms per channel of the C64U audio stream
   (47983 Hz, 16 bit), at least two repeats, spread 0.02 %. The capture is converted to render units with the ratio
   of the captured SID triangle to the libsidplayfp-wasm reSIDfp 8580 render of the same tone. The settings:
   - `c64u-neutral` (the default for `c64u`): every SID and sampler channel 0 dB and Center (mixer indexes volume 24,
     pan 5 and 5). The render's SID is centred, so this setting matches the render.
   - `c64u-shipped`: SID Noel's mixer (UltiSIDs and sockets -2 dB, sampler -6 dB, UltiSID 1 and Sampler L Left 3,
     UltiSID 2 and Sampler R Right 3; indexes volume 18, pan 2 and 8). Selected with `--sampler-volume 18
     --sampler-pan 2,8`. On the C64U the UltiSIDs are panned too; the render's SID stays centred, so the reference
     is the SID level over both channels.

   A full-scale 16-bit sine at volume 63 and pan 8 is 5.24 times the rms of the triangle at the neutral setting.
   A test renders this case and requires the measured ratio within 3 %. A 6581 render multiplies the sampler by
   0.752, the ratio of the two models' renders of the reference tone. The level depends on the SID emulation: the
   two reSIDfp builds compared differ by 4 %. Targets other than the C64U use the `model` entry, the FPGA and
   firmware model scaled to equal `c64u-neutral` at its setting; they are not measured.
6. A score with the sampler renders stereo by default (SID centred); `--channels 1` gives (L + R) / 2, and
   `--no-sampler` renders the SID part alone. Other scores render mono as before.

## Verify

`verify` of two scores compares the sampler writes per player call over the horizon: same calls, offsets, values and
order. The report gains `sampler: { status: "equal" | "different", calls, firstDifference?: { call, expected, observed } }`;
a difference fails the verdict at every level. When neither input has the sampler the report is unchanged.

## Targets

| Target | Sampler | Behaviour |
| --- | --- | --- |
| PRG | yes | detection, REU check, bank `embed` or `external`, SID-only fallback |
| Game build | yes | needs `load: external`; same stream command; exports `sidsource_sampler_detect` (detection and REU check, sets the flag) and `sidsource_sampler_present` (the flag), and lists the bank in the contract; the game loads the bank and calls the detection before `init`, which writes the all-stop list |
| PSID / RSID | no | error: "the Ultimate Audio sampler needs PRG or game output: a SID player cannot load the REU bank or map $DF20". `compile --no-sampler` (compile option `sampler: "off"`) builds the SID-only fallback |
| `play --target local` | fallback | the SID voices only, with a note; `render` mixes the sampler in |
| `play --target vice` | fallback | VICE has no Ultimate sampler; the PRG plays SID-only, with a warning |
| `play --target u64` | yes | `runners:run_prg` with `embed`; the device settings above must be on |

## Classic digis

CIA2 `$D418` 4-bit volume digis (`samples:`, `digi:` voices) are unchanged; the specification compares the two kinds
(rate, bits, CPU cost, targets, memory). A score may use both. 8-bit SID techniques (pulse-width digis, Mahoney's
`$D418` table method) are future work: they need a cycle-exact NMI or a per-chip calibrated table.

## Backwards compatibility

- No code, table or data is emitted unless `sampler:` is present, so every existing score compiles to byte-identical
  PRG, PSID and game output. The compatibility suites (`test/compat`, `sidSourceCompat10`, `sidSourceCompat12`) run
  unchanged.
- The schema change is additive: a top-level property `sampler` and a voice variant with `sampler`.
- The API gains optional fields only.

## Not in 0.12.0

Sampler playback in local `play` (the local target streams mono slices from libsidplayfp), sampler voices in
`tracks:` documents, stereo definitions (interleave is not verified), a voice pool shared between score voices with
stealing, UCI loading
of the bank, the end-of-sample IRQ (the compiler knows every end frame), a start offset per note, streaming of samples
longer than the REU, selection of the rate formula by model detection at run time (a C64U build on a U64 MK1 is off by
0.25 tick, 2.1 cents at divider 200; on a U2 or U2+L by 0.5 tick, 4.3 cents), 8-bit SID digi techniques.

## Example score

[`examples/sampler/bells_and_drums.yaml`](../examples/sampler/bells_and_drums.yaml) has a SID bass and lead with a
sampled kit, a looped pad and bells. Compile it to a PRG with `sidsource compile examples/sampler/bells_and_drums.yaml`.
Hear it on the host with `sidsource render examples/sampler/bells_and_drums.yaml` (stereo; the sampler level is
uncalibrated). On a C64 Ultimate or Ultimate 64, enable "Map Ultimate Audio $DF20-DFFF" and a REU of at least 1 MB.
Without them the PRG plays the SID voices only.
