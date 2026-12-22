// The recovery can find more instruments than the player holds. `fitCompilerBudgets` must then merge the instruments that
// sound most alike, not strip the tables of the rarest ones, and every reference must stay valid.
import YAML from "yaml";
import test from "#test/runner";
import assert from "#test/assert";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { fitCompilerBudgets } from "../src/reconstruct/recover.js";

const COUNT = 270;
const compile = (doc) => compileSidwaveBytes(parseSidwave(YAML.stringify(doc)), { format: "sid", loop: true });

function overfull() {
  const instruments = {};
  // 135 pairs: the second of a pair differs from the first only by one pulse width step of 4.
  for (let i = 0; i < COUNT; i += 1) {
    const pair = i >> 1;
    instruments[`i${i}`] = { waveform: "pulse", adsr: [0, 4, 8, 2], hard_restart: { frames: 0 },
      wavetable: [{ wave: "pulse", note: `+${pair % 12}`, frames: 1 }, { wave: "pulse", note: `+${Math.floor(pair / 12)}`, frames: 1 }],
      pulsetable: { steps: [{ set: 1000 + 20 * pair + 4 * (i & 1), frames: 1 }] } };
  }
  const names = Object.keys(instruments);
  const groove = names.map((name) => `C4@${name}`);
  groove[1] = { note: "C4", inst: "i1" };
  return { sidwave: "1.8", tempo: 120, instruments, voices: [{ id: 1, instrument: "i0", patterns: { a: { length: 0.25, groove } } }], timeline: [{ bars: Math.ceil(COUNT / 16), layers: { v1: "a" } }] };
}

test("a score with too many instruments merges near duplicates and keeps every table", () => {
  const doc = overfull();
  assert.throws(() => compile(doc), /more than 255 distinct/);
  const usage = new Map(Object.keys(doc.instruments).map((name) => [name, 1]));
  const changed = fitCompilerBudgets(doc, usage);
  assert.doesNotThrow(() => compile(doc));
  assert.ok(changed >= COUNT - 255 && changed <= COUNT - 250, `${changed} notes changed`);
  assert.equal(Object.keys(doc.instruments).length, COUNT - changed);
  // Both members of a pair play the same pitches, so no pair may be lost.
  assert.equal(new Set(Object.values(doc.instruments).map((i) => JSON.stringify(i.wavetable))).size, COUNT / 2);
  assert.ok(Object.values(doc.instruments).every((i) => i.wavetable && i.pulsetable));
});
