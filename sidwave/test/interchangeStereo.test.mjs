// Six voices on two SIDs in GoatTracker Stereo and GTUltra songs, SID-Wizard SWS modules and CheeseCutter stereo songs.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { parseSidwave } from "../src/sidwave.ts";
import { exportEvents } from "../src/interchange/events.ts";
import { compareHits, hitsOf } from "../src/interchange/convertMetrics.ts";
import { exportGoatTracker } from "../src/interchange/goattrackerExport.ts";
import { importGoatTracker } from "../src/interchange/goattrackerImport.ts";
import { GoatTrackerError, parseGoatTracker, writeGoatTracker } from "../src/interchange/goattracker.ts";
import { exportSwm } from "../src/interchange/swmExport.ts";
import { importSwm } from "../src/interchange/swmImport.ts";
import { parseSwm } from "../src/interchange/swm.ts";
import { exportCheeseCutter, driverTemplate } from "../src/interchange/cheesecutterExport.ts";
import { importCheeseCutter } from "../src/interchange/cheesecutterImport.ts";
import * as cheeseCutter from "../src/interchange/cheesecutter.ts";
import { convert } from "../src/interchange/convert.ts";
import { ctFile, ctInflated, orderList, rowsToSequence, smallSong } from "./helpers/ctFixtures.mjs";
import { registerNotes, sidRegisterCalls } from "./helpers/sidRegisters.mjs";
import { scoreNotes, stereoScore } from "./helpers/stereoScore.mjs";

const { CT, CheeseCutterError, ctSongCount, isStereoCt, parseCheeseCutter, songOrderLists, subtuneCount, writeCheeseCutter } = cheeseCutter;
const read = (text) => exportEvents(parseSidwave(text));
const stereoDriver = ctFile(smallSong({ version: 129 }));
const monoDriver = ctFile(smallSong());
const FORMATS = {
  goattracker: { write: (doc, options) => exportGoatTracker(doc, options), read: (bytes) => importGoatTracker(bytes), losses: (r) => r.losses, lists: (bytes) => parseGoatTracker(bytes).songs[0].length },
  sidwizard: { write: (doc, options) => exportSwm(doc, options), read: (bytes) => importSwm(bytes), losses: (r) => r.report.losses, lists: (bytes) => parseSwm(bytes).sequences.length },
  cheesecutter: { write: (doc, options) => exportCheeseCutter(doc, { driver: stereoDriver, ...options }), read: (bytes) => importCheeseCutter(bytes), losses: (r) => r.losses, lists: (bytes) => songOrderLists(parseCheeseCutter(bytes), 0).lists.length },
};
const dropped = (losses) => losses.filter((l) => l.code === "voices.dropped");

for (const [name, format] of Object.entries(FORMATS)) {
  test(`${name}: a score with six voices on two SIDs keeps every note, voice and SID in a round trip`, () => {
    const doc = parseSidwave(stereoScore()), reference = exportEvents(doc);
    const result = format.write(doc);
    assert.deepEqual(dropped(format.losses(result)), []);
    assert.equal(format.lists(result.bytes), 6);
    const back = format.read(result.bytes), score = read(back.yaml);
    assert.deepEqual(parseSidwave(back.yaml).sids.map((s) => s.address), [0xd400, 0xd420]);
    const quality = compareHits(hitsOf(reference), hitsOf(score), 0.03);
    assert.equal(quality.voiceAgreement, 1);
    assert.equal(quality.voiceAgreementIdentity, 1);
    assert.equal(quality.noteF1, 1);
    // Each SID has its own filter: the third voice of both is filtered, the others are not.
    assert.deepEqual(score.voices.map((v) => score.instruments.find((i) => i.index === v.notes[0].instrument).program.filter !== undefined), [false, false, true, false, false, true]);
  });

  test(`${name}: with more than six voices the ones with the most notes and the widest range are kept, on a free channel if they are on a third SID`, () => {
    const result = format.write(parseSidwave(stereoScore([1, 2, 3, 4, 5, 6, 7, 9])));
    const [loss] = dropped(format.losses(result));
    assert.equal(loss.count, 2);
    assert.match(loss.message, /^Voices v7, v9 are not exported/);
    const third = format.write(parseSidwave(stereoScore([1, 3, 4, 7])));
    assert.deepEqual(dropped(format.losses(third)), []);
    assert.ok(format.losses(third).some((l) => /^Voices v7 play on a free channel/.test(l.message ?? "")));
    const notes = scoreNotes(read(format.read(third.bytes).yaml)), wanted = scoreNotes(read(stereoScore([1, 3, 4, 7])));
    assert.deepEqual(notes.map((v) => v.map((n) => n.midi)), [wanted[0], wanted[3], wanted[1], wanted[2], [], []].map((v) => v.map((n) => n.midi)));
  });

  test(`${name}: up to three voices stay a song for one SID, also when they are on the second SID or are chosen by number`, () => {
    for (const [voices, voiceIds] of [[[4, 5, 6]], [[1, 4]], [[1, 2, 3, 4, 5, 6], [1, 4, 6]]]) {
      const text = stereoScore(voices);
      const result = format.write(parseSidwave(text), voiceIds ? { voiceIds } : {});
      assert.ok(name === "cheesecutter" || format.lists(result.bytes) === 3);
      assert.deepEqual(dropped(format.losses(result)), []);
      const wanted = scoreNotes(exportEvents(parseSidwave(text), voiceIds ? { voiceIds } : {}));
      const notes = scoreNotes(read(format.read(result.bytes).yaml));
      if (name !== "cheesecutter") assert.deepEqual(notes.slice(0, wanted.length).map((v) => v.map((n) => n.midi)), wanted.map((v) => v.map((n) => n.midi)));
      else assert.deepEqual(notes.filter((v) => v.length).map((v) => v.map((n) => n.midi)), wanted.map((v) => v.map((n) => n.midi)));
    }
  });

  test(`${name}: the convert command writes six voices, and three with --voices 3`, async () => {
    const input = Buffer.from(stereoScore());
    const six = await convert(input, { from: "sidwave", to: name, verify: true, driver: stereoDriver });
    assert.equal(six.metrics.noteF1, 1);
    assert.equal(six.metrics.voiceAgreement, 1);
    assert.equal(six.metrics.voicesDropped, 0);
    const three = await convert(input, { from: "sidwave", to: name, verify: true, voices: 3, driver: monoDriver });
    assert.equal(format.lists(three.output), 3);
    assert.equal(three.metrics.voicesDropped, 3);
    if (name === "cheesecutter") assert.equal((await convert(input, { from: "sidwave", to: name, verify: true, driver: monoDriver })).metrics.voicesDropped, 3, "a mono driver holds three voices");
  });
}

test("GoatTracker: a song with six order lists is told from a song with three by its order lists", () => {
  const stereo = parseGoatTracker(exportGoatTracker(parseSidwave(stereoScore())).bytes);
  assert.equal(stereo.channels, 6);
  assert.deepEqual(parseGoatTracker(writeGoatTracker(stereo)).songs, stereo.songs);
  // Two subsongs with three lists each have six lists in a row, as one stereo subsong has.
  const mono = parseGoatTracker(exportGoatTracker(parseSidwave(stereoScore([1, 2, 3]))).bytes);
  const two = parseGoatTracker(writeGoatTracker({ ...mono, songs: [mono.songs[0], mono.songs[0]] }));
  assert.deepEqual([two.channels, two.songs.length, two.songs[0].length], [3, 2, 3]);
  assert.throws(() => writeGoatTracker({ ...mono, songs: [mono.songs[0].slice(0, 2)] }), GoatTrackerError);
});

test("GoatTracker: the settings that GTUltra appends name the channels of the song", () => {
  const { bytes } = exportGoatTracker(parseSidwave(stereoScore()));
  const ultra = (channels) => Uint8Array.from([...bytes, 0x1f, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, channels, 0, 0, 0]);
  assert.equal(parseGoatTracker(ultra(6)).channels, 6);
  const three = parseGoatTracker(ultra(3));
  assert.deepEqual([three.channels, three.songs[0].length], [3, 3]);
  const twelve = importGoatTracker(ultra(12));
  assert.ok(twelve.report.conversions.some((c) => /12 channels in GTUltra/.test(c)), JSON.stringify(twelve.report.conversions));
});

test("GoatTracker: a stereo song warns that GoatTracker 2 does not open it", () => {
  assert.ok(exportGoatTracker(parseSidwave(stereoScore())).warnings.some((w) => /GoatTracker Stereo or GTUltra/.test(w)));
  assert.ok(!exportGoatTracker(parseSidwave(stereoScore([1, 2, 3]))).warnings.some((w) => /Stereo/.test(w)));
});

test("SID-Wizard: a stereo module has the magic SWMS and keeps its order lists, instruments and tempo program on six tracks", () => {
  const { bytes } = exportSwm(parseSidwave(stereoScore(undefined, { tempo: 140 })));
  const module = parseSwm(bytes);
  assert.equal(module.kind, "sws");
  assert.equal(String.fromCharCode(...bytes.subarray(2, 6)), "SWMS");
  assert.ok(module.tempoTable.length > 1 && module.tempoTable.length <= 114);
  const back = importSwm(bytes);
  assert.equal(back.report.format, "sws");
  assert.ok(back.report.losses.every((l) => l.startsWith("instrument ")), JSON.stringify(back.report.losses));
  assert.match(back.yaml, /^sections:/m);
  assert.ok(Math.abs(parseSidwave(back.yaml).song.tempo - 140) < 0.5);
});

test("CheeseCutter: a stereo file has revision 129, settings of the second SID and two subtunes per song", () => {
  const { bytes } = exportCheeseCutter(parseSidwave(stereoScore()), { driver: stereoDriver });
  const song = parseCheeseCutter(bytes);
  assert.equal(song.version, 129);
  assert.ok(isStereoCt(song));
  assert.deepEqual(song.second, { sidModel: 1, fppres: 0 });
  assert.deepEqual([subtuneCount(song), ctSongCount(song)], [2, 1]);
  assert.deepEqual(parseCheeseCutter(writeCheeseCutter(song)), song);
  // The song table has 16 bytes per song: three list addresses, the speed and the volume of each SID.
  const table = song.pointers[CT.OFS.songTable], word = (at) => song.image[at] | (song.image[at + 1] << 8);
  for (let v = 0; v < 6; v++) assert.equal(word(table + Math.floor(v / 3) * 8 + (v % 3) * 2), song.pointers[v < 3 ? CT.OFS.orderListVoice1 + v : CT.OFS.orderListVoice4 + v - 3]);
  assert.deepEqual([song.image[table + 6], song.image[table + 14]], [song.speeds[0], song.speeds[1]]);
  assert.deepEqual([song.image[table + 7], song.image[table + 15]], [7, 7]);
});

test("CheeseCutter: the second song of a stereo file is read from subtunes 3 and 4", () => {
  const list = (n) => orderList([[0, n]]), silent = orderList([[0, 0]]);
  const sequence = (note) => rowsToSequence([{ note, inst: 0 }, { note: 0 }, { note: 0 }, { note: 1 }]);
  const base = smallSong({ version: 129, sequences: { 1: sequence(36), 2: sequence(40), 3: sequence(43) }, subtunes: [[list(1), silent, silent], [silent, silent, silent], [list(2), silent, silent], [silent, silent, list(3)]] });
  const first = importCheeseCutter(ctFile(base)), second = importCheeseCutter(ctFile(base), { song: 2 });
  const heard = (y) => read(y).voices.map((v) => v.notes[0]?.pitch);
  assert.equal(first.report.songs, 2);
  assert.deepEqual(heard(first.yaml), [48, undefined, undefined, undefined, undefined, undefined]);
  assert.deepEqual(heard(second.yaml), [52, undefined, undefined, undefined, undefined, 55]);
  assert.throws(() => importCheeseCutter(ctFile(base), { song: 3 }));
});

test("CheeseCutter: revision 128 is refused, a mono driver holds three voices and says what a stereo driver holds", () => {
  assert.throws(() => parseCheeseCutter(ctFile(ctInflated({ orders: [orderList([]), orderList([]), orderList([])], version: 128 }))), CheeseCutterError);
  const result = exportCheeseCutter(parseSidwave(stereoScore()), { driver: monoDriver });
  assert.equal(songOrderLists(parseCheeseCutter(result.bytes), 0).lists.length, 3);
  const [loss] = dropped(result.losses);
  assert.equal(loss.count, 3);
  assert.match(loss.message, /driver of the stereo editor/);
  const chosen = exportCheeseCutter(parseSidwave(stereoScore()), { driver: monoDriver, voiceIds: [1, 2, 4, 5] });
  assert.equal(dropped(chosen.losses).length, 1, "the best three of the chosen voices");
});

test("CheeseCutter: the raw player of the stereo editor is told by its version text", () => {
  const image = smallSong({ version: 129 }).subarray(0, 0xc300);
  const raw = (text) => { const player = Uint8Array.from([0x00, 0x0e, ...image.subarray(0x0e00)]); player.set(Buffer.from(text, "latin1"), 2 + 0x20); return player; };
  assert.equal(driverTemplate(raw("CC4.07S")).song.version, 129);
  assert.equal(driverTemplate(raw("CC4.07 ")).song.version, 12);
});

test("a score without a voice on the first SID uses the channels of the first SID; empty voices take no channel of a third SID", async () => {
  const { trackerVoices } = await import("../src/interchange/trackerVoices.ts");
  const score = read(stereoScore([4, 5]));
  const chosen = trackerVoices(score.voices, { chosen: false, capacity: 3, mono: "three channels" });
  assert.deepEqual([chosen.voices.map((v) => v.id), chosen.slots, chosen.channels, chosen.losses], [[4, 5], [0, 1], 3, []]);
});

const gtultra = process.env.GTULTRA_RELOC;
test("GTUltra loads the exported stereo song and its player plays every note of the six voices", { skip: gtultra ? false : "GTULTRA_RELOC does not name the gt2reloc of a GTUltra build" }, () => {
  const doc = parseSidwave(stereoScore()), dir = fs.mkdtempSync(path.join(os.tmpdir(), "sidwave-gtu-"));
  try {
    fs.writeFileSync(path.join(dir, "six.sng"), exportGoatTracker(doc).bytes);
    // -U6: six channels. The player for six channels assembles only with buffered register writes (-B1).
    execFileSync(gtultra, [path.join(dir, "six.sng"), path.join(dir, "six.sid"), "-U6", "-B1"], { cwd: dir, stdio: "ignore", env: { ...process.env, SDL_VIDEODRIVER: "dummy", SDL_AUDIODRIVER: "dummy" } });
    const trace = sidRegisterCalls(fs.readFileSync(path.join(dir, "six.sid")), 420);
    const played = registerNotes(trace), wanted = scoreNotes(exportEvents(doc));
    wanted.forEach((notes, v) => {
      assert.deepEqual(played[v].slice(0, notes.length).map((n) => n.midi), notes.map((n) => n.midi), `voice ${v + 1}`);
      notes.forEach((n, i) => assert.ok(Math.abs(played[v][i].call - played[v][0].call - (n.call - notes[0].call)) <= 1, `voice ${v + 1}, note ${i + 1}`));
    });
    assert.deepEqual([trace[100][0x17] & 7, trace[100][0x37] & 7], [4, 4], "each SID filters its third voice");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
