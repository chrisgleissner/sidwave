// SIDWave 1.6 player: `set` on a tie (the SET opcode), the register-unit vibrato `depth_reg`, `portamento: { add }`,
// `slide: { add, wrap }` and the wavetable step `note: hold`. Each feature is checked on the emulator against the
// expected register sequence, call by call.
import test from "#test/runner";
import assert from "#test/assert";
import { midiToHz, parseSidwave } from "../src/sidwave.ts";
import { arrangeSidwave, compileSidwaveToPrg, estimateSidwaveCycles, hzToSidFrequency } from "../src/sidwaveCompiler.ts";
// A namespace import, so that the file loads against sources without these exports and its tests fail by assertion.
import * as player from "../src/sidwave16/player.ts";
import { playDoc } from "./helpers/sidwaveEmulator.mjs";

const { addPlayerFeatureCode, addSetCommand, playerFeatureUse, playerFeatureVariables, preparePlayerFeatures, registerVibrato, SET_BIT = {}, SET_FILTER_BIT = {}, SET_OPCODE, setCycles } = player;

const PAL_FPS = 50.12454212;
const C4 = hzToSidFrequency(midiToHz(60), "PAL");
const E4 = hzToSidFrequency(midiToHz(64), "PAL");

const score = ({ instruments, groove, length = 0.25, extra = "", bars = 1, patterns = "", layers = "a" }) => `sidwave: "1.6"
title: T
tempo: 120
player: { soft_start: false }
${extra}
instruments:
${instruments}
voices:
  - { id: 1, instrument: lead, patterns: { a: { length: ${length}, groove: ${JSON.stringify(groove)} }${patterns} } }
timeline:
  - { bars: ${bars}, layers: { v1: "${layers}" } }
`;

/** Plays a score for `frames` calls and returns per call the register file after the call. */
const play = (text, frames = 40) => playDoc(text, frames).calls.map(({ regs }) => regs);
const reg16 = (regs, reg) => regs.map((r) => r[reg] | r[reg + 1] << 8);
/** The play call at which entry k starts (120 BPM, entries of `length` beats). */
const entryCall = (k, length = 0.25) => Math.round(k * length * 0.5 * PAL_FPS);
const prgLength = (text) => compileSidwaveToPrg(parseSidwave(text)).prg.length;

// ---------------------------------------------------------------------------
// set

test("every player construct compiles", () => {
  for (const [instrument, groove] of [
    ["{ waveform: saw }", ["C4", { note: "~", set: { adsr: [1, 1, 1, 1] } }]],
    ["{ waveform: saw, vibrato: { depth_reg: 10, rate: 5 } }", ["C4"]],
    ["{ waveform: saw, portamento: { add: 100 } }", ["C4", { note: "E4", legato: true }]],
    ["{ waveform: saw, slide: { add: 3 } }", ["C4"]],
    ["{ waveform: saw, wavetable: [ { note: hold } ] }", ["C4"]],
  ]) {
    assert.doesNotThrow(() => compileSidwaveToPrg(parseSidwave(score({ instruments: `  lead: ${instrument}`, groove }))), instrument);
  }
});

test("set.adsr writes AD and SR at the call of its entry without a gate change", () => {
  const regs = play(score({ instruments: "  lead: { waveform: saw, adsr: [1, 2, 10, 3] }", groove: ["C4", "~", { note: "~", set: { adsr: [0, 9, 4, 4] } }, "~"] }));
  const at = entryCall(2);
  assert.deepEqual([regs[at - 1][5], regs[at - 1][6]], [0x12, 0xa3]);
  assert.deepEqual([regs[at][5], regs[at][6]], [0x09, 0x44]);
  assert.deepEqual(regs.slice(0, entryCall(4) - 3).map((r) => r[4]).filter((ctrl) => ctrl !== 0x21), []);
});

test("set.pulsetable jumps to the referenced step; the table continues from there", () => {
  const regs = play(score({
    extra: "tables:\n  pulsetable:\n    sweep: { steps: [ { set: 100 }, { set: 2000 }, { add: 10, frames: 20 } ] }",
    instruments: "  lead: { waveform: pulse, pulsetable: [ { set: 1000 } ] }",
    groove: ["C4", { note: "~", set: { pulsetable: { use: "sweep", step: 1 } } }, "~", "~"],
  }));
  const at = entryCall(1);
  const pw = reg16(regs, 2);
  assert.equal(pw[at - 1], 1000);
  assert.deepEqual(pw.slice(at, at + 4), [2000, 2010, 2020, 2030]);
});

test("set.vibrato: false stops the vibrato at its entry; set.vibrato with depth_reg starts one", () => {
  const regs = play(score({ instruments: "  lead: { waveform: saw, vibrato: { depth: 0.5, rate: 6 } }",
    groove: ["C4", "~", { note: "~", set: { vibrato: false } }, "~", { note: "~", set: { vibrato: { depth_reg: 30, rate: PAL_FPS / 12 } } }, "~"] }));
  const freq = reg16(regs, 0);
  assert.ok(freq.slice(1, entryCall(2)).some((f) => f !== C4));
  assert.deepEqual([...new Set(freq.slice(entryCall(2), entryCall(4)))], [C4]);
  // q = 3 calls: the offsets 0, 10, 20, 30, 20, 10, 0, -10, ... from the set call on.
  assert.deepEqual(freq.slice(entryCall(4), entryCall(4) + 8).map((f) => f - C4), [0, 10, 20, 30, 20, 10, 0, -10]);
});

test("set.wave, ring, sync and test hold until a wavetable step that sets wave; pitch steps keep them; gate: false holds", () => {
  const regs = play(score({ instruments: "  lead: { waveform: saw, wavetable: [ { wave: saw, frames: 10 }, { note: \"+12\", frames: 10 }, { wave: pulse } ] }",
    groove: ["C4", { note: "~", set: { wave: "tri", ring: true, sync: true, test: false } }, "~", { note: "~", set: { gate: false } }], length: 0.5 }), 60);
  const at = entryCall(1, 0.5);
  assert.equal(regs[at - 1][4], 0x21);
  assert.deepEqual(regs.slice(at, 20).map((r) => r[4]).filter((ctrl) => ctrl !== 0x17), []);
  assert.equal(regs[20][4], 0x41);
  const off = entryCall(3, 0.5);
  assert.deepEqual([regs[off - 1][4], regs[off][4], regs[off + 5][4]], [0x41, 0x40, 0x40]);
});

test("set.pulse_width, set.volume and set.slide write the width, the chip volume and a running slide", () => {
  const regs = play(score({ instruments: "  lead: { waveform: pulse, pulse_width: 0.5 }",
    groove: ["C4", { note: "~", set: { pulse_width: 300, volume: 6, slide: { add: 50 } } }, "~", { note: "~", set: { slide: false } }] }));
  const at = entryCall(1);
  assert.equal(reg16(regs, 2)[at], 300);
  assert.equal(regs[at][0x18] & 15, 6);
  const freq = reg16(regs, 0);
  assert.deepEqual(freq.slice(at, at + 3).map((f) => f - C4), [0, 50, 100]);
  const stop = entryCall(3);
  assert.equal(freq[stop + 4], freq[stop]);
  assert.equal(freq[stop] - C4, 50 * (stop - at));
});

test("filter fields without a filter table keep the SID's cutoff and type; only the named field changes", () => {
  const regs = play(score({ extra: "global_fx: { filter_env: { cutoff_base: 700, type: bandpass, resonance: 3 } }", instruments: "  lead: { waveform: saw, adsr: [0, 0, 15, 0] }",
    groove: ["C4", { note: "~", set: { resonance: 12 } }, "~", "~"] }));
  const at = entryCall(1);
  const state = (r) => [r[0x15] & 7, r[0x16], r[0x18] & 0x70];
  assert.deepEqual(state(regs[at]), state(regs[at - 1]));
  assert.deepEqual(state(regs[at + 3]), state(regs[at - 1]));
  assert.deepEqual([regs[at - 1][0x17] >> 4, regs[at][0x17] >> 4], [3, 12]);
});

test("set.adsr or set.gate on an entry inside the note's release is a compile error naming the entry", () => {
  const text = score({ instruments: "  lead: { waveform: saw }", length: 0.0625,
    groove: ["C4", "~", "~", { note: "~", set: { gate: false } }, "D4", "~", "~", "~"] });
  assert.throws(() => compileSidwaveToPrg(parseSidwave(text)), /groove\[3\].*set\.adsr and set\.gate need a sounding call: the entry starts on call 5, where the note's hard restart \(call 4\)/);
  assert.doesNotThrow(() => compileSidwaveToPrg(parseSidwave(text.replace('"gate":false', '"pulse_width":100'))));
});

test("hold with a raw-pitch step, a custom hard restart and a set.wave override assembles and plays", () => {
  const regs = play(score({ instruments: "  lead: { waveform: saw, hard_restart: { frames: 2, adsr: [0, 0, 0, 0], test: true }, wavetable: [ { note: hold }, { reg: 4000 }, { note: \"+0\" } ] }",
    groove: ["C4", { note: "~", set: { wave: "pulse" } }, "E4", "~"] }));
  const freq = reg16(regs, 0);
  assert.deepEqual(freq.slice(0, 3), [0, 4000, C4]);
  assert.equal(regs[entryCall(1)][4] & 0xf0, 0x40);
  assert.deepEqual(freq.slice(entryCall(2), entryCall(2) + 2), [C4, 4000]);
});

test("set.wavetable and set.filtertable start the referenced tables at the named step", () => {
  const regs = play(score({
    extra: "tables:\n  wavetable:\n    tail: { steps: [ { wave: noise }, { wave: tri, note: \"+12\" } ] }\n  filtertable:\n    open: { steps: [ { cutoff: 160, frames: 2 }, { cutoff: 1600, resonance: 5, type: highpass } ] }",
    instruments: "  lead: { waveform: saw, adsr: [0, 0, 15, 0] }",
    groove: ["C4", { note: "~", set: { wavetable: { use: "tail", step: 1 }, filtertable: { use: "open", step: 1 } } }, "~", "~"] }));
  const at = entryCall(1);
  assert.equal(regs[at - 1][4], 0x21);
  assert.equal(regs[at][4], 0x11);
  assert.equal(reg16(regs, 0)[at], hzToSidFrequency(midiToHz(72), "PAL"));
  assert.deepEqual([regs[at][0x16], regs[at][0x17] >> 4, regs[at][0x18] & 0x70], [200, 5, 0x40]);
});

test("filter fields write a running filter table's state, which the table continues; without a table they hold", () => {
  const running = play(score({ instruments: "  lead: { waveform: saw, adsr: [0, 0, 15, 0], filtertable: [ { cutoff: 400, resonance: 4, type: lowpass }, { add: 8, frames: 60 } ] }",
    groove: ["C4", { note: "~", set: { cutoff: 1200, resonance: 9, type: "bandpass" } }, "~", "~"] }));
  const at = entryCall(1);
  const cutoff = (r) => r[0x15] & 7 | r[0x16] << 3;
  assert.equal(cutoff(running[at - 1]), 400 + 8 * (at - 1));
  assert.deepEqual([cutoff(running[at]), cutoff(running[at + 1])], [1208, 1216]);
  assert.deepEqual([running[at][0x17] >> 4, running[at][0x18] & 0x70], [9, 0x20]);
  const held = play(score({ instruments: "  lead: { waveform: saw, adsr: [0, 0, 15, 0] }",
    groove: ["C4", { note: "~", set: { cutoff: 800, resonance: 7, type: "highpass", route: [1], voice3_off: true } }, "~", "~"] }));
  assert.deepEqual([cutoff(held[at]), held[at][0x17], held[at][0x18]], [800, 0x71, 0xcf]);
  assert.deepEqual([cutoff(held[at + 5]), held[at + 5][0x17]], [800, 0x71]);
});

test("set on a legato note applies after the pitch change; portamento.add there glides at a fixed rate", () => {
  const regs = play(score({ instruments: "  lead: { waveform: saw }",
    groove: ["C4", { note: "E4", legato: true, set: { adsr: [0, 0, 15, 0], portamento: { add: 300 } } }, "~", "~"] }));
  const at = entryCall(1);
  const freq = reg16(regs, 0).slice(at);
  assert.equal(regs[at][6], 0xf0);
  const steps = Math.ceil((E4 - C4) / 300);
  assert.deepEqual(freq.slice(0, steps + 2), [...Array.from({ length: steps }, (_, k) => E4 - Math.max(0, (E4 - C4) - 300 * k)), E4, E4]);
});

test("the SET encoding: mask bits in handling order, the instrument byte first and the filter mask last", () => {
  const doc = parseSidwave(score({ instruments: "  lead: { waveform: saw, filtertable: [ { cutoff: 400 } ] }",
    groove: ["C4", { note: "~", set: { adsr: [1, 2, 3, 4], wave: "pulse", pulse_width: 513, vibrato: { depth: 0.2, rate: 5 }, cutoff: 1000, resonance: 3, type: "lowpass" } }, "~", "~"] }));
  const events = arrangeSidwave(doc).voices[0].events.filter((event) => event.bytes[0] === SET_OPCODE);
  assert.equal(events.length, 4); // the one-beat pattern plays four times in the bar
  const [op, mask, inst, ...rest] = events[0].bytes;
  assert.equal(op, 0xee);
  assert.equal(mask, SET_BIT.inst | SET_BIT.adsr | SET_BIT.ctrl | SET_BIT.pw | SET_BIT.vibrato | SET_BIT.filter);
  assert.ok(inst > 0);
  assert.deepEqual(rest, [0x12, 0x34, 0x0f, 0x40, 1, 2, SET_FILTER_BIT.cutoff | SET_FILTER_BIT.resonance | SET_FILTER_BIT.type, 1000 & 255, 1000 >> 8, 0x30, 0x10]);
  assert.equal(setCycles([op, 0]), 200);
  assert.ok(setCycles(events[0].bytes) > setCycles([op, SET_BIT.adsr]));
});

// ---------------------------------------------------------------------------
// Register-unit modulation and note: hold

test("depth_reg: 40 at rate fps/24 swings plus and minus 40 units in 6-call quarters", () => {
  const regs = play(score({ instruments: `  lead: { waveform: saw, vibrato: { depth_reg: 40, rate: ${PAL_FPS / 24} } }`, groove: ["C4"], length: 4 }), 60);
  const offsets = reg16(regs, 0).map((f) => f - C4);
  assert.deepEqual(offsets.slice(0, 13), [0, 7, 13, 20, 27, 33, 40, 33, 27, 20, 13, 7, 0]);
  assert.deepEqual([offsets[6], offsets[18], offsets[30], offsets[42], offsets[54]], [40, -40, 40, -40, 40]);
  assert.equal(Math.max(...offsets), 40);
  assert.equal(Math.min(...offsets), -40);
  assert.deepEqual(registerVibrato(40, PAL_FPS / 24, PAL_FPS, "$"), { vibRegDepth: 40, vibRegQuarter: 6, vibRegStep: 1707 });
});

test("depth_reg waits for the delay and clamps at the ends of the frequency range", () => {
  const regs = play(score({ instruments: `  lead: { waveform: saw, vibrato: { depth_reg: 4000, rate: ${PAL_FPS / 8}, delay: 3 } }`, groove: ["C0"], length: 4 }), 12);
  const freq = reg16(regs, 0);
  const c0 = hzToSidFrequency(midiToHz(12), "PAL");
  assert.deepEqual(freq.slice(0, 4), [c0, c0, c0, c0]);
  assert.deepEqual(freq.slice(4, 10), [c0 + 2000, c0 + 4000, c0 + 2000, c0, 0, 0]);
});

test("portamento.add moves by add units per call and stops exactly on the target", () => {
  const regs = play(score({ instruments: "  lead: { waveform: saw, portamento: { add: 120 } }", groove: ["E4", { note: "C4", legato: true }, "~", "~"] }));
  const at = entryCall(1);
  const freq = reg16(regs, 0).slice(at);
  const steps = Math.ceil((E4 - C4) / 120);
  assert.deepEqual(freq.slice(0, steps), Array.from({ length: steps }, (_, k) => C4 + (E4 - C4) - 120 * k));
  assert.deepEqual(freq.slice(steps, steps + 3), [C4, C4, C4]);
  assert.ok(freq.slice(1, steps).every((f, k) => freq[k] - f === 120));
});

test("slide.add adds every call; without wrap the frequency clamps, with wrap it wraps", () => {
  const up = reg16(play(score({ instruments: "  lead: { waveform: saw, slide: { add: 24 } }", groove: ["C4"], length: 4 }), 5), 0);
  assert.deepEqual(up.map((f) => f - C4), [0, 24, 48, 72, 96]);
  const clamp = reg16(play(score({ instruments: "  lead: { waveform: saw, slide: { add: -3000 } }", groove: ["C4"], length: 4 }), 5), 0);
  assert.deepEqual(clamp, [C4, C4 - 3000, 0, 0, 0]);
  const high = reg16(play(score({ instruments: "  lead: { waveform: saw, slide: { add: 32767 } }", groove: ["C4"], length: 4 }), 4), 0);
  assert.deepEqual(high, [C4, C4 + 32767, 0xffff, 0xffff]);
  const wrap = reg16(play(score({ instruments: "  lead: { waveform: saw, slide: { add: -3000, wrap: true } }", groove: ["C4"], length: 4 }), 4), 0);
  assert.deepEqual(wrap, [C4, C4 - 3000, (C4 - 6000) & 0xffff, (C4 - 9000) & 0xffff]);
});

test("note: hold keeps the previous frequency for one call, then the step after it sets the note", () => {
  const regs = play(score({ instruments: "  lead: { waveform: saw, wavetable: [ { note: hold }, { note: \"+0\" } ] }", groove: ["E4", "C4"], length: 1 }), 60);
  const freq = reg16(regs, 0);
  const at = entryCall(1, 1);
  assert.deepEqual(freq.slice(at - 1, at + 3), [E4, E4, C4, C4]);
  assert.equal(freq[0], 0);
});

// ---------------------------------------------------------------------------
// Assembly only when used, compile errors and the seam

test("each piece of 1.6 player code is assembled only when the score uses it", () => {
  const plain = prgLength(score({ instruments: "  lead: { waveform: saw, wavetable: [ { note: \"+0\" } ] }", groove: ["C4", "~"] }));
  for (const [instrument, groove] of [
    ["{ waveform: saw, wavetable: [ { note: \"+0\" } ], vibrato: { depth_reg: 10, rate: 5 } }", ["C4", "~"]],
    ["{ waveform: saw, wavetable: [ { note: \"+0\" } ], slide: { add: 3 } }", ["C4", "~"]],
    ["{ waveform: saw, wavetable: [ { note: hold } ] }", ["C4", "~"]],
    ["{ waveform: saw, wavetable: [ { note: \"+0\" } ] }", ["C4", { note: "~", set: { adsr: [1, 1, 1, 1] } }]],
  ]) {
    assert.ok(prgLength(score({ instruments: `  lead: ${instrument}`, groove })) > plain, instrument);
  }
  const none = playerFeatureUse([], [], false);
  assert.deepEqual(playerFeatureVariables(none), []);
  assert.equal(addPlayerFeatureCode("unchanged", none, { vibrato: false, fade: false }), "unchanged");
  assert.throws(() => addPlayerFeatureCode("no patch point", { ...none, hold: true }, { vibrato: false, fade: false }), /SIDWAVE player code changed/);
  const commands = ["c_gateoff"];
  addSetCommand(commands);
  assert.equal(commands.indexOf("c_set"), 0x0e);
  const doc = parseSidwave(score({ instruments: "  lead: { waveform: saw }", groove: ["C4"] }));
  assert.equal(preparePlayerFeatures(doc), doc);
});

test("set with a vibrato fade, a stopped vibrato and both kinds of vibrato in one score compiles and plays", () => {
  const regs = play(score({ instruments: "  lead: { waveform: saw, vibrato: { depth: 0.4, rate: 6, fade: 10 } }",
    groove: ["C4", { note: "~", set: { vibrato: { depth: 0.2, rate: 4, fade: 5 } } }, { note: "~", set: { vibrato: { depth_reg: 12, rate: 6 } } }, "~"] }));
  assert.ok(reg16(regs, 0).slice(entryCall(2)).some((f) => f !== C4));
  // A semitone vibrato that starts on a tie: the amplitudes are computed from the note at the set call.
  const started = reg16(play(score({ instruments: "  lead: { waveform: saw }",
    groove: ["C4", { note: "~", set: { vibrato: { depth: 1, rate: 6 } } }, "~", "~"] })), 0);
  assert.deepEqual([...new Set(started.slice(0, entryCall(1)))], [C4]);
  const swing = started.slice(entryCall(1), entryCall(4));
  assert.ok(Math.max(...swing) > C4 + 200 && Math.min(...swing) < C4 - 200, `${Math.min(...swing)} ${Math.max(...swing)}`);
});

test("compile errors of set, depth_reg and portamento.add name the entry", () => {
  const compile = (text) => () => compileSidwaveToPrg(parseSidwave(text));
  assert.throws(compile(score({ instruments: "  lead: { waveform: saw }", groove: ["C4", "-"], bars: 2, layers: "a b",
    patterns: ", b: { length: 0.25, groove: [ { note: \"~\", set: { adsr: [1, 1, 1, 1] } }, \"~\", \"~\", \"~\" ] }" })),
  /groove\[0\].*set on a tie after a rest/);
  assert.throws(compile(score({ instruments: "  lead: { waveform: saw }", groove: ["C4", { note: "~", set: { filtertable: { use: "lead", step: 0 }, route: [1] } }, "~", "~"] }).replace("{ waveform: saw }", "{ waveform: saw, filtertable: [ { cutoff: 300 } ] }")),
    /cannot be combined with set\.filtertable/);
  assert.throws(compile(score({ instruments: "  lead: { waveform: saw, vibrato: { depth_reg: 10, rate: 0.2 } }", groove: ["C4"], extra: "speed: 4" })), /quarter period of 251 calls/);
  assert.throws(compile(score({ instruments: "  lead: { waveform: saw, vibrato: { depth_reg: 10, rate: 5, fade: 4 } }", groove: ["C4"] })), /fade is not supported together with depth_reg/);
  assert.throws(compile(score({ instruments: "  lead: { waveform: saw, portamento: { add: 1 } }", groove: ["C2", { note: "C6", legato: true }, "~", "~"] })), /portamento\.add 1 needs \d+ calls/);
});

test("the compiler's cycle estimate bounds every measured call of the 1.6 player features", () => {
  const set = { adsr: [1, 2, 3, 4], wave: "pulse", pulse_width: 300, vibrato: { depth: 0.5, rate: 5 }, wavetable: { use: "lead", step: 0 }, pulsetable: { use: "lead", step: 0 }, cutoff: 900, resonance: 5, volume: 9 };
  const base = "{ waveform: saw, wavetable: [ { note: hold }, { note: \"+0\" } ], filtertable: [ { cutoff: 300 } ], pulsetable: [ { set: 100 } ]";
  for (const [fields, groove] of [
    [", vibrato: { depth_reg: 40, rate: 2.0885 }, slide: { add: 3, wrap: true }", ["C4", "~", "~", "~"]],
    [", portamento: { add: 30 }", ["C4", { note: "E4", legato: true }, "~", "~"]],
    ["", ["C4", { note: "~", set }, "~", "~"]],
    // A control override on a wavetable that changes the waveform on every call.
    ["{ waveform: saw, loop: 0, wavetable: [ { wave: saw }, { wave: tri }, { note: \"+12\" } ] }", ["C4", { note: "~", set: { wave: "pulse", gate: true } }, "~", "~"]],
  ]) {
    const voice = (id) => `  - { id: ${id}, instrument: lead, patterns: { a: { length: 0.25, groove: ${JSON.stringify(groove)} } } }`;
    const text = score({ instruments: `  lead: ${fields.startsWith("{") ? fields : `${base}${fields} }`}`, groove, bars: 2 }).replace(/ {2}- \{ id: 1.*\n/, [1, 2, 3].map(voice).join("\n") + "\n")
      .replace("layers: { v1: \"a\" }", "layers: { v1: a, v2: a, v3: a }");
    const measured = Math.max(...playDoc(text, 120).calls.map((call) => call.cycles));
    assert.ok(estimateSidwaveCycles(parseSidwave(text)) >= measured, fields);
  }
});
