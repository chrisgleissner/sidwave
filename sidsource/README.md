# sidsource

[![npm](https://img.shields.io/npm/v/sidsource)](https://www.npmjs.com/package/sidsource)

Write Commodore 64 SID music as text, for one SID or up to ten, and compile it to a C64 program or a SID file.

SIDSource was called SIDWave up to version 0.17.0. Scores of language 1.7 and 1.8 that begin with `sidwave:` can still be read.

![Three oscilloscope traces, one for each SID voice, above the notes each voice is playing](https://raw.githubusercontent.com/chrisgleissner/sidsource/main/doc/media/sidsource.gif)

## Start here

| Open | What you get |
|---|---|
| **[Listen](https://chrisgleissner.github.io/sidsource/#songs)** | Example songs, played in your browser, and how they are written. |
| **[Your first tune](https://chrisgleissner.github.io/sidsource/#first-tune)** | An interactive five-minute lesson. |
| **[User's Guide](https://chrisgleissner.github.io/sidsource/guide/)** | The full tutorial, also [as PDF](https://chrisgleissner.github.io/sidsource/guide/sidsource-users-guide.pdf). |

## Language specification

The rules of the SIDSource 1.9 score format, in two lengths:

| Version | What it covers |
|---|---|
| 📄 **[Summary, one page](data/sound/sidsource-quick.md)** | Notes, patterns, instruments and the main rules. Start here when you write a tune. |
| 📚 **[Full reference](data/sound/sidsource.md)** | Every field, limit, default and error. |

## What a tune looks like

```yaml
sidsource: 1.9
title: A melody
tempo: 107.41
voices:
  - id: 1
    waveform: pulse
    pulse_width: 0.4
    adsr: [1, 6, 9, 6]   # attack, decay, sustain, release
    patterns:
      tune:
        length: 1        # one beat for each entry
        bars: 4
        groove: "A4 C5 E5 ~ | D5 C5 B4 ~ | C5 A4 G4 A4 | E4 ~ ~ -"
timeline:
  - { section: Tune, bars: 4, layers: { v1: tune } }
```

`~` holds a note, `-` is a rest, `|` ends a bar.

## Install and first tune

Without Node.js, use a [standalone archive](doc/standalone.md) (not published yet). The npm package requires Node.js 22.12 or later. On Linux, if you have no audio player, install `aplay` (the `alsa-utils` package).

<!-- first-path -->
```sh
npm install sidsource
npx sidsource examples chiptune_drive -o .
npx sidsource play chiptune_drive.yaml
```
<!-- /first-path -->

Compose while it plays. When you save the score, you hear the change within a fraction of a second, at the same bar
and beat. On macOS and Windows, click "Start the sound" on the page that opens. Press Ctrl-C to stop.

<!-- first-path -->
```sh
npx sidsource live chiptune_drive.yaml
```
<!-- /first-path -->

Make `chiptune_drive.prg` for a C64 or VICE.

<!-- first-path -->
```sh
npx sidsource compile chiptune_drive.yaml
```
<!-- /first-path -->

SIDSource installs its emulator, `libsidplayfp-wasm`, with the package.

## Use it as a library

```ts
import { readFileSync, writeFileSync } from "node:fs";
import { parseSidSource, compileSidSourceToPrg, compileSidSourceToSid } from "sidsource";

const doc = parseSidSource(readFileSync("song.sidsource.yaml", "utf8")); // throws SidSourceValidationError
const result = compileSidSourceToPrg(doc);
const { sid } = compileSidSourceToSid(doc, result.prg);

writeFileSync("song.prg", result.prg);
writeFileSync("song.sid", sid);
```

The public API is not final. Names may change before 1.0.

## Documentation

- [JSON schema](data/sound/sidsource.schema.json): completion and error marks in your editor.
- [Tutorial](doc/tutorial.md): eight lessons and the bundled examples.
- [Command line](doc/command-line.md): every command, exit codes, playing.
- [Game player](doc/game.md): call contract, songs and sound effects.
- [Library](doc/library.md): formatting, transforming, retargeting, emulation and verification.
- [Authoring commands](doc/authoring.md): format, diff, merge and assembler includes. [Tracker diff and build checks](doc/tracker-diff-and-check.md) covers comparing tracker files and enforcing byte or cycle limits.
- [Conversion](doc/interchange.md): MIDI, MusicXML and tracker formats. [Supported trackers](doc/interchange.md#supported-trackers) shows which trackers can be read and written.
- [Analysis](doc/analysis.md) and [preservation bundles](doc/preservation.md).
- [HVSC tools](doc/hvsc.md): SID headers, song lengths and STIL.
- [Players in HVSC](doc/hvsc-players.md): which editors made the songs, in percent.
- [Ultimate Audio sampler](doc/ultimate-sampler.md) and [performance](doc/performance.md).

## Limits

- Before 1.0.0, a minor release may break things.
- Converting and reconstructing lose detail. See [all limitations](doc/limitations.md).
- Node.js 22.12 or later, or Bun 1.4.5 or later. Not for browsers.

## Licence

GPL-2.0-or-later with the [SIDSource Player Exception](LICENSE-EXCEPTION.md). Read the [licensing notes](doc/licensing.md) before you release a tune or a game.
