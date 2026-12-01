// Tracker songs (per-voice order lists of shared patterns) written as SIDWave scores that keep the song structure.
// The structured score must play exactly what the fully expanded score plays: the register state after every player
// call of two loops is compared on the emulator.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runCli } from "../src/cli.js";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { buildGridScore, GridScoreError } from "../src/interchange/gridScore.js";
import { noteChangeToSet } from "../src/interchange/program/index.js";
import { expandTrackerVoice, trackerSongToScore } from "../src/interchange/trackerScore.js";
import { sharedEngine } from "./helpers/reconstructRoundTrip.mjs";

const LEAD = { adsr: [0, 4, 8, 2], waveform: "pulse", pulseWidth: 2048, hardRestart: { calls: 2, adsr: [0, 0, 0, 0], test: false }, filterRoute: { filtered: false }, ring: false, sync: false };
const BASS = { ...LEAD, waveform: "saw", adsr: [0, 9, 0, 0] };
const INSTRUMENTS = { lead: LEAD, bass: BASS };
const note = (pitch, inst = "lead", extra = {}) => ({ kind: "note", pitch, inst, ...extra });
const TIE = { kind: "tie" };
const REST = { kind: "rest" };
/** A pattern of `rows` rows (default one 4/4 bar of sixteenths): the given rows, then ties. */
const rows = (cells, length = 16) => [...cells, ...Array(length - cells.length).fill(TIE)];
const entry = (pattern, transpose = 0, repeat = 1) => ({ pattern, transpose, repeat });

const PATTERNS = {
  "00": rows([note(48), TIE, TIE, TIE, note(55)]),
  "01": rows([note(60), TIE, note(64), TIE, TIE, TIE, note(67)]),
  "02": rows([note(36, "bass"), REST, note(43, "bass"), TIE, note(36, "bass")]),
  "03": rows([note(72), TIE, note(71)], 8),
};
const ROW6 = { framesPerRow: [6], rowBeats: 0.25 };

// Voices 1 and 2 share one order structure: both repeat the second entry twice, transpose it by 2 and loop to it.
const ALIGNED = {
  tempo: ROW6, patterns: PATTERNS,
  voices: [
    { order: [entry("00"), entry("01", 2, 2), entry("00", 5)], loopTo: 1 },
    { order: [entry("02"), entry("02", 2, 2), entry("02", 7)], loopTo: 1 },
  ],
};
// Voice 2 has a shorter pattern, its own repeat and loop point: no common order structure.
const NON_ALIGNED = {
  tempo: ROW6, patterns: PATTERNS,
  voices: [
    { order: [entry("00"), entry("01", 0, 2), entry("00", -3)], loopTo: 2 },
    { order: [entry("02"), entry("03", 12, 3)], loopTo: 1 },
  ],
};
const FUNK = { ...ALIGNED, tempo: { framesPerRow: [6, 5], rowBeats: 0.25 } };
// The loop point follows a repeated entry: the timeline must count the repeats (loop_to 4, not 3).
const LOOP_AFTER_REPEAT = { ...ALIGNED, voices: ALIGNED.voices.map((voice) => ({ ...voice, loopTo: 2 })) };
// The second entry changes the tempo of both voices to 5 frames per row (150 BPM).
const TEMPO_CHANGE = { ...ALIGNED, voices: ALIGNED.voices.map((voice) => ({ ...voice, order: voice.order.map((e, i) => (i === 1 ? { ...e, tempo: { framesPerRow: [5], rowBeats: 0.25 } } : e)) })) };

const voicesYaml = (first, second) => `voices:
  - id: 1
    name: Voice 1
    instrument: lead
    patterns:
${first}
  - id: 2
    name: Voice 2
    instrument: bass
    patterns:
${second}`;
const INSTRUMENTS_YAML = `instruments:
  lead:
    waveform: pulse
    adsr: [0, 4, 8, 2]
    pulse_width: 2048
  bass:
    waveform: saw
    adsr: [0, 9, 0, 0]
    pulse_width: 2048`;
const P00 = `      "00":
        length: 0.25
        groove: C3 ~ ~ ~ G3 ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~`;
const P01 = `      "01":
        length: 0.25
        groove: C4 ~ E4 ~ ~ ~ G4 ~ ~ ~ ~ ~ ~ ~ ~ ~`;
const P02 = `      "02":
        length: 0.25
        groove: C2 - G2 ~ C2 ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~`;
// Pattern 03 names lead, which is not the default instrument of voice 2.
const P03 = `      "03":
        length: 0.25
        groove: [{note: C5, inst: lead}, "~", {note: B4, inst: lead}, "~", "~", "~", "~", "~"]`;

test("aligned voices give shared sections on a timeline with +N, *count and loop_to into the middle", () => {
  const out = trackerSongToScore(ALIGNED, { title: "Aligned", instruments: INSTRUMENTS });
  assert.equal(out.layout, "timeline");
  assert.equal(out.version, "1.3");
  assert.deepEqual(out.losses, []);
  assert.equal(out.yaml, `
sidwave: 1.3
title: Aligned
tempo: 125
mode: PAL
${INSTRUMENTS_YAML}
${voicesYaml(`${P00}\n${P01}`, P02)}
sections:
  s1: {bars: 1, layers: {v1: "00", v2: "02"}}
  s2: {bars: 1, layers: {v1: "01", v2: "02"}}
  s3: {bars: 1, layers: {v1: "00", v2: 02+2}}
timeline:
  - s1
  - s2+2*2
  - s3+5
loop_to: 2
`);
});

test("non-aligned voices give per-voice order lists in tracks with their own loop_to", () => {
  const out = trackerSongToScore(NON_ALIGNED, { title: "Tracks", instruments: INSTRUMENTS });
  assert.equal(out.layout, "tracks");
  assert.equal(out.version, "1.6");
  assert.deepEqual(out.losses, []);
  // Voice 1 loops to its third entry: item 4 of "00 01 01 00-3". Voice 2 loops to the first repeat of "03+12": item 2.
  assert.equal(out.yaml, `
sidwave: 1.6
title: Tracks
tempo: 125
mode: PAL
${INSTRUMENTS_YAML}
${voicesYaml(`${P00}\n${P01}`, `${P02}\n${P03}`)}
tracks:
  v1: {play: 00 01*2 00-3, loop_to: 4}
  v2: {play: 02 03+12*3, loop_to: 2}
`);
});

test("funk tempo gives an exact frame grid; an odd row count or a voice tempo moves the song into tracks", () => {
  const out = trackerSongToScore(FUNK, { title: "Funk", instruments: INSTRUMENTS });
  assert.equal(out.layout, "timeline");
  assert.equal(out.version, "1.6");
  assert.match(out.yaml, /^tempo: \{frames: \[6, 5\]\}$/m);
  const odd = trackerSongToScore({ ...FUNK, patterns: { ...PATTERNS, "02": PATTERNS["02"].slice(0, 15), "00": PATTERNS["00"].slice(0, 15), "01": PATTERNS["01"].slice(0, 15) } }, { title: "Odd", instruments: INSTRUMENTS, validate: false });
  assert.equal(odd.layout, "tracks", "a 15-row entry would restart the [6, 5] grid on an odd row");
  const own = trackerSongToScore({ ...ALIGNED, voices: [ALIGNED.voices[0], { ...ALIGNED.voices[1], tempo: { framesPerRow: [3], rowBeats: 0.25 } }] }, { title: "Own", instruments: INSTRUMENTS });
  assert.equal(own.layout, "tracks");
  assert.match(own.yaml, /v2: \{play: 02 02\+2\*2 02\+7, loop_to: 2, tempo: \{frames: \[3\]\}\}/);
  // 7 frames per row is 107.14 BPM: no BPM plays it exactly, so even an aligned song needs the 1.6 grid.
  const seven = trackerSongToScore({ ...ALIGNED, tempo: { framesPerRow: [7], rowBeats: 0.5 } }, { title: "Seven", instruments: INSTRUMENTS, mode: "NTSC" });
  assert.match(seven.yaml, /^tempo: \{frames: \[7\], row: 0.5\}$/m);
});

test("a pattern length that is not a whole bar gives tracks; whole 3/4 bars give a 3/4 timeline", () => {
  const three = { ...ALIGNED, patterns: { ...PATTERNS, "00": PATTERNS["00"].slice(0, 12), "01": PATTERNS["01"].slice(0, 12), "02": PATTERNS["02"].slice(0, 12) } };
  const out = trackerSongToScore(three, { title: "Waltz", instruments: INSTRUMENTS });
  assert.equal(out.layout, "timeline");
  assert.match(out.yaml, /^meter: 3$/m);
  const two = trackerSongToScore({ ...ALIGNED, patterns: { ...three.patterns, "00": PATTERNS["00"].slice(0, 8), "01": PATTERNS["01"].slice(0, 8), "02": PATTERNS["02"].slice(0, 8) } }, { title: "Two", instruments: INSTRUMENTS });
  assert.match(two.yaml, /^meter: 2\/4$/m);
  const ragged = trackerSongToScore({ ...ALIGNED, patterns: { ...three.patterns, "00": PATTERNS["00"].slice(0, 5), "01": PATTERNS["01"].slice(0, 5), "02": PATTERNS["02"].slice(0, 5) } }, { title: "Ragged", instruments: INSTRUMENTS });
  assert.equal(ragged.layout, "tracks");
});

/** The SID register state after each of the first `calls` player calls of the compiled PSID. */
async function registerStates(yamlText, calls) {
  const sid = new Uint8Array(compileSidwaveBytes(parseSidwave(yamlText), { format: "sid", loop: true }).bytes);
  const { records } = await sharedEngine().trace({ sid, seconds: calls / 50 + 1 });
  const groups = [];
  let last = -Infinity;
  for (let i = 0; i < records.length; i += 4) {
    if (records[i + 3] - last > 10_000) groups.push([]);
    last = records[i + 3];
    groups[groups.length - 1].push([records[i + 1], records[i + 2]]);
  }
  const state = new Array(32).fill(0);
  return groups.slice(1, calls + 1).map((writes) => {
    for (const [reg, value] of writes) state[reg & 31] = value;
    return state.join(",");
  });
}

/**
 * The song without structure: every repeat of every order entry is a pattern of its own with the transposition
 * applied, played once, with the loop point at the same expanded entry.
 */
function expandedSong(song) {
  const patterns = {};
  const voices = song.voices.map((voice, k) => {
    const order = [];
    let loopTo = 0;
    voice.order.forEach((e, i) => {
      if (i === voice.loopTo) loopTo = order.length;
      for (let r = 0; r < e.repeat; r++) {
        const name = `x${k}_${order.length}`;
        patterns[name] = song.patterns[e.pattern].map((row) => (row.kind === "note" ? { ...row, pitch: row.pitch + e.transpose } : row));
        order.push({ ...entry(name), ...(r === 0 && e.tempo ? { tempo: e.tempo } : {}) });
      }
    });
    return { ...voice, order, loopTo };
  });
  return { ...song, voices, patterns };
}

/** The score written out row by row for `rowCount` rows, in 4/4 bars of 16 rows, without any loop point. */
function writtenOut(song, rowCount, frames) {
  return buildGridScore({
    title: "Written out", mode: "PAL", grid: 0.25, header: [], validate: false, instruments: { lead: { waveform: "pulse", adsr: [0, 4, 8, 2], pulse_width: 2048 }, bass: { waveform: "saw", adsr: [0, 9, 0, 0], pulse_width: 2048 } },
    bars: Array.from({ length: rowCount / 16 }, () => ({ cells: 16, sig: "4/4", tempo: 125, ...(frames ? { frames: { frames, row: 0.25 } } : {}) })),
    voices: song.voices.map((_, i) => ({ name: `Voice ${i + 1}`, cells: expandTrackerVoice(song, i, rowCount) })),
  });
}

const differs = (a, b) => a.findIndex((state, i) => state !== b[i]);

for (const [name, song, version, loopCalls, firstLoopCalls, frames] of [
  // First pass 4 bars (384 calls), loop part 3 bars: two loops are 7 bars.
  ["aligned voices with transpose, repeat and a loop into the middle", ALIGNED, "1.3", 7 * 96, 4 * 96, undefined],
  // Voice 1: first pass 4 bars, loop 1 bar; voice 2: 2.5 bars (240 calls), loop 1.5 bars. 8 bars cover two loops of both.
  ["non-aligned voices in tracks", NON_ALIGNED, "1.6", 8 * 96, 240, undefined],
  // 16 rows of 6 + 5 frames are 88 calls per bar.
  ["funk tempo [6, 5]", FUNK, "1.6", 7 * 88, 4 * 88, [6, 5]],
  // First pass 4 bars, loop part 1 bar (the last entry).
  ["a loop point after a repeated entry", LOOP_AFTER_REPEAT, "1.3", 6 * 96, 4 * 96, undefined],
  // Bar 1 at 6 frames per row (96 calls), then 5 frames per row (80 calls per bar); the written-out score at one tempo
  // is compared over the first bar only.
  ["a tempo change of the order list", TEMPO_CHANGE, "1.3", 96 + 3 * 80 + 3 * 80, 96, undefined],
]) {
  test(`the register trace of ${name} equals that of the fully expanded score over two loops`, async () => {
    const out = trackerSongToScore(song, { title: "T", instruments: INSTRUMENTS });
    const full = trackerSongToScore(expandedSong(song), { title: "T", instruments: INSTRUMENTS });
    assert.equal(full.version, version);
    assert.equal(full.layout, out.layout);
    assert.doesNotMatch(full.yaml, /\*|[a-z0-9]"?[+-]\d/, "the expanded score has no repeat and no transposition");
    // Up to the first loop the score must also equal the song written out row by row.
    const flat = writtenOut(song, Math.ceil(firstLoopCalls / (frames ? 88 : 96)) * 16, frames);
    const [a, b, c] = await Promise.all([registerStates(out.yaml, loopCalls), registerStates(full.yaml, loopCalls), registerStates(flat, firstLoopCalls)]);
    assert.equal(a.length, loopCalls);
    assert.equal(differs(a, b), -1, `the register state differs from the expanded score after call ${differs(a, b)}`);
    assert.equal(differs(a.slice(0, firstLoopCalls), c), -1, `the register state differs from the written-out score after call ${differs(a, c)}`);
  });
}

test("--max-version 1.5 flattens per-voice order lists and reports typed version losses", () => {
  const song = {
    ...NON_ALIGNED, tempo: { framesPerRow: [6, 5], rowBeats: 0.25 },
    patterns: { ...PATTERNS, "03": rows([note(72), { kind: "tie", set: { call: 0, volume: 9 } }], 8) },
    voices: [NON_ALIGNED.voices[0], { ...NON_ALIGNED.voices[1], tempo: { framesPerRow: [3], rowBeats: 0.25 } }],
  };
  const instruments = { ...INSTRUMENTS, bass: { ...BASS, slide: { kind: "register", add: -40, wrap: false } } };
  const out = trackerSongToScore(song, { title: "Old", instruments, maxVersion: "1.5" });
  assert.equal(out.layout, "flat");
  assert.equal(out.version, "1.3");
  assert.match(out.yaml, /^sidwave: 1.3$/m);
  assert.match(out.yaml, /^tempo: 136$/m);
  assert.ok(out.losses.every((l) => l.kind === "version" && l.requires === "1.6"), JSON.stringify(out.losses));
  assert.deepEqual(out.losses.map((l) => l.field), ["instruments.bass.slide", "patterns.03[1].set", "tempo", "voices[1].tempo", "tracks"]);
  assert.match(out.losses.at(-1).message, /written out for 4 bars/);
  // With 1.6 allowed the same song keeps its structure and loses nothing.
  const kept = trackerSongToScore(song, { title: "New", instruments });
  assert.equal(kept.layout, "tracks");
  assert.deepEqual(kept.losses, []);
  assert.match(kept.yaml, /\{note: "~", set: \{volume: 9\}\}/);
  // An aligned song keeps its timeline below 1.6; only the frame grid becomes the nearest BPM.
  const aligned = trackerSongToScore(FUNK, { title: "Funk", instruments: INSTRUMENTS, maxVersion: "1.5" });
  assert.equal(aligned.layout, "timeline");
  assert.deepEqual(aligned.losses.map((l) => l.field), ["tempo"]);
});

test("instruments that share a table get a named table; mid-note changes are written as set on a tie", () => {
  const body = { steps: [{ gate: true, waveform: "noise", pitch: { abs: 84 }, calls: 1 }, { gate: true, pitch: { rel: 0 }, calls: 2 }], reset: true, sharedName: "body" };
  const instruments = { lead: { ...LEAD, wave: body }, bass: { ...BASS, wave: { ...body, start: 1 } } };
  const song = {
    ...ALIGNED,
    patterns: { ...PATTERNS, "01": rows([note(60), { kind: "tie", set: { call: 0, adsr: [0, 0, 9, 0], vibrato: false } }, note(62, "lead", { legato: true, set: { call: 0, volume: 12 } })]) },
  };
  const out = trackerSongToScore(song, { title: "Tables", instruments });
  assert.equal(out.version, "1.6");
  assert.match(out.yaml, /^tables:\n {2}wavetable:\n {4}body:\n/m);
  assert.match(out.yaml, /wavetable: \{use: body, step: 1\}|wavetable:\n\s+use: body\n\s+step: 1/);
  assert.match(out.yaml, /\{note: "~", set: \{adsr: \[0, 0, 9, 0\], vibrato: false\}\}, \{note: D4, legato: true, set: \{volume: 12\}\}/);
  assert.throws(() => trackerSongToScore(song, { title: "Clash", instruments: { ...instruments, bass: { ...BASS, wave: { ...body, steps: body.steps.slice(1) } } } }), /shared wavetable "body" differs/);
});

test("songs that cannot be written are rejected with the reason", () => {
  const bad = (change, pattern) => assert.throws(() => trackerSongToScore({ ...ALIGNED, ...change }, { title: "Bad", validate: false }), (error) => error instanceof GridScoreError && pattern.test(error.message));
  bad({ voices: [] }, /no voices/);
  bad({ tempo: { framesPerRow: [0], rowBeats: 0.25 } }, /1 to 255 frames per row/);
  bad({ tempo: { framesPerRow: [], rowBeats: 0.25 } }, /1 to 255 frames per row/);
  bad({ voices: [{ order: [], loopTo: 0 }] }, /empty order list/);
  bad({ voices: [{ order: [entry("00")], loopTo: 1 }] }, /loop point 1 is outside/);
  bad({ voices: [{ order: [entry("zz")], loopTo: 0 }] }, /no pattern "zz"/);
  bad({ voices: [{ order: [entry("00", 0, 0)], loopTo: 0 }] }, /repeats 0 times/);
  assert.throws(() => trackerSongToScore({ ...NON_ALIGNED, tempo: { framesPerRow: [6], rowBeats: 0.3 } }, { title: "Bad", maxVersion: "1.5", validate: false }), /does not divide a 4\/4 bar/);
  // The score is checked by the compiler: an instrument that no row names is not declared.
  assert.throws(() => trackerSongToScore(ALIGNED, { title: "No instruments" }), GridScoreError);
});

test("the grid builder writes set changes and frame-grid bars, and declares 1.6 only for them", () => {
  const losses = [];
  const bars = [{ cells: 16, sig: "4/4", tempo: 136, frames: { frames: [6, 5], row: 0.25 } }, { cells: 16, sig: "4/4", tempo: 150, frames: { frames: [5], row: 0.25 } }];
  const text = buildGridScore({
    title: "Grid", mode: "PAL", grid: 0.25, header: ["head"], validate: true, losses, bars, instruments: { lead: { waveform: "pulse" } },
    voices: [{ name: "V", cells: [...rows([note(60), { kind: "tie", set: { call: 0, slide: { kind: "semitone", semitones: 2, calls: 4 }, volume: 20 } }]), ...rows([note(62)])] }],
  });
  assert.match(text, /^# head\nsidwave: 1.6\n/);
  assert.match(text, /^tempo: \{frames: \[6, 5\]\}$/m);
  assert.match(text, /tempo: \{frames: \[5\]\}/);
  assert.match(text, /\{note: "~", set: \{volume: 15\}\}/);
  assert.deepEqual(losses.map((l) => l.field), ["set.slide", "set.volume"]);
  const plain = buildGridScore({ title: "Plain", mode: "PAL", grid: 0.25, header: [], validate: false, minVersion: "1.5", bars: [{ cells: 4, sig: "4/4", tempo: 120 }], instruments: {}, voices: [{ name: "V", cells: [note(60), TIE, TIE, TIE] }] });
  assert.match(plain, /^sidwave: 1.5$/m);
});

test("noteChangeToSet writes every set field and reports a version loss below 1.6", () => {
  assert.deepEqual(noteChangeToSet({ call: 0, volume: 3 }), { version: "1.2", losses: [{ kind: "version", field: "set", requires: "1.6", message: "a mid-note change (set) requires sidwave: 1.6; the change is left out" }] });
  const out = noteChangeToSet({
    call: 0, adsr: [1, 2, 3, 4], wave: "saw", gate: false, pulseWidth: 1024, vibrato: { kind: "semitone", depth: 0.5, rateHz: 6, delayCalls: 0 },
    slide: { kind: "register", add: 12, wrap: false }, table: { kind: "pulse", table: "pw", step: 2 },
    filter: { cutoff: 900, resonance: 12, type: 0x30, route: 5, voice3Off: true }, volume: 7,
  }, { maxVersion: "1.6" });
  assert.deepEqual(out, {
    version: "1.6", losses: [],
    set: {
      adsr: [1, 2, 3, 4], wave: "saw", gate: false, pulse_width: 1024, vibrato: { depth: 0.5, rate: 6 }, slide: { add: 12 }, pulsetable: { use: "pw", step: 2 },
      cutoff: 900, resonance: 12, type: "lowpass+bandpass", route: [1, 3], voice3_off: true, volume: 7,
    },
  });
  assert.deepEqual(noteChangeToSet({ call: 0, slide: false }, { maxVersion: "1.6" }).set, { slide: false });
  const empty = noteChangeToSet({ call: 0, wave: "bogus" }, { maxVersion: "1.6" });
  assert.equal(empty.set, undefined);
  assert.deepEqual(empty.losses.map((l) => l.field), ["set.wave", "set"]);
});

test("command line: --max-version takes 1.3 to 1.6", async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sidwave-tracker-")));
  try {
    fs.writeFileSync(path.join(dir, "song.yaml"), trackerSongToScore(ALIGNED, { title: "Cli", instruments: INSTRUMENTS }).yaml);
    const run = async (...args) => {
      const err = [];
      const code = await runCli(args, { cwd: dir, out: () => {}, err: (t) => err.push(t), outBytes: () => {} });
      return { code, err: err.join("") };
    };
    const bad = await run("convert", "song.yaml", "--to", "midi", "--max-version", "2.0");
    assert.equal(bad.code, 2);
    assert.match(bad.err, /--max-version must be 1.3 or 1.4 or 1.5 or 1.6/);
    assert.equal((await run("convert", "song.yaml", "--to", "midi", "--max-version", "1.5")).code, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("timeline loop_to counts the repeats of the entries before the loop point", () => {
  const out = trackerSongToScore(LOOP_AFTER_REPEAT, { title: "Loop", instruments: INSTRUMENTS });
  assert.match(out.yaml, /^loop_to: 4$/m);
});

test("tempo changes: entry and first-row tempos become section tempos; later rows and per-voice lists lose them", () => {
  const out = trackerSongToScore(TEMPO_CHANGE, { title: "Tempo", instruments: INSTRUMENTS });
  assert.equal(out.layout, "timeline");
  assert.deepEqual(out.losses, []);
  assert.match(out.yaml, /s2: \{bars: 1, tempo: 150, layers: \{v1: "01", v2: "02"\}\}/);
  // A tempo on the first row of a pattern is the same as a tempo of the entry.
  const five = { framesPerRow: [5], rowBeats: 0.25 };
  const firstRow = { ...ALIGNED, patterns: { ...PATTERNS, "01": [{ ...PATTERNS["01"][0], tempo: five }, ...PATTERNS["01"].slice(1)] } };
  const rowSong = trackerSongToScore(firstRow, { title: "Row", instruments: INSTRUMENTS });
  assert.equal(rowSong.layout, "tracks", "only voice 1 plays pattern 01, so the voices no longer share their tempos");
  assert.deepEqual(rowSong.losses.map((l) => [l.kind, l.field]), [["value", "voices[0].order[1].tempo"]]);
  // A tempo on a later row has no exact form; the loop target that is reached with another tempo is reported too.
  const lateRow = { ...ALIGNED, patterns: { ...PATTERNS, "02": [...PATTERNS["02"].slice(0, 8), { ...PATTERNS["02"][8], tempo: five }, ...PATTERNS["02"].slice(9)] } };
  const late = trackerSongToScore({ ...lateRow, voices: [{ ...ALIGNED.voices[1], loopTo: 0 }] }, { title: "Late", instruments: INSTRUMENTS });
  assert.deepEqual(late.losses.map((l) => [l.kind, l.field]), [["value", "patterns.02[8].tempo"], ["value", "loop_to.tempo"]]);
  assert.throws(() => trackerSongToScore({ ...ALIGNED, voices: [{ ...ALIGNED.voices[0], order: [entry("00"), { ...entry("01"), tempo: { framesPerRow: [6], rowBeats: 0.5 } }] }] }, { title: "Bad", validate: false }), /row length changes from 0.25 to 0.5/);
  assert.throws(() => trackerSongToScore({ ...ALIGNED, voices: [{ ...ALIGNED.voices[0], order: [{ ...entry("01"), tempo: { framesPerRow: [300], rowBeats: 0.25 } }], loopTo: 0 }] }, { title: "Bad", validate: false }), /1 to 255 frames per row/);
  // Below 1.6 a flattened song keeps one tempo, and a section tempo with a frame grid becomes the nearest BPM.
  const flat = trackerSongToScore({ ...NON_ALIGNED, voices: [{ ...NON_ALIGNED.voices[0], order: NON_ALIGNED.voices[0].order.map((e, i) => (i === 1 ? { ...e, tempo: five } : e)) }, NON_ALIGNED.voices[1]] }, { title: "Flat", instruments: INSTRUMENTS, maxVersion: "1.5" });
  assert.deepEqual(flat.losses.map((l) => l.field), ["voices[0].order[1].tempo", "tracks"]);
  const grid = { ...TEMPO_CHANGE, voices: TEMPO_CHANGE.voices.map((v) => ({ ...v, order: v.order.map((e) => (e.tempo ? { ...e, tempo: { framesPerRow: [6, 5], rowBeats: 0.25 } } : e)) })) };
  assert.deepEqual(trackerSongToScore(grid, { title: "Grid", instruments: INSTRUMENTS, maxVersion: "1.5" }).losses.map((l) => l.field), ["voices[0].order[1].tempo"]);
  assert.match(trackerSongToScore(grid, { title: "Grid", instruments: INSTRUMENTS }).yaml, /tempo: \{frames: \[6, 5\]\}, layers/);
});

test("multispeed songs declare speed, and each voice writes its patterns with its own row length", () => {
  const out = trackerSongToScore({ ...ALIGNED, speed: 2 }, { title: "Fast", instruments: INSTRUMENTS });
  assert.match(out.yaml, /^speed: 2$/m);
  assert.match(trackerSongToScore({ ...NON_ALIGNED, speed: 2 }, { title: "Fast", instruments: INSTRUMENTS, maxVersion: "1.5" }).yaml, /^speed: 2$/m);
  assert.throws(() => trackerSongToScore({ ...ALIGNED, speed: 9 }, { title: "Bad", validate: false }), /speed 9/);
  const eighths = { framesPerRow: [3], rowBeats: 0.125 };
  const own = trackerSongToScore({ ...NON_ALIGNED, voices: [NON_ALIGNED.voices[0], { ...NON_ALIGNED.voices[1], tempo: eighths }] }, { title: "Rows", instruments: INSTRUMENTS });
  const voice2 = own.yaml.slice(own.yaml.indexOf("id: 2"));
  assert.match(voice2, /"02":\n\s+length: 0.125\n/);
  assert.match(own.yaml.slice(0, own.yaml.indexOf("id: 2")), /"00":\n\s+length: 0.25\n/);
  assert.match(own.yaml, /v2: \{play: 02 03\+12\*3, loop_to: 2, tempo: 125\}/);
});

test("set changes are written once per pattern, their losses carry the pattern and row, and table jumps map to written steps", () => {
  const pw = { steps: [{ set: 100, calls: 600 }, { add: 5, calls: 4 }], reset: true, sharedName: "pw" };
  const own = { steps: [{ set: 200, calls: 600 }, { add: -5, calls: 4 }], reset: true };
  const instruments = { lead: { ...LEAD, pulse: pw }, bass: { ...BASS, pulse: own } };
  const tie = (set) => ({ kind: "tie", set: { call: 0, ...set } });
  // Pattern 04 is played by both voices: its loss must appear once.
  const p04 = rows([note(60), tie({ volume: 20 }), tie({ table: { kind: "pulse", table: "pw", step: 1 } }), tie({ table: { kind: "pulse", table: "bass", step: 1 } }), tie({ table: { kind: "pulse", table: "lead", step: 1 } })]);
  const song = { ...ALIGNED, patterns: { ...PATTERNS, "04": p04 }, voices: ALIGNED.voices.map((v) => ({ ...v, order: v.order.map((e) => ({ ...e, pattern: "04" })) })) };
  const out = trackerSongToScore(song, { title: "Sets", instruments });
  assert.deepEqual(out.losses.map((l) => [l.kind, l.field]), [["value", "patterns.04[1].set.volume"]]);
  // A 600-call step is written as three steps, so source step 1 is written step 3, in the named and in the own table.
  assert.match(out.yaml, /\{note: "~", set: \{pulsetable: \{use: pw, step: 3\}\}\}, \{note: "~", set: \{pulsetable: \{use: bass, step: 3\}\}\}, \{note: "~", set: \{pulsetable: \{use: lead, step: 3\}\}\}/);
  const unknown = noteChangeToSet({ call: 0, table: { kind: "pulse", table: "pw", step: 4 } }, { maxVersion: "1.6", stepIndex: () => [0, 3] });
  assert.deepEqual([unknown.set, unknown.losses.map((l) => l.field)], [undefined, ["set.pulsetable.step", "set"]]);
});
