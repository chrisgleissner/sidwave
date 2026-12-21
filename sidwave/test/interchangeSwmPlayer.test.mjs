// The SID-Wizard exporter and importer against the player of SID-Wizard itself: exporter.asm of a local SID-Wizard checkout is
// assembled with 64tass and plays the exported modules in the 6502 emulator (test/helpers/swmPlayerBuild.mjs).
import test from "#test/runner";
import assert from "#test/assert";
import yaml from "yaml";
import { parseSidwave } from "../src/sidwave.js";
import { exportEvents } from "../src/interchange/events.js";
import { exportSwm } from "../src/interchange/swmExport.js";
import { importSwm } from "../src/interchange/swmImport.js";
import { parseSwm, writeSwm } from "../src/interchange/swm.js";
import { skipUnless } from "./helpers/differentialTools.mjs";
import { haveSwmPlayer, swmPlayerCalls } from "./helpers/swmPlayerBuild.mjs";

const skip = skipUnless("SIDWAVE_SIDWIZARD_DIR", haveSwmPlayer(), "no SID-Wizard sources with exporter.asm, or 64tass is not installed");

const frequency = (registers) => registers[0] | (registers[1] << 8);
const semitones = (a, b) => 12 * Math.log2(b / a);

test("the vibrato of an exported module has the depth and the rate of the score in SID-Wizard's player", { skip }, () => {
  for (const note of ["A1", "C3", "A4", "C6"]) {
    for (const [depth, rate] of [[0.12, 6.27], [0.25, 5], [0.5, 5]]) {
      const doc = parseSidwave(yaml.stringify({
        sidwave: 1.7, title: "Vibrato", tempo: 125.3114, instruments: { lead: { waveform: "sawtooth", adsr: [0, 4, 15, 3], vibrato: { depth, rate, delay: 0 } } },
        voices: [{ id: 1, instrument: "lead", patterns: { a: { length: 4, bars: 1, groove: note } } }], timeline: [{ section: "a", bars: 4, layers: { v1: "a" } }],
      }));
      const bytes = exportSwm(doc).bytes;
      const played = swmPlayerCalls(bytes, 90).slice(12).map(frequency);
      const swing = semitones(Math.min(...played), Math.max(...played)) / 2;
      assert.ok(swing > depth * 0.75 && swing < depth * 1.25, `${note}: the player swings by ${swing.toFixed(3)} semitones, the score by ${depth}`);
      const period = Array.from({ length: 38 }, (_, i) => i + 2).find((p) => played.slice(0, 38).every((v, i) => v === played[i + p]));
      assert.ok(Math.abs(50.1245 / period / rate - 1) < 0.12, `${note}: ${(50.1245 / period).toFixed(2)} Hz instead of ${rate} Hz`);
      const back = Object.values(yaml.parse(importSwm(bytes).yaml).instruments)[0].vibrato;
      assert.ok(Math.abs(back.depth / swing - 1) < 0.12, `${note}: the importer reads ${back.depth}, the player swings by ${swing.toFixed(3)}`);
    }
  }
});

/** The player calls in which the gate of a voice opens. */
const gateRises = (calls, voice) => calls.flatMap((r, i) => ((r[voice * 7 + 4] & 1) && !(i > 0 && calls[i - 1][voice * 7 + 4] & 1) ? [i] : []));

test("tempo changes of an exported module reach every note of SID-Wizard's player within one call", { skip }, () => {
  for (const [first, second] of [[125.3114, 150.3737], [140, 100], [150, 100], [100, 180]]) {
    const doc = parseSidwave(yaml.stringify({
      sidwave: 1.7, title: "Tempo", tempo: first, instruments: { a: { waveform: "sawtooth", adsr: [0, 4, 15, 3] } },
      voices: [{ id: 1, instrument: "a", patterns: { p: { length: 0.25, bars: 1, groove: "C4 ~ E4 ~ G4 ~ C5 ~ C4 ~ E4 ~ G4 ~ C5 ~" } } }, { id: 2, instrument: "a", patterns: { p: { length: 0.5, bars: 1, groove: "C3 ~ G3 ~ C3 ~ G3 ~" } } }],
      timeline: [{ section: "one", bars: 2, layers: { v1: "p", v2: "p" } }, { section: "two", bars: 2, tempo: second, layers: { v1: "p", v2: "p" } }, { section: "three", bars: 2, layers: { v1: "p", v2: "p" } }],
    }));
    const score = exportEvents(doc);
    const calls = swmPlayerCalls(exportSwm(doc).bytes, Math.ceil(score.durationSeconds * score.callRate) + 4);
    for (const voice of [0, 1]) {
      const on = score.voices[voice].notes.map((n) => Math.round(n.on.time * score.callRate));
      const rises = gateRises(calls, voice).slice(0, on.length);
      assert.equal(rises.length, on.length, `${first} to ${second}: notes of voice ${voice + 1}`);
      // The player starts the first note two calls after its init.
      rises.forEach((call, i) => assert.ok(Math.abs(call - 2 - on[i]) <= 1, `${first} to ${second}: note ${i} of voice ${voice + 1} starts at call ${call - 2} instead of ${on[i]}`));
    }
  }
});

test("a track without a voice stays silent in SID-Wizard's player and does not disturb the others", { skip }, () => {
  const doc = parseSidwave(yaml.stringify({
    sidwave: 1.7, title: "One", tempo: 125.3114, instruments: { a: { waveform: "sawtooth", adsr: [0, 4, 15, 3] } },
    voices: [{ id: 1, instrument: "a", patterns: { p: { length: 1, bars: 1, groove: "C4 E4 G4 C5" } } }], timeline: [{ section: "one", bars: 8, layers: { v1: "p" } }],
  }));
  const calls = swmPlayerCalls(exportSwm(doc).bytes, 760);
  assert.deepEqual([1, 2].map((voice) => gateRises(calls, voice).length), [0, 0]);
  // Every note is one beat of 24 calls; its pitch is read in the middle, after the player's first calls of the note.
  const starts = gateRises(calls, 0);
  assert.ok(starts.length >= 31 && starts.slice(1).every((call, i) => call - starts[i] === 24), `notes at ${starts}`);
  const middle = starts.slice(0, 31).map((call) => frequency(calls[call + 10]));
  assert.equal(new Set(middle).size, 4, "only the four pitches of the score");
  assert.ok(middle.every((f, i) => f === middle[i % 4]));
});

test("a module that is written back plays the same register values", { skip }, () => {
  const doc = parseSidwave(yaml.stringify({
    sidwave: 1.7, title: "Back", tempo: 125.3114, instruments: { a: { waveform: "pulse", pulse_width: 0.5, adsr: [0, 4, 15, 3] } },
    voices: [{ id: 1, instrument: "a", patterns: { p: { length: 1, bars: 1, groove: "C4 E4 G4 C5" } } }], timeline: [{ section: "one", bars: 2, layers: { v1: "p" } }],
  }));
  const bytes = exportSwm(doc).bytes;
  assert.deepEqual(swmPlayerCalls(writeSwm(parseSwm(bytes)), 100), swmPlayerCalls(bytes, 100));
});
