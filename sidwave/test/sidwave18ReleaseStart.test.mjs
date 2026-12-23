// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// SIDWave 1.8 `release_start`: whether the release of a note begins with the gate or 33 ms later.
import YAML from "yaml";
import test from "#test/runner";
import assert from "#test/assert";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { envelopeStarts } from "../src/replica/attacks.js";
import { judgeReplica } from "../src/replica/replica.js";
import { reconstructSid } from "../src/reconstruct/reconstruct.js";
import { sharedEngine } from "./helpers/reconstructRoundTrip.mjs";

const bytesOf = (doc) => new Uint8Array(compileSidwaveBytes(parseSidwave(typeof doc === "string" ? doc : YAML.stringify(doc)), { format: "sid", loop: true }).bytes);
const score = (fields, { player = {}, version = "1.8", groove = "C4 . E4 . . G4 . . . C5 . E5 . . .", others = {} } = {}) => ({
  sidwave: version, tempo: 133, ...(version === "1.8" ? { call_rate: 50, player } : {}),
  instruments: { a: { waveform: "pulse", adsr: [1, 8, 10, 4], ...fields }, ...others },
  voices: [1, 2, 3].map((id) => ({ id, instrument: "a", patterns: { p: { length: 0.5, groove } } })), timeline: [{ bars: 4, layers: { v1: "p", v2: "p", v3: "p" } }],
});
const releases = async (sid, seconds = 8) => envelopeStarts(await sharedEngine().trace({ sid, seconds, clock: "PAL" })).releases;
const lateOnes = (list) => list.filter(({ late }) => late).length;

const wavetable = [{ wave: "pulse", calls: 1 }, { wave: "saw", calls: 7 }, { wave: "pulse", gate: false, calls: 2 }];
for (const [name, player] of [["the plain player", {}], ["steady writes", { steady_writes: true }]]) for (const [ending, fields] of [["a hard restart", {}], ["the gate", { hard_restart: { frames: 0 } }], ["the wavetable", { wavetable }]]) {
  test(`release_start decides when notes end by ${ending} with ${name}`, async () => {
    const [free, late, atOnce] = [await releases(bytesOf(score(fields, { player }))), await releases(bytesOf(score({ ...fields, release_start: "late" }, { player }))), await releases(bytesOf(score({ ...fields, release_start: "at_once" }, { player })))];
    assert.ok(free.length > 25 && lateOnes(free) > 0 && lateOnes(free) < free.length, `${lateOnes(free)} of ${free.length} late without the field`);
    assert.ok(late.length > 25 && lateOnes(late) === late.length, `${lateOnes(late)} of ${late.length} late`);
    assert.ok(atOnce.length > 25 && lateOnes(atOnce) === 0, `${lateOnes(atOnce)} of ${atOnce.length} late`);
  });
}

test("release_start leaves notes alone where it cannot work", () => {
  const same = (fields) => assert.deepEqual(bytesOf(score({ ...fields })).length, bytesOf(score({ ...fields, release_start: undefined })).length);
  // The decay is as fast as the release, the sustain is not reached, or the release is too slow to be made late.
  for (const fields of [{ adsr: [1, 4, 10, 4], release_start: "at_once" }, { adsr: [12, 12, 10, 4], release_start: "at_once" }, { adsr: [1, 8, 10, 11], release_start: "late", hard_restart: { frames: 0 } }]) same(fields);
});

test("release_start refuses other values and older scores", () => {
  assert.throws(() => parseSidwave(YAML.stringify(score({ release_start: "soon" }))), /release_start: expected at_once or late/);
  assert.throws(() => parseSidwave(YAML.stringify(score({ release_start: "late" }, { version: "1.7" }))), /release_start/);
});

test("recovery takes from the tune when each release begins", { timeout: 120_000 }, async () => {
  const others = { b: { waveform: "saw", adsr: [1, 8, 10, 4], release_start: "late" } }, groove = "C4 . E4@b . . G4 . . . C5@b . E5 . . .";
  const sid = bytesOf(score({ release_start: "at_once" }, { others, groove }));
  const own = await releases(sid);
  assert.ok(lateOnes(own) > 4 && lateOnes(own) < own.length - 4);
  const { score: yaml } = await reconstructSid(sid, { engine: sharedEngine(), seconds: 8, audible: true });
  const again = await releases(bytesOf(yaml)), n = Math.min(own.length, again.length) - 3;
  const wrong = own.slice(0, n).filter(({ late }, i) => late !== again[i].late).length;
  assert.ok(wrong < 4, `${wrong} of ${n} releases begin on the other side`);
});

test("the judge names a release that begins at another time", { timeout: 120_000 }, async () => {
  const single = (release_start) => { const doc = score({ adsr: [1, 8, 12, 1], release_start }); return { bytes: bytesOf({ ...doc, voices: doc.voices.slice(0, 1), timeline: [{ bars: 4, layers: { v1: "p" } }] }) }; };
  const { report } = await judgeReplica(single("at_once"), single("late"), { engine: sharedEngine(), audioEngine: sharedEngine(), seconds: 6 });
  assert.ok(report.score < 99, `score ${report.score}`);
  const named = report.differences.filter(({ class: kind, voice, original, replica }) => kind === "sound" && voice === 1 && /^release begins 0(\.\d)? ms after the gate goes off$/.test(original) && /^release begins 3\d(\.\d)? ms after the gate goes off$/.test(replica));
  assert.ok(named.length > 4, JSON.stringify(report.differences.slice(0, 3)));
});
