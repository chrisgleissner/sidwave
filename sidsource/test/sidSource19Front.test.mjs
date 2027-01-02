// SPDX-License-Identifier: GPL-2.0-or-later
import test from "#test/runner";
import assert from "#test/assert";
import { stringify } from "yaml";
import { parseSidSource } from "../src/sidsource.js";
import { compileSidSourceToPrg } from "../src/sidSourceCompiler.js";
import { compileSidSourceBytes, lintSidSource } from "../src/sidSourceOps.js";
import { parseSidFile } from "../src/sidFile.js";
import { gridCall } from "../src/sidsource16/clock.js";

function score(instrument = {}, groove = ["C3"], fields = {}) {
  return {
    sidsource: 1.9, tempo: { frames: [8], row: 0.25 },
    instruments: { lead: { waveform: "pulse", adsr: [0, 4, 8, 4], ...instrument } },
    voices: [{ id: 1, instrument: "lead", patterns: { a: { length: 0.25, groove } } }],
    tracks: { v1: { play: "a" } }, ...fields,
  };
}

const pulse = { steps: [{ set: 560 }, { add: 12, frames: 20 }] };
const filter = { steps: [{ cutoff: 430 }, { add: 3, frames: 30 }] };
const refuse = (raw, path, remedy) => assert.throws(() => parseSidSource(raw), (error) => {
  assert.equal(error.path, path);
  assert.match(error.message, remedy);
  return true;
});

test("normalizes 1.9 fields, and the player has all of them", () => {
  const raw = score({
    tables_end: "next_attack", row_pause: { pulsetable: 2 }, pulsetable: "continue",
    filtertable: { ...filter, delay: "1/2", continue: true, wrap: true, steps: [{ cutoff: 430, type: "none" }] },
    vibrato: { depth_reg: 24, period: "3/2", rise: "1/4" },
  }, [{ note: "C3", set: { volume: 11 } }, { note: "~", set: { pulsetable: "pause" } }, { note: "-", late: -1, set: { type: "none" } }],
  { speed: 4, tempo: { frames: ["7/4", "2/4"], row: "1/4", row_pause: { pitch: 0 } } });
  const doc = parseSidSource(stringify(raw));
  const inst = doc.instruments.lead;
  assert.deepEqual(inst.tables_end, { wavetable: "next_attack", pulsetable: "next_attack", filtertable: "next_attack" });
  assert.deepEqual(inst.row_pause, { pulsetable: 2 });
  assert.equal(inst.pulsetable, "continue");
  assert.equal(inst.filtertable.delay, 0.5);
  assert.equal(inst.filtertable.continue, true);
  assert.equal(inst.filtertable.wrap, true);
  assert.equal(inst.filtertable.steps[0].type, 0);
  assert.deepEqual(inst.vibrato, { depth_reg: 24, period: 1.5, rise: 0.25 });
  assert.deepEqual(doc.tempoGrid, { frames: [1.75, 0.5], row: 0.25, rowPause: { pitch: 0 } });
  assert.deepEqual(doc.voices[0].patterns.a.groove, [
    { note: "C3", set: { volume: 11 } }, { note: "~", set: { pulsePause: true } }, { note: "-", late: -1, set: { type: 0 } },
  ]);
  assert.ok(compileSidSourceToPrg(doc));
});

test("new forms give a 1.9 remedy in each older version", () => {
  const forms = [
    [score({ tables_end: "next_attack" }), "$.instruments.lead.tables_end"],
    [score({ row_pause: { pulsetable: 0 } }), "$.instruments.lead.row_pause"],
    [score({ pulsetable: "continue" }), "$.instruments.lead.pulsetable"],
    [score({ filtertable: { ...filter, delay: 1 } }), "$.instruments.lead.filtertable.delay"],
    [score({ filtertable: [{ cutoff: 400, type: "none" }] }), "$.instruments.lead.filtertable[0].type"],
    [score({}, ["C3", { note: "~", set: { pulsetable: "pause" } }]), "$.voices[0].patterns.a.groove[1].set.pulsetable"],
    [score({}, [{ note: "-", late: -2 }]), "$.voices[0].patterns.a.groove[0].late"],
    [score({ vibrato: { period: 6, depth_reg: 20 } }), "$.instruments.lead.vibrato.period"],
    [score({}, ["C3"], { tempo: { frames: ["7/2"] } }), "$.tempo.frames[0]"],
    [score({}, ["C3"], { tempo: { frames: [7], row_pause: { pitch: 0 } } }), "$.tempo.row_pause"],
    [score({}, ["C3"], { copyright: "2027 Test Studio" }), "$.copyright"],
  ];
  for (const version of [1.7, 1.8]) for (const [raw, path] of forms) {
    refuse({ ...raw, sidsource: version }, path, /needs sidsource: 1\.9; change the version/);
  }
});

test("checks combinations of table settings and entry kinds before compilation", () => {
  const entry = "$.voices[0].patterns.a.groove[0]";
  refuse(score({ tables_end: {} }), "$.instruments.lead.tables_end", /expected release, hard_restart, next_attack/);
  refuse(score({ tables_end: "hard_restart", pulsetable: { ...pulse, reset: false } }),
    "$.instruments.lead.tables_end", /reset: false.*use next_attack/);
  refuse(score({ tables_end: "release", pulsetable: { alternate: [500, 600] } }),
    "$.instruments.lead.tables_end", /alternate.*use next_attack/);
  refuse(score({ filtertable: { ...filter, reset: false, delay: 0 } }),
    "$.instruments.lead.filtertable.delay", /no start to delay/);
  refuse(score({}, [{ note: "C3", set: { filtertable: { use: "sweep" } } }], { tables: { filtertable: { sweep: { ...filter, delay: 1 } } } }),
    entry + ".set.filtertable", /table has delay/);
  refuse(score({ pulsetable: { ...pulse, delay: 1 } }), "$.instruments.lead.pulsetable.delay", /field of filter tables/);
  refuse(score({ filtertable: { ...filter, wrap: true, steps: [{ jump: { use: "tail", step: 0 } }] } }, ["C3"],
    { tables: { filtertable: { tail: filter } } }), "$.instruments.lead.filtertable.steps[0].jump", /different wrap/);
  refuse(score({}, [{ note: "C3", set: { adsr: [0, 0, 0, 0] } }]), entry + ".set.adsr", /write it in with/);
  refuse(score({}, [{ note: "-", set: { adsr: [0, 0, 0, 0] } }]), entry + ".set.adsr", /needs a sounding note/);
  refuse(score({}, [{ note: "C3", set: { pulsetable: "pause" } }]), entry + ".set.pulsetable", /nothing to hold/);
  refuse(score({}, [{ note: "~", late: 1 }]), entry + ".late", /late needs a note or a rest/);
  refuse(score({}, ["C3", { note: "-", late: 8 }, "D3"]), "$.voices[0].patterns.a.groove[1].late", /late moves an entry/);
});

test("checks effective grids and rejects a bend that cannot finish on the pitch clock", () => {
  const paused = { frames: [4], row_pause: { pitch: 0 } };
  refuse(score({}, [{ note: "C3", bend: { to: "D3", frames: 7 }, len: 0.5 }, "-"], { tempo: paused }),
    "$.voices[0].patterns.a.groove[0]", /reach its target/);
  refuse(score({}, [{ note: "C3", bend: { to: "D3", beats: 0.25 } }], { tempo: paused }),
    "$.voices[0].patterns.a.groove[0].bend.beats", /use bend.frames/);
  refuse(score({}, ["C3"], { tempo: { frames: [1], row_pause: { pitch: 0 } } }), "$.tempo.row_pause.pitch", /at least 2 player calls/);
  const instrument = { row_pause: { pulsetable: 0 } };
  refuse(score(instrument, ["C3"], { tracks: { v1: { play: "a", tempo: 120 } } }),
    "$.instruments.lead.row_pause.pulsetable", /needs a frame grid/);
  assert.equal(parseSidSource(score(instrument, ["C3"], { tempo: { frames: [1, 4] } })).instruments.lead.row_pause.pulsetable, 0);
});

test("checks exact vibrato locally and after merging a note override", () => {
  const at = "$.instruments.lead.vibrato";
  refuse(score({ vibrato: { depth_reg: 20, period: 7 } }), at + ".period", /even number/);
  refuse(score({ vibrato: { depth_reg: 20, period: 6, rate: 5 } }), at, /use rate or period/);
  refuse(score({ vibrato: { depth_reg: 20, period: 6, fade: 1 } }), at + ".fade", /needs rate/);
  refuse(score({ vibrato: { depth: 0.5, period: 6 } }), at + ".period", /needs depth_reg/);
  refuse(score({ vibrato: { depth_reg: 20, rate: 5, rise: 1 } }), at + ".rise", /rise needs period/);
  refuse(score({ vibrato: { depth_reg: 20, period: 8, rise: 4 } }, [{ note: "C3", vibrato: { period: 4 } }]),
    "$.voices[0].patterns.a.groove[0].vibrato.rise", /half of the period/);
  const doc = parseSidSource(score({ vibrato: { depth_reg: 20, period: 6, rise: 3 } }, [{ note: "C3", vibrato: { rate: 5 } }]));
  assert.deepEqual(doc.voices[0].patterns.a.groove[0].vibrato, { rate: 5 });
});

test("fractional frame grids give integer row lengths and fractional beats compile like numbers", () => {
  const doc = parseSidSource(score({}, ["C3", "-", "D3"], { speed: 2, tempo: { frames: ["7/2", "5/2"] } }));
  assert.deepEqual([0, 0.25, 0.5, 0.75, 1].map((beat) => gridCall(doc.tempoGrid, beat, 2)), [0, 7, 12, 19, 24]);
  assert.equal(compileSidSourceToPrg(doc).totalFrames, 19);
  for (const [frame, pattern] of [["7/2", /3\.5 player calls/], ["9007199254740993/9007199254740992", /at most 65535/], [3.5, /whole number/], ["3/0", /denominator above 0/]]) {
    refuse(score({}, ["C3"], { tempo: { frames: [frame] } }), "$.tempo.frames[0]", pattern);
  }
  const beats = (row) => compileSidSourceToPrg(parseSidSource(score({}, ["C3"], { tempo: { frames: [5], row } }))).prg;
  assert.deepEqual(beats("1/12"), beats(0.08333333333333333));
});

test("changing only an old header preserves PRG and SID bytes; copyright changes only the SID header", () => {
  const raw = score({ pulsetable: { ...pulse, continue: true } }, ["C3", "~", "-"]);
  const old = compileSidSourceBytes(parseSidSource({ ...raw, sidsource: 1.8 }), { format: "sid" });
  const raised = compileSidSourceBytes(parseSidSource(raw), { format: "sid" });
  const copyright = compileSidSourceBytes(parseSidSource({ ...raw, copyright: "2027 Test Studio" }), { format: "sid" });
  assert.deepEqual(raised.bytes, old.bytes);
  assert.equal(parseSidFile(raised.bytes).released, "c64bridge SIDSOURCE");
  assert.equal(parseSidFile(copyright.bytes).released, "2027 Test Studio");
  assert.deepEqual(copyright.result.prg, old.result.prg);
});

test("SID v5 shortens copyright, then author, then title with a warning for each", () => {
  const doc = parseSidSource(score({}, ["C3"], { title: "T".repeat(100), author: "A".repeat(80), copyright: "R".repeat(50) }));
  const v5 = compileSidSourceBytes(doc, { format: "sid", sid: { version: 5 } });
  const header = parseSidFile(v5.bytes);
  assert.deepEqual([header.name.length, header.author, header.released], [92, "A", "R"]);
  assert.deepEqual(v5.summary.sidExport.notes.map((note) => note.message.split(" ").at(-3)), ["copyright", "author", "title"]);
  const legacy = compileSidSourceBytes(doc, { format: "sid", sid: { version: 2 } });
  assert.equal(parseSidFile(legacy.bytes).released, "R".repeat(32));
});

test("lint names table ends without tables and a first filter step that replaces set", () => {
  const doc = parseSidSource(score({ tables_end: { wavetable: "next_attack" }, filtertable: filter },
    [{ note: "C3", set: { cutoff: 900 } }]));
  assert.deepEqual(lintSidSource(doc).findings.map(({ code }) => code), ["TABLE-END-UNUSED", "SET-FILTER-STEP"]);
});
