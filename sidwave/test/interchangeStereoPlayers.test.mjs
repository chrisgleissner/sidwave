// The exported stereo songs in the real players: SID-Wizard for two SIDs and the player of CheeseCutter 2.9-2SID.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { parseSidwave } from "../src/sidwave.ts";
import { exportEvents } from "../src/interchange/events.ts";
import { exportSwm } from "../src/interchange/swmExport.ts";
import { importSwm } from "../src/interchange/swmImport.ts";
import { exportCheeseCutter, driverTemplate } from "../src/interchange/cheesecutterExport.ts";
import { importCheeseCutter } from "../src/interchange/cheesecutterImport.ts";
import { parseCheeseCutter } from "../src/interchange/cheesecutter.ts";
import { psidFromCt } from "./helpers/ctDifferential.mjs";
import { skipUnless, toolPath } from "./helpers/differentialTools.mjs";
import { registerNotes, sidRegisterCalls } from "./helpers/sidRegisters.mjs";
import { scoreNotes, stereoScore } from "./helpers/stereoScore.mjs";
import { haveSwmPlayer, swmPlayerCalls } from "./helpers/swmPlayerBuild.mjs";

const DRIVER = path.join(toolPath("SIDWAVE_CHEESECUTTER_STEREO_DIR"), "tunes/test.ct");
const EXAMPLES = path.join(toolPath("SIDWAVE_SIDWIZARD_DIR"), "native/examples");
const noCt = skipUnless("SIDWAVE_CHEESECUTTER_STEREO_DIR", fs.existsSync(DRIVER), "the stereo CheeseCutter sources are not available");
const noSwm = skipUnless("SIDWAVE_SIDWIZARD_DIR", haveSwmPlayer(), "the SID-Wizard sources or the 64tass assembler are not available");

/** Every note of the score is played at its pitch, at the same distance from the first note to one call; each SID filters its third voice. */
function assertPlays(trace, doc) {
  const played = registerNotes(trace), wanted = scoreNotes(exportEvents(doc));
  assert.equal(wanted.length, 6);
  wanted.forEach((notes, v) => {
    assert.deepEqual(played[v].slice(0, notes.length).map((n) => n.midi), notes.map((n) => n.midi), `voice ${v + 1}`);
    notes.forEach((n, i) => assert.ok(Math.abs(played[v][i].call - played[0][0].call - (n.call - wanted[0][0].call)) <= 1, `voice ${v + 1}, note ${i + 1}`));
  });
  assert.deepEqual([trace[100][0x17] & 7, trace[100][0x37] & 7], [4, 4]);
}

test("SID-Wizard's player for two SIDs plays every note of an exported six-voice module", { skip: noSwm }, () => {
  const doc = parseSidwave(stereoScore());
  assertPlays(swmPlayerCalls(exportSwm(doc).bytes, 420, { sids: 2 }), doc);
});

test("CheeseCutter's stereo player plays every note of an exported six-voice song", { skip: noCt }, () => {
  const doc = parseSidwave(stereoScore());
  assertPlays(sidRegisterCalls(psidFromCt(exportCheeseCutter(doc, { driver: fs.readFileSync(DRIVER) }).bytes), 420), doc);
});

test("the raw stereo player as the driver gives a stereo song that plays the same", { skip: noCt }, () => {
  const doc = parseSidwave(stereoScore());
  const raw = Buffer.concat([Buffer.from([0x00, 0x0e]), parseCheeseCutter(fs.readFileSync(DRIVER)).image.subarray(0x0e00, 0xfff0)]);
  assert.equal(driverTemplate(raw).song.version, 129);
  assertPlays(sidRegisterCalls(psidFromCt(exportCheeseCutter(doc, { driver: raw }).bytes), 420), doc);
});

/** Share of the notes that a player starts whose pitch the imported score has within two calls of the same place. */
function playedShare(trace, yaml, shift) {
  const imported = scoreNotes(exportEvents(parseSidwave(yaml)));
  let hit = 0, all = 0;
  registerNotes(trace).forEach((notes, v) => notes.forEach((n) => { all++; if (imported[v]?.some((m) => m.midi === n.midi && Math.abs(m.call + shift - n.call) <= 2)) hit++; }));
  return { share: hit / all, all };
}
const best = (trace, yaml) => Array.from({ length: 13 }, (_, shift) => ({ shift, ...playedShare(trace, yaml, shift) })).sort((a, b) => b.share - a.share)[0];

test("the importers read the example stereo songs of SID-Wizard and CheeseCutter as six voices", { skip: noSwm || noCt }, () => {
  for (const name of fs.readdirSync(EXAMPLES).filter((f) => f.endsWith(".sws")).sort()) {
    const bytes = fs.readFileSync(path.join(EXAMPLES, name)), result = importSwm(bytes);
    const match = best(swmPlayerCalls(bytes, 1000, { sids: 2 }), result.yaml);
    assert.ok(match.all > 300, `${name}: ${match.all} notes`);
    assert.equal(match.share, 1, name);
    console.log(`# ${name}: ${(match.share * 100).toFixed(1)} % of ${match.all} notes, shift ${match.shift}`);
  }
  // The song of the archive is 64 rows of 5 calls long and has notes on the first voice of each SID.
  const bytes = fs.readFileSync(DRIVER), match = best(sidRegisterCalls(psidFromCt(bytes), 320), importCheeseCutter(bytes).yaml);
  assert.ok(match.all > 100, `${match.all} notes`);
  assert.equal(match.share, 1);
  console.log(`# test.ct: ${(match.share * 100).toFixed(1)} % of ${match.all} notes, shift ${match.shift}`);
});
