// The language version: this release reads 1.7, 1.8 and 1.9. Every retired version, a missing header and the 1.0
// `song` block are rejected with a message that names 1.7 and the last release that reads the retired versions.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  parseSidSource, SIDSOURCE_MAX_SPEED, SIDSOURCE_VERSION, SIDSOURCE_RETIRED_VERSIONS, SIDSOURCE_LAST_RELEASE_FOR_RETIRED, SIDSOURCE_KEYS,
} from "../src/sidsource.js";
import { confinedReadOptions } from "../src/sidSourceOps.js";

const body = "title: T\ntempo: 120\nvoices:\n  - { id: 1, waveform: tri, patterns: { a: { length: 1, groove: [C4, C4, C4, C4] } } }\ntimeline:\n  - { section: s, bars: 1, layers: { v1: a } }\n";
const schema = JSON.parse(fs.readFileSync(new URL("../data/sound/sidsource.schema.json", import.meta.url), "utf8"));

test("the version constants name 1.7, the retired versions 1.0 to 1.6 and release 0.12.1", () => {
  assert.equal(SIDSOURCE_VERSION, "1.7");
  assert.deepEqual([...SIDSOURCE_RETIRED_VERSIONS], ["1.0", "1.1", "1.2", "1.3", "1.4", "1.5", "1.6"]);
  assert.equal(SIDSOURCE_LAST_RELEASE_FOR_RETIRED, "0.12.1");
});

test("sidsource: 1.7, 1.8 and 1.9 parse, as a number and as a string", () => {
  assert.equal(parseSidSource(`sidsource: 1.9\n${body}`).version, "1.9");
  assert.equal(parseSidSource(`sidsource: "1.9"\n${body}`).version, "1.9");
  assert.equal(parseSidSource(`sidsource: 1.8\n${body}`).version, "1.8");
  assert.equal(parseSidSource(`sidsource: "1.8"\n${body}`).version, "1.8");
  assert.equal(parseSidSource(`sidsource: 1.7\n${body}`).version, "1.7");
  assert.equal(parseSidSource(`sidsource: "1.7"\n${body}`).version, "1.7");
});

test("each retired version is rejected with a message that names 1.7 and sidsource 0.12.1", () => {
  for (const version of ["1", "1.0", "1.1", "1.2", "1.3", "1.4", "1.5", "1.6", "\"1.6\""]) {
    assert.throws(() => parseSidSource(`sidsource: ${version}\n${body}`), (err) => {
      assert.match(err.message, /\$\.sidsource/);
      assert.match(err.message, /is retired; this release reads sidsource: 1\.7, 1\.8 and 1\.9/);
      assert.match(err.message, /sidwave@0\.12\.1/);
      return true;
    }, version);
  }
});

test("a 1.2 to 1.6 score is told to change its header; a 1.0 or 1.1 score is told to port by hand", () => {
  assert.throws(() => parseSidSource(`sidsource: 1.4\n${body}`), /compiles to the same output after changing the header to sidsource: 1\.7/);
  assert.throws(() => parseSidSource(`sidsource: 1.1\n${body}`), /timing and parsing rules differ from 1\.7, so port it by hand/);
});

test("a missing header, an unknown version and the 1.0 song block are rejected", () => {
  assert.throws(() => parseSidSource(body), /missing language version; a score starts with sidsource: 1\.9/);
  assert.throws(() => parseSidSource(`sidsource: 2\n${body}`), /unsupported version 2; use 1\.9/);
  assert.throws(() => parseSidSource("song: { title: T, tempo: 120 }\nvoices: []\n"), /'song' block of SIDSource 1\.0 is retired/);
});

test("an imported library must declare sidsource: 1.7 or 1.8", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sidsource-version-"));
  try {
    const library = (version) => `sidsource: ${version}\nlibrary: { name: kit, version: 1.0.0, licence: CC0-1.0, provenance: { author: test, source: original, created: 2026-12-12 } }\ninstruments:\n  k: { waveform: noise, adsr: [0, 4, 0, 0] }\n`;
    const score = `sidsource: 1.7\nimports:\n  - { as: kit, from: ./kit.yaml, version: "^1.0.0" }\n${body.replace("waveform: tri,", "instrument: kit.k,")}`;
    const file = path.join(dir, "score.yaml");
    fs.writeFileSync(file, score);
    fs.writeFileSync(path.join(dir, "kit.yaml"), library("1.7"));
    assert.equal(parseSidSource(score, confinedReadOptions(dir, [], file)).version, "1.7");
    // The version of the score decides which fields it may use, those of its libraries included.
    const newer = library("1.8").replace("waveform: noise,", "waveform: noise, detune: 5,");
    fs.writeFileSync(path.join(dir, "kit.yaml"), newer);
    assert.equal(parseSidSource(score.replace("1.7", "1.8"), confinedReadOptions(dir, [], file)).version, "1.8");
    assert.throws(() => parseSidSource(score, confinedReadOptions(dir, [], file)), /detune.*sidsource: 1\.8/);
    fs.writeFileSync(path.join(dir, "kit.yaml"), library("1.4"));
    assert.throws(() => parseSidSource(score, confinedReadOptions(dir, [], file)), /\$\.sidsource: SIDSource 1\.4 is retired; this release reads sidsource: 1\.7, 1\.8 and 1\.9/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the schema accepts the versions 1.7, 1.8 and 1.9", () => {
  assert.deepEqual(schema.$defs.languageVersion.enum, [1.7, "1.7", 1.8, "1.8", 1.9, "1.9"]);
  // The current key and the former one, at the top level of a score and of a library file.
  for (const properties of [schema.properties, schema.$defs.libraryFile.properties]) {
    for (const key of ["sidsource", "sidwave"]) assert.equal(properties[key].$ref, "#/$defs/languageVersion", key);
  }
});

test("the schema and the parser accept the same keys at the top level, in a voice and in an instrument", () => {
  const sorted = (list) => [...list].sort();
  assert.deepEqual(sorted(Object.keys(schema.properties).filter((key) => key !== "sidwave")), sorted(SIDSOURCE_KEYS.score));
  assert.deepEqual(sorted(Object.keys(schema.properties.voices.items.properties)), sorted(SIDSOURCE_KEYS.voice));
  assert.deepEqual(sorted(Object.keys(schema.$defs.instrument.properties)), sorted(SIDSOURCE_KEYS.instrument));
  assert.equal(schema.$defs.instrument.additionalProperties, false);
});

test("the schema and the parser allow a song the speed of a document, 1 to 8", () => {
  assert.equal(schema.properties.songs.items.properties.speed.maximum, SIDSOURCE_MAX_SPEED);
  assert.equal(schema.properties.speed.maximum, SIDSOURCE_MAX_SPEED);
  const songs = (speed) => `sidsource: 1.7\n${body.replace(/timeline:[\s\S]*$/, "")}songs:\n  - { name: s, speed: ${speed}, timeline: [{ bars: 1, layers: { v1: a } }] }\n`;
  assert.equal(parseSidSource(songs(SIDSOURCE_MAX_SPEED)).songs[0].speed, SIDSOURCE_MAX_SPEED);
  assert.throws(() => parseSidSource(songs(SIDSOURCE_MAX_SPEED + 1)), /speed/);
});

test("the schema and the parser accept a sampler root and zone bounds as a note name or a MIDI note", () => {
  for (const type of [schema.$defs.samplerDefinition.properties.root.type, schema.$defs.samplerInstrument.properties.zones.items.properties.lo.type, schema.$defs.samplerInstrument.properties.zones.items.properties.hi.type]) {
    assert.deepEqual(type, ["string", "integer"]);
  }
  const file = new URL("../examples/sampler/bells_and_drums.yaml", import.meta.url).pathname;
  const named = fs.readFileSync(file, "utf8");
  const numbered = named.replace("root: A5 }", "root: 81 }"); // A5 is MIDI note 81
  assert.notEqual(numbered, named);
  const read = (text) => parseSidSource(text, confinedReadOptions(path.dirname(file), [], file));
  assert.deepEqual(read(numbered).sampler, read(named).sampler);
});
