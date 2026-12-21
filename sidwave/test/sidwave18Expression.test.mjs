// SIDWave 1.8 pitch, rhythm and ornament notation. The tests read the frequency and control registers that the compiled
// player writes on each call, or compare a notation with the same music written out.
import { readFileSync } from "node:fs";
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

test("cents of a note, of an instrument and of a scale shift the pitch, in text and as a field", () => {
  const calls = play(score("E4+30c E4-50c E4 -"));
  near(calls[10].hz, 64.3);
  near(calls[30].hz, 63.5);
  near(calls[50].hz, 64);
  same(score("E4-50c - - -"), score([{ note: "E4", cents: -50 }, "-", "-", "-"]));
  near(play(score("E4+30c - - -", { inst: { ...lead, detune: -20 } }))[10].hz, 64.1);
  const scale = play(score("E4 C4 E5 B3", { more: { tuning: { cents: { E: -50, B: 20 } } } }));
  [63.5, 60, 75.5, 59.2].forEach((midi, i) => near(scale[10 + 20 * i].hz, midi, `beat ${i + 1}`));
});

test("a note with cents takes chords, vibrato and glides like a semitone", () => {
  const arp = play(score("E4-50c - - -", { inst: { ...lead, wavetable: [{ note: "+0" }, { note: "+7" }], loop: 0 } }));
  near(arp[4].hz, 63.5);
  near(arp[5].hz, 70.5);
  const [low, high] = range(play(score("E4-50c ~ ~ ~", { inst: { ...lead, vibrato: { depth: 0.5, rate: 6 } } })).slice(10, 70));
  near(low, 63); near(high, 64);
  const glide = play(score("(E4-50c E4+50c) ~ ~", { inst: { ...lead, portamento: 12 } }));
  near(glide[19].hz, 63.5); near(glide[45].hz, 64.5);
  assert.ok(glide[26].hz > hz(63.6) && glide[26].hz < hz(64.4));
});

test("a voice detune and cents add up", () => {
  near(play(score("E4-50c - - -", { voice: { detune: 10 } }))[10].hz, 63.6);
});

test("too many pitches with cents are an error that names the limit", () => {
  const groove = Array.from({ length: 16 }, (_, i) => [{ note: "C2", cents: i + 1 }, { note: "C4", cents: i + 1 }]).flat();
  assert.throws(() => compile(score({ length: 0.5, groove }, { section: { bars: 4 } })), /holds 160/);
});

test("tuplets, note lengths and fractions last what they say", () => {
  same(score("[C4 D4 E4] C4*1.5 D4*1/2 -"), score([{ note: "C4", len: "1/3" }, { note: "D4", len: "1/3" }, { note: "E4", len: "1/3" }, { note: "C4", len: 1.5 }, { note: "D4", len: 0.5 }, "-"]));
  same(score("[C4 D4 E4]*2 E4*2"), score([...["C4", "D4", "E4"].map((note) => ({ note, len: "2/3" })), { note: "E4", len: 2 }]));
  // The rest of three steps and the tie of two steps are written out in the second score.
  same(score({ length: 0.5, groove: "C4 -*3 | D4 ~*2 -" }, { more: { meter: "2/4" }, section: { bars: 2 } }), score({ length: 0.5, groove: "C4 - - - | D4 ~ ~ -" }, { more: { meter: "2/4" }, section: { bars: 2 } }));
  same(score({ length: "1/3", groove: "C4 D4 E4 C4*6 | -*9" }, { more: { meter: 3 }, section: { bars: 2 } }),
    score({ length: 1, groove: "[C4 D4 E4] C4*2 | - - -" }, { more: { meter: 3 }, section: { bars: 2 } }));
  // Decimals that round a third count as the third, so the bar adds up; a bar line may also open and close the text.
  assert.doesNotThrow(() => compile(score("| [C4 D4 E4] C4 D4 E4 |")));
  assert.doesNotThrow(() => compile(score([...["C4", "D4", "E4"].map((note) => ({ note, len: 0.333333 })), "C4", "|", "-", "-", "-", "-"].filter((e) => e !== "|").slice(0, 6))));
  const triplet = parse(score({ length: 0.333, groove: "C4 D4 E4 F4 G4 A4 B4 C5 D5 E5 F5 G5 |" }));
  assert.equal(triplet.voices[0].patterns.p.length, 1 / 3);
  const rounded = [0.333333, 0.333333, 0.333334].map((len) => ({ note: "C4", len }));
  same(score([...rounded, "D4 E4 F4 |"]), score("[C4 C4 C4] D4 E4 F4 |"), "decimals that add up to a beat");
});

test("grace notes, trills and rolls stay inside the note", () => {
  const grace = play(score("{D4 E4}C4 - - -"));
  assert.deepEqual(attacks(grace).length, 1);
  near(grace[1].hz, 62); near(grace[4].hz, 64); near(grace[10].hz, 60);
  same(score("{D4 E4}C4 - - -"), score([{ note: "C4", grace: ["D4", "E4"] }, "-", "-", "-"]));
  const trill = play(score([{ note: "C4", trill: { to: "+2", rate: 5 }, len: 2 }, "-*2"]));
  assert.equal(attacks(trill).length, 1);
  near(trill[2].hz, 60); near(trill[6].hz, 62); near(trill[38].hz, 60);
  const roll = play(score([{ note: "C4", roll: 4, len: 2 }, "-*2"], { inst: { ...lead, hard_restart: { frames: 1 } } }));
  assert.deepEqual(attacks(roll).map((call) => call - attacks(roll)[0]), [0, 10, 20, 30]);
  same(score([{ note: "h", roll: 3 }, "-*3"], { more: { kit: { h: "lib:hat" } } }), score("[h h h] -*3", { more: { kit: { h: "lib:hat" } } }));
  assert.throws(() => compile(score([{ note: "C4", roll: 3, trill: "D4" }, "-*3"])), /one of roll, trill and bend/);
});

test("a bend follows its points, takes fractions of a semitone and continues a tie", () => {
  const calls = play(score([{ note: "D4", len: 4, bend: [{ to: "E4", beats: 1 }, { to: "E4", beats: 1 }, { to: -0.5, beats: 1 }] }]));
  assert.equal(attacks(calls).length, 1);
  assert.ok(calls[10].hz > hz(62.5) && calls[10].hz < hz(63.5));
  near(calls[20].hz, 64); near(calls[38].hz, 64); near(calls[60].hz, 61.5); near(calls[78].hz, 61.5);
  const tied = play(score(["D4", "~", { note: "~", len: 2, bend: { to: "F4+30c", beats: 1 } }]));
  assert.equal(attacks(tied).length, 1);
  near(tied[38].hz, 62); near(tied[61].hz, 65.3);
  same(score([{ note: "D4", len: 4, bend: { to: 2, frames: 20 } }]), score([{ note: "D4", len: 4, bend: { to: "E4", frames: 20 } }]));
  assert.throws(() => compile(score([{ note: "D4", len: 1, bend: { to: "E4", beats: 2 } }, "-*3"])), /longer than the note/);
  assert.throws(() => compile(score([{ note: "~", bend: { to: "E4", beats: 1 } }, "-*3"])), /needs a note before it/);
});

test("feel, late and the swing of a pattern or voice move note starts", () => {
  const starts = (pattern, options) => attacks(play(score(pattern, options)));
  const straight = starts("C4 C4 C4 C4");
  assert.deepEqual(starts({ length: 1, feel: [0, 3, -2, 1], groove: "C4 C4 C4 C4" }).map((call, i) => call - straight[i]), [0, 3, -2, 1]);
  assert.deepEqual(starts("C4 C4 C4 C4", { voice: { feel: [0, 3, -2, 1] } }), starts({ length: 1, feel: [0, 3, -2, 1], groove: "C4 C4 C4 C4" }));
  assert.deepEqual(starts(["C4", { note: "C4", late: 3 }, "C4", "C4"]).map((call, i) => call - straight[i]), [0, 3, 0, 0]);
  const eighths = { length: 0.5, groove: "C4 C4 C4 C4 C4 C4 C4 C4" };
  const more = { swing_unit: 0.5 };
  assert.deepEqual(starts({ ...eighths, swing: 0.6 }, { more }), starts(eighths, { more: { ...more, swing: 0.6 } }), "the same swing as the one of the song");
  assert.deepEqual(starts({ ...eighths, swing: 0.5 }, { more: { ...more, swing: 0.6 } }), starts(eighths), "the swing of a pattern replaces the one of the song");
  const kit = { h: "lib:hat" };
  assert.deepEqual(starts({ length: 1, feel: [0, 2], drums: { steps: "hhhh" } }, { more: { kit } }), starts({ length: 1, feel: [0, 2], groove: "h h h h" }, { more: { kit } }));
  assert.deepEqual(starts(["C4", "D4", { note: "E4", late: 2, legato: true }, "-"]).length, 2, "a slur stays a slur when its note is late");
});

test("gate_off of an instrument or pattern shortens every note and yields on short ones", () => {
  const sounding = (doc) => play(doc).filter((call) => call.gate).length;
  same(score("C4 C4 C4 C4", { inst: { ...lead, gate_off: 9 } }), score(["C4", "C4", "C4", "C4"].map((note) => ({ note, gate_off: 9 }))));
  same(score({ length: 1, gate_off: 9, groove: "C4 C4 C4 C4" }), score("C4 C4 C4 C4", { inst: { ...lead, gate_off: 9 } }));
  assert.ok(sounding(score("C4 C4 C4 C4", { inst: { ...lead, gate_off: 9 } })) < sounding(score("C4 C4 C4 C4")));
  assert.doesNotThrow(() => compile(score({ length: 0.25, groove: "C4 C4 -*14" }, { inst: { ...lead, gate_off: 9 } })));
});

test("a fermata holds every voice, and a tempo change can name its start", () => {
  const voices = (first) => ({ voices: [
    { id: 1, instrument: "a", patterns: { p: { length: 1, groove: first } } },
    { id: 2, instrument: "a", patterns: { q: { length: 0.5, groove: "C3 D3 E3 F3 G3 A3 B3 C4" } } }],
  timeline: [{ bars: 1, layers: { v1: "p", v2: "q" } }] });
  const plain = compile(score("", { more: voices(["C4", "D4", "E4", "F4"]) }));
  const held = compile(score("", { more: voices(["C4", { note: "D4", fermata: 1.5 }, "E4", "F4"]) }));
  assert.equal(held.totalFrames - plain.totalFrames, 30, "1.5 beats at 150 BPM");
  const calls = play(score(["C4", { note: "D4", fermata: 1.5 }, "E4", "F4"]));
  near(calls[60].hz, 62); near(calls[75].hz, 64);
  assert.throws(() => compile(score([{ note: "C4", fermata: 1, len: 4 }], { more: { tempo: { frames: [6], row: 0.25 } } })), /tempo in BPM/);
  const frames = (tempo) => compile(score("C4 D4 E4 F4", { section: { tempo } })).totalFrames;
  assert.equal(frames({ from: 150, to: 75 }), frames({ to: 75 }));
  assert.ok(frames({ from: 75, to: 150 }) > frames(150) && frames({ from: 75, to: 150 }) < frames(75));
});

test("any time signature over 2, 4, 8 or 16 counts its bars", () => {
  for (const [meter, beats] of [["11/8", 5.5], ["5/8", 2.5], ["7/4", 7], ["15/16", 3.75], [{ sig: "10/8", groups: [3, 2, 2, 3] }, 5]]) {
    const doc = score({ length: 0.25, groove: `C4*${beats * 4}` }, { more: { meter } });
    assert.equal(parse(doc).song.meter, beats);
    assert.throws(() => parse(score({ length: 0.25, groove: `C4*${beats * 4 - 1} |  -` }, { more: { meter } })), new RegExp(`needs ${beats} beats per bar`));
  }
  assert.deepEqual(parse(score({ length: 0.5, groove: "C4*11" }, { more: { meter: "11/8" } })).song.meterSig.groups, [2, 2, 2, 2, 3]);
  assert.throws(() => parse(score("C4*4", { more: { meter: "4/3" } })), /1 to 32 over 2, 4, 8 or 16/);
});

test("a 1.7 score that uses the notation is told to change the version", () => {
  const cases = [
    score("E4+30c - - -"), score("[C4 D4 E4] - - -"), score("{D4}C4 - - -"), score("C4*4"), score([{ note: "C4", roll: 2 }, "-", "-", "-"]),
    score("C4 - - -", { voice: { swing: 0.6 } }), score("C4 - - -", { inst: { ...lead, detune: 5 } }), score("C4 - - -", { more: { meter: "11/8" } }),
    score("C4 - - -", { more: { tuning: { cents: { E: -50 } } } }), score("C4 - - -", { section: { tempo: { from: 90, to: 120 } } }),
    score([{ note: "C4", len: 4, bend: [{ to: "D4", beats: 1 }] }]), score([{ note: "C4", len: "1/3" }]),
  ];
  for (const doc of cases) assert.throws(() => parse({ ...doc, sidwave: "1.7" }), /need sidwave: 1\.8/, JSON.stringify(doc.voices));
});

test("errors name the layer, the note and the way out", () => {
  assert.throws(() => parse(score("C4 D4 E4", { section: { bars: undefined } })), /layer v1 plays "p", which lasts 3 beats; that is not a whole number of bars of 4 beats/);
  assert.throws(() => parse(score("(C4 D4)! - -")), /! stands alone; it belongs to one note/);
  assert.throws(() => compile(score({ length: 0.0625, groove: "E4 F4 -*62" }, {})), /E4 in bar 1 v1 lasts \d+ player call/);
});

test("slices of a sample are equal parts, start_ms and end_ms cut it, and reverse turns it round", () => {
  const defs = (samples) => parse(score("C4 - - -", { more: { samples: { rate: 4000, triggers: [{ sample: "b", bar: 1 }], ...samples } } })).samples.defs;
  const nibbles = (sample) => [...sample.data].flatMap((byte) => [byte & 15, byte >> 4]).slice(0, sample.sampleCount);
  const whole = nibbles(defs({ defs: { b: { hex: "0123456789ABCDEF" } } }).get("b"));
  const sliced = defs({ defs: { b: { hex: "0123456789ABCDEF", slices: 4 } }, triggers: [{ sample: "b.2", bar: 1 }, { sample: "b.4", bar: 1, beat: 3 }] });
  assert.deepEqual([...sliced.keys()], ["b.2", "b.4"], "only the parts that play take memory");
  assert.deepEqual(nibbles(sliced.get("b.2")), whole.slice(4, 8));
  assert.deepEqual(nibbles(defs({ defs: { b: { hex: "0123456789ABCDEF", start_ms: 1, end_ms: 2 } } }).get("b")), whole.slice(4, 8));
  assert.deepEqual(nibbles(defs({ defs: { b: { hex: "0123456789ABCDEF", reverse: true } } }).get("b")), [...whole].reverse());
  assert.throws(() => defs({ defs: { b: { hex: "0123", slice: "5/4" } } }), /slice must name one of/);
  const long = defs({ method: "oscillator", rate: 7800, defs: { b: { kit: "kick", slices: 2 } }, triggers: [{ sample: "b.1", bar: 1 }, { sample: "b.2", bar: 1, beat: 3 }] });
  assert.ok(long.get("b.1").stats.peak > 2 * long.get("b.2").stats.peak, "the quiet end of a drum stays quiet");
});

test("every example of the draft section compiles", () => {
  const text = readFileSync(new URL("../data/sound/sidwave-1.8-expression.md", import.meta.url), "utf8");
  const examples = [...text.matchAll(/```yaml\n([\s\S]*?)```/g)].map((match) => match[1]);
  assert.ok(examples.length >= 8);
  for (const example of examples) assert.doesNotThrow(() => compileSidwaveToPrg(parseSidwave(example)), example.slice(0, 60));
});

test("messages name the instrument, the pitch and the way out", () => {
  const high = { ...lead, wavetable: [{ note: "+24", cents: 10 }] };
  assert.throws(() => compile(score("B6 - - -", { inst: high })), /outside the playable SID frequency range on PAL: .* while B6 plays; the highest note is/);
  const bare = score("C2 - - -", { more: { instruments: { a: { extends: "lib:filter_bass" } } } });
  delete bare.sids;
  assert.throws(() => compile(bare), /instrument "a" has a cutoff in Hz, of its own or from the instrument it extends: declare sids\[\]\.model/);
  assert.throws(() => compile(score("c - - -", { more: { kit: { c: "lib:clap" } } })), /name a clap or cymbal for example p, x or z/);
});
