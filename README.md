<div align="center">

<img src="doc/media/logo.png" alt="SIDSource logo" width="300" height="200">

# SIDSource

**Write music for the Commodore 64 as plain text.**

Type the notes, hear them on your computer, play the tune on a real C64.

[![CI](https://img.shields.io/github/actions/workflow/status/chrisgleissner/sidsource/ci.yaml?branch=main&logo=github&label=CI&labelColor=203A50)](https://github.com/chrisgleissner/sidsource/actions/workflows/ci.yaml) [![npm](https://img.shields.io/npm/v/sidsource?label=sidsource&labelColor=203A50&color=086C98)](https://www.npmjs.com/package/sidsource) ![Licence: GPL-2.0-or-later with the SIDSource Player Exception](https://img.shields.io/badge/licence-GPL--2.0%2B%20with%20Player%20Exception-086C98.svg?labelColor=203A50) [![Platform](https://img.shields.io/badge/platform-Linux%20%7C%20macOS%20%7C%20Windows-086C98?labelColor=203A50)](https://github.com/chrisgleissner/sidsource/releases/latest)

<a href="https://chrisgleissner.github.io/sidsource/#songs"><img src="doc/media/sidsource.gif" alt="Three oscilloscope traces, one for each SID voice, above the notes each voice is playing" width="640"></a>

<p><img src="doc/media/mark.svg" alt="Three coloured bars" width="14" height="14"> Three SID voices. The animation is silent. Choose <strong>Listen</strong> below to hear the music.</p>

<table align="center">
<tr>
<td align="center" valign="top" width="213">
<h3>🎧 <a href="https://chrisgleissner.github.io/sidsource/#songs">Listen</a></h3>
Songs and scores.
</td>
<td align="center" valign="top" width="213">
<h3>🎹 <a href="https://chrisgleissner.github.io/sidsource/#first-tune">Make a tune</a></h3>
In five minutes.
</td>
<td align="center" valign="top" width="213">
<h3>📖 <a href="https://chrisgleissner.github.io/sidsource/guide/">Learn</a></h3>
The full guide (<a href="https://chrisgleissner.github.io/sidsource/guide/sidsource-users-guide.pdf">PDF</a>).
</td>
</tr>
</table>

<sub>No C64 and no installation needed for these. SIDSource was called SIDWave up to version 0.17.0, and existing scores still work.</sub>

</div>

## A tune is just text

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

Read the `groove` line like a lead sheet: note names play, `~` holds, `-` rests and `|` ends a bar.

## What you can do

<table>
<tr>
<td width="33%" valign="top"><b>🎼 Easy to start</b><br>A melody is a line of note names. You do not need to be a programmer.</td>
<td width="33%" valign="top"><b>🎛️ Shape the SID sound</b><br>Waveforms, envelopes, pulse width, filter, arpeggios, drums and samples.</td>
<td width="33%" valign="top"><b>🔁 Edit while it plays</b><br>Save the score and hear the change at the same bar and beat.</td>
</tr>
<tr>
<td width="33%" valign="top"><b>🎚️ Room to grow</b><br>From 3 voices on one SID to 30 voices on ten.</td>
<td width="33%" valign="top"><b>📥 Bring your work</b><br>Import MIDI, MusicXML, GoatTracker, SID-Wizard, CheeseCutter and SID Factory II. Known losses are listed.</td>
<td width="33%" valign="top"><b>🕹️ Use it in games</b><br>Add music and sound effects to your own game, and release it under any terms.</td>
</tr>
</table>

## Supported trackers

Read and write songs of **GoatTracker 2**, **SID-Wizard**, **SID Factory II**, **CheeseCutter 2** and **Furnace**. Read GoatTracker 1 songs and JCH editor images. The first three made 74 % of the HVSC tunes of the 2020s. [Versions, packed tunes and limits](sidsource/doc/interchange.md#supported-trackers).

## Play it on your computer

Open a terminal. You need [Node.js](https://nodejs.org/) 22.12 or later. On Linux, if you have no audio player, install `aplay` (the `alsa-utils` package).

**1. Play an example**

<!-- first-path -->
```sh
npm install sidsource
npx sidsource examples chiptune_drive -o .
npx sidsource play chiptune_drive.yaml
```
<!-- /first-path -->

**2. Compose while it plays.** Edit the file and save. On macOS and Windows, click "Start the sound" on the page that opens. Press Ctrl-C to stop.

<!-- first-path -->
```sh
npx sidsource live chiptune_drive.yaml
```
<!-- /first-path -->

**3. Make a program for the C64 or VICE**

<!-- first-path -->
```sh
npx sidsource compile chiptune_drive.yaml
```
<!-- /first-path -->

## Language specification

The score format, version 1.9, is documented in two lengths:

| | Version | What it covers |
|---|---|---|
| 📄 | **[Summary, one page](sidsource/data/sound/sidsource-quick.md)** | Notes, patterns, instruments and the main rules. Start here. |
| 📚 | **[Full reference](sidsource/data/sound/sidsource.md)** | Every field, limit, default and error. |

<details>
<summary><b>Check your score as you type</b></summary>

Your editor can use the [JSON schema](sidsource/data/sound/sidsource.schema.json). For VS Code with the YAML extension, add this to your settings:

```json
"yaml.schemas": {
  "https://raw.githubusercontent.com/chrisgleissner/sidsource/main/sidsource/data/sound/sidsource.schema.json": "*.sidsource.yaml"
}
```

</details>

## Go deeper

| Read | About |
|---|---|
| [Eight lessons](sidsource/doc/tutorial.md) | A score built step by step. |
| [Command line](sidsource/doc/command-line.md) | Every command. |
| [Games](sidsource/doc/game.md) | Music and sound effects in your own program. |
| [Import and export](sidsource/doc/interchange.md) | MIDI, MusicXML and tracker formats. |
| [Analysis](sidsource/doc/analysis.md) | Examine and reconstruct SID files. |
| [TypeScript library](sidsource/doc/library.md) | Use the compiler from your code. |
| [Decisions](doc/adr/README.md) | What SIDSource is, and the rules for every extension. |
| [Limitations](sidsource/doc/limitations.md) | What is not supported yet. Before 1.0.0, a minor release may break things. |

## Related projects

- [C64 Bridge](https://github.com/chrisgleissner/c64bridge) plays SIDSource scores on an emulator or a real C64.
- [SIDFlow](https://github.com/chrisgleissner/sidflow) streams similar SID tunes from a collection, following what you like.

## Questions and ideas

Tell me what you are composing, what is missing or what broke: [report a problem or request a feature](https://github.com/chrisgleissner/sidsource/issues/new/choose). To work on SIDSource itself, see [development](doc/development.md).

## Acknowledgements

SIDSource is built with [libsidplayfp](https://github.com/libsidplayfp/libsidplayfp) (Simon White, Antti Lankila, Leandro Nini) and its reSIDfp and SIDLite engines, [reSID](https://github.com/libsidplayfp/resid) (Dag Lem) and [yaml](https://github.com/eemeli/yaml).

## Licence

`sidsource` is GPL-2.0-or-later with the [SIDSource Player Exception](sidsource/LICENSE-EXCEPTION.md): you may release compiled tunes and games under any terms. See the [licensing notes](sidsource/doc/licensing.md) and [all licences](LICENSES.md).
