// At a high `call_rate` a slow player call can last longer than the time between two calls. The player then makes up the
// call whose timer interrupt was lost, so that the song keeps its tempo.
import YAML from "yaml";
import test from "#test/runner";
import assert from "#test/assert";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { sharedEngine } from "./helpers/reconstructRoundTrip.mjs";

const PAL = 985_248;
/** Notes on three voices in the same call, with tables that move in every call. */
const score = (rate, start, vibrato = true) => YAML.stringify({ sidwave: "1.8", tempo: 180, call_rate: rate, cpu: "turbo", player: { soft_start: false, ...(start ? { start: [[{ reg: "$D418", value: 15 }], []] } : {}) },
  instruments: { a: { waveform: "pulse", adsr: [0, 2, 8, 2], hard_restart: { frames: 1 }, ...(vibrato ? { vibrato: { depth: 1, rate: 3 } } : {}),
    wavetable: Array.from({ length: 12 }, (_, i) => ({ wave: "pulse", note: `+${i}`, calls: 1 })),
    pulsetable: { loop: 1, steps: [{ set: 1000, calls: 1 }, { add: 7, calls: 1 }, { add: -5, calls: 1 }] } } },
  voices: [1, 2, 3].map((id) => ({ id, instrument: "a", patterns: { a: { length: 0.25, groove: Array(16).fill("C4").join(" ") } } })),
  timeline: [{ bars: 4, layers: { v1: "a", v2: "a", v3: "a" } }] });

/** Times of the gate-on writes of voice 1 in seconds. */
async function onsets(rate, seconds, start = false, vibrato = true) {
  const { bytes } = compileSidwaveBytes(parseSidwave(score(rate, start, vibrato)), { format: "sid", loop: true });
  const { records, count } = await sharedEngine().trace({ sid: new Uint8Array(bytes), seconds, clock: "PAL" });
  const out = [];
  let gate = 0;
  for (let i = 0; i < count; i++) {
    if (records[4 * i + 1] !== 4) continue;
    const on = records[4 * i + 2] & 1;
    if (on && !gate) out.push(records[4 * i + 3] / PAL);
    gate = on;
  }
  return out;
}

test("a song at 400 calls per second keeps its tempo when several calls in a row take too long", async () => {
  const times = await onsets(400.5, 5, false, false);
  const late = times.at(-1) - times[0] - (times.length - 1) * (60 / 180 / 4);
  assert.ok(times.length > 55 && Math.abs(late) < 0.004, `${(late * 1000).toFixed(1)} ms late after ${times.length} notes`);
});

for (const start of [false, true]) test(`a song ${start ? "with start-up writes " : ""}keeps its tempo when single calls take longer than the time between two calls`, async () => {
  // One note lasts a quarter of a beat: 60 / 180 / 4 seconds.
  const times = await onsets(200.5, 5, start);
  assert.ok(times.length > 50, `${times.length} notes`);
  const late = times.at(-1) - times[0] - (times.length - 1) * (60 / 180 / 4);
  assert.ok(Math.abs(late) < 0.004, `${(late * 1000).toFixed(1)} ms late after ${times.length} notes`);
});
