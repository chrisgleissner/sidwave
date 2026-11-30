import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveToPrg } from "../src/sidwaveCompiler.js";
import { exportEvents } from "../src/interchange/events.js";
import { importMusicXml, MusicXmlImportError } from "../src/interchange/musicxmlImport.js";
import { MxlError, isZip, readMxl } from "../src/interchange/mxl.js";
import { playOrder } from "../src/interchange/musicxmlRepeats.js";
import { convert } from "../src/interchange/convert.js";
import { runCli } from "../src/cli.js";
import { makeMxl, makeZip } from "./helpers/zip.mjs";

// Compressed MusicXML, repeats and endings, key signatures, multi-SID import and drum voices of the MusicXML importer.

const fixture = (name) => new URL(`./fixtures/convert/${name}`, import.meta.url);
const note = (step, octave, dur, extra = "") => `<note>${extra}<pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>${dur}</duration></note>`;
const doc = (parts, scoreParts) => `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1"><work><work-title>Hand</work-title></work>
<part-list>${scoreParts ?? `<score-part id="P1"><part-name>Flute</part-name></score-part>`}</part-list>
${parts}</score-partwise>`;
const part = (id, measures) => `<part id="${id}">${measures.join("")}</part>`;
const measure = (n, body, attributes = "") => `<measure number="${n}">${attributes}${body}</measure>`;
const DIV = "<attributes><divisions>1</divisions></attributes>";
const pitches = (yamlText) => exportEvents(parseSidwave(yamlText)).voices[0].notes.map((x) => x.pitch);
const bytes = (text) => Buffer.from(text);

test("an .mxl fixture imports to the same score as its uncompressed twin", async () => {
  const twin = fs.readFileSync(fixture("fuer-elise.musicxml"));
  const packed = fs.readFileSync(fixture("fuer-elise.mxl"));
  assert.ok(isZip(packed) && packed.length < twin.length);
  const a = importMusicXml(twin), b = importMusicXml(packed);
  assert.equal(b.yaml, a.yaml);
  assert.deepEqual(b.report, a.report);
  const converted = await convert(packed, { inputName: "fuer-elise.mxl", to: "sidwave" });
  assert.equal(converted.detected.format, "musicxml");
  assert.equal(converted.detected.by, "magic+extension");
  const viaFile = await convert(twin, { inputName: "fuer-elise.musicxml", to: "sidwave" });
  assert.equal(Buffer.from(converted.output).toString("utf8"), Buffer.from(viaFile.output).toString("utf8"));
});

test("an .mxl archive is read with stored entries, a container with a path, or no container at all", () => {
  const xml = doc(part("P1", [measure(1, note("C", 4, 4), DIV)]));
  const expected = importMusicXml(bytes(xml)).yaml;
  assert.equal(importMusicXml(makeZip([{ name: "META-INF/container.xml", data: `<container><rootfiles><rootfile full-path="./sub\\a.xml"/></rootfiles></container>`, method: 0 }, { name: "sub/a.xml", data: xml, method: 0 }])).yaml, expected);
  assert.equal(importMusicXml(makeZip([{ name: "other.txt", data: "x" }, { name: "score.musicxml", data: xml }])).yaml, expected, "no container: the first .xml or .musicxml entry");
  assert.equal(importMusicXml(makeMxl(xml, "score.xml", { comment: "a zip comment" })).yaml, expected, "an archive comment follows the end record");
  assert.equal(readMxl(makeMxl(xml)).length, Buffer.byteLength(xml));
});

test("a damaged or hostile .mxl is a typed input error", () => {
  const xml = doc(part("P1", [measure(1, note("C", 4, 4), DIV)]));
  const bad = (archive, pattern, options) => assert.throws(() => importMusicXml(archive, options), (e) => e instanceof MusicXmlImportError && pattern.test(e.message), String(pattern));
  bad(Buffer.from([0x50, 0x4b, 3, 4, 0, 0]), /valid zip/);
  bad(Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.alloc(40)]), /end-of-central-directory/);
  bad(makeMxl(xml, "score.xml", { crc: 1234 }), /does not match its recorded size and checksum/);
  const good = makeMxl(xml);
  bad(good.subarray(0, good.length - 10), /end-of-central-directory/);
  bad(makeZip([{ name: "a.txt", data: "x" }]), /no META-INF\/container.xml and no .xml/);
  bad(makeZip([{ name: "META-INF/container.xml", data: "<container><rootfiles/></container>" }]), /names no rootfile/);
  bad(makeZip([{ name: "META-INF/container.xml", data: `<container><rootfiles><rootfile full-path="nope.xml"/></rootfiles></container>` }]), /not in the .mxl archive/);
  bad(makeZip([{ name: "META-INF/container.xml", data: `<container><rootfiles><rootfile full-path="s.xml"/></rootfiles></container>` }, { name: "s.xml", data: xml, flags: 1 }]), /encrypted/);
  // Zip bomb: a small archive whose entry inflates to more than the limit, and one that declares a size above the limit.
  const bomb = makeMxl("<score-partwise>" + " ".repeat(300_000) + "</score-partwise>");
  assert.ok(bomb.length < 2000);
  bad(bomb, /uncompressed; the limit is 100000/, { limits: { maxInputBytes: 100_000 } });
  // An entry that declares a small size but inflates past the limit.
  const lying = Buffer.from(bomb);
  const second = lying.lastIndexOf(Buffer.from([0x50, 0x4b, 1, 2]));
  lying.writeUInt32LE(10, second + 24);
  bad(lying, /larger than 100000 bytes after decompression/, { limits: { maxInputBytes: 100_000 } });
  bad(makeMxl(xml), /the file has \d+ bytes; the limit is 10/, { limits: { maxInputBytes: 10 } });
  assert.throws(() => readMxl(makeMxl(xml), { maxEntries: 1 }), MxlError);
  // A file whose bytes do not inflate; an unsupported method; zip64 and multi-disk records.
  const garbled = Buffer.from(makeZip([{ name: "s.xml", data: "x".repeat(50) }]));
  garbled[garbled.indexOf(Buffer.from("s.xml")) + 5] ^= 0xff;
  garbled[garbled.indexOf(Buffer.from("s.xml")) + 6] ^= 0xff;
  assert.throws(() => readMxl(garbled), MxlError);
  const method = Buffer.from(makeZip([{ name: "s.xml", data: "x" }, ]));
  method.writeUInt16LE(12, method.indexOf(Buffer.from([0x50, 0x4b, 1, 2])) + 10);
  assert.throws(() => readMxl(method), /compression method 12/);
  const zip64 = Buffer.from(makeZip([{ name: "s.xml", data: "x" }]));
  const eocd = zip64.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  const multi = Buffer.from(zip64);
  multi.writeUInt16LE(1, eocd + 4);
  assert.throws(() => readMxl(multi), /several disks/);
  zip64.writeUInt16LE(0xffff, eocd + 10);
  assert.throws(() => readMxl(zip64), /zip64/);
  const outOfRange = Buffer.from(makeZip([{ name: "s.xml", data: "x" }]));
  outOfRange.writeUInt32LE(0x7fffffff, outOfRange.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6])) + 12);
  assert.throws(() => readMxl(outOfRange), /out of range/);
  const damagedDirectory = Buffer.from(makeZip([{ name: "s.xml", data: "x" }]));
  damagedDirectory.writeUInt32LE(0, damagedDirectory.indexOf(Buffer.from([0x50, 0x4b, 1, 2])));
  assert.throws(() => readMxl(damagedDirectory), /central directory .* damaged/);
  const damagedLocal = Buffer.from(makeZip([{ name: "s.xml", data: "x" }]));
  damagedLocal.writeUInt32LE(0, 0);
  assert.throws(() => readMxl(damagedLocal), /local header/);
  const cut = Buffer.from(makeZip([{ name: "s.xml", data: "x".repeat(100), method: 0 }]));
  cut.writeUInt32LE(5000, cut.indexOf(Buffer.from([0x50, 0x4b, 1, 2])) + 20);
  assert.throws(() => readMxl(cut), /cut off/);
  // The deflate stream itself is invalid.
  const raw = deflateRawSync(Buffer.from("hello"));
  const invalid = Buffer.from(makeZip([{ name: "s.xml", data: "hello", method: 0 }]));
  invalid.writeUInt16LE(8, invalid.indexOf(Buffer.from([0x50, 0x4b, 1, 2])) + 10);
  invalid.fill(0xff, 30 + 5, 30 + 5 + 5);
  assert.ok(raw.length > 0);
  assert.throws(() => readMxl(invalid), MxlError);
});

test("an .mxl works on the command line for import and convert", async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sidwave-mxl-")));
  try {
    fs.copyFileSync(fixture("fuer-elise.mxl"), path.join(dir, "fuer-elise.mxl"));
    fs.copyFileSync(fixture("fuer-elise.musicxml"), path.join(dir, "fuer-elise.musicxml"));
    const run = async (...args) => {
      const out = [], err = [];
      const code = await runCli(args, { cwd: dir, out: (t) => out.push(t), err: (t) => err.push(t), outBytes: () => {} });
      return { code, err: err.join("") };
    };
    assert.equal((await run("import", "fuer-elise.mxl", "-o", "a.yaml")).code, 0);
    assert.equal((await run("import", "fuer-elise.musicxml", "-o", "b.yaml")).code, 0);
    assert.equal(fs.readFileSync(path.join(dir, "a.yaml"), "utf8"), fs.readFileSync(path.join(dir, "b.yaml"), "utf8"));
    assert.equal((await run("convert", "fuer-elise.mxl", "c.yaml")).code, 0);
    assert.equal(fs.readFileSync(path.join(dir, "c.yaml"), "utf8").includes("MusicXML"), true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("playOrder follows repeats, endings and times; it refuses an unclosed ending", () => {
  const m = (o = {}) => ({ forward: false, ...o });
  assert.deepEqual(playOrder([m(), m(), m()], 100), { order: [0, 1, 2] });
  assert.deepEqual(playOrder([m(), m({ forward: true }), m({ backward: 2 }), m()], 100), { order: [0, 1, 2, 1, 2, 3] });
  assert.deepEqual(playOrder([m(), m({ backward: 2 }), m(), m({ backward: 2 })], 100), { order: [0, 1, 0, 1, 2, 3, 2, 3] }, "a second backward repeat starts after the first");
  assert.deepEqual(playOrder([m({ forward: true }), m({ endingStart: [1] }), m({ endingStop: true, backward: 2 }), m({ endingStart: [2], endingStop: true })], 100), { order: [0, 1, 2, 0, 3] });
  assert.deepEqual(playOrder([m({ forward: true }), m({ endingStart: [1, 2], endingStop: true, backward: 3 }), m({ endingStart: [3], endingStop: true })], 100), { order: [0, 1, 0, 1, 0, 2] });
  assert.deepEqual(playOrder([m({ forward: true, backward: 3 })], 100), { order: [0, 0, 0] });
  // Nested repeats: the inner repeat plays twice inside each pass of the outer repeat.
  assert.deepEqual(playOrder([m({ forward: true }), m({ forward: true }), m({ backward: 2 }), m({ backward: 2 })], 100), { order: [0, 1, 2, 1, 2, 3, 0, 1, 2, 1, 2, 3] });
  assert.deepEqual(playOrder([m({ forward: true }), m({ forward: true }), m({ backward: 2 }), m(), m({ backward: 2 })], 100), { order: [0, 1, 2, 1, 2, 3, 4, 0, 1, 2, 1, 2, 3, 4] });
  // A volta group completes its repeat: a later plain :| (no |:) repeats from the measure after the group.
  assert.deepEqual(playOrder([m(), m({ endingStart: [1] }), m({ endingStop: true, backward: 2 }), m({ endingStart: [2], endingStop: true }), m(), m({ backward: 2 })], 100),
    { order: [0, 1, 2, 0, 3, 4, 5, 4, 5] });
  assert.deepEqual(playOrder([m({ forward: true }), m({ endingStart: [1], endingStop: true, backward: 2 }), m({ endingStart: [2], endingStop: true }), m(), m({ backward: 2 })], 100),
    { order: [0, 1, 0, 2, 3, 4, 3, 4] });
  assert.ok("reason" in playOrder([m({ forward: true }), m({ endingStart: [2] })], 100));
  assert.match(playOrder([m({ forward: true, backward: 64 }), m({ forward: true, backward: 64 })], 20).reason, /more than 20 measures/);
});

test("repeat signs are expanded: the result equals the same measures written out", () => {
  const repeated = doc(part("P1", [
    measure(1, note("C", 4, 4), DIV + "<barline location=\"left\"><repeat direction=\"forward\"/></barline>"),
    measure(2, note("D", 4, 4) + "<barline><repeat direction=\"backward\"/></barline>"),
    measure(3, note("E", 4, 4)),
  ]));
  const written = doc(part("P1", [measure(1, note("C", 4, 4), DIV), measure(2, note("D", 4, 4)), measure(3, note("C", 4, 4)), measure(4, note("D", 4, 4)), measure(5, note("E", 4, 4))]));
  const a = importMusicXml(bytes(repeated)), b = importMusicXml(bytes(written));
  assert.deepEqual(pitches(a.yaml), [60, 62, 60, 62, 64]);
  assert.deepEqual(pitches(a.yaml), pitches(b.yaml));
  assert.deepEqual(exportEvents(parseSidwave(a.yaml)).voices[0].notes.map((x) => x.on.tick), exportEvents(parseSidwave(b.yaml)).voices[0].notes.map((x) => x.on.tick));
  assert.deepEqual(a.report.repeats, { expanded: true, measures: 3, played: 5 });
  assert.equal(a.report.skipped.repeats, false);
  assert.ok(!a.report.losses.some((l) => /Repeat/.test(l)));
  assert.match(a.yaml, /Repeat signs and endings are written out: 3 measures play as 5 bars/);
  compileSidwaveToPrg(parseSidwave(a.yaml));
});

test("first and second endings, and a repeat with times=3", () => {
  const volta = doc(part("P1", [
    measure(1, note("C", 4, 4) , DIV + "<barline location=\"left\"><repeat direction=\"forward\"/></barline>"),
    measure(2, note("D", 4, 4), "<barline location=\"left\"><ending number=\"1\" type=\"start\"/></barline>"),
    measure(3, note("E", 4, 4) + "<barline><ending number=\"1\" type=\"stop\"/><repeat direction=\"backward\"/></barline>"),
    measure(4, note("F", 4, 4), "<barline location=\"left\"><ending number=\"2\" type=\"start\"/></barline>") .replace("</measure>", "<barline><ending number=\"2\" type=\"discontinue\"/></barline></measure>"),
  ]));
  const v = importMusicXml(bytes(volta));
  assert.deepEqual(pitches(v.yaml), [60, 62, 64, 60, 65]);
  assert.deepEqual(v.report.repeats, { expanded: true, measures: 4, played: 5 });
  const times = doc(part("P1", [
    measure(1, note("C", 4, 4), DIV),
    measure(2, note("D", 4, 4) + "<barline><repeat direction=\"backward\" times=\"3\"/></barline>"),
  ]));
  assert.deepEqual(pitches(importMusicXml(bytes(times)).yaml), [60, 62, 60, 62, 60, 62]);
});

const tempoMark = (bpm) => `<direction><sound tempo="${bpm}"/></direction>`;
const forwardBar = "<barline location=\"left\"><repeat direction=\"forward\"/></barline>";
const backwardBar = "<barline><repeat direction=\"backward\"/></barline>";
const tempos = (xml) => exportEvents(parseSidwave(importMusicXml(bytes(xml)).yaml)).tempoMap.map((t) => t.bpm);

test("after a jump the tempo is the one of the playing order, and a replayed tempo mark applies again", () => {
  // Bars play as M1 M2 M3 M2 M3. M2 has no mark: its replay continues at the 60 BPM that M3 set before the jump.
  const noMarkOnTarget = doc(part("P1", [
    measure(1, tempoMark(120) + note("C", 4, 4), DIV),
    measure(2, note("D", 4, 4), forwardBar),
    measure(3, tempoMark(60) + note("E", 4, 4) + backwardBar),
  ]));
  assert.deepEqual(tempos(noMarkOnTarget), [120, 60]);
  // No tempo was written before the target: the replay of M1 continues at the 90 BPM of M2.
  const noMarkBefore = doc(part("P1", [measure(1, note("C", 4, 4), DIV + forwardBar), measure(2, tempoMark(90) + note("D", 4, 4) + backwardBar)]));
  assert.deepEqual(tempos(noMarkBefore), [120, 90]);
  // A mark on the replayed measure applies again.
  const marked = doc(part("P1", [
    measure(1, tempoMark(120) + note("C", 4, 4), DIV + forwardBar),
    measure(2, tempoMark(60) + note("D", 4, 4) + backwardBar),
  ]));
  assert.deepEqual(tempos(marked), [120, 60, 120, 60]);
});

test("identical sections that come from a repeat are merged into one longer section", () => {
  const body = (extra) => [60, 62, 64, 65].map((p, i) => measure(i + 1, note(["C", "D", "E", "F"][i], 4, 4) + (i === 3 ? extra : ""), i === 0 ? DIV + "<barline location=\"left\"><repeat direction=\"forward\"/></barline>" : ""));
  const result = importMusicXml(bytes(doc(part("P1", body("<barline><repeat direction=\"backward\"/></barline>")))));
  assert.equal(parseSidwave(result.yaml).timeline.length, 1, result.yaml);
  assert.match(result.yaml, /bars: 8/);
  assert.deepEqual(pitches(result.yaml), [60, 62, 64, 65, 60, 62, 64, 65]);
  // Without the repeat, identical neighbours stay separate sections.
  const plain = importMusicXml(bytes(doc(part("P1", [...body(""), ...[60, 62, 64, 65].map((p, i) => measure(i + 5, note(["C", "D", "E", "F"][i], 4, 4)))]))));
  assert.equal(parseSidwave(plain.yaml).timeline.length, 2);
});

test("repeats that cannot be followed are reported and the measures play once", () => {
  const xml = doc(part("P1", [
    measure(1, note("C", 4, 4), DIV + "<barline location=\"left\"><repeat direction=\"forward\"/></barline>"),
    measure(2, note("D", 4, 4), "<barline location=\"left\"><ending number=\"2\" type=\"start\"/></barline>"),
  ]));
  const result = importMusicXml(bytes(xml));
  assert.deepEqual(pitches(result.yaml), [60, 62]);
  assert.equal(result.report.repeats.expanded, false);
  assert.ok(result.report.losses.some((l) => /not expanded \(the ending that starts in measure 2 has no closing bracket\)/.test(l)));
  assert.equal(result.report.skipped.repeats, true);
});

test("a note that sustains across the jump point is cut where the music jumps", () => {
  // Bars play as M1 M2 M1 M2 M3. The C4 of M2 is tied into M3: it sounds for two bars on the last pass and only one on the first.
  const xml = doc(part("P1", [
    measure(1, note("E", 4, 4), DIV + forwardBar),
    measure(2, note("C", 4, 4, "<tie type=\"start\"/>") + backwardBar),
    measure(3, note("C", 4, 4, "<tie type=\"stop\"/>")),
  ]));
  const notes = exportEvents(parseSidwave(importMusicXml(bytes(xml)).yaml)).voices[0].notes;
  assert.deepEqual(notes.map((n) => [n.pitch, n.durationTicks]), [[64, 1920], [60, 1920], [64, 1920], [60, 3840]]);
});

test("repeats apply to every part", () => {
  const two = doc(
    part("P1", [measure(1, note("C", 4, 4), DIV + forwardBar), measure(2, note("D", 4, 4) + backwardBar)])
    + part("P2", [measure(1, note("G", 3, 4), DIV), measure(2, note("A", 3, 4))]),
    `<score-part id="P1"><part-name>A</part-name></score-part><score-part id="P2"><part-name>B</part-name></score-part>`);
  const voices = exportEvents(parseSidwave(importMusicXml(bytes(two)).yaml)).voices;
  assert.deepEqual(voices.map((v) => v.notes.length), [4, 4]);
  assert.deepEqual(voices.find((v) => v.notes[0].pitch === 55).notes.map((x) => x.pitch), [55, 57, 55, 57]);
});

test("ending numbers are read leniently; an unreadable one is reported and the ending plays in every pass", () => {
  const volta = (first, second) => doc(part("P1", [
    measure(1, note("C", 4, 4), DIV + forwardBar),
    measure(2, note("D", 4, 4), `<barline location="left"><ending number="${first}" type="start"/></barline>`),
    measure(3, note("E", 4, 4) + `<barline><ending number="${first}" type="stop"/><repeat direction="backward"/></barline>`),
    measure(4, note("F", 4, 4), `<barline location="left"><ending number="${second}" type="start"/></barline><barline><ending number="${second}" type="stop"/></barline>`),
  ]));
  for (const [a, b] of [["1.", "2nd"], ["1,", "2"], [" 1", "2, 3"]]) {
    const r = importMusicXml(bytes(volta(a, b)));
    assert.deepEqual(pitches(r.yaml), [60, 62, 64, 60, 65], `${a} / ${b}`);
    assert.ok(!r.report.losses.some((l) => /no integer/.test(l)));
  }
  const bad = importMusicXml(bytes(volta("x", "y")));
  assert.deepEqual(pitches(bad.yaml), [60, 62, 64, 60, 62, 64, 65], "no measure is dropped");
  assert.equal(bad.report.losses.filter((l) => /the ending number "[xy]" in measure \d of part P1 has no integer/.test(l)).length, 2);
});

test("key signatures are carried into the comment header and the report", () => {
  const key = (fifths, mode) => `<key><fifths>${fifths}</fifths>${mode ? `<mode>${mode}</mode>` : ""}</key>`;
  const xml = doc(part("P1", [
    measure(1, note("C", 4, 4), `<attributes><divisions>1</divisions>${key(1, "major")}</attributes>`),
    measure(2, note("C", 4, 4), `<attributes>${key(1, "major")}</attributes>`),
    measure(3, note("C", 4, 4), `<attributes>${key(-2, "minor")}</attributes>`),
    measure(4, note("C", 4, 4), `<attributes>${key(0)}</attributes>`),
    measure(5, note("C", 4, 4), `<attributes>${key(3, "dorian")}</attributes>`),
    measure(6, note("C", 4, 4), `<attributes>${key(-1)}</attributes>`),
  ]));
  const result = importMusicXml(bytes(xml));
  assert.deepEqual(result.report.keySignatures.map((k) => [k.bar, k.name]), [
    [1, "G major (1 sharp)"], [3, "G minor (2 flats)"], [4, "no sharps or flats"], [5, "3 sharps, dorian"], [6, "1 flat"]]);
  assert.match(result.yaml, /^# Key signature: G major \(1 sharp\) from bar 1; G minor \(2 flats\) from bar 3; no sharps or flats from bar 4; 3 sharps, dorian from bar 5; 1 flat from bar 6\.$/m);
  // Bar numbers count the expanded bars, and a jump back to a measure with another key starts a change.
  const repeated = doc(part("P1", [
    measure(1, note("C", 4, 4), `<attributes><divisions>1</divisions>${key(1, "major")}</attributes>` + forwardBar),
    measure(2, note("C", 4, 4) + backwardBar, `<attributes>${key(-1, "major")}</attributes>`),
    measure(3, note("C", 4, 4)),
  ]));
  const expanded = importMusicXml(bytes(repeated));
  assert.deepEqual(expanded.report.keySignatures.map((k) => [k.bar, k.name]), [[1, "G major (1 sharp)"], [2, "F major (1 flat)"], [3, "G major (1 sharp)"], [4, "F major (1 flat)"]]);
  assert.match(expanded.yaml, /from bar 3; F major \(1 flat\) from bar 4\./);
  // More than eight changes are summarised; an out-of-range key is ignored; a score without a key has no line.
  const many = doc(part("P1", Array.from({ length: 10 }, (_, i) => measure(i + 1, note("C", 4, 4), `<attributes>${i === 0 ? "<divisions>1</divisions>" : ""}${key(i % 2, "major")}</attributes>`))));
  assert.match(importMusicXml(bytes(many)).yaml, /2 more changes\./);
  assert.deepEqual(importMusicXml(bytes(doc(part("P1", [measure(1, note("C", 4, 4), DIV + "<attributes><key><fifths>9</fifths></key></attributes>")])))).report.keySignatures, []);
  assert.ok(!importMusicXml(bytes(doc(part("P1", [measure(1, note("C", 4, 4), DIV)])))).yaml.includes("Key signature"));
});

const ensemble = (pitchedParts, drumMeasure) => {
  const ids = Array.from({ length: pitchedParts }, (_, i) => `P${i + 1}`);
  const scoreParts = ids.map((id) => `<score-part id="${id}"><part-name>Part ${id}</part-name></score-part>`).join("")
    + (drumMeasure ? `<score-part id="D1"><part-name>Kit</part-name><midi-instrument id="K36"><midi-unpitched>37</midi-unpitched></midi-instrument><midi-instrument id="K42"><midi-unpitched>43</midi-unpitched></midi-instrument></score-part>` : "");
  const parts = ids.map((id, i) => part(id, [measure(1, [0, 1, 2, 3].map((k) => note("C", 3 + i, 1)).join(""), DIV)])).join("")
    + (drumMeasure ? part("D1", [measure(1, drumMeasure, DIV)]) : "");
  return doc(parts, scoreParts);
};
const hit = (id, dur, chord) => `<note>${chord ? "<chord/>" : ""}<unpitched><display-step>C</display-step><display-octave>5</display-octave></unpitched><duration>${dur}</duration><instrument id="${id}"/></note>`;

test("MusicXML --sids: parts fill SIDs three at a time", () => {
  const xml = ensemble(5, hit("K36", 4));
  assert.throws(() => importMusicXml(bytes(xml), { sids: 0 }), RangeError);
  assert.throws(() => importMusicXml(bytes(xml), { voices: 4 }), /voices must be 1, 2 or 3 \(one SID\)/);
  assert.throws(() => importMusicXml(bytes(xml), { sids: 2, voices: 7 }), /voices must be from 1 to 6 \(2 SIDs\)/);
  const one = importMusicXml(bytes(xml));
  assert.equal(one.report.voices.length, 3);
  assert.ok(!one.yaml.includes("sids:"));
  const two = importMusicXml(bytes(xml), { sids: 2 });
  assert.equal(two.report.voices.length, 6);
  assert.deepEqual(parseSidwave(two.yaml).sids.map((s) => s.address), [0xd400, 0xd420]);
  assert.equal(two.report.droppedParts.length, 0);
  compileSidwaveToPrg(parseSidwave(two.yaml));
});

test("MusicXML drums: kick and hat in one cell both survive on two drum voices when a voice is free", () => {
  const kitMeasure = hit("K36", 1) + hit("K42", 0, true).replace("<duration>0</duration>", "<duration>1</duration>") + hit("K36", 1) + hit("K42", 1);
  const result = importMusicXml(bytes(ensemble(1, kitMeasure)));
  assert.deepEqual(result.report.voices.map((v) => v.role), ["melodic", "drums", "drums"]);
  assert.deepEqual(result.report.voices.slice(1).map((v) => [v.drumGroup, v.droppedHits]), [["body", 0], ["top", 0]]);
  assert.ok(result.yaml.includes("Kit (hats)"));
  assert.ok(!result.report.losses.some((l) => /hits dropped/.test(l)));
  const crowded = importMusicXml(bytes(ensemble(3, kitMeasure)));
  assert.equal(crowded.report.voices.length, 3);
  assert.equal(crowded.report.voices[2].droppedHits, 1);
  assert.ok(crowded.report.losses.some((l) => /1 hits dropped because a hit of higher priority.*\(--sids 2\)/.test(l)), crowded.report.losses.join("\n"));
  const spread = importMusicXml(bytes(ensemble(3, kitMeasure)), { sids: 2 });
  assert.equal(spread.report.voices.length, 5);
  assert.ok(spread.report.voices.every((v) => !v.droppedHits));
  // A hit without a key in the part list has no kit instrument.
  const unknown = importMusicXml(bytes(ensemble(1, hit("K36", 2) + hit("NOPE", 2))));
  assert.ok(unknown.report.losses.some((l) => /1 hits dropped \(no General MIDI percussion key/.test(l)));
  const off = importMusicXml(bytes(ensemble(1, kitMeasure)), { drums: false });
  assert.ok(off.report.droppedParts.some((d) => d.reason === "drums disabled"));
});
