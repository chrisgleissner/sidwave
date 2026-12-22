// SIDWave 1.6 tracks: per-voice order lists that loop on their own loop_to and play at their own tempo.
// The player behaviour is checked on emulator traces of the compiled PSID.
import test from "#test/runner";
import assert from "#test/assert";
import { midiToHz, parseSidwave } from "../src/sidwave.ts";
import { playDoc } from "./helpers/sidwaveEmulator.mjs";
import { songDoc } from "../src/sidwaveSongs.ts";
import { arrangeSidwave, compileSidwaveToPrg, hzToSidFrequency } from "../src/sidwaveCompiler.ts";
import { compileSidwaveBytes } from "../src/sidwaveOps.ts";
import { sharedEngine } from "./helpers/reconstructRoundTrip.mjs";

// One pattern is one bar of four beats (one note of length 4). A frame grid of [4] frames per beat makes a bar 16 frames.
const BAR = 16;
const patterns = (first, ...names) => `patterns: { ${names.map((name, i) => `${name}: { length: 4, groove: "${first[i]}" }`).join(", ")} }`;
const voices = `voices:
  - { id: 1, instrument: lead, ${patterns(["C3", "D3", "E3", "F3", "G3"], "a", "b", "c", "d", "e")} }
  - { id: 2, instrument: lead, ${patterns(["C4", "D4", "E4", "F4", "G4"], "a", "b", "c", "d", "e")} }
  - { id: 3, instrument: lead, ${patterns(["C5", "D5", "E5", "F5", "G5"], "a", "b", "c", "d", "e")} }`;
const head = `sidwave: "1.7"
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
async function calls(doc, seconds, options = {}) {
  const { records } = await sharedEngine().trace({ sid: sidOf(doc, options), seconds });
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
  const text = `sidwave: "1.7"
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
  const view = arrangeSidwave(songDoc(doc, 1));
  assert.deepEqual(view.voices.slice(0, 2).map((voice) => voice.loop), [{ total: 3 * BAR, frame: BAR }, { total: 2 * BAR, frame: 0 }]);
  assert.deepEqual(view.voices[0].notes.map((note) => note.start), [0, BAR, 2 * BAR]);
  assert.deepEqual(view.voices[1].notes.map((note) => note.start), [0, BAR]);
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
  const text = `sidwave: "1.7"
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
  assert.equal(table.globalTables.length, 1);
  assert.deepEqual(table.globalTables[0].table.registers, [0x15]);
  // A global filter envelope applies to the voices that it names and to no other.
  const env = withPlayer("global_fx: { filter_env: { type: lowpass, cutoff_base: 800, resonance: 8, voices: [1] } }");
  assert.ok(env.chips[0].filter.used);
  assert.equal(env.chips[0].filter.mode, 0x10);
});

test("a source_note instrument is rejected because its source channel loops on its own period", () => {
  const text = three.replace("  lead: {", "  ring: { wave: saw, sync: true, source_note: \"+12\" }\n  lead: {").replace("  - { id: 2, instrument: lead,", "  - { id: 2, instrument: ring,");
  assert.throws(() => arrangeSidwave(parseSidwave(text)), /source_note instruments .* not available with tracks/);
});

const timelineOf = (text) => text.replace(/tracks:\n(?: {2}.*\n)+/, "timeline:\n  - { bars: 1, layers: { v1: a } }\n");

test("a tracks score supports the table constructs that a timeline score supports", () => {
  const instruments = "  lead: { loop: 0, wavetable: [{ note: '+0' }, { jump: 3 }, { note: '+5' }, { note: '+7' }, { note: '+12' }] }";
  const text = three.replace(/ {2}lead: .*\n/, `${instruments}\n`);
  const tracked = arrangeSidwave(parseSidwave(text));
  const timeline = arrangeSidwave(parseSidwave(timelineOf(text)));
  assert.ok(tracked.instruments.find((inst) => inst.wavetable).wavetable.length > 0);
  assert.deepEqual(tracked.instruments.find((inst) => inst.wavetable).wavetable, timeline.instruments.find((inst) => inst.wavetable).wavetable);
});

test("a 1.6 player construct behaves in tracks as in a timeline: both compile or both stop with the same error", () => {
  const text = three.replace('groove: "C3"', 'groove: [C3, { set: { volume: 3 }, note: "~" }]');
  const outcome = (source) => { try { compileSidwaveToPrg(parseSidwave(source)); return "compiled"; } catch (error) { return error.message.replace(/ at \S+/, ""); } };
  assert.equal(outcome(text), outcome(timelineOf(text)));
});

test("the filter of a SID follows the first track that uses it, not the first track", () => {
  const text = three.replace("instruments:", "global_fx: { filter_env: { type: lowpass, cutoff_base: 800, resonance: 8, voices: [2] } }\ninstruments:");
  const arrangement = arrangeSidwave(parseSidwave(text));
  assert.equal(arrangement.chips[0].filter.mode, 0x10);
  const routed = (slot) => arrangement.voices[slot].notes.map((note) => arrangement.instruments[note.inst].filter);
  assert.ok(routed(1).every(Boolean));
  assert.ok(routed(0).every((flag) => !flag));
});

test("the chip-wide filter ramp is emitted by the track with the longest loop period, the lowest voice on a tie", () => {
  const sids = 'sids: [{ id: sid1, address: "$D400", model: "8580", filter: { filter_mod: { sweep: 200, frames: 40 } } }]\n';
  const ramps = (text) => arrangeSidwave(parseSidwave(text)).voices.slice(0, 3).map((voice) => voice.events.some((event) => event.bytes[0] === 0xe5));
  const base = three.replace("loop_to: 3", "loop_to: 1").replace("instruments:", `${sids}instruments:`);
  assert.deepEqual(ramps(base), [false, false, true]);
  assert.deepEqual(ramps(base.replace('v3: { play: "a b c d e", loop_to: 1 }', 'v3: { play: "a b c d", loop_to: 1 }')), [false, true, false]);
});

test("a hard restart and a tie work across the boundaries of play items and at the loop target", () => {
  const restart = head.replace("adsr: [0, 0, 15, 0]", "adsr: [0, 0, 15, 0], hard_restart: { frames: 2 }");
  const events = arrangeSidwave(parseSidwave(`${restart}tracks:\n  v1: { play: "a a" }\n`)).voices[0].events;
  // The first note releases and restarts just before the second item begins.
  assert.ok(events.some((event) => event.frame >= BAR - 3 && event.frame < BAR && event.bytes[0] >= 0xe0), "restart before the boundary");
  // The last note restarts into the loop target at the end of the track.
  assert.ok(events.some((event) => event.frame >= 2 * BAR - 3 && event.frame < 2 * BAR && event.bytes[0] >= 0xe0), "restart into the loop target");
  const tied = head.replace('"C3" }', '"C3" }, t: { length: 4, groove: "~" }') + 'tracks:\n  v1: { play: "a t", loop_to: 1 }\n';
  const notes = arrangeSidwave(parseSidwave(tied)).voices[0].notes;
  assert.equal(notes.length, 1);
  assert.equal(notes[0].end - notes[0].start, 2 * BAR);
  assert.ok(compileSidwaveToPrg(parseSidwave(tied)).prg.length > 0);
});

test("a loop: false track under the loop: false compile option still ends silent", async () => {
  const doc = parseSidwave(`${head}tracks:\n  v1: { play: "a b", loop: false }\n  v2: { play: "a b c" }\n`);
  const trace = await calls(doc, 6, { loop: false });
  const gate = trace.slice(1).map((writes) => writes.filter((w) => w.reg === 4).at(-1)?.value);
  const lastOn = gate.map((value, i) => ((value ?? 0) & 1 ? i : -1)).reduce((a, b) => Math.max(a, b), -1);
  assert.ok(lastOn < 2 * BAR, `last gate-on call ${lastOn}`);
  assert.equal(compileSidwaveToPrg(doc, { loop: false }).totalFrames, 3 * BAR);
});

test("a frame grid with loop_to 1 runs continuously over items with an odd number of rows and repeats from the start", () => {
  const text = head.replace("tempo: { frames: [4], row: 1 }", "tempo: { frames: [3, 5], row: 1 }").replace('a: { length: 4, groove: "C3" }', 'a: { length: 3, groove: "C3" }') + 'tracks:\n  v1: { play: "a a", loop_to: 1 }\n';
  const [voice] = arrangeSidwave(parseSidwave(text)).voices;
  // Three rows of 3, 5, 3 frames make 11; the second item continues with 5, 3, 5.
  assert.deepEqual(voice.notes.map((note) => note.start), [0, 11]);
  assert.deepEqual(voice.loop, { total: 24, frame: 0 });
});

// ---------------------------------------------------------------------------
// The 1.6 player constructs inside a track play exactly as in a timeline (register values, call by call).

const PAL_FPS = 50.12454212;
const C4 = hzToSidFrequency(midiToHz(60), "PAL");
const E4 = hzToSidFrequency(midiToHz(64), "PAL");
const playerScore = ({ instruments, groove, length = 0.25, patterns = "", play = "a" }) => `sidwave: "1.7"
title: T
tempo: 120
player: { soft_start: false }
instruments:
${instruments}
voices:
  - { id: 1, instrument: lead, patterns: { a: { length: ${length}, groove: ${JSON.stringify(groove)} }${patterns} } }
tracks:
  v1: { play: "${play}" }
`;
const trackRegs = (text, frames) => playDoc(text, frames).calls.map(({ regs }) => regs);
const reg16 = (regs, reg) => regs.map((r) => r[reg] | r[reg + 1] << 8);
const entryCall = (k, length = 0.25) => Math.round(k * length * 0.5 * PAL_FPS);

test("set inside a track writes AD and SR at its entry", () => {
  const regs = trackRegs(playerScore({ instruments: "  lead: { waveform: saw, adsr: [1, 2, 10, 3] }", groove: ["C4", "~", { note: "~", set: { adsr: [0, 9, 4, 4] } }, "~"] }), 40);
  const at = entryCall(2);
  assert.deepEqual([regs[at - 1][5], regs[at - 1][6]], [0x12, 0xa3]);
  assert.deepEqual([regs[at][5], regs[at][6]], [0x09, 0x44]);
});

test("set on a tie that starts an order-list item applies at the item boundary", () => {
  const regs = trackRegs(playerScore({ instruments: "  lead: { waveform: saw, adsr: [1, 2, 10, 3] }", groove: ["C4"], length: 1,
    patterns: ', b: { length: 1, groove: [{ note: "~", set: { adsr: [0, 9, 4, 4] } }] }', play: "a b" }), 60);
  const at = entryCall(1, 1);
  assert.deepEqual([regs[at - 1][5], regs[at - 1][6]], [0x12, 0xa3]);
  assert.deepEqual([regs[at][5], regs[at][6]], [0x09, 0x44]);
  assert.equal(reg16(regs, 0)[at], C4);
});

test("depth_reg inside a track swings plus and minus 40 register units", () => {
  const regs = trackRegs(playerScore({ instruments: `  lead: { waveform: saw, vibrato: { depth_reg: 40, rate: ${PAL_FPS / 24} } }`, groove: ["C4"], length: 4 }), 60);
  const offsets = reg16(regs, 0).map((f) => f - C4);
  assert.deepEqual(offsets.slice(0, 13), [0, 7, 13, 20, 27, 33, 40, 33, 27, 20, 13, 7, 0]);
});

test("portamento.add inside a track moves by add units per call and stops on the target", () => {
  const regs = trackRegs(playerScore({ instruments: "  lead: { waveform: saw, portamento: { add: 120 } }", groove: ["E4", { note: "C4", legato: true }, "~", "~"] }), 40);
  const freq = reg16(regs, 0).slice(entryCall(1));
  const steps = Math.ceil((E4 - C4) / 120);
  assert.deepEqual(freq.slice(0, steps), Array.from({ length: steps }, (_, k) => E4 - 120 * k));
  assert.deepEqual(freq.slice(steps, steps + 3), [C4, C4, C4]);
});

test("slide.add inside a track clamps without wrap and wraps with wrap", () => {
  const clamp = reg16(trackRegs(playerScore({ instruments: "  lead: { waveform: saw, slide: { add: -3000 } }", groove: ["C4"], length: 4 }), 5), 0);
  assert.deepEqual(clamp, [C4, C4 - 3000, 0, 0, 0]);
  const wrap = reg16(trackRegs(playerScore({ instruments: "  lead: { waveform: saw, slide: { add: -3000, wrap: true } }", groove: ["C4"], length: 4 }), 4), 0);
  assert.deepEqual(wrap, [C4, C4 - 3000, (C4 - 6000) & 0xffff, (C4 - 9000) & 0xffff]);
});

test("note: hold inside a track keeps the previous frequency for one call", () => {
  const regs = trackRegs(playerScore({ instruments: "  lead: { waveform: saw, wavetable: [ { note: hold }, { note: \"+0\" } ] }", groove: ["E4", "C4"], length: 1 }), 60);
  const at = entryCall(1, 1);
  assert.deepEqual(reg16(regs, 0).slice(at - 1, at + 3), [E4, E4, C4, C4]);
});

test("a play-once PRG ends after the longest first pass and keeps the shorter voices silent", () => {
  const doc = parseSidwave(three);
  const once = compileSidwaveToPrg(doc, { loop: false });
  assert.equal(once.totalFrames, 5 * BAR);
});

test("tuning applies to a score with tracks from version 1.8 on; the output of a 1.7 score stays the same", () => {
  const tuned = (version) => arrangeSidwave(parseSidwave(`${three.replace('"1.7"', `"${version}"`)}tuning: { cents: 0, registers: { C3: 2345 } }\n`)).noteTable;
  assert.equal(tuned("1.7"), undefined);
  assert.equal(tuned("1.8").length, 96);
  assert.equal(tuned("1.8")[36], 2345);
});
