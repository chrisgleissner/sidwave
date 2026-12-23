// More than 255 steps per table kind (SIDWave 1.8): the paged player must play every instrument exactly as a score that
// holds only that instrument, and therefore uses the plain player code, plays it.
import YAML from "yaml";
import test from "#test/runner";
import assert from "#test/assert";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveToPrg, SIDWAVE_INIT_ADDRESS, SIDWAVE_PLAY_ADDRESS } from "../src/sidwaveCompiler.js";
import { Cpu6502 } from "../src/sidwaveEmulator.js";
import { layOutPages, MAX_TABLE_STEPS_TOTAL } from "../src/sidwave18/pagedTables.js";

const COUNT = 7;
const steps = 90;
const instrument = (n) => ({
  waveform: "pulse", adsr: [0, 6, 9, 3], pulse_width: 0.3,
  wavetable: [{ wave: "noise", note: `C${(n % 5) + 2}` }, ...Array.from({ length: steps }, (_, i) => i % 9 === 8 ? { note: "hold" } : { wave: ["pulse", "saw", "tri"][(i + n) % 3], note: `+${(i * (n + 3)) % 23}`, frames: 1 + (i % 2), cents: (i % 4) * n }),
  ],
  pulsetable: { loop: 1, steps: [{ set: 300 + 97 * n }, ...Array.from({ length: steps }, (_, i) => ({ add: ((i * 37 + n * 11) % 160) - 80, frames: 1 + ((i + n) % 3), ...(i % 5 ? {} : { every: 2 }) }))] },
  filtertable: [{ cutoff: 200 + 150 * n, resonance: n + 3, type: ["lowpass", "bandpass", "highpass"][n % 3] }, ...Array.from({ length: steps }, (_, i) => ({ add: ((i * 29 + n * 7) % 60) - 30, frames: 1 + ((i + n) % 2) }))],
});
const names = Array.from({ length: COUNT }, (_, n) => `i${n}`);
const score = (keep) => YAML.stringify({
  sidwave: "1.8", title: "t", tempo: 120, cpu: "turbo", sids: [{ id: "sid1", address: "$D400", model: "8580", filter: { owner: "v1", route: [1] } }],
  instruments: Object.fromEntries(names.filter((name) => keep.includes(name)).map((name) => [name, instrument(names.indexOf(name))])),
  voices: [{ id: 1, instrument: keep[0], patterns: Object.fromEntries(names.filter((name) => keep.includes(name)).map((name) => [name, { length: 4, groove: `C3@${name}` }])) }],
  sections: Object.fromEntries(names.map((name) => [`s_${name}`, { bars: 1, layers: { v1: keep.includes(name) ? name : "-" } }])), timeline: names.map((name) => `s_${name}`),
});
function play(text) {
  const doc = parseSidwave(text);
  const { prg, totalFrames } = compileSidwaveToPrg(doc);
  const mem = new Uint8Array(0x10000);
  mem.set(prg.subarray(2), prg[0] | (prg[1] << 8));
  mem[1] = 0x37;
  const cpu = new Cpu6502(mem);
  cpu.call(SIDWAVE_INIT_ADDRESS);
  return Array.from({ length: totalFrames }, () => { cpu.call(SIDWAVE_PLAY_ADDRESS); return [...mem.slice(0xd400, 0xd419)]; });
}

// Five instruments need two pages, which the player selects with ORA; seven need three, which it selects with ADC.
for (const count of [5, COUNT]) test(`${count} instruments with 91 steps of each table kind play as each of them plays alone`, () => {
  const used = names.slice(0, count);
  const all = play(score(used));
  const bar = all.length / COUNT;
  for (const [n, name] of used.entries()) {
    const alone = play(score([name]));
    // The first calls of a note hold the hard restart and what the previous note left in the registers.
    for (let i = Math.ceil(bar * n) + 3; i < Math.floor(bar * (n + 1)) - 4; i += 1) assert.deepEqual(all[i], alone[i], `${name}, call ${i}`);
  }
});

test("tables stay inside one page, equal ones are stored once, and the total is limited", () => {
  const tables = Array.from({ length: 9 }, (_, n) => Array.from({ length: 100 }, (_, i) => ({ n, i })));
  const { pages, page, starts } = layOutPages([...tables, tables[3].slice(10, 50)]);
  assert.equal(pages.reduce((sum, rows) => sum + rows.length, 0), 900);
  [...tables, tables[3].slice(10, 50)].forEach((table, t) => assert.deepEqual(pages[page[t]].slice(starts[t], starts[t] + table.length), table));
  assert.equal(MAX_TABLE_STEPS_TOTAL, 4080);
});

test("the variables of a paged player lie below the BASIC ROM, also behind many table steps", () => {
  // `player.start` reads its counter before the player switches the ROM off.
  const instruments = Object.fromEntries(Array.from({ length: 30 }, (_, n) => [`w${n}`, { waveform: "saw", adsr: [0, 0, 15, 0],
    wavetable: Array.from({ length: 120 }, (_, k) => ({ wave: "saw", reg: 2000 + n * 300 + k * 2, frames: 1 })),
    pulsetable: { steps: Array.from({ length: 120 }, (_, k) => ({ set: 100 + n * 121 + k, frames: 1 })) } }]));
  const doc = parseSidwave(YAML.stringify({ sidwave: "1.8", tempo: 120, player: { start: [[{ reg: "$D418", value: 15 }]] }, instruments,
    voices: [{ id: 1, patterns: { a: { length: 1, groove: Object.keys(instruments).map((name) => `C4@${name}`) } } }], timeline: [{ bars: 8, layers: { v1: "a" } }] }));
  const { prg, endAddress } = compileSidwaveToPrg(doc);
  assert.ok(endAddress > 0xa000, "the score reaches the ROM area");
  const mem = new Uint8Array(0x10000);
  mem.set(prg.subarray(2), 0x801);
  mem[1] = 0x37;
  const cpu = new Cpu6502(mem);
  cpu.call(SIDWAVE_INIT_ADDRESS);
  const before = mem.slice(0xa000, 0xc000);
  for (let i = 0; i < 20; i += 1) cpu.call(SIDWAVE_PLAY_ADDRESS);
  assert.deepEqual(mem.slice(0xa000, 0xc000), before, "the player keeps no variables behind the ROM");
  assert.notEqual(mem[0xd401], 0);
});

test("a score whose paged tables and notes exceed the memory is refused with the size", () => {
  const instruments = Object.fromEntries(Array.from({ length: 30 }, (_, n) => [`w${n}`, { waveform: "saw", adsr: [0, 0, 15, 0],
    wavetable: Array.from({ length: 120 }, (_, k) => ({ wave: "saw", reg: 2000 + n * 300 + k * 2, frames: 1 })) }]));
  const names = Object.keys(instruments);
  const groove = (bar) => Array.from({ length: 64 }, (_, i) => `${"CDEFGAB"[(i * bar + i) % 7]}${2 + ((i + bar) % 5)}@${names[(i * 7 + bar) % 30]}`).join(" ");
  const bars = 200;
  const doc = parseSidwave(YAML.stringify({ sidwave: "1.8", tempo: 60, instruments,
    voices: [1, 2, 3].map((id) => ({ id, patterns: Object.fromEntries(Array.from({ length: bars }, (_, b) => [`p${b}`, { length: 0.0625, groove: groove(b * 3 + id) }])) })),
    timeline: Array.from({ length: bars }, (_, b) => ({ bars: 1, layers: { v1: `p${b}`, v2: `p${b}`, v3: `p${b}` } })) }));
  assert.throws(() => compileSidwaveToPrg(doc), /past the \$D000 limit/);
});

test("a score that does not fit because of the gap before its pages is laid out without the gap and plays the same", () => {
  // Eight instruments fill four pages, whose columns start at a multiple of 1024. A sample fills the rest of the memory.
  const instruments = Object.fromEntries(Array.from({ length: 8 }, (_, n) => [`w${n}`, { waveform: "saw", adsr: [0, 0, 15, 0],
    wavetable: Array.from({ length: 120 }, (_, k) => ({ wave: ["saw", "pulse"][k % 2], reg: 2000 + n * 300 + k * 2, frames: 1 })) }]));
  const doc = (bytes) => parseSidwave(YAML.stringify({ sidwave: "1.8", tempo: 120, cpu: "turbo", instruments,
    samples: { method: "volume_fast", rate: 4000, defs: { fill: { b64: Buffer.alloc(bytes, 0x7a).toString("base64") } }, triggers: [{ sample: "fill", at_beat: [0] }] },
    voices: [{ id: 1, patterns: { a: { length: 1, groove: Object.keys(instruments).map((name) => `C4@${name}`) } } }], timeline: [{ bars: 2, layers: { v1: "a" } }] }));
  const registers = ({ prg }) => {
    const mem = new Uint8Array(0x10000);
    mem.set(prg.subarray(2), 0x801);
    mem[1] = 0x37;
    const cpu = new Cpu6502(mem);
    cpu.call(SIDWAVE_INIT_ADDRESS);
    return Array.from({ length: 150 }, () => { cpu.call(SIDWAVE_PLAY_ADDRESS); return [...mem.slice(0xd400, 0xd415)]; });
  };
  const small = compileSidwaveToPrg(doc(100));
  const past = 40, full = compileSidwaveToPrg(doc(100 + 0xd000 - small.endAddress + past));
  assert.ok(full.endAddress <= 0xd000, "the score fits");
  assert.deepEqual(registers(full), registers(small));
  // Memory that is really used up is still an error.
  assert.throws(() => compileSidwaveToPrg(doc(100 + 0xd000 - small.endAddress + 1100)), /past the \$D000 limit/);
});

for (const override of [false, true]) test(`the lengths of the wavetable steps move into the contents when the memory is short${override ? ", with a waveform from the pattern" : ""}`, () => {
  // 24 instruments of 200 steps with about 350 different contents, which need two pages, and three lengths.
  const instruments = Object.fromEntries(Array.from({ length: 24 }, (_, n) => [`w${n}`, { waveform: "saw", adsr: [0, 0, 15, 0],
    wavetable: Array.from({ length: 200 }, (_, k) => { const s = (n * 37 + k * (1 + n % 3)) % 350; return { ...(override && s % 5 === 0 ? {} : { wave: ["saw", "pulse"][s % 2] }), reg: 2000 + s * 90, frames: 1 + s % 3 }; }) }]));
  const names = Object.keys(instruments);
  const doc = (bytes) => parseSidwave(YAML.stringify({ sidwave: "1.8", tempo: 150, cpu: "turbo", instruments,
    samples: { method: "volume_fast", rate: 4000, defs: { fill: { b64: Buffer.alloc(bytes, 0x7a).toString("base64") } }, triggers: [{ sample: "fill", at_beat: [0] }] },
    voices: [{ id: 1, patterns: { a: { length: 1, bars: 12, groove: names.flatMap((name) => [`C4@${name}`, override ? { note: "~", set: { wave: "noise" } } : "~"]) } } }], timeline: [{ bars: 12, layers: { v1: "a" } }] }));
  const registers = ({ prg }) => {
    const mem = new Uint8Array(0x10000);
    mem.set(prg.subarray(2), 0x801);
    mem[1] = 0x37;
    const cpu = new Cpu6502(mem);
    cpu.call(SIDWAVE_INIT_ADDRESS);
    return Array.from({ length: 900 }, () => { cpu.call(SIDWAVE_PLAY_ADDRESS); return [...mem.slice(0xd400, 0xd415)]; });
  };
  const small = compileSidwaveToPrg(doc(100));
  // More than the gap before the pages, which is less than their size.
  const full = compileSidwaveToPrg(doc(100 + 0xd000 - small.endAddress + 4200));
  assert.ok(full.endAddress <= 0xd000);
  const [a, b] = [registers(small), registers(full)];
  assert.ok(new Set(a.map((regs) => regs.slice(0, 5).join())).size > 150, "the notes move");
  assert.deepEqual(b, a);
});
