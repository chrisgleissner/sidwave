// A long `global_table` of a 1.8 score is stored packed: different steps once, repeated passages as references. The
// player must write the same registers in every call as it does from the plain table of the same score in version 1.7.
import YAML from "yaml";
import test from "#test/runner";
import assert from "#test/assert";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveToPrg, SIDWAVE_INIT_ADDRESS, SIDWAVE_PLAY_ADDRESS } from "../src/sidwaveCompiler.js";
import { Cpu6502 } from "../src/sidwaveEmulator.js";
import { packGlobalTable } from "../src/sidwave18/packedGlobalTable.js";

/** A filter movement of `length` steps that differs per `kind`. */
const sweep = (kind, length) => Array.from({ length }, (_, i) => (i === 0 ? { d416: 40 + 11 * kind, d417: 0xf1 + (kind % 3) }
  : i % 5 === 4 ? { d416_add: kind - 3, calls: 1 + (i % 3) } : { d415: (i * (kind + 1)) % 8, d416: (200 - i * (kind + 2)) & 255, calls: 1 + (i % 2) }));
// Long and short passages in an order with repeats, among them one longer than the 255 entries of a reference.
const order = [0, 1, 0, 2, 0, 1, 0, 3, 3, 4, 0, 1, 5, 4, 4, 2, 0, 0, 0, 1];
const steps = [{ d415: 0, d416: 10, d417: 0xf1, d418: 0x1f }, ...order.flatMap((kind) => sweep(kind, kind === 4 ? 300 : 9 + kind * 4))];

const score = (version, table) => YAML.stringify({ sidwave: version, tempo: 120, global_table: table, player: { soft_start: false },
  instruments: { a: { waveform: "saw", adsr: [0, 4, 10, 4] } },
  voices: [{ id: 1, instrument: "a", patterns: { a: { length: 1, groove: "C3 E3 G3 C4" } } }], timeline: [{ bars: 4, layers: { v1: "a" } }] });

function play(text, calls) {
  const { prg } = compileSidwaveToPrg(parseSidwave(text));
  const mem = new Uint8Array(0x10000);
  mem.set(prg.subarray(2), 0x801);
  mem[1] = 0x37;
  const cpu = new Cpu6502(mem);
  cpu.call(SIDWAVE_INIT_ADDRESS);
  const states = Array.from({ length: calls }, () => { cpu.call(SIDWAVE_PLAY_ADDRESS); return Buffer.from(mem.slice(0xd415, 0xd419)).toString("hex"); });
  return { size: prg.length, states };
}

const calls = steps.reduce((sum, step) => sum + (step.calls ?? 1), 0) * 2 + 50;
for (const [name, loop] of [["that ends", {}], ["that loops from the start", { loop: 0 }], ["that loops into a repeated passage", { loop: 25 }]]) {
  test(`a packed global table ${name} writes the registers of the plain one in every call and is smaller`, () => {
    const plain = play(score("1.7", { steps, ...loop }), calls);
    const packed = play(score("1.8", { steps, ...loop }), calls);
    const first = plain.states.findIndex((state, i) => state !== packed.states[i]);
    assert.equal(first, -1, `call ${first}: ${plain.states[first]} / ${packed.states[first]}`);
    assert.ok(plain.size - packed.size > 2000, `${plain.size} / ${packed.size} bytes`);
  });
}

test("the packed list expands to the original steps, and a reference holds only steps", () => {
  const rows = [1, 2, 3, 4, 1, 2, 3, 4, 5, 1, 2, 3, 4, 5, 9, 1, 2].map((n) => [n, n]);
  const { steps: kinds, list } = packGlobalTable(rows);
  const at = new Map();
  let offset = 0;
  for (const entry of list) { at.set(offset, entry); offset += "step" in entry ? 2 : 4; }
  const out = list.flatMap((entry) => ("step" in entry ? [entry.step] : Array.from({ length: entry.count }, (_, i) => at.get(entry.at + 2 * i).step)));
  assert.deepEqual(out.map((id) => kinds[id]), rows);
  assert.equal(kinds.length, 6);
  assert.ok(list.some((entry) => "count" in entry));
});

test("the step limit is 8192 in 1.8 and 2048 in 1.7", () => {
  const many = Array.from({ length: 2049 }, (_, i) => ({ d416: i & 255 }));
  assert.throws(() => parseSidwave(score("1.7", { steps: many })), /1 to 2048 steps/);
  assert.doesNotThrow(() => parseSidwave(score("1.8", { steps: many })));
  assert.throws(() => parseSidwave(score("1.8", { steps: Array.from({ length: 8193 }, () => ({ d416: 1 })) })), /1 to 8192 steps/);
});
