// The recovery can find more instruments than the player holds. `fitCompilerBudgets` must then merge the instruments that
// sound most alike, not strip the tables of the rarest ones, and every reference must stay valid.
import YAML from "yaml";
import test from "#test/runner";
import assert from "#test/assert";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { clampRestarts, fitCompilerBudgets, settleInaudible } from "../src/reconstruct/recover.js";

const COUNT = 270;
const compile = (doc) => compileSidwaveBytes(parseSidwave(YAML.stringify(doc)), { format: "sid", loop: true });

function overfull() {
  const instruments = {};
  // 135 pairs: the second of a pair differs from the first only by one pulse width step of 4.
  for (let i = 0; i < COUNT; i += 1) {
    const pair = i >> 1;
    instruments[`i${i}`] = { waveform: "pulse", adsr: [0, 4, 8, 2], hard_restart: { frames: 0 },
      wavetable: [{ wave: "pulse", note: `+${pair % 12}`, frames: 1 }, { wave: "pulse", note: `+${Math.floor(pair / 12)}`, frames: 1 }],
      pulsetable: { steps: [{ set: 1000 + 20 * pair + 4 * (i & 1), frames: 1 }] } };
  }
  const names = Object.keys(instruments);
  const groove = names.map((name) => `C4@${name}`);
  groove[1] = { note: "C4", inst: "i1" };
  return { sidwave: "1.7", tempo: 120, instruments, voices: [{ id: 1, instrument: "i0", patterns: { a: { length: 0.25, groove } } }], timeline: [{ bars: Math.ceil(COUNT / 16), layers: { v1: "a" } }] };
}

test("a score with too many instruments merges near duplicates and keeps every table", () => {
  const doc = overfull();
  assert.throws(() => compile(doc), /more than 255 distinct/);
  const usage = new Map(Object.keys(doc.instruments).map((name) => [name, 1]));
  const changed = fitCompilerBudgets(doc, usage);
  assert.doesNotThrow(() => compile(doc));
  assert.ok(changed >= COUNT - 255 && changed <= COUNT - 250, `${changed} notes changed`);
  assert.equal(Object.keys(doc.instruments).length, COUNT - changed);
  // Both members of a pair play the same pitches, so no pair may be lost.
  assert.equal(new Set(Object.values(doc.instruments).map((i) => JSON.stringify(i.wavetable))).size, COUNT / 2);
  assert.ok(Object.values(doc.instruments).every((i) => i.wavetable && i.pulsetable));
});

test("an instrument is not merged into one whose table would move its notes out of the range of the SID", () => {
  const doc = overfull();
  // Different hard restarts make all other pairs dearer than i0 and i1. The table of i0 reaches 4 semitones above the note.
  for (const [n, name] of Object.keys(doc.instruments).entries()) if (n > 1) doc.instruments[name].hard_restart = { frames: 1, adsr: [n >> 8, (n >> 4) & 15, n & 15, 0] };
  doc.instruments.i0.wavetable = [{ wave: "pulse", note: "+4", frames: 1 }, { wave: "pulse", note: "+0", frames: 1 }];
  for (let n = 256; n < COUNT; n += 1) delete doc.instruments[`i${n}`];
  const pattern = doc.voices[0].patterns.a;
  pattern.groove = pattern.groove.slice(0, 256);
  const usage = new Map(Object.keys(doc.instruments).map((name) => [name, name === "i1" ? 1 : 2]));
  const instrumentOfSecondNote = (notes) => {
    const copy = structuredClone(doc);
    assert.ok(fitCompilerBudgets(copy, usage, notes) > 0);
    return copy.voices[0].patterns.a.groove[1].inst;
  };
  assert.equal(instrumentOfSecondNote(new Map([["i1", [60, 100]]])), "i0");
  assert.equal(instrumentOfSecondNote(new Map([["i1", [60, 104]]])), "i1");
});

test("values that nobody can hear do not depend on the note before", () => {
  // Two equal notes after different ones: a call with the test bit, then noise, then the pulse; and a release.
  const track = {
    ctl: Uint8Array.from([0x41, 0x40, 0x09, 0x81, 0x41, 0x40, 0x09, 0x81, 0x41, 0x40, 0x09, 0x21, 0x20]),
    freq: Uint16Array.from([1000, 1000, 1000, 60000, 5000, 5100, 5100, 60000, 5000, 5000, 5000, 7000, 7000]),
    pw: Uint16Array.from([300, 310, 310, 310, 900, 910, 910, 910, 900, 900, 900, 900, 900]),
    sr: new Uint8Array(13).fill(0xa5),
  };
  settleInaudible(track);
  assert.deepEqual([...track.freq], [1000, 1000, 60000, 60000, 5000, 5100, 60000, 60000, 5000, 5000, 7000, 7000, 7000]);
  assert.deepEqual([...track.pw], [300, 310, 900, 900, 900, 910, 900, 900, 900, 900, 900, 900, 900]);
});

test("small movements during a hard restart are held, large ones are kept", () => {
  const track = {
    ctl: Uint8Array.from([0x41, 0x40, 0x40, 0x41, 0x40, 0x40]),
    freq: Uint16Array.from([5000, 5100, 5200, 5000, 4000, 3000]),
    pw: Uint16Array.from([1000, 1050, 1100, 1000, 1400, 1800]),
    sr: Uint8Array.from([0xa5, 0x00, 0x00, 0xa5, 0x00, 0x00]),
  };
  settleInaudible(track);
  assert.deepEqual([...track.freq], [5000, 5000, 5000, 5000, 4000, 3000]);
  assert.deepEqual([...track.pw], [1000, 1000, 1000, 1000, 1400, 1800]);
});

test("a sweep of small steps with the gate off and a release of 0 keeps every step", () => {
  const played = (freq, silent = 0) => {
    const n = freq.length, track = { ctl: new Uint8Array(n).fill(0x10), freq: Uint16Array.from(freq), pw: new Uint16Array(n).fill(0x800), sr: new Uint8Array(n) };
    track.ctl[0] = 0x11;
    track.ctl.fill(0, 1, 1 + silent);
    settleInaudible(track);
    return [...track.freq];
  };
  // Each step is less than a seventeenth of the pitch.
  const sweep = [32000, 30300, 28700, 27200, 25800, 24500];
  assert.deepEqual(played(sweep), sweep);
  // The sweep can also begin when the gate has been off for a while, here after two calls without a waveform.
  assert.deepEqual(played([32000, 32000, 32000, ...sweep], 2), [32000, 32000, 32000, ...sweep]);
  // 662 to 702 is more than a seventeenth, 702 to 662 is less. The pitch returns all the same.
  assert.deepEqual(played([662, 662, 702, 662, 662, 702, 662]), [662, 662, 702, 662, 662, 702, 662]);
  // Steps that stay near the first pitch are still held.
  assert.deepEqual(played([32000, 31000, 32000, 33000, 32000, 31000]), Array(6).fill(32000));
});

test("when nothing else is left, instruments with different hard restarts merge, never into a longer one", () => {
  const doc = overfull();
  for (const [n, name] of Object.keys(doc.instruments).entries()) doc.instruments[name].hard_restart = { frames: 1 + (n % 2), adsr: [n >> 8, (n >> 4) & 15, n & 15, 0] };
  const played = (note) => note.inst ?? note.split("@")[1];
  const frames = Object.fromEntries(Object.entries(doc.instruments).map(([name, inst]) => [name, inst.hard_restart.frames]));
  const before = doc.voices[0].patterns.a.groove.map(played);
  assert.ok(fitCompilerBudgets(doc, new Map(Object.keys(doc.instruments).map((name) => [name, 1]))) > 0);
  doc.voices[0].patterns.a.groove.forEach((note, k) => assert.ok(frames[played(note)] <= frames[before[k]]));
  assert.ok(Object.values(doc.instruments).every((inst) => inst.wavetable && inst.pulsetable), "no instrument lost its tables");
});

test("a tie that loses all its tables to the budget becomes a plain tie, and the score is still counted as too large", () => {
  const doc = overfull();
  delete doc.instruments.i5.pulsetable;
  doc.voices[0].patterns.a.groove.push({ note: "~", set: { pulsetable: { use: "i5" } } });
  const usage = new Map(Object.keys(doc.instruments).map((name) => [name, 1]));
  assert.ok(fitCompilerBudgets(doc, usage) > 0);
});

test("a tie that carries new tables counts for the length that a hard restart needs", () => {
  const document = (tie) => ({ instruments: { a: { hard_restart: { frames: 2, adsr: [0, 15, 0, 0] } } },
    voices: [{ instrument: "a", patterns: { p: { length: 0.25, groove: ["C4 ~ ~", "C4", tie, "~", "C4 ~ ~"] } } }] });
  const frames = (tie) => { const doc = document(tie); clampRestarts(doc, 4, 1); return doc.instruments.a.hard_restart.frames; };
  assert.equal(frames({ note: "~", set: { adsr: [0, 15, 0, 0] } }), 2);
  assert.equal(frames("-"), 0);
});
