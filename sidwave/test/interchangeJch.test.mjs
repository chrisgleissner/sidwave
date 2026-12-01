import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseJch, looksLikeJch, JchError } from "../src/interchange/jch.js";
import { importJch } from "../src/interchange/jchImport.js";
import { InterchangeUsageError } from "../src/interchange/errors.js";
import { parseSidwave } from "../src/sidwave.js";
import { runCli } from "../src/cli.js";
import { fuzz } from "./helpers/formatKit.mjs";
import { handBuilt, buildJch } from "./helpers/jchKit.mjs";
import { convert } from "../src/interchange/convert.js";
import { detectFormat } from "../src/interchange/registry.js";
import { haveEngine, compileScoreToSid, irOf, agreement } from "./helpers/trackerDifferential.mjs";
import { skipUnless, toolPath } from "./helpers/differentialTools.mjs";

const fixtures = new URL("./fixtures/jch/", import.meta.url);
const HVSC = toolPath("SIDWAVE_HVSC_DIR");
const REAL = ["MUSICIANS/D/DRAX/Worktunes/24th_Amaranth_Grand_Prix_3.sid", "MUSICIANS/D/DRAX/Worktunes/5KJ5.sid", "MUSICIANS/D/DRAX/Worktunes/24th_Amaranth_GP_2_channels.sid"].map((p) => path.join(HVSC, p));
const typed = [JchError, InterchangeUsageError, RangeError];
function cli(args, cwd) {
  let out = "", err = "";
  const io = { cwd, out: (t) => { out += t; }, err: (t) => { err += t; }, outBytes: () => {} };
  return Promise.resolve(runCli(args, io)).then((code) => ({ code, out, err }));
}

test("committed hand-built image is the bytes of the test kit", () => {
  assert.deepEqual(new Uint8Array(fs.readFileSync(new URL("hand-built.prg", fixtures))), handBuilt());
});

test("reader: pointer block, tables, order lists, sequences", () => {
  const s = parseJch(handBuilt());
  assert.equal(s.version, "20.G4");
  assert.equal(s.name, "HAND BUILT");
  assert.equal(s.tempo, 5);
  assert.deepEqual(s.groove, [4, 3]);
  assert.deepEqual(s.orderLists.map((l) => l.map((e) => [e.transpose, e.sequence])), [[[0, 0], [8, 0]], [[0, 1], [0, 1]], []]);
  assert.equal(s.sequences[0].length, 16);
  assert.deepEqual(s.sequences[0][0], { b0: 0xa0, note: 0x24 });
  assert.equal(s.instruments[1].wavePointer, 4);
  assert.equal(s.commandA[2], 0xe0);
  assert.ok(looksLikeJch(handBuilt()));
});

test("reader: a PSID with load address $0F00 holds the same image; other files are typed errors", () => {
  const prg = handBuilt();
  const sid = new Uint8Array(0x7c + prg.length - 2);
  sid.set([0x50, 0x53, 0x49, 0x44, 0, 2, 0, 0x7c, 0x0f, 0x00]);
  sid.set(prg.subarray(2), 0x7c);
  assert.equal(parseJch(sid).name, "HAND BUILT");
  assert.ok(looksLikeJch(sid));
  const wrong = Uint8Array.from(prg); wrong[1] = 0x10;
  assert.throws(() => parseJch(wrong), /load address/);
  const other = Uint8Array.from(prg); other[2 + 0xfee - 0xf00 + 2] = 0x30;
  assert.throws(() => parseJch(other), /20\.G/);
  assert.throws(() => parseJch(new Uint8Array(10)), JchError);
  const badPtr = Uint8Array.from(prg); badPtr[2 + 0xfbd - 0xf00] = 0xe0;
  assert.throws(() => parseJch(badPtr), /outside the song data/);
  assert.ok(!looksLikeJch(new Uint8Array(500)));
});

test("fuzz: 1500 mutated images give a result or a typed error", () => {
  const r = fuzz({ seed: 61, cases: 1500, base: [handBuilt()], parse: (b) => importJch(b, { validate: false }), typed, limitMs: 3000 });
  assert.equal(r.accepted + r.rejected, 1500);
  assert.ok(r.accepted > 0 && r.rejected > 0);
});

test("import: notes with transposition, ties, instruments, tempo command, portamento, vibrato, pulse table", () => {
  const r = importJch(handBuilt());
  const doc = parseSidwave(r.yaml);
  assert.equal(doc.voices.length, 3);
  assert.match(r.yaml, /groove: \[C3, "~", "~", "~", E3, "~", \{note: G3, legato: true\}/, "note 0x24 is C3; a tie is legato");
  assert.match(r.yaml, /G#3/, "the second order entry is transposed by +8");
  assert.match(r.yaml, /vibrato: \{depth: 0\.6/);
  assert.match(r.yaml, /legato: true, portamento: 9/);
  assert.match(r.yaml, /set: 2048/);
  assert.equal(doc.instruments.i00.wavetable[0].wave, "tri");
  // Speed 5 lasts 6 frames, the E0 04 command makes it 5 frames from its row.
  assert.deepEqual(r.report.tempo.framesPerRow, [5, 6]);
  assert.equal(r.report.tempo.changes, 2);
  assert.ok(r.report.losses.some((l) => /set AD and SR/.test(l) && /not imported/.test(l)));
  assert.equal(r.report.voices[0].notes, 10);
});

test("CLI: detection by content and report", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jchtest-"));
  fs.writeFileSync(path.join(dir, "tune.prg"), handBuilt());
  const r = await cli(["import", "tune.prg", "-o", "a.yaml", "--json"], dir);
  assert.equal(r.code, 0, r.err);
  assert.equal(JSON.parse(r.out).result.format, "jch");
  fs.writeFileSync(path.join(dir, "bad.bin"), new Uint8Array(300));
  assert.equal((await cli(["import", "bad.bin", "--format", "jch", "--json"], dir)).code, 3);
});

test("an unsupported NewPlayer version is detected and gives the typed error from import and convert", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jch-version-"));
  const lists = [[], [], []];
  for (const version of ["21.G4", "20.C0", "2204"]) {
    const bytes = buildJch({ lists, sequences: [], version });
    assert.ok(looksLikeJch(bytes), version);
    assert.throws(() => importJch(bytes), JchError);
    await assert.rejects(convert(bytes, { inputName: "unsupported.prg", to: "sidwave" }), JchError);
    fs.writeFileSync(path.join(dir, "unsupported.prg"), bytes);
    for (const args of [["import", "unsupported.prg"], ["convert", "unsupported.prg", "out.yaml"]]) {
      const r = await cli([...args, "--json"], dir);
      assert.equal(r.code, 3, `${args[0]} ${version}: ${r.out}${r.err}`);
      assert.equal(JSON.parse(r.out).error.category, "input");
      assert.match(r.out, /only JCH NewPlayer 20\.G editor images are supported/);
    }
  }
  for (const version of ["", "x0.G4", "20-G4", "20.g4"]) assert.ok(!looksLikeJch(buildJch({ lists, sequences: [], version })), JSON.stringify(version));
  // The same image inside a PSID file named .sid stays a .sid for convert.
  const header = new Uint8Array(0x7c);
  header.set([0x50, 0x53, 0x49, 0x44, 0, 2, 0, 0x7c]);
  header[15] = header[17] = 1;
  const image = buildJch({ lists, sequences: [], version: "21.G4" });
  assert.equal(detectFormat(Uint8Array.from([...header, ...image]), "tune.sid").best?.id, "sid");
});

const haveTunes = REAL.every((f) => fs.existsSync(f));
const hvscSkip = skipUnless("SIDWAVE_HVSC_DIR", haveTunes, `HVSC tunes not found under ${HVSC}`) || skipUnless([], haveTunes && await haveEngine(), "libsidplayfp-wasm not available");
/** Gate and pitch agreement per voice and the best start shift, measured in CI with the tune's own player (10 s). The test requires each figure minus 0.005. */
const JCH_AGREEMENT = {
  "24th_Amaranth_Grand_Prix_3.sid": { shift: -2, gate: [0.97, 0.994, 1.0], pitch: [0.789, 0.843, 0] },
  "5KJ5.sid": { shift: -4, gate: [1.0, 0.998, 1.0], pitch: [0.329, 0.887, 0.871] },
  "24th_Amaranth_GP_2_channels.sid": { shift: -2, gate: [0.916, 0.998, 1.0], pitch: [0.754, 0.336, 0] },
};
test("differential: the tune's own player against the imported score (HVSC tunes)", { skip: hvscSkip }, async () => {
  for (const file of REAL) {
    const ref = fs.readFileSync(file);
    const r = importJch(ref);
    const [x, y] = [await irOf(ref, 10), await irOf(compileScoreToSid(r.yaml), 10)];
    const a = agreement(x, y, agreement(x, y, 0).bestShift);
    console.log(`${path.basename(file)}: best shift ${a.bestShift} calls, gate ${a.gate.map((x) => x.toFixed(3)).join("/")}, pitch ${a.pitch.map((x) => x.toFixed(3)).join("/")}`);
    const want = JCH_AGREEMENT[path.basename(file)];
    assert.ok(Math.abs(a.bestShift - want.shift) <= 1, `${file}: best start shift ${a.bestShift}, measured ${want.shift}`);
    for (let v = 0; v < 3; v++) {
      assert.ok(a.gate[v] >= want.gate[v] - 0.005, `${file} voice ${v + 1}: gate ${a.gate[v].toFixed(3)}, measured ${want.gate[v]}`);
      // A voice without comparable calls (both gates on) has pitch agreement 0 by construction; a floor of 0 would check nothing.
      if (want.pitch[v] > 0) assert.ok(a.pitch[v] >= want.pitch[v] - 0.005, `${file} voice ${v + 1}: pitch ${a.pitch[v].toFixed(3)}, measured ${want.pitch[v]}`);
    }
  }
});
