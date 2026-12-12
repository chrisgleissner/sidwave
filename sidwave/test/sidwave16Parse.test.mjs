// SIDWave 1.6 front end: the version, the parse and validation of every 1.6 construct, the compile seams and rule A.
import test from "#test/runner";
import assert from "#test/assert";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import YAML from "yaml";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { isModern, isV13, isV15, isV16, parseSidwave, sidwaveGridBpm } from "../src/sidwave.ts";
import { arrangeSidwave, compileSidwaveGameImage, compileSidwaveToPrg, mergeNoteVibrato } from "../src/sidwaveCompiler.ts";
import { songDoc } from "../src/sidwaveSongs.ts";
import { extractInstrumentsFromScore, replaceWithImports } from "../src/analyze/instruments.ts";
import { compileSidwaveBytes, confinedReadOptions } from "../src/sidwaveOps.ts";
import { SidwaveFindings, lintArrangement } from "../src/sidwaveLint.ts";
import { formatSidwave } from "../src/format/sidwaveFormat.ts";
import { arrangeTracks, CLOCK_FEATURES, frameGridClock, linearizeTables, PLAYER_FEATURES, preparePlayerFeatures, TABLE_FEATURES, TRACK_FEATURES } from "../src/sidwave16/index.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** A small score; `instrument` is the lead instrument, `groove` the pattern, `extra` top-level lines. */
const score = ({ version = "1.6", instrument = "{ waveform: pulse, adsr: [0, 4, 12, 3] }", groove = "C4 ~ - E4", extra = "", timeline = "timeline:\n  - { section: Main, bars: 1, layers: { v1: a } }", length = 1 } = {}) => `sidwave: "${version}"
title: T
tempo: 120
${extra}
instruments:
  lead: ${instrument}
voices:
  - { id: 1, instrument: lead, patterns: { a: { length: ${length}, groove: ${JSON.stringify(groove)} } } }
${timeline}
`;
const grooveScore = (entries, version = "1.6", instrument) => score({ version, instrument }).replace(/groove: .*? \} \} \}/, `groove: [${entries}] } } }`);
const at = (path, message) => new RegExp(`at ${path.replace(/[$.[\]]/g, "\\$&")}: ${message}`);
const older = (construct) => new RegExp(`${construct.replace(/[+.()]/g, "\\$&")} requires sidwave: 1\\.6; the document declares sidwave: 1\\.5`);

test("version 1.6 is accepted and joins the cascade", () => {
  const doc = parseSidwave(score());
  assert.equal(doc.version, "1.6");
  assert.equal(doc.features16, undefined);
  assert.ok(isModern(doc) && isV13(doc) && isV15(doc) && isV16(doc));
  assert.ok(!isV16({ version: "1.5" }) && isV15({ version: "1.5" }) && !isV15({ version: "1.4" }));
  assert.equal(parseSidwave(score().replace('"1.6"', "1.6")).version, "1.6");
  assert.throws(() => parseSidwave(score({ version: "1.8" })), /use 1\.0, 1\.1, 1\.2, 1\.3, 1\.4, 1\.5, 1\.6 or 1\.7/);
});

// One document per construct: each is rejected under 1.5 with its path and accepted under 1.6, where it is recorded.
const CONSTRUCTS = [
  ["tables", "tables", "$.tables", () => score({ extra: "tables: { wavetable: { t: { steps: [{ wave: saw }] } } }" })],
  ["tableRef", "a table reference ({ use, step })", "$.instruments.lead.wavetable", () => score({ instrument: "{ wavetable: { use: base } }" }).replace("instruments:\n", "instruments:\n  base: { wavetable: [{ wave: saw }] }\n")],
  ["jump", "jump", "$.instruments.lead.wavetable[1].jump", () => score({ instrument: "{ wavetable: [{ wave: saw }, { jump: 0 }] }" })],
  ["lowpassBandpass", "lowpass+bandpass", "$.instruments.lead.filtertable[0].type", () => score({ instrument: "{ filtertable: [{ cutoff: 500, type: lowpass+bandpass }] }" })],
  ["route", "route", "$.instruments.lead.filtertable[0].route", () => score({ instrument: "{ filtertable: [{ cutoff: 500, route: [1, 3] }] }" })],
  ["voice3Off", "voice3_off", "$.instruments.lead.filtertable[0].voice3_off", () => score({ instrument: "{ filtertable: [{ cutoff: 500, voice3_off: true }] }" })],
  ["set", "set", "$.voices[0].patterns.a.groove[1]", () => grooveScore('C4, { note: "~", set: { adsr: [0, 9, 4, 4] } }')],
  ["depthReg", "vibrato.depth_reg", "$.instruments.lead.vibrato.depth_reg", () => score({ instrument: "{ vibrato: { depth_reg: 40, rate: 2.088521 } }" })],
  ["portamentoAdd", "portamento.add", "$.instruments.lead.portamento", () => score({ instrument: "{ portamento: { add: 120 } }" })],
  ["slideAdd", "slide.add", "$.instruments.lead.slide", () => score({ instrument: "{ slide: { add: -24 } }" })],
  ["noteHold", "note: hold", "$.instruments.lead.wavetable[0].note", () => score({ instrument: "{ wavetable: [{ note: hold, wave: pulse }, { note: '+0' }] }" })],
  ["tempoGrid", "tempo.frames", "$.tempo.frames", () => score().replace("tempo: 120", "tempo: { frames: [6, 5] }")],
  ["tracks", "tracks", "$.tracks", () => score({ timeline: "tracks: { v1: { play: a*2 } }" })],
];

for (const [feature, construct, path, text] of CONSTRUCTS) {
  test(`${construct} is a 1.6 construct: rejected under 1.5 at its path, recorded under 1.6`, () => {
    const v16 = text();
    assert.throws(() => parseSidwave(v16.replace('sidwave: "1.6"', 'sidwave: "1.5"')), (error) => error.path === path && older(construct).test(error.message));
    assert.equal(parseSidwave(v16).features16[feature], path);
  });
}

test("a 1.6 construct in a document without a version names that", () => {
  const text = score({ instrument: "{ slide: { add: 5 } }" }).replace('sidwave: "1.6"\n', "");
  assert.throws(() => parseSidwave(text), /slide\.add requires sidwave: 1\.6; the document declares no version/);
});

test("other forms of the constructs are also rejected under 1.5", () => {
  const v15 = (text) => text.replace('sidwave: "1.6"', 'sidwave: "1.5"');
  assert.throws(() => parseSidwave(v15(score({ instrument: "{ pulsetable: { steps: [{ set: 0.5 }, { jump: 0 }] } }" }))), older("jump"));
  assert.throws(() => parseSidwave(v15(score({ instrument: "{ pulsetable: { use: x } }" }))), older("a table reference ({ use, step })"));
  assert.throws(() => parseSidwave(v15(score({ extra: "global_fx: { filter_env: { cutoff_base: 400, type: lowpass+bandpass } }" }))), older("lowpass+bandpass"));
  assert.throws(() => parseSidwave(v15(grooveScore('{ note: C4, portamento: { add: 3 } }'))), older("portamento.add"));
  assert.throws(() => parseSidwave(v15(grooveScore('{ note: C4, vibrato: { depth_reg: 3 } }'))), older("vibrato.depth_reg"));
  assert.throws(() => parseSidwave(v15(score().replace("length: 1,", "length: 1, fx: { slide: { add: 3 } },"))), older("slide.add"));
  assert.throws(() => parseSidwave(v15(grooveScore('{ note: C4, legato: true, set: { volume: 3 } }'))), older("set"));
  assert.throws(() => parseSidwave(v15(score({ timeline: "timeline:\n  - { bars: 1, tempo: { frames: [3] }, layers: { v1: a } }" }))), older("tempo.frames"));
  assert.throws(() => parseSidwave(v15(score({ timeline: "songs:\n  - { name: s, tracks: { v1: { play: a } } }" }))), older("tracks"));
  assert.throws(() => parseSidwave(v15(score({ timeline: "songs:\n  - { name: s, tempo: { frames: [6] }, timeline: [{ bars: 1, layers: { v1: a } }] }" }))), older("tempo.frames"));
});

test("reserved keys are rejected in 1.6 and keep their old error in 1.5", () => {
  const reserved = /is reserved for a later SIDWave version/;
  const cases = [
    [score({ instrument: "{ wavetable: [{ wave: saw, set: { adsr: [0, 0, 0, 0] } }] }" }), "$.instruments.lead.wavetable[0].set"],
    [score({ instrument: "{ detune: 3 }" }), "$.instruments.lead.detune"],
    [score({ instrument: "{ keytrack: true }" }), "$.instruments.lead.keytrack"],
    [score({ extra: "player: { soft_start: false }\nglobal_table: { sid: 2, steps: [{ d415: 1 }] }" }), "$.global_table.sid"],
    [score({ extra: "global_table: { steps: [{ d415: 1 }] }", timeline: "songs:\n  - { name: s, timeline: [{ bars: 1, layers: { v1: a } }] }" }), "$.global_table"],
  ];
  for (const [text, path] of cases) {
    assert.throws(() => parseSidwave(text), (error) => error.path === path && reserved.test(error.message), path);
    assert.throws(() => parseSidwave(text.replace('sidwave: "1.6"', 'sidwave: "1.5"')), (error) => !reserved.test(error.message), path);
  }
  assert.throws(() => parseSidwave(cases[4][0].replace('sidwave: "1.6"', 'sidwave: "1.5"')), /global_table cannot be combined with songs/);
});

test("named tables, references and jumps parse to the documented structures", () => {
  const doc = parseSidwave(score({
    extra: `tables:
  wavetable:
    drum_body: { steps: [ { wave: noise, note: C6 }, { wave: pulse, note: C3 }, { jump: { use: tail, step: 0 } } ] }
    tail: { loop: 0, steps: [ { note: '+0' }, { note: '+12' } ] }
  pulsetable:
    lead_pw: { steps: [ { set: 0.25 }, { add: 20, frames: 8 }, { add: -20, frames: 8 }, { jump: 1 } ] }
  filtertable:
    sweep: { reset: true, steps: [ { cutoff: 300, type: lowpass+bandpass, route: [1, 3], voice3_off: true }, { add: 10, frames: 4 } ] }`,
    instrument: "{ waveform: pulse, pulsetable: { use: lead_pw, step: 1 }, wavetable: { use: drum_body }, filtertable: { use: sweep } }",
  }));
  assert.deepEqual(doc.tables.wavetable.tail, { loop: 0, steps: [{ note: "+0", frames: 1, gate: true }, { note: "+12", frames: 1, gate: true }] });
  assert.deepEqual(doc.tables.wavetable.drum_body.steps[2], { jump: { use: "tail", step: 0 } });
  assert.deepEqual(doc.tables.pulsetable.lead_pw.steps[3], { jump: { step: 1 } });
  assert.equal(doc.tables.pulsetable.lead_pw.steps[0].value, 1024);
  const first = doc.tables.filtertable.sweep.steps[0];
  assert.deepEqual([first.type, first.route, first.voice3Off], [0x30, [1, 3], true]);
  assert.equal(doc.tables.filtertable.sweep.reset, true);
  assert.deepEqual(doc.instruments.lead.pulsetable, { use: "lead_pw", step: 1 });
  assert.deepEqual(doc.instruments.lead.wavetable, { use: "drum_body", step: 0 });
  assert.deepEqual(Object.keys(doc.features16).sort(), ["jump", "lowpassBandpass", "route", "tableRef", "tables", "voice3Off"]);
});

test("an instrument may refer to another instrument's table, also through a chain", () => {
  const doc = parseSidwave(score({ instrument: "{ wavetable: { use: base, step: 1 } }" }).replace("instruments:\n", "instruments:\n  base: { wavetable: [{ wave: saw }, { wave: tri }] }\n  mid: { wavetable: { use: base } }\n"));
  assert.deepEqual(doc.instruments.lead.wavetable, { use: "base", step: 1 });
});

test("table references and jumps are checked once all tables are known", () => {
  const withTables = (instrument, tables = "wavetable: { t: { steps: [{ wave: saw }, { wave: tri }] } }") => score({ extra: `tables: { ${tables} }`, instrument });
  assert.throws(() => parseSidwave(withTables("{ wavetable: { use: nope } }")), at("$.instruments.lead.wavetable.use", 'use "nope": no wavetable named "nope"'));
  assert.throws(() => parseSidwave(withTables("{ pulsetable: { use: t } }")), /no pulsetable named "t"/);
  assert.throws(() => parseSidwave(withTables("{ wavetable: { use: t, step: 2 } }")), at("$.instruments.lead.wavetable.step", "step 2 is past the last step \\(1\\)"));
  assert.throws(() => parseSidwave(score({ instrument: "{ wavetable: [{ wave: saw }, { jump: 5 }] }" })), at("$.instruments.lead.wavetable[1].jump", "jump to 5: the table has 2 steps"));
  assert.throws(() => parseSidwave(withTables("{ wavetable: [{ wave: saw }, { jump: { use: t, step: 4 } }] }")), at("$.instruments.lead.wavetable[1].jump", "jump to 4: the table has 2 steps"));
  assert.throws(() => parseSidwave(withTables("{ wavetable: [{ jump: { use: zz } }] }")), at("$.instruments.lead.wavetable[0].jump.use", 'use "zz": no wavetable named "zz"'));
  assert.throws(() => parseSidwave(score({ instrument: "{ pulsetable: [{ set: 0.5 }, { jump: 1 }] }" })), /jump cycle without a timed step: a loop must contain at least one step with frames or calls/);
  assert.throws(() => parseSidwave(withTables("{ wavetable: [{ wave: saw }, { jump: { use: t2 } }] }", "wavetable: { t2: { steps: [{ jump: { use: lead, step: 1 } }] } }")), /jump cycle without a timed step/);
  assert.throws(() => parseSidwave(withTables("{ filtertable: [{ cutoff: 9 }, { jump: 0, cutoff: 3 }] }")), at("$.instruments.lead.filtertable[1].cutoff", "a jump step has no other fields"));
  assert.throws(() => parseSidwave(score({ instrument: "{ wavetable: { use: lead } }" })), /the references form a cycle/);
  assert.throws(() => parseSidwave(withTables("{ waveform: saw }", "wavetable: { lead: { steps: [{ wave: saw }] } }")), at("$.tables.wavetable.lead", 'the name "lead" is also an instrument'));
  assert.throws(() => parseSidwave(withTables("{ wavetable: { use: t }, loop: 0 }")), at("$.instruments.lead.loop", "does not apply to a table reference"));
  assert.throws(() => parseSidwave(withTables("{ waveform: saw }", "wavetable: { t: [1] }")), at("$.tables.wavetable.t", "expected a mapping with steps"));
  assert.throws(() => parseSidwave(withTables("{ waveform: saw }", "wavetable: { t: { steps: [] } }")), at("$.tables.wavetable.t.steps", "expected a list of 1..255 steps"));
  assert.throws(() => parseSidwave(withTables("{ waveform: saw }", "wavetable: { 9t: { steps: [{ wave: saw }] } }")), /a table name starts with a letter/);
  assert.throws(() => parseSidwave(withTables("{ waveform: saw }", "wavetable: [1]")), at("$.tables.wavetable", "expected a mapping from table names"));
  assert.throws(() => parseSidwave(withTables("{ waveform: saw }", "pulsetable: { p: { steps: [{ set: 0.5 }], wrap: 3 } }")), at("$.tables.pulsetable.p.wrap", "expected boolean"));
});

test("filtertable route and voice3_off are validated", () => {
  assert.throws(() => parseSidwave(score({ instrument: "{ filtertable: [{ cutoff: 1, route: [1, 4] }] }" })), at("$.instruments.lead.filtertable[0].route", "route lists channel 4; channels are 1 to 3"));
  assert.throws(() => parseSidwave(score({ instrument: "{ filtertable: [{ cutoff: 1, route: [2, 2] }] }" })), /route lists a channel more than once/);
  assert.throws(() => parseSidwave(score({ instrument: "{ filtertable: [{ cutoff: 1, route: 2 }] }" })), /expected a list of local channels/);
  assert.throws(() => parseSidwave(score({ instrument: "{ filtertable: [{ cutoff: 1, voice3_off: 1 }] }" })), at("$.instruments.lead.filtertable[0].voice3_off", "expected a boolean"));
  assert.throws(() => parseSidwave(score({ instrument: "{ pulsetable: [{ set: 1, route: [1] }] }" })), /unknown field/);
  assert.equal(parseSidwave(score({ extra: "global_fx: { filter_env: { cutoff_base: 400, type: lowpass+bandpass } }" })).features16.lowpassBandpass, "$.global_fx.filter_env.type");
});

test("set on a tie and on a legato note parses to the documented fields", () => {
  const doc = parseSidwave(grooveScore(`C4, "~",
    { note: "~", set: { adsr: [0, 9, 4, 4], vibrato: { depth: 0.3, rate: 6 } } },
    { note: "~", set: { wave: saw, pulsetable: { use: lead, step: 1 }, pulse_width: 0.5 } },
    { note: "~", set: { cutoff: 900, resonance: 12, type: lowpass+bandpass, route: [1, 2], voice3_off: false } },
    { note: "~", set: { vibrato: false, slide: { add: -24 }, gate: false, ring: true, sync: false, test: false } },
    { note: G4, legato: true, set: { portamento: { add: 40 }, volume: 9, slide: false, wavetable: { use: lead } } },
    { note: "~", set: { vibrato: { depth_reg: 40, rate: 2 }, pulse_width: 0, filtertable: { use: lead } } },
    { note: "~", set: { pulse_width: 2000, cutoff: 1kHz, wave: none } }`, "1.6",
  "{ waveform: pulse, pulsetable: [{ set: 0.2 }, { add: 10, frames: 4 }], wavetable: [{ wave: pulse }], filtertable: [{ cutoff: 4 }] }"));
  const groove = doc.voices[0].patterns.a.groove;
  assert.deepEqual(groove[2], { note: "~", set: { adsr: [0, 9, 4, 4], vibrato: { depth: 0.3, rate: 6 } } });
  assert.deepEqual(groove[3].set, { wave: "saw", pulse_width: 2048, pulsetable: { use: "lead", step: 1 } });
  assert.deepEqual(groove[4].set, { cutoff: 900, resonance: 12, type: 0x30, route: [1, 2], voice3_off: false });
  assert.deepEqual(groove[5].set, { vibrato: false, slide: { add: -24, wrap: false }, gate: false, ring: true, sync: false, test: false });
  assert.deepEqual(groove[6].set, { portamento: { add: 40 }, volume: 9, slide: false, wavetable: { use: "lead", step: 0 } });
  assert.deepEqual(groove[7].set, { vibrato: { depth_reg: 40, rate: 2 }, pulse_width: 0, filtertable: { use: "lead", step: 0 } });
  assert.deepEqual(groove[8].set, { pulse_width: 2000, cutoff: "1kHz", wave: "none" });
  // The SET opcode (seam P) carries the filter, slide and table fields of `set`, so they are not recorded as table or
  // filter features; a register-unit vibrato is recorded, which seam P owns as well.
  assert.deepEqual(Object.keys(doc.features16).sort(), ["depthReg", "set"]);
});

test("set is validated with the documented messages", () => {
  const entry = "$.voices[0].patterns.a.groove[1]";
  const bad = (set, prefix = 'C4, { note: "~", set: ') => assert.throws(() => parseSidwave(grooveScore(`${prefix}${set} }`)));
  assert.throws(() => parseSidwave(grooveScore('C4, { note: E4, set: { volume: 3 } }')), at(entry, 'set is allowed on a tie \\("~"\\) or a legato note; a new note takes these values from its instrument'));
  assert.throws(() => parseSidwave(grooveScore('C4, { note: "~", set: {} }')), at(entry, "set needs at least one field"));
  assert.throws(() => parseSidwave(grooveScore('C4, { note: "~", set: { colour: 1 } }')), at(entry, "set\\.colour: unknown field; allowed: adsr, wave, gate, ring, sync, test, pulse_width, vibrato, slide, portamento, wavetable, pulsetable, filtertable, cutoff, resonance, type, route, voice3_off, volume"));
  assert.throws(() => parseSidwave(grooveScore('C4, { note: "~", set: { wavetable: { use: drums } } }')), at(entry, 'set\\.wavetable\\.use: no instrument or table named "drums" has a wavetable'));
  assert.throws(() => parseSidwave(grooveScore('C4, { note: "~", set: { pulsetable: { use: lead, step: 3 } } }', "1.6", "{ pulsetable: [{ set: 0.5 }, { add: 3, frames: 2 }] }")), at(entry, "set\\.pulsetable\\.step: 3 is past the last step \\(1\\)"));
  assert.throws(() => parseSidwave(grooveScore('C4, "-", { note: "~", set: { adsr: [0, 0, 0, 0] } }')), at("$.voices[0].patterns.a.groove[2]", "set on a tie after a rest: there is no sounding note"));
  assert.throws(() => parseSidwave(grooveScore('C4, "-", "~", { note: "~", set: { volume: 1 } }')), /set on a tie after a rest/);
  assert.throws(() => parseSidwave(grooveScore('C4, { note: "~", set: { portamento: { add: 3 } } }')), at(entry, "set\\.portamento needs a pitch change; use it on a legato note"));
  assert.throws(() => parseSidwave(grooveScore('C4, { note: "~" }')), at(entry, "a tie in object form carries set"));
  assert.throws(() => parseSidwave(grooveScore('C4, { note: "~", len: 2, set: { volume: 1 } }')), at(`${entry}.len`, "a tie with set has no other fields"));
  assert.throws(() => parseSidwave(grooveScore('C4, { note: "~", set: 3 }')), at(entry, "set needs at least one field"));
  for (const [set, message] of [
    ["{ wave: noise+saw }", /lock the noise register/], ["{ wave: square }", /unknown wavetable waveform/],
    ["{ gate: 1 }", /set\.gate: expected a boolean/], ["{ pulse_width: 2.5 }", /expected fraction/],
    ["{ slide: { depth: 2, speed: 3 } }", /expected \{ add, wrap \} or false/], ["{ slide: { add: 0 } }", /set\.slide\.add: must not be 0/],
    ["{ slide: { add: 3, depth: 1 } }", /slide\.add excludes depth and speed/], ["{ slide: { add: 3, wrap: 1 } }", /wrap: expected a boolean/],
    ["{ type: notch }", /unknown filter type/], ["{ volume: 16 }", /above the maximum 15/], ["{ resonance: -1 }", /below the minimum/],
    ["{ vibrato: { depth: 1, depth_reg: 3, rate: 2 } }", /depth and depth_reg exclude each other/],
    ["{ vibrato: { depth_reg: 5000, rate: 2 } }", /above the maximum 4095/], ["{ cutoff: 3000 }", /above the maximum 2047/],
  ]) assert.throws(() => parseSidwave(grooveScore(`C4, { note: "~", set: ${set} }`)), message, set);
  void bad;
});

test("register-unit modulation parses where its 1.x form is accepted", () => {
  const doc = parseSidwave(grooveScore('{ note: C4, portamento: { add: 300 }, vibrato: { depth_reg: 12 } }, { note: E4, portamento: 5 }', "1.6",
    "{ vibrato: { depth_reg: 40, rate: 2.088521, delay: 3, fade: 4 }, slide: { add: 7, wrap: true }, portamento: { add: 65535 } }"));
  assert.deepEqual(doc.instruments.lead.portamento, { add: 65535 });
  assert.deepEqual(doc.instruments.lead.slide, { add: 7, wrap: true });
  assert.equal(doc.instruments.lead.vibrato.depth_reg, 40);
  assert.deepEqual(doc.voices[0].patterns.a.groove[0].portamento, { add: 300 });
  assert.deepEqual(doc.voices[0].patterns.a.groove[0].vibrato, { depth_reg: 12 });
  assert.equal(doc.voices[0].patterns.a.groove[1].portamento, 5);
  assert.throws(() => parseSidwave(score({ instrument: "{ portamento: { add: 0 } }" })), /portamento\.add: 0 is below the minimum 1/);
  assert.throws(() => parseSidwave(score({ instrument: "{ slide: { add: 40000 } }" })), /above the maximum 32767/);
  assert.throws(() => parseSidwave(score({ instrument: "{ slide: { wrap: true } }" })), at("$.instruments.lead.slide.wrap", "wrap applies only to slide: \\{ add \\}"));
  assert.throws(() => parseSidwave(score({ instrument: "{ slide: { depth: 2, speed: 4, wrap: true } }" })), at("$.instruments.lead.slide.wrap", "wrap applies only"));
  // Below 1.6 the 1.5 error is unchanged.
  assert.throws(() => parseSidwave(score({ version: "1.5", instrument: "{ slide: { wrap: true } }" })), (error) => !/wrap applies/.test(error.message));
  assert.throws(() => parseSidwave(score({ instrument: "{ vibrato: { depth_reg: 0, rate: 1 } }" })), /depth_reg: 0 is below the minimum 1/);
});

test("note: hold parses on a wavetable step and excludes slide_to", () => {
  const doc = parseSidwave(score({ instrument: "{ wavetable: [{ note: hold, wave: pulse, calls: 1 }, { note: '+0' }] }" }));
  assert.deepEqual(doc.instruments.lead.wavetable[0], { note: "hold", wave: "pulse", calls: 1, frames: 1, gate: true });
  assert.throws(() => parseSidwave(score({ instrument: "{ wavetable: [{ note: hold, slide_to: C5 }] }" })), /note: hold cannot be combined with slide_to/);
  assert.throws(() => parseSidwave(score({ instrument: "{ wavetable: [{ note: hold, reg: 100 }] }" })), /reg cannot be combined with note/);
});

test("frame-grid tempo parses at the top level, in sections, in songs and in tracks", () => {
  const doc = parseSidwave(score({ timeline: `sections:
  b: { bars: 1, tempo: { frames: [3], row: 0.25 }, layers: { v1: a } }
timeline:
  - { section: Main, bars: 1, layers: { v1: a } }
  - b` }).replace("tempo: 120", "tempo: { frames: [6, 5], row: 0.25 }"));
  assert.deepEqual(doc.tempoGrid, { frames: [6, 5], row: 0.25 });
  const fps = 985248 / (312 * 63);
  assert.ok(Math.abs(doc.song.tempo - 60 * fps * 0.25 / 5.5) < 1e-9);
  assert.equal(sidwaveGridBpm(doc.tempoGrid, "PAL"), doc.song.tempo);
  assert.deepEqual(doc.timeline[1].tempoGrid, { frames: [3], row: 0.25 });
  assert.ok(Math.abs(doc.timeline[1].tempo - 60 * fps * 0.25 / 3) < 1e-9);
  assert.equal(doc.timeline[0].tempoGrid, undefined);
  const ntsc = parseSidwave(score().replace("tempo: 120", "tempo: { frames: [6] }\nmode: NTSC"));
  assert.ok(Math.abs(ntsc.song.tempo - 60 * (1022727 / (263 * 65)) * 0.25 / 6) < 1e-9);
  const songs = parseSidwave(score({ timeline: `songs:
  - { name: a, timeline: [{ bars: 1, layers: { v1: a } }] }
  - { name: b, tempo: { frames: [4], row: 0.5 }, timeline: [{ bars: 1, layers: { v1: a } }] }
  - { name: c, tempo: 99, timeline: [{ bars: 1, layers: { v1: a } }] }` }).replace("tempo: 120", "tempo: { frames: [6] }"));
  assert.deepEqual(songs.songs.map((s) => s.tempoGrid), [{ frames: [6], row: 0.25 }, { frames: [4], row: 0.5 }, undefined]);
  assert.equal(songs.songs[2].tempo, 99);
});

test("frame-grid tempo is validated", () => {
  const top = (grid, extra = "") => score({ extra }).replace("tempo: 120", `tempo: ${grid}`);
  assert.throws(() => parseSidwave(top("{ frames: [] }")), at("$.tempo.frames", "expected a list of 1 to 16 frame counts"));
  assert.throws(() => parseSidwave(top(`{ frames: [${Array(17).fill(1)}] }`)), /1 to 16 frame counts/);
  assert.throws(() => parseSidwave(top("{ frames: [0] }")), at("$.tempo.frames[0]", "0 is below the minimum 1"));
  assert.throws(() => parseSidwave(top("{ frames: [256] }")), /above the maximum 255/);
  assert.throws(() => parseSidwave(top("{ row: 0.25 }")), at("$.tempo.frames", "expected a list"));
  assert.throws(() => parseSidwave(top("{ frames: [6], to: 120 }")), at("$.tempo", "choose a tempo ramp \\{ to \\} or a frame grid \\{ frames, row \\}"));
  assert.throws(() => parseSidwave(top("{ frames: [6] }", "swing: 0.6")), at("$.swing", "tempo.frames and swing exclude each other"));
  assert.throws(() => parseSidwave(score({ length: 0.375, groove: "C4 E4" }).replace("tempo: 120", "tempo: { frames: [6] }")),
    at("$.tempo.row", "tempo\\.row 0\\.25 does not divide the pattern length 0\\.375 of \\$\\.voices\\[0\\]\\.patterns\\.a"));
  assert.throws(() => parseSidwave(score({ timeline: "timeline:\n  - { bars: 1, tempo: { frames: [6], row: 0.75 }, layers: { v1: a } }" })), at("$.timeline[0].tempo.row", "tempo\\.row 0\\.75 does not divide"));
  assert.throws(() => parseSidwave(score({ timeline: "timeline:\n  - { bars: 1, swing: 0.6, tempo: { frames: [6] }, layers: { v1: a } }" })), at("$.timeline[0].swing", "tempo.frames and swing exclude each other"));
  assert.throws(() => parseSidwave(score({ timeline: "timeline:\n  - { bars: 1, swing: 0.6, layers: { v1: a } }" }).replace("tempo: 120", "tempo: { frames: [6] }")), at("$.tempo", "tempo.frames and swing exclude each other"));
  assert.throws(() => parseSidwave(score({ length: 0.375, groove: "C4 E4", timeline: "songs:\n  - { name: s, timeline: [{ bars: 1, layers: { v1: a } }] }" }).replace("tempo: 120", "tempo: { frames: [6] }")), at("$.tempo.row", "tempo\\.row 0\\.25 does not divide"));
  // A section with its own number tempo leaves the grid.
  assert.equal(parseSidwave(score({ length: 0.375, groove: "C4 E4", timeline: "timeline:\n  - { bars: 1, tempo: 100, layers: { v1: a } }" }).replace("tempo: 120", "tempo: { frames: [6] }")).timeline[0].tempo, 100);
});

test("tracks parse to per-voice order lists and replace the timeline", () => {
  const text = `sidwave: "1.6"
tempo: { frames: [6] }
voices:
  - { id: 1, patterns: { intro: { length: 1, groove: "C4 D4" }, a: { length: 0.5, groove: "E4 F4" }, b: { groove: "G4" } } }
  - { id: 2, patterns: { bass: { groove: "C2 ~ ~ ~" } } }
  - { id: 3, patterns: { drums: { groove: "C3" } } }
tracks:
  v1: { play: "intro a*3 a+5 b", loop_to: 2 }
  voice2: { play: "bass*4", tempo: { frames: [3] } }
  3: { play: "drums - drums", loop: false }
`;
  const doc = parseSidwave(text);
  assert.deepEqual(doc.timeline, []);
  assert.equal(doc.song.length_bars, 0);
  assert.deepEqual(Object.keys(doc.tracks).sort(), ["v1", "v2", "v3"]);
  assert.deepEqual(doc.tracks.v1.items.map((i) => [i.pattern, i.transpose]), [["intro", 0], ["a", 0], ["a", 0], ["a", 0], ["a", 5], ["b", 0]]);
  assert.equal(doc.tracks.v1.loopTo, 1);
  assert.equal(doc.tracks.v1.loop, true);
  assert.deepEqual(doc.tracks.v1.tempoGrid, { frames: [6], row: 0.25 });
  assert.deepEqual(doc.tracks.v2.tempoGrid, { frames: [3], row: 0.25 });
  assert.ok(doc.tracks.v2.tempo > 200);
  assert.deepEqual([doc.tracks.v3.loop, doc.tracks.v3.items[1].pattern], [false, null]);
  assert.equal(parseSidwave(text.replace("loop_to: 2", "loop_to: b")).tracks.v1.loopTo, 5);
  assert.equal(parseSidwave(text.replace("tempo: { frames: [3] }", "tempo: 90")).tracks.v2.tempo, 90);
});

test("tracks are validated with the documented messages", () => {
  const base = (tracks, extra = "") => score({ extra, timeline: `tracks: ${tracks}` });
  for (const key of ["timeline", "sections", "loop_to", "end", "length_bars"]) {
    const value = { timeline: "[{ bars: 1, layers: { v1: a } }]", sections: "{ s: { bars: 1, layers: { v1: a } } }", loop_to: 1, end: true, length_bars: 2 }[key];
    assert.throws(() => parseSidwave(base("{ v1: { play: a } }", `${key}: ${value}`)), at(`$.${key}`, `tracks and ${key} exclude each other`));
  }
  assert.throws(() => parseSidwave(base("{ v1: { play: a } }", "songs: [{ name: s, timeline: [{ bars: 1, layers: { v1: a } }] }]")), at("$.songs", "tracks and songs exclude each other"));
  assert.throws(() => parseSidwave(base("{ v4: { play: a } }")), at("$.tracks.v4", "no voice 4 is declared"));
  assert.throws(() => parseSidwave(base("{ v1: { play: a*2 }, voice1: { play: a } }")), at("$.tracks.voice1", "voice assigned twice"));
  assert.throws(() => parseSidwave(base("{ d9: { play: a } }")), at("$.tracks.d9", "unknown layer"));
  assert.throws(() => parseSidwave(base("{ v1: { play: a*2, loop_to: 3 } }")), at("$.tracks.v1.loop_to", "item 3 of 2"));
  assert.throws(() => parseSidwave(base("{ v1: { play: a*2, loop_to: 0 } }")), at("$.tracks.v1.loop_to", "item 0 of 2"));
  assert.throws(() => parseSidwave(base("{ v1: { play: a, loop_to: zz } }")), at("$.tracks.v1.loop_to", 'no item of play is the pattern "zz"'));
  assert.throws(() => parseSidwave(base("{ v1: { play: a, loop: false, loop_to: 1 } }")), /a track with loop: false does not loop/);
  assert.throws(() => parseSidwave(base("{ v1: { play: a, loop: 1 } }")), at("$.tracks.v1.loop", "expected true or false"));
  assert.throws(() => parseSidwave(base("{ v1: { loop: true } }")), at("$.tracks.v1.play", "missing play"));
  assert.throws(() => parseSidwave(base("{ v1: { play: zz } }")), /pattern "zz" is not defined/);
  assert.throws(() => parseSidwave(base("{ v1: { play: a- } }")), /a fade is not available in tracks/);
  assert.throws(() => parseSidwave(base("{ v1: { play: a, level: 3 } }")), at("$.tracks.v1.level", "unknown field"));
  assert.throws(() => parseSidwave(base("{}")), at("$.tracks", "expected a mapping from voice keys"));
  assert.throws(() => parseSidwave(score({ length: 0.375, groove: "C4 E4", timeline: "tracks: { v1: { play: a, tempo: { frames: [6] } } }" })), at("$.tracks.v1.tempo.row", "tempo\\.row 0\\.25 does not divide"));
  assert.throws(() => parseSidwave(score({ length: 0.375, groove: "C4 E4", timeline: "tracks: { v1: { play: a } }" }).replace("tempo: 120", "tempo: { frames: [6] }")), at("$.tempo.row", "tempo\\.row 0\\.25 does not divide"));
});

test("songs may have tracks instead of a timeline", () => {
  const doc = parseSidwave(score({ timeline: `songs:
  - { name: one, timeline: [{ bars: 1, layers: { v1: a } }] }
  - { name: two, loop: false, speed: 2, tracks: { v1: { play: "a a+2" } } }` }));
  assert.deepEqual(doc.songs[1].timeline, []);
  assert.equal(doc.songs[1].loop, false);
  assert.equal(doc.songs[1].speed, 2);
  assert.equal(doc.songs[1].length_bars, 0);
  assert.deepEqual(doc.songs[1].tracks.v1.items.map((i) => i.transpose), [0, 2]);
  assert.equal(doc.features16.tracks, "$.songs[1].tracks");
  assert.throws(() => parseSidwave(score({ timeline: "songs:\n  - { name: s, timeline: [{ bars: 1, layers: { v1: a } }], tracks: { v1: { play: a } } }" })), at("$.songs[0].timeline", "tracks and timeline exclude each other"));
  assert.throws(() => parseSidwave(score({ timeline: "songs:\n  - { name: s, loop: 2, tracks: { v1: { play: a } } }" })), at("$.songs[0].loop", "a song with tracks loops each voice"));
});

test("a library may declare 1.6; its 1.6 constructs need a score that declares 1.6", () => {
  const dir = mkdtempSync(join(tmpdir(), "sidwave16-"));
  try {
    writeFileSync(join(dir, "kit.yaml"), 'sidwave: "1.6"\nlibrary: { name: kit, version: 1.0.0, licence: CC0-1.0, provenance: { author: A, source: original, created: "2026-01-01" } }\ninstruments:\n  pad: { waveform: saw, slide: { add: 3 } }\n');
    const scoreFile = join(dir, "score.yaml");
    const text = score({ extra: 'imports: [{ as: kit, from: "./kit.yaml" }]' }).replace("instrument: lead", "instrument: kit.pad");
    const read = confinedReadOptions(dir, [], scoreFile);
    assert.equal(parseSidwave(text, read).features16.slideAdd, "$.instruments.kit.pad.slide");
    assert.throws(() => parseSidwave(text.replace('sidwave: "1.6"', 'sidwave: "1.5"'), read), older("slide.add"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const LIBRARY_HEAD = 'sidwave: "1.6"\nlibrary: { name: kit, version: 1.0.0, licence: CC0-1.0, provenance: { author: A, source: original, created: "2026-01-01" } }\n';

/** Parses `scoreText` next to a library file `kit.yaml` with `libraryBody` after the library header. */
function withLibrary(libraryBody, scoreText, check, libraryText = LIBRARY_HEAD + libraryBody) {
  const dir = mkdtempSync(join(tmpdir(), "sidwave16-"));
  try {
    writeFileSync(join(dir, "kit.yaml"), libraryText);
    return check(() => parseSidwave(scoreText, confinedReadOptions(dir, [], join(dir, "score.yaml"))));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a library's use targets are qualified with its namespace, and what they name is imported with them", () => {
  const library = `instruments:
  base: { wavetable: [{ wave: saw }, { wave: tri }] }
  lead: { waveform: pulse, wavetable: { use: base, step: 1 }, pulsetable: { use: sweep } }
  drum: { wavetable: [{ wave: noise, note: C6 }, { jump: { use: tail } }] }
tables:
  pulsetable:
    sweep: { steps: [{ set: 0.25 }, { add: 20, frames: 4 }, { jump: { use: back, step: 1 } }] }
    back: { steps: [{ set: 0.5 }, { add: -20, frames: 4 }] }
  wavetable:
    tail: { steps: [{ wave: pulse, note: C3 }] }
patterns:
  riff: { groove: [C4, { note: "~", set: { wavetable: { use: base, step: 1 } } }] }
`;
  // The score has its own instrument and table "base" and "back": the library's references must not reach them.
  const text = score({ extra: 'imports: [{ as: kit, from: "./kit.yaml" }]\ntables: { pulsetable: { back: { steps: [{ set: 0.1 }] } } }', timeline: "timeline:\n  - { bars: 1, layers: { v1: kit.riff } }" })
    .replace("instruments:\n", "instruments:\n  base: { waveform: noise }\n  hit: { waveform: noise }\n")
    .replace("instrument: lead", "instrument: kit.lead");
  withLibrary(library, text, (parse) => {
    const doc = parse();
    assert.deepEqual(doc.instruments["kit.lead"].wavetable, { use: "kit.base", step: 1 });
    assert.deepEqual(doc.instruments["kit.lead"].pulsetable, { use: "kit.sweep", step: 0 });
    assert.ok(doc.instruments["kit.base"], "the referenced library instrument is imported");
    assert.deepEqual(doc.tables.pulsetable["kit.sweep"].steps[2], { jump: { use: "kit.back", step: 1 } });
    assert.ok(doc.tables.pulsetable["kit.back"], "a table reached through a jump is imported");
    assert.equal(doc.tables.pulsetable.back.steps[0].value, fractionValue(0.1));
    assert.equal(doc.instruments["kit.drum"], undefined, "an instrument nothing refers to is not imported");
    assert.deepEqual(doc.voices[0].patterns["kit.riff"].groove[1].set.wavetable, { use: "kit.base", step: 1 });
  });
  // A jump into a table: the drum's jump target is imported when the drum is.
  withLibrary(library, text.replace("instrument: kit.lead", "instrument: kit.drum"), (parse) => {
    const doc = parse();
    assert.deepEqual(doc.instruments["kit.drum"].wavetable[1], { jump: { use: "kit.tail", step: 0 } });
    assert.ok(doc.tables.wavetable["kit.tail"]);
  });
});

function fractionValue(fraction) {
  return parseSidwave(score({ instrument: `{ pulsetable: [{ set: ${fraction} }] }` })).instruments.lead.pulsetable.steps[0].value;
}

test("a use target that the library does not define is an error that names the library", () => {
  const text = score({ extra: 'imports: [{ as: kit, from: "./kit.yaml" }]' }).replace("instrument: lead", "instrument: kit.pad");
  const cases = [
    ["instruments:\n  pad: { wavetable: { use: lead } }\n", "$.instruments.pad.wavetable.use", 'use "lead": the library kit defines no instrument or wavetable named "lead"'],
    ["instruments:\n  pad: { pulsetable: [{ set: 0.5 }, { jump: { use: other } }] }\n", "$.instruments.pad.pulsetable[1].jump.use", 'use "other": the library kit defines no instrument or pulsetable named "other"'],
    ["instruments:\n  pad: { waveform: saw }\npatterns:\n  p: { groove: [C4, { note: \"~\", set: { filtertable: { use: f } } }] }\n", "$.patterns.p.groove[1].set.filtertable.use", 'use "f": the library kit defines no instrument or filtertable named "f"'],
    ["instruments:\n  pad: { waveform: saw }\ntables:\n  wavetable:\n    t: { steps: [{ jump: { use: u } }] }\n", "$.tables.wavetable.t.steps[0].jump.use", 'use "u": the library kit defines no instrument or wavetable named "u"'],
  ];
  for (const [body, path, message] of cases) {
    withLibrary(body, text, (parse) => assert.throws(parse, (error) => error.path === `$.imports (kit.yaml) ${path}` && error.message.includes(message), path));
  }
  withLibrary("instruments:\n  pad: { waveform: saw }\ntables:\n  wavetable:\n    pad: { steps: [{ wave: saw }] }\n", text, (parse) => assert.throws(parse, /the name "pad" is also an instrument/));
  withLibrary("instruments:\n  pad: { waveform: saw }\ntables:\n  colours: {}\n", text, (parse) => assert.throws(parse, /unknown table kind/));
  withLibrary("instruments:\n  pad: { waveform: saw }\ntables: 3\n", text, (parse) => assert.throws(parse, /expected a mapping with wavetable/));
  withLibrary("instruments:\n  pad: { waveform: saw }\ntables:\n  wavetable: 3\n", text, (parse) => assert.throws(parse, /expected a mapping from table names/));
  withLibrary("instruments:\n  pad: { waveform: saw }\ntables:\n  wavetable:\n    9x: { steps: [] }\n", text, (parse) => assert.throws(parse, /names are letters/));
  withLibrary("instruments:\n  pad: { waveform: saw }\ntables:\n  wavetable:\n    x: 3\n", text, (parse) => assert.throws(parse, /expected a mapping with steps/));
  const v15 = LIBRARY_HEAD.replace('"1.6"', '"1.5"');
  const dir = mkdtempSync(join(tmpdir(), "sidwave16-"));
  try {
    writeFileSync(join(dir, "kit.yaml"), `${v15}instruments:\n  pad: { waveform: saw }\ntables:\n  wavetable:\n    t: { steps: [{ wave: saw }] }\n`);
    assert.throws(() => parseSidwave(text, confinedReadOptions(dir, [], join(dir, "score.yaml"))), /\$\.tables: tables requires sidwave: 1\.6/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the song view carries the song's frame grid and tracks", () => {
  const doc = parseSidwave(score({ timeline: `songs:
  - { name: a, timeline: [{ bars: 1, layers: { v1: a } }] }
  - { name: b, tempo: 99, timeline: [{ bars: 1, layers: { v1: a } }] }
  - { name: c, tempo: { frames: [4] }, tracks: { v1: { play: a } } }` }).replace("tempo: 120", "tempo: { frames: [6] }"));
  assert.deepEqual(songDoc(doc, 0).tempoGrid, { frames: [6], row: 0.25 });
  assert.equal(songDoc(doc, 1).tempoGrid, undefined);
  assert.equal(songDoc(doc, 1).song.tempo, 99);
  assert.deepEqual(songDoc(doc, 2).tempoGrid, { frames: [4], row: 0.25 });
  assert.deepEqual(Object.keys(songDoc(doc, 2).tracks), ["v1"]);
  assert.equal(songDoc(doc, 0).tracks, undefined);
  // The lint sees the song's own grid: no TEMPO-GRID finding for the grid song (6/5 frames, a sixteenth of 5.5 calls),
  // a finding for the song with tempo 127. The arrangement comes from the same score with number tempos, because the
  // compiler does not compile a frame grid yet.
  const songs = "songs:\n  - { name: a, timeline: [{ bars: 1, layers: { v1: a } }] }\n  - { name: b, tempo: 127, timeline: [{ bars: 1, layers: { v1: a } }] }";
  const grid = parseSidwave(score({ timeline: songs }).replace("tempo: 120", "tempo: { frames: [6, 5] }"));
  const plain = parseSidwave(score({ timeline: songs }).replace("tempo: 120", "tempo: 127"));
  const lint = (k) => {
    const findings = new SidwaveFindings();
    lintArrangement(songDoc(grid, k), arrangeSidwave(songDoc(plain, k)), findings);
    return findings.list().filter((f) => f.code === "TEMPO-GRID").length;
  };
  assert.equal(lint(0), 0);
  assert.ok(lint(1) > 0);
});

test("a per-note depth field replaces the other depth field of the instrument's vibrato", () => {
  assert.deepEqual(mergeNoteVibrato({ depth: 0.5, rate: 6, delay: 2 }, { depth_reg: 40 }), { rate: 6, delay: 2, depth_reg: 40 });
  assert.deepEqual(mergeNoteVibrato({ depth_reg: 40, rate: 6 }, { depth: 0.3 }), { rate: 6, depth: 0.3 });
  assert.deepEqual(mergeNoteVibrato({ depth: 0.5, rate: 6 }, { rate: 3 }), { depth: 0.5, rate: 3 });
  assert.deepEqual(mergeNoteVibrato(undefined, { depth: 1, rate: 2 }), { depth: 1, rate: 2 });
});

test("the 1.6 tempo range applies to number tempos and to the tempo a frame grid implies", () => {
  const top = (tempo, version = "1.6") => score({ version }).replace("tempo: 120", `tempo: ${tempo}`);
  assert.equal(parseSidwave(top(250)).song.tempo, 250);
  assert.equal(parseSidwave(top(900)).song.tempo, 900);
  assert.throws(() => parseSidwave(top(901)), at("$.tempo", "901 is above the maximum 900"));
  assert.throws(() => parseSidwave(top(250, "1.5")), /250 is above the maximum 220/);
  // frames [3] at row 0.25 is about 250 BPM on PAL, [1] about 752 BPM; frames [255] about 2.9 BPM is too slow.
  assert.ok(Math.abs(parseSidwave(top("{ frames: [3] }")).song.tempo - 250.6) < 0.1);
  assert.ok(Math.abs(parseSidwave(top("{ frames: [1] }")).song.tempo - 751.8) < 0.1);
  assert.ok(parseSidwave(top("{ frames: [1] }\nmode: NTSC")).song.tempo < 900);
  assert.throws(() => parseSidwave(top("{ frames: [255] }")), at("$.tempo", "the frame grid gives 2.95 BPM; the tempo range is 30 to 900 BPM"));
  assert.throws(() => parseSidwave(score({ timeline: "timeline:\n  - { bars: 1, tempo: { frames: [200], row: 0.25 }, layers: { v1: a } }" })), at("$.timeline[0].tempo", "the frame grid gives"));
  assert.throws(() => parseSidwave(score({ timeline: "songs:\n  - { name: s, tempo: { frames: [200] }, timeline: [{ bars: 1, layers: { v1: a } }] }" })), at("$.songs[0].tempo", "the frame grid gives"));
  assert.throws(() => parseSidwave(score({ timeline: "tracks: { v1: { play: a, tempo: { frames: [200] } } }" })), at("$.tracks.v1.tempo", "the frame grid gives"));
  assert.throws(() => parseSidwave(score({ timeline: "sections:\n  s: { bars: 1, tempo: { frames: [200] }, layers: { v1: a } }\ntimeline: [s]" })), at("$.sections.s.tempo", "the frame grid gives"));
});

test("an extracted library keeps the version of its source and the tables its instruments use", () => {
  const v16 = score({ extra: "tables: { pulsetable: { lead-pw: { steps: [{ set: 0.25 }, { add: 20, frames: 4 }, { jump: 1 }] } } }",
    instrument: "{ waveform: pulse, vibrato: { depth_reg: 40, rate: 6 }, pulsetable: { use: lead-pw } }" })
    .replace("instruments:\n", "instruments:\n  shared: { wavetable: [{ wave: saw }] }\n  other: { wavetable: { use: shared } }\n");
  const extracted = extractInstrumentsFromScore(v16, { name: "kit", created: "2026-01-01", licence: "CC0-1.0" });
  const library = YAML.parse(extracted.library);
  assert.equal(library.sidwave, "1.6");
  assert.deepEqual(library.instruments.lead.pulsetable, { use: "lead_pw" });
  assert.deepEqual(library.instruments.other.wavetable, { use: "shared" });
  assert.deepEqual(library.tables.pulsetable.lead_pw.steps[2], { jump: 1 });
  assert.equal(YAML.parse(replaceWithImports(v16, ["lead"])).sidwave, "1.6");
  // The library imports: its use targets resolve inside it.
  withLibrary(undefined, score({ extra: 'imports: [{ as: ex, from: "./kit.yaml" }]' }).replace("instrument: lead", "instrument: ex.lead"), (parse) => {
    const doc = parse();
    assert.deepEqual(doc.instruments["ex.lead"].pulsetable, { use: "ex.lead_pw", step: 0 });
    assert.ok(doc.tables.pulsetable["ex.lead_pw"]);
  }, extracted.library);
  const v15 = score({ version: "1.5", instrument: "{ wavetable: [{ wave: none, test: true }, { reg: 4000, wave: pulse }] }" });
  const extracted15 = YAML.parse(extractInstrumentsFromScore(v15, { name: "kit", created: "2026-01-01" }).library);
  assert.equal(extracted15.sidwave, "1.5");
  assert.equal(YAML.parse(replaceWithImports(v15, ["lead"])).sidwave, "1.5");
  assert.equal(YAML.parse(extractInstrumentsFromScore(score({ version: "1.3" }), { name: "kit", created: "2026-01-01" }).library).sidwave, "1.4");
});

test("every compile seam stops at the first use of its constructs and passes everything else through", () => {
  // Every 1.6 construct compiles (test/sidwave16Compile, test/sidwave16Player, test/sidwave16Tracks).
  const compiled = new Set([...TABLE_FEATURES, ...CLOCK_FEATURES, ...PLAYER_FEATURES, ...TRACK_FEATURES]);
  for (const [feature, construct, path, text] of CONSTRUCTS) {
    const doc = parseSidwave(text());
    if (compiled.has(feature)) {
      assert.ok(compileSidwaveToPrg(doc).prg.length > 0, feature);
      continue;
    }
    assert.throws(() => compileSidwaveToPrg(doc), (error) => error.path === path && error.message.endsWith(`${construct} is not compiled yet`), feature);
  }
  const plain = parseSidwave(score());
  assert.equal(linearizeTables(plain), plain);
  assert.equal(preparePlayerFeatures(plain), plain);
  assert.equal(arrangeTracks(plain, { endTail: 0 }), undefined);
  const clock = {};
  assert.equal(frameGridClock(plain, clock, 50), clock);
  // A song with tracks reaches the tracks seam through the song view and compiles.
  const songs = parseSidwave(score({ timeline: "songs:\n  - { name: a, timeline: [{ bars: 1, layers: { v1: a } }] }\n  - { name: b, tracks: { v1: { play: a } } }" }));
  assert.ok(compileSidwaveToPrg(songs, { song: 1 }).prg.length > 0);
});

test("the lint does not report a tempo grid finding for the BPM that a frame grid implies", () => {
  const plain = parseSidwave(score().replace("tempo: 120", "tempo: 127"));
  const arrangement = arrangeSidwave(plain);
  const lint = (doc) => { const findings = new SidwaveFindings(); lintArrangement(doc, arrangement, findings); return findings.list().filter((f) => f.code === "TEMPO-GRID"); };
  assert.ok(lint(plain).length > 0);
  const grid = { frames: [6], row: 0.25 };
  assert.equal(lint({ ...plain, tempoGrid: grid, timeline: plain.timeline.map((s) => ({ ...s, tempo: 127, tempoGrid: grid })) }).length, 0);
});

test("the formatter keeps 1.6 keys and puts them in schema order", () => {
  const text = `voices:
  - { id: 1, patterns: { a: { groove: [C4, { set: { volume: 3 }, note: "~" }] } } }
tracks:
  v1: { tempo: { row: 0.25, frames: [6] }, loop_to: 1, play: a }
tables: { pulsetable: { p: { steps: [{ set: 0.5 }, { jump: 0 }] } } }
tempo: { row: 0.25, frames: [6, 5] }
sidwave: "1.6"
`;
  const formatted = formatSidwave(text);
  const data = YAML.parse(formatted);
  assert.deepEqual(Object.keys(data), ["sidwave", "tempo", "tables", "voices", "tracks"]);
  assert.deepEqual(Object.keys(data.tempo), ["frames", "row"]);
  assert.deepEqual(Object.keys(data.tracks.v1), ["play", "loop_to", "tempo"]);
  assert.deepEqual(Object.keys(data.tracks.v1.tempo), ["frames", "row"]);
  assert.deepEqual(Object.keys(data.voices[0].patterns.a.groove[1]), ["note", "set"]);
  assert.deepEqual(parseSidwave(formatted), parseSidwave(text));
  assert.equal(formatSidwave(formatted), formatted);
});

// ---------------------------------------------------------------------------
// The spec chapter and the schema. The repository has no JSON Schema validator, so `schemaErrors` implements the
// draft 2020-12 keywords that sidwave.schema.json uses; an unknown keyword fails the test instead of being ignored.

const SPEC = readFileSync(join(ROOT, "data/sound/sidwave.md"), "utf8");
const CHAPTER = SPEC.slice(SPEC.indexOf("## SIDWave 1.6"), SPEC.indexOf("## SIDWave 1.7"));
const SCHEMA = JSON.parse(readFileSync(join(ROOT, "data/sound/sidwave.schema.json"), "utf8"));
const ANNOTATIONS = new Set(["$schema", "$id", "$comment", "$defs", "title", "description", "default"]);

function resolvePointer(ref) {
  assert.ok(ref.startsWith("#/"), ref);
  return ref.slice(2).split("/").reduce((node, key) => {
    const next = node[key.replace(/~1/g, "/").replace(/~0/g, "~")];
    assert.ok(next !== undefined, `unresolved ${ref}`);
    return next;
  }, SCHEMA);
}

function typeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** The errors of `value` against `schema`, as "<path>: <keyword>" strings; empty when valid. */
function schemaErrors(schema, value, path = "$") {
  if (schema === true) return [];
  if (schema === false) return [`${path}: false`];
  const errors = [];
  const fail = (keyword) => errors.push(`${path}: ${keyword}`);
  const isObject = typeOf(value) === "object";
  const sub = (s, v = value, p = path) => schemaErrors(s, v, p);
  for (const [keyword, arg] of Object.entries(schema)) {
    if (ANNOTATIONS.has(keyword)) continue;
    switch (keyword) {
      case "$ref": errors.push(...sub(resolvePointer(arg))); break;
      case "type": { const t = typeOf(value); if (![arg].flat().some((x) => x === t || (x === "number" && t === "integer"))) fail("type"); break; }
      case "enum": if (!arg.some((x) => equal(x, value))) fail("enum"); break;
      case "const": if (!equal(arg, value)) fail("const"); break;
      case "minimum": if (typeof value === "number" && value < arg) fail(keyword); break;
      case "maximum": if (typeof value === "number" && value > arg) fail(keyword); break;
      case "exclusiveMinimum": if (typeof value === "number" && value <= arg) fail(keyword); break;
      case "exclusiveMaximum": if (typeof value === "number" && value >= arg) fail(keyword); break;
      case "minLength": if (typeof value === "string" && [...value].length < arg) fail(keyword); break;
      case "maxLength": if (typeof value === "string" && [...value].length > arg) fail(keyword); break;
      case "pattern": if (typeof value === "string" && !new RegExp(arg, "u").test(value)) fail(keyword); break;
      case "minItems": if (Array.isArray(value) && value.length < arg) fail(keyword); break;
      case "maxItems": if (Array.isArray(value) && value.length > arg) fail(keyword); break;
      case "uniqueItems": if (arg && Array.isArray(value) && new Set(value.map((x) => JSON.stringify(x))).size !== value.length) fail(keyword); break;
      case "items": if (Array.isArray(value)) value.forEach((item, i) => errors.push(...sub(arg, item, `${path}[${i}]`))); break;
      case "required": if (isObject) for (const key of arg) if (!(key in value)) fail(`required ${key}`); break;
      case "minProperties": if (isObject && Object.keys(value).length < arg) fail(keyword); break;
      case "maxProperties": if (isObject && Object.keys(value).length > arg) fail(keyword); break;
      case "properties": if (isObject) for (const [key, s] of Object.entries(arg)) if (key in value) errors.push(...sub(s, value[key], `${path}.${key}`)); break;
      case "additionalProperties":
        if (isObject) for (const key of Object.keys(value)) if (!(schema.properties && key in schema.properties)) errors.push(...sub(arg, value[key], `${path}.${key}`));
        break;
      case "propertyNames": if (isObject) for (const key of Object.keys(value)) errors.push(...sub(arg, key, `${path}.${key}`)); break;
      case "dependentRequired": if (isObject) for (const [key, needs] of Object.entries(arg)) if (key in value) for (const need of needs) if (!(need in value)) fail(`dependentRequired ${need}`); break;
      case "dependentSchemas": if (isObject) for (const [key, s] of Object.entries(arg)) if (key in value) errors.push(...sub(s)); break;
      case "allOf": for (const s of arg) errors.push(...sub(s)); break;
      case "anyOf": if (!arg.some((s) => sub(s).length === 0)) fail("anyOf"); break;
      case "oneOf": { const n = arg.filter((s) => sub(s).length === 0).length; if (n !== 1) fail(`oneOf (${n} match)`); break; }
      case "not": if (sub(arg).length === 0) fail("not"); break;
      case "if": {
        const branch = sub(arg).length === 0 ? schema.then : schema.else;
        if (branch !== undefined) errors.push(...sub(branch));
        break;
      }
      case "then": case "else": break;
      default: assert.fail(`schemaErrors does not implement ${keyword}`);
    }
  }
  return errors;
}

const chapterExamples = () => [...CHAPTER.matchAll(/```yaml\n([\s\S]*?)```/g)].map((m) => m[1]);

test("the validator checks the keywords it implements", () => {
  assert.deepEqual(schemaErrors({ type: "integer", minimum: 1 }, 0), ["$: minimum"]);
  assert.deepEqual(schemaErrors({ oneOf: [{ type: "number" }, { type: "integer" }] }, 3), ["$: oneOf (2 match)"]);
  assert.deepEqual(schemaErrors({ if: { required: ["a"] }, then: { required: ["b"] }, else: { required: ["c"] } }, { a: 1 }), ["$: required b"]);
  assert.deepEqual(schemaErrors({ properties: { a: true }, additionalProperties: false }, { a: 1, b: 2 }), ["$.b: false"]);
  assert.deepEqual(schemaErrors({ dependentSchemas: { a: { required: ["b"] } } }, { a: 1 }), ["$: required b"]);
  assert.throws(() => schemaErrors({ contains: {} }, []), /does not implement contains/);
});

test("every example of the SIDWave 1.6 chapter parses, and the schema accepts it", () => {
  const examples = chapterExamples();
  assert.equal(examples.length, 7);
  for (const yaml of examples) {
    const doc = parseSidwave(yaml);
    assert.equal(doc.version, "1.6");
    assert.ok(doc.features16, yaml.split("\n")[1]);
    assert.deepEqual(schemaErrors(SCHEMA, YAML.parse(yaml)), [], yaml.split("\n")[1]);
  }
});

test("the schema accepts the committed scores and the 1.6 forms of this file", () => {
  for (const file of corpus().filter((f) => /^sidwave:/m.test(readFileSync(f, "utf8")))) {
    const data = YAML.parse(readFileSync(file, "utf8"));
    if (data.imports) continue;
    assert.deepEqual(schemaErrors(SCHEMA, data), [], relative(ROOT, file));
  }
  for (const [, construct, , text] of CONSTRUCTS) assert.deepEqual(schemaErrors(SCHEMA, YAML.parse(text())), [], construct);
});

test("the schema rejects the top-level 1.6 keys and the frame grid in a document that declares 1.5", () => {
  const v15 = (text) => YAML.parse(text.replace('sidwave: "1.6"', 'sidwave: "1.5"'));
  const cases = {
    tables: score({ extra: "tables: { wavetable: { t: { steps: [{ wave: saw }] } } }" }),
    tracks: score({ timeline: "tracks: { v1: { play: a*2 } }" }),
    "tempo.frames": score().replace("tempo: 120", "tempo: { frames: [6, 5] }"),
    "section tempo.frames": score({ timeline: "timeline:\n  - { bars: 1, tempo: { frames: [3] }, layers: { v1: a } }" }),
    "named section tempo.frames": score({ timeline: "sections:\n  s: { bars: 1, tempo: { frames: [3] }, layers: { v1: a } }\ntimeline: [s]" }),
    "song tracks": score({ timeline: "songs:\n  - { name: s, tracks: { v1: { play: a } } }" }),
    "song tempo.frames": score({ timeline: "songs:\n  - { name: s, tempo: { frames: [6] }, timeline: [{ bars: 1, layers: { v1: a } }] }" }),
  };
  for (const [name, text] of Object.entries(cases)) {
    assert.deepEqual(schemaErrors(SCHEMA, YAML.parse(text)), [], `${name} under 1.6`);
    assert.ok(schemaErrors(SCHEMA, v15(text)).length > 0, `${name} under 1.5`);
  }
  assert.ok(schemaErrors(SCHEMA, { ...YAML.parse(score({ timeline: "tracks: { v1: { play: a } }" })), timeline: [{ bars: 1, layers: { v1: "a" } }] }).length > 0);
  assert.ok(schemaErrors(SCHEMA, YAML.parse(grooveScore('C4, { note: "~" }'))).length > 0);
  assert.ok(schemaErrors(SCHEMA, YAML.parse(grooveScore('C4, { note: E4, set: { volume: 3 } }'))).length > 0);
  assert.ok(schemaErrors(SCHEMA, YAML.parse(score({ instrument: "{ detune: 3 }" }))).length > 0);
  assert.ok(SCHEMA.properties.sidwave.enum.includes(1.6) && SCHEMA.properties.sidwave.enum.includes("1.6"));
  for (const key of ["tableRef", "setFields", "tempoGrid", "track", "filterType", "jump"]) assert.ok(SCHEMA.$defs[key], key);
});

test("the SIDWave 1.7 chapter example and the sampler example parse, compile and pass the schema; the schema rejects the sampler below 1.7", () => {
  const chapter = SPEC.slice(SPEC.indexOf("## SIDWave 1.7"), SPEC.indexOf("## Playable examples"));
  const examples = [...chapter.matchAll(/```yaml\n([\s\S]*?)```/g)].map((m) => m[1]);
  assert.equal(examples.length, 1);
  const files = [...examples, readFileSync(join(ROOT, "examples/sampler/bells_and_drums.yaml"), "utf8")];
  for (const yaml of files) {
    const doc = parseSidwave(yaml);
    assert.equal(doc.version, "1.7");
    assert.ok(compileSidwaveToPrg(doc).sampler);
    assert.deepEqual(schemaErrors(SCHEMA, YAML.parse(yaml)), [], yaml.split("\n").find((line) => line.startsWith("title")));
    const v16 = YAML.parse(yaml.replace(/^sidwave: .*$/m, "sidwave: 1.6"));
    assert.ok(schemaErrors(SCHEMA, v16).length > 0);
    assert.ok(schemaErrors(SCHEMA, { ...YAML.parse(yaml), sampler: undefined }).length > 0, "sampler voices need the sampler block");
  }
  const sampler = YAML.parse(examples[0]);
  assert.ok(schemaErrors(SCHEMA, { ...sampler, sampler: { ...sampler.sampler, bank: { load: "uci" } } }).length > 0);
  assert.ok(schemaErrors(SCHEMA, { ...sampler, voices: [{ id: "u1", sampler: 7, patterns: {} }] }).length > 0);
});

test("vol and pan on a groove note are sampler fields: parser and schema accept them on a sampler voice and reject them on a SID voice", () => {
  const doc = (voice) => `sidwave: "1.7"
title: T
tempo: 120
sampler:
  defs:
    tone: { synth: { osc: sine, freq: 440, ms: 100 }, rate: 16000, root: A4 }
instruments: { lead: { waveform: pulse } }
voices:
  ${voice}
timeline: [{ bars: 1, layers: { ${voice.includes("u1") ? "u1" : "v1"}: a } }]
`;
  const sampler = doc(`- { id: u1, sampler: 0, instrument: sample:tone, patterns: { a: { groove: [{ note: A4, len: 1, vol: 40, pan: 3 }] } } }`);
  const sid = doc(`- { id: 1, instrument: lead, patterns: { a: { groove: [{ note: A4, len: 1, vol: 40 }] } } }`);
  assert.equal(parseSidwave(sampler).sampler.voices.length, 1);
  assert.deepEqual(schemaErrors(SCHEMA, YAML.parse(sampler)), []);
  assert.throws(() => parseSidwave(sid), /vol/);
  assert.ok(schemaErrors(SCHEMA, YAML.parse(sid)).some((e) => e.endsWith(".vol: false")), JSON.stringify(schemaErrors(SCHEMA, YAML.parse(sid))));
});

test("the parser and the schema agree on the 1.6 forms, under 1.6 and under 1.5", () => {
  const both = (name, text) => [[`${name} (1.6)`, text], [`${name} (1.5)`, text.replace('sidwave: "1.6"', 'sidwave: "1.5"')]];
  const top = (tempo) => score().replace("tempo: 120", `tempo: ${tempo}`);
  const cases = [
    ...CONSTRUCTS.flatMap(([, construct, , text]) => both(construct, text())),
    ...both("pulsetable jump", score({ instrument: "{ pulsetable: [{ set: 0.5 }, { add: 3, frames: 2 }, { jump: 1 }] }" })),
    ...both("filtertable jump", score({ instrument: "{ filtertable: [{ cutoff: 9 }, { add: 3, frames: 2 }, { jump: 1 }] }" })),
    ...both("filter_env lowpass+bandpass", score({ extra: "global_fx: { filter_env: { cutoff_base: 400, type: lowpass+bandpass } }" })),
    ...both("pattern slide add", score().replace("length: 1,", "length: 1, fx: { slide: { add: 3 } },")),
    ...both("note portamento add", grooveScore("{ note: C4, portamento: { add: 3 } }")),
    ...both("note vibrato depth_reg", grooveScore("{ note: C4, vibrato: { depth_reg: 3 } }")),
    ...both("chord arp level, accented, glide and legato", grooveScore("{ chord: Cm7, level: 10, accented: true, glide: true, legato: true }")),
    ...["accented", "glide", "legato"].flatMap((key) => [
      [`chord arp ${key} "yes"`, grooveScore(`{ chord: Cm7, ${key}: "yes" }`)],
      [`chord arp ${key} 1`, grooveScore(`{ chord: Cm7, ${key}: 1 }`)],
      [`chord arp ${key} false`, grooveScore(`{ chord: Cm7, ${key}: false }`)],
      [`note ${key} "yes"`, grooveScore(`{ note: C4, ${key}: "yes" }`)],
      [`note ${key} 1`, grooveScore(`{ note: C4, ${key}: 1 }`)],
      [`note ${key} true`, grooveScore(`{ note: C4, ${key}: true }`)],
    ]),
    ["chord arp with bend", grooveScore("{ chord: Cm7, bend: { to: G4, frames: 6 } }")],
    ["chord arp with portamento", grooveScore("{ chord: Cm7, portamento: 4 }")],
    ["chord arp level 16", grooveScore("{ chord: Cm7, level: 16 }")],
    ...both("legato set", grooveScore("C4, { note: E4, legato: true, set: { volume: 3 } }")),
    ...both("section frame grid", score({ timeline: "timeline:\n  - { bars: 1, tempo: { frames: [3] }, layers: { v1: a } }" })),
    ...both("named section frame grid", score({ timeline: "sections:\n  s: { bars: 1, tempo: { frames: [3] }, layers: { v1: a } }\ntimeline: [s]" })),
    ...both("song tracks", score({ timeline: "songs:\n  - { name: s, tracks: { v1: { play: a } } }" })),
    ...both("song frame grid", score({ timeline: "songs:\n  - { name: s, tempo: { frames: [6] }, timeline: [{ bars: 1, layers: { v1: a } }] }" })),
    ...both("tempo 250", top(250)),
    ...both("section tempo 250", score({ timeline: "timeline:\n  - { bars: 1, tempo: 250, layers: { v1: a } }" })),
    ...both("song tempo 250", score({ timeline: "songs:\n  - { name: s, tempo: 250, timeline: [{ bars: 1, layers: { v1: a } }] }" })),
    ...both("tempo ramp to 250", score({ timeline: "timeline:\n  - { bars: 1, tempo: { to: 250 }, layers: { v1: a } }" })),
    ["tempo 901", top(901)],
    ["tracks key voice1", score({ timeline: "tracks: { voice1: { play: a } }" })],
    ["tracks key 1", score({ timeline: "tracks: { 1: { play: a } }" })],
    ["tracks key V1", score({ timeline: "tracks: { V1: { play: a } }" })],
    ["tie token _ with set", grooveScore('C4, { note: "_", set: { volume: 3 } }')],
    ["tie without set", grooveScore('C4, { note: "~" }')],
    ["tie with set and len", grooveScore('C4, { note: "~", len: 2, set: { volume: 1 } }')],
    ["new note with set", grooveScore("C4, { note: E4, set: { volume: 3 } }")],
    ["empty set", grooveScore('C4, { note: "~", set: {} }')],
    ["set.vibrato without rate", grooveScore('C4, { note: "~", set: { vibrato: { depth: 1 } } }')],
    ["set.vibrato without depth", grooveScore('C4, { note: "~", set: { vibrato: { rate: 1 } } }')],
    ["set.vibrato depth_reg", grooveScore('C4, { note: "~", set: { vibrato: { depth_reg: 9, rate: 1 } } }')],
    ["vibrato depth and depth_reg", score({ instrument: "{ vibrato: { depth: 1, depth_reg: 3, rate: 2 } }" })],
    ["instrument vibrato depth_reg without rate", score({ instrument: "{ vibrato: { depth_reg: 3 } }" })],
    ["empty tables", score({ extra: "tables: {}" })],
    ["empty wavetable map", score({ extra: "tables: { wavetable: {} }" })],
    ["slide wrap without add", score({ instrument: "{ slide: { wrap: true } }" })],
    ["slide add 0", score({ instrument: "{ slide: { add: 0 } }" })],
    ["portamento add 0", score({ instrument: "{ portamento: { add: 0 } }" })],
    ["route channel 4", score({ instrument: "{ filtertable: [{ cutoff: 1, route: [4] }] }" })],
    ["route repeated", score({ instrument: "{ filtertable: [{ cutoff: 1, route: [2, 2] }] }" })],
    ["grid frames 0", top("{ frames: [0] }")],
    ["grid with to", top("{ frames: [6], to: 120 }")],
    ["17 grid frames", top(`{ frames: [${Array(17).fill(6)}] }`)],
    ["reserved detune", score({ instrument: "{ detune: 3 }" })],
    ["table jump with other fields", score({ instrument: "{ filtertable: [{ cutoff: 9 }, { jump: 0, cutoff: 3 }] }" })],
    ["table reference with step", score({ instrument: "{ wavetable: { use: base, step: 1 } }" }).replace("instruments:\n", "instruments:\n  base: { wavetable: [{ wave: saw }, { wave: tri }] }\n")],
    ["wavetable note hold", score({ instrument: "{ wavetable: [{ note: hold, wave: pulse }] }" })],
  ];
  const disagreements = [];
  for (const [name, text] of cases) {
    let parsed = true;
    try { parseSidwave(text); } catch { parsed = false; }
    const errors = schemaErrors(SCHEMA, YAML.parse(text));
    if (parsed !== (errors.length === 0)) disagreements.push(`${name}: parser ${parsed ? "accepts" : "rejects"}, schema ${errors.length ? `rejects (${errors[0]})` : "accepts"}`);
  }
  assert.deepEqual(disagreements, []);
  assert.ok(cases.length >= 80, `${cases.length} cases`);
});

// ---------------------------------------------------------------------------
// Rule A: a document that uses no 1.6 construct compiles to the same bytes declared as 1.5 and as 1.6. Every
// committed score is compiled as declared, re-declared as 1.5 and re-declared as 1.6: PRG with and without loop,
// the PSID of every song, and a game image. The outcome of each part (bytes or error message) must be identical
// for 1.5 and 1.6, and for documents declared 1.2 or later also identical to the declared version.

function corpus() {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.ya?ml$/.test(name)) files.push(path);
    }
  };
  for (const dir of ["data/sound/examples", "examples/game", "test/fixtures"]) walk(join(ROOT, dir));
  return files.filter((file) => {
    const text = readFileSync(file, "utf8");
    // Scores written for 1.6 (test/fixtures/sidwave-1.6) use 1.6 constructs and have no 1.5 form.
    return !/^song:/m.test(text) && !/^library:/m.test(text) && !/^sidwave:\s*"?1\.6/m.test(text);
  });
}

const redeclare = (text, version) => /^sidwave:.*$/m.test(text) ? text.replace(/^sidwave:.*$/m, `sidwave: "${version}"`) : `sidwave: "${version}"\n${text}`;
const hex = (bytes) => Buffer.from(bytes).toString("hex");
const outcome = (run) => { try { return hex(run()); } catch (error) { return `error: ${String(error.message).replace(/sidwave: "?1\.[56]"?/g, "sidwave: V")}`; } };

function compiled(text, file) {
  let doc;
  try { doc = parseSidwave(text, confinedReadOptions(dirname(file), [], file)); } catch (error) { return { parse: error.message }; }
  const parts = {
    prg: outcome(() => compileSidwaveBytes(doc, { format: "prg", loop: false }).bytes),
    prgLoop: outcome(() => compileSidwaveBytes(doc, { format: "prg", loop: true }).bytes),
    game: outcome(() => compileSidwaveGameImage(doc, { origin: 0x1000, zeroPage: 0xf0 }).player),
  };
  for (let song = 0; song < (doc.songs?.length ?? 1); song++) parts[`psid${song}`] = outcome(() => compileSidwaveBytes(doc, { format: "sid", song }).bytes);
  return parts;
}

test("rule A: every committed score compiles to the same bytes declared as 1.5 and as 1.6", () => {
  const files = corpus();
  assert.ok(files.length >= 40, `corpus has ${files.length} scores`);
  let compiledParts = 0;
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    const name = relative(ROOT, file);
    const declared = /^sidwave:\s*"?([\d.]+)/m.exec(text)?.[1];
    const v16 = compiled(redeclare(text, "1.6"), file);
    if (!v16.parse) assert.equal(parseSidwave(redeclare(text, "1.6"), confinedReadOptions(dirname(file), [], file)).features16, undefined, name);
    assert.deepEqual(v16, compiled(redeclare(text, "1.5"), file), `${name}: 1.5 and 1.6 differ`);
    if (declared && Number(declared) >= 1.2) assert.deepEqual(v16, compiled(text, file), `${name}: declared ${declared} and 1.6 differ`);
    compiledParts += Object.values(v16).filter((part) => !part.startsWith("error")).length;
  }
  assert.ok(compiledParts >= 100, `${compiledParts} compiled parts`);
});
