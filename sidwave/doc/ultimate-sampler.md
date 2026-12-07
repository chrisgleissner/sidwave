# Ultimate Audio sampler

Language version `sidwave: 1.7`, package release 0.12.0.

## Summary

SIDWave plays digitised samples through the Ultimate Audio sampler of the C64 Ultimate, the Ultimate 64 family and the
U2+ family (registers at `$DF20-$DFFF`, 7 reachable voices, signed 8- or 16-bit PCM read from the REU), next to the
existing CIA2 `$D418` volume digis. The feature is additive:

- Score language (`sidwave: 1.7`): a top-level `sampler:` block holds sample definitions (WAV, raw, synth or kit sources,
  converted deterministically to signed PCM), sampler instruments (sample or key zones, volume, pan, envelope, loop
  release, choke group, cut ramp) and the bank layout (REU base). Sampler voices `{ id: u1, sampler: [0, 1], patterns }`
  mirror the digi voices `{ id: d1, digi: sid2, patterns }` and use the same patterns, timeline, sections and songs.
- Allocation is a pure function of each hit: every score voice owns a fixed, disjoint set of hardware voices. The
  host-side function `samplerEvents` turns a whole document into register writes per absolute frame, with no PRG size
  limit; the compiler encodes the same writes into the player streams.
- PRG: open-bus-safe detection, REU size check, bank embedded in the PRG and copied to the REU by DMA (or preloaded by
  the program that runs the music), SID-only fallback. Game build: the same stream command, detection exported. PSID:
  refused with a clear error.
- Tools: `traceDocument` returns the sampler writes in separate arrays plus the sounding spans; `trace` prints them;
  `render` and local `play` mix the sampler with a model taken from the FPGA source (level against the SID marked
  uncalibrated); `verify` compares sampler writes frame by frame.
- A score without `sampler:` compiles to byte-identical output in every target.

## Evidence levels

Sources: c64bridge `data/ultimate/hardware.md` (section "Ultimate Audio sampler", items `A:SMP-*`), `multisid.md`,
`reu.md`, `converters.md`; FPGA source `1541ultimate/fpga/io/sampler/vhdl_source/sampler2.vhd` and `sampler_accu.vhd`;
firmware `software/io/audio/sampler.h` and `software/u64/u64_config.cc`. SID Noel `docs/STATE.md` has no sampler
section yet; its C64U results are cited here once they exist.

| Fact | Level |
| --- | --- |
| Register map, voice n at `$DF20 + 32n`, voices 0-6 reachable, voice 7 not | documented (SMP-004/005), source |
| Reads: odd offsets `$10`, even offsets IRQ status; open bus when the mapping is off; the 256-read check separates the cases | hardware-verified on C64U 1.2.1 (SMP-010..014) |
| Period = divider + 1 + f*k ticks of 6.25 MHz, f = 1 (8-bit) or 2 (16-bit); k = 1/2 (C64U, U64 Elite II), 3/4 (U64 MK1), 4/5 (U2+), 1 (U2, U2+L) | hardware-verified for C64U, U64 MK1, U2+L (SMP-029/031/033); U64 Elite II and U2+ source only (SMP-030/032) |
| Sampler address = `$1000000 + REU offset` | documented (SMP-024) |
| 8-bit data is the high byte of the 16-bit path; 16-bit data is little-endian; both signed | source (`sampler2.vhd` fetch tags), documented (SMP-016) |
| A voice starts (position 0, divider reload) only on the idle-to-enable transition; a finished voice keeps its state until enable is cleared | source (`sampler2.vhd` states `idle`, `finished`) |
| Mix: `scaled = (s16 * volume) >> 5`; pan 0-7: L = 7, R = pan; pan 8-15: L = 15 - pan, R = 7; voices summed with saturation in 21 bits; output = top 18 bits | source (`sampler_accu.vhd`); not measured |
| Repeat: when the next fetch position equals repeat B and enable and repeat are set, the position jumps to repeat A; at that step the length test is skipped | source; not verified (SMP-019) |
| With repeat set, clearing only enable lets a looping voice play on to its length (`release: play_out`) | source; not verified (SMP-035) |
| A stopped voice holds its last sample level; volume 0 silences it | source; not verified (SMP-035) |
| Firmware mixer items `Vol Sampler L/R` (31 steps, table `volume_ctrl`), `Pan Sampler L/R` (11 steps, table `pan_ctrl`, defaults `Left 3` / `Right 3`) | source (`u64_config.cc:295-320,445-470`), documented (MSID-028) |
| Level of the sampler relative to the UltiSIDs at the mixer | not known: uncalibrated in the render mixer |
| End-of-sample IRQ, interleave | source; not verified (SMP-015/018); not used |

## Score syntax

Accepted only with `sidwave: 1.7`. A 1.6 or earlier document that uses `sampler:` or a sampler voice is rejected with
`requires sidwave: 1.7`. A 1.7 document without them compiles to the same bytes as the same document marked 1.6.

```yaml
sidwave: 1.7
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
| `gain_db` | gain in dB, default 0 (the input level). Clipping after gain is an error |
| `normalize` | `true`: scale to peak full scale before `gain_db` |
| `trim` | `true`: remove leading and trailing samples below -60 dBFS; `{ start_ms, end_ms }`: cut explicitly |
| `loop` | `{ start, end }` in source samples (after `trim`), end exclusive; mapped to stored samples. `true` loops the whole sample |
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
- Per note: `len` (the release starts at its end; a one-shot without envelope plays to its end), `level` (0-1, scales
  the volume), `accented` (volume x 1.25, at most 63), `pan` (0-15), `vol` (`{ from, to }` volume ramp over the note:
  fades and swells), `pan` as a ramp likewise.
- Sections, sequences, repeats, songs and `loop_to` resolve exactly as for digi voices. Section transposition applies to
  pitched sampler notes, never to drum hits. Sampler voices are not available with `tracks:` in 0.12.0.
- At the last frame before a song starts, at the loop point and at the end, the compiler stops every owned voice, so no
  sample sounds across a song boundary.

## Register writes

`samplerEvents(doc, options)` (new, `src/sidwaveSampler.ts`, exported as `sidwave/sampler`) resolves the timeline to
hits, assigns voices and returns `{ frames: Map<frame, [offset, value][]>, spans: [{ voice, start, end, scoreVoice, sample, note }] }`
for the whole document, with offsets relative to `$DF20`. It has no size limit; SID Noel uses it to allocate the full
cycle once and merge by absolute frame. In one frame the order is: stops and cut ramps, automation (volume, pan,
release), starts.

A start writes, in this order: control 0 (so the next enable is an idle-to-enable transition and the position restarts;
a finished one-shot keeps enable = 1 and would otherwise stay silent), start address (4 bytes), length (3), repeat A
(3), repeat B (3), divider (2), control (enable, repeat, 16-bit mode), volume, pan. Repeat A and B are written on every
start: a one-shot writes `$FFFFFF` for both, so a stale repeat B from an earlier looped hit cannot make the voice play
past the end of its sample. The compiler asserts repeat B < length for every looped definition (SMP-019).

A stop writes control 0 and volume 0. `SAMPLER_ALL_STOP` (exported) is control 0 and volume 0 for voices 0-6 and `$FF`
to `$DF3F` (clear all voice IRQs); the PRG init writes it, and a host program writes it on seek, wrap or stop.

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

Required device settings, which SIDWave never changes: `Map Ultimate Audio $DF20-DFFF = Enabled`, `RAM Expansion
Unit = Enabled` with a size of at least `base + bank size`, `Vol Sampler L/R` not `OFF`.

## Bank

`buildSamplerBank(doc)` returns `{ base, bytes, entries: [{ name, offset, address, length, bits, rate, divider, root, loop, sha256 }] }`.
Every definition is stored in declaration order, aligned to 256 bytes, whether or not the score plays it, so windows
of one score that share `sampler.defs` get the same addresses. The sampler address is `$1000000 + base + offset`;
`base + size <= $1000000` is checked. `compile` writes the bank as `<name>.ua.bin` and the manifest as
`<name>.ua.json` next to a PRG with `load: external`.

## Cycle cost

Measured on the trace interpreter and reported in the compile summary as `samplerWorstCyclesPerCall`; the compiler adds
it to its per-call budget, so an overfull frame is a compile error with the frame number. Estimates: a start about 280
cycles (four fetches at 27, 15 table writes at 9, dispatch and checks), a register write about 70 (two fetches and
the store). A frame that starts all 7 voices and writes 14 volume and pan values costs about 2,900 cycles, 15 % of a
PAL frame at 1 MHz; ordinary scores stay far below. Without a sampler each command costs its fetches, about 30 cycles
per byte pair. A score without `sampler:` has no extra code and no extra cycles.

## Trace

- `traceDocument(doc, { sampler?: "present" | "absent" })`: default `present` for a score with the sampler. The
  interpreter sets `sampler_present` like the start code would and records writes to `$DF20-$DFFF` in
  `samplerStarts` / `samplerWrites` (`(offset from $DF20) << 8 | value`, indexed per call like `starts` / `writes`).
  `writes` keeps only SID writes, so existing consumers see unchanged data. `samplerSpans` lists, per hardware voice,
  the frames from a start to its stop or end (`{ voice, start, end, sample }`), so a consumer can restrict splices and
  seeks to frames where no sample sounds.
- CLI `trace`: for a score with the sampler, rows with `sid` = `ua`, `address` = offset from `$DF20`, `value`, `cycle`
  follow the SID rows of each call. Output for every other score is unchanged.

## Render mixer

`render` and local `play` render the SID part with libsidplayfp (the score compiled without its sampler voices, which
plays exactly as the SID-only fallback) and add the sampler from the frame writes:

1. Voice model after `sampler2.vhd`: an idle-to-enable transition loads position 0 and the divider; each period of
   `divider + 1 + f*k` ticks of 6.25 MHz (per `sampler.target`) the next sample is fetched; repeat and length behave as in
   the source; a stopped or finished voice holds its last sample. A start that does not pass through control 0 does not
   restart the voice, as on the hardware.
2. Mix after `sampler_accu.vhd`, in integers: `(s16 * vol) >> 5`, pan factors, sum with 21-bit saturation, top 18 bits.
   Headroom: three centred voices at volume 63 with full-scale samples exceed the 21-bit sum and clip, in the model as
   in the FPGA; keep volumes near 32 when several voices play loud material.
3. Firmware mixer: `Vol Sampler L/R` and `Pan Sampler L/R` with the `volume_ctrl` and `pan_ctrl` tables (defaults
   0 dB, `Left 3` / `Right 3`); options `--sampler-volume` and `--sampler-pan`.
4. Output rate conversion by averaging the zero-order-hold signal over each output sample (deterministic).
5. Level against the SID: not measured. The model maps 18-bit full scale to 16-bit full scale of the SID render, and
   `--sampler-gain <dB>` (default 0) shifts it. The render summary says `samplerLevel: "uncalibrated"` until a C64U
   measurement exists (SID Noel's sampler proof, UDP audio stream, MSID-033).
6. A score with the sampler renders stereo by default (SID centred); `--channels 1` gives (L + R) / 2. Other scores
   render mono as before.

## Verify

`verify` of two scores compares the sampler writes per frame: same frames, offsets, values and order. The report gains
`sampler: { identical, firstDifference?: { frame, offset, reference, candidate } }`; a difference fails the verdict at
every level. SID files have no sampler, so their reports are unchanged.

## Targets

| Target | Sampler | Behaviour |
| --- | --- | --- |
| PRG | yes | detection, REU check, bank `embed` or `external`, SID-only fallback |
| Game build | yes | same stream command; exports `sw_sampler_detect` (detection and REU check, sets the flag, writes the all-stop list) and the bank manifest in the contract; the game loads the bank (`external`) |
| PSID / RSID | no | error: "the Ultimate Audio sampler needs PRG or game output: a SID player cannot load the REU bank or map $DF20". The compile option `sampler: "off"` builds the SID-only fallback |
| `play --target local` | yes | libsidplayfp and the sampler mixer |
| `play --target vice` | fallback | VICE has no Ultimate sampler; the PRG plays SID-only, with a warning |
| `play --target u64` | yes | `runners:run_prg` with `embed`; the device settings above must be on |

## Classic digis

CIA2 `$D418` 4-bit volume digis (`samples:`, `digi:` voices) are unchanged; the specification compares the two kinds
(rate, bits, CPU cost, targets, memory). A score may use both. 8-bit SID techniques (pulse-width digis, Mahoney's
`$D418` table method) are future work: they need a cycle-exact NMI or a per-chip calibrated table.

## Backwards compatibility

- No code, table or data is emitted unless `sampler:` is present, so every existing score compiles to byte-identical
  PRG, PSID and game output. The compatibility suites (`test/compat`, `sidwaveCompat10`, `sidwaveCompat12`) run
  unchanged.
- The schema change is additive: a top-level property `sampler` and a voice variant with `sampler`.
- The API gains optional fields only.

## Not in 0.12.0

Stereo definitions (interleave is not verified), a voice pool shared between score voices with stealing, UCI loading
of the bank, the end-of-sample IRQ (the compiler knows every end frame), a start offset per note, streaming of samples
longer than the REU, selection of the rate formula by model detection at run time (a C64U build on a U64 MK1 is off by
0.25 tick, 2.1 cents at divider 200; on a U2 or U2+L by 0.5 tick, 4.3 cents), 8-bit SID digi techniques.
