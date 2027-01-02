// textToMeaning: any valid score, through the normal parser, as a Meaning. What the Meaning cannot hold is a named loss.
import { namedTableEnds, parseSidSource, parseFilterMod, parseLayerSequence, type ParsedSidSource, type SidSourceTimelineSection, type SidSourceSetFields } from "../../sidsource.js";
import { patternEntries } from "../../sidSourceCompiler.js";
import type { SidSourceReadOptions } from "../../sidSourcePcm.js";
import { addLoss, emptyTables, type Entry, type Loss, type Meaning, type OrderItem, type Pattern, type Section, type SongForm, type Sound, type TableKind, type Tables, type VoicePart } from "./meaning.js";
import { canonical, noteNumber, stable } from "./canonical.js";

const KINDS: readonly TableKind[] = ["wavetable", "pulsetable", "filtertable"];
const SHORT: Record<TableKind, string> = { wavetable: "wave", pulsetable: "pulse", filtertable: "filter" };

const defined = <T extends object>(value: T): T => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;

/** Instrument tables become named tables (equal ones are one table: `canonical`). Returns how a `use` of the score is now named. */
/** The parser names the variants it makes of an instrument with signs that a score would read again: plain names instead. */
function plainNames(doc: ParsedSidSource): ParsedSidSource {
  const names = new Map<string, string>();
  for (const name of Object.keys(doc.instruments)) {
    if (/^[\w.\-]+$/.test(name)) continue;
    const base = name.replace(/[^\w.\-]+/g, "_").replace(/^_+|_+$/g, "") || "sound";
    let as = base;
    for (let n = 2; Object.prototype.hasOwnProperty.call(doc.instruments, as) || [...names.values()].includes(as); n++) as = `${base}_${n}`;
    names.set(name, as);
  }
  if (!names.size) return doc;
  const rename = (value: any): any => {
    if (Array.isArray(value)) return value.map(rename);
    if (typeof value === "string") {
      const [head, sound] = value.split("@");
      return sound !== undefined && names.has(sound) ? `${head}@${names.get(sound)}` : value;
    }
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, (k === "inst" || k === "instrument" || k === "use") && names.has(v as string) ? names.get(v as string) : rename(v)]));
  };
  return {
    ...doc,
    instruments: Object.fromEntries(Object.entries(doc.instruments).map(([name, inst]) => [names.get(name) ?? name, rename(inst)])),
    voices: rename(doc.voices),
    ...(doc.tables ? { tables: rename(doc.tables) } : {}),
  };
}

function readTables(doc: ParsedSidSource): { tables: Tables; instruments: Map<string, Sound>; rename: (kind: TableKind, use: string) => string } {
  const tables = emptyTables();
  const own = new Map<string, string>();
  for (const kind of KINDS) for (const [name, table] of Object.entries(doc.tables?.[kind] ?? {})) tables[kind].set(name, defined(table as any));
  const rename = (kind: TableKind, use: string) => own.get(`${kind}:${use}`) ?? use;
  const refs: Array<[TableKind, string]> = [];
  for (const [name, inst] of Object.entries(doc.instruments)) {
    for (const kind of KINDS) {
      const field = inst[kind];
      if (field === undefined || field === "continue") continue;
      if (!Array.isArray(field) && field.use !== undefined) { refs.push([kind, name]); continue; }
      const table: any = Array.isArray(field) ? defined({ steps: field, loop: inst.loop }) : defined(field);
      // A table name may not be an instrument name.
      let as = `${name}_${SHORT[kind]}`;
      while (Object.prototype.hasOwnProperty.call(doc.instruments, as) || tables[kind].has(as)) as += "_";
      tables[kind].set(as, table);
      own.set(`${kind}:${name}`, as);
    }
  }
  for (const kind of KINDS) {
    for (const [name, table] of tables[kind]) {
      tables[kind].set(name, { ...table, steps: table.steps.map((step: any) => step.jump?.use === undefined ? step : { jump: { ...step.jump, use: rename(kind, step.jump.use) } }) } as any);
    }
  }
  const instruments = new Map<string, Sound>();
  for (const [name, inst] of Object.entries(doc.instruments)) {
    const sound: Record<string, any> = defined({ ...inst });
    delete sound.loop;
    if (inst.tables_end && namedTableEnds(inst.tables_end).length === 0) {
      sound.tables_end = inst.tables_end.wavetable;
    }
    if (sound.hard_restart && !sound.hard_restart.regate) {
      const { adsr, test, ...restart } = sound.hard_restart;
      sound.hard_restart = defined({ ...restart, adsr: adsr?.some((n: number) => n) ? adsr : undefined, test: test || undefined });
    }
    if (sound.wave !== undefined) { sound.waveform ??= sound.wave; delete sound.wave; }
    // One name for each waveform.
    if (typeof sound.waveform === "string") sound.waveform = sound.waveform.toLowerCase().replace(/^sawtooth$/, "saw").replace(/^triangle$/, "tri");
    for (const kind of KINDS) {
      if (inst[kind] === undefined || inst[kind] === "continue") continue;
      const ref = refs.some(([k, n]) => k === kind && n === name) ? inst[kind] : undefined;
      // A reference may name an instrument whose table is itself a reference.
      let target = ref?.use as string | undefined, step = Number(ref?.step ?? 0);
      for (const seen = new Set<string>(); target !== undefined && !own.has(`${kind}:${target}`) && !tables[kind].has(target) && !seen.has(target);) {
        seen.add(target);
        const next = doc.instruments[target]?.[kind];
        step += Number(next?.step ?? 0);
        target = next?.use;
      }
      sound[kind] = ref ? { use: rename(kind, target!), step } : { use: own.get(`${kind}:${name}`)!, step: 0 };
    }
    instruments.set(name, sound);
  }
  return { tables, instruments, rename };
}

function readChange(set: SidSourceSetFields, rename: (kind: TableKind, use: string) => string): SidSourceSetFields {
  const out: SidSourceSetFields = { ...set };
  for (const kind of KINDS) if (out[kind]) out[kind] = { use: rename(kind, out[kind]!.use), step: out[kind]!.step };
  return out;
}

function readPattern(pattern: any, path: string, voice: { instrument?: string }, m: Meaning, rename: (kind: TableKind, use: string) => string, version: string): Pattern {
  const length = Number(pattern.length ?? 1);
  const fx: Record<string, any> | undefined = pattern.fx && { ...pattern.fx };
  if (fx?.filter_mod) {
    const mod = parseFilterMod(fx.filter_mod, `${path}.fx.filter_mod`);
    const steps = mod.unit === "steps";
    fx.filter_mod = { sweep: mod.sweep, amount: steps ? mod.amount * length : mod.amount, unit: steps ? "beats" : mod.unit };
  }
  const head = defined({ fx, transpositions: pattern.transpositions, gateOff: pattern.gate_off });
  if (pattern.notes && pattern.frame_rate !== undefined) {
    return { ...head, entries: [], arpeggio: defined({ notes: pattern.notes.map(noteNumber), frameRate: Number(pattern.frame_rate), length, sound: voice.instrument }) };
  }
  const raws: any[] = Array.isArray(pattern.groove) ? pattern.groove.filter((raw: unknown) => raw !== "|") : [];
  const source = Array.isArray(pattern.groove) ? { ...pattern, groove: raws } : pattern;
  const entries = patternEntries(source, path).map((e: any, i): Entry => {
    const raw: any = typeof raws[i] === "object" ? raws[i] : {};
    const beats = Number(e.len ?? length);
    const fermata = raw.fermata;
    if (e.kind === "rest") return defined<Entry>({ kind: "rest", length: beats, fermata, late: e.late, change: e.set && readChange(e.set, rename) });
    if (e.kind === "tie") return defined<Entry>({ kind: "tie", length: beats, fermata, change: e.set && readChange(e.set, rename) });
    const sound = e.instrument ?? voice.instrument;
    const legato = e.legato ?? (sound ? m.instruments.get(sound)?.legato : undefined);
    // Before 1.8 a wavetable with pitch steps took no glide; the language now needs that said.
    const table = sound ? m.instruments.get(sound)?.wavetable : undefined;
    const fixed = version === "1.7" && (e.chord !== undefined || !!(table && m.tables.wavetable.get(table.use)?.steps.some((s: any) => s.note !== undefined)))
      && !!(e.portamento ?? raw.portamento ?? (e.glide || (sound ? m.instruments.get(sound)?.portamento : undefined)));
    const entry = defined<Entry>({
      kind: legato ? "legato" : "attack", length: beats, pitch: e.notes[0], cents: e.cents || undefined, sound, drum: e.kitNote || undefined,
      chord: e.chord ? defined({ chord: raw.chord ?? String(raws[i]).slice(0, -4), arp: raw.arp, speed: raw.speed }) : undefined,
      accent: e.accented || undefined, level: e.level, glide: e.glide || undefined, change: e.set && readChange(e.set, rename),
      vibrato: e.vibrato, portamento: e.portamento ?? raw.portamento, portamentoBeats: e.glideBeats, slideFrom: e.slideFrom, bend: e.bend,
      gateOff: e.gateOff, late: e.late, lateBeats: e.late_beats, fermata,
    });
    if (fixed) {
      delete entry.glide;
      if (!entry.chord) entry.portamento = 0;
      else {
        // A chord takes no `portamento`: it gets the instrument without one.
        const as = `${sound}_chord`;
        if (!m.instruments.has(as)) { const { portamento: _none, ...rest } = m.instruments.get(sound!)!; m.instruments.set(as, rest); }
        entry.sound = as;
      }
    }
    return entry;
  });
  return { ...head, entries };
}

function readItems(ref: string, names: string[], path: string): OrderItem[] {
  return parseLayerSequence(ref, names, path).items.map((item) => ({ pattern: item.pattern, transpose: item.transpose, count: 1, ...(item.fade ? { fade: true } : {}) }));
}

function readSection(section: SidSourceTimelineSection, m: Meaning, path: string): Section {
  const play: Section["play"] = {};
  for (const [key, ref] of Object.entries(section.layers)) {
    const voice = m.voices.find((v) => `v${v.id}` === key);
    if (!voice) { addLoss(m.losses, `${path}.layers.${key}`, "sample layer"); continue; }
    play[key] = readItems(ref, [...voice.patterns.keys()], `${path}.layers.${key}`);
  }
  return defined<Section>({
    name: section.section || undefined, bars: section.bars, tempo: section.tempoGrid ?? section.tempo, meter: section.meter, swing: section.swing,
    transpose: section.transpose, level: section.level && plain(section.level), levels: section.levels && plain(section.levels),
    volume: section.volume && plain(section.volume), filter: section.filter && plain(section.filter), play,
  });
}

const plain = <T>(value: T): T => typeof value !== "object" || value === null || Array.isArray(value) ? value
  : Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => [k, plain(v)])) as T;

export function textToMeaning(text: string, options: SidSourceReadOptions = {}): Meaning {
  return parsedToMeaning(parseSidSource(text, options));
}

export function parsedToMeaning(parsed: ParsedSidSource): Meaning {
  const doc = plainNames(parsed);
  const losses: Loss[] = [];
  const { tables, instruments, rename } = readTables(doc);
  if (doc.samples) addLoss(losses, "$.samples", "CIA2 digis", doc.samples.triggers.length || 1);
  if (doc.sampler) addLoss(losses, "$.sampler", "Ultimate Audio sampler", doc.sampler.voices.length || 1);
  if (doc.digiVoices?.length) addLoss(losses, "$.voices", "digi voices", doc.digiVoices.length);
  if (doc.effects?.length) addLoss(losses, "$.effects", "sound effects", doc.effects.length);
  if (doc.globalTable) addLoss(losses, "$.global_table", "chip-wide register table", doc.globalTable.steps?.length ?? 1);
  doc.sids.forEach((sid, i) => { if (sid.globalTable) addLoss(losses, `$.sids[${i}].global_table`, "chip-wide register table"); });
  const grid = doc.tempoGrid;
  const m: Meaning = {
    ...defined({ author: doc.song.author, copyright: doc.song.copyright, callRate: doc.callRate, callSpacing: doc.callSpacing, cpu: doc.cpu, meter: doc.song.meterSig,
      layout: doc.layout, accent: doc.accent, swing: doc.swing, swingUnit: doc.swingUnit, tuning: doc.tuning, player: doc.player }),
    title: doc.song.title, mode: doc.song.mode, speed: doc.speed, tempo: grid ?? doc.song.tempo,
    sids: doc.sids.map(({ globalTable: _unused, ...sid }) => plain(sid)),
    globalFx: plain(doc.song.global_fx), instruments, tables, voices: [], songs: [], losses,
  };
  for (const voice of doc.voices) {
    const { instrument, patterns, ...fields } = voice;
    const part: VoicePart = { ...defined(plain(fields)), order: [], patterns: new Map() };
    for (const [name, pattern] of Object.entries(patterns ?? {})) {
      part.patterns.set(name, readPattern(pattern, `$.voices[${voice.id}].patterns.${name}`, { instrument }, m, rename, doc.version));
    }
    m.voices.push(part);
  }
  const form = (timeline: SidSourceTimelineSection[], path: string, extra: Partial<SongForm>): SongForm =>
    defined<SongForm>({ ...extra, sections: timeline.map((s, i) => readSection(s, m, `${path}[${i}]`)) });
  if (doc.songs) {
    doc.songs.forEach((song, k) => { if (song.tracks) addLoss(losses, `$.songs[${k}].tracks`, "order lists of one song of several", Object.keys(song.tracks).length); });
    m.songs = doc.songs.map((song, k) => form(song.timeline, `$.songs[${k}].timeline`, {
      name: song.name, speed: song.speed, tempo: song.tempoGrid ?? song.tempo, loop: song.loop, loopTo: song.loopTo || undefined,
    }));
  } else if (doc.tracks) {
    m.songs = [{}];
    for (const track of Object.values(doc.tracks)) {
      const voice = m.voices.find((v) => `v${v.id}` === track.voice);
      if (!voice) { addLoss(losses, `$.tracks.${track.voice}`, "sample track"); continue; }
      voice.order = track.items.map((item) => ({ pattern: item.pattern, transpose: item.transpose, count: 1 }));
      if (track.loopTo) voice.loopTo = track.loopTo;
      if (!track.loop) voice.once = true;
      const own = track.tempoGrid ?? track.tempo;
      if (own !== undefined && stable(own) !== stable(m.tempo)) voice.tempo = own;
    }
  } else {
    m.songs = [form(doc.timeline, "$.timeline", { loopTo: doc.loopTo || undefined, end: doc.end })];
    const bars = doc.timeline.reduce((sum, s) => sum + s.bars, 0);
    if (doc.song.length_bars !== bars) m.lengthBars = doc.song.length_bars;
  }
  return canonical(m);
}

