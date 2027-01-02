// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDSource Player Exception.
// SIDSource 1.8 notation for rhythm, pitch and ornaments. `expandExpression` rewrites it into groove entries with an
// explicit length and pitch, which the parser and the compiler already know:
//
// - pattern text: cents (`E4-50c`), length in steps (`C4*1.5`, `-*2`), tuplets (`[C4 D4 E4]*2`) and grace notes (`{B4}C5`);
// - note fields: `grace`, `roll`, `trill` and `bend` with one or more points;
// - lengths as fractions (`1/3`);
// - `swing` and `feel` of a pattern or voice;
// - `slices` of a sample.

import { SidSourceValidationError, isRestToken, isTieToken, midiToNoteName, noteNameToMidi } from "../sidsource.js";

type Fields = Record<string, any>;
const isMap = (value: unknown): value is Fields => value !== null && typeof value === "object" && !Array.isArray(value);
const fail = (path: string, message: string): never => { throw new SidSourceValidationError(path, message); };

/** Longest grace note in beats; a grace note also never takes more than its share of half the main note. */
const GRACE_BEATS = 1 / 8;
/** Notes per beat of a trill without a rate. */
const TRILL_RATE = 8;
/** Longest part of a glide in beats: the player glides for at most 255 calls. */
const GLIDE_BEATS = 2;
const EPS = 1e-6;

const PITCH = /^([A-Ga-g][#b]?-?\d+)([+-]\d+(?:\.\d+)?)c$/;
const TOKEN = /^(\/?)(?:([^&!\s]+)&)?([^!@*:&]+)(?::([^!@*\s]*))?(!?)(?:@([^@!*]+))?(?:\*([\d./]+))?$/;
const PIECES = /\{[^}]*\}|\[|\](?:\*[^\s()|[\]]+)?|[()|]|[^\s,()|[\]{}]+/g;
/** Pattern text that needs this file; any other text is left to the 1.7 reader. */
const NEW_TEXT = /[[\]{}*]|[A-Ga-g][#b]?-?\d+[+-]\d+(?:\.\d+)?c(?![a-z])/;

/** A length in beats: a number, a fraction such as `1/3`, or a decimal that rounds a third, fifth, sixth, seventh or twelfth. */
export function parseBeats(raw: unknown, path: string): number {
  const text = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim() : "";
  const fraction = /^(\d+(?:\.\d+)?)\s*\/\s*(\d+)$/.exec(text);
  const value = fraction ? Number(fraction[1]) / Number(fraction[2]) : text === "" ? Number.NaN : Number(text);
  if (!Number.isFinite(value) || value <= 0) return fail(path, `expected a length in beats, such as 0.5 or 1/3, got ${JSON.stringify(raw)}`);
  const digits = fraction ? 0 : text.split(".")[1]?.length ?? 0;
  if (digits < 3 || Number.isInteger(value * 128)) return value;
  for (const part of [3, 6, 12, 7, 24]) {
    const count = Math.round(value * part);
    const exact = count / part;
    // One unit of the last digit covers 0.333, and 0.334 where a writer makes three lengths add up to 1.
    if (count > 0 && Math.abs(exact - value) <= 10 ** -digits + EPS) return exact;
  }
  return value;
}

interface Pitch { note: string; cents: number }

/** `E4`, or `E4-50c` with an offset in cents. */
function parsePitch(raw: unknown, path: string): Pitch {
  const text = typeof raw === "string" ? raw.trim() : "";
  const match = PITCH.exec(text);
  const pitch = match ? { note: match[1]!, cents: Number(match[2]) } : { note: text, cents: 0 };
  if (noteNameToMidi(pitch.note) === undefined) return fail(path, `expected a note such as E4 or E4-50c, got ${JSON.stringify(raw)}`);
  if (Math.abs(pitch.cents) > 100) fail(path, `${text}: the cents lie between -100 and 100; name the nearer note`);
  return pitch;
}

/** A pitch given as a note or as semitones from `from`; fractions of a semitone become cents. */
function targetPitch(raw: unknown, from: Pitch, path: string): Pitch {
  if (typeof raw === "string" && !/^[+-]?\d+(?:\.\d+)?$/.test(raw.trim())) return parsePitch(raw, path);
  const semitones = Number(raw);
  if (!Number.isFinite(semitones) || Math.abs(semitones) > 48) return fail(path, "expected a note such as E4, or semitones such as 2 or -0.5");
  const whole = Math.round(semitones);
  let midi = noteNameToMidi(from.note)! + whole;
  let cents = Math.round(((semitones - whole) * 100 + from.cents) * 100) / 100;
  if (Math.abs(cents) > 100) { midi += Math.sign(cents); cents -= 100 * Math.sign(cents); }
  return { note: midiToNoteName(midi), cents };
}

const withPitch = (entry: Fields, { note, cents }: Pitch): Fields => {
  const { cents: _old, ...rest } = entry;
  return { ...rest, note, ...(cents ? { cents } : {}) };
};

/** Fields that belong to the attack or to one place of a note; the notes slurred to it do not repeat them. */
const ATTACK_FIELDS = ["hit", "with", "chord", "accented", "level", "late", "set", "bend", "grace", "trill", "roll", "glide", "portamento", "fermata", "gate_off", "vibrato", "slide_from"];

function continuation(entry: Fields): Fields {
  const rest = { ...entry, legato: true };
  for (const key of ATTACK_FIELDS) delete (rest as Fields)[key];
  return rest;
}

/** The entries of one note with ornaments; their lengths add up to `len`. */
function expandNote(entry: Fields, len: number, path: string): Fields[] {
  const used = ["roll", "trill", "bend"].filter((key) => entry[key] !== undefined && !(key === "bend" && isPlainBend(entry.bend)));
  if (used.length > 1) fail(path, `use one of roll, trill and bend on a note, not ${used.join(" and ")}`);
  if (entry.grace !== undefined) {
    const list = typeof entry.grace === "string" ? entry.grace.trim().split(/[\s,]+/) : Array.isArray(entry.grace) ? entry.grace : [];
    if (!list.length || list[0] === "" || list.length > 8) fail(`${path}.grace`, "expected 1 to 8 notes, such as B4 or [B4, D5]");
    const main = pitchOf(entry, path);
    const size = Math.min(GRACE_BEATS, len / 2 / list.length);
    // The first grace note takes the attack, and the main note is slurred to the last one.
    const { grace: _grace, ...note } = entry;
    const attack: Fields = { ...note, len: size };
    for (const key of ["bend", "trill", "roll", "fermata", "gate_off"]) delete attack[key];
    const rest: Fields = { ...note, legato: true };
    for (const key of ["hit", "with", "accented", "level", "late"]) delete rest[key];
    return [...list.map((pitch: unknown, i: number) => withPitch(i ? continuation(attack) : attack, parsePitch(pitch, `${path}.grace`))),
      ...expandNote(rest, len - size * list.length, path)];
  }
  if (entry.roll !== undefined) {
    const { roll, late, fermata, ...rest } = entry;
    if (!Number.isInteger(roll) || roll < 2 || roll > 64) fail(`${path}.roll`, "expected the number of strokes in the note, an integer 2..64");
    if (entry.legato) fail(path, "a slurred note has no attack, so it cannot roll");
    return Array.from({ length: roll }, (_, i) => ({ ...rest, len: len / roll, ...(i === 0 && late !== undefined ? { late } : {}), ...(i === roll - 1 && fermata !== undefined ? { fermata } : {}) }));
  }
  if (entry.trill !== undefined) {
    const { trill, fermata, gate_off: gateOff, ...rest } = entry;
    const spec = isMap(trill) ? trill : { to: trill };
    const extra = Object.keys(spec).find((key) => key !== "to" && key !== "rate");
    if (extra !== undefined || spec.to === undefined) fail(`${path}.trill`, "expected the other note, or { to, rate } with the rate in notes per beat");
    const rate = spec.rate ?? TRILL_RATE;
    if (typeof rate !== "number" || !(rate >= 1 && rate <= 32)) fail(`${path}.trill.rate`, "expected 1 to 32 notes per beat");
    const main = pitchOf(entry, path);
    const other = targetPitch(spec.to, main, `${path}.trill.to`);
    // The trill ends on the main note.
    let count = Math.max(3, Math.round(len * rate));
    if (count % 2 === 0) count -= 1;
    return Array.from({ length: count }, (_, i) => ({ ...withPitch(i ? continuation(rest) : rest, i % 2 ? other : main), len: len / count,
      ...(i === count - 1 && fermata !== undefined ? { fermata } : {}), ...(i === count - 1 && gateOff !== undefined ? { gate_off: gateOff } : {}) }));
  }
  if (entry.bend !== undefined && !isPlainBend(entry.bend)) {
    const main = pitchOf(entry, path);
    const { bend, fermata, gate_off: gateOff, ...rest } = entry;
    return bendPath({ ...rest, len }, main, bend, len, path, false, { ...(fermata === undefined ? {} : { fermata }), ...(gateOff === undefined ? {} : { gate_off: gateOff }) });
  }
  return [{ ...entry, len }];
}

/** `{ to, frames }` with a whole number or a plain note, which the compiler reads itself. */
const isPlainBend = (bend: unknown): boolean => isMap(bend) && bend.beats === undefined && (typeof bend.to === "number" ? Number.isInteger(bend.to) : typeof bend.to === "string" && !/[.c]/.test(bend.to));
const pitchOf = (entry: Fields, path: string): Pitch => {
  if (noteNameToMidi(String(entry.note)) === undefined) return fail(path, "grace, trill and bend need a note with a pitch");
  return { note: String(entry.note), cents: Number(entry.cents ?? 0) };
};

/** A path of glides: every point is reached after its beats, and the last pitch lasts until the end of the note. */
function bendPath(first: Fields, main: Pitch, bend: unknown, len: number, path: string, tied: boolean, last: Fields): Fields[] {
  const raw = Array.isArray(bend) ? bend : [bend];
  if (!raw.length || raw.length > 64) fail(`${path}.bend`, "expected { to, beats } or a list of such points");
  // A single point may count video frames, as before 1.8; a path follows the tempo.
  if (raw.length === 1 && isMap(raw[0]) && raw[0].frames !== undefined && !tied) {
    const { note, cents } = targetPitch(raw[0].to, main, `${path}.bend.to`);
    return [{ ...withPitch(first, main), bend: { ...raw[0], to: note, ...(cents ? { cents } : {}) }, ...last }];
  }
  const points: Array<Pitch & { beats: number }> = [];
  let from = main;
  raw.forEach((point: unknown, i: number) => {
    const at = `${path}.bend${Array.isArray(bend) ? `[${i}]` : ""}`;
    if (!isMap(point) || point.to === undefined || point.beats === undefined || Object.keys(point).some((key) => key !== "to" && key !== "beats")) {
      return fail(at, "expected { to, beats }: the pitch and the beats of the glide to it");
    }
    const beats = parseBeats(point.beats, `${at}.beats`);
    const to = targetPitch(point.to, main, `${at}.to`);
    const parts = Math.ceil(beats / GLIDE_BEATS - EPS);
    const cents = (p: Pitch) => noteNameToMidi(p.note)! * 100 + p.cents;
    for (let k = 1; k < parts; k += 1) {
      const middle = cents(from) + (cents(to) - cents(from)) * k / parts;
      const midi = Math.round(middle / 100);
      points.push({ note: midiToNoteName(midi), cents: Math.round(middle - midi * 100), beats: beats / parts });
    }
    points.push({ ...to, beats: beats / parts });
    from = to;
  });
  const total = points.reduce((sum, point) => sum + point.beats, 0);
  if (total > len + EPS) fail(`${path}.bend`, `the glides last ${Number(total.toFixed(4))} beats, longer than the note (${Number(len.toFixed(4))})`);
  let left = len;
  return points.map((point, i) => {
    const length = i === points.length - 1 ? left : point.beats;
    left -= length;
    const end = i === points.length - 1 ? last : {};
    if (i === 0 && !tied) {
      return { ...withPitch(first, main), bend: { to: point.note, ...(point.cents ? { cents: point.cents } : {}), beats: point.beats }, len: length, ...end };
    }
    return { ...withPitch(continuation(first), point), portamento_beats: point.beats, len: length, ...end };
  });
}

/** Groove entries of pattern text. Lengths are in beats and left out where the pattern length applies. */
function readText(text: string, unit: number, kit: Fields, path: string): Fields[] {
  const pieces = text.match(PIECES) ?? [];
  let at = 0;
  let slur: "none" | "start" | "on" = "none";
  let grace: string | undefined;
  const multiple = (raw: string): number => parseBeats(raw, path);
  const read = (nested: boolean): Array<{ entry: Fields; steps: number }> => {
    const out: Array<{ entry: Fields; steps: number }> = [];
    while (at < pieces.length) {
      const piece = pieces[at++]!;
      if (piece.startsWith("]")) {
        if (!nested) fail(path, "] without [");
        at -= 1;
        return out;
      }
      if (grace !== undefined && !/^[^[()|{]/.test(piece)) fail(path, `the grace notes {${grace}} need a note right after them`);
      if (piece === "(") {
        if (slur !== "none") fail(path, "slurs cannot nest");
        slur = "start";
      } else if (piece === ")") {
        if (slur !== "on") fail(path, "unmatched or empty slur");
        slur = "none";
      } else if (piece === "|") {
        if (nested) fail(path, "a bar line cannot stand inside a tuplet");
        out.push({ entry: { bar: true }, steps: 0 });
      } else if (piece.startsWith("{")) {
        grace = piece.slice(1, -1).trim();
      } else if (piece === "[") {
        const items = read(true);
        const close = pieces[at++];
        if (close === undefined) return fail(path, "a tuplet needs a closing ]");
        const inside = items.reduce((sum, item) => sum + item.steps, 0);
        if (!inside) fail(path, "a tuplet needs notes");
        const steps = close.length > 1 ? multiple(close.slice(2)) : 1;
        for (const item of items) out.push({ entry: item.entry, steps: item.steps * steps / inside });
      } else {
        const rest = /^(-|\.|r|rest|~|_)(?:\*(.+))?$/.exec(piece);
        if (rest) { out.push({ entry: { note: isTieToken(rest[1]!) ? "~" : "-" }, steps: rest[2] ? multiple(rest[2]) : 1 }); continue; }
        if (/^[*!@]/.test(piece)) fail(path, `${piece} stands alone; it belongs to one note, as in (C4 D4*2) or (C4! D4)`);
        const match = TOKEN.exec(piece);
        if (!match) return fail(path, `invalid note token ${piece}; use [/][hit&]NOTE[cents][:chord][!][@instrument][*steps], for example E4-50c!@lead*1.5`);
        const [, slash, hit, note, chord, accent, inst, steps] = match;
        const drum = Object.prototype.hasOwnProperty.call(kit, note!);
        const entry: Fields = inst === "arp" ? { chord: note } : drum ? { note: "C3", inst: kit[note!], kitNote: true }
          : withPitch({}, parsePitch(note, path));
        if (inst !== undefined && inst !== "arp" && !drum) entry.inst = inst;
        if (hit) entry.hit = hit;
        if (chord !== undefined) entry.chord = chord;
        if (slash) entry.glide = true;
        if (accent) entry.accented = true;
        if (slur === "on") entry.legato = true;
        if (slur === "start") slur = "on";
        if (grace !== undefined) { entry.grace = grace; grace = undefined; }
        out.push({ entry, steps: steps === undefined ? 1 : multiple(steps) });
      }
    }
    if (nested) fail(path, "a tuplet needs a closing ]");
    return out;
  };
  const items = read(false);
  if (slur !== "none") fail(path, "unclosed slur");
  if (grace !== undefined) fail(path, `the grace notes {${grace}} need a note right after them`);
  return items.map(({ entry, steps }) => entry.bar || Math.abs(steps - 1) < EPS ? entry : { ...entry, len: steps * unit });
}

interface Timing { swing?: number; unit: number; feel?: number[] }

function readTiming(owner: Fields, inherited: Timing, path: string): Timing {
  const timing = { ...inherited };
  if (owner.swing !== undefined) {
    if (typeof owner.swing !== "number" || !(owner.swing >= 0.25 && owner.swing <= 0.75)) fail(`${path}.swing`, "expected 0.25 to 0.75, the place of the second note in a pair; 0.5 is even");
    timing.swing = owner.swing;
  }
  if (owner.feel !== undefined) {
    if (!Array.isArray(owner.feel) || !owner.feel.length || owner.feel.some((n) => !Number.isInteger(n) || Math.abs(n) > 64)) {
      fail(`${path}.feel`, "expected a list of player calls, one per pattern step, such as [0, 2, -1, 1]; positive steps sound later");
    }
    timing.feel = owner.feel;
  }
  return timing;
}

function expandPattern(pattern: Fields, voiceTiming: Timing, kit: Fields, path: string, version19: boolean): Fields {
  const { swing: _swing, feel: _feel, ...result } = pattern;
  if (pattern.length !== undefined && (typeof pattern.length === "string" || !Number.isInteger(pattern.length * 128))) result.length = parseBeats(pattern.length, `${path}.length`);
  const unit = Number(result.length ?? 1);
  const timing = readTiming(pattern, voiceTiming, path);
  const timed = timing.swing !== undefined || timing.feel !== undefined;
  let groove: unknown = pattern.groove;
  let at = `${path}.groove`;
  if (isMap(pattern.drums) && typeof pattern.drums.steps === "string" && timed) {
    const own = isMap(pattern.drums.kit) ? pattern.drums.kit : kit;
    at = `${path}.drums.steps`;
    groove = [...pattern.drums.steps.replace(/\s/g, "")].map((step) => step === "." ? "-" : step === "|" ? "|"
      : Object.prototype.hasOwnProperty.call(own, step) ? { note: "C3", inst: own[step], kitNote: true } : fail(at, `no kit instrument for ${JSON.stringify(step)}`));
    delete result.drums;
  }
  if (groove === undefined) {
    if (timed && (pattern.swing !== undefined || pattern.feel !== undefined)) fail(path, "swing and feel need a groove or drums pattern");
    return result;
  }
  // A bar line at the start or the end adds no bar.
  const trimBars = (text: unknown, first: boolean, last: boolean) => {
    if (typeof text !== "string") return text;
    const from = first ? text.replace(/^\s*\|/, "") : text;
    return last ? from.replace(/\|\s*$/, "") : from;
  };
  groove = Array.isArray(groove) ? groove.map((entry, i, all) => trimBars(entry, i === 0, i === all.length - 1)) : trimBars(groove, true, true);
  const list = Array.isArray(groove) ? groove : [groove];
  if (!timed && !list.some((entry) => typeof entry === "string" ? NEW_TEXT.test(entry) : needsWork(entry, kit))) return { ...result, groove };

  const flat = list.flatMap((entry: unknown, i: number): unknown[] => {
    if (entry === null) return [{ note: "~" }];
    if (typeof entry === "string") return readText(entry, unit, kit, Array.isArray(groove) ? `${at}[${i}]` : at);
    return [entry];
  });
  let place = 0;
  let sounding: Pitch | undefined;
  let voice: Fields = {};
  const out: unknown[] = [];
  flat.forEach((raw, i) => {
    if (!isMap(raw)) { out.push(raw); return; }
    if (raw.bar) { out.push("|"); return; }
    const here = `${at}[${i}]`;
    let entry: Fields = { ...raw };
    if (entry.len !== undefined) entry.len = parseBeats(entry.len, `${here}.len`);
    const len = Number(entry.len ?? unit);
    const start = place;
    place += len;
    const token = typeof entry.note === "string" ? entry.note.trim() : undefined;
    if (token !== undefined && isRestToken(token)) { sounding = undefined; out.push(plain(entry, "-")); return; }
    if (token !== undefined && isTieToken(token) && entry.bend === undefined) { out.push(plain(entry, "~")); return; }
    if (token !== undefined && !isTieToken(token) && Object.prototype.hasOwnProperty.call(kit, token)) entry = { ...entry, note: "C3", inst: kit[token], kitNote: true };
    else if (token !== undefined && PITCH.test(token)) entry = withPitch(entry, parsePitch(token, `${here}.note`));
    let notes: Fields[];
    if (token !== undefined && isTieToken(token)) {
      if (!sounding) return fail(here, "a bend on a tie needs a note before it in the same pattern");
      const { bend, fermata, ...rest } = entry;
      notes = bendPath({ ...rest, ...voice }, sounding, bend, len, here, true, fermata === undefined ? {} : { fermata });
    } else notes = entry.note === undefined ? [entry] : expandNote(entry, len, here);
    const last = notes[notes.length - 1]!;
    const bend = last.bend;
    if (last.note !== undefined && noteNameToMidi(String(last.note)) !== undefined) {
      const own = { note: String(last.note), cents: Number(last.cents ?? 0) };
      sounding = isMap(bend) ? (bend.cents !== undefined || bend.beats !== undefined ? { note: String(bend.to), cents: Number(bend.cents ?? 0) } : targetPitch(bend.to, own, here)) : own;
      voice = entry.inst === undefined ? {} : { inst: entry.inst };
    }
    // A 1.9 attack's filter or volume command belongs to the start of the written entry.
    if (version19 && entry.set !== undefined && entry.legato !== true && token !== undefined && !isTieToken(token)) {
      notes = notes.map((note, i) => {
        if (i === 0) return note;
        const { set: _set, ...remaining } = note;
        return remaining;
      });
    }
    let offset = start;
    for (const note of notes) {
      const length = Number(note.len ?? unit);
      out.push(placed(note, offset, length));
      offset += length;
    }
  });
  return { ...result, groove: out };

  function plain(entry: Fields, token: string): unknown {
    if (entry.set !== undefined) return { ...entry, note: token };
    return entry.len === undefined && entry.fermata === undefined && (!version19 || entry.late === undefined) ? token : { ...entry, note: token };
  }

  /** The timing of the note that starts at `offset` beats of the pattern. */
  function placed(note: Fields, offset: number, length: number): Fields {
    const next = { ...note };
    if (next.len !== undefined && Math.abs(length - unit) < EPS && note.len !== unit) delete next.len;
    if (timing.swing !== undefined) {
      const slot = Math.round(offset / timing.unit);
      next.late_beats = slot % 2 === 1 && Math.abs(slot * timing.unit - offset) < EPS ? (2 * timing.swing - 1) * timing.unit : 0;
    }
    const late = Number(next.late ?? 0) + (timing.feel ? timing.feel[Math.floor(offset / unit + EPS) % timing.feel.length]! : 0);
    if (Number.isInteger(late) && late !== 0) next.late = late;
    return next;
  }
}

function needsWork(entry: unknown, kit: Fields): boolean {
  if (!isMap(entry)) return false;
  if (["grace", "roll", "trill"].some((key) => entry[key] !== undefined) || (entry.bend !== undefined && !isPlainBend(entry.bend))) return true;
  if (typeof entry.len === "string" || (typeof entry.len === "number" && !Number.isInteger(entry.len * 128))) return true;
  return typeof entry.note === "string" && (PITCH.test(entry.note.trim()) || Object.prototype.hasOwnProperty.call(kit, entry.note.trim()));
}

/** Rewrites the 1.8 notation of every voice. The input is not changed. */
export function expandExpression(score: Fields, version19 = false): Fields {
  if (!Array.isArray(score.voices)) return score;
  const kit: Fields = isMap(score.kit) ? score.kit : {};
  const unit = typeof score.swing_unit === "number" ? score.swing_unit : 0.25;
  const voices = score.voices.map((voice: unknown, v: number) => {
    if (!isMap(voice)) return voice;
    const path = `$.voices[${v}]`;
    const timing = readTiming(voice, { unit }, path);
    const { swing: _swing, feel: _feel, ...rest } = voice;
    if (!isMap(voice.patterns)) return rest;
    return { ...rest, patterns: Object.fromEntries(Object.entries(voice.patterns).map(([name, pattern]) =>
      [name, isMap(pattern) ? expandPattern(pattern, timing, kit, `${path}.patterns.${name}`, version19) : pattern])) };
  });
  const holds = JSON.stringify(voices).includes('"fermata"');
  if (holds && score.tracks !== undefined) fail("$.tracks", "a fermata holds every voice and is not available with tracks, which run independently");
  if (holds && /"tempo":\{[^}]*"frames"/.test(JSON.stringify([{ tempo: score.tempo }, score.timeline, score.sections, score.songs]))) {
    fail("$.tempo", "a fermata needs a tempo in BPM, not a frame grid");
  }
  return { ...score, voices, ...(isMap(score.samples) ? { samples: expandSlices(score) } : {}) };
}

/**
 * `slices: 8` of a sample definition `break` defines the samples `break.1` to `break.8`. Only those that the score plays
 * are kept, and the whole sample only when the score plays it, because every definition takes memory.
 */
function expandSlices(score: Fields): Fields {
  const samples = score.samples as Fields;
  if (!isMap(samples.defs) || !Object.values(samples.defs).some((def) => isMap(def) && def.slices !== undefined)) return samples;
  const played = JSON.stringify([score.voices, score.kit, score.instruments, samples.voices, samples.triggers]);
  const plays = (name: string) => played.includes(JSON.stringify(name)) || played.includes(JSON.stringify(`sample:${name}`));
  const defs: Fields = {};
  for (const [name, def] of Object.entries(samples.defs)) {
    if (!isMap(def) || def.slices === undefined) { defs[name] = def; continue; }
    const { slices, ...source } = def;
    const path = `$.samples.defs.${name}.slices`;
    if (!Number.isInteger(slices) || slices < 2 || slices > 64) fail(path, "expected the number of equal parts, an integer 2..64");
    if (source.slice !== undefined || source.start_ms !== undefined || source.end_ms !== undefined) fail(path, "slices divides the whole sample; remove slice, start_ms and end_ms");
    const parts = Array.from({ length: slices }, (_, i) => i + 1).filter((part) => plays(`${name}.${part}`));
    if (plays(name) || !parts.length) defs[name] = source;
    for (const part of parts) {
      if (samples.defs[`${name}.${part}`] !== undefined) fail(path, `${name}.${part} is also defined on its own`);
      defs[`${name}.${part}`] = { ...source, slice: `${part}/${slices}` };
    }
  }
  return { ...samples, defs };
}

const CUSTOMARY_METERS = new Set(["2/4", "3/4", "4/4", "5/4", "6/8", "7/8", "9/8", "12/8"]);

/** The first construct of this file in a raw score, for the message that a 1.7 score gets. */
export function findExpression(score: Fields): { path: string; what: string } | undefined {
  const meter = (raw: unknown, path: string) => {
    const sig = isMap(raw) ? raw.sig : raw;
    return typeof sig === "string" && /^\d+\/(2|4|8|16)$/.test(sig) && !CUSTOMARY_METERS.has(sig) ? { path, what: `the metre ${sig} and other free time signatures` } : undefined;
  };
  const sections: Array<[string, unknown]> = [
    ...(Array.isArray(score.timeline) ? score.timeline.map((section: unknown, i: number): [string, unknown] => [`$.timeline[${i}]`, section]) : []),
    ...(isMap(score.sections) ? Object.entries(score.sections).map(([name, section]): [string, unknown] => [`$.sections.${name}`, section]) : []),
  ];
  const found = meter(score.meter, "$.meter") ?? sections.map(([path, section]) => isMap(section) ? meter(section.meter, `${path}.meter`) : undefined).find(Boolean);
  if (found) return found;
  for (const [path, section] of sections) if (isMap(section) && isMap(section.tempo) && section.tempo.from !== undefined) return { path: `${path}.tempo.from`, what: "tempo changes with from" };
  if (isMap(score.tuning) && isMap(score.tuning.cents)) return { path: "$.tuning.cents", what: "cents per note name" };
  if (isMap(score.samples)) {
    const { defs, voices, triggers } = score.samples;
    const sources: Array<[string, unknown]> = [
      ...Object.entries(isMap(defs) ? defs : {}).map(([name, def]): [string, unknown] => [`$.samples.defs.${name}`, def]),
      ...Object.entries({ voices, triggers }).flatMap(([list, items]) => (Array.isArray(items) ? items : []).map((item, i): [string, unknown] => [`$.samples.${list}[${i}]`, item])),
    ];
    for (const [path, source] of sources) for (const key of ["slices", "slice", "start_ms", "end_ms", "reverse"]) {
      if (isMap(source) && source[key] !== undefined) return { path: `${path}.${key}`, what: `sample fields such as ${key}` };
    }
  }
  if (isMap(score.instruments)) for (const [name, inst] of Object.entries(score.instruments)) for (const key of ["detune", "gate_off"]) {
    if (isMap(inst) && inst[key] !== undefined) return { path: `$.instruments.${name}.${key}`, what: `instrument fields such as ${key}` };
  }
  if (!Array.isArray(score.voices)) return undefined;
  for (const [v, voice] of score.voices.entries()) {
    if (!isMap(voice)) continue;
    for (const key of ["swing", "feel"]) if (voice[key] !== undefined) return { path: `$.voices[${v}].${key}`, what: `voice fields such as ${key}` };
    if (!isMap(voice.patterns)) continue;
    for (const [name, pattern] of Object.entries(voice.patterns)) {
      if (!isMap(pattern)) continue;
      const path = `$.voices[${v}].patterns.${name}`;
      for (const key of ["swing", "feel", "gate_off"]) if (pattern[key] !== undefined) return { path: `${path}.${key}`, what: `pattern fields such as ${key}` };
      if (typeof pattern.length === "string" && pattern.length.includes("/")) return { path: `${path}.length`, what: "lengths written as fractions" };
      for (const entry of typeof pattern.groove === "string" ? [pattern.groove] : Array.isArray(pattern.groove) ? pattern.groove : []) {
        if (typeof entry === "string" && NEW_TEXT.test(entry)) return { path: `${path}.groove`, what: "cents, note lengths (*), tuplets ([ ]) and grace notes ({ }) in pattern text" };
        if (!isMap(entry)) continue;
        const key = ["cents", "late", "fermata", "grace", "roll", "trill"].find((name) => entry[name] !== undefined)
          ?? (typeof entry.len === "string" && entry.len.includes("/") ? "len as a fraction" : entry.bend !== undefined && !isPlainBend(entry.bend) && (Array.isArray(entry.bend) || (isMap(entry.bend) && entry.bend.beats !== undefined)) ? "bend with beats" : undefined);
        if (key) return { path: `${path}.groove`, what: `note fields such as ${key}` };
      }
    }
  }
  return undefined;
}
