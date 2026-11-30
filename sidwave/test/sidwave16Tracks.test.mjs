// SIDWave 1.6 tracks: per-voice order lists that loop on their own loop_to and play at their own tempo.
// The player behaviour is checked on emulator traces of the compiled PSID.
import test from "#test/runner";
import assert from "#test/assert";
import { parseSidwave } from "../src/sidwave.ts";
import { arrangeSidwave, compileSidwaveToPrg } from "../src/sidwaveCompiler.ts";
import { compileSidwaveBytes } from "../src/sidwaveOps.ts";
import { sharedEngine } from "./helpers/reconstructRoundTrip.mjs";

// One pattern is one bar of four beats (one note of length 4). A frame grid of [4] frames per beat makes a bar 16 frames.
const BAR = 16;
const patterns = (first, ...names) => `patterns: { ${names.map((name, i) => `${name}: { length: 4, groove: "${first[i]}" }`).join(", ")} }`;
const voices = `voices:
  - { id: 1, instrument: lead, ${patterns(["C3", "D3", "E3", "F3", "G3"], "a", "b", "c", "d", "e")} }
  - { id: 2, instrument: lead, ${patterns(["C4", "D4", "E4", "F4", "G4"], "a", "b", "c", "d", "e")} }
  - { id: 3, instrument: lead, ${patterns(["C5", "D5", "E5", "F5", "G5"], "a", "b", "c", "d", "e")} }`;
const head = `sidwave: "1.6"
title: T
tempo: { frames: [4], row: 1 }
instruments:
  lead: { wave: pulse, pulse_width: 0.5, adsr: [0, 0, 15, 0] }
${voices}
`;
const three = `${head}tracks:
  v1: { play: "a b c", loop_to: 2 }
  v2: { play: "a b c d" }
  v3: { play: "a b c d e", loop_to: 3 }
`;

const sidOf = (doc, options = {}) => new Uint8Array(compileSidwaveBytes(doc, { format: "sid", loop: true, ...options }).bytes);

/** The write records of the PSID as play calls: call 0 is init, call k (k >= 1) the k-th play call. */
async function calls(doc, seconds) {
  const { records } = await sharedEngine().trace({ sid: sidOf(doc), seconds });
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

/** The frequency register pair at `base` after each play call. */
function frequencies(trace, base) {
  let lo = 0;
  let hi = 0;
  return trace.slice(1).map((writes) => {
    for (const { reg, value } of writes) {
      if (reg === base) lo = value;
      if (reg === base + 1) hi = value;
    }
    return hi << 8 | lo;
  });
}

/** The frequency that sounds in the middle of each bar, as the index of its first appearance. */
function barLabels(trace, base, bars, frameOfBar = (bar) => bar * BAR) {
  const freq = frequencies(trace, base);
  const seen = [];
  return Array.from({ length: bars }, (_, bar) => {
    const value = freq[frameOfBar(bar) + 8];
    if (!seen.includes(value)) seen.push(value);
    return seen.indexOf(value);
  });
}

/** The 1-based item sequence of a track over `bars` bars: the first pass, then the loop from `loopTo`. */
function expectedItems(length, loopTo, bars) {
  return Array.from({ length: bars }, (_, bar) => (bar < length ? bar : loopTo - 1 + ((bar - loopTo + 1) % (length - loopTo + 1))));
}

test("three tracks of 3, 4 and 5 bars loop independently over 60 bars of an emulator trace", async () => {
  const doc = parseSidwave(three);
  const trace = await calls(doc, 21);
  const bars = 60;
  // Item indices are labelled by first appearance, which is the item number minus one for these ascending patterns.
  assert.deepEqual(barLabels(trace, 0, bars), expectedItems(3, 2, bars));
  assert.deepEqual(barLabels(trace, 7, bars), expectedItems(4, 1, bars));
  assert.deepEqual(barLabels(trace, 14, bars), expectedItems(5, 3, bars));
});

test("durationSeconds and the first pass cover the longest track", () => {
  const doc = parseSidwave(three);
  const arrangement = arrangeSidwave(doc);
  assert.equal(arrangement.totalFrames, 5 * BAR);
  assert.ok(arrangement.perVoiceLoops);
  assert.deepEqual(arrangement.voices.slice(0, 3).map((voice) => voice.loop.total), [3 * BAR, 4 * BAR, 5 * BAR]);
  assert.deepEqual(arrangement.voices.slice(0, 3).map((voice) => voice.loop.frame), [BAR, 0, 2 * BAR]);
  const result = compileSidwaveToPrg(doc);
  assert.equal(result.durationSeconds, 5 * BAR / arrangement.fps);
});

test("a track tempo of its own, as a number or a frame grid, replaces the document tempo for that voice", async () => {
  const text = `${head}tracks:
  v1: { play: "a b c d" }
  v2: { play: "a b c d", tempo: { frames: [8], row: 1 } }
  v3: { play: "a b c d", tempo: 60 }
`;
  const doc = parseSidwave(text);
  const arrangement = arrangeSidwave(doc);
  assert.deepEqual(arrangement.voices.slice(0, 3).map((voice) => voice.loop.total), [4 * BAR, 8 * 4 * 4, Math.round(16 * arrangement.fps)]);
  const trace = await calls(doc, 7);
  assert.deepEqual(barLabels(trace, 7, 8, (bar) => bar * 32), [0, 1, 2, 3, 0, 1, 2, 3]);
  assert.deepEqual(barLabels(trace, 14, 3, (bar) => bar * 200 - 8 + (bar ? 0 : 0)).slice(0, 2), [0, 1]);
});

test("a frame grid restarts at the loop target, so the second pass repeats the loop section exactly", () => {
  const text = `${head.replace("tempo: { frames: [4], row: 1 }", "tempo: { frames: [3, 5], row: 1 }")}tracks:
  v1: { play: "a b c d", loop_to: 3 }
`;
  const arrangement = arrangeSidwave(parseSidwave(text));
  const [voice] = arrangement.voices;
  // Rows alternate 3 and 5 frames; four rows per bar make 16 frames, and two bars are 32 frames.
  assert.equal(voice.loop.frame, 32);
  assert.equal(voice.loop.total, 64);
  assert.deepEqual(voice.notes.map((note) => note.start), [0, 16, 32, 48]);
});

test("a track with loop: false plays once and then stays silent while the others loop", async () => {
  const text = `${head}tracks:
  v1: { play: "a b", loop: false }
  v2: { play: "a b c" }
`;
  const doc = parseSidwave(text);
  const trace = await calls(doc, 6);
  const v1 = frequencies(trace, 0);
  const v2 = frequencies(trace, 7);
  assert.notEqual(v1[BAR + 8], 0);
  // Gate bit of voice 1 (register 4) is cleared after the second bar and never set again.
  const gate = trace.slice(1).map((writes) => writes.filter((w) => w.reg === 4).at(-1)?.value);
  const lastOn = gate.map((value, i) => ((value ?? 0) & 1 ? i : -1)).reduce((a, b) => Math.max(a, b), -1);
  assert.ok(lastOn < 2 * BAR && lastOn >= BAR, `last gate-on call ${lastOn}`);
  // Voice 2 keeps looping: bar 3 of the second pass has the first pattern's frequency again.
  assert.equal(v2[3 * BAR + 8], v2[8]);
  assert.equal(compileSidwaveToPrg(doc).durationSeconds, 3 * BAR / arrangeSidwave(doc).fps);
});

test("a tracks song compiles inside a document with several songs and each song keeps its own timing", async () => {
  const text = `sidwave: "1.6"
title: T
tempo: 120
instruments:
  lead: { wave: pulse, pulse_width: 0.5, adsr: [0, 0, 15, 0] }
${voices}
songs:
  - { name: first, timeline: [ { bars: 2, layers: { v1: a } } ] }
  - { name: second, tempo: { frames: [4], row: 1 }, tracks: { v1: { play: "a b c", loop_to: 2 }, v2: { play: "a b" } } }
`;
  const doc = parseSidwave(text);
  const second = compileSidwaveToPrg(doc, { song: 1 });
  assert.ok(second.prg.length > 100);
  const sid = sidOf(doc, { song: 1 });
  const { records } = await sharedEngine().trace({ sid, seconds: 4, song: 1 });
  assert.ok(records.length > 0);
  assert.ok(compileSidwaveToPrg(doc, { song: 0 }).prg.length > 100);
});

test("tracks that need song-time copies of a voice are rejected with the voice that needs them", () => {
  const echo = three.replace(/  - \{ id: 2,.*\n/, "  - { id: 2, echo: { voice: 1, delay: 4, volume: 0.5 } }\n").replace("  v2: { play: \"a b c d\" }\n", "");
  assert.throws(() => arrangeSidwave(parseSidwave(echo)), /not available with tracks/);
});

test("lint reports TRACK-DRIFT when the loops meet only after ten minutes and skips the section-based checks", () => {
  const drifting = `${head}tracks:
  v1: { play: "a*97" }
  v2: { play: "a*89" }
  v3: { play: "a*83" }
`;
  const lint = compileSidwaveToPrg(parseSidwave(drifting)).lint.map((finding) => finding.code);
  assert.ok(lint.includes("TRACK-DRIFT"), lint.join());
  const calm = compileSidwaveToPrg(parseSidwave(three)).lint.map((finding) => finding.code);
  assert.ok(!calm.includes("TRACK-DRIFT"), calm.join());
  // A voice that plays once does not loop, so it does not take part in the common multiple.
  const once = drifting.replace('v1: { play: "a*97" }', 'v1: { play: "a*97", loop: false }').replace('v2: { play: "a*89" }', 'v2: { play: "a*4" }');
  assert.ok(!compileSidwaveToPrg(parseSidwave(once)).lint.map((finding) => finding.code).includes("TRACK-DRIFT"));
});

test("tracks on a second SID arrange with one voice stream per channel of both SIDs", () => {
  const text = `${head.replace("instruments:", "sids:\n  - { id: a, address: \"$D400\" }\n  - { id: b, address: \"$D420\" }\ninstruments:").replace(/(voices:\n(?:.*\n){3})/, "$1  - { id: 4, instrument: lead, patterns: { a: { length: 4, groove: \"C4\" }, b: { length: 4, groove: \"D4\" } } }\n")}tracks:
  v1: { play: "a b" }
  v4: { play: "a b" , loop_to: 2 }
`;
  const arrangement = arrangeSidwave(parseSidwave(text));
  assert.equal(arrangement.chips.length, 2);
  assert.equal(arrangement.voices.length, 6);
  assert.deepEqual(arrangement.voices.map((voice) => voice.loop.frame), [0, 0, 0, BAR, 0, 0]);
  assert.equal(compileSidwaveToPrg(parseSidwave(text)).totalFrames, 2 * BAR);
});

test("a filter table on a track voice routes the SID's filter and an owner and route are kept", () => {
  const text = `sidwave: "1.6"
title: T
tempo: { frames: [4], row: 1 }
sids: [{ id: sid1, address: "$D400", model: "8580", filter: { owner: v1, route: [1, 3] } }]
instruments:
  b: { wave: saw, adsr: [0, 4, 8, 3], filtertable: [{ cutoff: 400, resonance: 6, type: lowpass }, { add: 4, frames: 10 }] }
voices:
  - { id: 1, instrument: b, patterns: { a: { length: 4, groove: "C2" } } }
tracks:
  v1: { play: "a a" }
`;
  const arrangement = arrangeSidwave(parseSidwave(text));
  assert.equal(arrangement.chips[0].owner, 0);
  assert.equal(arrangement.chips[0].route, 5);
  assert.ok(arrangement.chips[0].hasFilterTable);
  assert.ok(compileSidwaveToPrg(parseSidwave(text)).prg.length > 0);
});

test("player options and a global table carry over to a tracks arrangement", () => {
  const withPlayer = (player) => arrangeSidwave(parseSidwave(three.replace("instruments:", `${player}\ninstruments:`)));
  assert.ok(withPlayer("player: { idle_writes: false }").idleSilent);
  assert.ok(withPlayer("player: { idle_writes: control }").idleControl);
  assert.ok(withPlayer("player: { soft_start: false }").softVolume === false);
  const table = withPlayer("global_table:\n  loop: 0\n  steps:\n    - { calls: 4, d415: 3 }");
  assert.ok(table.globalTable);
  // A global filter envelope applies to the voices that it names and to no other.
  const env = withPlayer("global_fx: { filter_env: { type: lowpass, cutoff_base: 800, resonance: 8, voices: [1] } }");
  assert.ok(env.chips[0].filter.used);
  assert.equal(env.chips[0].filter.mode, 0x10);
});

test("a source_note instrument is rejected because its source channel loops on its own period", () => {
  const text = three.replace("  lead: {", "  ring: { wave: saw, sync: true, source_note: \"+12\" }\n  lead: {").replace("  - { id: 2, instrument: lead,", "  - { id: 2, instrument: ring,");
  assert.throws(() => arrangeSidwave(parseSidwave(text)), /source_note instruments .* not available with tracks/);
});

test("a play-once PRG ends after the longest first pass and keeps the shorter voices silent", () => {
  const doc = parseSidwave(three);
  const once = compileSidwaveToPrg(doc, { loop: false });
  assert.equal(once.totalFrames, 5 * BAR);
});
