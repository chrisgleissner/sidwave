// SIDWave 1.8 authoring constructs: inheritance, ramps, chords and drum attacks inside instruments, per-note fields.
// Each construct is compared with the same music written out in 1.7 constructs, so a test states exactly what a
// construct means, and with the register writes of the player where the meaning is a sound.
import YAML from "yaml";
import test from "#test/runner";
import assert from "#test/assert";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveToPrg, layOutTables } from "../src/sidwaveCompiler.js";
import { expandScore } from "../src/sidwave18/expand.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { sharedEngine } from "./helpers/reconstructRoundTrip.mjs";

const score = (instruments, groove, more = {}) => ({
  sidwave: "1.8", title: "t", tempo: 150, sids: [{ id: "sid1", address: "$D400", model: "8580" }], instruments,
  voices: [{ id: 1, instrument: Object.keys(instruments)[0], patterns: { a: { length: 1, groove } } }],
  sections: { s: { bars: 1, layers: { v1: "a" } } }, timeline: ["s"], ...more,
});
const compile = (doc) => compileSidwaveToPrg(parseSidwave(YAML.stringify(doc))).prg;
const same = (a, b, message) => assert.deepEqual([...compile(a)], [...compile(b)], message);
const groove = "C4 - E4 -";
const pulse = { waveform: "pulse", adsr: [0, 6, 8, 3], pulse_width: 0.5 };

test("a 1.7 score writes the same to the SID with the version changed to 1.8, from a smaller file", async () => {
  const doc = score({ a: { ...pulse, wavetable: [{ note: "+0" }, { note: "+7" }], loop: 0 } }, "C4 ~ (E4 G4)");
  const play = async (sidwave) => {
    const bytes = new Uint8Array(compileSidwaveBytes(parseSidwave(YAML.stringify({ ...doc, sidwave })), { format: "sid", loop: true }).bytes);
    const { records, count } = await sharedEngine().trace({ sid: bytes, seconds: 4, sampleRate: 8000, maxRecords: 200_000 });
    // Register, value and player call; the cycle within a call differs, because 1.8 leaves out data that the song does not use.
    return { bytes, writes: Array.from({ length: count }, (_, i) => [records[4 * i + 1], records[4 * i + 2], Math.round(records[4 * i + 3] / 19_656)].join(":")) };
  };
  const [old, current] = [await play("1.7"), await play("1.8")];
  assert.ok(old.writes.length > 1000);
  assert.deepEqual(current.writes, old.writes);
  assert.ok(current.bytes.length < old.bytes.length);
});

test("a 1.7 score that uses a 1.8 construct is told to change the version, with the path", () => {
  const cases = [
    [{ a: { extends: "lib:kick" } }, groove, /\$\.instruments\.a\.extends.*sidwave: 1\.8/],
    [{ a: { ...pulse, pulsetable: [{ set: 0.5 }, { to: 0.1, frames: 9 }] } }, groove, /pulsetable\[1\].*sidwave: 1\.8/],
    [{ a: { ...pulse, filtertable: [{ cutoff: 900 }, { add: 1, frames: 9, every: 3 }] } }, groove, /filtertable\[1\].*sidwave: 1\.8/],
    [{ a: { ...pulse, wavetable: [{ note: "+0", cents: 5 }] } }, groove, /wavetable\[0\].*sidwave: 1\.8/],
    [{ a: pulse }, "C4:m7 - - -", /groove.*sidwave: 1\.8/],
    [{ a: pulse }, [{ note: "C4", with: { adsr: [0, 0, 15, 0] } }], /groove.*sidwave: 1\.8/],
  ];
  for (const [instruments, g, message] of cases) assert.throws(() => parseSidwave(YAML.stringify({ ...score(instruments, g), sidwave: "1.7" })), message);
});

test("extends takes every field that the instrument does not write, through a chain and from the library", () => {
  same(score({ b: { extends: "m", adsr: [0, 9, 0, 0] }, m: { extends: "a", waveform: "saw" }, a: { ...pulse, sync: true } }, groove),
    score({ b: { waveform: "saw", adsr: [0, 9, 0, 0], pulse_width: 0.5, sync: true }, m: { ...pulse, waveform: "saw", sync: true }, a: { ...pulse, sync: true } }, groove));
  assert.doesNotThrow(() => compile(score({ b: { extends: "lib:filter_bass", adsr: [0, 9, 0, 0] } }, groove)));
  assert.throws(() => compile(score({ b: { extends: "c" }, c: { extends: "b" } }, groove)), /cycle: b -> c -> b/);
  assert.throws(() => compile(score({ b: { extends: "nope" } }, groove)), /unknown instrument "nope"/);
});

test("replacing the wavetable of an inherited instrument drops the loop that belonged to the old one", () => {
  const { instruments } = expandScore(score({ b: { extends: "a", wavetable: [{ note: "+0" }] }, a: { ...pulse, wavetable: [{ note: "+0" }, { note: "+3" }], loop: 1 } }, groove));
  assert.equal(instruments.b.loop, undefined);
  assert.equal(instruments.a.loop, 1);
});

/** The value of a register table after each frame, as the player adds it. */
function play(steps, key, start) {
  let value = start;
  const values = [];
  for (const step of steps) for (let f = 0; f < (step.frames ?? 1); f += 1) {
    if (step[key] !== undefined) { if (f === 0) value = step[key]; } else if (f % (step.every ?? 1) === 0) value += step.add;
    values.push(value);
  }
  return values;
}

test("a ramp ends exactly on its target after exactly its frames, whatever the distance and the length", () => {
  for (const curve of ["linear", "exp", "ease"]) for (const [from, to, frames] of [[100, 2000, 50], [2000, 100, 7], [500, 503, 200], [900, 900, 12], [1000, 1001, 255], [0, 2047, 1], [300, 1700, 1000], [40, 90, 600]]) {
    const doc = score({ a: { ...pulse, filtertable: [{ cutoff: from, type: "lowpass" }, { to, frames, curve }] } }, groove);
    const { steps } = expandScore(doc).instruments.a.filtertable;
    const values = play(steps, "cutoff", from);
    const label = `${curve} ${from} to ${to} in ${frames}`;
    assert.equal(values.length, frames + 1, label);
    assert.equal(values.at(-1), to, label);
    assert.ok(values.every((v) => v >= Math.min(from, to) && v <= Math.max(from, to)), `${label} stays between its ends`);
    assert.doesNotThrow(() => compile(doc), label);
  }
});

test("a ramp needs a known start value, and a loop that would drift is an error", () => {
  assert.throws(() => compile(score({ a: { ...pulse, filtertable: [{ to: 900, frames: 9 }] } }, groove)), /no known start value/);
  assert.throws(() => compile(score({ a: { ...pulse, pulsetable: { loop: 1, steps: [{ set: 1000 }, { to: 2000, frames: 9 }, { to: 1200, frames: 9 }] } } }, groove)), /does not drift/);
  assert.doesNotThrow(() => compile(score({ a: { ...pulse, pulsetable: { loop: 1, steps: [{ set: 1000 }, { to: 2000, frames: 9 }, { to: 1000, frames: 9 }] } } }, groove)));
});

test("a chord note plays the chord steps of its instrument, and a plain note plays them as the note itself", () => {
  const arp = { ...pulse, wavetable: [{ wave: "noise", note: "C6" }, { wave: "pulse", note: "chord", frames: 2 }], loop: 1 };
  const written = (tones) => ({ ...pulse, wavetable: [{ wave: "noise", note: "C6" }, ...tones.map((n) => ({ wave: "pulse", note: `+${n}`, frames: 2 }))], loop: 1 });
  const { instruments, voices } = expandScore(score({ a: arp }, "C4:m7 - E4 -"));
  const name = /@(\S+)/.exec(JSON.stringify(voices[0].patterns.a.groove))?.[1] ?? voices[0].patterns.a.groove.find((e) => e?.inst)?.inst;
  const chord = instruments[Object.keys(instruments).find((k) => k !== "a")];
  assert.ok(name, "the chord note names a derived instrument");
  assert.deepEqual(chord, written([0, 3, 7, 10]));
  assert.deepEqual(instruments.a, written([0]));
  const down = expandScore(score({ a: { ...arp, wavetable: [{ note: "chord", order: "updown", octaves: 2 }], loop: 0 } }, [{ note: "C4", chord: [0, 4, 7] }]));
  assert.deepEqual(Object.values(down.instruments)[1].wavetable.map((s) => s.note), ["+0", "+4", "+7", "+12", "+16", "+19", "+16", "+12", "+7", "+4"]);
  assert.throws(() => compile(score({ a: { ...pulse, wavetable: [{ note: "+0" }, { note: "+7" }], loop: 0 } }, "C4:m - - -")), /loops and has no chord step/);
  assert.throws(() => compile(score({ a: pulse }, "C4:zz - - -")), /unknown chord quality "zz"/);
});

test("k&C2 plays the drum attack and then the note on one channel, and the next plain note has no drum", () => {
  const doc = score({ bass: { waveform: "saw", adsr: [0, 6, 9, 2] } }, "k&C2 - C2 -", { kit: { k: "lib:kick" } });
  const { instruments } = expandScore(doc);
  const hit = instruments[Object.keys(instruments).find((k) => k !== "bass")];
  assert.deepEqual(hit.adsr, [0, 6, 9, 2], "the envelope is the one of the bass");
  assert.equal(hit.wavetable.at(-1).wave, "saw");
  assert.equal(hit.wavetable.at(-1).note, "+0");
  assert.ok(hit.wavetable.length > 1);
  assert.doesNotThrow(() => compile(doc));
  const short = expandScore(score({ bass: { waveform: "saw", adsr: [0, 6, 9, 2] } }, [{ note: "C2", hit: { inst: "lib:snare", frames: 2 } }]));
  assert.equal(Object.values(short.instruments)[1].wavetable.slice(0, -1).reduce((n, s) => n + s.frames, 0), 2);
});

test("with replaces instrument fields for one note, and equal notes share one derived instrument", () => {
  const doc = score({ a: pulse }, [{ note: "C4", with: { adsr: [0, 0, 15, 0] } }, "C4", { note: "E4", with: { adsr: [0, 0, 15, 0] } }, "-"]);
  const { instruments } = expandScore(doc);
  assert.equal(Object.keys(instruments).length, 2);
  assert.deepEqual(Object.values(instruments)[1], { ...pulse, adsr: [0, 0, 15, 0] });
  assert.throws(() => compile(score({ a: pulse }, [{ note: "C4", with: { adrs: [0, 0, 15, 0] } }, "-", "-", "-"])), /adrs/);
  assert.throws(() => compile(score({ a: pulse }, ["C4", { note: "~", with: { adsr: [0, 0, 15, 0] } }, "-", "-"])), /need a note/);
});

test("equal tables share their steps only when the plain layout exceeds 255 steps", () => {
  const long = Array.from({ length: 100 }, (_, n) => ({ n }));
  assert.equal(layOutTables([long, long]).rows.length, 200);
  const shared = layOutTables([long, long, long, long.slice(40, 60)]);
  assert.equal(shared.rows.length, 100);
  assert.deepEqual(shared.starts, [0, 0, 0, 40]);
  assert.equal(layOutTables([long, long, long], ["wrap", "", ""]).rows.length, 200, "different groups do not share");
});
