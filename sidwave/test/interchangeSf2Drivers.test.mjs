// SID Factory II drivers 12 to 16: the tables of each driver on hand-built files, and the example songs against the driver
// that is stored in each file.
import test from "#test/runner";
import assert from "#test/assert";
import yaml from "yaml";
import fs from "node:fs";
import path from "node:path";
import { parseSidwave } from "../src/sidwave.js";
import { Sf2Error, parseSf2 } from "../src/interchange/sf2.js";
import { importSf2 } from "../src/interchange/sf2Import.js";
import { SID_FACTORY_II } from "../src/interchange/formats/sf2.js";
import { skipUnless, toolPath } from "./helpers/differentialTools.mjs";
import { driverFile, hold } from "./helpers/sf2DriverFixtures.mjs";
import { psidFromSf2 } from "./helpers/sf2Differential.mjs";
import { compareSids, compileScoreToSid, haveEngine, irOf } from "./helpers/trackerDifferential.mjs";
import { assertQuality } from "./helpers/quality.mjs";

/** Imports a file, checks that the score compiles, and returns the document, the report and the losses as "code: text". */
function imported(bytes, options) {
  let result;
  assert.doesNotThrow(() => { result = importSf2(bytes, options); });
  const doc = yaml.parse(result.yaml);
  parseSidwave(result.yaml);
  return { result, doc, report: result.report, losses: result.report.losses.map((l) => `${l.code}: ${l}`) };
}
const groove = (doc, voice = 0, pattern = "01") => {
  const value = doc.voices[voice].patterns[pattern].groove;
  return typeof value === "string" ? value.split(" ") : value;
};
/** Registers of voice `v` in call `n` of the compiled score: frequency, pulse width and control. */
async function registers(text, calls) {
  const ir = await irOf(compileScoreToSid(text), calls / 50 + 0.5);
  return ir.calls.slice(1, calls + 1).map(({ sids: [{ regs }] }) => ({ freq: regs[0] | (regs[1] << 8), pulse: regs[2] | ((regs[3] & 15) << 8), control: regs[4], cutoff: (regs[22] << 3) | (regs[21] & 7) }));
}

test("driver 12: waveform, swapped pulse width, a gate off of two frames, tempo and transposition", () => {
  const { doc, report, losses } = imported(driverFile(12, {
    tables: { 1: { 0: [0x07, 0x58, 0x41, 0x35], 1: [0x15, 0x48, 0x15, 0x00] } }, tempo: [4, 5],
    sequences: { 1: [[0, 0x30], ...hold(2), [null, 0], [1, 0x34], ...hold(3)] }, tracks: [[[0, 1], [5, 1]]],
  }));
  assert.equal(report.driver, "12.00.00");
  assert.deepEqual(doc.tempo, { frames: [5, 6] });
  assert.deepEqual(report.tempo, { values: [4, 5], framesPerTickRange: [5, 6], alternating: true, clamped: 0 });
  assert.deepEqual(doc.instruments.i00, { waveform: "pulse", adsr: [0, 7, 5, 8], pulse_width: 0x530, hard_restart: { frames: 2, adsr: [0, 7, 5, 8] } });
  assert.equal(doc.instruments.i01.waveform, "tri");
  assert.equal(doc.instruments.i01.ring, true);
  assert.deepEqual(groove(doc), ["C4", "~", "~", "-", { note: "E4", inst: "i01" }, "~", "~", "~"]);
  assert.match(JSON.stringify(doc.tracks ?? doc.timeline), /\+5/);
  assert.deepEqual(losses, []);
});

test("driver 12: slide and vibrato commands on notes and held rows, and where the driver ends them", () => {
  const { doc, losses } = imported(driverFile(12, {
    tables: { 1: { 0: [0x07, 0x58, 0x21, 0] }, 0: { 0: [0x00, 0x20], 1: [0x10, 0x20], 2: [0x24, 0x02], 3: [0x30, 0x00], 4: [0x24, 0x0f] } },
    sequences: { 1: [[0, 0x30, 0], ...hold(3), [null, 0x30, 2], [null, 0x7e, 1], [null, 0x7e, 3], [null, 0x7e, 4], [null, 0x32], [null, 0x7e, 2], [null, 0x34, null, true], [null, 0x34, null, true]] },
  }));
  assert.deepEqual(doc.instruments.i00_su32.slide, { add: 32, wrap: true });
  // A period of 10 frames is 25.6 steps of 1/256 per frame; the player uses 26.
  assert.deepEqual(losses, ["vibrato.approximated: 2 vibrato(s) have a period that SIDWave rounds, so they slowly run out of phase with the driver."]);
  const row = groove(doc);
  assert.equal(row[0].inst ?? doc.voices[0].instrument, "i00_su32");
  // Five frames per direction, a quarter of a semitone per frame: 12 x log2(1 + 2.5 x (2^(1/12) - 1) / 4) = 0.63 semitones.
  assert.deepEqual(row[4].vibrato, { depth: 0.63, rate: 5.01 });
  assert.deepEqual(row[5], { note: "~", set: { vibrato: false, slide: { add: -32, wrap: true } } });
  assert.equal(row[6], "~", "driver 12 ignores command 3");
  assert.deepEqual(row[7], { note: "~", set: { slide: false } }, "a vibrato below 0.015 semitones is left out, and it ends the slide");
  assert.deepEqual(row[9], { note: "~", set: { vibrato: { depth: 0.63, rate: 5.01 } } });
  assert.deepEqual(row[10], { note: "E4", legato: true, set: { vibrato: false } }, "a tied note of another pitch ends the vibrato");
  assert.equal(row[11], "~", "a tied note of the same pitch only holds");
});

test("a slide that a tied note ends becomes a glide to that note, a bend, or is left out", () => {
  const slide = (add, target, wave = 0x21) => imported(driverFile(12, {
    tables: { 1: { 0: [0x07, 0x58, wave, 0] }, 0: { 0: [add >> 8, add & 255], 1: [0x00, 0x10] } },
    sequences: { 1: [[0, 0x30], [null, 0x7e, 0], ...hold(3), [null, target, null, true], ...hold(2)] },
  }));
  // C4 to E4 is 1158 register units; 16 frames of 72 end within a semitone of it.
  const glide = groove(slide(72, 0x34).doc);
  assert.equal(glide[1].note, "E4");
  assert.equal(glide[1].legato, true);
  assert.ok(glide[1].portamento >= 14 && glide[1].portamento <= 17, JSON.stringify(glide[1]));
  assert.equal(glide[5], "~");
  const bend = slide(72, 0x40);
  assert.deepEqual([groove(bend.doc)[1].note, groove(bend.doc)[1].bend.to], ["C4", 4]);
  assert.deepEqual(groove(bend.doc)[5], { note: "E5", legato: true });
  assert.deepEqual(bend.losses, []);
  // A waveform without its gate bit needs a wave table, which does not set pitches, so the bend stays possible.
  assert.ok(groove(slide(72, 0x40, 0x20).doc)[1].bend);

  const several = imported(driverFile(12, {
    tables: { 1: { 0: [0x07, 0x58, 0x21, 0] }, 0: { 0: [0, 72], 1: [0x10, 40] } },
    sequences: { 1: [[0, 0x30, 0], ...hold(1), [null, 0x7e, 1], ...hold(1), [null, 0x37, null, true], ...hold(3)] },
  }));
  assert.match(several.losses.join("\n"), /slide\.dropped: 2 slide\(s\) that a tied note ends/);
  assert.deepEqual(groove(several.doc), ["C4", "~", "~", "~", { note: "G4", legato: true }, "~", "~", "~"]);

  const attack = imported(driverFile(12, {
    tables: { 1: { 0: [0x07, 0x58, 0x21, 0] }, 0: { 0: [0, 72] } }, sequences: { 1: [[0, 0x30, 0], ...hold(3), [null, 0x40, null, true], ...hold(3)] },
  }));
  assert.equal(groove(attack.doc)[0].bend.to, 4);
  assert.deepEqual(Object.keys(attack.doc.instruments), ["i00"]);
  // A slide of less than half a semitone has no bend.
  assert.match(slide(1, 0x40).losses.join("\n"), /slide\.dropped: 1 slide/);
});

test("the init table sets the main volume, and with four columns the filter registers of the song", () => {
  const base = { tables: { 1: { 0: [0x07, 0x58, 0x21, 0] }, 8: { 0: [0, 9] } }, sequences: { 1: [[0, 0x30], ...hold(3)] } };
  assert.deepEqual(imported(driverFile(12, base)).doc.sids, [{ id: "sid1", address: "$D400", volume: 9 }]);
  const wide = imported(driverFile(12, { ...base, minor: 1, columns: { 8: 4 }, tables: { ...base.tables, 8: { 0: [0, 0x1f, 0xf4, 0x20] } } }));
  assert.deepEqual(wide.doc.global_table, { steps: [{ d415: 0, d416: 0x20, d417: 0xf4, d418: 0x1f }] });
});

test("driver 13: noise attack, dive, untransposed notes and pulse sweeps", () => {
  const { doc, losses } = imported(driverFile(13, {
    tables: { 1: { 0: [0x05, 0xe3, 0x41, 0x21, 0x07, 0x10, 0], 1: [0x06, 0x07, 0x41, 0x32, 0x83, 0x40, 0], 2: [0x09, 0x07, 0x41, 0x08, 0x80, 0x20, 0], 3: [0x09, 0x07, 0x41, 0x48, 0x80, 0, 0] } },
    sequences: { 1: [[0, 0x30], ...hold(1), [1, 0x30], ...hold(1), [2, 0x30], ...hold(1), [3, 0x30], ...hold(1)] }, tracks: [[[4, 1]]],
  }));
  const { i00, i01, i02, i03 } = doc.instruments;
  assert.equal(i00.hard_restart, undefined, "two frames with the ADSR at 0 are the default restart of SIDWave");
  assert.deepEqual(i00.wavetable.map((s) => [s.wave, s.frames]), [["pulse", 1], ["noise", 2], ["pulse", 1]]);
  assert.deepEqual(i00.pulsetable, { steps: [{ set: 0x120, frames: 1 }, { add: 32, frames: 8 }, { add: -32, frames: 8 }], loop: 1, wrap: true });
  assert.deepEqual(i01.slide, { add: -256 });
  assert.deepEqual(i01.pulsetable, { steps: [{ set: 0x230, frames: 1 }, { add: 48, frames: 3 }, { set: 0x200, frames: 1 }], loop: 1, wrap: true });
  assert.equal(i02.pulsetable, undefined);
  assert.equal(i02.pulse_width, 0x800);
  assert.deepEqual(i03.pulsetable.steps, [{ set: 0x840, frames: 1 }, { set: 0x800, frames: 1 }]);
  const names = groove(doc).filter((e) => e !== "~").map((e) => e.note ?? e);
  assert.deepEqual([names[0], names[2]], ["C4", "G#3"], "the transposition +4 of the entry is taken off the untransposed note");
  assert.deepEqual(losses, []);
});

test("driver 13: the arpeggio follows a counter that runs through the song", () => {
  const file = (rows, tempo) => driverFile(13, { tables: { 1: { 0: [0x09, 0x07, 0x41, 0x08, 0, 0x8c, 1] } }, tempo, sequences: { 1: rows } });
  // Four frames per row: every note starts on an even count, so the first frame is not raised.
  const even = imported(file([[0, 0x30], ...hold(3)], [3])).doc;
  assert.deepEqual(even.instruments.i00.wavetable.map((s) => s.note), [undefined, "+12"]);
  assert.equal(even.instruments.i00.loop, 0);
  // Five frames per row: the note on the second row starts on an odd count.
  const odd = imported(file([[0, 0x30], [null, 0x30], ...hold(2)], [4])).doc;
  assert.deepEqual(Object.keys(odd.instruments), ["i00", "i00_p1"]);
  assert.deepEqual(odd.instruments.i00_p1.wavetable.map((s) => s.note), ["+12", undefined]);
});

test("driver 13: a note that does not name its instrument keeps the pulse sweep, and a dive goes on through a tied note", () => {
  const { doc, losses } = imported(driverFile(13, {
    tables: { 1: { 0: [0x05, 0xe3, 0x41, 0x21, 0x07, 0x40, 0] } },
    sequences: { 1: [[0, 0x30], [null, 0x30], [null, 0x30], [null, 0x30], [null, 0x32, null, true], ...hold(3)] },
  }));
  assert.equal(doc.instruments.i00.pulsetable.reset, false);
  assert.match(losses.join("\n"), /pulse\.approximated: Instrument 0: 3 of 4 note\(s\) continue the pulse width/);
  assert.match(losses.join("\n"), /slide\.approximated: 1 tied note\(s\) on an instrument with a dive/);
});

const D14 = {
  1: { 0: [0x1f, 0x00, 0xc0, 0, 1, 0], 1: [0x06, 0x07, 0x00, 0, 4, 2], 2: [0x06, 0x07, 0x00, 0, 6, 5] },
  2: { 0: [0x81, 0x9f], 1: [0x7f, 2], 2: [0x41, 0], 3: [0x7f, 2], 5: [0x11, 0x0c], 6: [0x19, 0x80], 7: [0x41, 0x00], 8: [0x7f, 5] },
  3: { 1: [0x88, 0x00, 0x01], 2: [0x00, 0x20, 0x03], 3: [0x7f, 0, 2], 4: [0x84, 0x00, 0x81], 5: [0x7f, 0, 5], 6: [0x0f, 0xf0, 0x02], 7: [0x0f, 0xf0, 0x00], 8: [0x7f, 0, 6] },
  4: { 0: [0x97, 0x00, 0xf1], 1: [0x0f, 0xfd, 0x03], 2: [0x7f, 0, 2] },
};

test("driver 14: wave, pulse and filter tables and the two kinds of gate off", () => {
  const { doc, losses } = imported(driverFile(14, { tables: D14, sequences: { 1: [[0, 0x30], ...hold(3), [1, 0x30], ...hold(1), [2, 0x30], ...hold(1)] } }));
  const { i00, i01, i02 } = doc.instruments;
  assert.equal(i00.hard_restart, undefined);
  assert.deepEqual(i01.hard_restart, { frames: 1, adsr: [0, 6, 0, 7] });
  assert.deepEqual(i00.wavetable.map((s) => [s.wave, s.note, s.frames]), [["noise", "G2", 1], ["pulse", undefined, 1]]);
  assert.equal(i00.loop, undefined);
  assert.deepEqual(i00.pulsetable, { steps: [{ set: 0x800, frames: 2 }, { add: 32, frames: 4 }], loop: 1, wrap: true });
  // The row that jumps to itself adds $7F05 once, and the program continues in the rows after it.
  assert.deepEqual(i01.pulsetable, { steps: [{ set: 0x400, frames: 1 }, { add: -256, frames: 1 }, { add: -16, frames: 4 }], loop: 2, wrap: true });
  assert.deepEqual(i02.wavetable.map((s) => [s.wave, s.note, s.test ?? false]), [["tri", "+12", false], ["tri", "+0", true], ["pulse", undefined, false]]);
  assert.equal(i02.loop, 0);
  // -3 of 4096 for four frames is -6 of 2048.
  assert.deepEqual(i00.filtertable, { steps: [{ cutoff: 0x380, resonance: 15, type: "lowpass", frames: 1 }, { add: -2, frames: 2 }, { add: -1, frames: 2 }] });
  assert.deepEqual(doc.sids[0].filter, { owner: "v1", route: [1] });
  assert.equal(losses.length, 1);
  assert.match(losses[0], /filter\.approximated: .*keeps its last value/);
});

test("driver 14: two tracks with filter programs, a row without a passband, slides and a vibrato in register units", () => {
  const { doc, losses } = imported(driverFile(14, {
    tables: { ...D14, 4: { 0: [0x80, 0x10, 0x01], 1: [0x7f, 0, 1] }, 0: { 0: [0, 0xff, 0xf0], 1: [1, 3, 0x50], 2: [2, 0, 0], 3: [0, 0, 0x10] } },
    sequences: { 1: [[0, 0x30, 0], ...hold(1), [1, 0x30, 1], ...hold(1), [1, 0x30, 2], ...hold(1), [1, 0x30, 3], [null, 0x7e]] }, tracks: [[[0, 1]], [[0, 1]]],
  }));
  assert.equal(doc.sids, undefined);
  assert.deepEqual(doc.instruments.i00_sd16.slide, { add: -16, wrap: true });
  assert.deepEqual(doc.instruments.i01_su16.slide, { add: 16, wrap: true });
  // Four frames of $50 per direction swing 160 register units around C4 (4455): 0.61 semitones at 50.12 / 8 Hz.
  assert.deepEqual(groove(doc)[2].vibrato, { depth: 0.61, rate: 6.27 });
  assert.doesNotMatch(losses.join("\n"), /vibrato/, "a period of 8 frames is exact");
  assert.match(losses.join("\n"), /without a passband/);
  assert.match(losses.join("\n"), /newest note with a filter program/);
});

const TINY = { 1: { 0: [0x4a, 0x08, 0x35, 0x10, 0], 1: [0x0a, 0x08, 0x00, 0x00, 3] }, 2: { 0: [0x81, 0xdf], 1: [0x41, 0], 2: [0x7f, 1], 3: [0x21, 0], 4: [0x20, 3], 5: [0x7f, 3], 7: [0x11, 0], 8: [0x7f, 7] } };

test("drivers 15 and 16: the first frame opens the gate on the old pitch, and the sweep adds to the pulse width", () => {
  for (const major of [15, 16]) {
    const { doc, report } = imported(driverFile(major, { tables: { ...TINY, 0: { 0: [0x00, 0x40] } }, tempo: [2, 3], sequences: { 1: [[0, 0x30, 0], ...hold(3), [1, 0x32], ...hold(3)] } }));
    assert.deepEqual(report.tempo.values, [2, 3]);
    const name = major === 15 ? "i00_su64" : "i00";
    assert.equal(name in doc.instruments, true, "driver 16 ignores commands");
    const { wavetable, pulsetable, hard_restart: restart } = doc.instruments[name];
    assert.deepEqual(wavetable.map((s) => [s.wave, s.note, s.frames]), [["none", "hold", 1], ["noise", "B7", 1], ["pulse", undefined, 1]].map((s) => (s[1] === "B7" ? [s[0], wavetable[1].note, 1] : s)));
    assert.match(wavetable[1].note, /^[AB]#?7$/);
    assert.deepEqual(pulsetable, { steps: [{ set: 0x530, frames: 1 }, { add: 16, frames: 255 }], loop: 1, wrap: true });
    assert.deepEqual(restart, { frames: 2, adsr: [4, 10, 0, 0] });
    assert.deepEqual([doc.instruments.i01.loop, doc.instruments.i01.pulsetable], [1, undefined]);
  }
});

test("driver 15.02: another restart, and a command that moves the wave program", () => {
  const song = (minor) => imported(driverFile(15, {
    minor, tables: { ...TINY, 0: { 0: [0x30, 0x07] } }, sequences: { 1: [[0, 0x30, 0], ...hold(3), [0, 0x32], [null, 0x7e, 0], ...hold(2)] },
  })).doc;
  const doc = song(2);
  assert.deepEqual(doc.instruments.i00.hard_restart, { frames: 2, adsr: [0, 15, 0, 0] });
  assert.deepEqual(doc.instruments.i00_w7.wavetable.map((s) => s.wave), ["none", "tri"]);
  assert.deepEqual(groove(doc)[5], { note: "~", set: { wavetable: { use: "i00_w7", step: 1 } } });
  assert.deepEqual(Object.keys(song(1).instruments), ["i00"], "driver 15.01 has no wave command");
});

test("typed losses of the song structure: moved notes, gate rows, commands on rests, stop marks and a long tempo table", () => {
  const { doc, losses, report } = imported(driverFile(12, {
    tables: { 1: { 0: [0x07, 0x58, 0x21, 0] }, 0: { 0: [0, 0x20] } }, tempo: Array.from({ length: 17 }, (_, i) => 3 + (i === 16 ? 2 : i % 2)),
    sequences: { 1: [[0, 0x6f], [null, 0], [null, 0x7e], [null, 0, 0]], 2: [[null, 0x7e], [0, 0x01], ...hold(2)] }, tracks: [[[0, 1], "stop"], [[-12, 2]]],
  }));
  assert.match(losses.join("\n"), /pitch\.octave: 2 notes/);
  assert.match(losses.join("\n"), /timing\.approximated: 1 row\(s\) open the gate again/);
  assert.match(losses.join("\n"), /command\.dropped: 1 command\(s\) on a note off row/);
  assert.match(losses.join("\n"), /loop\.restart: 1 track\(s\) stop/);
  assert.match(losses.join("\n"), /tempo\.simplified: The tempo table has 17 values/);
  assert.deepEqual(groove(doc, 1, "02")[0], "-", "a hold before the first note is silent");
  assert.equal(report.loop.length, 2);
  assert.equal(doc.voices[0].patterns["01"].groove.split(" ")[0], doc.voices[0].patterns["01"].groove.split(" ")[2]);
});

test("a song that exceeds the table limits of SIDWave is imported without the parts that do not fit", () => {
  // Each arpeggio start of a period of 128 frames is an instrument of its own. One such instrument fits, eight do not.
  const arpeggio = (count) => imported(driverFile(13, {
    tables: { 1: Object.fromEntries(Array.from({ length: count }, (_, i) => [i, [0x09, 0x07, 0x41, 0x08, 0, 0x8c, 0x55 + i]])) }, tempo: [4],
    sequences: Object.fromEntries(Array.from({ length: count }, (_, i) => [i + 1, Array.from({ length: 64 }, (_, k) => [k ? null : i, 0x30])])),
    tracks: [Array.from({ length: count }, (_, i) => [0, i + 1])],
  }));
  assert.deepEqual(arpeggio(1).losses, []);
  assert.match(arpeggio(8).losses[0], /wavetable\.approximated: The arpeggios start at the same point/);
  const long = (id) => Object.fromEntries(Array.from({ length: 256 }, (_, r) => [r, id === 3 ? [r % 2 ? 0 : 0x88, r, 1] : [r % 2 ? 0 : 0x90, r, 1]]));
  // Each instrument starts at another row, so its pulse and filter programs are its own.
  const programs = (count) => imported(driverFile(14, {
    tables: { ...D14, 1: Object.fromEntries(Array.from({ length: count }, (_, i) => [i, [0x1f, 0x00, 0xc0, 0, i, i]])), 2: { 0: [0x41, 0], 1: [0x7f, 0] }, 3: long(3), 4: long(4) },
    sequences: { 1: Array.from({ length: count }, (_, i) => [[i, 0x30], ...hold(3)]).flat() },
  }));
  const { doc, losses } = programs(32);
  assert.match(losses.join("\n"), /pulse\.approximated: Pulse programs are not imported/);
  assert.equal(doc.instruments.i00.pulsetable, undefined);
  assert.ok(doc.instruments.i00.filtertable, "the filter programs still fit");
  assert.ok(programs(2).doc.instruments.i00.pulsetable, "two such programs fit");
  const fast = imported(driverFile(12, { tables: { 1: { 0: [0x07, 0x58, 0x21, 0] } }, tempo: [1], sequences: { 1: [[0, 0x30], [null, 0x32], [null, 0x34], [null, 0x35]] } }));
  assert.match(fast.losses.join("\n"), /hard-restart\.approximated/);
  assert.deepEqual(fast.doc.instruments.i00.hard_restart, { frames: 0 });
});

test("NP20 and unknown drivers are refused with a typed loss; damaged files are typed errors", () => {
  const refusal = (bytes, text) => assert.throws(() => importSf2(bytes), (e) => e instanceof Sf2Error && text.test(e.message) && e.loss?.code === "driver.unsupported" && e.loss.severity === "lost");
  refusal(driverFile(148, { name: "NP20.4.00.00" }), /uses the NP20 driver; only drivers 11\.00 to 11\.05 .* and 12 to 16/);
  refusal(driverFile(17), /driver 17\.00/);
  const rows = { sequences: { 1: [[0, 0x30], ...hold(3)] } };
  const fails = (major, spec, text, options) => assert.throws(() => importSf2(driverFile(major, spec), options), text);
  fails(13, { ...rows, columns: { 1: 6 } }, /table 1 \(Instruments\) has 6 column\(s\); driver 13 needs 7/);
  fails(12, { ...rows, trackCount: 6 }, /has 6 tracks; driver 12 has three/);
  fails(12, rows, /does not exist; the file has 1/, { song: 2 });
  fails(12, rows, /positive integer/, { song: 0 });
  fails(12, rows, /more than 2 ticks/, { maxRows: 2 });
  fails(12, { ...rows, tempo: [] }, /holds no tempo value/);
  fails(12, { sequences: { 1: [[0, 0]] }, tables: { 1: {} }, tracks: [[[0, 1]]], columns: { 7: 0 } }, Sf2Error);
});

test("the convert registry reports the typed losses of the import", () => {
  const read = SID_FACTORY_II.read(driverFile(14, { tables: D14, sequences: { 1: [[0, 0x30], ...hold(3)] } }), {});
  assert.deepEqual(read.losses.map((l) => [l.stage, l.code, l.severity]), [["read", "filter.approximated", "approx"]]);
});

const engine = await haveEngine();
test("the compiled score plays slides, dives, sweeps and tables frame by frame as the drivers do", { skip: engine ? false : "libsidplayfp-wasm not available" }, async () => {
  const dive = await registers(imported(driverFile(13, { tables: { 1: { 0: [0x05, 0xe3, 0x41, 0x21, 0x03, 0x50, 0] } }, sequences: { 1: [[0, 0x30], ...hold(3)] } })).result.yaml, 12);
  const start = dive.findIndex((r) => r.control === 0x41);
  const note = dive.slice(start, start + 8);
  assert.deepEqual(note.map((r) => note[0].freq - r.freq), [0, 1, 2, 3, 4, 5, 6, 7].map((n) => n * 256));
  assert.deepEqual(note.map((r) => r.control), [0x41, 0x81, 0x81, 0x41, 0x41, 0x41, 0x41, 0x41]);
  assert.deepEqual(note.map((r) => r.pulse), [0x120, 0x140, 0x160, 0x180, 0x1a0, 0x180, 0x160, 0x140]);
});

// ---- differential against the real drivers -----------------------------------------------------------------------
const MUSIC = path.join(toolPath("SIDWAVE_SF2_DIR"), "SIDFactoryII/music");
const listSongs = () => fs.readdirSync(MUSIC, { recursive: true }).map(String).filter((name) => name.endsWith(".sf2")).sort().map((name) => path.join(MUSIC, name));
const songs = fs.existsSync(MUSIC) ? listSongs() : [];
const reason = skipUnless("SIDWAVE_SF2_DIR", songs.length > 0, `no SID Factory II checkout with example songs at ${MUSIC}`) || skipUnless([], engine, "libsidplayfp-wasm not available");
/**
 * Fixed alignment, not searched: the driver opens the gate of the first note on call 4 (call 0 is its init, call 3 reads
 * the first row and the note starts two calls later), SIDWave on call 1.
 */
const STARTUP_CALLS = 3;
/** The example songs per driver, and the lowest agreement of a voice and of a song. The medians are the same for all. */
const FLOORS = {
  12: { songs: 5, gateVoice: 0.92, gateSong: 0.94, noteSong: 0.95 },
  13: { songs: 2, gateVoice: 0.97, gateSong: 0.98, noteSong: 0.95 },
  14: { songs: 3, gateVoice: 0.97, gateSong: 0.98, noteSong: 0.88 },
  15: { songs: 2, gateVoice: 0.93, gateSong: 0.94, noteSong: 0.93 },
  16: { songs: 1, gateVoice: 0.94, gateSong: 0.96, noteSong: 0.95 },
};

for (const [major, floors] of Object.entries(FLOORS)) {
  test(`differential: the driver inside each driver ${major} example song against the imported score`, { skip: reason, timeout: 1_800_000 }, async () => {
    const files = songs.map((file) => fs.readFileSync(file)).filter((bytes) => parseSf2(bytes).driver.major === Number(major));
    assert.equal(files.length, floors.songs);
    const rows = [];
    for (const [index, bytes] of files.entries()) {
      const { result, report } = imported(bytes);
      const { agree, fdiffClasses } = await compareSids(psidFromSf2(bytes, 0), compileScoreToSid(result.yaml), 20, -STARTUP_CALLS);
      const fmt = (values) => values.map((v) => v.toFixed(3)).join("/");
      console.log(`# driver ${report.driver} song ${index + 1}: gate ${fmt(agree.gate)}, note ${fmt(agree.pitch)} (of ${agree.both.join("/")} calls with both gates on), best shift ${agree.bestShift}, F-diff ${JSON.stringify(fdiffClasses)}`);
      rows.push({ name: `driver ${major} song ${index + 1}`, gate: agree.gate, note: agree.pitch, both: agree.both });
    }
    assertQuality(rows, { ...floors, gateMedian: 0.95, noteMedian: 0.85 });
  });
}
