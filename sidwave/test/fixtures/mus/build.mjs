// Builds the hand-made Compute! Sidplayer fixtures of this directory. Every file is written from the command words of the
// published format description, not produced by any Sidplayer tool, so none of it is third-party content.
// Regenerate the files with: node test/fixtures/mus/build.mjs
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const DURATION = { w: 0x08, h: 0x0c, q: 0x10, e: 0x14, s: 0x18, t: 0x1c, x: 0x20, u: 0x04, v: 0x24 };
const STEP = { C: 1, D: 2, E: 3, F: 4, G: 5, A: 6, B: 7 };

/** A note word: `name` is like "C4", "F#3", "Bb2", or "R" for a rest; `length` is one of w h q e s t x (whole to 64th), u (utility) or v (utility voice). */
export function note(name, length, { dot = 0, triplet = false, tie = false } = {}) {
  let first = DURATION[length];
  if (dot === 1 && length !== "x") first |= 0x20;
  if (dot === 2) first |= 0xa0;
  if (triplet) first |= 0x80;
  if (tie) first |= 0x40;
  if (name === "R") return [first, 0x00];
  const match = /^([A-G])([#b]?)(\d)$/.exec(name);
  if (!match) throw new Error(`bad note ${name}`);
  const accidental = match[2] === "#" ? 1 : match[2] === "b" ? 3 : 2;
  return [first, (accidental << 6) | ((7 - Number(match[3])) << 3) | STEP[match[1]]];
}
/** A double sharp or double flat (accidental bits 00). */
export function doubleAccidental(name, length) {
  const [first, second] = note(name, length);
  return [first, second & 0x3f];
}

const std = (b2) => [0x01, b2];
const six = (hi, v) => [(hi << 4) | 0x06, v & 255];
export const cmd = {
  atk: (n) => std((n << 3) | 4), sus: (n) => std(0x80 | (n << 3) | 4), dcy: (n) => std(n << 4), rls: (n) => std((n << 4) | 8),
  wav: (w) => std((w << 5) | 7), fm: (m) => std((m << 5) | 0x17), vol: (n) => std((n << 4) | 0x0e), res: (n) => std((n << 4) | 0x0a),
  def: (k) => (k < 16 ? std((k << 4) | 6) : std(((k - 16 + 8) << 4) | 3)), cal: (k) => (k < 16 ? std((k << 4) | 2) : std(((k - 16 + 8) << 4) | 0x0b)),
  tal: () => std(0x0f), end: () => std(0x2f), hlt: () => std(0x4f),
  bmp: (up) => std(up ? 0x03 : 0x0b), flt: (on) => std(on ? 0x1b : 0x13), rng: (on) => std(on ? 0x2b : 0x23), snc: (on) => std(on ? 0x3b : 0x33),
  fx: (on) => std(on ? 0x4b : 0x43), v3off: (on) => std(on ? 0x5b : 0x53), lfo: (on) => std(on ? 0x6b : 0x63), pv: (on) => std(on ? 0x7b : 0x73),
  rup: (n) => std((n << 3) | 1), rdn: (n) => std((n << 3) | 5), src: (n) => std((n << 5) | 0x1f), dst: (n) => std(((8 | [0, 2, 5, 6][n]) << 4) | 0x0f),
  tem: (t) => six(0, t), utl: (v) => six(1, v), pnt: (v) => six(2, v), hed: (n) => six(3, n), flg: (v) => six(4, v), ps: (v) => six(5, v), fs: (v) => six(6, v),
  vdp: (v) => six(7, v), vrt: (v) => six(8, v), aut: (v) => six(9, v), aux: (v) => six(11, v), pvd: (v) => six(12, v), pvr: (v) => six(13, v), max: (v) => six(14, v), utv: (v) => six(15, v),
  tps: (halfSteps) => {
    const n = Math.abs(halfSteps), octaves = Math.floor(n / 12), half = n % 12;
    return six(10, halfSteps >= 0 ? ((7 - octaves) << 1) | (half << 4) : (octaves << 1) | ((11 - half) << 4) | 1);
  },
  pw: (v) => [((v >> 8) << 4) | 0x02, v & 255], fc: (v) => [0x0e, v], rtp: (v) => [0x2e, v], hld: (v) => [0x4e, v], sca: (v) => [0x6e, v & 255],
  mea: (n) => [((n >> 8) << 6) | 0x1e, n & 255], jif: (n) => [((n >> 8) << 6) | 0x3e, n & 255],
  dtn: (v) => (v >= 0 ? [((v >> 8) << 5) | 0x0a, v & 255] : [(((v + 2048) >> 8) << 5) | 0x1a, (v + 2048) & 255]), por: (v) => [((v >> 8) << 2) | 3, v & 255],
};

/** One body of a file: load address, three lengths, three voice streams (a halt word is appended) and the text lines. */
export function body(voices, text = []) {
  const streams = voices.map((words) => [...words.flat(), 0x01, 0x4f]);
  const out = [0x01, 0x28];
  for (const s of streams) out.push(s.length & 255, s.length >> 8);
  for (const s of streams) out.push(...s);
  for (const line of text) out.push(...Buffer.from(line, "latin1"), 0x0d);
  out.push(0x00);
  return Uint8Array.from(out);
}

const q = (n) => note(n, "q");
const setup = (extra = []) => [cmd.tem(144), cmd.atk(0), cmd.dcy(6), cmd.sus(8), cmd.rls(4), cmd.wav(4), cmd.pw(2048), ...extra];

/** The fixtures: name -> bytes. */
export function fixtures() {
  const out = {};

  // Every duration, dots, a triplet, accidentals, octaves, rests and utility durations (tempo 144: a whole note is 144 jiffies, a quarter 0.6 s).
  out["durations.mus"] = body([
    [...setup(), note("C4", "w"), note("D4", "h"), q("E4"), note("F4", "e"), note("G4", "s"), note("A4", "t"), note("B4", "x"), note("R", "q"), note("C5", "q", { dot: 1 }), note("D5", "e", { dot: 2 }), note("R", "s"),
      note("C4", "e", { triplet: true }), note("D4", "e", { triplet: true }), note("E4", "e", { triplet: true })],
    [...setup([cmd.wav(2)]), note("C#3", "q"), note("Bb2", "q"), note("F#3", "h"), doubleAccidental("G3", "q"), doubleAccidental("A3", "q"), note("C6", "q"), note("C1", "q")],
    [...setup([cmd.utl(18), cmd.utv(9)]), note("E4", "u"), note("G4", "u"), note("R", "u"), note("A4", "v"), note("C5", "v"), note("E5", "q")],
  ], ["DURATIONS AND PITCHES", "HAND BUILT BY SIDWAVE", "TEST FIXTURE"]);

  // Waveforms, envelope, pulse width, ring, sync, volume and volume bumps.
  out["envelope.mus"] = body([
    [cmd.tem(144), cmd.atk(1), cmd.dcy(2), cmd.sus(10), cmd.rls(3), cmd.wav(1), q("C4"), cmd.wav(2), q("D4"), cmd.wav(3), q("E4"), cmd.wav(0), q("F4"), cmd.wav(5), cmd.pw(1024), q("G4"), cmd.wav(6), cmd.pw(3000), q("A4"), cmd.wav(7), q("B4")],
    [cmd.tem(144), cmd.vol(12), cmd.wav(4), cmd.pw(512), cmd.atk(0), cmd.dcy(9), cmd.sus(0), cmd.rls(0), q("C3"), cmd.bmp(false), q("D3"), cmd.bmp(false), q("E3"), cmd.bmp(true), q("F3"), cmd.vol(15), q("G3"), cmd.vol(7), q("A3")],
    [cmd.tem(144), cmd.wav(1), cmd.atk(2), cmd.dcy(2), cmd.sus(12), cmd.rls(6), cmd.rng(true), q("C4"), cmd.snc(true), q("D4"), cmd.rng(false), q("E4"), cmd.snc(false), q("F4")],
  ], ["ENVELOPE AND WAVEFORMS"]);

  // Phrases (DEF plays as it is defined, CAL replays), nested repeats, a tempo change, utility voice duration.
  out["phrases.mus"] = body([
    [...setup(), cmd.def(0), q("C4"), q("E4"), q("G4"), cmd.end(), cmd.cal(0), cmd.hed(2), note("D4", "e"), note("E4", "e"), cmd.tal(), cmd.hed(2), cmd.hed(2), note("C5", "s"), cmd.tal(), note("G4", "s"), cmd.tal(),
      cmd.def(17), note("A4", "q"), cmd.end(), cmd.cal(17), cmd.tem(72), q("C4"), note("D4", "h")],
    [...setup(), cmd.tem(144), note("R", "w"), cmd.cal(2), q("C3"), cmd.def(2), q("E3"), q("G3"), cmd.end(), cmd.cal(2)],
    [...setup(), cmd.tem(144), cmd.hed(3), q("C2"), note("R", "q"), cmd.tal(), cmd.tal(), cmd.cal(9), q("D2")],
  ], ["PHRASES AND REPEATS"]);

  // Vibrato, portamento, transposition, ties, detune.
  out["expression.mus"] = body([
    [...setup(), cmd.vdp(40), cmd.vrt(8), note("C4", "h"), cmd.vdp(0), q("E4"), q("G4")],
    [...setup(), cmd.por(200), q("C3"), q("G3"), cmd.por(0), q("C3"), note("E3", "q", { tie: true }), note("G3", "q"), note("C4", "q", { tie: true }), note("C4", "q"), cmd.dtn(-100), q("D3")],
    [...setup(), cmd.tps(12), q("C3"), cmd.tps(-3), q("C4"), cmd.tps(5), q("C4"), cmd.tps(0), q("C4")],
  ], ["EXPRESSION"]);

  // The filter, and every command that SIDWave does not import.
  out["lost.mus"] = body([
    [...setup([cmd.flt(true), cmd.fm(1), cmd.res(9), cmd.fc(100)]), q("C3"), cmd.fc(180), q("E3"), cmd.fm(4), q("G3"), cmd.fm(7), q("C4"),
      cmd.aut(5), cmd.fs(-4), cmd.ps(3), cmd.pvd(10), cmd.pvr(4), cmd.max(200), cmd.rtp(5), cmd.sca(-2), cmd.hld(3), cmd.pnt(2), cmd.jif(100), cmd.mea(1), cmd.flg(1), cmd.aux(7), q("D4")],
    [...setup(), cmd.lfo(true), cmd.rup(3), cmd.rdn(2), cmd.src(1), cmd.dst(2), cmd.fx(true), cmd.v3off(false), cmd.pv(true), q("C3"), cmd.mea(2), q("E3")],
    [...setup(), cmd.cal(5), cmd.tal(), q("C2")],
  ], ["FILTER AND UNSUPPORTED COMMANDS"]);

  // Stereo: the STR body follows the text of the MUS body, as libsidplayfp also accepts it.
  const mus = body([[...setup(), q("C4"), q("D4")], [...setup(), q("E3"), q("F3")], [...setup(), q("G2"), q("A2")]], ["STEREO SONG", "FIRST CHIP"]);
  const str = body([[...setup(), q("E5"), q("F5")], [...setup(), q("G4"), q("A4")], [...setup(), note("C3", "h")]], ["SECOND CHIP"]);
  out["stereo.mus"] = Uint8Array.from([...mus, ...str]);
  out["stereo-pair.mus"] = mus;
  out["stereo-pair.str"] = str;

  // One voice, two empty voices.
  out["sparse.mus"] = body([[...setup(), q("C4"), q("R"), q("E4"), note("G4", "h")], [], []], ["SPARSE"]);
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = fileURLToPath(new URL("./", import.meta.url));
  for (const [name, bytes] of Object.entries(fixtures())) fs.writeFileSync(`${dir}${name}`, bytes);
  console.log(`${Object.keys(fixtures()).length} fixtures written to ${dir}`);
}
