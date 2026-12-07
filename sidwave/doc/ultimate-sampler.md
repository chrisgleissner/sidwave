# Design: Ultimate Audio sampler support

Status: design for review, not implemented. Target release: sidwave 0.12.0, language version `sidwave: 1.7`.

## Summary

SIDWave gains a second kind of digitised audio next to the existing CIA2 `$D418` volume digis: the Ultimate Audio
sampler of the C64 Ultimate, Ultimate 64 and U2+ family (registers at `$DF20-$DFFF`, 7 reachable voices, 8- and 16-bit
signed PCM read from the REU). The change is additive:

- Score language (`sidwave: 1.7`): a top-level `sampler:` block holds the sample definitions (WAV, synth or kit
  sources, converted deterministically to signed PCM), sampler instruments (sample, root note, volume, pan, envelope,
  loop, choke group, retrigger mode) and the bank layout (REU base, load method). Sampler voices `{ id: u1, sampler: ..., patterns }`
  mirror the existing digi voices `{ id: d1, digi: sid2, patterns }`: they use the same pattern types (`drums` with kit
  entries `sample:<instrument>`, `groove` with notes), the same timeline, sections, songs and `loop_to`.
- Compiler: sampler events become one new stream command in the existing per-voice event streams. Voice allocation
  (pool, pinning, stealing, choke groups) is resolved at compile time, so the player only executes register writes.
  The PRG detects the sampler with the documented open-bus-safe check and falls back to SID-only playback.
- Targets: PRG (bank embedded and stashed into the REU by DMA, or loaded by UCI, or preloaded externally), game build
  (same stream command; the game owns detection and bank loading through two exported routines), PSID refused with a
  clear error. A score without `sampler:` compiles to byte-identical output in every target.
- Tools: `traceDocument` gains a separate per-frame sampler write list (offsets from `$DF20`), `trace` prints those
  writes, `render` and local `play` mix the sampler with a model taken from the FPGA source, and `verify` compares
  sampler writes frame by frame.
- SID Noel replaces its `music/digi.py` bridge: it writes sampler voices into its score windows, reads the sampler writes
  from `traceDocument(...).sampler`, and takes the bank image and manifest from `buildSamplerBank`.

## Evidence levels

Every hardware statement in this note carries one of three levels. Sources: c64bridge `data/ultimate/hardware.md`
(section "Ultimate Audio sampler", items `A:SMP-*`), `multisid.md`, `reu.md`, `converters.md`; FPGA source
`1541ultimate/fpga/io/sampler/vhdl_source/sampler2.vhd` and `sampler_accu.vhd`; firmware `software/io/audio/sampler.h`
and `software/u64/u64_config.cc`. SID Noel `docs/STATE.md` has no sampler section yet; its hardware proof results will
be cited when they exist.

| Fact | Level |
| --- | --- |
| Register map (control, volume, pan, start, length, divider, repeat A/B, IRQ clear), voice n at `$DF20 + 32n`, voices 0-6 reachable | documented (SMP-004/005), source |
| Reads: odd offsets `$10`, even offsets IRQ status; open bus when the mapping is off; 256-read detection separates the cases | hardware-verified on C64U 1.2.1 (SMP-010..014) |
| Period = divider + 1 + f*k ticks of 6.25 MHz; k = 1/2 (C64U), 3/4 (U64 MK1), 4/5 (U2+), 1 (U2, U2+L) | hardware-verified for C64U, U64 MK1, U2+L (SMP-029/031/033); U64 Elite II and U2+ source only (SMP-030/032) |
| Sampler address = `$1000000 + REU offset` | documented (SMP-024), used by `runners:modplay` |
| Signed samples; 8-bit data is the high byte of the 16-bit path; 16-bit little-endian | source (`sampler2.vhd` fetch tags), documented (SMP-016) |
| Mix: `scaled = (sample16 * volume) >> 5`; pan factors L/R: pan 0-7 gives L=7, R=pan; pan 8-15 gives L=7-(pan-8), R=7; voices summed with saturation in 21 bits, output = top 18 bits | source (`sampler_accu.vhd`); not measured |
| Repeat: when the next fetch position equals repeat B and enable and repeat are set, the position jumps to repeat A; the length test is skipped at that step | source; not verified (SMP-019) |
| Clearing only enable while repeat stays set lets a looping voice play on to its length | source; not verified (SMP-035) |
| A stopped voice holds its last sample level; volume 0 silences it | source; not verified (SMP-035) |
| Firmware mixer: `Vol Sampler L/R` (31 steps, `volume_ctrl` table), `Pan Sampler L/R` (11 steps, `pan_ctrl` table, defaults `Left 3` / `Right 3`) | source (`u64_config.cc:295-320,445-470`), documented (MSID-028) |
| Relative level of the sampler and the UltiSIDs at the mixer | unknown: assumption in the render mixer, see below |
| End-of-sample IRQ, interleave (stereo from one buffer) | source; not verified (SMP-015/018) |

## Score syntax

Gated by `sidwave: 1.7`. A 1.6 or earlier document that uses `sampler:` or a sampler voice is rejected with
`requires sidwave: 1.7`, as for every earlier version step. A 1.7 document without them compiles to the same bytes as
the same document marked 1.6 (a test asserts it, as `test/sidwave13Meter` does for 1.3).

```yaml
sidwave: 1.7
sampler:
  target: c64u            # rate formula: c64u (default), u64e2, u64, u2plus, u2, u2plusl
  bank: { base: 0xC00000, load: embed }   # REU offset; load: embed | uci | external
  defs:
    bell:   { file: samples/bell.wav, bits: 16, rate: 22050, root: A4+12c, gain_db: -1 }
    hum:    { file: samples/organ.wav, bits: 8, rate: 16000, root: C3, loop: { start: 4410, end: 13230 }, trim: true }
    kick:   { kit: kick, bits: 8, rate: 22050 }
  instruments:
    bell:   { sample: bell, volume: 40, pan: 6, env: { a: 0, d: 0, s: 1, r: 300 } }
    organ:  { sample: hum, volume: 32, env: { a: 80, d: 200, s: 0.7, r: 400 }, release: play_out }
    hat_c:  { sample: hat_closed, choke: hats }
    hat_o:  { sample: hat_open, choke: hats }
  voices: [0, 1, 2, 3, 4, 5, 6]   # hardware voices SIDWave may allocate (default: all 7)
  steal: oldest                    # oldest | quietest | none (none: an exhausted pool is a compile error)
voices:
  - { id: u1, sampler: auto, polyphony: 1, patterns: { beat: { length: 0.5, drums: { kit: { k: "sample:kick", h: "sample:hat_c", o: "sample:hat_o" }, steps: "k.h.k.o." } } } }
  - { id: u2, sampler: 3, instrument: sample:bell, patterns: { tune: { groove: [ { note: E5, len: 1, level: 0.8, pan: 2 }, { note: G5, len: 2, vol: { from: 10, to: 50 } } ] } } }
```

### Sample definitions (`sampler.defs`)

Each definition takes one source, as in `samples.defs`: `file` (WAV 8/16/24-bit or float32, mono or stereo; raw `.u8`
or `.s16` with `file_rate`), `synth`, or `kit`. The same `--allow-dir` and 16 MiB limits apply.

| Field | Meaning |
| --- | --- |
| `bits` | 8 (default) or 16 |
| `rate` | Hz of the stored PCM. Default: the source rate, clamped to the target's divider range. The divider is `round(6,250,000 / rate - 1 - f*k)`; the stored PCM is resampled to the rate that divider actually plays, so the unpitched sample plays at its recorded pitch |
| `root` | note the sample sounds at its stored rate (`A4`, `C#3`, with optional cents `A4+12c`). Needed for pitched use |
| `gain_db` | gain in dB. Absent: peak-normalise to full scale. Clipping is an error |
| `trim` | `true` removes leading and trailing samples below -60 dBFS; `{ start_ms, end_ms }` cuts explicitly |
| `loop` | `{ start, end }` in source samples (before resampling; mapped to stored samples), end exclusive, or `true` for the whole sample. Repeat A = start bytes, repeat B = end bytes |
| `channels` | `mono` (default: stereo is averaged) or `stereo` (two hardware voices with interleave; source-derived, not verified on hardware; experimental) |
| `dither` | `none` (default for 16-bit) or `tpdf` with a fixed seed (default for 8-bit); output is deterministic |

Conversion: mono mix, DC removal, the existing band-limited `resamplePcm`, gain, quantisation to signed 8-bit or signed
16-bit little-endian, then a tail of 16 zero samples so a finished voice rests at level 0. The converter reuses
`sidwavePcm.ts` (`readPcmFile`, `renderSynth`, `resamplePcm`), so the same input always gives the same bytes.

### Sampler instruments (`sampler.instruments`)

| Field | Meaning |
| --- | --- |
| `sample` | a name in `sampler.defs` |
| `volume` | 0-63, default 32 (unity in the FPGA: `sample * volume / 32`) |
| `pan` | 0 (left) - 15 (right), default 8 (both sides full, source: `sampler_accu.vhd`) |
| `env` | `{ a, d, s, r }`: attack, decay, release in ms, sustain 0-1; rendered as volume writes, one per frame at most, only when the 6-bit value changes. Default: none (constant volume, voice runs to its end) |
| `release` | for looped samples: `stop` (default, the release envelope ends with a stop) or `play_out` (clear only the enable bit at note end so the voice leaves the loop and plays to its length; source-derived) |
| `choke` | group name; a hit of an instrument in the group stops every sounding hit of the group (open and closed hi-hat) |
| `retrigger` | `cut` (default: a new hit of the same instrument on the same score voice reuses its hardware voice) or `overlap` (allocates another hardware voice; the earlier hit rings on) |
| `transpose` | semitones added to every note |

A kit entry or `inst:` value `sample:<x>` names an instrument; when no instrument `<x>` exists, a definition `<x>` is used
with default instrument fields. This keeps `sample:<name>` the meaning it has for digi voices.

### Sampler voices

`{ id: u<n>, sampler: auto | <0-6> | [list], polyphony: <1-7>, instrument: sample:<x>, patterns }`.

- `id` matches `^u[1-9][0-9]*$`, unique; layers refer to it like `d1` or `v1`.
- `sampler: auto` takes hardware voices from the `sampler.voices` pool; a number or list pins this score voice to those
  hardware voices.
- `polyphony` (default 1) is the number of hits of this score voice that may sound at once; a further hit cuts the
  oldest of them.
- Patterns: `drums` (letters to `sample:` instruments) and `groove` (notes, rests, ties). A note repitches through the
  divider: `rate = root_rate * 2^((note - root) / 12)`. A note outside the divider range is an error that names the
  range. A note without `root` on its definition is an error. `drums` hits are unpitched unless the item has `note`.
- Per note: `len` (note length: the release starts at its end; a one-shot without envelope ignores it), `level` (0-1,
  scales the instrument volume, as `level` does for SID voices), `accented` (+25 % volume, capped at 63), `pan`
  (0-15), `vol` (`{ from, to }` ramp over the note length in 6-bit units: fades and swells), `pan` ramp likewise.
- Section layers, sequences, repeats, `songs` and `loop_to` follow `digiTriggers` exactly; transposition of a section
  applies to pitched sampler notes but never to `drums` hits (as for digi voices).
- A hit never sounds across a song boundary or the end of a pass: the compiler stops every hardware voice in the last
  frame before a song starts and at the loop point (SID Noel's rule, enforced rather than checked).

## Data model

- `ParsedSidwave.sampler?: { target, bank, defs: Map<string, SamplerSample>, instruments, voices, steal }`, where
  `SamplerSample = { data: Uint8Array, bits, rate, divider, root?, loop?, stats }`.
- `ParsedSidwave.samplerVoices?: Array<{ id, pool: number[], polyphony, instrument?, patterns }>`. Both fields are absent
  for every document without `sampler:`, so existing code paths see the same objects as today.
- `samplerHits(doc, clock)` (new, in `sidwaveSampler.ts`, built like `digiTriggers`): the timeline resolved to hits
  `{ frame, end, voiceId, instrument, note, level, pan, ramps }` in absolute player calls.
- `allocateSamplerVoices(hits, options)`: assigns hardware voices in time order. Rules: a pinned voice is taken and its
  previous hit is cut; `retrigger: cut` reuses the hardware voice of the previous hit of the same instrument and score
  voice; choke groups stop their members; otherwise the lowest free voice of the pool is taken; when none is free,
  `steal` picks the hit that started first (`oldest`) or has the lowest current volume (`quietest`), or fails (`none`).
  The result is a list of register writes per frame: `{ frame, writes: [offset, value][] }`, with offsets relative to
  `$DF20`. In one frame, stops come first, then volume and pan updates, then starts (as in SID Noel's bridge).
- Register sequences per hit: volume, pan, start address (4 bytes), length (3), divider (2), repeat A/B (3+3, only when
  looping), control last (enable, repeat, 16-bit mode). A non-looping hit writes repeat B = `$FFFFFF` once per voice
  so the "repeat B equals length" pitfall (SMP-019) cannot occur. A stop writes control 0 and volume 0.
- Bank: `buildSamplerBank(doc)` returns `{ base, bytes, entries: { name, offset, address, length, bits, rate, divider, root, loop, sha256 } }`.
  The bank holds every definition in declaration order, each aligned to 256 bytes, so all windows of a score that share
  `sampler.defs` get the same addresses (SID Noel compiles windows independently). `base` is the REU offset; the
  sampler address is `$1000000 + base + offset`. The compiler checks `base + size <= $1000000`.

## Player changes

One new stream command, `SAMPLER` (a free command byte, or an escape byte followed by a sub-command if none is free),
placed in the event stream of the first voice of the first SID with the existing `ORDER` mechanism (`ORDER.sample` + 0.5),
so frame placement is the same machinery the CIA2 digis use. Sub-commands:

| Sub-command | Bytes | Action |
| --- | --- | --- |
| `START v s dh dl` | 5 | X = 32*v; write start (4), length (3), repeat A/B (6, looped samples only) from record s; divider dh, dl; then control from record s |
| `REG o v` | 3 | write v to `$DF20 + o` (volume, pan, stop, enable-only release) |
| `REGS n (o v)*n` | 2+2n | n writes in one command, for frames with several automation writes |

The handler first tests the flag `sampler_present`; when it is 0 it skips the arguments and returns (SID-only fallback).
The sample record table (16 bytes per definition: start 4, length 3, repeat A 3, repeat B 3, control 1, 2 spare) is
emitted only when the score uses the sampler.

Detection (PRG start code, before `init`, at 1 MHz): 256 reads each of `$DF21` and `$DF23` must all be `$10`, and 256
reads each of `$DF20` and `$DF22` must all be `$00` (SMP-012..014). The VIC screen is the program's normal screen. An REU
check (write and read back `$DF02-$DF05`) follows when the bank is embedded. Result in `sampler_present`; `$D020`
is not touched.

Bank loading in the PRG:

- `embed` (default when the bank is at most 40 KB): the PCM follows the player in the PRG; the start code stashes it to
  the REU with REC DMA (`$DF01` = `$90`, split so no transfer crosses a 512 KB boundary, REU-074). The PCM stays in C64 RAM after the copy, which limits
  an embedded bank to the RAM the player leaves free. Works on any device with the REU enabled; the DMA path can be tested in VICE
  (`-reu`), where the sampler itself is absent.
- `uci`: the start code opens the bank file (written next to the PRG as `<name>.ua.bin`) from the current directory of
  the Ultimate file system and runs UCI DOS `LOAD_REU` to `base` (REU-110). Requires `Command Interface` enabled; the
  user copies both files to the same directory. Not verified on hardware (no device access in this work); the code
  checks the UCI status and falls back to SID-only playback on any error.
- `external`: no loading; the program that runs the music (SID Noel, a game) has placed the bank at `base`.

Required device settings (documented, never changed by SIDWave): `Map Ultimate Audio $DF20-DFFF = Enabled`,
`RAM Expansion Unit = Enabled` with a size of at least `base + bank size`, and `Vol Sampler L/R` not `OFF`.

## Cycle cost per frame

Measured on the trace interpreter after implementation and reported in the compile summary next to the existing digi
figures (`samplerWorstCyclesPerCall`). Estimates for the design: `START` about 190 cycles (dispatch 20, flag 6,
voice offset 8, 13-19 table writes at 9 cycles, divider 20); `REG` about 35; `REGS` 25 + 16 per write. A frame that starts
all 7 voices and updates 7 volumes costs about 1,600 cycles, 8 % of a PAL frame at 1 MHz. Without a sampler the handler
costs about 15 cycles per command. The compiler adds the worst frame to its per-call budget check, so an overfull
frame is a compile error with the frame number, as for SID writes. A score without `sampler:` has no extra code and no
extra cycles.

## Trace format

- `traceDocument(doc, { sampler?: "present" | "absent" })`: default `present` when the score uses the sampler. The
  interpreter answers reads of `$DF20-$DFFF` like the hardware (odd `$10`, even `$00`) when present and with `$00`
  when absent, and records writes to `$DF20-$DFFF` in new fields `samplerStarts: Uint32Array` and
  `samplerWrites: Uint32Array` (`(offset from $DF20) << 8 | value`, indexed per call exactly like `starts` / `writes`).
  `writes` keeps only SID writes, so existing consumers (SID Noel's `render_stream.mjs`) see unchanged data. REU
  register writes and UCI traffic are not recorded; the bank load runs in the start code, which the trace does not run.
- CLI `trace` for a score with the sampler: SID rows as today, plus rows with `sid` = `ua`, `address` = offset from
  `$DF20`, `value`, `cycle` = call start cycle + cycle within the call. Output of every other score is unchanged.

## Render mixer

`render` and local `play` render the SID part with libsidplayfp (the score compiled with `sampler: off`, which is
exactly the SID-only fallback program) and add the sampler from the per-frame writes:

1. Voice model from `sampler2.vhd`: on a start, position 0 and the divider are loaded; each sample period
   (divider + 1 + f*k ticks of 6.25 MHz, per `sampler.target`) the next sample is fetched; repeat and length as in the
   source; a finished or stopped voice holds its last sample (zero for SIDWave's zero tail).
2. Mix from `sampler_accu.vhd`, in integers: `scaled = (s16 * vol) >> 5`, pan factors as above, sum with 21-bit
   saturation, output the top 18 bits.
3. Firmware mixer: `Vol Sampler L/R` and `Pan Sampler L/R` with the `volume_ctrl` / `pan_ctrl` tables (defaults 0 dB,
   `Left 3` / `Right 3`); options `--sampler-volume`, `--sampler-pan`.
4. Conversion to the output rate by averaging the zero-order-hold signal over each output sample (deterministic, no
   random dither).
5. Level against the SID (assumption, not measured): full-scale 18-bit sampler output equals full-scale 16-bit output of
   one libsidplayfp SID render. `--sampler-gain <dB>` (default 0) adjusts it. To be calibrated against a C64U UDP audio
   stream capture (MSID-033) from the SID Noel hardware proof; the note will state the measured offset then.
6. Output stays mono (L+R)/2 by default, as today; `--channels 2` writes a stereo WAV (SID centred).

The engine identity in the summary gains `sampler: "sidwave-ua-model-1"`, so a render with the mixer has a different
identity from one without.

## Verify

`verify` of two scores (or a score and a PRG trace) compares the sampler writes per frame exactly: same frames, same
offsets, same values, same order. The report gains `sampler: { identical: boolean, firstDifference?: { frame, offset, reference, candidate } }`;
a difference fails the verdict at every level. A1 (audio) also uses the mixed render when either side uses the sampler.
Two SID files (no sampler possible) report nothing new.

## Target matrix

| Target | Sampler | Behaviour |
| --- | --- | --- |
| PRG | yes | detection, bank load (`embed`, `uci`, `external`), SID-only fallback |
| Game build | yes | same stream command; exports `sw_sampler_detect` (runs the check, sets the flag) and the bank manifest in the contract JSON; bank load is the game's job (`external`), with `embed` offered as a routine `sw_sampler_load` the game may call |
| PSID / RSID | no | compile error: "the Ultimate Audio sampler needs PRG or game output: a SID player cannot load the REU bank or map `$DF20`". `sampler: off` builds the SID-only fallback as PSID |
| `play --target local` | yes | libsidplayfp + sampler mixer |
| `play --target vice` | fallback | VICE has no Ultimate sampler; the PRG plays SID-only; a warning says so |
| `play --target u64` | yes | `runners:run_prg` with `embed`; the settings above must be on (SIDWave does not change them) |
| `render`, `trace`, `verify` | yes | as above |

## Classic digis

CIA2 `$D418` 4-bit volume digis (`samples:`, `digi:` voices) stay unchanged and are documented next to the sampler in
one comparison table (rate, bits, CPU cost, targets, memory). A score may use both. 8-bit techniques on the SID (pulse
width modulation, Mahoney's `$D418` table method) are not part of this work: they need a cycle-exact NMI or a
calibrated per-chip table and are listed as future work.

## Backwards compatibility

- Every existing score parses and compiles to byte-identical PRG, PSID and game output: no new code, table or data is
  emitted unless `sampler:` is present. The compatibility suite (`test/compat`, `sidwaveCompat10`, `sidwaveCompat12`)
  runs unchanged; a new test compiles every example and compat fixture with the new build and compares bytes.
- The schema change is additive: a new top-level property `sampler` and a new voice variant `sampler`.
- API: new optional fields only (`DocTrace.samplerStarts/samplerWrites`, `ParsedSidwave.sampler`, summary fields).

## Tests

Parser (every field, every error), conversion determinism (same bytes twice, golden SHA-256), divider formula per target
against the table in hardware.md, allocation (pool, pinning, stealing, choke, retrigger, polyphony, song boundary),
register sequences, player on the trace interpreter (detection present and absent, fallback skips, cycles), bank layout
stability across windows, mixer against hand-computed values of `sampler_accu.vhd`, trace and verify output, PSID
refusal, byte-identity of all existing fixtures. Each test is checked to fail with the corresponding change reverted.

## Future work

End-of-sample IRQ (not needed: the compiler knows every end frame), sample start offset per note, reverse playback
(not in hardware), streaming samples longer than the REU, runtime selection of the rate formula by model detection
(a C64U build on a U64 MK1 is off by 0.25 tick, 2.1 cents at divider 200; on a U2 or U2+L by 0.5 tick, 4.3 cents), 8-bit SID digi
techniques, render calibration against hardware.
