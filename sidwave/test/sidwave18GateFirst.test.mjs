// SPDX-License-Identifier: GPL-2.0-or-later
// SIDWave 1.8: `player.gate_first`, the order of the control register and the envelope of a voice within a call.
import YAML from "yaml";
import test from "#test/runner";
import assert from "#test/assert";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { reconstructSid, voiceOrder } from "../src/reconstruct/reconstruct.js";
import { judgeReplica } from "../src/replica/replica.js";
import { sharedEngine } from "./helpers/reconstructRoundTrip.mjs";

/** Two instruments with different envelopes play in turn, without a hard restart that would write the envelope earlier. */
const score = (player, extra = {}) => YAML.stringify({ sidwave: "1.8", tempo: 150, player: { soft_start: false, ...player }, ...extra,
  instruments: { a: { waveform: "pulse", adsr: [0, 1, 0, 0], hard_restart: { frames: 0 } }, b: { waveform: "pulse", adsr: [0, 2, 0, 5], hard_restart: { frames: 0 } } },
  voices: [{ id: 2, instrument: "a", patterns: { a: { length: 0.25, groove: "C4 E4@b G4 C5@b" } } }], timeline: [{ bars: 2, layers: { v2: "a" } }] });
const bytesOf = (text) => new Uint8Array(compileSidwaveBytes(parseSidwave(text), { format: "sid", loop: true }).bytes);

/** For each attack, whether the control register was written before attack/decay and sustain/release. */
async function orders(sid, seconds = 3) {
  const { records, count } = await sharedEngine().trace({ sid, seconds, clock: "PAL" });
  const list = [];
  let gate = 0;
  for (let i = 0; i < count; i += 1) {
    const [, register, value, cycle] = records.subarray(4 * i, 4 * i + 4);
    if (register !== 11) continue;
    if (value & 1 && !gate && cycle > 500_000) {
      const near = [12, 13].map((other) => {
        let best = Infinity;
        for (let k = Math.max(0, i - 30); k < Math.min(count, i + 30); k += 1) if (records[4 * k + 1] === other && Math.abs(records[4 * k + 3] - cycle) < Math.abs(best)) best = records[4 * k + 3] - cycle;
        return best;
      });
      list.push(near.map((distance) => distance > 0 && distance < 100));
    }
    gate = value & 1;
  }
  return list;
}

const variants = [["the plain player", {}, {}], ["steady writes", { steady_writes: true }, {}], ["two SIDs", {}, { sids: [{ id: "x", address: "$D400" }, { id: "y", address: "$D420" }] }]];
for (const [name, player, extra] of variants) test(`gate_first writes the control register before the envelope with ${name}`, async () => {
  const [first, last] = [await orders(bytesOf(score({ ...player, gate_first: true }, extra))), await orders(bytesOf(score(player, extra)))];
  assert.ok(first.length > 8 && first.every((order) => order.every(Boolean)), JSON.stringify(first));
  assert.ok(last.length > 8 && last.every((order) => !order.some(Boolean)), JSON.stringify(last));
});

test("gate_first is an option of 1.8 and takes a boolean or release", () => {
  assert.throws(() => parseSidwave(score({ gate_first: 1 })), /gate_first: expected true, false or release/);
  assert.throws(() => parseSidwave(score({ gate_first: "release" })), /gate_first: release needs steady_writes/);
  assert.throws(() => parseSidwave(score({ gate_first: true }).replace("1.8", "1.7")), /gate_first/);
});

test("the recovery keeps the order of the tune", { timeout: 120_000 }, async () => {
  const engine = sharedEngine();
  for (const gate_first of [true, false]) {
    const { score: yaml } = await reconstructSid(bytesOf(score({ gate_first })), { engine, seconds: 6, audible: true });
    assert.equal(YAML.parse(yaml).player.gate_first, gate_first ? true : undefined);
  }
});

/** For each gate-off with a new sustain/release in the same call, whether the control register was written first. */
async function endOrders(sid, seconds = 3) {
  const { records, count } = await sharedEngine().trace({ sid, seconds, clock: "PAL" });
  const list = [];
  let gate = 0, release = 0, off = -Infinity, changed = -Infinity;
  for (let i = 0; i < count; i += 1) {
    const [, register, value, cycle] = records.subarray(4 * i, 4 * i + 4);
    if (register === 11) {
      if (gate && !(value & 1)) { off = cycle; if (cycle - changed < 400) list.push(false); }
      gate = value & 1;
    } else if (register === 13 && value !== release) {
      if (!gate && cycle - off < 400) list.push(true);
      release = value;
      changed = cycle;
    }
  }
  return list;
}

test("the gate goes off after the new envelope, and before it with gate_first: release", { timeout: 120_000 }, async () => {
  // The default hard restart sets the envelope to 0 in the call in which the gate goes off.
  const tune = (gate_first) => score({ steady_writes: true, ...(gate_first ? { gate_first } : {}) }).replaceAll("frames: 0", "frames: 2");
  const engine = sharedEngine();
  for (const gate_first of [undefined, "release"]) {
    const sid = bytesOf(tune(gate_first)), ends = await endOrders(sid);
    assert.ok(ends.length > 4 && ends.every((first) => first === (gate_first === "release")), JSON.stringify(ends));
    const { score: yaml } = await reconstructSid(sid, { engine, seconds: 6, audible: true });
    assert.equal(YAML.parse(yaml).player.gate_first, gate_first);
    const again = await endOrders(bytesOf(yaml));
    assert.ok(again.length > 4 && again.every((first) => first === (gate_first === "release")), JSON.stringify(again));
  }
});

/** For each attack of voice 2, the cycles from the new sustain/release to the gate. */
async function gateDistances(sid, seconds = 3) {
  const { records, count } = await sharedEngine().trace({ sid, seconds, clock: "PAL" });
  const list = [];
  for (let i = 0, gate = 0, release = 0, changed = -Infinity; i < count; i += 1) {
    const [, register, value, cycle] = records.subarray(4 * i, 4 * i + 4);
    if (register === 11) {
      if (value & 1 && !gate && cycle - changed < 400) list.push(cycle - changed);
      gate = value & 1;
    } else if (register === 13 && value !== release) {
      release = value;
      changed = cycle;
    }
  }
  return list;
}

test("gate_last writes the gate behind the pitch and the pulse width, and the recovery keeps that", { timeout: 120_000 }, async () => {
  const engine = sharedEngine(), tune = (player) => bytesOf(score({ steady_writes: true, ...player }).replaceAll("frames: 0", "frames: 2"));
  for (const player of [{}, { gate_last: true }, { gate_first: "release" }, { gate_first: "release", gate_last: true }]) {
    const sid = tune(player), name = JSON.stringify(player), late = (distances) => distances.length > 4 && distances.every((cycles) => player.gate_last ? cycles > 40 && cycles < 63 : cycles < 24);
    const own = await gateDistances(sid);
    assert.ok(late(own), `${name}: ${own}`);
    const { score: yaml } = await reconstructSid(sid, { engine, seconds: 6, audible: true });
    assert.equal(YAML.parse(yaml).player.gate_last, player.gate_last, name);
    const again = await gateDistances(bytesOf(yaml));
    assert.ok(late(again), `${name}: ${again}`);
  }
});

test("a note with an attack of 1 begins 33 ms late with gate_last", async () => {
  // The judge names how long after the gate an attack begins. It compares the tune with one that has `gate_last: false`.
  const compared = async (gate_last) => {
    const text = YAML.stringify({ sidwave: "1.8", tempo: 150, player: { soft_start: false, steady_writes: true, gate_last }, instruments: { a: { waveform: "saw", adsr: [1, 9, 10, 10], hard_restart: { frames: 2 } } },
      voices: [{ id: 3, instrument: "a", patterns: { a: { length: 1, groove: "C4 E4 G4 C5" } } }], timeline: [{ bars: 2, layers: { v3: "a" } }] });
    const { report } = await judgeReplica({ bytes: bytesOf(text) }, { bytes: bytesOf(text.replace(/gate_last: \w+/, "gate_last: false")) }, { seconds: 3, engine: sharedEngine(), audioEngine: sharedEngine() });
    return report;
  };
  const [same, other] = [await compared(false), await compared(true)];
  assert.equal(same.score, 100);
  assert.ok(other.groups.some((group) => group.examples.some(({ original, replica }) => Number(/begins ([\d.]+) ms/.exec(original)?.[1]) > 30 && Number(/begins ([\d.]+) ms/.exec(replica)?.[1]) < 5)), JSON.stringify([other.score, other.audible, other.lag, other.groups]).slice(0, 700));
});

test("gate_last needs steady_writes and excludes gate_first: true", () => {
  assert.throws(() => parseSidwave(score({ gate_last: true })), /gate_last: needs steady_writes/);
  assert.throws(() => parseSidwave(score({ steady_writes: true, gate_last: 1 })), /gate_last: expected true or false/);
  assert.throws(() => parseSidwave(score({ steady_writes: true, gate_first: true, gate_last: true })), /gate_last: cannot be combined/);
});

/** The orders in which the calls of a tune write the voices (1 to 3) and the filter (F) of each SID, without repetitions. */
async function writeOrders(sid, seconds = 3) {
  const { records, count } = await sharedEngine().trace({ sid, seconds, clock: "PAL" });
  const orders = new Set(), now = new Map(), last = new Map();
  for (let i = 0; i < count; i += 1) {
    const [chip, register, , cycle] = records.subarray(4 * i, 4 * i + 4), part = register > 20 ? "F" : String(1 + Math.floor(register / 7));
    if (cycle < 500_000 || register > 24) continue;
    if (cycle - (last.get(chip) ?? cycle) > 1200) { orders.add(now.get(chip)); now.set(chip, ""); }
    last.set(chip, cycle);
    if (now.has(chip) && !now.get(chip).includes(part)) now.set(chip, now.get(chip) + part);
  }
  orders.delete(undefined);
  return [...orders];
}

const writeCases = [[undefined, "123F"], [[3, 2, 1, "filter"], "321F"], [["filter", 3, 2, 1], "F321"], [["filter", 1, 2, 3], "F123"], [[2, 1, 3, "filter"], "213F"]];
test("write_order sets the order of the voices and the filter, and the recovery keeps an order of the voices", { timeout: 120_000 }, async () => {
  for (const [write_order, name] of writeCases) {
    const sid = bytesOf(score({ steady_writes: true, ...(write_order ? { write_order } : {}) }));
    assert.deepEqual(await writeOrders(sid), [name]);
    const { score: yaml } = await reconstructSid(sid, { engine: sharedEngine(), seconds: 6, audible: true });
    const other = write_order && !name.includes("123");
    assert.deepEqual(YAML.parse(yaml).player.write_order, other ? write_order : undefined, name);
    assert.deepEqual(await writeOrders(bytesOf(yaml)), [other ? name : "123F"]);
  }
});

test("write_order holds for a player of several SIDs that writes only what changed", async () => {
  const sids = { sids: [{ id: "x", address: "$D400" }, { id: "y", address: "$D420" }] };
  for (const [write_order, name] of writeCases.slice(1)) {
    const seen = await writeOrders(bytesOf(score({ steady_writes: true, write_order }, sids)));
    assert.ok(seen.length > 0 && seen.every((order) => order === name || order === name.replace("F", "")), `${name}: ${seen}`);
  }
});

test("write_order can mix the voices of several SIDs, and the recovery keeps that", { timeout: 120_000 }, async () => {
  const sids = { sids: [{ id: "x", address: "$D400" }, { id: "y", address: "$D420" }] }, engine = sharedEngine();
  const voicesOf = async (sid) => {
    const { records, count } = await engine.trace({ sid, seconds: 3, clock: "PAL" });
    const calls = new Map();
    let first = Infinity, last = -Infinity, order = [];
    for (let i = 0; i < count; i += 1) first = Math.min(first, records[4 * i]);
    for (let i = 0; i < count; i += 1) {
      const [chip, register, , cycle] = records.subarray(4 * i, 4 * i + 4), voice = 3 * (chip - first) + 1 + Math.floor(register / 7);
      if (cycle < 500_000 || register > 20) continue;
      if (cycle - last > 1200) { if (order.length) calls.set(order.join(""), true); order = []; }
      last = cycle;
      if (!order.includes(voice)) order.push(voice);
    }
    return [...calls.keys()];
  };
  for (const [write_order, name] of [[[3, 6, 2, 5, 1, 4, "filter"], "362514"], [["filter", 4, 5, 6, 1, 2, 3], "456123"], [[3, 2, 1, "filter"], "321654"], [undefined, "123456"]]) {
    const sid = bytesOf(score({ steady_writes: true, ...(write_order ? { write_order } : {}) }, sids));
    // The first call after the limit can be cut.
    assert.deepEqual((await voicesOf(sid)).filter((order) => order.length === 6), [name]);
    const { score: yaml } = await reconstructSid(sid, { engine, seconds: 6, audible: true });
    assert.deepEqual(YAML.parse(yaml).player.write_order, write_order, name);
  }
  assert.throws(() => parseSidwave(score({ steady_writes: true, write_order: [3, 6, 2, 5, 1, 4, "filter"] })), /write_order: expected 1, 2 and 3, or the voices of all SIDs/);
});

test("write_order needs steady_writes, all voices, and the filter at one end", () => {
  assert.throws(() => parseSidwave(score({ write_order: [3, 2, 1, "filter"] })), /write_order: needs steady_writes/);
  for (const write_order of ["321", [3, 2, 1], [3, 3, 1, "filter"], [1, "filter", 2, 3], [3, 2, 1, "volume"]]) assert.throws(() => parseSidwave(score({ steady_writes: true, write_order })), /write_order: expected 1, 2 and 3/);
});

test("the order of the voices is only taken from enough calls that agree", () => {
  // Each call writes the first register of the named voices; 0 stands for the filter.
  const trace = (...calls) => {
    const records = calls.flatMap((call, i) => [...call].flatMap((part, k) => [1, part === "0" ? 23 : 7 * (part - 1), 0, 20_000 * i + 60 * k]));
    return { records, count: records.length / 4 };
  };
  assert.deepEqual(voiceOrder(trace(...Array(60).fill("0321"))), ["filter", 3, 2, 1]);
  assert.deepEqual(voiceOrder(trace(...Array(40).fill("0321"), ...Array(41).fill("3210"))), [3, 2, 1, "filter"]);
  assert.equal(voiceOrder(trace(...Array(40).fill("321"))), undefined);
  assert.equal(voiceOrder(trace(...Array(40).fill("321"), ...Array(40).fill("213"))), undefined);
  assert.equal(voiceOrder(trace(...Array(60).fill("0123"))), undefined);
});

test("write_gap sets the time between the voices, and the recovery takes it from a tune with several SIDs", { timeout: 180_000 }, async () => {
  const engine = sharedEngine();
  /** The times from the pitch of one voice to that of the next, over all SIDs. */
  const distances = async (sid) => {
    const { records, count } = await engine.trace({ sid, seconds: 3, clock: "PAL" }), list = [];
    for (let i = 0, last = -Infinity; i < count; i += 1) {
      const [, register, , cycle] = records.subarray(4 * i, 4 * i + 4);
      if (cycle < 500_000 || register > 20 || register % 7 !== 1) continue;
      if (cycle - last < 1200) list.push(cycle - last);
      last = cycle;
    }
    return list.sort((a, b) => a - b);
  };
  const middle = (list) => list[list.length >> 1], two = { sids: [{ id: "x", address: "$D400" }, { id: "y", address: "$D420" }] };
  // Every way to lay out the writes: with gates that go off on their own, with a restart inside the call and with the filter first.
  for (const others of [{}, two]) for (const player of [{}, { gate_first: "release" }, { gate_last: true }, { write_order: ["filter", 3, 2, 1] }]) for (const write_gap of [80, 137, 206, 600]) {
    const list = await distances(bytesOf(score({ steady_writes: true, write_gap, ...player }, others)));
    assert.ok(list.length > 100 && Math.abs(middle(list) - write_gap) <= 2, `${JSON.stringify(player)} ${write_gap}: ${middle(list)}`);
  }
  assert.ok(middle(await distances(bytesOf(score({ steady_writes: true }, two)))) < 80);
  // Both SIDs start the same notes.
  const tune = { ...YAML.parse(score({ steady_writes: true, write_gap: 230 }, two)), instruments: { a: { waveform: "tri", adsr: [0, 6, 4, 3] } },
    voices: [3, 4].map((id) => ({ id, instrument: "a", patterns: { a: { length: 0.5, groove: "C6 G5 C6 E5" } } })), timeline: [{ bars: 4, layers: { v3: "a", v4: "a" } }] };
  const { score: yaml } = await reconstructSid(bytesOf(YAML.stringify(tune)), { engine, seconds: 6, audible: true });
  const found = YAML.parse(yaml).player.write_gap;
  assert.ok(Math.abs(found - 230) < 45, `write_gap ${found}`);
});

test("write_gap needs steady_writes and a time that a call can hold", () => {
  assert.throws(() => parseSidwave(score({ write_gap: 200 })), /write_gap: needs steady_writes/);
  for (const write_gap of [79, 601, 100.5, "wide"]) assert.throws(() => parseSidwave(score({ steady_writes: true, write_gap })), /write_gap/);
});
