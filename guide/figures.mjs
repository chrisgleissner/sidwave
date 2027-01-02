// Figures of the User's Guide, drawn from the built tool: rendered sound (reSIDfp), register traces, compiled notes
// and command output. Each figure is one drawing that is written as SVG for the web edition and as TikZ for print.
//
// Figures that belong to a voice use that voice's colour (VOICE below), in every chapter.

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workerData } from "node:worker_threads";
import { parse as parseYaml } from "yaml";

import { parseSidSource } from "../sidsource/dist/sidsource.js";
import { compileSidSourceBytes } from "../sidsource/dist/sidSourceOps.js";
import { RELEASE_MS } from "../sidsource/dist/sidSourceLint.js";
import { createLibsidplayfpEngine } from "../sidsource/dist/engine/libsidplayfp.js";
import { exportEvents } from "../sidsource/dist/interchange/events.js";
import { keepVoices } from "../sidsource/dist/interchange/stems.js";
import { MODERN_LIBRARY } from "../sidsource/dist/sidSourceInstrumentLibrary.js";
import { Cpu6502 } from "../sidsource/dist/sidSourceEmulator.js";
import { compileSidSource } from "../sidsource/dist/sidSourceGame.js";
import { changedScore, EXPERIMENTS } from "./experiments.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const SCORES = join(HERE, "scores");
const BIN = join(HERE, "..", "sidsource", "bin", "sidsource.js");

export const VOICE = { 1: "#1F6FA5", 2: "#BD5F14", 3: "#8A3D78" };
const INK = "#1C1B19", MUTED = "#6E6A61", RULE = "#DCD6CA", PANEL = "#F3EFE6";
const WIDTH = 135; // mm, the measure of the print edition
const PAL_HZ = 985248;
const RATE = 48000;

// ---------------------------------------------------------------- drawing

class Drawing {
  constructor(height) {
    this.height = height;
    this.items = [];
  }
  rect(x, y, w, h, fill) { this.items.push({ type: "rect", x, y, w, h, fill }); }
  line(points, stroke, width = 0.3) { this.items.push({ type: "line", points, stroke, width }); }
  text(x, y, text, { size = 7.5, anchor = "start", colour = INK, mono = false, bold = false } = {}) {
    this.items.push({ type: "text", x, y, text, size, anchor, colour, mono, bold });
  }

  svg(title) {
    const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const n = (v) => Number(v.toFixed(2));
    const body = this.items.map((i) => {
      if (i.type === "rect") return `<rect x="${n(i.x)}" y="${n(i.y)}" width="${n(i.w)}" height="${n(i.h)}" fill="${i.fill}"/>`;
      if (i.type === "line") return `<polyline points="${i.points.map(([x, y]) => `${n(x)},${n(y)}`).join(" ")}" fill="none" stroke="${i.stroke}" stroke-width="${i.width}" stroke-linejoin="round"/>`;
      const family = i.mono ? "'IBM Plex Mono', monospace" : "'IBM Plex Sans', sans-serif";
      return `<text x="${n(i.x)}" y="${n(i.y)}" font-family="${family}" font-size="${n(i.size * 0.3528)}" text-anchor="${i.anchor}" fill="${i.colour}"${i.bold ? ' font-weight="600"' : ""} xml:space="preserve">${esc(i.text)}</text>`;
    });
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${n(this.height)}" role="img" aria-label="${esc(title)}">\n${body.join("\n")}\n</svg>\n`;
  }

  tikz() {
    const esc = (s) => s.replace(/[\\{}$&#_%^~ ]/g, (c) => ({ "\\": "\\textbackslash{}", "^": "\\textasciicircum{}", "~": "\\textasciitilde{}", " ": "\\ " })[c] ?? `\\${c}`);
    const n = (v) => Number(v.toFixed(2));
    const colours = new Map();
    const colour = (hex) => {
      if (!colours.has(hex)) colours.set(hex, `fig${hex.slice(1)}`);
      return colours.get(hex);
    };
    const body = this.items.map((i) => {
      if (i.type === "rect") return `\\fill[${colour(i.fill)}] (${n(i.x)},${n(i.y)}) rectangle (${n(i.x + i.w)},${n(i.y + i.h)});`;
      if (i.type === "line") return `\\draw[${colour(i.stroke)},line width=${i.width}mm,line join=round] ${i.points.map(([x, y]) => `(${n(x)},${n(y)})`).join(" -- ")};`;
      const anchor = { start: "base west", middle: "base", end: "base east" }[i.anchor];
      const font = `\\fontsize{${i.size}}{${n(i.size * 1.2)}}\\selectfont${i.mono ? "\\ttfamily" : "\\sffamily"}${i.bold ? "\\bfseries" : ""}`;
      return `\\node[anchor=${anchor},inner sep=0pt,text=${colour(i.colour)},font=${font}] at (${n(i.x)},${n(i.y)}) {${esc(i.text)}};`;
    });
    const defs = [...colours].map(([hex, name]) => `\\definecolor{${name}}{HTML}{${hex.slice(1)}}`);
    return [...defs, "\\begin{tikzpicture}[x=1mm,y=-1mm]", `\\useasboundingbox (0,0) rectangle (${WIDTH},${n(this.height)});`, ...body, "\\end{tikzpicture}", ""].join("\n");
  }
}

// ---------------------------------------------------------------- sound

const engine = createLibsidplayfpEngine({ emulation: "residfp" });
// Register comparisons need the player's writes, so use the lighter synthesis model for those traces.
const registerEngine = createLibsidplayfpEngine({ emulation: "sidlite" });

function sidBytes(yaml, song) {
  return compileSidSourceBytes(typeof yaml === "string" ? parseSidSource(yaml) : yaml, { format: "sid", song }).bytes;
}

async function render(yaml, seconds, song) {
  const { samples } = await engine.render({ sid: sidBytes(yaml, song), seconds, sampleRate: RATE, model: "8580" });
  return samples;
}

/** Register writes as [time in seconds, register offset, value]. */
async function trace(yaml, seconds, { song, sid = 0 } = {}) {
  const result = await registerEngine.trace({ sid: sidBytes(yaml, song), seconds, model: "8580" });
  const writes = [];
  for (let i = 0; i < result.records.length; i += 4) {
    if (result.records[i] !== sid) continue;
    writes.push([(result.records[i + 3] - result.originCycle) / PAL_HZ, result.records[i + 1] & 0x1f, result.records[i + 2]]);
  }
  return writes;
}

/** One held note on voice 1 with the given instrument fields. */
function note(instrument, pitch, beats, rest = 0, lead = 0) {
  return `sidsource: 1.9
tempo: 120
sids: [{ id: sid1, address: "$D400", model: "8580" }]
player: { soft_start: false }
instruments: { i: ${instrument} }
voices: [{ id: 1, instrument: i, patterns: { a: { groove: [${lead ? `{ note: "-", len: ${lead} }, ` : ""}{ note: ${pitch}, len: ${beats} }${rest ? `, { note: "-", len: ${rest} }` : ""}] } } }]
timeline: [{ bars: ${Math.ceil((beats + rest + lead) / 4)}, layers: { v1: a } }]
end: { hold_beats: 0 }`;
}

/** Largest deflection from the local middle in each of `count` windows, scaled to 0..1. */
function envelopePeaks(samples, count) {
  const size = Math.floor(samples.length / count);
  const out = [];
  for (let i = 0; i < count; i++) {
    let lo = 32767, hi = -32768;
    for (let k = i * size; k < (i + 1) * size; k++) {
      lo = Math.min(lo, samples[k]);
      hi = Math.max(hi, samples[k]);
    }
    out.push((hi - lo) / 2);
  }
  return out;
}

function envelope(samples, count) {
  const peaks = envelopePeaks(samples, count);
  const peak = Math.max(...peaks, 1);
  return peaks.map((v) => v / peak);
}

function plot(drawing, values, x, y, w, h, colour, width = 0.3) {
  const points = values.map((v, i) => [x + (i / (values.length - 1)) * w, y + h - v * h]);
  drawing.line(visiblePoints(points), colour, width);
}

function filled(drawing, env, x, middle, w, half, colour) {
  const step = w / env.length;
  env.forEach((v, i) => drawing.rect(x + i * step, middle - v * half, step * 1.05, Math.max(0.15, 2 * v * half), colour));
}

// ---------------------------------------------------------------- notes

const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const noteName = (midi) => `${NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;

/** The first `bars` bars: what the score says above each bar and the compiled notes below it. */
function scoreFigure(file, bars, voices) {
  const yaml = readFileSync(join(SCORES, file), "utf8");
  const raw = parseYaml(yaml);
  const events = exportEvents(parseSidSource(yaml));
  const left = 0, barWidth = (WIDTH - left) / bars;
  const panel = 27;
  const drawing = new Drawing(voices.length * (panel + 7) + 4);
  voices.forEach(({ id, pattern, label }, row) => {
    const top = row * (panel + 7);
    const colour = VOICE[id];
    drawing.text(0, top + 3, label, { bold: true, colour, size: 8 });
    const lines = raw.voices.find((v) => v.id === id).patterns[pattern].groove;
    for (let bar = 0; bar < bars; bar++) {
      drawing.rect(left + bar * barWidth + 0.3, top + 5, barWidth - 0.6, panel, PANEL);
      drawing.text(left + bar * barWidth + barWidth / 2, top + 9, lines[bar].replace(/\s*\|\s*$/, ""), { mono: true, anchor: "middle", size: 6.4 });
    }
    const notes = events.voices.find((v) => v.id === id).notes.filter((n) => n.on.tick < bars * 4 * events.ppq);
    const low = Math.min(...notes.map((n) => n.pitch)), high = Math.max(...notes.map((n) => n.pitch));
    const y = (pitch) => top + 14 + (1 - (pitch - low) / Math.max(1, high - low)) * (panel - 13);
    for (const n of notes) {
      const x = left + (n.on.tick / (4 * events.ppq)) * barWidth;
      const w = Math.max(1, (n.durationTicks / (4 * events.ppq)) * barWidth - 0.5);
      drawing.rect(x + 0.3, y(n.pitch), w, 1.7, colour);
      drawing.text(x + 0.3, y(n.pitch) - 0.5, noteName(n.pitch), { size: 5.2, colour: MUTED });
    }
  });
  return drawing;
}

/** Each voice of a score rendered alone. */
async function voiceTraces(file, voices, seconds, from = 0) {
  const raw = parseYaml(readFileSync(join(SCORES, file), "utf8"));
  const drawing = new Drawing(voices.length * 19 + 6);
  for (const [row, { id, label }] of voices.entries()) {
    const solo = structuredClone(raw);
    for (const section of solo.timeline.every((s) => typeof s === "string") ? Object.values(solo.sections) : solo.timeline) {
      for (const key of Object.keys(section.layers)) if (key !== `v${id}`) section.layers[key] = "-";
    }
    const samples = (await render(JSON.stringify(solo), from + seconds)).subarray(Math.round(from * RATE));
    const top = row * 19;
    drawing.rect(0, top, WIDTH, 17, PANEL);
    drawing.text(1.5, top + 3.5, label, { bold: true, colour: VOICE[id], size: 8 });
    filled(drawing, envelope(samples, 420), 0, top + 10, WIDTH, 6, VOICE[id]);
  }
  for (let s = 0; s <= seconds; s++) {
    drawing.text((s / seconds) * WIDTH, voices.length * 19 + 3, `${Math.round(from + s)} s`, { size: 6.5, colour: MUTED, anchor: s === 0 ? "start" : "middle" });
  }
  return drawing;
}

/** Each voice of a score as `render --stems` writes it: for copies, which are silent without their source. */
function stemTraces(file, voices, seconds, from = 0) {
  const dir = mkdtempSync(join(tmpdir(), "sidsource-guide-"));
  const run = spawnSync(process.execPath, [BIN, "render", join(SCORES, file), "--stems", "-o", dir, "--seconds", String(from + seconds)], { encoding: "utf8" });
  if (run.status !== 0) throw new Error(run.stderr);
  const drawing = new Drawing(voices.length * 19 + 6);
  for (const [row, { id, label }] of voices.entries()) {
    const stem = readdirSync(dir).filter((f) => f.endsWith(".wav") && !/mix/i.test(f)).sort()[id - 1];
    const wav = readFileSync(join(dir, stem));
    const data = wav.subarray(wav.indexOf("data") + 8);
    const samples = new Int16Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.length));
    const rate = wav.readUInt32LE(24);
    const top = row * 19;
    drawing.rect(0, top, WIDTH, 17, PANEL);
    drawing.text(1.5, top + 3.5, label, { bold: true, colour: VOICE[id], size: 8 });
    filled(drawing, envelope(samples.subarray(Math.round(from * rate)), 420), 0, top + 10, WIDTH, 6, VOICE[id]);
  }
  for (let s = 0; s <= seconds; s++) {
    drawing.text((s / seconds) * WIDTH, voices.length * 19 + 3, `${Math.round(from + s)} s`, { size: 6.5, colour: MUTED, anchor: s === 0 ? "start" : "middle" });
  }
  return drawing;
}

// ---------------------------------------------------------------- shapes

/** Three periods of a held C3, starting where the signal rises through its middle. */
async function onePlot(drawing, instrument, x, y, w, h, colour, periods = 3) {
  const samples = await render(note(instrument, "C3", 4), 0.8);
  const period = RATE / 130.81;
  let start = 24000;
  const window = samples.subarray(start, start + Math.round(period * (periods + 2)));
  const lo = Math.min(...window), hi = Math.max(...window), mid = (lo + hi) / 2;
  for (let i = 1; i < period * 1.5; i++) {
    if (window[i - 1] < mid && window[i] >= mid) { start += i - 8; break; }
  }
  const span = samples.subarray(start, start + Math.round(period * periods));
  const values = Array.from(span, (v) => (v - lo) / (hi - lo));
  drawing.rect(x, y, w, h + 4, PANEL);
  plot(drawing, values, x + 1, y + 2, w - 2, h, colour, 0.35);
}

async function waveforms() {
  const drawing = new Drawing(56);
  const shapes = [["tri", "triangle (tri)"], ["saw", "sawtooth (saw)"], ["pulse", "pulse"], ["noise", "noise"]];
  for (const [index, [wave, label]] of shapes.entries()) {
    const x = (index % 2) * 69, y = Math.floor(index / 2) * 29;
    drawing.text(x, y + 4, label, { bold: true, colour: VOICE[1], size: 8 });
    await onePlot(drawing, `{ waveform: ${wave}, adsr: [0, 0, 15, 0] }`, x, y + 6, 66, 16, VOICE[1]);
  }
  return drawing;
}

async function pulseWidths() {
  const drawing = new Drawing(27);
  for (const [index, width] of [0.5, 0.25, 0.125].entries()) {
    const x = index * 46;
    drawing.text(x, 4, `pulse_width: ${width}`, { mono: true, colour: VOICE[1], size: 7 });
    await onePlot(drawing, `{ waveform: pulse, pulse_width: ${width}, adsr: [0, 0, 15, 0] }`, x, 6, 43, 16, VOICE[1], 2);
  }
  return drawing;
}

const ms = (v) => (v < 1000 ? `${v} ms` : `${v / 1000} s`);

async function envelopeFigure() {
  const [a, d, s, r] = [9, 9, 9, 10];
  const held = 4, rest = 4; // beats at 120 BPM: 2 s each
  const seconds = 4;
  // One beat of silence precedes the note and is cut off, so that the start-up of the chip is not drawn.
  const lead = RATE / 2;
  const samples = (await render(note(`{ waveform: pulse, adsr: [${a}, ${d}, ${s}, ${r}] }`, "C5", held, rest, 1), seconds + 0.5)).subarray(lead);
  const env = envelope(samples, 400);
  const drawing = new Drawing(52);
  drawing.rect(0, 0, WIDTH, 34, PANEL);
  filled(drawing, env, 0, 17, WIDTH, 15, VOICE[1]);
  const x = (time) => (time / seconds) * WIDTH;
  const attack = RELEASE_MS[a] / 3000;
  // Where the fall from the peak reaches the sustain level, read from the sound itself.
  const window = (time) => Math.round((time / seconds) * env.length);
  const held9 = env[window(1.5)];
  const decayEnd = (env.findIndex((v, i) => i > window(attack) && v <= held9 * 1.04) / env.length) * seconds;
  const marks = [
    [0, attack, `attack ${a} = ${ms(RELEASE_MS[a] / 3)}`, 50],
    [attack, decayEnd, `decay ${d} = ${ms(RELEASE_MS[d])}`, 44],
    [decayEnd, 2, `sustain ${s} of 15`, 38],
    [2, seconds, `release ${r} = ${ms(RELEASE_MS[r])}`, 38],
  ];
  for (const [from, to, label, y] of marks) {
    drawing.line([[x(from), 35], [x(from), y]], MUTED, 0.2);
    drawing.text(x(from) + 1, y, label, { size: 7 });
  }
  drawing.line([[x(2), 0], [x(2), 34]], INK, 0.25);
  drawing.text(x(2) + 1, 3.5, "gate off", { size: 6.5, colour: MUTED });
  return drawing;
}

/** The register value of a voice over time, from the writes of a trace. */
function series(writes, lo, hi, seconds, count) {
  let l = 0, h = 0, k = 0;
  const out = [];
  for (let i = 0; i < count; i++) {
    const until = ((i + 1) / count) * seconds;
    for (; k < writes.length && writes[k][0] <= until; k++) {
      if (writes[k][1] === lo) l = writes[k][2];
      if (writes[k][1] === hi) h = writes[k][2];
    }
    out.push(l + 256 * h);
  }
  return out;
}

async function pulseMotion() {
  const seconds = 6;
  const writes = await trace(readFileSync(join(SCORES, "05-pulse-table.yaml"), "utf8"), seconds);
  const widths = series(writes, 2, 3, seconds, 600).map((v) => (v & 0xfff) / 4095);
  const drawing = new Drawing(34);
  drawing.rect(10, 0, WIDTH - 10, 28, PANEL);
  for (const share of [0, 0.25, 0.5]) {
    const y = 26 - share * 48;
    drawing.line([[10, y], [WIDTH, y]], RULE, 0.2);
    drawing.text(8.5, y + 1, `${share}`, { size: 6.5, colour: MUTED, anchor: "end" });
  }
  drawing.line(widths.slice(3).map((v, i) => [10 + ((i + 3) / 600) * (WIDTH - 10), 26 - v * 48]), VOICE[1], 0.45);
  for (let s = 0; s <= seconds; s++) drawing.text(10 + (s / seconds) * (WIDTH - 10), 32, `${s} s`, { size: 6.5, colour: MUTED, anchor: s === seconds ? "end" : "middle" });
  return drawing;
}

async function vibratoFigure() {
  // The C5 that fills the second half of bar 2 of the melody.
  const from = 6 * 60 / 125.31, length = 2 * 60 / 125.31;
  const writes = await trace(readFileSync(join(SCORES, "05-vibrato.yaml"), "utf8"), from + length + 0.2);
  const all = series(writes, 0, 1, from + length, 4000);
  const slice = all.slice(Math.ceil((from + 0.03) / (from + length) * 4000), Math.floor((from + length - 0.06) / (from + length) * 4000));
  const c5 = slice[5];
  const drawing = new Drawing(32);
  drawing.rect(14, 0, WIDTH - 14, 27, PANEL);
  const y = (v) => 13.5 - ((1200 * Math.log2(v / c5)) / 35) * 12;
  for (const cents of [-25, 0, 25]) {
    const yy = 13.5 - (cents / 35) * 12;
    drawing.line([[14, yy], [WIDTH, yy]], RULE, 0.2);
    drawing.text(12.5, yy + 1, cents === 0 ? "C5" : `${cents > 0 ? "+" : ""}${cents} ct`, { size: 6.5, colour: MUTED, anchor: "end" });
  }
  drawing.line(slice.map((v, i) => [14 + (i / (slice.length - 1)) * (WIDTH - 14), y(v)]), VOICE[1], 0.45);
  drawing.text(14, 31, "note starts", { size: 6.5, colour: MUTED });
  drawing.text(WIDTH, 31, `${length.toFixed(2)} s later`, { size: 6.5, colour: MUTED, anchor: "end" });
  return drawing;
}

async function noteEnds() {
  const base = parseYaml(readFileSync(join(SCORES, "05-separate.yaml"), "utf8"));
  const drawing = new Drawing(56);
  const seconds = 2 * 60 / 125.31; // two beats of the first bar
  const count = 320, start = 6; // the first windows hold the start-up of the chip
  for (const [row, gap] of [0, 4].entries()) {
    const score = structuredClone(base);
    score.instruments.bass.gate_off = gap;
    for (const section of Object.values(score.sections)) section.layers.v1 = "-";
    const env = envelope(await render(JSON.stringify(score), seconds), count);
    const top = row * 28;
    drawing.text(0, top + 3.5, gap ? "gate_off: 4" : "without gate_off", { mono: true, size: 7, colour: VOICE[2] });
    drawing.rect(0, top + 5, WIDTH, 19, PANEL);
    filled(drawing, env.map((v, i) => (i < start ? 0 : v)), 0, top + 14.5, WIDTH, 8.5, VOICE[2]);
    // A dark line under every stretch that is nearly silent.
    env.forEach((v, i) => {
      if (i >= start && v < 0.05) drawing.rect((i / count) * WIDTH, top + 24.3, WIDTH / count + 0.05, 1.2, INK);
    });
  }
  return drawing;
}

/** What the wave table of the kick writes, frame by frame, above the sound it makes. */
async function kickFigure() {
  const yaml = readFileSync(join(SCORES, "06-kick.yaml"), "utf8").replace("tempo: 125.31", "tempo: 125.31\nplayer: { soft_start: false }");
  const writes = await trace(yaml, 0.5);
  const frame = 19656 / PAL_HZ;
  const state = new Array(32).fill(0);
  const frames = [];
  let k = 0, gate = false;
  // Start at the frame in which the gate of the first kick goes on.
  const first = writes.find(([, reg, value]) => reg === 18 && (value & 0x81) === 0x81)[0];
  for (let f = 0; f < 10; f++) {
    for (; k < writes.length && writes[k][0] < first + (f + 0.5) * frame; k++) state[writes[k][1]] = writes[k][2];
    const control = state[18];
    const hz = (state[14] + 256 * state[15]) * PAL_HZ / 2 ** 24;
    gate = (control & 1) === 1;
    frames.push({ wave: control & 0x80 ? "noise" : control & 0x10 ? "tri" : "-", note: noteName(Math.round(69 + 12 * Math.log2(hz / 440))), gate });
  }
  const drawing = new Drawing(44);
  const x0 = 14, w = (WIDTH - x0) / frames.length;
  drawing.text(0, 8, "wave", { size: 7, colour: MUTED });
  drawing.text(0, 13, "note", { size: 7, colour: MUTED });
  drawing.text(0, 18, "gate", { size: 7, colour: MUTED });
  drawing.text(0, 3, "frame", { size: 7, colour: MUTED });
  frames.forEach((f, i) => {
    const x = x0 + i * w;
    drawing.rect(x + 0.3, 4.5, w - 0.6, 15.5, PANEL);
    drawing.text(x + w / 2, 3, `${i + 1}`, { size: 7, anchor: "middle", colour: MUTED });
    drawing.text(x + w / 2, 8, f.wave, { size: 7, anchor: "middle", colour: VOICE[3], mono: true });
    drawing.text(x + w / 2, 13, f.note, { size: 7, anchor: "middle", mono: true });
    drawing.text(x + w / 2, 18, f.gate ? "on" : "off", { size: 7, anchor: "middle", mono: true });
  });
  const samples = await render(yaml, first + 10 * frame);
  const sound = samples.subarray(Math.round(first * RATE));
  const peak = Math.max(...Array.from(sound, Math.abs));
  drawing.rect(x0, 22, WIDTH - x0, 22, PANEL);
  drawing.text(0, 34, "sound", { size: 7, colour: MUTED });
  plot(drawing, Array.from(sound, (v) => 0.5 + v / peak / 2.1), x0, 22, WIDTH - x0, 22, VOICE[3], 0.2);
  return drawing;
}

function drumGrid() {
  const raw = parseYaml(readFileSync(join(SCORES, "06-fill.yaml"), "utf8"));
  const patterns = raw.voices.find((v) => v.id === 3).patterns;
  const drawing = new Drawing(42);
  const x0 = 14;
  for (const [row, name] of ["beat", "fill"].entries()) {
    const steps = patterns[name].groove.split(" ");
    const top = row * 21;
    drawing.text(0, top + 3.5, name, { bold: true, size: 8, colour: VOICE[3] });
    ["hat", "snare", "kick"].forEach((drum, line) => {
      drawing.text(x0 - 1.5, top + 8 + line * 4.5, drum, { size: 6.5, anchor: "end", colour: MUTED });
      steps.forEach((step, i) => {
        const w = (WIDTH - x0) / steps.length;
        drawing.rect(x0 + i * w + 0.3, top + 5 + line * 4.5, w - 0.6, 3.8, step === drum[0] ? VOICE[3] : PANEL);
      });
    });
    steps.forEach((step, i) => drawing.text(x0 + (i + 0.5) * ((WIDTH - x0) / steps.length), top + 3.5, step, { size: 7, mono: true, anchor: "middle" }));
  }
  return drawing;
}

// ---------------------------------------------------------------- terminal

/**
 * Runs the tool in a directory that holds the named scores and draws what a terminal shows. `setup` commands run
 * first and are not shown; `keep` limits the lines shown for each command.
 */
function terminal(files, commands, { setup = [], keep = Infinity, drop } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "sidsource-guide-"));
  for (const [from, to, edit] of files) {
    if (edit) writeFileSync(join(dir, to), edit(readFileSync(join(SCORES, from), "utf8")));
    else copyFileSync(join(SCORES, from), join(dir, to));
  }
  const tool = (args) => spawnSync(process.execPath, [BIN, ...args], { cwd: dir, encoding: "utf8" });
  for (const args of setup) tool(args);
  const lines = [];
  for (const args of commands) {
    lines.push({ text: `$ sidsource ${args.join(" ")}`, bold: true });
    const run = tool(args);
    const output = `${run.stdout}${run.stderr}`.replaceAll(`${realpathSync(dir)}/`, "").replaceAll(`${dir}/`, "").trimEnd().split("\n");
    const shown = output.filter((line) => !drop?.test(line));
    if (shown.length > keep) shown.splice(keep, shown.length, "...");
    for (const line of shown) {
      let rest = line;
      while (rest.length > 80) {
        const cut = rest.lastIndexOf(" ", 80);
        lines.push({ text: rest.slice(0, cut > 40 ? cut : 80) });
        rest = `  ${rest.slice((cut > 40 ? cut : 80)).trimStart()}`;
      }
      lines.push({ text: rest });
    }
  }
  const drawing = new Drawing(lines.length * 4.2 + 5);
  drawing.rect(0, 0, WIDTH, drawing.height, "#24221F");
  lines.forEach((l, i) => drawing.text(3, 6 + i * 4.2, l.text, { mono: true, size: 7.2, colour: l.bold ? "#FFFFFF" : "#CFCABF", bold: l.bold }));
  return drawing;
}

// ---------------------------------------------------------------- arrangement

/** Which voice plays which pattern in each bar, read from the sections and the timeline of a score. */
function arrangement(file, { song, voices } = {}) {
  const raw = parseYaml(readFileSync(join(SCORES, file), "utf8"));
  const timeline = song === undefined ? raw.timeline : raw.songs.find((s) => s.name === song).timeline;
  const blocks = [];
  let bar = 0;
  for (const entry of timeline) {
    let section = entry, shift = 0, name = "";
    if (typeof entry === "string") {
      const [, id, amount] = /^([a-z]+)([+-]\d+)?$/i.exec(entry);
      section = raw.sections[id];
      shift = Number(amount ?? 0);
      name = entry;
    } else if (entry.use) {
      section = { ...raw.sections[entry.use], layers: { ...raw.sections[entry.use].layers, ...entry.layers } };
      name = entry.use;
    }
    blocks.push({ bar, bars: section.bars, layers: section.layers, shift, name });
    bar += section.bars;
  }
  const ids = voices ?? raw.voices.map((v) => v.id);
  const x0 = 11, w = (WIDTH - x0) / bar, h = 8;
  const drawing = new Drawing(ids.length * h + 12);
  for (const { bar: at, bars, name } of blocks) {
    drawing.line([[x0 + at * w, 4], [x0 + at * w, 6 + ids.length * h]], RULE, 0.3);
    if (name) drawing.text(x0 + at * w + 0.8, 3.5, name, { size: 6.5, mono: true });
    drawing.text(x0 + at * w + 0.3, ids.length * h + 10, `${at + 1}`, { size: 6, colour: MUTED });
  }
  ids.forEach((id, row) => {
    const top = 5 + row * h;
    const number = typeof id === "number" ? id : 3;
    drawing.text(0, top + 5, typeof id === "number" ? `v${id}` : id, { size: 7, bold: true, colour: VOICE[((number - 1) % 3) + 1] });
    for (const { bar: at, bars, layers } of blocks) {
      const layer = layers[typeof id === "number" ? `v${id}` : id];
      if (!layer || layer === "-") continue;
      drawing.rect(x0 + at * w + 0.3, top, bars * w - 0.6, h - 1.4, VOICE[((number - 1) % 3) + 1]);
      if (bars * w > String(layer).length * 1.15) drawing.text(x0 + at * w + 1.2, top + 4.5, String(layer), { size: 6, mono: true, colour: "#FFFFFF" });
    }
  });
  return drawing;
}

// ---------------------------------------------------------------- registers over time

/** The pitch a voice's frequency register holds at each frame, from `from` for `frames` frames. */
async function pitches(file, voice, from, frames) {
  const frame = 19656 / PAL_HZ;
  const writes = await trace(readFileSync(join(SCORES, file), "utf8"), from + (frames + 2) * frame);
  const base = (voice - 1) * 7;
  const state = new Array(32).fill(0);
  const out = [];
  let k = 0;
  const first = writes.find(([time, reg, value]) => time >= from && reg === base + 4 && value & 1)[0];
  for (let f = 0; f < frames; f++) {
    for (; k < writes.length && writes[k][0] < first + (f + 0.5) * frame; k++) state[writes[k][1]] = writes[k][2];
    const hz = ((state[base] + 256 * state[base + 1]) * PAL_HZ) / 2 ** 24;
    out.push({ midi: 69 + 12 * Math.log2(hz / 440), gate: (state[base + 4] & 1) === 1 });
  }
  return out;
}

/** One block per frame at the height of its pitch; frames with the gate off are pale. */
async function pitchSteps(file, voice, { from = 0, frames = 48 } = {}) {
  const values = await pitches(file, voice, from, frames);
  const sounding = values.filter((v) => v.gate).map((v) => v.midi);
  const low = Math.floor(Math.min(...sounding)), high = Math.ceil(Math.max(...sounding));
  const x0 = 12, w = (WIDTH - x0) / frames, height = 34;
  const y = (midi) => 2 + (1 - (midi - low) / Math.max(1, high - low)) * (height - 6);
  const drawing = new Drawing(height + 6);
  drawing.rect(x0, 0, WIDTH - x0, height, PANEL);
  const named = new Set();
  values.forEach(({ midi, gate }, i) => {
    if (midi >= low - 0.5 && midi <= high + 0.5) drawing.rect(x0 + i * w, y(midi), w * 0.9, 1.6, gate ? VOICE[voice] : RULE);
    const nearest = Math.round(midi);
    if (gate && Math.abs(midi - nearest) < 0.05 && !named.has(nearest) && [...named].every((n) => Math.abs(y(n) - y(nearest)) > 2.6)) {
      named.add(nearest);
      drawing.text(x0 - 1.5, y(nearest) + 1.6, noteName(nearest), { size: 6.5, anchor: "end", colour: MUTED });
    }
  });
  drawing.text(x0, height + 4, from ? `${from} s` : "frame 1", { size: 6.5, colour: MUTED });
  drawing.text(WIDTH, height + 4, from ? `${frames} frames later` : `frame ${frames}`, { size: 6.5, colour: MUTED, anchor: "end" });
  return drawing;
}

/** The filter cutoff over time, from the writes of a trace ($D415 and $D416). */
async function cutoff(file, seconds, { from = 0 } = {}) {
  const writes = await trace(readFileSync(join(SCORES, file), "utf8"), from + seconds);
  const count = 900;
  const lo = series(writes, 21, 31, from + seconds, count * 1).map((v) => v & 7);
  const hi = series(writes, 22, 31, from + seconds, count).map((v) => v & 255);
  const skip = Math.round((from / (from + seconds)) * count);
  const values = hi.map((v, i) => v * 8 + lo[i]).slice(skip);
  const drawing = new Drawing(36);
  drawing.rect(12, 0, WIDTH - 12, 30, PANEL);
  for (const level of [0, 1024, 2047]) {
    const y = 29 - (level / 2047) * 28;
    drawing.line([[12, y], [WIDTH, y]], RULE, 0.2);
    drawing.text(10.5, y + 1, `${level}`, { size: 6.5, colour: MUTED, anchor: "end" });
  }
  drawing.line(values.slice(2).map((v, i) => [12 + ((i + 2) / values.length) * (WIDTH - 12), 29 - (v / 2047) * 28]), VOICE[2], 0.25);
  drawing.text(12, 34, `${Math.round(from)} s`, { size: 6.5, colour: MUTED });
  drawing.text(WIDTH, 34, `${Math.round(from + seconds)} s`, { size: 6.5, colour: MUTED, anchor: "end" });
  return drawing;
}

/** The sound of the first seconds of a score, as one trace. */
async function soundTrace(file, seconds, label, colour) {
  const samples = await render(readFileSync(join(SCORES, file), "utf8"), seconds);
  const drawing = new Drawing(26);
  drawing.rect(0, 0, WIDTH, 21, PANEL);
  drawing.text(1.5, 3.5, label, { bold: true, colour, size: 8 });
  filled(drawing, envelope(samples, 600), 0, 11.5, WIDTH, 8.5, colour);
  for (let s = 0; s <= seconds; s++) drawing.text((s / seconds) * WIDTH, 25, `${s} s`, { size: 6.5, colour: MUTED, anchor: s === 0 ? "start" : s === Math.floor(seconds) && s === seconds ? "end" : "middle" });
  return drawing;
}

/** The cover: eight seconds of Lantern Road, each voice rendered alone, in its colour. */
export async function coverFigure() {
  const raw = parseYaml(readFileSync(join(SCORES, "06-lantern-road.yaml"), "utf8"));
  const from = (4 * 4 * 60) / raw.tempo, seconds = (4 * 4 * 60) / raw.tempo;
  const drawing = new Drawing(3 * 30);
  for (const [row, id] of [1, 2, 3].entries()) {
    const solo = structuredClone(raw);
    for (const section of Object.values(solo.sections)) {
      for (const key of Object.keys(section.layers)) if (key !== `v${id}`) section.layers[key] = "-";
    }
    const samples = (await render(JSON.stringify(solo), from + seconds)).subarray(Math.round(from * RATE));
    filled(drawing, envelope(samples, 300), 0, 15 + row * 30, WIDTH, 13, VOICE[id]);
  }
  return drawing;
}

// ---------------------------------------------------------------- library

/** Each built-in instrument playing one note, drawn alone. */
async function librarySounds() {
  const names = Object.keys(MODERN_LIBRARY);
  const rows = Math.ceil(names.length / 2), w = (WIDTH - 4) / 2;
  const drawing = new Drawing(rows * 13);
  for (const [i, name] of names.entries()) {
    const x = (i % 2) * (w + 4), y = Math.floor(i / 2) * 13;
    const samples = await render(note(`{ extends: "lib:${name}" }`, "C4", 1, 1), 1);
    drawing.rect(x, y, w, 12, PANEL);
    drawing.text(x + 1, y + 3, `lib:${name}`, { mono: true, size: 6.5 });
    filled(drawing, envelope(samples, 180), x + 1, y + 7.8, w - 2, 3.8, VOICE[1]);
  }
  return drawing;
}

// ---------------------------------------------------------------- list

/** Figure name (as used in the text) → what draws it. */
// ---------------------------------------------------------------- experiments

const scoreSource = (file) => readFileSync(join(SCORES, file), "utf8");

function convertedScore(format) {
  const dir = mkdtempSync(join(tmpdir(), "sidsource-guide-conversion-"));
  const module = `lantern.${format}`;
  for (const args of [
    ["convert", join(SCORES, "06-lantern-road.yaml"), module, "--verify"],
    ["import", module, "-o", "round-trip.yaml"],
  ]) {
    const run = spawnSync(process.execPath, [BIN, ...args], { cwd: dir, encoding: "utf8" });
    if (run.status !== 0) throw new Error(run.error?.message || run.stderr || run.stdout);
  }
  return readFileSync(join(dir, "round-trip.yaml"), "utf8");
}

/** Trace the actual game entry points, sampling the SID at each play call. */
function effectTrace(yaml, name, seconds) {
  const { combined, combinedOrigin, contract } = compileSidSource(parseSidSource(yaml), { target: "game", origin: 0x2000, measure: false });
  const effect = contract.effects?.find((item) => item.name === name);
  if (!effect) throw new Error(`Missing game effect: ${name}`);
  const { init, play, sfx } = contract.entryPoints;
  const address = contract.sidRegisters[0].address;
  const mem = new Uint8Array(65536);
  mem.set(combined, combinedOrigin);
  const cpu = new Cpu6502(mem);
  cpu.call(init, { a: 0, x: 0 });
  cpu.call(sfx, { a: effect.index, y: effect.voices[0] });
  if (cpu.c) throw new Error(`Game effect rejected: ${name}`);
  const writes = [];
  for (let call = 0; call / contract.playCallsPerSecond <= seconds; call++) {
    if (call) cpu.call(play);
    for (let r = 0; r < 21; r++) writes.push([call / contract.playCallsPerSecond, r, mem[address + r]]);
  }
  return writes;
}

function sampledRegisters(writes, from, seconds, count, read) {
  const state = new Uint8Array(32);
  let next = 0;
  return Array.from({ length: count }, (_, i) => {
    const time = from + seconds * i / (count - 1);
    for (; next < writes.length && writes[next][0] <= time; next++) {
      state[writes[next][1]] = writes[next][2];
    }
    return read(state);
  });
}

const BANDS = 48;
/** Loudness in dB of `BANDS` equal steps of pitch between `low` and `high` Hz. */
function bandLevels(samples, [low, high]) {
  const size = 2 ** Math.floor(Math.log2(samples.length));
  const re = new Float64Array(size), im = new Float64Array(size);
  const bits = Math.log2(size);
  for (let i = 0; i < size; i++) {
    let r = 0;
    for (let k = 0; k < bits; k++) r |= ((i >> k) & 1) << (bits - 1 - k);
    re[r] = samples[i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / size));
  }
  for (let half = 1; half < size; half *= 2) {
    for (let k = 0; k < half; k++) {
      const c = Math.cos(-Math.PI * k / half), d = Math.sin(-Math.PI * k / half);
      for (let i = k; i < size; i += 2 * half) {
        const j = i + half, x = re[j] * c - im[j] * d, y = re[j] * d + im[j] * c;
        re[j] = re[i] - x; im[j] = im[i] - y;
        re[i] += x; im[i] += y;
      }
    }
  }
  const power = new Array(BANDS).fill(1);
  for (let i = 1; i < size / 2; i++) {
    const band = Math.floor(BANDS * Math.log(i * RATE / size / low) / Math.log(high / low));
    if (band >= 0 && band < BANDS) power[band] += re[i] ** 2 + im[i] ** 2;
  }
  return power.map((p) => 10 * Math.log10(p));
}

/** One entry for each curve of a panel: its voice (for the colour) and its values. */
async function experimentSeries(yaml, experiment) {
  const { from = 0, seconds, song, pitch, wave, audio, pulse, cutoff, spectrum, range, digi, gate, effect, center, levels } = experiment;
  const end = from + seconds;
  if (digi && spectrum) {
    const writes = await trace(yaml, end + 0.02, { song });
    return [{ voice: 1, values: bandLevels(sampledRegisters(writes, from, seconds, Math.round(seconds * RATE), (state) => state[24] & 15), range) }];
  }
  if (wave || audio || spectrum) {
    const voice = wave || audio || spectrum;
    const score = voice === true ? yaml : keepVoices(parseSidSource(yaml), new Set([voice].flat()));
    const samples = (await render(score, end + 0.02, song)).subarray(Math.round(from * RATE), Math.round(end * RATE));
    const colourVoice = voice === true ? 1 : [voice].flat().at(-1);
    if (spectrum) return [{ voice: colourVoice, values: bandLevels(samples, range) }];
    if (audio) return [{ voice: colourVoice, values: envelopePeaks(samples, Math.min(450, Math.floor(samples.length / 12))) }];
    const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length;
    return [{ voice: colourVoice, values: Array.from(samples, (value) => value - mean) }];
  }
  const curves = [];
  for (const voice of [pitch || pulse || gate || (cutoff ? 2 : 1)].flat()) {
    const base = ((voice - 1) % 3) * 7;
    const writes = effect
      ? effectTrace(yaml, effect, end)
      : await trace(yaml, end + 0.02, { song, sid: Math.floor((voice - 1) / 3) });
    const read = (reader) => sampledRegisters(writes, from, seconds, 850, reader);
    const values = read((state) => {
      if (cutoff) return state[22] * 8 + (state[21] & 7);
      if (digi) return state[24] & 15;
      if (pulse) return ((state[base + 3] & 15) * 256 + state[base + 2]) * 100 / 4096;
      const open = state[base + 4] & 1;
      if (gate) return open;
      const freq = state[base] + 256 * state[base + 1];
      if (!open || !freq) return null;
      const midi = 69 + 12 * Math.log2(freq * PAL_HZ / (2 ** 24 * 440));
      return center === undefined ? midi : (midi - center) * 100;
    });
    curves.push({ voice, values, sustain: levels ? read((state) => state[base + 6] >> 4) : undefined });
  }
  return curves;
}

function comparisonScale(values, { cutoff, pulse, center, pitch, wave, spectrum, span = 50, digi, gate }) {
  const lo = Math.min(...values), hi = Math.max(...values);
  if (cutoff) return { label: "Cutoff", ticks: hi <= 1000 ? [0, 500, 1000] : [0, 500, 1000, 1500, 2047] };
  if (pulse) return { label: "Width (%)", ticks: [0, 25, 50, 75, 100] };
  if (gate) return { label: "Gate", ticks: [0, 1], format: (value) => value ? "Open" : "Closed" };
  if (spectrum) {
    const top = Math.ceil(hi / 10) * 10;
    return { label: "Loudness of each frequency", ticks: [top - span, top], format: (value) => value === top ? "Loud" : "Quiet" };
  }
  if (digi) return { label: "SID volume", ticks: [0, 5, 10, 15] };
  if (center !== undefined) {
    const limit = Math.max(10, Math.ceil(Math.max(-lo, hi) / 10) * 10);
    return { label: `Pitch (cents from ${noteName(center)})`, ticks: [-limit, 0, limit] };
  }
  if (pitch) {
    const bottom = Math.floor(lo + 0.05), top = Math.ceil(hi - 0.05);
    const intervals = Math.min(top - bottom, 3);
    const ticks = intervals === 0 ? [bottom] : Array.from({ length: intervals + 1 },
      (_, i) => bottom + Math.round(i * (top - bottom) / intervals));
    return { label: "Pitch", ticks, format: noteName, bounds: [bottom - 0.5, top + 0.5] };
  }
  const peak = Math.max(-lo, hi);
  if (wave) return { label: "Shape of the signal", ticks: [-peak, 0, peak], format: (value) => value ? "" : "0" };
  return { label: "Loudness", ticks: [0, peak], format: (value) => value ? "Loud" : "Silent" };
}

export function assertDifferentSeries(before, after) {
  if (before.length !== after.length || ![...before, ...after].every((value) => value === null || Number.isFinite(value))) {
    throw new Error("Comparison needs equally sampled, finite series");
  }
  if (before.every((value, i) => value === after[i])) throw new Error("Before and After series are equal");
}

/** Omit samples within 0.08 mm of the drawn line to keep the web figures small. */
function visiblePoints(points) {
  if (points.length <= 2) return points;
  const last = points.length - 1;
  const keep = new Set([0, last]);
  const spans = [[0, last]];
  while (spans.length) {
    const [start, end] = spans.pop();
    const [x0, y0] = points[start], [x1, y1] = points[end];
    let largest = 0.08, split = start;
    for (let i = start + 1; i < end; i++) {
      const [x, y] = points[i];
      const error = Math.abs(y - (y0 + (y1 - y0) * (x - x0) / (x1 - x0)));
      if (error > largest) {
        largest = error;
        split = i;
      }
    }
    if (split !== start) {
      keep.add(split);
      spans.push([start, split], [split, end]);
    }
  }
  return points.filter((_, i) => keep.has(i));
}

/** Two panels on the same time and value scales, with silence left blank in pitch traces. */
async function experimentFigure(name, experiment) {
  try {
    const before = scoreSource(experiment.file);
    const after = experiment.afterFile ? scoreSource(experiment.afterFile)
      : experiment.conversion ? convertedScore(experiment.conversion)
        : changedScore(before, experiment.edits);
    const states = [];
    for (const score of [before, after]) states.push(await experimentSeries(score, experiment));
    const flat = states.map((curves) => curves.flatMap(({ values }) => values));
    assertDifferentSeries(...flat);
    const { label, ticks, format = String, bounds = [ticks[0], ticks.at(-1)] } =
      comparisonScale(flat.flat().filter((value) => value !== null), experiment);
    const { from = 0, seconds, wave, audio, spectrum, range, digi, labels = ["Before", "After"], key } = experiment;
    // The After panel repeats the Before curve in grey where the two can be told apart.
    const ghost = !wave && !audio && !spectrum && !digi && states[0].length === 1 && !experiment.conversion;
    const PITCH = 18.5, h = 13.5;
    const drawing = new Drawing(41.5);
    const x0 = 14, right = WIDTH - 0.5, w = right - x0;
    drawing.text(right, 2.8, label, { size: 7, anchor: "end", colour: MUTED });
    const xAt = (hz) => x0 + w * Math.log(hz / range[0]) / Math.log(range[1] / range[0]);
    const frequencies = spectrum ? (range[1] > 10000 ? [100, 1000, 10000] : [1500, 2000, 2500]) : [];
    const verticals = spectrum ? frequencies.map(xAt) : [0, 1, 2, 3, 4].map((i) => x0 + w * i / 4);
    for (const [row, curves] of states.entries()) {
      const top = 4.2 + PITCH * row;
      const y = (value) => top + h - 0.6 - ((Math.max(value, bounds[0]) - bounds[0]) / (bounds[1] - bounds[0])) * (h - 1.2);
      drawing.text(x0, top - 1.4, labels[row], { bold: true, size: 7.5 });
      if (row && ghost) drawing.text(right, top - 1.4, "Grey: before", { size: 7, anchor: "end", colour: MUTED });
      drawing.rect(x0, top, w, h, PANEL);
      for (const tick of ticks) {
        drawing.line([[x0, y(tick)], [right, y(tick)]], RULE, 0.2);
        drawing.text(x0 - 1.4, y(tick) + 0.75, format(tick), { anchor: "end", colour: MUTED, size: 6.5 });
      }
      for (const x of verticals) drawing.line([[x, top], [x, top + h]], RULE, 0.18);
      const curve = ({ values, sustain }, colour, width) => {
        if (spectrum) {
          values.forEach((value, i) => {
            if (value > bounds[0]) drawing.rect(x0 + w * i / BANDS + 0.2, y(value), w / BANDS - 0.4, top + h - 0.6 - y(value), colour);
          });
          return;
        }
        let points = [], start = 0;
        const flush = () => {
          // With `levels`, the thickness of a note is the sustain level the player wrote.
          if (points.length > 1) drawing.line(visiblePoints(points), colour, sustain ? 0.25 + 0.2 * sustain[start] : width);
          points = [];
        };
        values.forEach((value, i) => {
          if (value === null) { flush(); return; }
          if (!points.length) start = i;
          points.push([x0 + w * i / (values.length - 1), y(value)]);
        });
        flush();
      };
      if (row && ghost) curve(states[0][0], "#ABA496", 0.7);
      for (const item of curves) curve(item, VOICE[(item.voice - 1) % 3 + 1], ghost ? 0.45 : 0.35);
      if (curves.every(({ values }) => values.every((value) => value === null))) {
        drawing.text(right - 2, top + 4, "Silent", { size: 7.5, anchor: "end", colour: MUTED });
      }
    }
    if (key) {
      let x = x0 + 16;
      for (const [i, text] of key.entries()) {
        drawing.text(x, 2.8, text, { size: 7, bold: true, colour: VOICE[(states[0][i].voice - 1) % 3 + 1] });
        x += 14;
      }
    }
    if (spectrum) {
      for (const hz of frequencies) {
        drawing.text(xAt(hz), 40.2, `${hz} Hz`, { colour: MUTED, size: 6.5, anchor: "middle" });
      }
      return drawing;
    }
    const milliseconds = from + seconds < 1.5;
    for (let i = 0; i <= 4; i++) {
      const time = from + seconds * i / 4;
      const value = Number((time * (milliseconds ? 1000 : 1)).toFixed(2));
      drawing.text(x0 + w * i / 4, 40.2, `${value} ${milliseconds ? "ms" : "s"}`, {
        colour: MUTED, size: 6.5, anchor: i === 4 ? "end" : i === 0 ? "start" : "middle",
      });
    }
    return drawing;
  } catch (error) {
    throw new Error(`${name} (${experiment.file}): ${error.message}`, { cause: error });
  }
}

export const FIGURES = {
  ...Object.fromEntries(Object.entries(EXPERIMENTS).map(([name, experiment]) => [name, () => experimentFigure(name, experiment)])),
  "first-score": () => scoreFigure("04-bass.yaml", 4, [{ id: 1, pattern: "first", label: "Voice 1, the melody" }, { id: 2, pattern: "low", label: "Voice 2, the bass" }]),
  "first-voices": () => voiceTraces("04-bass.yaml", [{ id: 1, label: "Voice 1, rendered alone" }, { id: 2, label: "Voice 2, rendered alone" }], 4),
  "bar-error": () => terminal([["04-melody.yaml", "melody.yaml", (s) => s.replace("G4 ~ ~ C5 E5 ~ D5 C5", "G4 ~ ~ C5 E5 D5 C5")]], [["compile", "melody.yaml"]]),
  waveforms,
  envelope: envelopeFigure,
  "pulse-widths": pulseWidths,
  "pulse-motion": pulseMotion,
  vibrato: vibratoFigure,
  "note-ends": noteEnds,
  kick: kickFigure,
  "drum-grid": drumGrid,
  "drum-voices": () => voiceTraces("06-band.yaml", [{ id: 1, label: "Voice 1, melody" }, { id: 2, label: "Voice 2, bass" }, { id: 3, label: "Voice 3, drums" }], 8),
  "lint-finding": () => terminal([["06-lantern-road.yaml", "lantern-road.yaml"]], [["lint", "lantern-road.yaml"]]),
  "song-map": () => arrangement("07-sequences.yaml"), // ch07
  "arpeggio-steps": () => pitchSteps("08-arpeggio.yaml", 2, { frames: 30 }), // ch08
  "slide-steps": () => pitchSteps("08-slides.yaml", 3, { from: 1.35, frames: 72 }), // ch08
  "filter-sweep": () => cutoff("09-sweep.yaml", 36), // ch09
  "filter-pluck": () => cutoff("09-pluck.yaml", 1.12), // ch09
  "wheel-steps": () => pitchSteps("10-wavetable.yaml", 2, { frames: 36 }), // ch10
  "echo-voices": () => stemTraces("11-echo.yaml", [{ id: 1, label: "Voice 1, the melody" }, { id: 2, label: "Voice 2, its echo" }], 8, 20.4), // ch11
  "sample-drums": () => soundTrace("12-drums.yaml", 4, "The samples alone", VOICE[1]), // ch12
  "game-build": () => terminal([["13-cave-run.yaml", "cave.yaml"]], [["compile", "cave.yaml", "--target", "game", "--origin", "0x2000", "--symbols", "64tass", "-o", "cave"]]), // ch13
  "midi-losses": () => terminal([["06-lantern-road.yaml", "lantern-road.yaml"]], [["convert", "lantern-road.yaml", "lantern.mid"]]), // ch14
  "recovery-verdict": () => terminal([["06-lantern-road.yaml", "lantern-road.yaml"]], [["replica", "lantern-road.sid", "audible.yaml", "--seconds", "30"]], { setup: [["compile", "lantern-road.yaml", "-o", "lantern-road.sid"], ["reconstruct", "lantern-road.sid", "--seconds", "30", "--audible", "-o", "audible.yaml"]], keep: 6 }), // ch15
  "sid-header": () => terminal([["16-jukebox.yaml", "signals.yaml"]], [["sid", "info", "signals.sid"]], { setup: [["compile", "signals.yaml", "-o", "signals.sid"]] }), // ch16
  "score-errors": () => terminal([["17-last-orders.yaml", "slow.yaml", (s) => s.replace("instrument: stool", "instrument: stoool")]], [["compile", "slow.yaml"]]), // ch17
  "range-error": () => terminal([["17-last-orders.yaml", "slow.yaml", (s) => s.replace('timeline:\n  - {', 'timeline:\n  - { transpose: 36,').replace('timeline:\n  - { transpose: 36, bars: 6, layers: { v2: floor } }\n  - { bars: 6,', 'timeline:\n  - { bars: 6, layers: { v2: floor } }\n  - { transpose: 36, bars: 6,')]], [["compile", "slow.yaml"]]), // ch17
  "lint-muted": () => terminal([["17-last-orders.yaml", "slow.yaml", (s) => s.replace("vibrato: { depth: 0.25, rate: 5, delay: 20, fade: 24 } }", "vibrato: { depth: 0.25, rate: 5, delay: 20, fade: 24 },\n           filtertable: [{ cutoff: 30, route: [1] }] }")]], [["lint", "slow.yaml"]]), // ch17
  "library-sounds": librarySounds, // appC
};

/** Writes <name>.svg and <name>.tex for each figure named. */
export async function writeFigures(names, out, titles = {}) {
  mkdirSync(out, { recursive: true });
  for (const name of names) {
    const make = FIGURES[name];
    if (!make) throw new Error(`no figure named ${name}`);
    const drawing = await make();
    writeFileSync(join(out, `${name}.svg`), drawing.svg(titles[name] ?? name));
    writeFileSync(join(out, `${name}.tex`), drawing.tikz());
  }
}

if (workerData?.guideFigures) {
  const { guideFigures: batch, figureDir } = workerData;
  await writeFigures(batch.map(({ name }) => name), figureDir, Object.fromEntries(batch.map(({ name, caption }) => [name, caption])));
}
