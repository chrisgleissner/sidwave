// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// SIDWave 1.8, several SIDs with `player.steady_writes`: the player without a loop over the SIDs, the interrupt that comes at the
// end of a call, and the recovery of tunes that are called 400 times per second.
import YAML from "yaml";
import test from "#test/runner";
import assert from "#test/assert";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { lateCallShare } from "../src/sidwaveCompiler.js";
import { Cpu6502 } from "../src/sidwaveEmulator.js";
import { flattenVoices } from "../src/sidwave18/flatVoices.js";
import { joinBusyVoices } from "../src/reconstruct/ir.js";
import { playerCalls, reconstructSid, withFewerLateCalls } from "../src/reconstruct/reconstruct.js";
import { sharedEngine } from "./helpers/reconstructRoundTrip.mjs";

const TABLE = { steps: [{ d416: 0x30, d417: 0x81, d418: 0x1c, calls: 3 }, { d416: 0x50, calls: 20 }, { d416_add: 2, calls: 9 }, { d418: 0x2f, calls: 1 }] };
const score = (player, { rate = 100, tables = [], busy = 1, extra = {} } = {}) => ({
  sidwave: "1.8", title: "T", tempo: 125, call_rate: rate, player: { soft_start: false, ...player },
  sids: ["$D400", "$D500"].map((address, i) => ({ id: `s${i + 1}`, address, ...(tables.includes(i) ? { global_table: TABLE } : {}) })),
  instruments: {
    lead: { waveform: "pulse", adsr: [0, 4, 12, 4], pulsetable: { steps: [{ set: 900, calls: 1 }, { add: 24, calls: 40 }, { add: -24, calls: 40 }], loop: 1 },
      wavetable: [{ wave: "noise", note: "C6", calls: 1 }, { wave: "pulse", calls: 5 * busy }, { wave: "pulse", note: "+12", calls: 3 * busy }], loop: 1 },
    bass: { waveform: "saw", adsr: [0, 8, 6, 3] },
    drum: { waveform: "tri", adsr: [0, 5, 0, 0], wavetable: [{ wave: "noise", calls: 2 }, { wave: "tri", note: "-12", calls: 3 }, { wave: "tri", gate: false, note: "-24", calls: 40 }] },
  },
  voices: Array.from({ length: 6 }, (_, i) => ({ id: i + 1, sid: `s${1 + Math.floor(i / 3)}`, channel: 1 + i % 3, instrument: ["lead", "bass", "drum"][i % 3],
    patterns: { a: { length: 1, groove: ["C4 - G4 C5", "C2 G2 C2 -", "C3 C3 - C3"][i % 3] } } })),
  timeline: [{ section: "Main", bars: 2, layers: Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`v${i + 1}`, "a"])) }],
  ...extra,
});

/** The registers of both SIDs after every call, and the mean cycles of a call. */
const play = (document) => {
  const { bytes, summary } = compileSidwaveBytes(parseSidwave(YAML.stringify(document)), { format: "prg", loop: true }), memory = new Uint8Array(65536);
  memory.set(bytes.subarray(2), bytes[0] | bytes[1] << 8);
  memory[1] = 0x37;
  const cpu = new Cpu6502(memory), calls = [];
  cpu.call(summary.initAddress);
  let cycles = 0;
  for (let i = 0; i < summary.totalFrames; i += 1) {
    cycles += cpu.call(summary.playAddress);
    calls.push([0xd400, 0xd500].map((base) => Buffer.from(memory.subarray(base, base + 25)).toString("hex")).join(" "));
  }
  return { calls, mean: cycles / calls.length };
};

for (const [name, options] of Object.entries({ "no table": {}, "a table on one SID": { tables: [0] }, "tables on both SIDs": { tables: [0, 1] } })) {
  test(`two SIDs with steady_writes get the same registers one call later in less time: ${name}`, () => {
    const direct = play(score({}, options)), steady = play(score({ steady_writes: true }, options));
    assert.deepEqual(steady.calls.slice(4), direct.calls.slice(3, -1));
    // With the loop over the SIDs, steady_writes takes about 200 cycles more than the direct writes.
    assert.ok(steady.mean < direct.mean - 150, `${steady.mean} and ${direct.mean} cycles`);
  });
}

test("writes of player.start reach the SID also for the envelope of a voice without an event", () => {
  const start = [[{ reg: "$D405", value: 0x35 }, { reg: "$D416", value: 0x44 }], [{ reg: "$D406", value: 0x57 }]];
  const calls = (steady) => play(score({ ...(steady ? { steady_writes: true } : {}), start })).calls;
  assert.deepEqual(calls(true).slice(1, 8), calls(false).slice(0, 7));
});

test("player code that is not known stays as it is", () => {
  assert.equal(flattenVoices("play:\n  rts\n", 6), "play:\n  rts\n");
});

/** Cycles between the player calls: the player writes the frequency of voice 1 in every call. */
async function distances(document, seconds = 3) {
  const { records, count } = await sharedEngine().trace({ sid: new Uint8Array(compileSidwaveBytes(parseSidwave(YAML.stringify(document)), { format: "sid", loop: true }).bytes), seconds, clock: "PAL" });
  const times = [];
  for (let i = 0; i < count; i += 1) if (records[4 * i] === 0 && records[4 * i + 1] === 0) times.push(records[4 * i + 3]);
  return times.slice(20).map((time, i, list) => i ? time - list[i - 1] : 0).slice(1);
}

test("a call that ends just before the next interrupt does not lose that interrupt", { timeout: 120_000 }, async () => {
  // The longest calls of these rates last about as long as the time between two of them. After a lost interrupt the next call
  // comes exactly two periods after the last one; after a call that takes too long it comes at any time.
  for (const rate of [430, 460]) {
    const period = 985_248 / rate, lost = (await distances(score({ steady_writes: true }, { rate }), 5)).filter((distance) => Math.abs(distance - 2 * period) < 30);
    assert.ok(lost.length <= 2, `${lost.length} lost calls at ${rate} per second`);
  }
});

/** The register trace of six voices that are called 400 times per second. The first voice of each SID holds a pitch for 5 and then for 3 calls. */
function fastTrace(seconds) {
  const PERIOD = 2457, writes = [];
  for (let k = 0; k < seconds * 985_248 / PERIOD; k += 1) for (let sid = 0; sid < 2; sid += 1) {
    const at = 5000 + k * PERIOD + 300 * sid, registers = [];
    const voice = (v, freq, control, width) => registers.push([7 * v + 6, 0xf0], [7 * v + 5, 0], [7 * v + 4, control], [7 * v + 3, width >> 8], [7 * v + 2, width & 255], [7 * v + 1, freq >> 8], [7 * v, freq & 255]);
    voice(0, k % 8 < 5 ? 2806 : 11226, 0x11, 0);
    voice(1, k % 8 < 4 ? 5612 : 7071, 0x21, 0);
    voice(2, [3000, 6000, 4500, 9000, 3600, 7200, 5400, 2700][k % 8], 0x41, 0x400 + k % 1024);
    registers.push([24, 15]);
    registers.forEach(([reg, value], i) => writes.push(sid, reg, value, at + 8 * i));
  }
  return { records: Float64Array.from(writes), count: writes.length / 4, clock: "PAL", originCycle: 0, horizonCycles: Math.round(seconds * 985_248) };
}

test("only the voices that change in most calls change every second call", () => {
  const ir = playerCalls(fastTrace(1)), calmer = joinBusyVoices(ir, 2457);
  const changes = (calls, sid, reg) => calls.filter((call, i) => i && call.sids[sid].regs[reg] !== calls[i - 1].sids[sid].regs[reg]).length / calls.length;
  for (const sid of [0, 1]) {
    assert.deepEqual(calmer.calls.map((call) => call.sids[sid].regs[1]), ir.calls.map((call) => call.sids[sid].regs[1]));
    assert.ok(changes(ir.calls, sid, 14) > 0.9 && changes(calmer.calls, sid, 14) < 0.55, `${changes(ir.calls, sid, 14)} and ${changes(calmer.calls, sid, 14)}`);
  }
  const still = { ...ir, calls: ir.calls.map((call) => ({ ...call, sids: call.sids.map((state) => ({ ...state, regs: Uint8Array.from(state.regs, (value, reg) => (reg > 13 && reg < 21) || reg === 2 || reg === 3 ? 0 : value) })) })) };
  assert.ok(joinBusyVoices(still, 2457) === undefined);
});

test("a tune with a busy and two slower voices per SID is recovered at 400 calls per second for 1 MHz", { timeout: 120_000 }, async () => {
  const sid = Buffer.from(compileSidwaveBytes(parseSidwave(YAML.stringify(score({}))), { format: "sid", loop: true }).bytes);
  const { score: text } = await reconstructSid(new Uint8Array(sid), { engine: { trace: async () => fastTrace(3) }, seconds: 2.9, audible: true });
  const document = YAML.parse(text);
  assert.ok(Math.abs(document.call_rate - 401) < 0.1, `${document.call_rate} calls per second`);
  assert.equal(document.cpu, undefined);
});

test("the share of late calls grows with the call rate", () => {
  const share = (rate) => lateCallShare(parseSidwave(YAML.stringify(score({ steady_writes: true }, { rate }))));
  assert.equal(share(100), 0);
  assert.ok(share(470) > 0.02, `${share(470)}`);
});

test("a score writes directly when more of its calls are in time then", () => {
  // The filter of an instrument keeps the loop over the SIDs, in which steady_writes takes more time.
  const filtered = { instruments: { ...score({}).instruments, bass: { waveform: "saw", adsr: [0, 8, 6, 3], filtertable: { steps: [{ cutoff: 900, resonance: 4, type: "lowpass", calls: 1 }, { add: 3, calls: 200 }] } } } };
  const recovered = (rate) => { const document = score({ steady_writes: true }, { rate, extra: filtered }); return { document, text: YAML.stringify(document) }; };
  const share = ({ text }) => lateCallShare(parseSidwave(text));
  const slow = recovered(100), fast = recovered(280);
  assert.equal(withFewerLateCalls(slow), slow);
  const chosen = withFewerLateCalls(fast);
  assert.equal(chosen.document.player.steady_writes, undefined);
  assert.ok(share(chosen) < share(fast), `${share(chosen)} and ${share(fast)}`);
});

test("steps on several dictionary pages are found again in the calls after their first one", () => {
  // 480 different steps of the bass on both SIDs, each of them three calls long. Two of three steps move the frequency. The
  // notes of the third voice have a hard restart, start with the TEST bit and end after their table. Every table repeats
  // its steps, so that they are stored in a dictionary.
  const bass = (from) => ({ waveform: "pulse", adsr: [0, 8, 6, 3], pulsetable: { steps: [{ set: 700, calls: 1 }, { add: 9, calls: 200 }] },
    wavetable: Array.from({ length: 240 }, (_, i) => ({ wave: i % 2 ? "saw" : "pulse", ...(i % 3 ? { add: from + i * 7 % 80 - 200 } : { reg: 2000 + 37 * (from + i * 7 % 80) }), calls: 3 })) });
  const names = Array.from({ length: 6 }, (_, i) => `b${i}`), base = score({});
  const extra = { instruments: { ...base.instruments, ...Object.fromEntries(names.map((name, i) => [name, bass(80 * i)])), short: { waveform: "saw", adsr: [0, 8, 6, 3], hard_restart: { frames: 1, adsr: [0, 15, 0, 0] }, wavetable: [{ wave: "pulse", test: true, calls: 2 }, { wave: "saw", calls: 3 }] } },
    voices: base.voices.map((voice, i) => i % 3 === 2 ? { ...voice, instrument: "short", patterns: { a: { length: 1, groove: "C3 - C3 -" } } } : i % 3 === 1 ? { ...voice, patterns: { a: { length: 1, groove: names.slice(i > 3 ? 3 : 0).slice(0, 3).map((name) => `C2@${name}`).concat("-").join(" ") } } } : voice) };
  const direct = play(score({}, { extra })), steady = play(score({ steady_writes: true }, { extra }));
  assert.deepEqual(steady.calls.slice(4), direct.calls.slice(3, -1));
});

test("a step that holds the frequency replaces the one that player.init has written", () => {
  // The first note of voice 1 begins with a held step, so its frequency is 0 until the third call of the note. The table is
  // long and repeats its steps, so that they are stored in a dictionary.
  const repeated = Array.from({ length: 120 }, (_, i) => [{ wave: "saw", reg: 4000 + 40 * (i % 8), calls: 2 }, { wave: "pulse", note: "hold", calls: 3 }, { wave: "saw", add: 20, calls: 2 }][i % 3]);
  const hold = { waveform: "pulse", adsr: [0, 8, 6, 3], hard_restart: { frames: 0 }, pulsetable: { steps: [{ set: 700, calls: 1 }, { add: 9, calls: 200 }] }, wavetable: [{ wave: "pulse", note: "hold", calls: 2 }, ...repeated], loop: 1 };
  const base = score({}), extra = { instruments: { ...base.instruments, hold }, voices: base.voices.map((voice, i) => i ? voice : { ...voice, instrument: "hold" }) };
  const init = [{ reg: "$D400", value: 0x34 }, { reg: "$D401", value: 0x12 }];
  const direct = play(score({ init }, { extra })), steady = play(score({ steady_writes: true, init }, { extra }));
  assert.equal(steady.calls[0].slice(0, 4), "3412");
  assert.deepEqual(steady.calls.slice(1, 200), direct.calls.slice(0, 199));
  assert.ok(steady.mean < direct.mean, `${steady.mean} and ${direct.mean} cycles`);
});

test("a pulse width that reaches the end of its range stops there with steady_writes", () => {
  // The first sweep of voice 1 comes to exactly 0, which becomes 1, and the second one passes 4094.
  const sweep = { waveform: "pulse", adsr: [0, 8, 6, 3], pulsetable: { steps: [{ set: 299, calls: 1 }, { add: -23, calls: 16 }, { add: 401, calls: 14 }, { add: -90, calls: 60 }], loop: 1 },
    wavetable: Array.from({ length: 120 }, (_, i) => [{ wave: "saw", reg: 4000 + 40 * (i % 8), calls: 2 }, { wave: "pulse", note: "hold", calls: 3 }, { wave: "saw", add: 20, calls: 2 }][i % 3]), loop: 0 };
  const base = score({}), extra = { instruments: { ...base.instruments, sweep }, voices: base.voices.map((voice, i) => i ? voice : { ...voice, instrument: "sweep", patterns: { a: { length: 1, groove: "C4" } } }) };
  const direct = play(score({}, { extra })), steady = play(score({ steady_writes: true }, { extra }));
  const widths = new Set(direct.calls.map((call) => call.slice(4, 8)));
  for (const width of ["0100", "fe0f"]) assert.ok(widths.has(width), `no pulse width ${width}`);
  assert.deepEqual(steady.calls.slice(4), direct.calls.slice(3, -1));
  assert.ok(steady.mean < direct.mean, `${steady.mean} and ${direct.mean} cycles`);
});

test("pulse sweeps in fractions of a register step take the short way of whole steps", () => {
  // Steps of one call and of several, both ends of the range, and notes that change to an instrument without a wavetable in between.
  const document = (player, add) => {
    const { instruments: others, voices: [, bass, drum], ...rest } = score(player);
    const instruments = { ...others,
      sweep: { waveform: "pulse", adsr: [0, 4, 12, 4], pulsetable: { steps: [{ set: 900, calls: 1 }, { add, calls: 40 }, { add: -add, calls: 1 }, { add: 3 * add, calls: 1 }, { add: -add, calls: 40 }], loop: 1 },
        // The steps repeat, so that they are stored in a dictionary.
        wavetable: Array.from({ length: 120 }, (_, i) => ({ wave: i % 2 ? "saw" : "pulse", ...(i % 3 ? { add: 30 * (i % 3) - 45 } : { reg: 4000 + 500 * (i % 4) }), calls: 7 })) },
      top: { waveform: "pulse", adsr: [0, 4, 12, 4], hard_restart: { frames: 0 }, pulsetable: { steps: [{ set: 3900, calls: 1 }, { add: 2 * add, calls: 30 }, { add: -6 * add, calls: 90 }], loop: 1 } },
    };
    const voices = Array.from({ length: 6 }, (_, i) => i === 1 ? bass : i === 2 ? drum : ({ id: i + 1, sid: `s${1 + Math.floor(i / 3)}`, channel: 1 + i % 3, instrument: "sweep",
      patterns: { a: { length: 1, groove: i % 2 ? "C4 - - G3" : "C4@sweep C4@top E4@sweep G4@top" } } }));
    return { ...rest, instruments, voices };
  };
  const direct = play(document({}, 23.625)), steady = play(document({ steady_writes: true }, 23.625)), whole = play(document({ steady_writes: true }, 24));
  assert.deepEqual(steady.calls.slice(4), direct.calls.slice(3, -1));
  const widths = new Set(steady.calls.map((call) => call.slice(4, 8)));
  assert.ok(widths.size > 50 && widths.has("fe0f"), "the pulse width moves and reaches the end of its range");
  // The fraction is one more addition for each of the four voices, about 17 cycles.
  assert.ok(steady.mean < whole.mean + 50, `${steady.mean} and ${whole.mean} cycles`);
});

test("the writes of two SIDs are the same time apart in every call, unless the calls follow each other too fast", async () => {
  const constant = async (rate) => {
    // The envelopes of the voices change in different calls. The steps of the wavetable repeat, so that they are stored in a
    // dictionary, which the player needs for its fast form.
    const { instruments, ...rest } = score({ steady_writes: true }, { rate });
    const lead = { ...instruments.lead, wavetable: Array.from({ length: 120 }, (_, i) => ({ wave: i % 2 ? "saw" : "pulse", ...(i % 3 ? { add: 30 * (i % 3) - 45 } : { reg: 4000 + 500 * (i % 4) }), calls: 7 })) };
    const sid = new Uint8Array(compileSidwaveBytes(parseSidwave(YAML.stringify({ ...rest, instruments: { ...instruments, lead } })), { format: "sid", loop: true }).bytes);
    const { records, count } = await sharedEngine().trace({ sid, seconds: 4, clock: "PAL" });
    const found = new Set();
    let first = Infinity, own = 0;
    for (let i = 0; i < count; i += 1) first = Math.min(first, records[4 * i]);
    for (let i = 0; i < count; i += 1) {
      const [chip, register, , cycle] = records.subarray(4 * i, 4 * i + 4);
      if (register !== 4 || cycle < 500_000) continue;
      if (chip === first) own = cycle; else if (own) found.add(cycle - own);
    }
    // The VIC stops the CPU for 40 to 43 cycles at the start of each line of characters.
    const least = Math.min(...found);
    return [...found].every((distance) => distance - least < 2 || distance - least >= 40 && distance - least < 44);
  };
  assert.equal(await constant(50), true);
  assert.equal(await constant(200), true);
  assert.equal(await constant(300), false);
});
