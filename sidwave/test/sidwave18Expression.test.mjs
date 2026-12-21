// SIDWave 1.8 pitch, rhythm and ornament notation. The tests read the frequency and control registers that the compiled
// player writes on each call, or compare a notation with the same music written out.
import YAML from "yaml";
import { Cpu6502 } from "6502-toolkit/cpu6502";
import test from "#test/runner";
import assert from "#test/assert";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveToPrg, SIDWAVE_INIT_ADDRESS, SIDWAVE_PLAY_ADDRESS } from "../src/sidwaveCompiler.js";

const lead = { waveform: "saw", adsr: [0, 0, 15, 0] };
const score = (pattern, { inst = lead, more = {}, voice = {}, section = {} } = {}) => ({
  sidwave: "1.8", title: "t", tempo: 150, sids: [{ id: "sid1", address: "$D400", model: "8580" }], instruments: { a: inst },
  voices: [{ id: 1, instrument: "a", ...voice, patterns: { p: typeof pattern === "string" || Array.isArray(pattern) ? { length: 1, groove: pattern } : pattern } }],
  timeline: [{ bars: 1, layers: { v1: "p" }, ...section }], ...more,
});
const parse = (doc) => parseSidwave(YAML.stringify(doc));
const compile = (doc) => compileSidwaveToPrg(parse(doc));
const same = (a, b, message) => assert.deepEqual([...compile(a).prg], [...compile(b).prg], message);

/** Frequency in Hz and gate of the first channel on every player call. */
function play(doc) {
  const { prg, totalFrames } = compile(doc);
  const mem = new Uint8Array(0x10000);
  mem.set(prg.subarray(2), prg[0] | (prg[1] << 8));
  mem[1] = 0x37;
  const cpu = new Cpu6502(mem);
  cpu.call(SIDWAVE_INIT_ADDRESS);
  return Array.from({ length: totalFrames }, () => {
    cpu.call(SIDWAVE_PLAY_ADDRESS);
    return { hz: (mem[0xd400] | (mem[0xd401] << 8)) * 985248 / 16777216, gate: mem[0xd404] & 1, wave: mem[0xd404] >> 4 };
  });
}
const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);
const near = (actual, midi, message) => assert.ok(Math.abs(1200 * Math.log2(actual / hz(midi))) < 4, `${message ?? ""} ${actual.toFixed(2)} Hz, expected ${hz(midi).toFixed(2)}`);
const range = (calls) => [Math.min(...calls.map((c) => c.hz)), Math.max(...calls.map((c) => c.hz))];
/** The calls on which the gate opens. */
const attacks = (calls) => calls.flatMap((c, i) => c.gate && !(calls[i - 1]?.gate) ? [i] : []);

const attack = [{ wave: "noise", note: "C7", frames: 3 }, { wave: "tri", note: "+0" }];

test("vibrato, portamento and bend sound on relative wavetable steps after a fixed attack", () => {
  const vibrato = play(score("C4 ~ ~ ~", { inst: { ...lead, wavetable: attack, vibrato: { depth: 0.5, rate: 6 } } })).slice(10, 70);
  assert.ok(range(vibrato)[1] / range(vibrato)[0] > 2 ** (0.8 / 12), "the vibrato swings");
  const glide = play(score("(C4 E4) ~ ~", { inst: { ...lead, wavetable: attack, portamento: 12 } }));
  const middle = glide[26].hz;
  assert.ok(middle > hz(60) * 1.02 && middle < hz(64) * 0.98, "the glide passes between the notes");
  near(glide[45].hz, 64);
  const bend = play(score([{ note: "C4", len: 4, bend: { to: 2, frames: 20 } }], { inst: { ...lead, wavetable: attack } }));
  assert.ok(bend[10].hz > hz(60) && bend[10].hz < hz(62));
  near(bend[50].hz, 62);
});

test("a drum attack keeps the vibrato and the glide of its note", () => {
  const doc = score("k&C4 ~ ~ ~", { inst: { ...lead, vibrato: { depth: 0.5, rate: 6 } }, more: { kit: { k: "lib:kick" } } });
  const [low, high] = range(play(doc).slice(20, 70));
  assert.ok(high / low > 2 ** (0.8 / 12));
});

test("in a 1.7 score a relative step still holds its pitch", () => {
  const doc = { ...score("C4 ~ ~ ~", { inst: { ...lead, wavetable: attack, vibrato: { depth: 0.5, rate: 6 } } }), sidwave: "1.7" };
  const [low, high] = range(play(doc).slice(10, 70));
  assert.equal(low, high);
});

test("a wavetable that ends on a fixed pitch reports that its vibrato is silent, and a bend on it is an error", () => {
  const inst = { ...lead, wavetable: [{ note: "+0" }, { note: "C5" }], vibrato: { depth: 0.5, rate: 6 } };
  assert.ok(compile(score("C4 ~ ~ ~", { inst })).lint.some((finding) => finding.code === "MOD-DEAD"));
  assert.ok(!compile(score("C4 ~ ~ ~", { inst: { ...inst, wavetable: attack } })).lint.some((finding) => finding.code === "MOD-DEAD"));
  assert.throws(() => compile(score([{ note: "C4", len: 4, bend: { to: 2, frames: 20 } }], { inst })), /bar 1: .*wavetable of a ends on a fixed pitch/);
});

test("cents in a wavetable follow a slurred note and take vibrato", () => {
  const calls = play(score("(C4 E4) ~ ~", { inst: { ...lead, wavetable: [{ cents: -50, frames: 9 }] } }));
  near(calls[10].hz, 59.5);
  near(calls[40].hz, 63.5);
  const [low, high] = range(play(score("C4 ~ ~ ~", { inst: { ...lead, vibrato: { depth: 0.5, rate: 6 }, wavetable: [{ note: "+0", cents: -50 }] } })).slice(10, 70));
  assert.ok(high / low > 2 ** (0.8 / 12));
});
