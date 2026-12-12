import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import crypto from "node:crypto";
import path from "node:path";
import { parseMus, looksLikeMus, decodeWord, MusError } from "../src/interchange/sidplayerMus.js";
import * as musImport from "../src/interchange/musImport.js";
const { importMus, musNotes, musNoteDetails } = musImport;
// Looked up at call time, so that the tests also load (and fail by assertion) against sources without these functions.
const musVibrato = (...a) => musImport.musVibrato(...a), musPortamentoRate = (...a) => musImport.musPortamentoRate(...a), musFilterSweep = (...a) => musImport.musFilterSweep(...a);
import { InterchangeUsageError } from "../src/interchange/errors.js";
import { GridScoreError } from "../src/interchange/gridScore.js";
import { isTypedLoss, lossesFromText } from "../src/interchange/loss.js";
import { parseSidwave } from "../src/sidwave.js";
import { convert } from "../src/interchange/convert.js";
import { detectFormat, getFormat } from "../src/interchange/registry.js";
import { fuzz } from "./helpers/formatKit.mjs";
import { skipUnless } from "./helpers/differentialTools.mjs";
import { body, cmd, fixtures, note } from "./fixtures/mus/build.mjs";

const dir = new URL("./fixtures/mus/", import.meta.url);
const file = (name) => new Uint8Array(fs.readFileSync(new URL(name, dir)));
// Only the errors that the importer throws on purpose; a RangeError or TypeError from the runtime is a defect.
const typed = [MusError, InterchangeUsageError, GridScoreError];
const J = 60;

/** Notes as [pitch, startJiffies, endJiffies] -> the shape of musNotes. */
const jn = (voice, list) => list.map(([pitch, s, e]) => ({ voice, pitch, time: s / J, end: e / J }));
const close = (a, b) => Math.abs(a - b) < 1e-9;
function sameNotes(actual, expected) {
  assert.equal(actual.length, expected.length, `note count ${actual.length} != ${expected.length}`);
  const a = [...actual].sort((x, y) => x.voice - y.voice || x.time - y.time), e = [...expected].sort((x, y) => x.voice - y.voice || x.time - y.time);
  a.forEach((n, i) => assert.ok(n.voice === e[i].voice && n.pitch === e[i].pitch && close(n.time, e[i].time) && close(n.end, e[i].end), `note ${i}: ${JSON.stringify(n)} != ${JSON.stringify(e[i])}`));
}
/** F1 of the notes of a compiled import against an expected list: same pitch, onset within 75 ms. */
function f1(actual, expected) {
  const used = new Set();
  let hit = 0;
  for (const n of actual) {
    const k = expected.findIndex((e, i) => !used.has(i) && e.pitch === n.pitch && Math.abs(e.time - n.time) <= 0.075);
    if (k >= 0) { used.add(k); hit++; }
  }
  const p = hit / actual.length, r = hit / expected.length;
  return p + r === 0 ? 0 : 2 * p * r / (p + r);
}
async function compiledNotes(name) {
  const result = await convert(file(name), { to: "events", inputName: name });
  return JSON.parse(Buffer.from(result.output).toString()).voices.flatMap((v) => v.notes.map((n) => ({ pitch: n.pitch, time: n.on.time })));
}

// Hand-computed note lists. Tempo 144: a whole note lasts 144 jiffies (1/60 s); a quarter note 36.
const DURATIONS = [
  ...jn(0, [[60, 0, 144], [62, 144, 216], [64, 216, 252], [65, 252, 270], [67, 270, 279], [69, 279, 283.5], [71, 283.5, 285.75],
    [72, 321.75, 375.75], [74, 375.75, 407.25], [60, 416.25, 428.25], [62, 428.25, 440.25], [64, 440.25, 452.25]]),
  ...jn(1, [[49, 0, 36], [46, 36, 72], [54, 72, 144], [57, 144, 180], [55, 180, 216], [84, 216, 252], [24, 252, 288]]),
  ...jn(2, [[64, 0, 18], [67, 18, 36], [69, 54, 63], [72, 63, 72], [76, 72, 108]]),
];
const quarters = (voice, pitches, start = 0) => pitches.map((p, i) => ({ voice, pitch: p, time: (start + 36 * i) / J, end: (start + 36 * (i + 1)) / J }));
const ENVELOPE = [...quarters(0, [60, 62, 64, 65, 67, 69, 71]), ...quarters(1, [48, 50, 52, 53, 55, 57]), ...quarters(2, [60, 62, 64, 65])];
const SPARSE = jn(0, [[60, 0, 36], [64, 72, 108], [67, 108, 180]]);

test("committed fixtures are the bytes of the builder", () => {
  for (const [name, bytes] of Object.entries(fixtures())) assert.deepEqual(file(name), bytes, name);
});

test("reader: header, three streams, text lines and the stereo body", () => {
  const f = parseMus(file("durations.mus"));
  assert.equal(f.parts.length, 1);
  assert.equal(f.parts[0].loadAddress, 0x2801);
  assert.equal(f.parts[0].voices.length, 3);
  assert.deepEqual(f.parts[0].text, ["DURATIONS AND PITCHES", "HAND BUILT BY SIDWAVE", "TEST FIXTURE"]);
  assert.equal(parseMus(file("stereo.mus")).parts.length, 2);
  assert.deepEqual(parseMus(file("stereo.mus")).parts[1].text, ["SECOND CHIP"]);
  assert.equal(parseMus(file("stereo-pair.str")).parts.length, 1);
  // Text: PETSCII upper case letters and control codes.
  const raw = body([[], [], []], []);
  const withText = Uint8Array.from([...raw.subarray(0, raw.length - 1), 0xc1, 0xc2, 0x93, 0x20, 0x31, 0x0d, 0x0d, 0x00]);
  assert.deepEqual(parseMus(withText).parts[0].text, ["AB 1"]);
  // A text block without the final zero byte is read to the end of the file.
  assert.deepEqual(parseMus(Uint8Array.from([...raw.subarray(0, raw.length - 1), 0x58, 0x59])).parts[0].text, ["XY"]);
});

test("reader: every command word decodes to its mnemonic and value", () => {
  const d = (words) => { const [b1, b2] = words; const op = decodeWord(b1, b2); return op.op === "cmd" ? `${op.name}:${op.value}` : `note:${op.midi}`; };
  const table = [
    [cmd.atk(9), "atk:9"], [cmd.sus(14), "sus:14"], [cmd.dcy(5), "dcy:5"], [cmd.rls(11), "rls:11"], [cmd.wav(5), "wav:5"], [cmd.fm(6), "fm:6"], [cmd.vol(13), "vol:13"], [cmd.res(8), "res:8"],
    [cmd.def(3), "def:3"], [cmd.def(20), "def:20"], [cmd.cal(7), "cal:7"], [cmd.cal(23), "cal:23"], [cmd.tal(), "tal:0"], [cmd.end(), "end:0"], [cmd.hlt(), "hlt:0"],
    [cmd.bmp(true), "bmp:0"], [cmd.flt(true), "flt:1"], [cmd.flt(false), "flt:0"], [cmd.rng(true), "rng:1"], [cmd.snc(false), "snc:0"], [cmd.fx(true), "fx:1"], [cmd.v3off(true), "v3off:1"], [cmd.lfo(true), "lfo:1"], [cmd.pv(false), "pv:0"],
    [cmd.rup(9), "rup:9"], [cmd.rdn(4), "rdn:4"], [cmd.src(2), "src:2"], [cmd.dst(1), "dst:1"], [cmd.dst(0), "dst:0"], [cmd.dst(3), "dst:3"], [[0x01, 0x9f], "unknown:159"],
    [cmd.tem(144), "tem:144"], [cmd.tem(0), "tem:256"], [cmd.utl(7), "utl:7"], [cmd.pnt(8), "pnt:8"], [cmd.hed(3), "hed:3"], [cmd.flg(2), "flg:2"], [cmd.ps(-4), "ps:-4"], [cmd.fs(5), "fs:5"], [cmd.vdp(40), "vdp:40"], [cmd.vrt(8), "vrt:8"],
    [cmd.aut(-1), "aut:-1"], [cmd.aux(3), "aux:3"], [cmd.pvd(9), "pvd:9"], [cmd.pvr(2), "pvr:2"], [cmd.max(255), "max:255"], [cmd.utv(6), "utv:6"],
    [cmd.tps(12), "tps:12"], [cmd.tps(-3), "tps:-3"], [cmd.tps(95), "tps:95"], [cmd.tps(-95), "tps:-95"], [cmd.tps(5), "tps:5"],
    [cmd.pw(2048), "pw:2048"], [cmd.pw(4095), "pw:4095"], [cmd.fc(77), "fc:77"], [cmd.rtp(4), "rtp:4"], [cmd.hld(9), "hld:9"], [cmd.sca(-2), "sca:-2"], [cmd.mea(700), "mea:700"], [cmd.jif(300), "jif:300"],
    [cmd.dtn(100), "dtn:100"], [cmd.dtn(-100), "dtn:-100"], [cmd.por(16383), "por:16383"], [cmd.por(200), "por:200"],
    [[0x01, 0x6f], "unknown:111"], [[0x05, 0x00], "unknown:1280"], [[0x8e, 0x01], "unknown:36353"],
  ];
  for (const [words, expected] of table) assert.equal(d(words), expected);
});

test("reader: notes decode octave, accidental, dots, triplet, tie and the utility lengths", () => {
  const n = (words) => decodeWord(words[0], words[1]);
  assert.equal(n(note("C4", "q")).midi, 60);
  assert.equal(n(note("A4", "q")).midi, 69);
  assert.equal(n(note("F#3", "q")).midi, 54);
  assert.equal(n(note("Bb2", "q")).midi, 46);
  assert.equal(n(note("R", "q")).midi, undefined);
  assert.deepEqual(n(note("C4", "q", { dot: 1 })).length, { kind: "fraction", denominator: 4, dots: 1, triplet: false });
  assert.deepEqual(n(note("C4", "e", { dot: 2 })).length, { kind: "fraction", denominator: 8, dots: 2, triplet: false });
  assert.deepEqual(n(note("C4", "e", { triplet: true })).length, { kind: "fraction", denominator: 8, dots: 0, triplet: true });
  assert.deepEqual(n(note("C4", "x")).length, { kind: "fraction", denominator: 64, dots: 0, triplet: false });
  assert.equal(n(note("C4", "u")).length.kind, "utility");
  assert.equal(n(note("C4", "v")).length.kind, "utilityVoice");
  assert.equal(n([0x00, 0x91]).length.kind, "absolute");
  assert.equal(n(note("C4", "q", { tie: true })).tie, true);
});

test("reader: other files are typed errors", () => {
  const good = file("sparse.mus");
  assert.ok(looksLikeMus(good));
  assert.ok(!looksLikeMus(new Uint8Array(5)));
  assert.ok(!looksLikeMus(new Uint8Array(40)));
  assert.throws(() => parseMus(new Uint8Array(3)), MusError);
  assert.throws(() => parseMus(good.subarray(0, good.length - 12)), /halt command/);
  const oddLength = Uint8Array.from(good); oddLength[2] += 1;
  assert.throws(() => parseMus(oddLength), MusError);
  const wrongHalt = Uint8Array.from(good); wrongHalt[8 + (good[2] | (good[3] << 8)) - 1] = 0x4e;
  assert.throws(() => parseMus(wrongHalt), MusError);
  const tooLong = Uint8Array.from(good); tooLong[7] = 0xff;
  assert.throws(() => parseMus(tooLong), MusError);
});

test("interpreter: durations, dots, triplets, accidentals and utility lengths give the hand-computed notes", () => {
  sameNotes(musNotes(file("durations.mus")), DURATIONS);
  sameNotes(musNotes(file("sparse.mus")), SPARSE);
});

test("interpreter: phrases, nested repeats, a tempo change and unresolvable commands", () => {
  const notes = musNotes(file("phrases.mus"));
  const v1 = notes.filter((n) => n.voice === 0);
  assert.deepEqual(v1.map((n) => n.pitch), [60, 64, 67, 60, 64, 67, 62, 64, 62, 64, 72, 72, 67, 72, 72, 67, 69, 69, 60, 62]);
  // After TEM 72 a quarter note lasts 18 jiffies and a half note 36.
  const last = v1.slice(-2);
  assert.ok(close((last[0].end - last[0].time) * J, 18) && close((last[1].end - last[1].time) * J, 36));
  // Voice 2 calls phrase 2 before it is defined (ignored), then plays it inline and by call.
  assert.deepEqual(notes.filter((n) => n.voice === 1).map((n) => n.pitch), [48, 52, 55, 52, 55]);
  assert.ok(close(notes.find((n) => n.voice === 1).time * J, 144));
  // Voice 3: three repeats, one stray tail, one undefined call.
  assert.deepEqual(notes.filter((n) => n.voice === 2).map((n) => n.pitch), [36, 36, 36, 38]);
});

test("interpreter: ties merge equal pitches and slur different ones; transposition and detune", () => {
  const notes = musNotes(file("expression.mus"));
  const v2 = notes.filter((n) => n.voice === 1);
  assert.deepEqual(v2.map((n) => n.pitch), [48, 55, 48, 52, 55, 60, 50]);
  assert.ok(close((v2[5].end - v2[5].time) * J, 72), "two tied C4 quarter notes are one half note");
  assert.deepEqual(notes.filter((n) => n.voice === 2).map((n) => n.pitch), [60, 57, 65, 60]);
});

test("import: the notes of the compiled score match the hand-computed lists (F1 >= 0.95)", async () => {
  for (const [name, expected] of [["durations.mus", DURATIONS], ["envelope.mus", ENVELOPE], ["sparse.mus", SPARSE]]) {
    const score = f1(await compiledNotes(name), expected);
    assert.ok(score >= 0.95, `${name}: F1 ${score}`);
  }
});

test("import: instruments carry envelope, waveform, pulse width, ring and sync; volume becomes the note level", () => {
  const r = importMus(file("envelope.mus"));
  const doc = parseSidwave(r.yaml);
  const names = Object.values(doc.instruments).map((n) => n.waveform);
  for (const w of ["tri", "saw", "tri+saw", "noise", "tri+pulse", "saw+pulse", "tri+saw+pulse", "pulse"]) assert.ok(names.includes(w), w);
  assert.match(r.yaml, /pulse_width: 1024/);
  assert.match(r.yaml, /pulse_width: 3000/);
  assert.match(r.yaml, /adsr: \[1, 2, 10, 3\]/);
  assert.match(r.yaml, /ring: true/);
  assert.match(r.yaml, /sync: true/);
  // Volume 12, then two bumps down, one up, 15 and 7: levels 12 11 10 11 15 7; the voice level is the most common one.
  for (const level of [12, 10, 15, 7]) assert.match(r.yaml, new RegExp(`level: ${level}\\b`));
  assert.equal(r.report.stereo, false);
  assert.equal(r.report.voices.length, 3);
});

test("import: vibrato, portamento, legato from ties and transposition", () => {
  const r = importMus(file("expression.mus"));
  assert.match(r.yaml, /vibrato: \{depth: 1\.24, rate: 1\.88\}/); // VDP 40, VRT 8 on middle C: +-320 register units, period 32 jiffies
  assert.match(r.yaml, /legato: true, portamento: \d+/);
  assert.match(r.yaml, /\{note: G3, legato: true\}/);
  assert.equal(r.report.voices[0].vibrato, 1);
  assert.equal(r.report.voices[1].portamento, 1);
  assert.equal(r.report.voices[1].tied, 1);
  assert.match(r.yaml, /groove: C4 ~ A3 ~ F4 ~ C4/);
});

test("import: the filter becomes a filter table; unsupported commands are typed losses", () => {
  const r = importMus(file("lost.mus"));
  assert.match(r.yaml, /filtertable:/);
  assert.match(r.yaml, /cutoff: 800\s+resonance: 9\s+type: lowpass/);
  assert.match(r.yaml, /type: all/);
  const by = Object.fromEntries(r.losses.map((l) => [l.code, l]));
  assert.equal(by["mus.command.approx"].severity, "approx");
  assert.match(by["mus.command.approx"].message, /F-C \(2\), F-M \(3\), F-S \(1\), FLT \(1\), RES \(1\)/);
  assert.equal(by["mus.command.dropped"].severity, "lost");
  for (const name of ["3-O", "AUT", "DST", "F-X", "HLD", "LFO", "MAX", "P-S", "P&V", "PNT", "PVD", "PVR", "RDN", "RTP", "RUP", "SCA", "SRC"]) assert.match(by["mus.command.dropped"].message, new RegExp(`${name.replace("&", "&")} \\(1\\)`));
  assert.equal(by["mus.markers.ignored"].severity, "info");
  assert.equal(by["mus.structure.ignored"].severity, "lost");
  assert.ok(r.losses.every((l) => isTypedLoss(l) && l.code.startsWith("mus.")), "every loss is typed with a mus.* code");
  assert.ok(lossesFromText("read", r.losses).every((l) => l.stage === "read" && l.code.startsWith("mus.")), "the hub keeps the typed code and severity");
  assert.equal(r.report.commands["F-C"], 2);
});

test("import: a stereo song has 6 voices on 2 SIDs, as one file or as a MUS and a STR file", () => {
  const r = importMus(file("stereo.mus"));
  const doc = parseSidwave(r.yaml);
  assert.equal(doc.voices.length, 6);
  assert.equal(doc.sids.length, 2);
  assert.equal(r.report.stereo, true);
  assert.deepEqual(r.report.voices.map((v) => v.sid), [1, 1, 1, 2, 2, 2]);
  assert.equal(importMus(file("stereo-pair.mus"), { stereo: file("stereo-pair.str") }).yaml, r.yaml);
  assert.equal(importMus(file("stereo.mus"), { stereo: file("stereo-pair.str") }).yaml, r.yaml, "a companion is ignored when the file is already stereo");
  assert.equal(parseSidwave(importMus(file("stereo-pair.str")).yaml).voices.length, 3);
  assert.equal(parseSidwave(importMus(file("stereo-pair.mus")).yaml).voices.length, 3);
  sameNotes(musNotes(file("stereo.mus")).filter((n) => n.voice >= 3), [...jn(3, [[76, 0, 36], [77, 36, 72]]), ...jn(4, [[67, 0, 36], [69, 36, 72]]), ...jn(5, [[48, 0, 72]])]);
});

test("import: title, credits, mode, grid and validation options", () => {
  const r = importMus(file("durations.mus"), { title: "Mine", mode: "NTSC", grid: 0.25, validate: false });
  assert.match(r.yaml, /^title: Mine$/m);
  assert.match(r.yaml, /mode: NTSC/);
  assert.equal(r.report.gridBeats, 0.25);
  assert.deepEqual(r.report.credits, ["DURATIONS AND PITCHES", "HAND BUILT BY SIDWAVE", "TEST FIXTURE"]);
  const auto = importMus(file("durations.mus"));
  assert.match(auto.yaml, /^title: DURATIONS AND PITCHES$/m);
  assert.match(auto.yaml, /^author: HAND BUILT BY SIDWAVE$/m);
  assert.match(auto.yaml, /# Credit: TEST FIXTURE/);
  assert.equal(auto.report.tempo.initial, 144);
  assert.equal(auto.report.tempo.bpm, 100);
  assert.throws(() => importMus(file("durations.mus"), { grid: 0.3 }), /grid must/);
  assert.throws(() => importMus(file("durations.mus"), { grid: 100 }), /grid must/);
  const untitled = importMus(body([[cmd.tem(144), cmd.atk(0), cmd.wav(1), note("C4", "q")], [], []]));
  assert.match(untitled.yaml, /title: Imported Sidplayer song/);
});

test("import: a song without notes, runaway repeats and oversized songs are typed errors", () => {
  assert.throws(() => importMus(body([[], [], []])), /no notes/);
  assert.throws(() => importMus(body([[cmd.hed(255), cmd.hed(255), cmd.hed(255), cmd.hed(255), note("C4", "x"), cmd.tal(), cmd.tal(), cmd.tal(), cmd.tal()], [], []])), MusError);
  assert.throws(() => importMus(body([[cmd.hed(255), cmd.hed(255), cmd.hed(255), note("C4", "x"), cmd.tal(), cmd.tal(), cmd.tal()], [], []])), /more than/);
  assert.throws(() => importMus(body([[cmd.tem(0), cmd.hed(255), cmd.hed(255), note("C4", "w"), cmd.tal(), cmd.tal()], [], []])), /bars/);
  const deep = [];
  for (let i = 0; i < 40; i++) deep.push(cmd.hed(1));
  deep.push(note("C4", "q"));
  for (let i = 0; i < 40; i++) deep.push(cmd.tal());
  const r = importMus(body([deep, [], []]));
  assert.ok(r.losses.some((l) => l.code === "mus.structure.ignored" && /nested too deeply/.test(l.message)));
  const calls = [cmd.def(0), cmd.cal(0), note("C4", "q"), cmd.end(), cmd.cal(0)];
  assert.ok(importMus(body([calls, [], []])).losses.some((l) => /nested too deeply/.test(l.message)));
  assert.throws(() => importMus(body([[cmd.tem(0), note("C4", "w"), ...Array(4200).fill(note("D4", "w"))], [], []])), /bars|cells/);
});

test("import: tempo outside the SIDWave range, octave shifts, merged notes and too many instruments", () => {
  // A tempo value of 4 is 3600 quarter notes per minute: SIDWave counts a beat of 32 quarter notes.
  const fast = importMus(body([[cmd.tem(4), cmd.utl(60), cmd.wav(1), cmd.atk(0), note("C4", "u")], [], []]));
  assert.equal(fast.report.tempo.beatsPerSidwaveBeat, 32);
  assert.ok(!fast.losses.some((l) => l.code === "mus.tempo.clamped"));
  assert.ok(Math.abs(musNotes(body([[cmd.tem(4), cmd.utl(60), note("C4", "u")], [], []]))[0].end - 1) < 1e-9);
  // A tempo value of 1 needs more than 64 quarter notes per SIDWave beat, which is outside the SIDWave tempo range.
  const extreme = importMus(body([[cmd.tem(1), cmd.utl(255), cmd.wav(1), cmd.atk(0), note("C4", "u")], [], []]), { validate: false });
  assert.equal(extreme.report.tempo.beatsPerSidwaveBeat, 64);
  assert.ok(extreme.losses.some((l) => l.code === "mus.tempo.clamped"));
  const mid = importMus(body([[cmd.tem(20), cmd.wav(1), note("C4", "w"), cmd.tem(8), note("D4", "w")], [], []]));
  assert.ok(mid.report.tempo.beatsPerSidwaveBeat >= 1);
  const high = importMus(body([[cmd.tem(144), cmd.wav(1), cmd.tps(95), note("C6", "q"), note("C1", "q"), cmd.tps(-95), note("C1", "q")], [], []]));
  assert.ok(high.losses.some((l) => l.code === "mus.pitch.octave"));
  const crowded = importMus(body([[cmd.tem(144), cmd.wav(1), note("C4", "x"), note("D4", "x"), note("E4", "x"), note("F4", "q")], [], []]), { grid: 1 });
  assert.ok(crowded.losses.some((l) => l.code === "mus.notes.merged"));
  const words = [cmd.tem(144)];
  for (let i = 0; i < 70; i++) words.push(cmd.wav(1 + (i % 7)), cmd.atk(i % 16), cmd.dcy(Math.floor(i / 16)), cmd.sus(i % 3 === 0 ? 15 : 8), note("C4", "e"));
  const many = importMus(body([words, [], []]));
  assert.ok(many.report.instruments <= 63);
  const dropped = [cmd.tem(144)];
  for (let i = 0; i < 70; i++) dropped.push(cmd.wav(1 + (i % 7)), cmd.atk(i % 16), cmd.dcy(Math.floor(i / 16) % 16), cmd.sus(Math.floor(i / 7) % 16), cmd.rls(Math.floor(i / 3) % 16), note("C4", "e"));
  const lots = importMus(body([dropped, [], []]));
  assert.ok(lots.report.instruments <= 63);
  assert.ok(lots.losses.some((l) => l.code === "mus.instrument.merged"));
});

test("import: a vibrato that SIDWave rejects is dropped with a loss and the notes stay", () => {
  // A#7 is the highest note that SIDWave plays; a vibrato of 6 semitones on it would leave the SID frequency range.
  const words = [cmd.tem(144), cmd.wav(1), cmd.vdp(255), cmd.vrt(255), note("A#7", "q"), note("C4", "q")];
  const r = importMus(body([words, [], []]));
  const dropped = r.losses.find((l) => l.code === "mus.feature.dropped");
  assert.ok(dropped, JSON.stringify(r.losses.map((l) => l.code)));
  assert.equal(dropped.severity, "lost");
  assert.match(dropped.message, /vibratos/);
  assert.doesNotMatch(r.yaml, /vibrato/);
  assert.match(r.yaml, /A#7/);
  assert.match(r.yaml, /C4/);
  // The same song without the vibrato commands imports without that loss.
  const plain = importMus(body([[cmd.tem(144), cmd.wav(1), note("A#7", "q"), note("C4", "q")], [], []]));
  assert.ok(!plain.losses.some((l) => l.code === "mus.feature.dropped"));
});

test("interpreter: the tempo is shared by the voices of a player and a phrase can be called by another voice", () => {
  const n = (bytes) => musNoteDetails(bytes);
  // Voice 1 changes the tempo at jiffy 36; voice 2 sets none and follows it. The quarter notes of voice 2 are 36, 18 and 18 jiffies.
  const shared = n(body([[cmd.tem(144), note("C4", "q"), cmd.tem(72), note("D4", "q")], [note("E4", "q"), note("F4", "q"), note("G4", "q")], []]));
  sameNotes(shared.filter((x) => x.voice === 1), jn(1, [[64, 0, 36], [65, 36, 54], [67, 54, 72]]));
  // A phrase that voice 1 defines (transposition and attack) is used by voice 2, which calls it at the start.
  const call = n(body([[cmd.def(1), cmd.tps(12), cmd.atk(5), cmd.end(), note("C4", "q")], [cmd.cal(1), note("C4", "q")], []]));
  assert.equal(call.find((x) => x.voice === 0).pitch, 72);
  const other = call.find((x) => x.voice === 1);
  assert.equal(other.pitch, 72);
  assert.equal(other.adsr[0], 5);
  // The player defaults: pulse wave, pulse width 2048 and the envelope 2/0/15/5.
  const fresh = n(body([[note("C4", "q")], [], []]))[0];
  assert.deepEqual([fresh.wave, fresh.pulseWidth, ...fresh.adsr], [4, 2048, 2, 0, 15, 5]);
  // The second chip of a stereo song has its own phrase table and its own tempo.
  const stereo = Uint8Array.from([...body([[cmd.def(1), cmd.tps(12), cmd.end(), cmd.tem(72)], [], []]), ...body([[cmd.cal(1), note("C4", "q")], [], []])]);
  const second = n(stereo).find((x) => x.voice === 3);
  assert.equal(second.pitch, 60, "the phrase of the first chip is not visible to the second chip");
  assert.ok(close(second.end * J, 36), "the tempo of the first chip does not apply to the second");
});

test("interpreter: a definition nested in another definition ends with its own END", () => {
  const words = [cmd.def(0), cmd.def(3), note("C4", "q"), cmd.end(), note("D4", "q"), cmd.end(), cmd.cal(0), cmd.cal(3)];
  const pitches = musNotes(body([words, [], []])).map((x) => x.pitch);
  // Inline: C4 D4. Call of phrase 0 (starts at the inner DEF): C4 D4. Call of phrase 3: C4.
  assert.deepEqual(pitches, [60, 62, 60, 62, 60]);
});

test("interpreter: JIF changes the length of the jiffy of the whole player", () => {
  const seconds = (jif) => musNotes(body([[cmd.tem(144), ...(jif === undefined ? [] : [cmd.jif(jif)]), note("C4", "w")], [], []]))[0].end;
  assert.ok(close(seconds(), 144 / 60));
  assert.ok(close(seconds(10), 144 * (1 + 40 / 256) / 60), "JIF 10 makes the jiffy 15.6 % longer");
  assert.ok(close(seconds(248), 144 * (1 - 32 / 256) / 60), "JIF 248 (a negative low byte) makes it 12.5 % shorter");
  assert.ok(close(seconds(1022), 144 * (1 - 5 / 256) / 60), "the two high bits are the low bits of the number");
  assert.ok(close(seconds(766), 144 * (1 - 6 / 256) / 60));
  // A voice that sets no JIF is slowed down too, and the tempo of the score follows.
  const two = musNotes(body([[cmd.jif(10), note("C4", "q")], [note("E4", "q")], []]));
  assert.ok(close(two.find((x) => x.voice === 1).end, 36 * (1 + 40 / 256) / 60));
  const r = importMus(body([[cmd.tem(144), cmd.jif(10), note("C4", "w")], [], []]));
  assert.ok(Math.abs(r.report.tempo.bpm - 100 / (1 + 40 / 256)) < 0.01, `${r.report.tempo.bpm}`);
});

test("import: volume 0 silences a note; a volume that changes while a note sounds is a typed loss", () => {
  const silent = importMus(body([[cmd.tem(144), cmd.wav(1), cmd.vol(0), note("C4", "q"), cmd.vol(15), note("D4", "q")], [], []]));
  const loss = silent.losses.find((l) => l.code === "mus.volume.silent");
  assert.equal(loss.severity, "lost");
  assert.equal(loss.count, 1);
  assert.doesNotMatch(silent.yaml, /C4/);
  assert.match(silent.yaml, /D4/);
  assert.equal(silent.report.voices[0].notes, 1);
  // Voice 2 changes the volume at jiffy 36, while the whole note of voice 1 sounds; a later change to 0 counts too.
  const moving = importMus(body([[cmd.tem(144), cmd.wav(1), cmd.vol(15), note("C4", "w")], [note("R", "q"), cmd.vol(7), note("R", "q"), cmd.vol(0), note("E4", "q")], []]));
  const approx = moving.losses.find((l) => l.code === "mus.volume.approx");
  assert.equal(approx.severity, "approx");
  assert.equal(approx.count, 1);
  assert.match(moving.yaml, /C4/);
  const steady = importMus(body([[cmd.tem(144), cmd.wav(1), cmd.vol(9), note("C4", "q"), cmd.bmp(true), note("D4", "q")], [], []]));
  assert.ok(!steady.losses.some((l) => l.code.startsWith("mus.volume")), "a volume change between notes is exact");
});

test("import: a long song does not overflow the stack (about 200,000 notes)", () => {
  const voice = [cmd.tem(144), cmd.hed(255), cmd.hed(255), note("C4", "x"), cmd.tal(), cmd.tal()];
  const bytes = body([voice, voice, voice]);
  assert.equal(musNotes(bytes).length, 3 * 255 * 255);
  const r = importMus(bytes, { validate: false });
  assert.equal(r.report.quantisation.notes, 3 * 255 * 255);
  assert.ok(r.report.bars > 1000);
});

test("registry: detection by content, read, describe, source notes and verification against the source", async () => {
  for (const name of ["durations.mus", "envelope.mus", "stereo.mus", "sparse.mus"]) {
    const found = detectFormat(file(name), name);
    assert.equal(found.best?.id, "mus", name);
  }
  assert.equal(detectFormat(file("durations.mus"), "x.str").best?.id, "mus");
  const format = getFormat("sidplayer");
  assert.equal(format.id, "mus");
  assert.equal(format.describe(file("stereo.mus")).stereo, true);
  assert.equal(format.describe(file("durations.mus")).voices, 3);
  assert.throws(() => format.describe(new Uint8Array(20)), InterchangeUsageError);
  assert.equal(format.sourceNotes(file("durations.mus")).length, DURATIONS.length);
  for (const to of ["sidwave", "midi", "goattracker", "sidwizard"]) {
    const result = await convert(file("durations.mus"), { to, inputName: "durations.mus", ...(to === "midi" ? { verify: true } : {}) });
    assert.ok(result.output.length > 0, to);
    if (to === "midi") assert.ok(result.metrics.sourceVsOutput.noteF1PitchOnly >= 0.95, JSON.stringify(result.metrics.sourceVsOutput));
  }
  const custom = await convert(file("durations.mus"), { to: "sidwave", inputName: "durations.mus", title: "Custom", grid: 0.25, mode: "NTSC" });
  const customText = Buffer.from(custom.output).toString();
  assert.match(customText, /^title: Custom$/m);
  assert.match(customText, /mode: NTSC/);
  assert.match(customText, /length: 0\.25/);
  const stereo = await convert(file("stereo.mus"), { to: "sidwave", inputName: "stereo.mus" });
  assert.equal(parseSidwave(Buffer.from(stereo.output).toString()).voices.length, 6);
  assert.ok(stereo.losses.every((l) => l.code !== "note"));
});

test("fuzz: 1500 mutated files give a result or a typed error", () => {
  const r = fuzz({ seed: 77, cases: 1500, base: [file("durations.mus"), file("phrases.mus"), file("stereo.mus")], parse: (b) => importMus(b, { validate: false }), typed, limitMs: 3000 });
  assert.equal(r.accepted + r.rejected, 1500);
  assert.ok(r.accepted > 0 && r.rejected > 0);
});

// The Compute!'s Gazette Sidplayer Collection (CGSC) is third-party content and is not committed. Point SIDWAVE_CGSC_DIR at a
// directory that holds .mus files (with their .str files next to them) to import 200 of them. The pinned songs of the
// differential job (SIDWAVE_CGSC_PINNED_DIR) serve as the directory when SIDWAVE_CGSC_DIR is not set.
const CGSC = process.env.SIDWAVE_CGSC_DIR ?? process.env.SIDWAVE_CGSC_PINNED_DIR ?? "";
function walk(root) {
  const out = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const p = path.join(root, entry.name);
    if (entry.isDirectory()) out.push(...walk(p)); else if (/\.mus$/i.test(entry.name)) out.push(p);
  }
  return out;
}
test("CGSC: 200 random files import without untyped errors", { skip: skipUnless("SIDWAVE_CGSC_PINNED_DIR", Boolean(CGSC) && fs.existsSync(CGSC), "set SIDWAVE_CGSC_DIR to a CGSC directory"), timeout: 600_000 }, () => {
  const files = walk(CGSC).sort();
  let seed = 12345;
  const next = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed; };
  // The low bits of this generator have a short period; the high bits reach every file also when there are only a few.
  const picked = new Set();
  while (picked.size < Math.min(200, files.length)) picked.add(files[(next() >>> 8) % files.length]);
  let ok = 0, refused = 0;
  for (const p of picked) {
    const sibling = [".str", ".STR"].map((e) => p.replace(/\.mus$/i, e)).find((q) => fs.existsSync(q));
    try {
      importMus(new Uint8Array(fs.readFileSync(p)), sibling ? { stereo: new Uint8Array(fs.readFileSync(sibling)) } : {});
      ok++;
    } catch (error) {
      assert.ok(typed.some((t) => error instanceof t), `${p}: untyped ${error?.stack}`);
      refused++;
    }
  }
  console.log(`# CGSC: ${ok} imported, ${refused} refused with a typed error, of ${picked.size} (${os.hostname() ? "local" : ""})`);
  assert.ok(ok > 0);
});

// ---- ground truth: real CGSC songs against libsidplayfp ----------------------------------------------------------------
// The fixtures above are written by test/fixtures/mus/build.mjs from the same reading of the format as the importer, so
// they cannot show that the reading is right. These tests compare the importer with libsidplayfp, which plays MUS and STR
// files with the original Sidplayer player: the gate rises and the frequency registers of its SID writes are the reference.
// The songs are third-party content. They are listed with their SHA-256 in the "cgsc" entry of
// test/fixtures/differential.lock.json and are not committed. scripts/fetch-differential-tools.mjs downloads them and sets
// SIDWAVE_CGSC_PINNED_DIR (the differential CI job does this, and the tests then must not be skipped). Every file is
// checked against its hash again before it is used.
const lock = JSON.parse(fs.readFileSync(new URL("./fixtures/differential.lock.json", import.meta.url), "utf8")).entries.cgsc;
const PINNED_DIR = process.env.SIDWAVE_CGSC_PINNED_DIR ?? "";
const pinnedSkip = skipUnless("SIDWAVE_CGSC_PINNED_DIR", PINNED_DIR !== "" && lock.files.every((f) => fs.existsSync(path.join(PINNED_DIR, f.name))), "run scripts/fetch-differential-tools.mjs and set SIDWAVE_CGSC_PINNED_DIR");
const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

async function pinnedFiles() {
  const files = new Map();
  for (const entry of lock.files) {
    const bytes = fs.readFileSync(path.join(PINNED_DIR, entry.name));
    assert.equal(sha256(bytes), entry.sha256, `${entry.name} does not match its pinned SHA-256`);
    files.set(entry.name, new Uint8Array(bytes));
  }
  return files;
}

/** Songs of the lock file: a MUS file, with its STR file appended when there is one (the combined layout that libsidplayfp accepts). */
// Songs pinned for the portamento measurement only: their glides start from the previous pitch, which these two tests do not model.
const GLIDE_SONGS = new Set(["A_Brown/Glass_Onion.mus"]);

function pinnedSongs(files) {
  return lock.files.filter((f) => f.name.endsWith(".mus")).map((f) => {
    const mus = files.get(f.name), str = files.get(f.name.replace(/\.mus$/, ".str"));
    return { name: f.name, bytes: str ? Uint8Array.from([...mus, ...str]) : mus };
  });
}

const CLOCK = 985248; // the PAL clock of the trace
const SIDPLAYER_CLOCK = 1022727; // the frequency table of the Sidplayer is tuned for the NTSC clock

/** Gate rises of a trace: voice, time, and the frequency, envelope and waveform registers shortly after the rise. */
async function referenceNotes(bytes, seconds) {
  const { createLibsidplayfpEngine } = await import("../src/engine/libsidplayfp.js");
  const trace = await createLibsidplayfpEngine({ emulation: "sidlite" }).trace({ sid: bytes, seconds });
  const rec = trace.records;
  const shadow = new Map(), gate = new Map(), notes = [], open = [];
  for (let i = 0; i < trace.count; i++) {
    const chip = rec[i * 4], address = rec[i * 4 + 1], value = rec[i * 4 + 2], cycle = rec[i * 4 + 3];
    if (address >= 21) continue;
    const voice = chip * 3 + Math.floor(address / 7), register = address % 7;
    const regs = shadow.get(voice) ?? shadow.set(voice, [0, 0, 0, 0, 0, 0, 0]).get(voice);
    regs[register] = value;
    if (register === 4) {
      const on = (value & 1) === 1;
      if (on && !gate.get(voice)) { const n = { voice, time: (cycle - trace.originCycle) / CLOCK, cycle }; notes.push(n); open.push(n); }
      gate.set(voice, on);
    }
    // The frequency is written together with the gate or a few cycles later; read it 3000 cycles after the rise.
    for (let k = open.length - 1; k >= 0; k--) {
      const n = open[k];
      if (cycle - n.cycle <= 3000) continue;
      const r = shadow.get(n.voice);
      const reg = r[0] | (r[1] << 8);
      n.pitch = reg ? Math.round(69 + 12 * Math.log2(reg * SIDPLAYER_CLOCK / 16777216 / 440)) : 0;
      n.ad = r[5]; n.sr = r[6]; n.wave = r[4] >> 4; n.pulseWidth = r[2] | ((r[3] & 15) << 8);
      open.splice(k, 1);
    }
  }
  return notes.filter((n) => n.pitch !== undefined);
}

const WINDOW = 30; // seconds compared per song
const ONSET = 0.08; // the Sidplayer starts 35 ms after the trace origin; a jiffy is 17 ms

test("real CGSC songs: the notes, pitches, envelopes and waveforms of the importer equal the reference", { skip: pinnedSkip, timeout: 600_000 }, async () => {
  const files = await pinnedFiles();
  const songs = pinnedSongs(files).filter((s) => !GLIDE_SONGS.has(s.name));
  assert.ok(songs.length >= 10);
  let totals = { ref: 0, mine: 0, hit: 0, pitch: 0, pitchChecked: 0, envelope: 0, envelopeChecked: 0, wave: 0, pulseWidth: 0 };
  for (const song of songs) {
    const mine = musNoteDetails(song.bytes).filter((n) => !n.legato && n.time < WINDOW - 0.3);
    const ref = (await referenceNotes(song.bytes, WINDOW)).filter((n) => n.time < WINDOW - 0.3);
    const used = new Set();
    const s = { ref: ref.length, mine: mine.length, hit: 0, pitch: 0, pitchChecked: 0, envelope: 0, envelopeChecked: 0, wave: 0, pulseWidth: 0 };
    for (const n of ref) {
      const k = mine.findIndex((m, i) => !used.has(i) && m.voice === n.voice && Math.abs(m.time - n.time) <= ONSET);
      if (k < 0) continue;
      used.add(k); s.hit++;
      const m = mine[k];
      // The pitch is read 3 ms after the gate; with vibrato or portamento it has already started to move, so it may differ by a semitone.
      s.pitchChecked++;
      if (m.pitch === n.pitch || ((m.vibrato || m.portamento > 0) && Math.abs(m.pitch - n.pitch) <= 1)) s.pitch++;
      if (m.wave === 0 ? n.wave === 8 : m.wave === (n.wave & 7) || m.wave === n.wave) s.wave++;
      if (m.pulseWidth === n.pulseWidth) s.pulseWidth++;
      // A glide changes the envelope registers (measured: attack and decay 2 while the portamento runs), so it is left out of the envelope check.
      if (m.portamento === 0) { s.envelopeChecked++; if (((m.adsr[0] << 4) | m.adsr[1]) === n.ad && ((m.adsr[2] << 4) | m.adsr[3]) === n.sr) s.envelope++; }
    }
    const f1 = (2 * s.hit) / (s.ref + s.mine);
    console.log(`# ${song.name}: reference ${s.ref} notes, importer ${s.mine}, onset F1 ${f1.toFixed(3)}, pitch ${s.pitch}/${s.pitchChecked}, envelope ${s.envelope}/${s.envelopeChecked}, wave ${s.wave}/${s.hit}, pulse width ${s.pulseWidth}/${s.hit}`);
    assert.ok(f1 >= 0.98, `${song.name}: onset F1 ${f1}`);
    assert.ok(s.pitch / s.pitchChecked >= 0.97, `${song.name}: pitch ${s.pitch}/${s.pitchChecked}`);
    assert.ok(s.envelope / s.envelopeChecked >= 0.97, `${song.name}: envelope ${s.envelope}/${s.envelopeChecked}`);
    assert.ok(s.wave / s.hit >= 0.97, `${song.name}: waveform ${s.wave}/${s.hit}`);
    assert.ok(s.pulseWidth / s.hit >= 0.97, `${song.name}: pulse width ${s.pulseWidth}/${s.hit}`);
    for (const k of Object.keys(totals)) totals[k] += s[k];
  }
  console.log(`# CGSC reference, ${songs.length} songs: onset F1 ${((2 * totals.hit) / (totals.ref + totals.mine)).toFixed(4)}, pitch ${totals.pitch}/${totals.pitchChecked}, envelope ${totals.envelope}/${totals.envelopeChecked}`);
});

test("real CGSC songs: the compiled import plays the notes of the reference (F1 on onsets and pitch)", { skip: pinnedSkip, timeout: 600_000 }, async () => {
  const files = await pinnedFiles();
  for (const song of pinnedSongs(files).filter((s) => !GLIDE_SONGS.has(s.name))) {
    const ref = (await referenceNotes(song.bytes, WINDOW)).filter((n) => n.time < WINDOW - 0.5);
    const result = await convert(song.bytes, { to: "events", inputName: "song.mus" });
    const out = JSON.parse(Buffer.from(result.output).toString()).voices.flatMap((v) => v.notes.map((n) => ({ pitch: n.pitch, time: n.on.time, voice: v.index })))
      .filter((n) => n.time < WINDOW - 0.5);
    // Both lists are searched without regard to the voice: SIDWave may move a part to another voice number.
    const used = new Set();
    let hit = 0;
    for (const n of ref) {
      const k = out.findIndex((m, i) => !used.has(i) && Math.abs(m.pitch - n.pitch) <= 1 && Math.abs(m.time - n.time) <= 0.1);
      if (k >= 0) { used.add(k); hit++; }
    }
    const f1 = (2 * hit) / (ref.length + out.length);
    console.log(`# ${song.name}: compiled import F1 ${f1.toFixed(3)} (${hit} of ${ref.length} reference notes, ${out.length} notes played)`);
    assert.ok(f1 >= 0.85, `${song.name}: F1 ${f1}`);
  }
});

// ---- ground truth: vibrato, portamento and filter units against libsidplayfp ---------------------------------------------
// The tests below measure what the original player does to the registers of a voice, note by note, and compare it with the
// SIDWave values that the importer derives from the same VDP/VRT, POR and FM/RES/FC values. The measured quantities are
// physical (semitones, Hz, Hz per second), so they do not depend on the clock of the mode that the import targets.
// The player starts 35 ms after the trace origin; TRACE_DELAY converts note times of the importer to trace times.
const TRACE_DELAY = 0.035;

/** Per voice, the frequency register after every group of writes (the low and high byte are written a few cycles apart), and the filter registers over time. */
async function registerTraces(bytes, seconds) {
  const { createLibsidplayfpEngine } = await import("../src/engine/libsidplayfp.js");
  const trace = await createLibsidplayfpEngine({ emulation: "sidlite" }).trace({ sid: bytes, seconds });
  const rec = trace.records, shadow = new Map(), freq = new Map(), filter = [];
  const regs = new Array(4).fill(0);
  for (let i = 0; i < trace.count; i++) {
    const chip = rec[i * 4], address = rec[i * 4 + 1], value = rec[i * 4 + 2], t = (rec[i * 4 + 3] - trace.originCycle) / CLOCK;
    if (address >= 21) { if (chip === 0) { regs[address - 21] = value; const last = filter[filter.length - 1]; if (last && t - last.t < 0.001) { last.regs = [...regs]; last.t = t; } else filter.push({ t, regs: [...regs] }); } continue; }
    const voice = chip * 3 + Math.floor(address / 7), register = address % 7;
    if (register > 1) continue;
    const r = shadow.get(voice) ?? shadow.set(voice, [0, 0]).get(voice);
    r[register] = value;
    const list = freq.get(voice) ?? freq.set(voice, []).get(voice);
    const reg = r[0] | (r[1] << 8);
    // Writes less than a millisecond apart belong to one update of the player: keep the last register value of the group.
    if (list.length && t - list[list.length - 1].t < 0.001) { list[list.length - 1].reg = reg; list[list.length - 1].t = t; } else list.push({ t, reg });
  }
  return { freq, filter };
}

const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const songNamed = (songs, name) => songs.find((s) => s.name === name) ?? assert.fail(`${name} is not in the lock file`);

test("real CGSC songs: vibrato depth and rate of the import equal those of libsidplayfp, note by note", { skip: pinnedSkip, timeout: 600_000 }, async () => {
  const songs = pinnedSongs(await pinnedFiles());
  const names = ["Andy_Clements/Babe.mus", "Andy_Clements/Imperial_March.mus", "Bill_Bastian/Pine_Apple_Rag.mus", "A_Brown/Send_in_the_Clowns.mus"];
  let checked = 0;
  for (const name of names) {
    const song = songNamed(songs, name);
    const { freq } = await registerTraces(song.bytes, WINDOW);
    let n = 0, depthWorst = 0, rateWorst = 0;
    for (const m of musNoteDetails(song.bytes)) {
      if (!m.vibrato || m.end - m.time < 0.7 || m.end > WINDOW - 0.3) continue;
      // The first 0.3 s are left out: the swing builds up from the note start.
      const v = (freq.get(m.voice) ?? []).filter((p) => p.t >= m.time + TRACE_DELAY + 0.3 && p.t <= m.end + TRACE_DELAY - 0.02).map((p) => p.reg);
      if (v.length < 8) continue;
      const hi = Math.max(...v), lo = Math.min(...v), centre = (hi + lo) / 2;
      const depth = 12 * Math.log2(hi / centre);
      // Half periods: jiffies between the turning points of the triangle.
      const turns = [];
      for (let i = 1; i < v.length - 1; i++) if ((v[i] - v[i - 1]) * (v[i + 1] - v[i]) < 0 || ((v[i] === hi || v[i] === lo) && v[i] !== v[i - 1] && v[i] !== v[i + 1])) turns.push(i);
      const half = median(turns.slice(1).map((t, i) => t - turns[i]));
      const rate = 60 / (2 * half);
      const expected = musVibrato(m.vdp, m.vrt, m.pitch);
      depthWorst = Math.max(depthWorst, Math.abs(depth - expected.depth) / expected.depth);
      // VRT 1 is a rate of 15 Hz, above the SIDWave maximum of 12 Hz: the import clamps it.
      if (m.vrt > 1) rateWorst = Math.max(rateWorst, Math.abs(rate - expected.rate) / expected.rate);
      n++;
    }
    console.log(`# ${name}: ${n} vibrato notes, worst depth error ${(100 * depthWorst).toFixed(2)} %, worst rate error ${(100 * rateWorst).toFixed(2)} %`);
    assert.ok(n >= 3, `${name}: only ${n} vibrato notes measured`);
    assert.ok(depthWorst <= 0.05, `${name}: depth error ${depthWorst}`);
    assert.ok(rateWorst <= 0.1, `${name}: rate error ${rateWorst}`);
    checked += n;
  }
  assert.ok(checked >= 30);
});

test("real CGSC songs: portamento speed of the import equals that of libsidplayfp, note by note", { skip: pinnedSkip, timeout: 600_000 }, async () => {
  const songs = pinnedSongs(await pinnedFiles());
  let checked = 0;
  for (const name of ["A_Brown/Hang_Fire.mus", "A_Brown/Glass_Onion.mus"]) {
    const song = songNamed(songs, name);
    const { freq } = await registerTraces(song.bytes, WINDOW);
    let n = 0, worst = 0;
    for (const m of musNoteDetails(song.bytes)) {
      if (!(m.portamento > 0) || m.time > WINDOW - 1) continue;
      const v = (freq.get(m.voice) ?? []).filter((p) => p.t >= m.time + TRACE_DELAY && p.t <= m.end + TRACE_DELAY).map((p) => p.reg);
      // A glide is a run of equal steps in one direction (the last step is shorter: it ends on the target).
      const steps = v.slice(1).map((r, i) => r - v[i]);
      const run = [];
      for (let i = 0; i + 1 < steps.length; i++) if (steps[i] !== 0 && Math.sign(steps[i]) === Math.sign(steps[i + 1]) && Math.abs(Math.abs(steps[i]) - m.portamento) <= 1) run.push(Math.abs(steps[i]));
      if (run.length < 2) continue;
      const perJiffy = median(run);
      // Hz per second of the register slide; the SIDWave rate is in register units of the mode per video frame.
      const measured = (perJiffy * 60 * SIDPLAYER_CLOCK) / 16777216;
      for (const [mode, clock, fps] of [["PAL", 985248, 50.125], ["NTSC", 1022727, 59.826]]) {
        const imported = (musPortamentoRate(m.portamento, mode) * fps * clock) / 16777216;
        worst = Math.max(worst, Math.abs(imported - measured) / measured);
      }
      n++;
    }
    console.log(`# ${name}: ${n} glides measured, worst speed error ${(100 * worst).toFixed(2)} %`);
    assert.ok(n >= 1, `${name}: no glide measured`);
    assert.ok(worst <= 0.01, `${name}: speed error ${worst}`);
    checked += n;
  }
  assert.ok(checked >= 2);
});

test("real CGSC songs: filter cutoff, resonance and type of the import equal the registers of libsidplayfp, note by note", { skip: pinnedSkip, timeout: 600_000 }, async () => {
  const songs = pinnedSongs(await pinnedFiles());
  const bitsOf = { lowpass: 1, bandpass: 2, "lowpass+bandpass": 3, highpass: 4, "lowpass+highpass": 5, "bandpass+highpass": 6, all: 7 };
  let checked = 0;
  // Songs without the FS command: a filter sweep moves the cutoff every jiffy, and the importer keeps one static cutoff per note (listed as a limitation).
  for (const name of ["A_Brown/Send_in_the_Clowns.mus", "Beatriz_Woods/Music_Box_Dancer.mus"]) {
    const song = songNamed(songs, name);
    const { filter } = await registerTraces(song.bytes, WINDOW);
    let n = 0, cutoff = 0, resonance = 0, type = 0, routed = 0;
    for (const m of musNoteDetails(song.bytes)) {
      if (!m.filter || m.time > WINDOW - 1) continue;
      // The registers 60 ms into the note; the filter commands of the note come before its first jiffy.
      let r;
      for (const w of filter) { if (w.t > m.time + TRACE_DELAY + 0.06) break; r = w.regs; }
      if (!r) continue;
      n++;
      if (((r[0] & 7) | (r[1] << 3)) === m.filter.cutoff) cutoff++;
      if (r[2] >> 4 === m.filter.resonance) resonance++;
      if ((r[2] >> (m.voice % 3)) & 1) routed++;
      const bits = (r[3] >> 4) & 7;
      if (bits === bitsOf[m.filter.type]) type++;
    }
    console.log(`# ${name}: ${n} filtered notes, cutoff ${cutoff}, resonance ${resonance}, type ${type}, routed ${routed}`);
    assert.ok(n >= 10, `${name}: only ${n} filtered notes`);
    assert.ok(cutoff / n >= 0.97, `${name}: cutoff ${cutoff}/${n}`);
    assert.ok(resonance / n >= 0.97, `${name}: resonance ${resonance}/${n}`);
    assert.ok(type / n >= 0.97, `${name}: type ${type}/${n}`);
    assert.ok(routed / n >= 0.97, `${name}: routing ${routed}/${n}`);
    checked += n;
  }
  assert.ok(checked >= 100);
});

test("real CGSC songs: filter sweep (FS) of the import equals the cutoff steps of libsidplayfp, note by note", { skip: pinnedSkip, timeout: 600_000 }, async () => {
  const song = songNamed(pinnedSongs(await pinnedFiles()), "A_Brown/Close_Encounters_of_the_Third_Kind.mus");
  const { filter } = await registerTraces(song.bytes, WINDOW);
  let n = 0, worst = 0;
  for (const m of musNoteDetails(song.bytes)) {
    if (!m.filter || m.filter.fs === 0 || m.time > WINDOW - 1) continue;
    const cutoffs = [];
    for (const w of filter) {
      if (w.t < m.time + TRACE_DELAY || w.t > m.end + TRACE_DELAY) continue;
      const c = (w.regs[0] & 7) | (w.regs[1] << 3);
      if (cutoffs.length === 0 || cutoffs[cutoffs.length - 1] !== c) cutoffs.push(c);
    }
    // The cutoff is an 11-bit counter: the player adds FS every jiffy and wraps around at 0 and 2048 (SIDWave clamps instead).
    const deltas = cutoffs.slice(1).map((c, i) => { const d = (((c - cutoffs[i]) % 2048) + 2048) % 2048; return d > 1024 ? d - 2048 : d; });
    const steps = deltas.filter((d) => d === m.filter.fs).length;
    if (steps < 3) continue;
    // Cutoff units per second of the sweep: the player (60 jiffies) and the import (video frames of the mode).
    for (const [mode, fps] of [["PAL", 50.125], ["NTSC", 59.826]]) worst = Math.max(worst, Math.abs(musFilterSweep(m.filter.fs, mode) * fps - m.filter.fs * 60) / Math.abs(m.filter.fs * 60));
    n++;
  }
  console.log(`# Close_Encounters_of_the_Third_Kind: ${n} swept notes, worst sweep speed error ${(100 * worst).toFixed(2)} %`);
  assert.ok(n >= 5, `only ${n} swept notes measured`);
  assert.ok(worst <= 0.01, `sweep speed error ${worst}`);
});

test("real CGSC songs import as SIDWave 1.7, and filter mode 3 becomes lowpass+bandpass only where a song uses it", { skip: pinnedSkip, timeout: 600_000 }, async () => {
  const songs = pinnedSongs(await pinnedFiles());
  const yamlOf = (name) => importMus(songNamed(songs, name).bytes, { validate: true }).yaml;
  const clowns = yamlOf("A_Brown/Send_in_the_Clowns.mus");
  assert.match(clowns, /^sidwave: "1\.7"$/m);
  assert.match(clowns, /type: lowpass\+bandpass/);
  const dancer = yamlOf("Beatriz_Woods/Music_Box_Dancer.mus");
  assert.match(dancer, /^sidwave: "1\.7"$/m);
  assert.doesNotMatch(dancer, /lowpass\+bandpass/);
  assert.match(yamlOf("A_Brown/Close_Encounters_of_the_Third_Kind.mus"), /add: -?\d+/);
});

test("units: vibrato, portamento and filter sweep conversions follow the measured player behaviour", () => {
  // VDP 12, VRT 3 on C5 (register 8583 in the Sidplayer table): +-36 register units, one period of 12 jiffies.
  const v = musVibrato(12, 3, 72);
  assert.ok(Math.abs(v.depth - 12 * Math.log2(1 + 36 / 8583.2)) < 1e-3, `depth ${v.depth}`);
  assert.equal(v.rate, 5);
  // POR 700: 700 Sidplayer register units per jiffy; in PAL video frames (50.125 Hz) that is 700 x 1022727/985248 x 60/50.125.
  assert.ok(Math.abs(musPortamentoRate(700, "PAL") - 700 * (1022727 / 985248) * (60 / 50.125)) < 0.5);
  assert.ok(Math.abs(musPortamentoRate(700, "NTSC") - 700 * (60 / 59.826)) < 0.5);
  // FS -75: 75 cutoff units per jiffy.
  assert.ok(Math.abs(musFilterSweep(-75, "PAL") - -75 * (60 / 50.125)) <= 0.5);
});
