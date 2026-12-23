// SPDX-License-Identifier: GPL-2.0-or-later
// SIDWave 1.8: the dictionaries of pulse table steps and of wavetable steps with their length.
import YAML from "yaml";
import test from "#test/runner";
import assert from "#test/assert";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveToPrg } from "../src/sidwaveCompiler.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { buildPulseDictionary } from "../src/sidwave18/pulseDictionary.js";
import { buildTimedWaveDictionary } from "../src/sidwave18/waveDictionary.js";
import { sharedEngine } from "./helpers/reconstructRoundTrip.mjs";

/** `count` instruments with pulse tables of `length` steps and wavetables, both made of few different steps. */
const score = (sidwave, { count = 12, length = 60, player = {}, wrap = false } = {}) => YAML.stringify({
  sidwave, title: "Pulse", tempo: 600, player: { soft_start: false, ...player },
  instruments: Object.fromEntries(Array.from({ length: count }, (_, n) => [`i${n}`, { waveform: "pulse", adsr: [0, 9, 9, 3],
    wavetable: Array.from({ length: 40 }, (_, k) => ({ wave: (n + k) % 3 ? "pulse" : "tri", note: `+${(n * 5 + k * 3) % 7}`, frames: 1 + (n + k) % 3 })),
    pulsetable: { ...(wrap && n % 2 ? { wrap: true } : {}), steps: Array.from({ length }, (_, k) => {
      const s = (n * 7919 + k * 104729 + n * k * 13) % 17;
      return { ...(s % 5 ? { add: 40 * s - 300 } : { set: 1500 + 100 * s }), frames: 1 + s % 3 };
    }), loop: n % 4 },
  }])),
  voices: [1, 2].map((id) => ({ id, instrument: "i0", patterns: { a: { length: 1, groove: Array.from({ length: 12 }, (_, n) => `C4@i${(n * id) % count}`) } } })),
  timeline: [{ bars: 3, layers: { v1: "a", v2: "a" } }],
});
/** The register writes in their order. */
async function writes(text, seconds = 5) {
  const sid = new Uint8Array(compileSidwaveBytes(parseSidwave(text), { format: "sid", loop: true }).bytes);
  const { records, count } = await sharedEngine().trace({ sid, seconds, clock: "PAL" });
  return Array.from({ length: count }, (_, i) => `${records[4 * i + 1]}=${records[4 * i + 2]}`);
}
const size = (text) => compileSidwaveToPrg(parseSidwave(text)).endAddress;

for (const [name, options] of [["one page of steps", { count: 3 }], ["several pages of steps", {}], ["wrapping tables", { wrap: true }]]) {
  test(`pulse tables play the same with the dictionary of 1.8 and need less memory: ${name}`, async () => {
    const [a, b] = await Promise.all(["1.7", "1.8"].map((version) => writes(score(version, options))));
    const n = Math.min(a.length, b.length);
    assert.ok(n > 2500, `${n} writes`);
    assert.equal(a.findIndex((write, i) => i < n && write !== b[i]), -1);
    assert.ok(size(score("1.7", options)) - size(score("1.8", options)) > (options.count === 3 ? 300 : 2000), `${size(score("1.7", options))} and ${size(score("1.8", options))}`);
  });
}

test("the dictionary of pulse steps also serves a score with more instruments than the player has columns for", async () => {
  // Init copies the columns of the further instruments, which reads the first step of each pulse table once more.
  // 1.7 cannot hold that many: it has 250, and 1.8 has 38 more whose notes follow the compared part.
  const many = (sidwave, count) => YAML.stringify({ sidwave, title: "Many", tempo: 300, player: { soft_start: false },
    instruments: Object.fromEntries(Array.from({ length: count }, (_, n) => [`i${n}`, { waveform: "pulse", adsr: [0, n % 16, (n >> 4) % 16, 3 + (n >> 8)], hard_restart: { frames: 0 },
      pulsetable: { steps: Array.from({ length: 40 }, (_, k) => ({ ...((n + k) % 5 ? { add: 40 * ((n + k) % 5) - 90 } : { set: 1500 }), frames: 1 + (n + k) % 3 })), loop: n % 4 } }])),
    voices: [{ id: 1, instrument: "i0", patterns: { a: { length: 0.25, groove: Array.from({ length: 240 }, (_, n) => `C4@i${n}`) }, b: { length: 0.25, groove: Array.from({ length: 48 }, (_, n) => `C4@i${(240 + n) % count}`) } } }],
    timeline: [{ bars: 15, layers: { v1: "a" } }, { bars: 3, layers: { v1: "b" } }] });
  const [a, b] = await Promise.all([writes(many("1.7", 250), 12), writes(many("1.8", 288), 12)]);
  const n = Math.min(a.length, b.length);
  assert.ok(n > 4500, `${n} writes`);
  assert.equal(a.findIndex((write, i) => i < n && write !== b[i]), -1);
});

test("steady writes send the values that the plain player sends, one call later", async () => {
  const last = (list) => { const state = new Map(), calls = []; for (const write of list) { const [register, value] = write.split("="); state.set(register, value); if (register === "24") calls.push([...state].sort().join()); } return calls; };
  const [plain, steady] = [last(await writes(score("1.8"))), last(await writes(score("1.8", { player: { steady_writes: true } })))];
  const shared = Math.min(plain.length, steady.length) - 1;
  assert.ok(shared > 200, `${shared} calls`);
  assert.equal(plain.findIndex((state, i) => i > 1 && i < shared && state !== steady[i + 1]), -1);
});

test("a dictionary is used only when it saves memory and its contents fit into one page", () => {
  const { contents, numbers } = buildPulseDictionary(Array.from({ length: 30 }, (_, t) => Array.from({ length: 20 }, (_, k) => [(t + k) % 9, 1, 0, 2])), 4);
  assert.equal(contents.length, 9);
  assert.deepEqual(contents[numbers[4][7]], [2, 1, 0, 2]);
  assert.equal(buildPulseDictionary([[[1], [2]]], 4), undefined);
  // Every step is another one.
  assert.equal(buildPulseDictionary(Array.from({ length: 2 }, (_, t) => Array.from({ length: 200 }, (_, k) => [t, k])), 9), undefined);
  assert.equal(buildTimedWaveDictionary(Array.from({ length: 4 }, (_, t) => Array.from({ length: 200 }, (_, k) => 100 * t + k % 100)), String, 8), undefined);
  assert.equal(buildTimedWaveDictionary(Array.from({ length: 4 }, (_, t) => Array.from({ length: 100 }, (_, k) => (t + k) % 10)), String, 8).pages.length, 1);
});

test("a waveform that a pattern sets lasts until the next wavetable step that sets one, also with the dictionary", async () => {
  // Every fifth step sets no waveform and is otherwise equal to one that sets the pulse of the instrument, and the overrides fall on steps of both kinds. 1.7 has no dictionary.
  const tune = (sidwave) => YAML.stringify({ sidwave, title: "Override", tempo: 300, player: { soft_start: false },
    instruments: Object.fromEntries([0, 1, 2, 3].map((n) => [`i${n}`, { waveform: "pulse", adsr: [0, 9, 9, 3],
      wavetable: Array.from({ length: 60 }, (_, k) => ({ ...((n + k) % 5 ? { wave: k % 2 ? "saw" : "pulse" } : {}), note: `+${(n + k) % 4}`, frames: 1 + (n + k) % 3 })) }])),
    voices: [{ id: 1, instrument: "i0", patterns: { a: { length: 1, groove: Array.from({ length: 16 }, (_, k) => k % 4 === 0 ? `C4@i${(k / 4) % 4}` : k % 2 ? { note: "~", set: { wave: "noise" } } : "~") } } }],
    timeline: [{ bars: 4, layers: { v1: "a" } }] });
  const [a, b] = await Promise.all(["1.7", "1.8"].map((version) => writes(tune(version))));
  const n = Math.min(a.length, b.length);
  assert.ok(n > 1000 && a.some((write) => write === "4=129"), `${n} writes`);
  assert.equal(a.findIndex((write, i) => i < n && write !== b[i]), -1);
  assert.ok(size(tune("1.7")) - size(tune("1.8")) > 500, `${size(tune("1.7"))} and ${size(tune("1.8"))}`);
});
