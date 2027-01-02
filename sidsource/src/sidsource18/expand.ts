// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDSource Player Exception.
// SIDSource 1.8 authoring constructs. `expandScore` rewrites a 1.8 document into the constructs of 1.7 before it is
// parsed, so the parser, the compiler and the player see plain instruments, tables and notes:
//
// - instrument `extends`: fields inherited from another instrument;
// - pulse and filter table step `{ to, frames, curve }`: a ramp to an absolute value;
// - wavetable step `note: chord` and the note form `C4:m7`: a chord arpeggio inside any instrument;
// - the note form `k&C2` and the note field `hit`: a drum attack in front of a pitched note on one channel;
// - the note field `with`: instrument fields replaced for one note;
// - cents, tuplets, note lengths, ornaments, swing and feel (see expression.ts).
//
// The step fields `every` (pulse and filter tables) and `cents` (wavetables) are parsed and compiled directly.

import { SIDSOURCE_CHORD_QUALITIES, SidSourceValidationError, compactTokens, noteNameToMidi, midiToNoteName, type SidModel } from "../sidsource.js";
import { resolveCutoff } from "../sidSourceFilterModel.js";
import { MODERN_LIBRARY } from "../sidSourceInstrumentLibrary.js";

import { expandExpression, findExpression } from "./expression.js";

type Fields = Record<string, any>;
type RegisterKind = "pulsetable" | "filtertable";
const TABLE_KINDS = ["wavetable", "pulsetable", "filtertable"] as const;

/** Longest drum attack that `k&C2` plays when the note does not set `hit: { frames }`. */
export const DEFAULT_HIT_FRAMES = 8;
/** Straight segments that approximate a curved ramp. */
const CURVE_SEGMENTS = 5;
const CURVES: Record<string, (t: number) => number> = {
  linear: (t) => t,
  exp: (t) => (1 - Math.exp(-4 * t)) / (1 - Math.exp(-4)),
  ease: (t) => t * t * (3 - 2 * t),
};
const CHORD_ORDERS = ["up", "down", "updown"];
const FILTER_TYPES: Record<number, string> = {
  0x10: "lowpass", 0x20: "bandpass", 0x40: "highpass", 0x30: "lowpass+bandpass", 0x50: "lowpass+highpass", 0x60: "bandpass+highpass", 0x70: "all",
};

const isMap = (value: unknown): value is Fields => value !== null && typeof value === "object" && !Array.isArray(value);
const isRef = (value: unknown): value is Fields => isMap(value) && value.use !== undefined;
const fail = (path: string, message: string): never => { throw new SidSourceValidationError(path, message); };

/** A note token that uses a 1.8 form: `hit&` in front of the note, or a chord quality behind it. */
const EXTENDED_TOKEN = /^(\/?)(?:([^&!\s]+)&)?([A-Ga-g][#b]?-?\d+)(?::([^!@\s]*))?(!?)(?:@([^@!]+))?$/;
const isExtendedToken = (token: string): boolean => /&/.test(token) || /^\/?[A-Ga-g][#b]?-?\d+:/.test(token);

/** The path of the first 1.8 construct in a raw score, or undefined. Used to tell a 1.7 score which version it needs. */
export function find18Construct(score: Fields): { path: string; what: string } | undefined {
  const steps = (table: unknown): unknown[] => Array.isArray(table) ? table : isMap(table) && Array.isArray(table.steps) ? table.steps : [];
  const table = (kind: string, value: unknown, path: string) => {
    if (kind === "pulsetable" && isMap(value) && value.continue !== undefined) return { path: path.replace(/\.steps$/, "") + ".continue", what: "continue in a pulsetable" };
    const at = steps(value).findIndex((step) => isMap(step) && (kind === "wavetable" ? step.note === "chord" || step.cents !== undefined || step.add !== undefined || /^noise\+/.test(String(step.wave)) : step.to !== undefined || step.every !== undefined));
    return at < 0 ? undefined : { path: `${path}[${at}]`, what: kind === "wavetable" ? "note: chord, cents, add and noise combined with a waveform in a wavetable step" : `to and every in a ${kind} step` };
  };
  if (isMap(score.instruments)) for (const [name, inst] of Object.entries(score.instruments)) {
    if (!isMap(inst)) continue;
    if (inst.extends !== undefined) return { path: `$.instruments.${name}.extends`, what: "extends" };
    for (const kind of TABLE_KINDS) { const found = table(kind, inst[kind], `$.instruments.${name}.${kind}`); if (found) return found; }
  }
  if (isMap(score.tables)) for (const kind of TABLE_KINDS) if (isMap(score.tables[kind])) for (const [name, value] of Object.entries(score.tables[kind])) {
    const found = table(kind, value, `$.tables.${kind}.${name}.steps`);
    if (found) return found;
  }
  if (score.call_rate !== undefined) return { path: "$.call_rate", what: "call_rate" };
  if (isMap(score.samples)) {
    for (const key of ["method", "on_voice", "bits"]) if (score.samples[key] !== undefined) return { path: `$.samples.${key}`, what: "method, on_voice and bits of samples" };
    if (isMap(score.samples.defs)) for (const [name, def] of Object.entries(score.samples.defs)) if (isMap(def) && def.levels !== undefined) return { path: `$.samples.defs.${name}.levels`, what: "sample levels" };
  }
  if (Array.isArray(score.voices)) for (const [v, voice] of score.voices.entries()) {
    if (!isMap(voice) || !isMap(voice.patterns)) continue;
    for (const [name, pattern] of Object.entries(voice.patterns)) {
      if (!isMap(pattern)) continue;
      const path = `$.voices[${v}].patterns.${name}.groove`;
      const entries = typeof pattern.groove === "string" ? [pattern.groove] : Array.isArray(pattern.groove) ? pattern.groove : [];
      for (const entry of entries) {
        if (typeof entry === "string" && entry.split(/[\s,()|]+/).some(isExtendedToken)) return { path, what: "chord notes (C4:m7) and drum attacks (k&C2)" };
        if (isMap(entry) && (entry.with !== undefined || entry.hit !== undefined || (entry.note !== undefined && entry.chord !== undefined))) return { path, what: "the note fields with, hit and note + chord" };
      }
    }
  }
  return findExpression(score);
}

/** A built-in instrument in the form a score writes. */
function libraryInstrument(name: string): Fields | undefined {
  if (!Object.prototype.hasOwnProperty.call(MODERN_LIBRARY, name)) return undefined;
  const { ...inst } = structuredClone(MODERN_LIBRARY[name]!) as Fields;
  for (const [kind, key] of [["pulsetable", "set"], ["filtertable", "cutoff"]] as const) {
    if (!inst[kind]) continue;
    const { steps, loop, reset } = inst[kind];
    inst[kind] = {
      steps: steps.map((step: Fields) => ({ [step.add ? "add" : key]: step.hz ?? step.value, frames: step.frames,
        ...(step.resonance === undefined ? {} : { resonance: step.resonance }), ...(step.type === undefined ? {} : { type: FILTER_TYPES[step.type] }) })),
      ...(loop === undefined ? {} : { loop }), ...(reset === undefined ? {} : { reset }),
    };
  }
  return inst;
}

/** Rewrites a 1.8 score to 1.7 constructs. The input is not changed. */
export function expandScore(input: Fields, version19 = false): Fields {
  const score: Fields = { ...expandExpression(input, version19) };
  const model = filterModel(score.sids);

  // 1. Inheritance.
  const written: Fields = isMap(score.instruments) ? score.instruments : {};
  const flat: Record<string, Fields> = Object.create(null);
  const flatten = (name: string, chain: string[], path: string): Fields => {
    if (flat[name]) return flat[name]!;
    if (name.startsWith("lib:")) return libraryInstrument(name.slice(4)) ?? fail(path, `unknown built-in instrument ${JSON.stringify(name)}`);
    if (!Object.prototype.hasOwnProperty.call(written, name)) fail(path, `unknown instrument ${JSON.stringify(name)}`);
    if (chain.includes(name)) fail(path, `the instruments extend each other in a cycle: ${[...chain, name].join(" -> ")}`);
    const raw = written[name];
    if (!isMap(raw)) return raw as Fields;
    const at = `$.instruments.${name}`;
    let inst = raw;
    if (raw.extends !== undefined) {
      if (typeof raw.extends !== "string") fail(`${at}.extends`, "expected an instrument name");
      inst = overlay(flatten(raw.extends, [...chain, name], `${at}.extends`), raw);
      delete inst.extends;
    }
    return (flat[name] = inst);
  };
  for (const name of Object.keys(written)) flatten(name, [], `$.instruments.${name}`);

  // 2. Ramps. A ramp becomes several steps, so every step number that points into the table moves with it.
  const moved = new Map<string, number[]>();
  const expanded: Record<string, Fields> = Object.create(null);
  const expandInstrument = (inst: Fields, path: string, name?: string): Fields => {
    if (!isMap(inst)) return inst;
    let result = inst;
    for (const kind of ["pulsetable", "filtertable"] as const) {
      const table = inst[kind];
      if (table === undefined || isRef(table)) continue;
      const own = Array.isArray(table) ? { steps: table, ...(inst.loop === undefined || inst.loop >= table.length ? {} : { loop: inst.loop }) } : table;
      const next = expandRamps(kind, own, `${path}.${kind}${Array.isArray(table) ? "" : ".steps"}`, model, own.continue === true ? undefined : inst.pulse_width);
      if (!next) continue;
      if (name !== undefined) moved.set(`${kind}:${name}`, next.index);
      result = { ...result, [kind]: next.table };
    }
    // `loop` belongs to tables written as lists; after both register tables became mappings it may have no list left.
    if (result !== inst && result.loop !== undefined && !Array.isArray(result.wavetable) && !Array.isArray(result.pulsetable) && !Array.isArray(result.filtertable)) {
      result = { ...result };
      delete result.loop;
    }
    return result;
  };
  for (const [name, inst] of Object.entries(flat)) expanded[name] = expandInstrument(inst, `$.instruments.${name}`, name);
  if (isMap(score.tables)) {
    const tables: Fields = { ...score.tables };
    for (const kind of ["pulsetable", "filtertable"] as const) {
      if (!isMap(tables[kind])) continue;
      tables[kind] = Object.fromEntries(Object.entries(tables[kind] as Fields).map(([name, table]) => {
        const next = isMap(table) ? expandRamps(kind, table, `$.tables.${kind}.${name}.steps`, model) : undefined;
        if (next) moved.set(`${kind}:${name}`, next.index);
        return [name, next?.table ?? table];
      }));
    }
    if (isMap(tables.wavetable)) tables.wavetable = Object.fromEntries(Object.entries(tables.wavetable as Fields).map(([name, table]) =>
      [name, isMap(table) && Array.isArray(table.steps) ? { ...table, steps: singleTone(table.steps, `$.tables.wavetable.${name}.steps`) } : table]));
    score.tables = tables;
  }
  const relocate = (kind: string, ref: Fields): Fields => {
    const index = moved.get(`${kind}:${ref.use}`);
    return index && typeof ref.step === "number" && index[ref.step] !== undefined ? { ...ref, step: index[ref.step] } : ref;
  };
  const relocateInstrument = (inst: Fields): Fields => {
    if (!isMap(inst) || !moved.size) return inst;
    const result = { ...inst };
    for (const kind of TABLE_KINDS) {
      const table = result[kind];
      if (isRef(table)) result[kind] = relocate(kind, table);
      else result[kind] = relocateJumps(kind, table, relocate);
      if (result[kind] === undefined) delete result[kind];
    }
    return result;
  };
  if (moved.size) {
    for (const name of Object.keys(expanded)) expanded[name] = relocateInstrument(expanded[name]!);
    if (isMap(score.tables)) for (const kind of TABLE_KINDS) if (isMap(score.tables[kind])) {
      score.tables[kind] = Object.fromEntries(Object.entries(score.tables[kind] as Fields).map(([name, table]) => [name, relocateJumps(kind, table, relocate)]));
    }
  }

  // 3. Notes. Each combination of instrument, chord, drum attack and replaced fields becomes one derived instrument.
  const derived = new Map<string, { name: string; inst: Fields }>();
  const derive = (base: string | undefined, use: { chord?: number[]; label?: string; hit?: string; hitFrames?: number; with?: Fields }, path: string): string => {
    const key = JSON.stringify([base ?? null, use.chord, use.hit, use.hitFrames, use.with]);
    const known = derived.get(key);
    if (known) return known.name;
    let inst: Fields = base === undefined ? {} : base.startsWith("lib:") ? flatten(base, [], path) : expanded[base] ?? fail(path, `unknown instrument ${JSON.stringify(base)}`);
    if (use.with) {
      const raw = overlay(base === undefined ? {} : flatten(base, [], path), use.with);
      inst = relocateInstrument(expandInstrument(raw, `${path}.with`));
    }
    if (use.chord) inst = withChord(inst, use.chord, score.tables, base ?? "the voice", path);
    else if (use.hit && Array.isArray(inst.wavetable)) inst = { ...inst, wavetable: singleTone(inst.wavetable, path) };
    if (use.hit) {
      const drum = use.hit.startsWith("lib:") || !expanded[use.hit] ? flatten(use.hit, [], path) : expanded[use.hit]!;
      inst = withHit(inst, drum, use.hit, use.hitFrames, score.tables, path);
    }
    const stem = `${(base ?? "voice").replace(/^lib:/, "lib.")}${use.label === undefined ? "" : `<${use.label || "maj"}>`}${use.hit ? `<${use.hit.replace(/^lib:/, "")}&>` : ""}`;
    let name = stem;
    const taken = (n: string) => n in expanded || [...derived.values()].some((d) => d.name === n);
    for (let n = 2; use.with ? n === 2 || taken(name) : taken(name); n += 1) name = `${stem}<${n - 1}>`;
    derived.set(key, { name, inst });
    return name;
  };

  const kit: Fields = isMap(score.kit) ? score.kit : {};
  const hitName = (hit: string): string => Object.prototype.hasOwnProperty.call(kit, hit) ? String(kit[hit]) : hit;
  if (Array.isArray(score.voices)) score.voices = score.voices.map((voice: unknown, v: number) => {
    if (!isMap(voice) || !isMap(voice.patterns)) return voice;
    const own = typeof voice.instrument === "string" ? voice.instrument : undefined;
    let changed = false;
    const patterns = Object.fromEntries(Object.entries(voice.patterns as Fields).map(([name, pattern]) => {
      if (!isMap(pattern) || pattern.groove === undefined) return [name, pattern];
      const next = expandGroove(pattern.groove, own, `$.voices[${v}].patterns.${name}.groove`);
      if (next === pattern.groove) return [name, pattern];
      changed = true;
      return [name, { ...pattern, groove: next }];
    }));
    return changed ? { ...voice, patterns } : voice;
  });

  function expandGroove(groove: unknown, own: string | undefined, path: string): unknown {
    if (typeof groove === "string") return expandText(groove, own, path) ?? groove;
    if (!Array.isArray(groove)) return groove;
    let changed = false;
    const entries = groove.flatMap((entry: unknown, i: number) => {
      if (typeof entry === "string") {
        const next = expandText(entry, own, `${path}[${i}]`);
        if (next) changed = true;
        return next ?? [entry];
      }
      const next = isMap(entry) ? expandNote(entry, own, `${path}[${i}]`) : entry;
      if (next !== entry) changed = true;
      return [next];
    });
    return changed ? entries : groove;
  }

  /** The entries of pattern text with 1.8 notes, or undefined when the text has none. */
  function expandText(text: string, own: string | undefined, path: string): unknown[] | undefined {
    const instruments = new Set<string>();
    const next = text.replace(/[^\s,()|]+/g, (token) => {
      if (!isExtendedToken(token)) return token;
      const match = EXTENDED_TOKEN.exec(token) ?? fail(path, `invalid note token ${token}; use [/][hit&]NOTE[:chord][!][@instrument], for example k&C2@bass or C4:m7@pluck`);
      const [, slash, hit, note, quality, accent, instrument] = match as unknown as string[];
      const name = derive(instrument ?? own, {
        ...(quality === undefined ? {} : { chord: chordTones(quality, path), label: quality }),
        ...(hit ? { hit: hitName(hit) } : {}),
      }, path);
      instruments.add(name);
      return `${slash}${note}${accent}@${name}`;
    });
    if (!instruments.size) return undefined;
    const lengths = compactTokens(next, path, kit as Record<string, string>);
    return lengths.map((entry) => isMap(entry) && entry.legato === true && instruments.has(entry.inst) ? changeOnLegato(entry) : entry);
  }

  /** A slurred note keeps its instrument, so a chord on it moves the running wavetable instead. */
  function changeOnLegato(entry: Fields): Fields {
    const { inst, ...rest } = entry;
    return { ...rest, set: { ...(isMap(rest.set) ? rest.set : {}), wavetable: { use: inst, step: 0 } } };
  }

  function expandNote(entry: Fields, own: string | undefined, path: string): Fields {
    let result = entry;
    if (isMap(entry.set)) {
      const set = { ...entry.set };
      let moves = false;
      for (const kind of TABLE_KINDS) if (isRef(set[kind])) { const ref = relocate(kind, set[kind]); moves ||= ref !== set[kind]; set[kind] = ref; }
      if (moves) result = { ...entry, set };
    }
    const chord = entry.note !== undefined && entry.chord !== undefined;
    if (!chord && entry.hit === undefined && entry.with === undefined) return result;
    const { chord: tones, hit, with: replaced, inst, ...rest } = result;
    if (entry.note === undefined || entry.note === "~") fail(path, "with and hit need a note; change a held note with set");
    if (inst !== undefined && typeof inst !== "string") fail(`${path}.inst`, "expected an instrument name");
    if (replaced !== undefined && !isMap(replaced)) fail(`${path}.with`, "expected instrument fields, such as { adsr: [0, 4, 8, 2] }");
    if (entry.legato === true && (hit !== undefined || replaced !== undefined)) fail(path, "a legato note has no attack; use set to change it");
    const drum = hit === undefined ? undefined : isMap(hit) ? hit : { inst: hit };
    if (drum && (typeof drum.inst !== "string" || Object.keys(drum).some((key) => key !== "inst" && key !== "frames"))) fail(`${path}.hit`, "expected an instrument or kit letter, or { inst, frames }");
    if (drum?.frames !== undefined && !(Number.isInteger(drum.frames) && drum.frames >= 1 && drum.frames <= 64)) fail(`${path}.hit.frames`, "expected an integer 1..64");
    const name = derive(inst ?? own, {
      ...(chord ? { chord: chordTones(tones, `${path}.chord`), label: Array.isArray(tones) ? tones.join(".") : String(tones) } : {}),
      ...(drum ? { hit: hitName(drum.inst), ...(drum.frames === undefined ? {} : { hitFrames: drum.frames }) } : {}),
      ...(replaced === undefined ? {} : { with: replaced }),
    }, path);
    const next = { ...rest, inst: name };
    return chord && entry.legato === true ? changeOnLegato(next) : next;
  }

  // 4. A `chord` step without a chord plays the note itself.
  const instruments: Fields = {};
  for (const [name, inst] of Object.entries(expanded)) {
    instruments[name] = isMap(inst) && Array.isArray(inst.wavetable) ? { ...inst, wavetable: singleTone(inst.wavetable, `$.instruments.${name}.wavetable`) } : inst;
  }
  for (const { name, inst } of derived.values()) instruments[name] = inst;
  if (score.instruments !== undefined || derived.size) score.instruments = instruments;
  return score;
}

/** `over` on top of `base`. `loop` belongs to the tables written with it, so replacing a table drops an inherited loop. */
function overlay(base: Fields, over: Fields): Fields {
  const result: Fields = { ...base, ...over };
  if (TABLE_KINDS.some((kind) => over[kind] !== undefined) && over.loop === undefined && base.loop !== undefined) {
    // The other list tables keep the loop they were written with.
    for (const kind of ["pulsetable", "filtertable"] as const) {
      if (over[kind] === undefined && Array.isArray(base[kind]) && base.loop < base[kind].length) result[kind] = { steps: base[kind], loop: base.loop };
    }
    if (over.wavetable !== undefined || !Array.isArray(base.wavetable)) delete result.loop;
    else for (const kind of ["pulsetable", "filtertable"] as const) if (Array.isArray(over[kind])) result[kind] = { steps: over[kind] };
  }
  if (over.waveform !== undefined || over.wave !== undefined) { if (over.waveform === undefined) delete result.waveform; else if (over.wave === undefined) delete result.wave; }
  return result;
}

function chordTones(chord: unknown, path: string): number[] {
  if (Array.isArray(chord)) {
    if (!chord.length || chord.length > 32 || chord.some((n) => !Number.isInteger(n) || n < -48 || n > 48)) fail(path, "expected 1..32 semitone offsets from -48 to 48");
    return chord as number[];
  }
  if (typeof chord !== "string" || !Object.prototype.hasOwnProperty.call(SIDSOURCE_CHORD_QUALITIES, chord)) {
    return fail(path, `unknown chord quality ${JSON.stringify(chord)}; use one of ${Object.keys(SIDSOURCE_CHORD_QUALITIES).filter(Boolean).join(" ")}, or a list of semitones in { note: C4, chord: [0, 3, 7] }`);
  }
  return [...SIDSOURCE_CHORD_QUALITIES[chord]!];
}

const isChordStep = (step: unknown): step is Fields => isMap(step) && step.note === "chord";

function checkChordStep(step: Fields, path: string): void {
  if (step.order !== undefined && !CHORD_ORDERS.includes(step.order)) fail(`${path}.order`, `expected ${CHORD_ORDERS.join(", ")}`);
  if (step.octaves !== undefined && !(Number.isInteger(step.octaves) && step.octaves >= 1 && step.octaves <= 4)) fail(`${path}.octaves`, "expected an integer 1..4");
}

function singleTone(steps: unknown[], path: string): unknown[] {
  return steps.some(isChordStep) ? steps.map((step, i) => {
    if (!isChordStep(step)) return step;
    checkChordStep(step, `${path}[${i}]`);
    const { order: _order, octaves: _octaves, ...rest } = step;
    return { ...rest, note: "+0" };
  }) : steps;
}

/** The wavetable of an instrument as a list with its loop. A reference is followed when its table has no jump to another table. */
function ownWavetable(inst: Fields, tables: unknown, who: string, path: string): { steps: Fields[]; loop?: number } {
  const table = inst.wavetable;
  if (table === undefined) return { steps: [] };
  if (Array.isArray(table)) return { steps: table, ...(inst.loop === undefined ? {} : { loop: inst.loop }) };
  const named = isMap(tables) && isMap(tables.wavetable) ? tables.wavetable[table.use] : undefined;
  if (!isMap(named) || !Array.isArray(named.steps) || (table.step ?? 0) !== 0 || named.steps.some((step: unknown) => isMap(step) && isMap(step.jump))) {
    return fail(path, `${who}: a chord or a drum attack needs a wavetable written in the instrument, or a named table that starts at step 0 and does not jump to another table`);
  }
  return { steps: named.steps, ...(named.loop === undefined ? {} : { loop: named.loop }) };
}

/** Replaces the `chord` steps of an instrument by one step per chord tone. */
function withChord(inst: Fields, chord: number[], tables: unknown, who: string, path: string): Fields {
  const { steps, loop } = ownWavetable(inst, tables, who, path);
  if (!steps.some(isChordStep)) {
    if (loop !== undefined || steps.some((step) => step.jump !== undefined)) {
      return fail(path, `the wavetable of ${who} loops and has no chord step; write { note: chord } where the chord tones play`);
    }
    // Without a chord step the tones cycle after the attack steps.
    return { ...inst, wavetable: [...steps, ...chord.map((n) => ({ note: `+${n}`.replace("+-", "-") }))], loop: steps.length };
  }
  const index: number[] = [];
  const next: Fields[] = [];
  for (const [i, step] of steps.entries()) {
    index.push(next.length);
    if (!isChordStep(step)) { next.push(step); continue; }
    checkChordStep(step, `${path}: ${who}.wavetable[${i}]`);
    const { order = "up", octaves = 1, ...rest } = step;
    const up = Array.from({ length: octaves }, (_, o) => chord.map((n) => n + 12 * o)).flat();
    const tones = order === "down" ? [...up].reverse() : order === "updown" ? [...up, ...up.slice(1, -1).reverse()] : up;
    for (const tone of tones) next.push({ ...rest, note: tone < 0 ? String(tone) : `+${tone}` });
  }
  const wavetable = next.map((step) => typeof step.jump === "number" ? { ...step, jump: index[step.jump] ?? step.jump } : step);
  const result: Fields = { ...inst, wavetable };
  delete result.loop;
  // A chord step that ends the table holds the chord, so it repeats.
  const last = steps.length - 1;
  if (loop !== undefined) result.loop = index[loop];
  else if (isChordStep(steps[last])) result.loop = index[last];
  return result;
}

/** Puts the attack of a drum in front of an instrument: the drum's waveforms and pitches, the instrument's envelope. */
function withHit(inst: Fields, drum: Fields, drumName: string, limit: number | undefined, tables: unknown, path: string): Fields {
  const source = ownWavetable(drum, tables, drumName, path);
  const wave = shortWave(drum.waveform ?? drum.wave ?? "pulse");
  const flags = { ...(drum.ring ? { ring: true } : {}), ...(drum.sync ? { sync: true } : {}) };
  const attack: Fields[] = [];
  let left = limit ?? DEFAULT_HIT_FRAMES;
  for (const step of source.steps.length ? source.steps : [{ frames: left }]) {
    if (step.jump !== undefined || step.gate === false || left <= 0) break;
    const frames = Math.min(left, step.calls === undefined ? step.frames ?? 1 : 1);
    left -= frames;
    attack.push({ wave, ...flags, ...step, ...(step.reg === undefined && step.note !== "hold" ? { note: absolute(step.note) } : {}),
      ...(step.slide_to === undefined ? {} : { slide_to: absolute(step.slide_to) }), ...(step.calls === undefined ? { frames } : {}) });
  }
  if (!attack.length) fail(path, `${drumName} has no sounding step to play in front of the note`);
  const { steps, loop } = ownWavetable(inst, tables, "the note's instrument", path);
  const shift = attack.length;
  const body = (steps.length ? steps : [{ note: "+0" }]).map((step) => typeof step.jump === "number" ? { ...step, jump: step.jump + shift } : step);
  const own = inst.waveform ?? inst.wave;
  // The first step after the drum has to restore the waveform of the instrument.
  if (body[0]!.wave === undefined && own !== undefined) body[0] = { ...body[0], wave: shortWave(own) };
  const result: Fields = { ...inst, wavetable: [...attack, ...body] };
  delete result.loop;
  if (loop !== undefined) result.loop = loop + shift;
  // A low-pass on the note would swallow the drum: open the filter while it sounds.
  const filter = Array.isArray(inst.filtertable) ? { steps: inst.filtertable, ...(inst.loop === undefined ? {} : { loop: inst.loop }) } : inst.filtertable;
  if (isMap(filter) && Array.isArray(filter.steps) && filter.reset !== false && filter.steps[0]?.cutoff !== undefined) {
    const frames = attack.reduce((sum, step) => sum + (step.calls === undefined ? step.frames : 1), 0);
    const open = { ...filter.steps[0], cutoff: 2047, frames };
    delete open.calls;
    result.filtertable = { ...filter, steps: [open, ...filter.steps.map((step: Fields) => typeof step.jump === "number" ? { ...step, jump: step.jump + 1 } : step)],
      ...(filter.loop === undefined ? {} : { loop: filter.loop + 1 }) };
  }
  // The loop of a pulse table written as a list was the instrument's; keep it with the table.
  if (Array.isArray(inst.pulsetable)) result.pulsetable = { steps: inst.pulsetable, ...(inst.loop === undefined || inst.loop >= inst.pulsetable.length ? {} : { loop: inst.loop }) };
  return result;
}

const shortWave = (wave: string): string => wave === "sawtooth" ? "saw" : wave === "triangle" ? "tri" : wave;

/** A drum plays at C3 whatever the note is, as a kit letter does. */
function absolute(note: string | undefined): string {
  if (note !== undefined && !/^[+-]/.test(note)) return note;
  return midiToNoteName(noteNameToMidi("C3")! + Number(note ?? 0));
}

/** Moves the step numbers of jumps into tables whose steps were renumbered. */
function relocateJumps(kind: string, table: unknown, relocate: (kind: string, ref: Fields) => Fields): any {
  const move = (steps: unknown[]) => steps.map((step) => isMap(step) && isMap(step.jump) ? { ...step, jump: relocate(kind, step.jump) } : step);
  if (Array.isArray(table)) return move(table);
  return isMap(table) && Array.isArray(table.steps) ? { ...table, steps: move(table.steps) } : table;
}

/** The one filter model of the score, `mixed` when its SIDs differ, or undefined when no SID names one. */
function filterModel(sids: unknown): SidModel | "mixed" | undefined {
  const models = new Set<unknown>((Array.isArray(sids) ? sids : isMap(sids) && isMap(sids.overrides) ? Object.values(sids.overrides) : [])
    .map((sid) => isMap(sid) ? String(sid.model ?? "") : "").filter(Boolean));
  return models.size > 1 ? "mixed" : [...models][0] as SidModel | undefined;
}

/**
 * Replaces the `to` steps of a register table by `add` steps that end exactly on the target. Returns undefined when the
 * table has none. `index[i]` is the new number of step `i`.
 */
function expandRamps(kind: RegisterKind, table: Fields, path: string, model: SidModel | "mixed" | undefined, width?: unknown): { table: Fields; index: number[] } | undefined {
  if (!Array.isArray(table.steps) || !table.steps.some((step: unknown) => isMap(step) && step.to !== undefined)) return undefined;
  const filter = kind === "filtertable";
  const setKey = filter ? "cutoff" : "set";
  const max = filter ? 2047 : 4094;
  const min = filter ? 0 : 1;
  const register = (raw: unknown, at: string): number => {
    if (filter) {
      if (typeof raw === "string" && model === "mixed") fail(at, "a ramp in Hz needs SIDs of one model; use a register value 0..2047");
      return Math.round(resolveCutoff(raw as number | string, model as SidModel | undefined, at));
    }
    if (typeof raw !== "number" || !(raw > 0) || raw > max || (raw > 1 && !Number.isInteger(raw))) fail(at, "expected a fraction 0 < x <= 1 or an integer 1..4094");
    return (raw as number) <= 1 ? Math.min(max, Math.max(1, Math.round((raw as number) * 4095))) : raw as number;
  };
  const steps: Fields[] = [];
  const index: number[] = [];
  const entry: Array<number | undefined> = [];
  let value: number | undefined = !filter && typeof width === "number" ? register(width, `${path}: pulse_width`) : undefined;
  table.steps.forEach((step: unknown, i: number) => {
    const at = `${path}[${i}]`;
    index.push(steps.length);
    entry.push(value);
    if (!isMap(step)) { steps.push(step as unknown as Fields); return; }
    if (step.to === undefined) {
      if (step[setKey] !== undefined) value = typeof step[setKey] === "string" && !(typeof model === "string" && model !== "mixed") ? undefined : register(step[setKey] === 0 && !filter ? 1 : step[setKey], `${at}.${setKey}`);
      else if (step.add !== undefined && value !== undefined) value = step.calls !== undefined ? undefined : Math.min(max, Math.max(min, value + step.add * Math.ceil((step.frames ?? 1) / (step.every ?? 1))));
      else if (step.jump !== undefined) value = undefined;
      steps.push(step);
      return;
    }
    if (step[setKey] !== undefined || step.add !== undefined || step.every !== undefined || step.calls !== undefined) fail(at, `to is a ramp of its own; it takes frames and curve${filter ? ", resonance, type and route" : ""}`);
    const { to, frames, curve = "linear", ...rest } = step;
    if (!Number.isInteger(frames) || frames < 1 || frames > 4096) fail(`${at}.frames`, "a ramp needs frames, an integer 1..4096");
    if (!Object.prototype.hasOwnProperty.call(CURVES, curve)) fail(`${at}.curve`, `expected ${Object.keys(CURVES).join(", ")}`);
    if (value === undefined) return fail(at, `the ramp has no known start value; begin with a ${setKey} step${filter ? "" : " or give the instrument a pulse_width"}`);
    const target = register(to, `${at}.to`);
    const from = value;
    const segments = curve === "linear" ? 1 : Math.min(CURVE_SEGMENTS, frames);
    let done = 0;
    let level = from;
    const extra = { ...rest };
    for (let s = 1; s <= segments; s += 1) {
      const end = Math.round((frames * s) / segments);
      const goal = s === segments ? target : Math.round(from + (target - from) * CURVES[curve]!(s / segments));
      for (const part of ramp(goal - level, end - done)) steps.push({ ...part, ...(steps.length === index[i] ? extra : {}) });
      level = goal;
      done = end;
    }
    value = target;
  });
  const loop = table.loop;
  if (Number.isInteger(loop) && loop >= 0 && loop < index.length) {
    const first = table.steps[loop];
    const relative = isMap(first) && first[setKey] === undefined;
    if (relative && value !== undefined && entry[loop] !== undefined && value !== entry[loop]) {
      fail(path, `the table ends at ${value} and loops to step ${loop}, which starts from ${entry[loop]}; end on ${entry[loop]}, or loop to a ${setKey} step, so that the cycle does not drift`);
    }
  }
  return { table: { ...table, steps, ...(loop === undefined ? {} : { loop: index[loop] ?? loop }) }, index };
}

/** The longest `every` of a table step: 31 frames are 248 calls at speed 8, and the player counts to 255. */
const MAX_EVERY = 31;

/** `add` steps that change a register by `delta` in exactly `frames` frames, as evenly as whole register units allow. */
function ramp(delta: number, frames: number): Fields[] {
  const parts: Fields[] = [];
  const push = (add: number, count: number, every = 1) => {
    const chunk = Math.floor(255 / every) * every;
    for (let left = count; left > 0; left -= chunk) parts.push({ add, frames: Math.min(left, chunk), ...(every > 1 ? { every } : {}) });
  };
  const size = Math.abs(delta);
  const sign = Math.sign(delta);
  if (!size) push(0, frames);
  else if (size >= frames) {
    const step = Math.floor(size / frames);
    const more = size - step * frames;
    push(sign * (step + 1), more);
    push(sign * step, frames - more);
  } else {
    // Fewer units than frames: one unit every `every` frames.
    const every = Math.floor(frames / size);
    if (every <= MAX_EVERY) push(sign, size * every, every);
    else for (let unit = 0; unit < size; unit += 1) { push(sign, 1); push(0, every - 1); }
    push(0, frames - size * every);
  }
  return parts;
}
