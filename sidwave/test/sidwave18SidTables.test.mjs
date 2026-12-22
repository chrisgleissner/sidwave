// SPDX-License-Identifier: GPL-2.0-or-later
// SIDWave 1.8: a `global_table` for each SID.
import test from "#test/runner";
import assert from "#test/assert";
import YAML from "yaml";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { buildIr } from "../src/reconstruct/ir.js";
import { recoverScore, withGlobalTable } from "../src/reconstruct/recover.js";
import { sharedEngine } from "./helpers/reconstructRoundTrip.mjs";

const FRAME = 19656;

/** What the filter and volume registers of each SID hold after each call; keys are `sid:register`. */
async function rows(text, seconds) {
  const { bytes } = compileSidwaveBytes(parseSidwave(text), { format: "sid", loop: true });
  const { records, count } = await sharedEngine().trace({ sid: new Uint8Array(bytes), seconds, sampleRate: 8000, maxRecords: 2_000_000 });
  const list = [], state = {};
  let last = -Infinity, writes = 0;
  for (let i = 0; i < count; i++) {
    const [sid, reg, value, cycle] = records.slice(4 * i, 4 * i + 4);
    if (cycle - last > FRAME / 2) list.push(undefined);
    last = cycle;
    if (reg >= 21) { state[`${sid}:${reg}`] = value; writes++; }
    list[list.length - 1] = { ...state };
  }
  return { list, writes };
}

const score = (count, tables, player = {}) => YAML.stringify({
  sidwave: "1.8", title: "Tables", tempo: 150, player: { soft_start: false, ...player },
  sids: Array.from({ length: count }, (_, i) => ({ id: `s${i}`, address: `$D4${(i * 32).toString(16).padStart(2, "0").toUpperCase()}`, volume: 12 - i, ...(tables[i] ? { global_table: tables[i] } : {}) })),
  instruments: { a: { waveform: "saw", adsr: [0, 9, 9, 3] } },
  voices: Array.from({ length: count }, (_, i) => ({ id: 3 * i + 1, instrument: "a", patterns: { a: { length: 1, groove: ["C3", "E3", "G3", "C4"] } } })),
  timeline: [{ bars: 2, layers: Object.fromEntries(Array.from({ length: count }, (_, i) => [`v${3 * i + 1}`, "a"])) }],
});
const sweep = { steps: [{ d415: 0, d416: 10, d417: 0xf1, d418: 0x1f, calls: 1 }, { d416_add: 3, calls: 20 }, { d416_add: -3, calls: 20 }], loop: 1 };
const steps = { steps: [{ d416: 80, d417: 0x82, calls: 5 }, { d416: 90, calls: 3 }], loop: 0 };

for (const steady of [false, true]) {
  test(`each SID follows its own table, and a SID without one keeps its volume${steady ? " (steady_writes)" : ""}`, async () => {
    const { list } = await rows(score(3, [sweep, steps], steady ? { steady_writes: true } : {}), 4);
    const from = steady ? 1 : 0;
    const sids = [...new Set(list.flatMap((row) => Object.keys(row).map((key) => key.split(":")[0])))];
    assert.equal(sids.length, 3);
    const column = (sid, reg) => list.slice(from + 1, 150).map((row) => row[`${sids[sid]}:${reg}`]);
    const expected = (k) => 10 + 3 * (k === 0 ? 0 : (k - 1) % 40 < 20 ? (k - 1) % 40 + 1 : 39 - (k - 1) % 40);
    const lag = column(0, 22).indexOf(13);
    assert.ok(lag >= 0 && lag < 4);
    column(0, 22).slice(lag).forEach((value, i) => assert.equal(value, expected(i + 1), `call ${i}`));
    assert.deepEqual([...new Set(column(0, 24))], [0x1f]);
    assert.deepEqual([...new Set(column(1, 22))].sort(), [80, 90]);
    assert.deepEqual([...new Set(column(1, 23))], [0x82]);
    // The second table does not set the volume, and the third SID has no table.
    assert.equal(column(1, 24).at(-1) & 15, 11);
    assert.equal(column(2, 24).at(-1) & 15, 10);
  });
}

test("a register that a table owns is written once per call although another SID has no table", async () => {
  const { list, writes } = await rows(score(2, [sweep]), 4);
  // Four registers of the first SID, and at most the same four of the second.
  assert.ok(writes / list.length <= 8.2, `${writes / list.length} writes per call`);
  const steady = await rows(score(2, [undefined, sweep], { steady_writes: true }), 4);
  assert.ok(steady.writes / steady.list.length <= 8.2, `${steady.writes / steady.list.length} writes per call with steady_writes`);
});

test("steady_writes works with the volume ramp at the start", async () => {
  const plain = (steady) => score(2, []).replace("soft_start: false", `soft_start: true${steady ? "\n  steady_writes: true" : ""}`);
  const [a, b] = [(await rows(plain(false), 3)).list, (await rows(plain(true), 3)).list];
  assert.deepEqual(b.slice(1, 120), a.slice(0, 119));
  assert.ok(new Set(b.map((row) => Object.entries(row).find(([key]) => key.endsWith(":24"))?.[1])).size > 5, "the volume rises");
});

test("tables of SIDs belong to 1.8 and exclude the table of the score", () => {
  const with1 = (change) => { const document = YAML.parse(score(2, [steps])); change(document); return () => parseSidwave(YAML.stringify(document)); };
  assert.throws(with1((d) => { d.sidwave = "1.7"; }), /global_table/);
  assert.throws(with1((d) => { d.global_table = steps; }), /choose the global_table of the score or the ones of its sids/);
  assert.throws(with1((d) => { d.global_table = steps; delete d.sids[0].global_table; }), /give each entry of sids its own global_table/);
  assert.throws(with1((d) => { d.sids[0].global_table = { steps: [] }; }), /\$\.sids\[0\]\.global_table\.steps/);
  assert.throws(with1((d) => { d.sids[0].global_table = sweep; d.player.soft_start = true; }), /soft_start: false/);
});

test("the recovery gives each SID of a tune its own table", async () => {
  const cutoff = [(k) => 20 + k % 50, (k) => 200 - 2 * (k % 60)];
  const writes = [];
  for (let k = 0; k < 400; k++) {
    for (const sid of [0, 1]) {
      const values = [0, 20 + 4 * sid, 0, 8, k % 25 < 20 ? 0x21 : 0x20, 0x09, 0x95];
      values.forEach((value, reg) => writes.push(sid, reg, value, k * FRAME + 400 * sid + 10 * reg));
      [0, cutoff[sid](k), 0xf1, 0x1f].forEach((value, i) => writes.push(sid, 21 + i, value, k * FRAME + 400 * sid + 100 + 10 * i));
    }
  }
  const ir = buildIr(Float64Array.from(writes), { clock: "PAL", originCycle: 0, horizonCycles: 400 * FRAME });
  const recovered = recoverScore(ir, { audible: true, playPeriodCycles: FRAME, sids: [{ address: 0xd400 }, { address: 0xd420 }] });
  const { document, text } = withGlobalTable(ir, recovered);
  assert.equal(document.sids.length, 2);
  assert.ok(document.sids.every((sid) => sid.global_table.steps.length > 1));
  const { list } = await rows(text, 6);
  const keys = [...new Set(list.flatMap(Object.keys))].filter((key) => key.endsWith(":22"));
  keys.forEach((key, sid) => {
    const heard = list.slice(10, 200).map((row) => row[key]);
    const shift = [0, 1, 2, 3, 4, 5, 6].find((d) => heard.every((value, i) => value === cutoff[sid](i + 10 - d + 0)) || heard.every((value, i) => value === cutoff[sid](i + 10 + d)));
    assert.ok(shift !== undefined, `SID ${sid + 1} follows its own cutoff`);
  });
});
