// SIDWave 1.6 compile: named tables with references and jumps (linearised into the 1.5 tables), the filter-table
// extensions (lowpass+bandpass, route, voice3_off), the exact frame-grid tempo and more than 63 instruments (INSTX).
// The player behaviour is checked on emulator traces of the compiled PSID.
import test from "#test/runner";
import assert from "#test/assert";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSidwave } from "../src/sidwave.ts";
import { arrangeSidwave, compileSidwaveToPrg } from "../src/sidwaveCompiler.ts";
import { compileSidwaveBytes } from "../src/sidwaveOps.ts";
import { frameGridClock, linearizeTables } from "../src/sidwave16/index.ts";
import { gridCall } from "../src/sidwave16/clock.ts";
import { addFilterStepExtensions, filterStepColumns, linearizeReference } from "../src/sidwave16/tables.ts";
import { addInstxCommand, instrumentLimit } from "../src/sidwave16/instruments.ts";
import { sharedEngine } from "./helpers/reconstructRoundTrip.mjs";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "sidwave-1.6");

const compileSid = (doc) => new Uint8Array(compileSidwaveBytes(doc, { format: "sid", loop: true }).bytes);

/**
 * The register writes of every call of the PSID, in call order: call 0 is init, call k (k >= 1) the k-th play call.
 * A play call writes in a burst of at most a few thousand cycles, and calls are one video frame (19,656 cycles) apart.
 */
async function calls(doc, seconds = 2) {
  const { records } = await sharedEngine().trace({ sid: compileSid(doc), seconds });
  const out = [];
  let last = -Infinity;
  for (let i = 0; i < records.length; i += 4) {
    const cycle = records[i + 3];
    if (cycle - last > 10_000) out.push([]);
    last = cycle;
    out[out.length - 1].push({ reg: records[i + 1], value: records[i + 2] });
  }
  return out;
}

/** The play calls (0-based) at which the voice-1 frequency changes, and the frequency it changes to. */
function frequencyChanges(trace) {
  const changes = [];
  let freq;
  trace.slice(1).forEach((writes, call) => {
    let lo = freq === undefined ? 0 : freq & 255;
    let hi = freq === undefined ? 0 : freq >> 8;
    for (const { reg, value } of writes) {
      if (reg === 0) lo = value;
      if (reg === 1) hi = value;
    }
    const next = hi << 8 | lo;
    if (next !== freq && next !== 0) changes.push({ call, freq: next });
    freq = next;
  });
  return changes;
}

/** The last value of `reg` written in each play call (undefined when the call does not write it). */
const lastWrites = (trace, reg) => trace.slice(1).map((writes) => writes.filter((w) => w.reg === reg).at(-1)?.value);

const score = ({ version = "1.6", head = "tempo: 120", instruments, groove = "C4 D4 E4 F4", length = 0.5, extra = "", timeline = "timeline:\n  - { bars: 1, layers: { v1: a*2 } }" }) => `sidwave: "${version}"
title: T
${head}
${extra}
instruments:
${instruments}
voices:
  - { id: 1, instrument: lead, patterns: { a: { length: ${length}, groove: "${groove}" } } }
${timeline}
`;

const starts = (doc) => arrangeSidwave(doc).voices[0].notes.map((note) => note.start);

// ---------------------------------------------------------------------------
// Frame-grid tempo

test("a 143 BPM grid of frames [11, 10] places every row at its exact frame in the player", async () => {
  const doc = parseSidwave(readFileSync(join(FIXTURES, "frame_grid.yaml"), "utf8"));
  assert.ok(Math.abs(doc.song.tempo - 143.21) < 0.01);
  // Eighth-note rows alternate 11 and 10 frames from the start of the entry.
  const expected = [0, 11, 21, 32, 42, 53, 63, 74, 84, 95, 105, 116, 126, 137, 147, 158];
  assert.deepEqual(starts(doc), expected);
  const changes = frequencyChanges(await calls(doc, 4));
  assert.deepEqual(changes.slice(0, expected.length).map((change) => change.call), expected);
  // The song loops after 16 rows (168 frames): the first note returns at the 168th call.
  assert.equal(changes[expected.length]?.call, 168);
});

test("gridCall counts rows cyclically, multiplies by speed and interpolates inside a row rounding down", () => {
  const grid = { frames: [11, 10], row: 0.5 };
  assert.deepEqual([0, 0.5, 1, 1.5, 2, 2.5].map((beat) => gridCall(grid, beat, 1)), [0, 11, 21, 32, 42, 53]);
  assert.deepEqual([0.25, 0.75, 0.125].map((beat) => gridCall(grid, beat, 1)), [5, 16, 2]);
  assert.deepEqual([0.5, 1, 0.25].map((beat) => gridCall(grid, beat, 2)), [22, 42, 11]);
  assert.equal(gridCall({ frames: [6], row: 0.25 }, 4, 1), 96);
  assert.equal(gridCall(grid, -1, 1), 0);
});

test("positions between rows are interpolated within their row and rounded down", () => {
  // The pattern's step is a row (0.5 beats); notes with their own length of 0.25 beats fall between rows.
  const doc = parseSidwave(score({ head: "tempo: { frames: [11, 10], row: 0.5 }", instruments: "  lead: { waveform: pulse }", length: 0.5, timeline: "timeline:\n  - { bars: 1, layers: { v1: a } }" })
    .replace('groove: "C4 D4 E4 F4"', "groove: [{ note: C4, len: 0.25 }, { note: D4, len: 0.25 }, { note: E4, len: 0.25 }, { note: F4, len: 0.25 }, { note: G4, len: 0.25 }, { note: A4, len: 0.25 }]"));
  assert.deepEqual(starts(doc).slice(0, 6), [0, 5, 11, 16, 21, 26]);
});

test("each entry restarts the grid; a section with a number tempo leaves it and the next grid entry starts where it ends", () => {
  const doc = parseSidwave(score({
    head: "tempo: { frames: [5, 4], row: 0.25 }",
    instruments: "  lead: { waveform: pulse }",
    length: 1,
    extra: "sections:\n  slow: { bars: 1, tempo: 75, layers: { v1: a } }\n  odd: { bars: 1, tempo: { frames: [3] }, layers: { v1: a } }",
    timeline: "timeline:\n  - { bars: 1, layers: { v1: a } }\n  - odd\n  - slow\n  - { bars: 1, layers: { v1: a } }",
  }));
  // Entry 1: quarters of 4 rows of [5, 4] = 18 frames. Entry 2: 12 frames each. Entry 3: 75 BPM is 40.1 frames a beat.
  const first = [0, 18, 36, 54];
  const second = [72, 84, 96, 108];
  const notes = starts(doc);
  assert.deepEqual(notes.slice(0, 8), [...first, ...second]);
  assert.equal(notes[8], 120);
  const beat = 60 / 75 * (985_248 / 19_656);
  assert.deepEqual(notes.slice(9, 12), [1, 2, 3].map((k) => 120 + Math.round(k * beat)));
  const fourth = notes[12];
  assert.equal(fourth, 120 + Math.round(4 * beat));
  assert.deepEqual(notes.slice(12, 16), [0, 18, 36, 54].map((f) => fourth + f));
  assert.equal(arrangeSidwave(doc).totalFrames, fourth + 72);
});

test("the grid restarts at the loop target, counts speed calls and continues through the hold of end", () => {
  const looped = parseSidwave(score({
    head: "tempo: { frames: [7], row: 0.25 }\nloop_to: 2\nspeed: 2",
    instruments: "  lead: { waveform: pulse }", length: 1,
    timeline: "timeline:\n  - { bars: 1, tempo: 120, layers: { v1: a } }\n  - { bars: 1, layers: { v1: a } }",
  }));
  const arrangement = arrangeSidwave(looped);
  const entry = Math.round(4 * 60 / 120 * 2 * 985_248 / 19_656);
  assert.equal(arrangement.clock.loopFrame, entry);
  // Quarter notes on a grid of 7 frames per sixteenth at speed 2: 56 calls apart.
  assert.deepEqual(starts(looped).slice(4), [0, 56, 112, 168].map((f) => entry + f));
  assert.equal(arrangement.totalFrames, entry + 224);

  const ending = parseSidwave(score({ head: "tempo: { frames: [6], row: 0.25 }\nend: { hold_beats: 1, release: false }", instruments: "  lead: { waveform: pulse }", length: 1, timeline: "timeline:\n  - { bars: 1, layers: { v1: a } }" }));
  // 16 rows of 6 frames, then a hold of 4 more rows; no release tail is requested.
  assert.equal(arrangeSidwave(ending).totalFrames, 96 + 24);
});

test("a song plays on its own grid; frameGridClock keeps the clock of a document whose entries all have number tempos", () => {
  const doc = parseSidwave(score({
    head: "tempo: { frames: [6], row: 0.25 }", instruments: "  lead: { waveform: pulse }", length: 1,
    timeline: "songs:\n  - { name: grid, timeline: [{ bars: 1, layers: { v1: a } }] }\n  - { name: odd, tempo: { frames: [3] }, timeline: [{ bars: 1, layers: { v1: a } }] }\n  - { name: plain, tempo: 125, timeline: [{ bars: 1, layers: { v1: a } }] }",
  }));
  const prg = (song) => compileSidwaveToPrg(doc, { song });
  assert.equal(prg(0).prg.length > 0, true);
  const arranged = compileSidwaveBytes(doc, { format: "sid" });
  assert.ok(arranged.bytes.length > 0);
  // The whole document: a grid document whose only entry sets a number tempo keeps the base clock.
  const numbered = parseSidwave(score({ head: "tempo: { frames: [6], row: 0.25 }", instruments: "  lead: { waveform: pulse }", length: 1, timeline: "timeline:\n  - { bars: 1, tempo: 125, layers: { v1: a } }" }));
  const clock = { sections: [{ section: numbered.timeline[0] }] };
  assert.equal(frameGridClock(numbered, clock, 50), clock);
});

// ---------------------------------------------------------------------------
// Tables, references and jumps

const SHARED = readFileSync(join(FIXTURES, "shared_tables.yaml"), "utf8");
// The same instruments with every reference and jump written out, as a 1.5 score has to.
const EXPANDED = SHARED.replace('sidwave: "1.6"', 'sidwave: "1.5"').replace(/tables:\n(?: {2}.*\n)+/, "")
  .replace("kick: { adsr: [0, 9, 0, 0], wavetable: { use: drum_body } }",
    "kick: { adsr: [0, 9, 0, 0], loop: 2, wavetable: [{ wave: noise, note: C6 }, { wave: pulse, note: C3 }, { note: '+0', frames: 2 }, { note: '+12', frames: 2 }] }")
  .replace("lead: { waveform: pulse, pulsetable: { use: lead_pw, step: 1 } }",
    "lead: { waveform: pulse, pulsetable: { steps: [{ add: 20, frames: 8 }, { add: -20, frames: 8 }], loop: 0 } }")
  .replace("snare: { adsr: [0, 8, 0, 0], wavetable: { use: kick, step: 1 } }",
    "snare: { adsr: [0, 8, 0, 0], loop: 1, wavetable: [{ wave: pulse, note: C3 }, { note: '+0', frames: 2 }, { note: '+12', frames: 2 }] }");

test("a shared table with a cross-table jump traces like its hand-expanded 1.5 equivalent, call by call", async () => {
  const shared = parseSidwave(SHARED);
  const expanded = parseSidwave(EXPANDED);
  assert.equal(expanded.version, "1.5");
  assert.equal(expanded.tables, undefined);
  const [a, b] = [await calls(shared, 3), await calls(expanded, 3)];
  assert.ok(a.length > 140);
  assert.deepEqual(a, b);
  // The player is the 1.5 player: the compiled bytes are the same.
  assert.deepEqual(compileSidwaveToPrg(shared).prg, compileSidwaveToPrg(expanded).prg);
});

test("linearizeTables rewrites references and jumps into plain 1.5 tables without changing the document", () => {
  const doc = parseSidwave(SHARED);
  const before = JSON.stringify(doc.instruments);
  const linear = linearizeTables(doc);
  assert.equal(JSON.stringify(doc.instruments), before);
  assert.deepEqual(linear.instruments.kick.wavetable.map((step) => step.note), ["C6", "C3", "+0", "+12"]);
  assert.equal(linear.instruments.kick.loop, 2);
  assert.deepEqual(linear.instruments.snare.wavetable.map((step) => step.note), ["C3", "+0", "+12"]);
  assert.equal(linear.instruments.snare.loop, 1);
  assert.deepEqual(linear.instruments.lead.pulsetable, { steps: [doc.tables.pulsetable.lead_pw.steps[1], doc.tables.pulsetable.lead_pw.steps[2]], loop: 0 });
  // An instrument without references or jumps is the same object.
  assert.equal(linear.instruments.hat, doc.instruments.hat);
});

const tableScore = (tables, instrument, extra = "") => score({ extra: `tables:\n${tables}${extra}`, instruments: `  lead: ${instrument}` });
const linearOf = (text, kind = "wavetable") => {
  const inst = linearizeTables(parseSidwave(text)).instruments.lead;
  return kind === "wavetable" ? { steps: inst.wavetable.map((s) => s.note ?? s.wave), loop: inst.loop } : inst[kind];
};

test("linearisation follows local jumps, the table loop, references to instruments and tables that end", () => {
  // A local jump inside the instrument's own wavetable, with the instrument loop at the end.
  const local = score({ instruments: "  lead: { loop: 0, wavetable: [{ note: '+0' }, { jump: 3 }, { note: '+5' }, { note: '+7' }, { note: '+12' }] }" });
  assert.deepEqual(linearOf(local), { steps: ["+0", "+7", "+12"], loop: 0 });
  // A table without a loop ends: the linearised table has no loop either, and the instrument's list-form pulse loop stays.
  const ends = tableScore("  wavetable: { arp: { steps: [{ note: '+0' }, { jump: { use: tail } }] }, tail: { steps: [{ note: '+3' }, { note: '+7' }] } }\n",
    "{ wavetable: { use: arp }, loop: 1, pulsetable: [{ set: 0.5 }, { add: 10, frames: 2 }] }");
  assert.deepEqual(linearOf(ends), { steps: ["+0", "+3", "+7"], loop: undefined });
  assert.equal(linearOf(ends, "pulsetable").loop, 1);
  // A jump into another table continues with that table's loop.
  const tail = tableScore("  wavetable: { arp: { steps: [{ note: '+0' }, { jump: { use: tail, step: 1 } }] }, tail: { loop: 0, steps: [{ note: '+3' }, { note: '+7' }, { note: '+10' }] } }\n",
    "{ wavetable: { use: arp } }");
  assert.deepEqual(linearOf(tail), { steps: ["+0", "+7", "+10", "+3"], loop: 1 });
  // A reference to an instrument that refers to a table, and the reset flag of the referenced filter table.
  const chain = score({ extra: "tables:\n  filtertable: { sweep: { reset: false, loop: 1, steps: [{ cutoff: 300 }, { add: 10, frames: 4 }] } }",
    instruments: "  base: { filtertable: { use: sweep } }\n  lead: { filtertable: { use: base, step: 1 } }" });
  const filter = linearizeTables(parseSidwave(chain)).instruments.lead.filtertable;
  assert.deepEqual(filter.steps.map((s) => s.value), [10]);
  assert.equal(filter.loop, 0);
  assert.equal(filter.reset, false);
  // The `set` reference helper returns the same table.
  const doc = parseSidwave(chain);
  assert.deepEqual(linearizeReference(doc, "filtertable", { use: "sweep", step: 0 }, "$.x").steps.map((s) => s.value), [300, 10]);
  assert.throws(() => linearizeReference(doc, "filtertable", { use: "nothing", step: 0 }, "$.x"), /use "nothing": no filtertable named "nothing"/);
});

test("a wrapping pulse table and a jump into a table that does not wrap are an error; wrap carries over otherwise", () => {
  const tables = (wrapA, wrapB) => `  pulsetable:\n    a: { wrap: ${wrapA}, steps: [{ set: 100 }, { jump: { use: b } }] }\n    b: { wrap: ${wrapB}, loop: 0, steps: [{ add: 200, frames: 2 }] }\n`;
  assert.throws(() => compileSidwaveToPrg(parseSidwave(tableScore(tables(true, false), "{ waveform: pulse, pulsetable: { use: a } }"))),
    (error) => error.path === "$.instruments.lead.pulsetable" && /joins tables with different wrap/.test(error.message));
  assert.equal(linearOf(tableScore(tables(true, true), "{ waveform: pulse, pulsetable: { use: a } }"), "pulsetable").wrap, true);
});

test("a jump between filter or pulse tables with different reset is an error; equal reset carries over", () => {
  const tables = (kind, first, resetA, resetB) => `  ${kind}:\n    a: { reset: ${resetA}, steps: [{ ${first} }, { jump: { use: b } }] }\n    b: { reset: ${resetB}, loop: 0, steps: [{ add: 5, frames: 2 }] }\n`;
  for (const [kind, first] of [["filtertable", "cutoff: 300"], ["pulsetable", "set: 100"]]) {
    assert.throws(() => compileSidwaveToPrg(parseSidwave(tableScore(tables(kind, first, false, true), `{ waveform: pulse, ${kind}: { use: a } }`))),
      (error) => error.path === `$.instruments.lead.${kind}` && error.message.endsWith(`joins tables with different reset; a linearised ${kind} has one reset`), kind);
    assert.equal(linearOf(tableScore(tables(kind, first, false, false), `{ waveform: pulse, ${kind}: { use: a } }`), kind).reset, false);
  }
});

test("a chain of jumps without a timed step stops linearisation also for a document that bypassed the parser", () => {
  const doc = { version: "1.6", features16: { jump: "$.instruments.lead.wavetable[0].jump" }, instruments: { lead: { wavetable: [{ jump: { step: 1 } }, { jump: { step: 0 } }] } } };
  assert.throws(() => linearizeTables(doc), (error) => error.path === "$.instruments.lead.wavetable" && /jump cycle without a timed step/.test(error.message));
});

test("a table longer than 255 steps after linearisation is an error that names the count", () => {
  const steps = (n, note) => Array.from({ length: n }, () => `{ note: '${note}' }`).join(", ");
  const text = tableScore(`  wavetable:\n    a: { steps: [${steps(200, "+0")}, { jump: { use: b } }] }\n    b: { steps: [${steps(100, "+5")}] }\n`, "{ wavetable: { use: a } }");
  assert.throws(() => compileSidwaveToPrg(parseSidwave(text)),
    (error) => error.path === "$.instruments.lead.wavetable" && error.message.endsWith("after linearisation the wavetable tables need 300 steps; the player holds 255"));
});

// ---------------------------------------------------------------------------
// Filter extensions

// Without the soft start the first play calls write the full volume, so $D418 shows the table's bits from the start.
const filterScore = (filtertable, extra = "") => score({ extra: `player: { soft_start: false }\n${extra}`, instruments: `  lead: { waveform: saw, adsr: [0, 0, 15, 0], filtertable: ${filtertable} }`, groove: "C3", length: 4, timeline: "timeline:\n  - { bars: 1, layers: { v1: a } }" });

test("lowpass+bandpass writes $3x to $D418 from a filter table and from global_fx.filter_env", async () => {
  const table = lastWrites(await calls(parseSidwave(filterScore("[{ cutoff: 500, resonance: 4, type: lowpass+bandpass }]"))), 0x18);
  assert.ok(table.slice(5, 40).every((value) => value === 0x3f), `filter table: ${table.slice(0, 12)}`);
  const env = parseSidwave(score({ instruments: "  lead: { waveform: saw }", extra: "player: { soft_start: false }\nglobal_fx: { filter_env: { cutoff_base: 600, type: lowpass+bandpass } }" }));
  const written = lastWrites(await calls(env), 0x18).filter((value) => value !== undefined);
  assert.ok(written.length > 10 && written.slice(5).every((value) => (value & 0x70) === 0x30), `filter_env: ${written.slice(0, 12)}`);
});

test("route sets the $D417 routing bits from its step on and carries forward; without route the voice routes itself", async () => {
  const routes = lastWrites(await calls(parseSidwave(filterScore("[{ cutoff: 500, resonance: 2, frames: 10 }, { add: 5, frames: 10, route: [1, 3] }, { add: 5, frames: 10 }, { add: 5, frames: 10, route: [2] }, { add: 5, frames: 50 }]"))), 0x17);
  // The table starts on the first play call; each step lasts 10 calls.
  assert.deepEqual([routes[3], routes[12], routes[22], routes[32], routes[42]], [0x21, 0x25, 0x25, 0x22, 0x22]);
});

test("route replaces the static route of filter.owner from its step on", async () => {
  const sids = "sids:\n  - { id: sid1, address: \"$D400\", filter: { owner: v1, route: [1, 2] } }";
  const routes = lastWrites(await calls(parseSidwave(filterScore("[{ cutoff: 500, resonance: 1, frames: 10 }, { add: 5, frames: 30, route: [3] }]", sids))), 0x17);
  assert.equal(routes[5] & 0x0f, 0x03);
  assert.equal(routes[20], 0x14);
});

test("voice3_off sets $D418 bit 7 and keeps the volume; a later step clears it", async () => {
  const volumes = lastWrites(await calls(parseSidwave(filterScore("[{ cutoff: 500, frames: 10 }, { add: 5, frames: 10, voice3_off: true }, { add: 5, frames: 10 }, { add: 5, frames: 50, voice3_off: false }]"))), 0x18);
  assert.deepEqual([volumes[5], volumes[15], volumes[25], volumes[35]], [0x1f, 0x9f, 0x9f, 0x1f]);
  // Both extensions together, with the filter type.
  const both = lastWrites(await calls(parseSidwave(filterScore("[{ cutoff: 500, type: highpass, voice3_off: true, route: [1, 2, 3], frames: 40 }]"))), 0x18);
  assert.equal(both[10], 0xcf);
});

test("voice3_off is chip state: it survives the end of the table, rests, new notes and voices without a table", async () => {
  // Voice 1 sets voice3_off on its first note only; then it rests, and plays a note whose table has no voice3_off.
  // Voice 2 plays notes without a filter table throughout.
  const text = `sidwave: "1.6"
title: T
tempo: 120
player: { soft_start: false }
instruments:
  mute: { waveform: saw, adsr: [0, 0, 15, 0], filtertable: [{ cutoff: 500, voice3_off: true }] }
  open: { waveform: saw, adsr: [0, 0, 15, 0], filtertable: [{ cutoff: 800 }] }
  plain: { waveform: pulse, adsr: [0, 0, 15, 0] }
voices:
  - { id: 1, instrument: mute, patterns: { a: { length: 1, groove: ["C3", "-", "-", "C3@open"] } } }
  - { id: 2, instrument: plain, patterns: { b: { length: 1, groove: "E3 E3 E3 E3" } } }
timeline:
  - { bars: 1, layers: { v1: a, v2: b } }
`;
  const doc = parseSidwave(text);
  const writes = lastWrites(await calls(doc, 2), 0x18);
  const beat = Math.round(60 / 120 * 985_248 / 19_656);
  // During the first note, during the rest (no table runs: the static filter path writes $D418), and during the
  // second note, whose table does not touch voice3_off.
  for (const call of [5, beat + 5, 2 * beat + 5, 3 * beat + 5]) assert.equal(writes[call] & 0x80, 0x80, `call ${call}: ${writes[call]}`);
  assert.equal(writes[3 * beat + 5] & 0x0f, 15);
  // A score without voice3_off never sets the bit.
  const plain = lastWrites(await calls(parseSidwave(text.replace(", voice3_off: true", ""))), 0x18).filter((v) => v !== undefined);
  assert.ok(plain.length > 10 && plain.every((v) => (v & 0x80) === 0));
});

test("the filter-table extensions are assembled only when a step uses them", () => {
  const prg = (table) => compileSidwaveToPrg(parseSidwave(filterScore(table))).prg.length;
  const plain = prg("[{ cutoff: 500 }]");
  assert.ok(prg("[{ cutoff: 500, route: [1] }]") > plain);
  assert.ok(prg("[{ cutoff: 500, voice3_off: false }]") > plain);
  assert.equal(addFilterStepExtensions("unchanged", { route: false, voice3Off: false }), "unchanged");
  assert.throws(() => addFilterStepExtensions("no patch point", { route: true, voice3Off: false }), /SIDWAVE player code changed/);
  assert.deepEqual(filterStepColumns([{ route: [1, 3] }, { voice3Off: true }, { voice3Off: false }, {}], { route: true, voice3Off: true }),
    [["ft_route", [5, 255, 255, 255]], ["ft_v3", [255, 0x80, 0, 255]]]);
  // A 1.6 document that uses only the filter extensions needs no table rewrite.
  const doc = parseSidwave(filterScore("[{ cutoff: 500, route: [1] }]"));
  assert.equal(linearizeTables(doc), doc);
});

// ---------------------------------------------------------------------------
// More than 63 instruments

const manyInstruments = (count, version = "1.6") => {
  const names = Array.from({ length: count }, (_, i) => `i${i}`);
  // Each instrument has its own attack/decay byte (1 to count), so the trace shows which one plays.
  const instruments = names.map((name, i) => `  ${name}: { waveform: pulse, adsr: [${((i + 1) >> 4) & 15}, ${(i + 1) & 15}, ${15 - ((i + 1) >> 8)}, 0] }`).join("\n");
  const groove = names.map((name) => `{ note: C4, inst: ${name} }`).join(", ");
  return `sidwave: "${version}"
title: Many
tempo: { frames: [3], row: 0.25 }
instruments:
  lead: { waveform: pulse }
${instruments}
voices:
  - { id: 1, instrument: lead, patterns: { a: { length: 0.25, groove: [${groove}] } } }
timeline:
  - { bars: ${Math.ceil(count / 16)}, layers: { v1: a } }
`.replace('tempo: { frames: [3], row: 0.25 }', version === "1.6" ? 'tempo: { frames: [3], row: 0.25 }' : "tempo: 200");
};

test("a 70-instrument score compiles in 1.6 and plays each instrument (INSTX for indices 64 and above)", async () => {
  const doc = parseSidwave(readFileSync(join(FIXTURES, "many_instruments.yaml"), "utf8"));
  // 70 instruments that play and the voice's default instrument, which no note uses.
  assert.equal(Object.keys(doc.instruments).length, 71);
  const arrangement = arrangeSidwave(doc);
  assert.ok(Math.max(...arrangement.voices[0].notes.map((note) => note.inst)) >= 64);
  assert.ok(arrangement.voices[0].events.some(({ bytes }) => bytes[0] === 0xef && bytes[1] >= 64));
  // Each note starts 3 calls after the previous one; the attack/decay register shows the instrument.
  const attackDecay = lastWrites(await calls(doc, 5), 0x05);
  const played = arrangement.voices[0].notes.slice(0, 70).map((note) => attackDecay[note.start]);
  assert.deepEqual(played, Array.from({ length: 70 }, (_, i) => i + 1));
});

test("the instrument limit is 63 before 1.6 and 255 in 1.6", () => {
  assert.equal(instrumentLimit({ version: "1.5" }), 63);
  assert.equal(instrumentLimit({ version: "1.6" }), 255);
  assert.throws(() => compileSidwaveToPrg(parseSidwave(manyInstruments(64, "1.5"))), /more than 63 distinct voice\/pattern\/effect combinations/);
  assert.ok(compileSidwaveToPrg(parseSidwave(manyInstruments(63, "1.5"))).prg.length > 0);
  // 255 instruments fit (index 0 is the player's placeholder); 256 do not.
  assert.ok(compileSidwaveToPrg(parseSidwave(manyInstruments(255))).prg.length > 0);
  assert.throws(() => compileSidwaveToPrg(parseSidwave(manyInstruments(256))), /more than 255 distinct voice\/pattern\/effect combinations/);
  const commands = ["c_gateoff", "c_hr"];
  addInstxCommand(commands);
  assert.equal(commands.length, 16);
  assert.equal(commands[15], "c_instx");
  assert.equal(commands[14], "c_loop");
});

test("a 1.6 score with at most 63 instruments has no INSTX code", () => {
  const prg = (version) => compileSidwaveToPrg(parseSidwave(manyInstruments(63, version).replace(/tempo: .*\n/, "tempo: 200\n"))).prg;
  assert.deepEqual(prg("1.6"), prg("1.5"));
});

// ---------------------------------------------------------------------------
// Fixtures

test("every SIDWave 1.6 fixture compiles to a PRG and a PSID", () => {
  const files = readdirSync(FIXTURES).filter((name) => name.endsWith(".yaml"));
  assert.ok(files.length >= 4);
  for (const name of files) {
    const doc = parseSidwave(readFileSync(join(FIXTURES, name), "utf8"));
    assert.equal(doc.version, "1.6", name);
    assert.ok(compileSidwaveToPrg(doc).prg.length > 0, name);
    assert.ok(compileSid(doc).length > 0, name);
  }
});
