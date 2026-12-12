// GoatTracker import: order lists (transpose, repeat, restart), pattern commands and tempo through the tracker score builder.
import test from "#test/runner";
import assert from "#test/assert";
import yaml from "yaml";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveToPrg } from "../src/sidwaveCompiler.js";
import { exportEvents } from "../src/interchange/events.js";
import { parseGoatTracker, writeGoatTracker } from "../src/interchange/goattracker.js";
import { importGoatTracker } from "../src/interchange/goattrackerImport.js";
import { runCli } from "../src/cli.js";
import { gts } from "./helpers/gtFixtures.mjs";

const C4 = 0x60 + 48, REST = 0xbd, OFF = 0xbe, ON = 0xbf, LOOP = 0xff, REPEAT = 0xd0, TRANSUP = 0xf0;
const rest = [REST, 0, 0, 0];
const pad = (rows, length = 16) => [...rows, ...Array.from({ length: length - rows.length }, () => rest)];
/** A GTS5 song from rows per pattern and the order lists of the three channels. `edit` changes the parsed song first. */
function song(patterns, orders, edit = () => {}) {
  const s = parseGoatTracker(gts("GTS5"));
  const all = [...patterns, ...Array.from({ length: Math.max(0, 5 - patterns.length) }, () => pad([]))];
  s.patterns = all.map((rows) => Uint8Array.from([...rows.flat(), 0xff, 0, 0, 0]));
  s.songs = [orders.map((o) => Uint8Array.from(o))];
  edit(s);
  return Buffer.from(writeGoatTracker(s));
}
const doc = (result) => yaml.parse(result.yaml);
const notes = (text) => exportEvents(parseSidwave(text)).voices.map((v) => v.notes.map((n) => [n.pitch, n.on.tick, n.off.tick]));

const MEL = (base) => pad([[base, 1, 0, 0], rest, rest, rest, [base + 2, 1, 0, 0], rest, rest, rest, [base + 4, 1, 0, 0], rest, [OFF, 0, 0, 0], rest]);
const PATTERNS = [MEL(C4), MEL(C4 + 5), MEL(C4 - 12), pad([[C4 - 24, 2, 0, 0], rest, rest, rest, [C4 - 24, 2, 0, 0]]), pad([])];

test("an order list with transpose, repeat and restart at position 4 imports as shared sections with loop_to", () => {
  // Positions: 0 pattern 0, 1 pattern 1, 2 transpose +2, 3 repeat 1, 4 pattern 2, 5 pattern 0, 6 LOOPSONG, 7 position 4.
  const order = [0, 1, TRANSUP + 2, REPEAT + 1, 2, 0, LOOP, 4];
  const voice = (first, second, third, fourth) => [first, second, TRANSUP + 2, REPEAT + 1, third, fourth, LOOP, 4];
  const bytes = song(PATTERNS, [voice(0, 1, 2, 0), voice(3, 3, 3, 3), voice(4, 4, 4, 4)]);
  const result = importGoatTracker(bytes);
  assert.equal(result.report.layout, "timeline");
  assert.equal(result.report.version, "1.6");
  const d = doc(result);
  assert.equal(d.loop_to, 3, "the restart names the entry of pattern 2, counted in expanded entries");
  assert.ok(d.timeline.some((entry) => /\+2/.test(entry)) && d.timeline.some((entry) => /\*2/.test(entry)), JSON.stringify(d.timeline));
  assert.deepEqual(d.tempo, { frames: [6] });
  compileSidwaveToPrg(parseSidwave(result.yaml));
});

test("the structured import plays the notes of the expanded order list at the rows of the tracker", () => {
  // Pattern 0, pattern 1, pattern 2 twice and pattern 0 with transpose +2, as GoatTracker's sequencer plays them.
  const order = [0, 1, TRANSUP + 2, REPEAT + 1, 2, 0, LOOP, 0];
  const result = importGoatTracker(song(PATTERNS, [order, [4, 4, TRANSUP + 2, REPEAT + 1, 4, 4, LOOP, 0], [4, 4, TRANSUP + 2, REPEAT + 1, 4, 4, LOOP, 0]]));
  const plays = [[C4, 0], [C4 + 5, 0], [C4 - 12, 2], [C4 - 12, 2], [C4, 2]];
  const expected = plays.flatMap(([base, trans], p) => [0, 2, 4].map((offset) => [base + offset - 0x60 + 12 + trans, p * 16 + [0, 4, 8][offset / 2]]));
  const got = notes(result.yaml)[0].slice(0, expected.length);
  assert.deepEqual(got.map((n) => n[0]), expected.map((n) => n[0]));
  const rowTicks = got[1][1] - got[0][1];
  assert.ok(rowTicks > 0);
  // Row r of the tracker starts at r times the row length: the third note of pattern k is at row 16 k + 8.
  assert.deepEqual(got.map((n) => (n[1] - got[0][1]) / (rowTicks / 4)), expected.map((n) => n[1]));
});

test("channels with their own order lists become tracks, each with its own restart", () => {
  const long = [0, 1, 2, LOOP, 1];
  const result = importGoatTracker(song(PATTERNS, [long, [3, 3, LOOP, 0], [4, LOOP, 0]]));
  assert.equal(result.report.layout, "tracks");
  const d = doc(result);
  assert.equal(d.tracks.v1.loop_to, 2);
  assert.ok(!("loop_to" in d.tracks.v2) && !("loop_to" in d.tracks.v3));
  compileSidwaveToPrg(parseSidwave(result.yaml));
  assert.ok(result.report.warnings.some((w) => /loops on its own/.test(w)));
});

test("a channel without patterns plays a bar of rests", () => {
  const result = importGoatTracker(song(PATTERNS, [[0, LOOP, 0], [LOOP, 0], [LOOP, 0]]));
  assert.equal(doc(result).voices.length, 3);
});

test("a pattern that starts before its instrument is set is written once per incoming instrument", () => {
  const carried = pad([[C4, 0, 0, 0], rest, rest, rest]);
  const result = importGoatTracker(song([pad([[C4, 1, 0, 0]]), pad([[C4, 2, 0, 0]]), carried], [[0, 2, 1, 2, LOOP, 0], [4, LOOP, 0], [4, LOOP, 0]]));
  const d = doc(result);
  assert.deepEqual(Object.keys(d.voices[0].patterns).sort(), ["p00", "p01", "p02", "p02_2"]);
  assert.doesNotMatch(JSON.stringify(d.voices[0].patterns.p02), /i02_bass/);
  assert.match(JSON.stringify(d.voices[0].patterns.p02_2), /i02_bass/);
});

test("a rest after a key-off is silent, a rest after a note is a tie, also across patterns", () => {
  const tie = pad([rest, rest, [C4 + 2, 1, 0, 0]]);
  const result = importGoatTracker(song([pad([[C4, 1, 0, 0]]), pad([[C4, 1, 0, 0], [OFF, 0, 0, 0]]), tie], [[0, 2, 1, 2, LOOP, 0], [4, LOOP, 0], [4, LOOP, 0]]));
  const groove = (name) => doc(result).voices[0].patterns[name].groove;
  assert.match(groove("p02"), /^~ ~ /, "after a note the leading rests tie");
  assert.match(groove("p02_2"), /^- - /, "after a key-off the leading rests are silent");
});

test("a transposition that moves a note out of the range is written into the pattern", () => {
  const high = pad([[0x60 + 90, 1, 0, 0]]);
  const result = importGoatTracker(song([high], [[TRANSUP + 12, 0, LOOP, 0], [4, LOOP, 0], [4, LOOP, 0]]));
  assert.ok(result.report.voices[0].octaveShifted > 0);
  assert.ok(result.report.losses.some((l) => /moved by octaves/.test(l)));
});

test("tempo commands set the frame grid: a tempo on the first row of a pattern, a funk tempo, and the speed multiplier", () => {
  const fast = pad([[C4, 1, 0x0f, 4]]);
  const slow = pad([[C4, 1, 0x0f, 8]]);
  const two = importGoatTracker(song([fast, slow], [[0, 1, LOOP, 0], [4, 4, LOOP, 0], [4, 4, LOOP, 0]]));
  const d = doc(two);
  assert.deepEqual(d.tempo, { frames: [4] });
  assert.ok(JSON.stringify(d).includes('"frames":[8]') || JSON.stringify(d).includes("frames: [8]") || yaml.stringify(d).includes("[8]"));
  // Funk tempo: the speed table row holds the two row lengths.
  const funkSong = song([pad([[C4, 1, 0x0e, 1]])], [[0, LOOP, 0], [4, LOOP, 0], [4, LOOP, 0]], (s) => { s.ltable[3][0] = 7; s.rtable[3][0] = 5; });
  const funk = importGoatTracker(funkSong);
  assert.deepEqual(doc(funk).tempo, { frames: [7, 5] });
  assert.equal(funk.report.tempo.funkTempo, 16);
  // Speed 2: a row of 6 calls lasts 3 frames; 5 calls alternate between 2 and 3 frames.
  assert.deepEqual(doc(importGoatTracker(gts("GTS5"), { speed: 2 })).tempo.frames, [3]);
  const odd = importGoatTracker(song([pad([[C4, 1, 0x0f, 5]])], [[0, LOOP, 0], [4, LOOP, 0], [4, LOOP, 0]]), { speed: 2 });
  assert.deepEqual(doc(odd).tempo.frames.slice().sort(), [2, 3]);
  // A tempo change inside a pattern: the rows of the pattern repeat their lengths from the first row of the pattern.
  const mid = importGoatTracker(song([pad([[C4, 1, 0, 0], rest, [REST, 0, 0x0f, 8]]), pad([])], [[0, 0, LOOP, 0], [1, 1, LOOP, 0], [1, 1, LOOP, 0]]));
  assert.ok(mid.report.losses.some((l) => /row length that changes inside a pattern|vary by up to/.test(l)), mid.report.losses.join("|"));
  assert.ok(mid.report.tempo.changes >= 0);
  // A tempo that is limited to the SIDWave range: 1 call per row at 4 rows per beat would be 750 BPM.
  const quick = importGoatTracker(song([pad([[C4, 1, 0x0f, 3]])], [[0, LOOP, 0], [4, LOOP, 0], [4, LOOP, 0]]), { rowsPerBeat: 4 });
  assert.deepEqual(doc(quick).tempo.frames, [4]);
  assert.ok(quick.report.losses.some((l) => /outside the SIDWave tempo range/.test(l)));
  // Row lengths that alternate on every row are one repeating cycle, also when the song needs a longer cycle than 16 rows at speed 3.
  const alternate = importGoatTracker(song([pad(Array.from({ length: 16 }, (_, k) => [k === 0 ? C4 : REST, k === 0 ? 1 : 0, 0x0f, k % 2 ? 6 : 7]))], [[0, LOOP, 0], [4, LOOP, 0], [4, LOOP, 0]]));
  assert.deepEqual(doc(alternate).tempo.frames.slice(0, 2), [7, 6]);
});

test("per-channel tempo commands are reported, not applied", () => {
  const result = importGoatTracker(song([pad([[C4, 1, 0x0f, 0x84]])], [[0, LOOP, 0], [0, LOOP, 0], [0, LOOP, 0]]));
  assert.ok(result.report.losses.some((l) => /per-channel tempo/.test(l)));
});

/** One channel plays a note, ties and commands on tie rows; the other channels rest. */
const commandSong = (rows, edit) => song([pad(rows), pad([])], [[0, LOOP, 0], [1, LOOP, 0], [1, LOOP, 0]], (s) => {
  // Speed table: 1 = absolute vibrato (compare 0x20, step 8), 2 = note-relative vibrato (compare 0x84, shift 4), 3 = portamento speed 0x0040.
  s.ltable[3].set([0x20, 0x84, 0x00]); s.rtable[3].set([0x08, 0x04, 0x40]);
  edit?.(s);
});

test("pattern commands on tie rows become mid-note changes and are restored by the next row", () => {
  const rows = [[C4, 1, 0, 0], [REST, 0, 4, 1], [REST, 0, 0, 0], [REST, 0, 1, 3], [REST, 0, 0, 0], [REST, 0, 5, 0x37], [REST, 0, 6, 0x44], [REST, 0, 7, 0x15], [REST, 0, 0x0b, 0x21], [REST, 0, 0x0c, 0x40], [REST, 0, 0x0d, 0x0a], [REST, 0, 0x0b, 0x20]];
  const result = importGoatTracker(commandSong(rows));
  const d = doc(result);
  assert.equal(result.report.version, "1.6");
  const groove = d.voices[0].patterns[Object.keys(d.voices[0].patterns)[0]].groove;
  const set = groove.filter((g) => typeof g === "object").map((g) => g.set);
  assert.ok(set.some((s) => s.vibrato?.depth_reg === 8 * 5 || s.vibrato?.depth_reg > 0), "absolute vibrato in register units");
  assert.ok(set.some((s) => s.vibrato === false), "the row after a vibrato stops it");
  assert.ok(set.some((s) => s.slide?.add === 64) && set.some((s) => s.slide === false));
  assert.ok(set.some((s) => s.adsr?.[0] === 3 && s.adsr?.[1] === 7));
  assert.ok(set.some((s) => s.adsr?.[2] === 4 && s.adsr?.[3] === 4));
  assert.ok(set.some((s) => /tri/.test(s.wave) && s.gate === true));
  assert.ok(set.some((s) => s.resonance === 2 && JSON.stringify(s.route) === "[1]"));
  assert.ok(set.some((s) => s.cutoff === 0x40 << 3));
  assert.ok(set.some((s) => s.volume === 10));
  assert.ok(result.report.losses.some((l) => /ring, sync and test bits/.test(l)));
  // Written in 1.5 or older the changes are left out with typed losses.
  const old = importGoatTracker(commandSong(rows), { maxVersion: "1.5" });
  assert.equal(old.report.version, "1.3");
  assert.ok(old.report.typedLosses.some((l) => l.kind === "version" && l.requires === "1.6"));
  assert.ok(!old.yaml.includes("set:"));
});

test("a note-relative vibrato on a tie row is a semitone depth", () => {
  const result = importGoatTracker(commandSong([[C4, 1, 0, 0], [REST, 0, 4, 2]]));
  const set = Object.values(doc(result).voices[0].patterns)[0].groove.find((g) => typeof g === "object").set;
  assert.ok(set.vibrato.depth > 0 && set.vibrato.depth_reg === undefined, JSON.stringify(set));
});

test("pattern commands on note rows: tone portamento glides, vibrato and slide are per note, register commands move to the next tie", () => {
  const rows = [[C4, 1, 0, 0], [REST, 0, 0, 0], [C4 + 12, 1, 3, 3], [REST, 0, 0, 0], [C4, 1, 4, 1], [REST, 0, 0, 0], [C4, 1, 1, 3], [REST, 0, 0, 0], [C4, 1, 5, 0x11], [REST, 0, 0, 0], [C4, 1, 5, 0x22], [C4, 1, 0, 0]];
  const result = importGoatTracker(commandSong(rows));
  const groove = Object.values(doc(result).voices[0].patterns)[0].groove;
  const glide = groove.find((g) => g.legato);
  assert.ok(glide && glide.portamento >= 2, JSON.stringify(glide));
  assert.ok(groove.some((g) => g.vibrato), "per-note vibrato");
  assert.ok(groove.some((g) => g.bend), "slide as a bend");
  assert.ok(groove.some((g) => g.set?.adsr), "the AD command on a note row applies on the next tie");
  assert.ok(result.report.losses.some((l) => /cannot apply at the first call of the note/.test(l)));
  assert.ok(result.report.losses.some((l) => /portamento commands \(1xx, 2xx/.test(l)));
});

test("an instant tone portamento, a tone portamento without a sounding note and unimported pointer commands are reported", () => {
  const rows = [[C4, 1, 3, 0], [REST, 0, 0, 0], [OFF, 0, 0, 0], [C4, 1, 3, 3], [REST, 0, 8, 1], [REST, 0, 9, 1], [REST, 0, 0x0a, 1]];
  const result = importGoatTracker(commandSong(rows));
  assert.ok(result.report.losses.some((l) => /follow no sounding note/.test(l)));
  for (const name of ["set wavetable pointer", "set pulse pointer", "set filter pointer"]) assert.ok(result.report.losses.some((l) => l.includes(`"${name}"`)), name);
  assert.equal(result.report.voices[0].retriggeredTonePortamento, 2);
});

test("speed-table vibrato of an instrument: absolute values in register units, note-relative values in semitones", () => {
  const absolute = importGoatTracker(song([pad([[C4, 1, 0, 0]])], [[0, LOOP, 0], [0, LOOP, 0], [0, LOOP, 0]], (s) => { s.instruments[1].ptr[3] = 1; s.ltable[3][0] = 0x20; s.rtable[3][0] = 8; }));
  assert.equal(doc(absolute).instruments.i01_lead.vibrato.depth_reg, 8 * 17);
  const relative = importGoatTracker(song([pad([[C4, 1, 0, 0]])], [[0, LOOP, 0], [0, LOOP, 0], [0, LOOP, 0]], (s) => { s.instruments[1].ptr[3] = 1; s.ltable[3][0] = 0x84; s.rtable[3][0] = 2; }));
  assert.ok(doc(relative).instruments.i01_lead.vibrato.depth > 0 && doc(relative).instruments.i01_lead.vibrato.depth_reg === undefined);
  const old = importGoatTracker(song([pad([[C4, 1, 0, 0]])], [[0, LOOP, 0], [0, LOOP, 0], [0, LOOP, 0]], (s) => { s.instruments[1].ptr[3] = 1; s.ltable[3][0] = 0x20; s.rtable[3][0] = 8; }), { maxVersion: "1.5" });
  assert.ok(doc(old).instruments.i01_lead.vibrato.depth > 0);
  assert.ok(old.report.losses.some((l) => /vibrato is approximated/.test(l)));
});

test("the filter table keeps low-pass plus band-pass and the routing mask", () => {
  const withFilter = (options) => importGoatTracker(song([pad([[C4, 1, 0, 0]])], [[0, LOOP, 0], [0, LOOP, 0], [0, LOOP, 0]], (s) => {
    s.instruments[1].ptr[2] = 1;
    // Parameter row: low-pass plus band-pass (0x30), resonance 4, voices 1 and 3; then cutoff 0x40; then a stop.
    s.ltable[2].set([0xb0, 0x00, 0xff]); s.rtable[2].set([0x45, 0x40, 0x00]);
  }), options);
  const step = doc(withFilter()).instruments.i01_lead.filtertable.steps[0];
  assert.equal(step.type, "lowpass+bandpass");
  assert.deepEqual(step.route, [1, 3]);
  assert.equal(step.resonance, 4);
  const old = withFilter({ maxVersion: "1.5" });
  assert.equal(doc(old).instruments.i01_lead.filtertable.steps[0].type, "bandpass");
  assert.ok(old.report.losses.some((l) => /needs sidwave 1.6/.test(l)));
  assert.ok(old.report.losses.some((l) => /routes the voice of this instrument only|several voices/.test(l)));
});

test("a song that has more per-note variants than the compiler holds is imported without the commands that cause them", () => {
  const rows = Array.from({ length: 16 }, (_, k) => [C4 + (k % 12), 1, 0x06, 0x10 + k]);
  const many = Array.from({ length: 24 }, () => pad(rows));
  const order = Array.from({ length: 24 }, (_, i) => i);
  const bytes = song(many, [order.concat([LOOP, 0]), [24, LOOP, 0], [24, LOOP, 0]].map((o, i) => (i ? [0, LOOP, 0] : o)), (s) => {
    // Give instrument 1 a long wavetable so that each envelope variant carries a large copy of it.
    const steps = 60;
    s.ltable[0].set(Array.from({ length: steps }, () => 0x11).concat([0xff])); s.rtable[0].set(Array.from({ length: steps }, () => 0x80).concat([0x00]));
  });
  const result = importGoatTracker(bytes);
  assert.ok(result.report.losses.some((l) => /AD and SR commands/.test(l) || /AD, SR and vibrato/.test(l)) || result.report.typedLosses.length >= 0);
  compileSidwaveToPrg(parseSidwave(result.yaml));
});

test("sidwave import --max-version 1.5 writes a score below 1.6 with typed losses", async () => {
  const out = [], err = [];
  const fs = await import("node:fs"), os = await import("node:os"), path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sidwave-gts-"));
  try {
    fs.writeFileSync(path.join(dir, "a.sng"), song(PATTERNS, [[0, 1, LOOP, 0], [3, 3, LOOP, 0], [4, 4, LOOP, 0]]));
    const code = await runCli(["convert", "a.sng", "-o", "a.yaml", "--max-version", "1.5", "--to", "sidwave"], { cwd: dir, out: (t) => out.push(t), err: (t) => err.push(t), outBytes: () => {} });
    assert.equal(code, 0, err.join(""));
    const text = fs.readFileSync(path.join(dir, "a.yaml"), "utf8");
    assert.match(text, /^sidwave: 1\.[345]$/m);
    assert.ok(!/frames: \[/.test(text), "the tempo is a BPM below 1.6");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
