// The language version: this release reads `sidwave: 1.7` and `sidwave: 1.8`. Every retired version, a missing header and the 1.0
// `song` block are rejected with a message that names 1.7 and the last release that reads the retired versions.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  parseSidwave, SIDWAVE_MAX_SPEED, SIDWAVE_VERSION, SIDWAVE_RETIRED_VERSIONS, SIDWAVE_LAST_RELEASE_FOR_RETIRED, SIDWAVE_KEYS,
} from "../src/sidwave.js";
import { confinedReadOptions } from "../src/sidwaveOps.js";

const body = "title: T\ntempo: 120\nvoices:\n  - { id: 1, waveform: tri, patterns: { a: { length: 1, groove: [C4, C4, C4, C4] } } }\ntimeline:\n  - { section: s, bars: 1, layers: { v1: a } }\n";
const schema = JSON.parse(fs.readFileSync(new URL("../data/sound/sidwave.schema.json", import.meta.url), "utf8"));

test("the version constants name 1.7, the retired versions 1.0 to 1.6 and release 0.12.1", () => {
  assert.equal(SIDWAVE_VERSION, "1.7");
  assert.deepEqual([...SIDWAVE_RETIRED_VERSIONS], ["1.0", "1.1", "1.2", "1.3", "1.4", "1.5", "1.6"]);
  assert.equal(SIDWAVE_LAST_RELEASE_FOR_RETIRED, "0.12.1");
});

test("sidwave: 1.7 and 1.8 parse, as a number and as a string", () => {
  assert.equal(parseSidwave(`sidwave: 1.8\n${body}`).version, "1.8");
  assert.equal(parseSidwave(`sidwave: "1.8"\n${body}`).version, "1.8");
  assert.equal(parseSidwave(`sidwave: 1.7\n${body}`).version, "1.7");
  assert.equal(parseSidwave(`sidwave: "1.7"\n${body}`).version, "1.7");
});

test("each retired version is rejected with a message that names 1.7 and sidwave 0.12.1", () => {
  for (const version of ["1", "1.0", "1.1", "1.2", "1.3", "1.4", "1.5", "1.6", "\"1.6\""]) {
    assert.throws(() => parseSidwave(`sidwave: ${version}\n${body}`), (err) => {
      assert.match(err.message, /\$\.sidwave/);
      assert.match(err.message, /is retired; this release reads sidwave: 1\.7 and 1\.8/);
      assert.match(err.message, /sidwave 0\.12\.1 from npm/);
      return true;
    }, version);
  }
});

test("a 1.2 to 1.6 score is told to change its header; a 1.0 or 1.1 score is told to port by hand", () => {
  assert.throws(() => parseSidwave(`sidwave: 1.4\n${body}`), /compiles to the same output after changing the header to sidwave: 1\.7/);
  assert.throws(() => parseSidwave(`sidwave: 1.1\n${body}`), /timing and parsing rules differ from 1\.7, so port it by hand/);
});

test("a missing header, an unknown version and the 1.0 song block are rejected", () => {
  assert.throws(() => parseSidwave(body), /missing language version; a score starts with sidwave: 1\.8/);
  assert.throws(() => parseSidwave(`sidwave: 1.9\n${body}`), /unsupported version 1\.9; use 1\.8/);
  assert.throws(() => parseSidwave(`sidwave: 2\n${body}`), /unsupported version 2; use 1\.8/);
  assert.throws(() => parseSidwave("song: { title: T, tempo: 120 }\nvoices: []\n"), /'song' block of SIDWave 1\.0 is retired/);
});

test("an imported library must declare sidwave: 1.7 or 1.8", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sidwave-version-"));
  try {
    const library = (version) => `sidwave: ${version}\nlibrary: { name: kit, version: 1.0.0, licence: CC0-1.0, provenance: { author: test, source: original, created: 2026-12-12 } }\ninstruments:\n  k: { waveform: noise, adsr: [0, 4, 0, 0] }\n`;
    const score = `sidwave: 1.7\nimports:\n  - { as: kit, from: ./kit.yaml, version: "^1.0.0" }\n${body.replace("waveform: tri,", "instrument: kit.k,")}`;
    const file = path.join(dir, "score.yaml");
    fs.writeFileSync(file, score);
    fs.writeFileSync(path.join(dir, "kit.yaml"), library("1.7"));
    assert.equal(parseSidwave(score, confinedReadOptions(dir, [], file)).version, "1.7");
    // The version of the score decides which fields it may use, those of its libraries included.
    const newer = library("1.8").replace("waveform: noise,", "waveform: noise, detune: 5,");
    fs.writeFileSync(path.join(dir, "kit.yaml"), newer);
    assert.equal(parseSidwave(score.replace("1.7", "1.8"), confinedReadOptions(dir, [], file)).version, "1.8");
    assert.throws(() => parseSidwave(score, confinedReadOptions(dir, [], file)), /detune.*sidwave: 1\.8/);
    fs.writeFileSync(path.join(dir, "kit.yaml"), library("1.4"));
    assert.throws(() => parseSidwave(score, confinedReadOptions(dir, [], file)), /\$\.sidwave: SIDWave 1\.4 is retired; this release reads sidwave: 1\.7 and 1\.8/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the schema accepts the versions 1.7 and 1.8", () => {
  assert.deepEqual(schema.properties.sidwave.enum, [1.7, "1.7", 1.8, "1.8"]);
  assert.deepEqual(schema.$defs.libraryFile.properties.sidwave.enum, [1.7, "1.7", 1.8, "1.8"]);
});

test("the schema and the parser accept the same keys at the top level, in a voice and in an instrument", () => {
  const sorted = (list) => [...list].sort();
  assert.deepEqual(sorted(Object.keys(schema.properties)), sorted(SIDWAVE_KEYS.score));
  assert.deepEqual(sorted(Object.keys(schema.properties.voices.items.properties)), sorted(SIDWAVE_KEYS.voice));
  assert.deepEqual(sorted(Object.keys(schema.$defs.instrument.properties)), sorted(SIDWAVE_KEYS.instrument));
  assert.equal(schema.$defs.instrument.additionalProperties, false);
});

test("the schema and the parser allow a song the speed of a document, 1 to 8", () => {
  assert.equal(schema.properties.songs.items.properties.speed.maximum, SIDWAVE_MAX_SPEED);
  assert.equal(schema.properties.speed.maximum, SIDWAVE_MAX_SPEED);
  const songs = (speed) => `sidwave: 1.7\n${body.replace(/timeline:[\s\S]*$/, "")}songs:\n  - { name: s, speed: ${speed}, timeline: [{ bars: 1, layers: { v1: a } }] }\n`;
  assert.equal(parseSidwave(songs(SIDWAVE_MAX_SPEED)).songs[0].speed, SIDWAVE_MAX_SPEED);
  assert.throws(() => parseSidwave(songs(SIDWAVE_MAX_SPEED + 1)), /speed/);
});

test("the schema and the parser accept a sampler root and zone bounds as a note name or a MIDI note", () => {
  for (const type of [schema.$defs.samplerDefinition.properties.root.type, schema.$defs.samplerInstrument.properties.zones.items.properties.lo.type, schema.$defs.samplerInstrument.properties.zones.items.properties.hi.type]) {
    assert.deepEqual(type, ["string", "integer"]);
  }
  const file = new URL("../examples/sampler/bells_and_drums.yaml", import.meta.url).pathname;
  const named = fs.readFileSync(file, "utf8");
  const numbered = named.replace("root: A5 }", "root: 81 }"); // A5 is MIDI note 81
  assert.notEqual(numbered, named);
  const read = (text) => parseSidwave(text, confinedReadOptions(path.dirname(file), [], file));
  assert.deepEqual(read(numbered).sampler, read(named).sampler);
});
