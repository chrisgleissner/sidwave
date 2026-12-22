// SPDX-License-Identifier: GPL-2.0-or-later
// More than 255 instruments in a SIDWave 1.8 score: the player copies an instrument record into the slot of its voice.
import test from "#test/runner";
import assert from "#test/assert";
import YAML from "yaml";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { compileSidwaveToPrg } from "../src/sidwaveCompiler.js";
import { Cpu } from "./helpers/sidwaveEmulator.mjs";
import { sharedEngine } from "./helpers/reconstructRoundTrip.mjs";

const VOICES = 3;
/** Envelope, pulse width and wave program that belong to instrument `n` alone. */
const expected = (n) => ({ ad: n % 16, sr: 0xa0 | (n >> 4) % 16, width: 256 + 7 * n, wave: n % 2 ? 0x41 : 0x21, add: 1 + (n % 50) });

function score(count, version = "1.8", change = () => {}) {
  const instruments = Object.fromEntries(Array.from({ length: count }, (_, n) => {
    const e = expected(n);
    return [`i${n}`, { waveform: "pulse", adsr: [0, e.ad, e.sr >> 4, e.sr & 15], hard_restart: { frames: 0 },
      wavetable: [{ wave: n % 2 ? "pulse" : "saw", frames: 1 }],
      pulsetable: { steps: [{ set: e.width, frames: 1 }, { add: e.add, frames: 40 }], loop: 1 } }];
  }));
  // Voice v plays the instruments v, v + 3, v + 6, ... and then all of them once more in reverse order.
  const voices = Array.from({ length: VOICES }, (_, v) => {
    const own = Array.from({ length: Math.floor((count - v + VOICES - 1) / VOICES) }, (_, k) => v + VOICES * k);
    return { id: v + 1, instrument: `i${v}`, own, order: [...own, ...[...own].reverse()] };
  });
  const rows = Math.ceil(Math.max(...voices.map((voice) => voice.order.length)) / 16) * 16;
  const doc = {
    sidwave: version, title: "Many instruments", tempo: 750, player: { soft_start: false }, instruments,
    voices: voices.map(({ id, instrument, order }) => ({ id, instrument,
      patterns: { a: { length: 1, groove: Array.from({ length: rows }, (_, k) => k < order.length ? `C4@i${order[k]}` : "-") } } })),
    timeline: [{ bars: rows / 4, layers: { v1: "a", v2: "a", v3: "a" } }],
  };
  change(doc);
  return { doc, orders: voices.map((voice) => voice.order), rows };
}

async function notes(doc, seconds) {
  const { bytes } = compileSidwaveBytes(parseSidwave(YAML.stringify(doc)), { format: "sid", loop: true });
  const trace = await sharedEngine().trace({ sid: new Uint8Array(bytes), seconds, sampleRate: 8000, maxRecords: 4_000_000 });
  const regs = new Uint8Array(32), started = [[], [], []], open = [null, null, null];
  for (let i = 0; i < trace.count; i++) {
    const reg = trace.records[4 * i + 1], value = trace.records[4 * i + 2], cycle = trace.records[4 * i + 3];
    const voice = Math.floor(reg / 7);
    if (voice < 3 && reg % 7 === 4 && value & 1 && !(regs[reg] & 1)) started[voice].push(open[voice] = { cycle, widths: new Set() });
    regs[reg] = value;
    if (voice > 2 || !open[voice]) continue;
    const note = open[voice], o = voice * 7;
    // The state at the end of the call in which the note starts, and all pulse widths until the next note.
    if (cycle - note.cycle < 9000) Object.assign(note, { ad: regs[o + 5], sr: regs[o + 6], wave: regs[o + 4] });
    note.widths.add(regs[o + 2] | (regs[o + 3] & 15) << 8);
  }
  return started;
}

test("each of 480 instruments sounds with its own envelope, waveform and pulse movement, twice and in any order", async () => {
  const { doc, orders, rows } = score(480);
  const started = await notes(doc, (rows * 60) / 750 + 0.5);
  orders.forEach((order, v) => {
    assert.ok(started[v].length >= order.length, `voice ${v + 1}: ${started[v].length} notes`);
    order.forEach((n, k) => {
      const want = expected(n), got = started[v][k];
      assert.deepEqual({ ad: got.ad, sr: got.sr, wave: got.wave }, { ad: want.ad, sr: want.sr, wave: want.wave }, `voice ${v + 1}, note ${k}, instrument ${n}`);
      assert.ok(got.widths.has(want.width) && got.widths.has(want.width + want.add), `voice ${v + 1}, note ${k}, instrument ${n}: ${[...got.widths].slice(0, 6)}`);
    });
  });
});

test("a pulse table with reset: false starts again when another instrument record takes the slot of its voice", async () => {
  // Instruments get their numbers in playing order, so the ones that voice 3 starts last are records.
  const at = 90;
  const { doc } = score(300, "1.8", (d) => {
    for (const [name, width] of [["i298", 1000], ["i299", 3000]]) d.instruments[name].pulsetable = { reset: false, steps: [{ set: width, frames: 1 }, { add: 5, frames: 200 }] };
    d.voices[1].patterns.a.groove = d.voices[1].patterns.a.groove.map((note) => note === "C4@i298" ? "-" : note);
    d.voices[2].patterns.a.groove.splice(at, 4, "C4@i298", "C4@i299", "C4@i298", "C4@i298");
  });
  const started = (await notes(doc, at * 0.08 + 0.5))[2].slice(at).map((note) => [...note.widths].slice(0, 2));
  // The last note has the instrument of the note before: its table goes on with the second step, from the width of the instrument.
  assert.deepEqual(started.slice(0, 4), [[1000, 1005], [3000, 3005], [1000, 1005], [2053, 2058]]);
});

test("thirty voices on ten SIDs each play their own instrument records, within the declared cycles", () => {
  const SIDS = 10, NOTES = 14, CALLS = 5;
  const bases = Array.from({ length: SIDS }, (_, i) => 0xd400 + 0x20 * i);
  const number = (voice, note) => voice * NOTES + note;
  const envelope = (n) => [n >> 8, (n >> 4) & 15, n & 15, 10];
  const voices = Array.from({ length: SIDS * 3 }, (_, v) => ({ id: v + 1, instrument: `i${number(v, 0)}`,
    patterns: { a: { length: 0.25, groove: Array.from({ length: 16 }, (_, k) => k < NOTES ? `C4@i${number(v, k)}` : "-") } } }));
  const doc = parseSidwave(YAML.stringify({
    // A row of a quarter beat lasts five calls.
    sidwave: "1.8", title: "Thirty voices", tempo: 150, call_rate: 50, cpu: "turbo", player: { soft_start: false },
    sids: bases.map((address, i) => ({ id: `s${i + 1}`, address: `$${address.toString(16).toUpperCase()}` })),
    instruments: Object.fromEntries(Array.from({ length: voices.length * NOTES }, (_, n) => [`i${n}`, { waveform: "saw", adsr: envelope(n), hard_restart: { frames: 0 } }])),
    voices, timeline: [{ bars: 1, layers: Object.fromEntries(voices.map((voice) => [`v${voice.id}`, "a"])) }],
  }));
  const compiled = compileSidwaveToPrg(doc, { loop: false });
  const mem = new Uint8Array(65536);
  mem.set(compiled.prg.subarray(2), compiled.loadAddress);
  mem[0xea31] = 0x60;
  mem[0x02a6] = 1;
  let raster = 100;
  const cpu = new Cpu(mem, { write() {}, read(address) { if (address === 0xd012) return (raster = (raster + 1) % 312) & 0xff; } });
  cpu.call(compiled.initAddress);
  for (let call = 0; call < NOTES * CALLS; call++) {
    const cycles = cpu.call(compiled.playAddress);
    assert.ok(cycles <= compiled.worstCaseCyclesPerCall, `call ${call}: ${cycles} of ${compiled.worstCaseCyclesPerCall} cycles`);
    if (call % CALLS) continue;
    for (let v = 0; v < voices.length; v++) {
      const at = bases[Math.floor(v / 3)] + 7 * (v % 3), [a, d, s, r] = envelope(number(v, call / CALLS));
      assert.deepEqual([mem[at + 5], mem[at + 6]], [a << 4 | d, s << 4 | r], `voice ${v + 1}, note ${call / CALLS}`);
    }
  }
});

test("`set` on ties and tables that run on sound the same with instrument records as with direct instruments", async () => {
  // Voice 1 plays `count` instruments in the first bars. Then voice 3 plays the phrase, whose instruments get the next numbers.
  const phrase = [
    "C4@run", { note: "~", set: { pulsetable: { use: "up" } } }, { note: "~", set: { vibrato: { depth: 0.5, rate: 6, delay: 0 } } }, "D4@run", "E4@other", "F4@run", "G4@run",
    { note: "~", set: { wavetable: { use: "ring" }, adsr: [0, 3, 9, 2] } }, { note: "~", set: { gate: false } }, { note: "~", set: { slide: { add: 5, wrap: true } } }, "A4@other",
    { note: "~", set: { pulsetable: { use: "down" }, pulse_width: 0.2 } }, "B4@other", "C5@run", "-", "C4@other",
  ];
  const play = async (count) => {
    const rows = 304;
    const doc = {
      sidwave: "1.8", title: "Same phrase", tempo: 600, player: { soft_start: false },
      tables: { pulsetable: { up: { steps: [{ set: 500, frames: 1 }, { add: 11, frames: 60 }], loop: 1 }, down: { steps: [{ set: 3000, frames: 1 }, { add: -9, frames: 60 }], loop: 1 } },
        wavetable: { ring: { steps: [{ wave: "tri", ring: true, frames: 2 }, { wave: "pulse", note: "+7", frames: 2 }], loop: 0 } } },
      instruments: {
        ...Object.fromEntries(Array.from({ length: count }, (_, n) => [`f${n}`, { waveform: "saw", adsr: [0, n % 16, (n >> 4) % 16, n >> 8], hard_restart: { frames: 0 } }])),
        run: { waveform: "pulse", adsr: [0, 4, 10, 4], pulsetable: { reset: false, steps: [{ set: 1000, frames: 1 }, { add: 7, frames: 60 }], loop: 1 } },
        other: { waveform: "pulse", adsr: [1, 5, 8, 3], pulsetable: { reset: false, steps: [{ set: 2000, frames: 1 }, { add: -7, frames: 60 }], loop: 1 } },
      },
      voices: [
        { id: 1, instrument: "f0", patterns: { a: { length: 1, groove: Array.from({ length: rows }, (_, k) => `C3@f${k % count}`) }, rest: { length: 4, groove: ["-"] } } },
        { id: 3, instrument: "run", patterns: { a: { length: 1, groove: phrase } } },
      ],
      timeline: [{ bars: rows / 4, layers: { v1: "a" } }, { bars: 4, layers: { v1: "rest", v3: "a" } }],
    };
    const { bytes } = compileSidwaveBytes(parseSidwave(YAML.stringify(doc)), { format: "sid", loop: false });
    const from = rows / 10;
    const trace = await sharedEngine().trace({ sid: new Uint8Array(bytes), seconds: from + 2, sampleRate: 8000, maxRecords: 4_000_000 });
    const written = [];
    for (let i = 0; i < trace.count; i++) {
      const reg = trace.records[4 * i + 1], seconds = (trace.records[4 * i + 3] - trace.originCycle) / 985_248;
      if (reg >= 14 && reg < 21 && seconds > from - 0.02) written.push(`${reg}=${trace.records[4 * i + 2]}`);
    }
    return written;
  };
  const direct = await play(20), records = await play(300);
  assert.ok(direct.length > 500, `${direct.length} writes`);
  const at = direct.findIndex((write, i) => write !== records[i]);
  assert.equal(at, -1, `write ${at} of ${direct.length}: ${direct.slice(at, at + 4)} against ${records.slice(at, at + 4)}`);
});

test("the limits: 481 instruments in 1.8 and 255 in 1.7", () => {
  const compile = (count, version) => compileSidwaveBytes(parseSidwave(YAML.stringify(score(count, version).doc)), { format: "prg" });
  compile(481, "1.8");
  assert.throws(() => compile(482, "1.8"), /more than 481 distinct/);
  assert.throws(() => compile(256, "1.7"), /more than 255 distinct/);
});
