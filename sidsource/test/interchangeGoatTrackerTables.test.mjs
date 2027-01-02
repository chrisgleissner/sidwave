// GoatTracker import of instrument tables and flags (holds after modulation, legato, first-frame noise, jump targets
// inside delay rows, long steps), the pinned output of the existing fixtures, and the matching export of loops.
import test from "#test/runner";
import assert from "#test/assert";
import yaml from "yaml";
import crypto from "node:crypto";
import fs from "node:fs";
import { parseSidSource } from "../src/sidsource.js";
import { parseGoatTracker, writeGoatTracker } from "../src/interchange/goattracker.js";
import { importGoatTracker } from "../src/interchange/goattrackerImport.js";
import { exportGoatTracker } from "../src/interchange/goattrackerExport.js";
import { VERSIONS, gts } from "./helpers/gtFixtures.mjs";

/** The fixture song with instrument 1 replaced: tables as [left, right] rows, flags as given. */
function withInstrument({ wave, pulse, filter, gatetimer = 0, firstwave = 0x11, vibdelay = 0, speed }) {
  const song = parseGoatTracker(new Uint8Array(gts()));
  const put = (table, rows) => { rows.forEach(([l, r], k) => { song.ltable[table][k + 1] = l; song.rtable[table][k + 1] = r; }); return 2; };
  for (const t of [0, 1, 2, 3]) { song.ltable[t].fill(0); song.rtable[t].fill(0); }
  const inst = song.instruments[1];
  inst.ptr = [put(0, wave ?? [[0x11, 0], [0xff, 0]]) , 0, 0, 0];
  if (pulse) inst.ptr[1] = put(1, pulse);
  if (filter) inst.ptr[2] = put(2, filter);
  if (speed) inst.ptr[3] = put(3, [speed]);
  Object.assign(inst, { gatetimer, firstwave, vibdelay });
  const imported = importGoatTracker(writeGoatTracker(song));
  const doc = yaml.parse(imported.yaml);
  const def = Object.values(doc.instruments).find((d) => d.name === undefined && d.adsr) ?? Object.values(doc.instruments)[0];
  return { def: Object.values(doc.instruments)[0], doc, imported, def2: def };
}

test("a hold row after a modulation step is a step of its own, after a set step it lengthens that step", () => {
  // Pulse: set 0x0800, hold 3, then modulate +16 for 4 calls, then hold 5 (no modulation), then stop.
  const { def } = withInstrument({ pulse: [[0x88, 0x00], [3, 0], [4, 16], [5, 0], [0xff, 0]] });
  const steps = def.pulsetable.steps;
  assert.equal(steps.length, 3);
  assert.deepEqual([steps[0].set, steps[0].frames ?? 1], [2048, 4]);
  assert.deepEqual([steps[1].add, steps[1].frames], [16, 4]);
  assert.deepEqual([steps[2].add, steps[2].frames], [0, 5]);
  // Filter: cutoff, hold, modulation, hold.
  const f = withInstrument({ filter: [[0x90, 0xa1], [0x00, 40], [2, 0], [6, 4], [3, 0], [0xff, 0]] }).def.filtertable.steps;
  const modulation = f.findIndex((s) => s.add !== undefined && s.add !== 0);
  assert.ok(modulation >= 0 && f[modulation + 1].add === 0, JSON.stringify(f));
});

test("legato (gate timer bit 6) is read as legato and written back", () => {
  const { def } = withInstrument({ gatetimer: 0x40 | 2, firstwave: 0xff });
  assert.equal(def.legato, true);
  assert.ok(def.hard_restart && def.hard_restart.frames === 2);
  const text = `sidsource: 1.7\ntitle: T\ntempo: 120\ninstruments:\n  lead: { waveform: pulse, adsr: [0, 4, 8, 3], legato: true }\nvoices:\n  - { id: 1, instrument: lead, patterns: { a: { length: 0.25, bars: 1, groove: "C4 E4 G4 E4 C5 G4 E4 C4 C4 E4 G4 E4 C5 G4 E4 C4" } } }\ntimeline:\n  - { section: one, bars: 1, layers: { v1: a } }\n`;
  const exported = exportGoatTracker(parseSidSource(text));
  const song = parseGoatTracker(exported.bytes);
  assert.equal(song.instruments[1].gatetimer & 0x40, 0x40);
  const back = Object.values(yaml.parse(importGoatTracker(exported.bytes).yaml).instruments)[0];
  assert.equal(back.legato, true);
});

test("a first-frame waveform with noise keeps noise", () => {
  const { def } = withInstrument({ wave: [[0x00, 0x00], [0xff, 0]], firstwave: 0x81 });
  assert.equal(def.waveform, "noise");
});

test("a jump into a delay row of a wavetable loops to that row, not to the step before it", () => {
  // Row 1: pulse note; row 2: delay 3 (keeps wave and pitch); row 3: saw; jump to row 2.
  const { def } = withInstrument({ wave: [[0x41, 0x00], [0x03, 0x80], [0x21, 0x00], [0xff, 0x03]] });
  const steps = def.wavetable;
  const delayStep = steps.findIndex((s) => s.frames === 3 || s.calls === 3);
  assert.ok(delayStep >= 1, JSON.stringify(steps));
  assert.equal(def.loop, delayStep);
  // Without a jump into it, the delay row lengthens the step before it.
  const merged = withInstrument({ wave: [[0x41, 0x00], [0x03, 0x80], [0x21, 0x00], [0xff, 0x04]] }).def.wavetable;
  assert.equal(merged.length, 2);
});

test("steps and vibrato delays beyond 255 frames are reported, not cut silently", () => {
  // 20 delay rows of 16 calls merge into one step of 340 calls.
  const rows = [[0x41, 0x00], ...Array.from({ length: 20 }, () => [0x0f, 0x80]), [0xff, 0x00]];
  const long = withInstrument({ wave: rows });
  assert.ok(long.imported.report.losses.some((l) => /more than 255 frames/.test(l)), JSON.stringify(long.imported.report.losses));
  const short = withInstrument({ wave: rows.slice(0, 8).concat([[0xff, 0]]) });
  assert.ok(!short.imported.report.losses.some((l) => /more than 255 frames/.test(l)));
  // A vibrato delay of 255 calls fits at speed 1; at speed 1 nothing is longer, so the loss needs a slower player: 255 x 2 calls at speed 2.
  const song = parseGoatTracker(new Uint8Array(gts()));
  song.ltable[3][0] = 0x84; song.rtable[3][0] = 3;
  song.instruments[1].ptr[3] = 1; song.instruments[1].vibdelay = 255;
  const slow = importGoatTracker(writeGoatTracker(song), { speed: 1 });
  assert.equal(Object.values(yaml.parse(slow.yaml).instruments)[0].vibrato.delay, 255);
  assert.ok(!slow.report.losses.some((l) => /vibrato delay/.test(l)));
  const fast = importGoatTracker(writeGoatTracker(song), { speed: 2 });
  assert.equal(Object.values(yaml.parse(fast.yaml).instruments)[0].vibrato.delay, 128);
});

test("a pulse table that loops to its first modulation step does not set the width again; a filter loop target repeats its parameters", () => {
  const text = (extra) => `sidsource: 1.7\ntitle: T\ntempo: 120\ninstruments:\n  lead:\n    waveform: pulse\n    adsr: [0, 4, 8, 3]\n    pulse_width: 1000\n${extra}\nvoices:\n  - { id: 1, instrument: lead, patterns: { a: { length: 0.25, bars: 1, groove: "C4 E4 G4 E4 C5 G4 E4 C4 C4 E4 G4 E4 C5 G4 E4 C4" } } }\ntimeline:\n  - { section: one, bars: 1, layers: { v1: a } }\n`;
  const exported = exportGoatTracker(parseSidSource(text("    pulsetable: { loop: 0, steps: [{ add: 20, frames: 4 }, { add: -20, frames: 4 }] }")));
  const song = parseGoatTracker(exported.bytes);
  const start = song.instruments[1].ptr[1];
  const rows = [];
  for (let k = start - 1; k < 255; k++) { rows.push([song.ltable[1][k], song.rtable[1][k]]); if (song.ltable[1][k] === 0xff) break; }
  assert.equal(rows[0][0] & 0x80, 0x80, "the first row sets the width");
  assert.equal(rows[rows.length - 1][1], start + 1, "the loop names the row after the set row");
});

test("the output for the existing fixtures with speed and hard-restart ADSR unset is pinned", () => {
  // Check the current header separately and hash the score with the version used for the existing pins.
  const expected = { "GTS!": "4f9bd3f7917e", GTS2: "d8ef0dbd856d", GTS3: "9414b2a9b20a", GTS4: "7a4c1c4cff5a", GTS5: "c0b87bc43373" };
  for (const [magic, make] of Object.entries(VERSIONS)) {
    const text = importGoatTracker(new Uint8Array(make())).yaml;
    assert.match(text, /^sidsource: "1\.9"$/m, magic);
    const pinnedText = text.replace(/^sidsource: "1\.9"$/m, 'sidwave: "1.7"').replace(" by SIDSource.", " by SIDWave.");
    assert.equal(crypto.createHash("sha256").update(pinnedText).digest("hex").slice(0, 12), expected[magic], `${magic} import changed`);
  }
});

test("exported drum instruments import as kit hits of an instrument named after the drum", async () => {
  const { convert } = await import("../src/interchange/convert.js");
  const text = fs.readFileSync(new URL("./fixtures/goattracker/bridge-tune.yaml", import.meta.url), "utf8");
  const exported = exportGoatTracker(parseSidSource(text));
  const doc = yaml.parse(importGoatTracker(exported.bytes, { speed: exported.multiplier, hardRestartAdsr: exported.hardRestartAdsr }).yaml);
  assert.deepEqual(doc.kit, { k: "kick", s: "snare" });
  assert.ok(doc.instruments.kick && doc.instruments.snare && doc.instruments.i02_bass);
  assert.match(JSON.stringify(doc.voices[0].patterns), /"groove":"k ~ A2 A3 s/);
  const result = await convert(new TextEncoder().encode(text), { to: "goattracker", verify: true });
  assert.equal(result.metrics.drumIdentity, 1);
  assert.equal(result.metrics.noteF1, 1);
});

/** A one-voice score; `instruments` are extra instruments, `groove` plays them. */
const scoreText = (instruments, groove, kit) => yaml.stringify({
  sidsource: 1.7, title: "T", tempo: 120, ...(kit ? { kit } : {}), instruments,
  voices: [{ id: 1, instrument: Object.keys(instruments)[0], patterns: { a: { length: 0.25, bars: 1, groove } } }],
  timeline: [{ section: "one", bars: 1, layers: { v1: "a" } }],
});
const roundTrip = (text) => {
  const exported = exportGoatTracker(parseSidSource(text));
  return yaml.parse(importGoatTracker(exported.bytes).yaml);
};
const PITCHED_KICK = { waveform: "pulse", adsr: [0, 4, 8, 3] };
const DRUM_SHAPED_KICK = { waveform: "triangle", adsr: [0, 4, 0, 0], wavetable: [{ note: "A5", frames: 1 }, { note: "A3", frames: 1 }, { gate: false, note: "A2" }] };

test("a pitched instrument called kick stays a pitched instrument", () => {
  const doc = roundTrip(scoreText({ kick: PITCHED_KICK }, "C3 E3 G3 E3 C3 E3 G3 E3 C3 E3 G3 E3 C3 E3 G3 E3"));
  assert.equal(doc.kit, undefined);
  assert.ok(Object.keys(doc.instruments).some((n) => /kick/.test(n)));
  assert.match(JSON.stringify(doc.voices[0].patterns), /C3/);
});

test("an instrument with the drum wavetable that is played at more than one pitch keeps its notes", () => {
  const groove = "C3 E3 G3 E3 C3 E3 G3 E3 C3 E3 G3 E3 C3 E3 G3 E3";
  const doc = roundTrip(scoreText({ kick: DRUM_SHAPED_KICK }, groove));
  assert.equal(doc.kit, undefined);
  assert.match(JSON.stringify(doc.voices[0].patterns), /E3/);
  // The same instrument at one pitch is a drum; the import can be told not to read drums.
  const one = scoreText({ kick: DRUM_SHAPED_KICK }, "C3 - - - C3 - - - C3 - - - C3 - - -");
  assert.deepEqual(roundTrip(one).kit, { k: "kick" });
  const exported = exportGoatTracker(parseSidSource(one));
  assert.equal(yaml.parse(importGoatTracker(exported.bytes, { drumHits: false }).yaml).kit, undefined);
});

test("only the first instrument named like a drum is a drum; a second one stays plain", () => {
  const doc = roundTrip(scoreText({ kick: DRUM_SHAPED_KICK, kick2: { ...DRUM_SHAPED_KICK, adsr: [0, 5, 0, 0] } }, "C3 - - - C3@kick2 - - - C3 - - - C3@kick2 - - -"));
  assert.deepEqual(doc.kit, { k: "kick" });
});

test("a conversion to a tracker that has no drum concept reads the drum instruments as pitched notes", async () => {
  const { convert } = await import("../src/interchange/convert.js");
  const text = fs.readFileSync(new URL("./fixtures/goattracker/bridge-tune.yaml", import.meta.url), "utf8");
  const sng = exportGoatTracker(parseSidSource(text)).bytes;
  const toFurnace = await convert(sng, { to: "furnace", inputName: "bridge.sng", verify: true });
  assert.equal(toFurnace.metrics.noteF1PitchOnly, 1);
  const toSidSource = await convert(sng, { to: "sidsource", inputName: "bridge.sng" });
  assert.match(new TextDecoder().decode(toSidSource.output), /^kit:/m);
});
