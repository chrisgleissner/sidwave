// SIDWave 1.8 pulse table steps with fractions: the player adds up 1/256 of a unit, and an audible recovery uses them.
import YAML from "yaml";
import test from "#test/runner";
import assert from "#test/assert";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { reconstructSid } from "../src/reconstruct/reconstruct.js";
import { sharedEngine } from "./helpers/reconstructRoundTrip.mjs";

const score = (pulsetable, version = "1.8") => ({
  sidwave: version, title: "Sweep", tempo: 125, sids: [{ id: "sid1", address: "$D400", model: "8580" }],
  instruments: { lead: { waveform: "pulse", adsr: [0, 0, 15, 0], hard_restart: { frames: 0 }, pulsetable } },
  voices: [{ id: 1, instrument: "lead", patterns: { a: { length: 4, groove: "A3" } } }],
  timeline: [{ bars: 1, layers: { v1: "a" } }],
});
const sid = (doc) => new Uint8Array(compileSidwaveBytes(parseSidwave(YAML.stringify(doc)), { format: "sid" }).bytes);

/** The pulse width of voice 1 behind each player call. */
async function widths(bytes, seconds = 1.6) {
  const { records, count, originCycle } = await sharedEngine().trace({ sid: bytes, seconds, sampleRate: 8000 });
  const calls = [];
  let low = 0, high = 0, last = -Infinity;
  for (let i = 0; i < count; i += 1) {
    const [reg, value, at] = [records[4 * i + 1], records[4 * i + 2], records[4 * i + 3] - originCycle];
    if (reg === 2) low = value; else if (reg === 3) high = value & 15; else continue;
    if (at - last > 5000) calls.push(0);
    last = at;
    calls[calls.length - 1] = high << 8 | low;
  }
  return calls;
}
/** Whether `expected` is a part of the widths. */
const contains = (played, expected) => played.some((_, i) => expected.every((value, k) => played[i + k] === value));

test("fractions of pulse steps add up, also downwards and across a new step", async () => {
  const played = await widths(sid(score([{ set: 1000 }, { add: 64.5, frames: 6 }, { add: -10.25, frames: 5 }, { add: 0, frames: 1 }])));
  const expected = [1000, 1064, 1129, 1193, 1258, 1322, 1387, 1376, 1366, 1356, 1346, 1335, 1335];
  assert.ok(contains(played, expected), played.slice(0, 20).join(","));
});

test("a set step starts the fraction, and wrap keeps it", async () => {
  const played = await widths(sid(score({ wrap: true, steps: [{ set: 4000.5 }, { add: 40.5, frames: 4 }, { add: 0, frames: 1 }] })));
  assert.ok(contains(played, [4000, 4041, 4081, 26, 66, 66]), played.slice(0, 12).join(","));
});

test("with steady_writes the calls that repeat a step add its fraction, also in a table of several pages", async () => {
  const doc = score({ wrap: true, steps: [{ set: 4000.5 }, { add: 40.375, frames: 8 }, { add: 0, frames: 1 }] });
  doc.player = { steady_writes: true };
  doc.instruments.lead.wavetable = [{ wave: "pulse", note: "+0", frames: 1 }];
  const expected = [4000, 4040, 4081, 25, 66, 106, 146, 187, 227, 227];
  let played = await widths(sid(doc));
  assert.ok(contains(played, expected), played.slice(0, 14).join(","));
  // Two more long tables fill the first page.
  for (const [name, sign] of [["x", 1], ["y", -1]]) doc.instruments[name] = { waveform: "pulse", wavetable: [{ wave: "saw", frames: 2 }, { wave: "pulse", frames: 1 }], pulsetable: [{ set: 2000 }, ...Array.from({ length: 200 }, (_, i) => ({ add: sign * (i % 7 + 1), frames: 1 }))] };
  doc.voices.push({ id: 2, instrument: "x", patterns: { a: { length: 2, groove: "A3 A3@y" } } });
  doc.timeline = [{ bars: 1, layers: { v1: "a", v2: "a" } }];
  played = await widths(sid(doc));
  assert.ok(contains(played, expected), played.slice(0, 14).join(","));
});

test("fractions need 1.8 and stay out of filter tables", () => {
  assert.throws(() => sid(score([{ set: 1000 }, { add: 1.5, frames: 6 }], "1.7")), /add/);
  assert.throws(() => sid(score([{ set: 1000.5 }], "1.7")), /set/);
  const filtered = score([{ set: 1000 }]);
  filtered.instruments.lead.filtertable = [{ cutoff: 500 }, { add: 1.5, frames: 4 }];
  assert.throws(() => sid(filtered), /add/);
});

test("an audible recovery writes a sweep between two whole speeds as one step and plays the same widths", async () => {
  const original = sid(score([{ set: 500.25 }, { add: 20.4, frames: 50 }, { add: -7.7, frames: 40 }]));
  const { score: text } = await reconstructSid(original, { engine: sharedEngine(), seconds: 1.9, audible: true });
  const steps = Object.values(YAML.parse(text).instruments).flatMap(({ pulsetable }) => pulsetable?.steps ?? []);
  assert.ok(steps.some(({ add }) => add && !Number.isInteger(add)), JSON.stringify(steps));
  assert.ok(steps.length < 12, `${steps.length} steps`);
  const [first, second] = [await widths(original, 1.5), await widths(sid(YAML.parse(text)), 1.5)];
  assert.ok(contains(second, first.slice(first.indexOf(500), first.indexOf(500) + 60)));
});

test("a recovered sweep that repeats has fractions as well", async () => {
  const original = sid(score({ loop: 1, steps: [{ set: 500 }, { add: 3.25, frames: 20 }, { add: -3.25, frames: 20 }] }));
  const { score: text } = await reconstructSid(original, { engine: sharedEngine(), seconds: 1.9, audible: true });
  const steps = Object.values(YAML.parse(text).instruments).flatMap(({ pulsetable }) => pulsetable?.steps ?? []);
  assert.ok(steps.some(({ add }) => add === 3.25) && steps.length < 12, JSON.stringify(steps));
});
