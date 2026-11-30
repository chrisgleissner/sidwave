import test from "#test/runner";
import assert from "#test/assert";
import { writeMidi } from "midi-file";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveToPrg } from "../src/sidwaveCompiler.js";
import { exportEvents } from "../src/interchange/events.js";
import { importMidi } from "../src/interchange/midiImport.js";
import { convert } from "../src/interchange/convert.js";
import { runCli } from "../src/cli.js";
import { readExampleScore } from "../src/sidwaveOps.js";

// Multi-SID import and drum voices of the MIDI importer.

const smfTrack = (events) => {
  let t = 0;
  return [...events].sort((a, b) => a[0] - b[0]).map(([tick, e]) => { const deltaTime = tick - t; t = tick; return { deltaTime, ...e }; });
};
const smfNote = (start, end, noteNumber, channel, velocity = 90) => [
  [start, { type: "noteOn", channel, noteNumber, velocity }], [end, { type: "noteOff", channel, noteNumber, velocity: 0 }]];
const smfBytes = (tracks) => Uint8Array.from(writeMidi({ header: { format: 1, numTracks: tracks.length, ticksPerBeat: 480 }, tracks: tracks.map(smfTrack) }));
/** A conductor track, `melodic` parts of four quarter notes each (channels 0..), and a drum track from `[tick, key]` hits. */
const withDrums = (melodic, hits) => smfBytes([
  [[0, { type: "setTempo", microsecondsPerBeat: 500000 }]],
  ...Array.from({ length: melodic }, (_, c) => [0, 1, 2, 3].flatMap((i) => smfNote(i * 480, i * 480 + 440, 60 - c * 5 + i, c, 100))),
  hits.flatMap(([tick, key]) => smfNote(tick, tick + 100, key, 9)),
]);
const drumVoices = (yamlText) => exportEvents(parseSidwave(yamlText)).voices.filter((v) => v.kind === "drums");
const fixture = (name) => new URL(`./fixtures/convert/${name}`, import.meta.url);

test("kick and hat in the same cell both survive on two drum voices when a voice is free", () => {
  const result = importMidi(withDrums(1, [[0, 36], [0, 42], [480, 38], [960, 36], [960, 42], [1440, 38], [1440, 46]]));
  assert.deepEqual(result.report.voices.map((v) => v.role), ["melodic", "drums", "drums"]);
  assert.deepEqual(result.report.voices.slice(1).map((v) => v.drumGroup), ["body", "top"]);
  assert.deepEqual(result.report.voices.slice(1).map((v) => v.droppedHits), [0, 0]);
  assert.ok(!result.report.losses.some((l) => /hits dropped/.test(l)));
  const [body, top] = drumVoices(result.yaml);
  assert.deepEqual(body.notes.map((n) => n.on.tick), [0, 480, 960, 1440]);
  assert.deepEqual(top.notes.map((n) => n.on.tick), [0, 960, 1440]);
  assert.ok(result.yaml.includes("name: Hats"));
  compileSidwaveToPrg(parseSidwave(result.yaml));
});

test("a drum part without overlapping groups keeps one drum voice", () => {
  const result = importMidi(withDrums(1, [[0, 36], [480, 42], [960, 38], [1440, 42]]));
  assert.deepEqual(result.report.voices.map((v) => v.role), ["melodic", "drums"]);
  assert.equal(result.report.voices[1].drumGroup, "all");
});

test("without a free voice the higher priority hit plays and the loss names --sids", () => {
  const hits = [[0, 36], [0, 42], [480, 38], [960, 36]];
  const one = importMidi(withDrums(3, hits));
  assert.equal(one.report.voices.length, 3);
  assert.equal(one.report.voices[2].droppedHits, 1);
  assert.ok(one.report.losses.some((l) => /1 hits dropped because a hit of higher priority.*\(--sids 2\)/.test(l)), one.report.losses.join("\n"));
  const two = importMidi(withDrums(3, hits), { sids: 2 });
  assert.equal(two.report.voices.length, 5);
  assert.equal(two.report.voices.reduce((n, v) => n + (v.droppedHits ?? 0), 0), 0);
  assert.deepEqual(parseSidwave(two.yaml).sids.map((s) => s.address), [0xd400, 0xd420]);
  const capped = importMidi(withDrums(3, hits), { sids: 2, voices: 4 });
  assert.equal(capped.report.voices.length, 4);
  assert.ok(capped.report.losses.some((l) => /hits dropped because/.test(l) && /spare voice/.test(l) && !/--sids/.test(l)));
});

test("hits that sound together on one drum voice lose by priority; unknown keys are counted once", () => {
  const hits = [[0, 36], [0, 38], [480, 0], [480, 42], [480, 36], [960, 49], [960, 42]];
  const result = importMidi(withDrums(1, hits), { sids: 2 });
  assert.deepEqual(result.report.voices.map((v) => v.drumGroup).slice(1), ["body", "top"]);
  assert.deepEqual(result.report.voices.slice(1).map((v) => v.droppedHits), [2, 1]);
  const text = result.report.losses.join("\n");
  assert.match(text, /1 hits dropped because their percussion key has no kit instrument/);
  assert.match(text, /2 hits dropped because a hit of higher priority/);
  assert.doesNotMatch(text, /--sids/);
});

test("drums can be disabled", () => {
  const bytes = smfBytes([
    [[0, { type: "setTempo", microsecondsPerBeat: 500000 }]],
    [0, 1, 2, 3].flatMap((i) => smfNote(i * 480, i * 480 + 440, 60 + i, 0, 100)),
    [0, 480].flatMap((t) => smfNote(t, t + 100, 36, 9)),
  ]);
  const off = importMidi(bytes, { drums: false });
  assert.deepEqual(off.report.voices.map((v) => v.role), ["melodic"]);
  assert.ok(off.report.droppedParts.some((d) => d.reason === "drums disabled"));
});

test("--sids and --voices are validated, and voices fill SIDs three at a time", () => {
  const bytes = withDrums(5, [[0, 36]]);
  assert.throws(() => importMidi(bytes, { sids: 0 }), RangeError);
  assert.throws(() => importMidi(bytes, { sids: 11 }), RangeError);
  assert.throws(() => importMidi(bytes, { sids: 1.5 }), RangeError);
  assert.throws(() => importMidi(bytes, { voices: 4 }), /voices must be 1, 2 or 3 \(one SID\)/);
  assert.throws(() => importMidi(bytes, { sids: 2, voices: 7 }), /voices must be from 1 to 6 \(2 SIDs\)/);
  const two = importMidi(bytes, { sids: 2 });
  assert.equal(two.report.voices.length, 6);
  assert.deepEqual(parseSidwave(two.yaml).sids.map((s) => s.id), ["sid1", "sid2"]);
  const three = importMidi(withDrums(8, []), { sids: 3 });
  assert.deepEqual(parseSidwave(three.yaml).sids.map((s) => s.address), [0xd400, 0xd420, 0xd440]);
  assert.ok(!importMidi(bytes).yaml.includes("sids:"));
});

test("harbour_lights.mid: a kick and a crash on one beat were a dropped hit; on two SIDs both play", () => {
  const bytes = fs.readFileSync(fixture("harbour_lights.mid"));
  const one = importMidi(bytes);
  assert.equal(one.report.voices.at(-1).droppedHits, 1);
  assert.ok(one.report.losses.some((l) => /1 hits dropped because a hit of higher priority.*--sids 2/.test(l)));
  const two = importMidi(bytes, { sids: 2 });
  assert.deepEqual(two.report.voices.map((v) => v.role), ["melodic", "melodic", "drums", "drums"]);
  assert.ok(two.report.voices.every((v) => !v.droppedHits));
  assert.ok(!two.report.losses.some((l) => /hits dropped/.test(l)));
  const [body, top] = drumVoices(two.yaml);
  assert.ok(body.notes.some((n) => top.notes.some((m) => m.on.tick === n.on.tick)), "a kick and a crash start on the same tick");
  assert.equal(body.notes.length + top.notes.length, 76 + 46);
  compileSidwaveToPrg(parseSidwave(two.yaml));
});

test("title-fanfare.mid with --sids 2 keeps every note (F1 at least 0.95 against the MIDI notes)", async () => {
  const bytes = fs.readFileSync(fixture("title-fanfare.mid"));
  const one = await convert(bytes, { inputName: "title-fanfare.mid", to: "sidwave", verify: true });
  const two = await convert(bytes, { inputName: "title-fanfare.mid", to: "sidwave", verify: true, sids: 2 });
  assert.ok(two.metrics.sourceVsOutput.noteF1 >= 0.95, JSON.stringify(two.metrics.sourceVsOutput));
  assert.equal(two.metrics.sourceVsOutput.recall, 1);
  assert.ok(one.metrics.sourceVsOutput.noteF1 < two.metrics.sourceVsOutput.noteF1);
  assert.equal(parseSidwave(Buffer.from(two.output).toString("utf8")).sids.length, 2);
});

test("--sids on the command line: convert and import accept it for MIDI, other inputs refuse it", async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sidwave-midi-sids-")));
  try {
    const run = async (...args) => {
      const out = [], err = [];
      const code = await runCli(args, { cwd: dir, out: (t) => out.push(t), err: (t) => err.push(t), outBytes: () => {} });
      return { code, out: out.join(""), err: err.join("") };
    };
    fs.copyFileSync(fixture("title-fanfare.mid"), path.join(dir, "fanfare.mid"));
    const converted = await run("convert", "fanfare.mid", "out.yaml", "--sids", "2");
    assert.equal(converted.code, 0, converted.err);
    assert.equal(parseSidwave(fs.readFileSync(path.join(dir, "out.yaml"), "utf8")).sids.length, 2);
    const imported = await run("import", "fanfare.mid", "-o", "imp.yaml", "--sids", "2");
    assert.equal(imported.code, 0, imported.err);
    assert.equal(parseSidwave(fs.readFileSync(path.join(dir, "imp.yaml"), "utf8")).sids.length, 2);
    assert.equal((await run("convert", "fanfare.mid", "x.yaml", "--sids", "11")).code, 2);
    const tooMany = await run("convert", "fanfare.mid", "x.yaml", "--sids", "2", "--voices", "7");
    assert.notEqual(tooMany.code, 0);
    assert.match(tooMany.err, /voices must be from 1 to 6/);
    fs.writeFileSync(path.join(dir, "score.yaml"), readExampleScore("fuer_elise"));
    const refused = await run("convert", "score.yaml", "x.mid", "--sids", "2");
    assert.equal(refused.code, 2);
    assert.match(refused.err, /--sids is supported only for MOD, MIDI and MusicXML input/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
