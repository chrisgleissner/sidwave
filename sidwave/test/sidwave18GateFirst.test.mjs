// SPDX-License-Identifier: GPL-2.0-or-later
// SIDWave 1.8: `player.gate_first`, the order of the control register and the envelope of a voice within a call.
import YAML from "yaml";
import test from "#test/runner";
import assert from "#test/assert";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { reconstructSid } from "../src/reconstruct/reconstruct.js";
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
