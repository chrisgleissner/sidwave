// writeText: a Meaning as a score that a person reads and edits. Tempo in beats, each pattern once, repeats and
// transpositions in the order list, notes as pattern text, tables shared by name, at most 120 columns.
//
// Every text returned has passed the parser and the compiler (doc/adr/0009). What the language cannot say is brought
// into its range and returned as a loss; what has no place at all is returned as a loss too.
import { parseSidSource, SIDSOURCE_LATEST_VERSION, SIDSOURCE_MAX_SPEED, type SidSourceTempoGrid } from "../../sidsource.js";
import { checkSidSourceCompiles, compileSidSourceToPrg } from "../../sidSourceCompiler.js";
import { addLoss, type Entry, type Loss, type Meaning, type OrderItem, type Pattern, type Section, type SongForm, type Sound, type TableKind, type Tempo, type VoicePart } from "./meaning.js";
import { canonical, noteName, stable } from "./canonical.js";
import { emit, scalar } from "./yaml.js";

export interface TextStats { lines: number; characters: number; longest: number; sids: number }
export interface Written { text: string; losses: Loss[]; stats: TextStats }

export function textStats(text: string, sids = 1): TextStats {
  const lines = text.replace(/\n$/, "").split("\n");
  return { lines: lines.length, characters: text.length, longest: Math.max(...lines.map((l) => l.length)), sids };
}

const FILTER_TYPES: Record<number, string> = { 0: "none", 0x10: "lowpass", 0x20: "bandpass", 0x30: "lowpass+bandpass", 0x40: "highpass", 0x50: "lowpass+highpass", 0x60: "bandpass+highpass", 0x70: "all" };
const KINDS: readonly TableKind[] = ["wavetable", "pulsetable", "filtertable"];
const SHORT: Record<TableKind, string> = { wavetable: "wave", pulsetable: "pulse", filtertable: "filter" };
const isGrid = (t: unknown): t is SidSourceTempoGrid => typeof t === "object" && t !== null && "frames" in t;
const clean = (object: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(object).filter(([, v]) => v !== undefined));
const some = (object: Record<string, unknown>): Record<string, unknown> | undefined => { const o = clean(object); return Object.keys(o).length ? o : undefined; };

/** A number of beats as the text writes it: a whole number, a short decimal, or a fraction. Never a rounded one. */
export function beats(value: number): number | string {
  for (const d of [1, 2, 4, 8, 16, 32, 64]) if (Math.abs(value * d - Math.round(value * d)) < 1e-9) return Math.round(value * d) / d;
  for (const d of [3, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15, 18, 20, 21, 24, 28, 36, 40, 48, 56, 60, 72, 96, 120, 144, 192]) {
    if (Math.abs(value * d - Math.round(value * d)) < 1e-7) return `${Math.round(value * d)}/${d}`;
  }
  // Any other length, such as the 4/31 beats of a trill stroke: the first continued fraction that is the value.
  for (let i = 0, x = value, p = 1, q = 0, lastP = 0, lastQ = 1; i < 40; i++) {
    const a = Math.floor(x);
    [p, lastP, q, lastQ] = [a * p + lastP, p, a * q + lastQ, q];
    if (Math.abs(value - p / q) < 1e-11) return `${p}/${q}`;
    x = 1 / (x - a);
  }
  return value;
}

/** Fractional frames come from a whole number of calls at a supported speed. */
function frameTime(frames: number | undefined): number | string | undefined {
  if (frames === undefined || Number.isInteger(frames)) return frames;
  for (let denominator = 2; denominator <= SIDSOURCE_MAX_SPEED; denominator++) {
    const numerator = Math.round(frames * denominator);
    if (numerator / denominator === frames) return `${numerator}/${denominator}`;
  }
  return frames; // Let the parser report the field if the time is invalid.
}

// ------------------------------------------------------------------ range of the language

interface Range { top: number; losses: Loss[] }

function pitch(midi: number, range: Range, place: string): number {
  const held = Math.max(12, Math.min(range.top, midi));
  if (held !== midi) addLoss(range.losses, place, "pitch outside the playable range");
  return held;
}

function vibrato(v: Record<string, any> | undefined, range: Range, place: string): Record<string, any> | undefined {
  if (!v) return undefined;
  const limit = (key: string, low: number, high: number) => {
    if (v[key] === undefined || (v[key] >= low && v[key] <= high)) return v[key];
    addLoss(range.losses, place, `vibrato ${key} outside ${low}..${high}`);
    return Math.max(low, Math.min(high, v[key]));
  };
  return clean({ depth: limit("depth", 0.03, 6), depth_reg: limit("depth_reg", 1, 4095), rate: limit("rate", 0.2, 12), delay: limit("delay", 0, 255), fade: v.fade, period: frameTime(v.period), rise: frameTime(v.rise) });
}

// ------------------------------------------------------------------ tables and instruments

const jumpStep = (step: any): Record<string, unknown> => step.jump.use === undefined ? { jump: step.jump.step } : step;

function waveStep(step: any, range: Range, place: string): Record<string, unknown> {
  if (step.jump) return jumpStep(step);
  const { frames, gate, note, ...rest } = step;
  let pitchText = note;
  let reg = rest.reg;
  // An absolute pitch above the register: the tracker's highest table pitch, which `reg` says.
  if (typeof note === "string" && /^[A-G]/i.test(note)) {
    const m = /^([A-Ga-g])([#b]?)(\d)$/.exec(note);
    const midi = m ? "C D EF G A B".indexOf(m[1]!.toUpperCase()) + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0) + 12 * (Number(m[3]) + 1) : 0;
    if (midi > range.top) { addLoss(range.losses, place, "pitch outside the playable range"); pitchText = undefined; reg = 0xffff; }
  }
  return clean({ ...rest, reg, note: pitchText, frames: frames === 1 || rest.calls !== undefined ? undefined : frames, gate: gate === false ? false : undefined });
}

const width = (value: number): number => value === 1 ? 1 / 4095 : value;

function registerStep(step: any, kind: TableKind): Record<string, unknown> {
  if (step.jump) return jumpStep(step);
  const value = step.value + (step.fraction ?? 0) / 256;
  const filter = kind === "filtertable";
  return clean({
    ...(step.add ? { add: value } : filter ? { cutoff: step.hz ?? value } : { set: width(value) }),
    frames: step.calls !== undefined || (step.frames === 1 && !(step.add && !filter)) ? undefined : step.frames,
    calls: step.calls, every: step.every, resonance: step.resonance, type: step.type === undefined ? undefined : FILTER_TYPES[step.type],
    route: step.route, voice3_off: step.voice3Off,
  });
}

interface TablesOut { named: Record<string, Record<string, unknown>>; inline: Map<string, { steps: unknown[]; loop?: number; mapped: Record<string, unknown> }> }

/** Which tables stand in their instrument: those with one user that starts them at the top, under that instrument's name. */
function tablesOut(m: Meaning, range: Range): TablesOut {
  const users = new Map<string, number>();
  const use = (kind: TableKind, ref: { use: string; step: number } | "continue" | undefined, weight = 1) => {
    if (ref && ref !== "continue") users.set(`${kind}:${ref.use}`, (users.get(`${kind}:${ref.use}`) ?? 0) + (ref.step ? 2 : weight));
  };
  for (const sound of m.instruments.values()) for (const kind of KINDS) use(kind, sound[kind]);
  for (const voice of m.voices) for (const pattern of voice.patterns.values()) for (const e of pattern.entries) for (const kind of KINDS) use(kind, e.change?.[kind], 2);
  for (const kind of KINDS) for (const table of m.tables[kind].values()) for (const step of table.steps as any[]) if (step.jump?.use) use(kind, { use: step.jump.use, step: 0 }, 2);
  const out: TablesOut = { named: {}, inline: new Map() };
  for (const kind of KINDS) {
    for (const [name, table] of m.tables[kind]) {
      const steps = (table.steps as any[]).map((s, i) => kind === "wavetable" ? waveStep(s, range, `tables.${kind}.${name}[${i}]`) : registerStep(s, kind));
      const t = table as any;
      const mapped = clean({ steps, loop: t.loop, reset: t.reset, wrap: t.wrap, continue: t.continue, delay: frameTime(t.delay) });
      const owner = name.slice(0, -SHORT[kind].length - 1);
      const ref = m.instruments.get(owner)?.[kind];
      if (users.get(`${kind}:${name}`) === 1 && name === `${owner}_${SHORT[kind]}` && ref !== "continue" && ref?.use === name) {
        out.inline.set(`${kind}:${name}`, { steps, loop: t.loop, mapped });
      } else (out.named[kind] ??= {})[name] = kind !== "wavetable" && Object.keys(mapped).length === 1 ? { steps } : mapped;
    }
  }
  return out;
}

function instrument(sound: Sound, tables: TablesOut, range: Range, place: string): Record<string, unknown> {
  const { wavetable, pulsetable, filtertable, pulseAlternate, pulse_width, hard_restart, vibrato: vib, waveform, ...rest } = sound as Record<string, any>;
  const out: Record<string, unknown> = { waveform: waveform === "sawtooth" ? "saw" : waveform === "triangle" ? "tri" : waveform, ...rest };
  if (pulse_width !== undefined) out.pulse_width = width(pulse_width);
  if (hard_restart) {
    // With `regate` an envelope that is written holds while the gate is off; without it zeros are the default.
    const zero = !hard_restart.regate && stable(hard_restart.adsr) === stable([0, 0, 0, 0]);
    out.hard_restart = clean({ ...hard_restart, adsr: zero ? undefined : hard_restart.adsr, test: hard_restart.test || undefined });
  }
  out.vibrato = vibrato(vib, range, `${place}.vibrato`);
  for (const kind of KINDS) {
    const ref = (sound as any)[kind];
    if (!ref) continue;
    if (ref === "continue") { out[kind] = ref; continue; }
    const own = tables.inline.get(`${kind}:${ref.use}`);
    if (!own) out[kind] = clean({ use: ref.use, step: ref.step || undefined });
    else if (kind === "wavetable") { out[kind] = own.steps; if (own.loop !== undefined) out.loop = own.loop; }
    // A list takes the instrument's `loop`, so a register table is a mapping as soon as there is one anywhere.
    else out[kind] = Object.keys(own.mapped).length > 1 || (wavetable && tables.inline.get(`wavetable:${wavetable.use}`)?.loop !== undefined) ? own.mapped : own.steps;
  }
  if (pulseAlternate) out.pulsetable = { alternate: pulseAlternate };
  return clean(out);
}

/** Share the envelope, wave and timing of instruments that only vary their pulse table. */
function instrumentsOut(m: Meaning, tables: TablesOut, range: Range): Record<string, unknown> | undefined {
  if (!m.instruments.size) return undefined;
  const sounds = [...m.instruments].map(([name, sound]) => {
    const { pulsetable, ...common } = instrument(sound, tables, range, `instruments.${name}`);
    return { name, common, pulsetable, key: stable(common) };
  });
  const parents = new Map<string, string>();
  for (const { name, key, pulsetable } of sounds) {
    if (!parents.has(key) || pulsetable === undefined) parents.set(key, name);
  }
  return Object.fromEntries(sounds.map(({ name, key, common, pulsetable }) => {
    const parent = parents.get(key)!;
    return [name, clean(parent !== name && pulsetable !== undefined
      ? { extends: parent, pulsetable } : { ...common, pulsetable })];
  }));
}

// ------------------------------------------------------------------ patterns

function change(set: Record<string, any>, range: Range, place: string): Record<string, unknown> {
  const { pulsePause, ...fields } = set;
  return clean({
    ...fields,
    pulsetable: pulsePause ? "pause" : undefined,
    pulse_width: set.pulse_width === undefined ? undefined : width(set.pulse_width),
    type: set.type === undefined ? undefined : FILTER_TYPES[set.type],
    vibrato: set.vibrato ? vibrato(set.vibrato, range, `${place}.set.vibrato`) : set.vibrato,
    ...Object.fromEntries(KINDS.flatMap((kind) => set[kind] ? [[kind, clean({ use: set[kind].use, step: set[kind].step || undefined })]] : [])),
  });
}

/** The unit of most entries, so that few of them need a length of their own. */
function patternLength(entries: Entry[], grid: number | undefined): number {
  const count = new Map<number, number>();
  for (const e of entries) count.set(e.length, (count.get(e.length) ?? 0) + 1);
  let best = [...count].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? 1;
  // Under a frame grid the pattern length is a whole number of rows.
  if (grid !== undefined && Math.abs(best / grid - Math.round(best / grid)) > 1e-8) best = grid;
  return Math.max(1 / 128, Math.min(64, best));
}

/** Bar lines when the pattern is a whole number of bars: held notes and rests are split there; the reader joins them again. */
function barred(entries: Entry[], bar: number | undefined): { entries: Entry[]; ends: Set<number> } {
  const unsplit = { entries, ends: new Set<number>() };
  const total = entries.reduce((sum, e) => sum + e.length, 0);
  if (!bar || total <= bar + 1e-8 || Math.abs(total / bar - Math.round(total / bar)) > 1e-8) return unsplit;
  const out: Entry[] = [], ends = new Set<number>();
  let beat = 0, next = bar;
  for (const entry of entries) {
    let rest = entry.length;
    let piece = entry;
    while (beat + rest > next + 1e-8) {
      const head = next - beat;
      // Only what reads the same when it is held on can be split.
      if (head <= 1e-8 || piece.gateOff !== undefined || (piece.kind === "rest" && (piece.change || piece.late !== undefined)) || piece.fermata !== undefined || piece.bend || piece.portamento !== undefined) return unsplit;
      out.push({ ...piece, length: head });
      ends.add(out.length - 1);
      beat = next; next += bar; rest -= head;
      piece = { kind: entry.kind === "rest" ? "rest" : "tie", length: rest };
    }
    out.push({ ...piece, length: rest });
    beat += rest;
    if (Math.abs(beat - next) <= 1e-8) { ends.add(out.length - 1); next += bar; }
  }
  return { entries: out, ends };
}

interface VoiceContext { voiceSound: string | undefined; m: Meaning; kit: Map<string, string>; range: Range; place: string; grid: number | undefined; bar: number | undefined }

function groove(all: Entry[], length: number, ctx: VoiceContext): string | unknown[] {
  const { entries, ends } = barred(all, ctx.bar);
  const times = (beat: number): string | undefined => {
    const ratio = beats(beat / length);
    return ratio === 1 ? "" : Math.abs(beat / length - Math.round(beat / length * 96) / 96) < 1e-9 ? `*${ratio}` : undefined;
  };
  const legatoByDefault = (e: Entry) => !!(e.sound && ctx.m.instruments.get(e.sound)?.legato);
  const plainNote = (e: Entry) => (e.kind === "attack" || e.kind === "legato") && e.pitch !== undefined && e.change === undefined && e.vibrato === undefined
    && e.portamento === undefined && e.portamentoBeats === undefined && e.slideFrom === undefined && e.bend === undefined && e.gateOff === undefined
    && e.late === undefined && e.lateBeats === undefined && e.fermata === undefined && e.level === undefined
    && (!e.chord || (e.chord.arp === undefined && e.chord.speed === undefined && e.cents === undefined)) && times(e.length) !== undefined;
  const safe = (name: string) => /^[^\s@!()|,*]+$/.test(name) && name !== "arp";
  // A slur is a run of legato notes behind a note that attacks; it cannot hold an entry written as a mapping.
  const slurred = entries.map(() => false);
  const opens = new Set<number>(), closes = new Set<number>();
  for (let i = 0; i < entries.length; i++) {
    const head = entries[i]!;
    if (head.kind !== "attack" || !plainNote(head) || legatoByDefault(head)) continue;
    let last = i;
    for (let k = i + 1; k < entries.length; k++) {
      const e = entries[k]!;
      if (e.kind === "legato" && plainNote(e) && !legatoByDefault(e)) { slurred[k] = true; last = k; }
      else if (!((e.kind === "rest" || e.kind === "tie") && e.change === undefined && e.late === undefined && e.fermata === undefined && times(e.length) !== undefined)) break;
    }
    if (last > i) { opens.add(i); closes.add(last); i = last; }
  }
  const out: unknown[] = [];
  let words: string[] = [];
  const flush = () => { if (words.length) out.push(words.join(" ")); words = []; };
  entries.forEach((e, i) => {
    const place = `${ctx.place}[${i}]`;
    const midi = e.pitch === undefined ? undefined : pitch(e.pitch, ctx.range, place);
    const sound = e.sound !== undefined && e.sound !== ctx.voiceSound ? e.sound : undefined;
    const letter = e.drum && e.sound ? ctx.kit.get(e.sound) : undefined;
    const plain = e.kind === "rest" || e.kind === "tie"
      ? e.change === undefined && e.late === undefined && e.fermata === undefined && times(e.length) !== undefined
      : plainNote(e) && (letter !== undefined || (sound === undefined || safe(sound))) && (e.kind === "attack" ? true : slurred[i]!)
        && !(e.kind === "attack" && legatoByDefault(e)) && !(e.drum && !letter) && (!e.chord || sound === undefined);
    if (plain) {
      const note = e.kind === "rest" ? "-" : e.kind === "tie" ? "~" : letter ?? (e.chord ? e.chord.chord : noteName(midi!)
        + (e.cents ? `${e.cents > 0 ? "+" : ""}${e.cents}c` : ""));
      const token = `${e.glide ? "/" : ""}${note}${e.accent ? "!" : ""}${e.chord ? "@arp" : sound && !letter ? `@${sound}` : ""}${times(e.length)}`;
      // Two or three steps of a rest or tie read better one by one.
      const ratio = Math.round(e.length / length);
      if ((e.kind === "rest" || e.kind === "tie") && ratio >= 2 && ratio <= 3 && Math.abs(e.length / length - ratio) < 1e-9) words.push(...Array(ratio).fill(note));
      else words.push(`${opens.has(i) ? "(" : ""}${token}${closes.has(i) ? ")" : ""}`);
    } else {
      flush();
      const len = Math.abs(e.length - length) > 1e-9 ? beats(e.length) : undefined;
      // `set` on a note needs the word, also where the instrument is legato anyway.
      const legato = e.kind === "legato" ? (legatoByDefault(e) && !e.change ? undefined : true) : e.kind === "attack" && legatoByDefault(e) ? false : undefined;
      out.push(clean(e.kind === "rest" ? { note: "-", len, late: e.late, set: e.change && change(e.change, ctx.range, place), fermata: e.fermata }
        : e.kind === "tie" ? { note: "~", len, set: e.change && change(e.change, ctx.range, place), fermata: e.fermata }
        : {
          ...(e.chord ? e.chord : { note: noteName(midi!) }), cents: e.cents, inst: sound, len, legato, glide: e.glide, accented: e.accent, level: e.level,
          kitNote: e.drum, vibrato: vibrato(e.vibrato, ctx.range, `${place}.vibrato`), portamento: e.portamento, portamento_beats: e.portamentoBeats,
          slide_from: e.slideFrom === undefined ? undefined : noteName(pitch(e.slideFrom, ctx.range, place)), bend: e.bend, gate_off: e.gateOff,
          set: e.change && change(e.change, ctx.range, place), late: e.late, late_beats: e.lateBeats, fermata: e.fermata,
        }));
    }
    if (ends.has(i) && i < entries.length - 1) words.push("|");
  });
  flush();
  return out.length === 1 && typeof out[0] === "string" ? out[0] : out;
}

function pattern(p: Pattern, ctx: VoiceContext): Record<string, unknown> {
  const fx = p.fx && clean({
    ...p.fx,
    vibrato: vibrato(p.fx.vibrato, ctx.range, `${ctx.place}.fx.vibrato`),
    filter_mod: p.fx.filter_mod && { sweep: `${p.fx.filter_mod.sweep >= 0 ? "+" : ""}${p.fx.filter_mod.sweep} over ${p.fx.filter_mod.amount} ${p.fx.filter_mod.unit}` },
  });
  const head = { fx, transpositions: p.transpositions, gate_off: p.gateOff };
  if (p.arpeggio) {
    const length = p.arpeggio.length;
    return clean({ length: length === 1 ? undefined : beats(length), type: "arpeggio", notes: p.arpeggio.notes.map((n) => noteName(pitch(n, ctx.range, ctx.place))), frame_rate: p.arpeggio.frameRate, ...head });
  }
  const length = patternLength(p.entries, ctx.grid);
  return clean({ length: length === 1 ? undefined : beats(length), ...head, groove: groove(p.entries, length, ctx) });
}

// ------------------------------------------------------------------ voices and form

const itemText = (item: OrderItem): string => {
  if (item.pattern === null) return item.count > 1 ? `-*${item.count}` : "-";
  const t = item.transpose;
  return `${item.pattern}${t > 0 ? `+${t}` : t < 0 ? t : ""}${item.count > 1 ? `*${item.count}` : ""}${item.fade ? "-" : ""}`;
};
const orderText = (items: OrderItem[]): string => items.map(itemText).join(" ");

function tempoOut(tempo: Tempo | undefined): unknown {
  if (!isGrid(tempo)) return tempo;
  return clean({ frames: tempo.frames.map(frameTime), row: tempo.row === 0.25 ? undefined : tempo.row, row_pause: tempo.rowPause });
}

const ramps = (record: Record<string, unknown> | undefined) => record && (Object.keys(record).length ? record : undefined);

function section(s: Section, m: Meaning): Record<string, unknown> {
  const ids = m.sids.map((sid) => sid.id);
  // One value for every SID was written once.
  const shared = (record: Record<string, unknown> | undefined) => record && ids.length === Object.keys(record).length && new Set(Object.values(record).map(stable)).size === 1
    ? Object.values(record)[0] : ramps(record);
  return clean({
    bars: s.bars, meter: s.meter && { sig: s.meter.sig, groups: s.meter.groups }, tempo: tempoOut(s.tempo), swing: s.swing, transpose: s.transpose,
    level: s.level, levels: ramps(s.levels), volume: shared(s.volume), filter: shared(s.filter),
    layers: Object.fromEntries(Object.entries(s.play).map(([key, items]) => [key, orderText(items) || "-"])),
  });
}

function form(song: SongForm, m: Meaning): { timeline: unknown[]; sections: Record<string, unknown>; loop_to?: number; end?: unknown } {
  const list = song.sections!;
  const sections: Record<string, unknown> = {};
  const named = new Set(list.flatMap((s) => {
    if (!s.name || !/^[A-Za-z_][\w-]*$/.test(s.name) || /[+-]\d+$/.test(s.name)) return [];
    return list.every((o) => o.name !== s.name || stable(o) === stable(s)) ? [s.name] : [];
  }));
  const timeline: unknown[] = [];
  for (let i = 0; i < list.length;) {
    const s = list[i]!;
    if (s.name && named.has(s.name)) {
      let n = 1;
      while (list[i + n]?.name === s.name) n++;
      sections[s.name] = section(s, m);
      timeline.push(n > 1 ? `${s.name}*${n}` : s.name);
      i += n;
    } else {
      timeline.push(clean({ section: s.name, ...section(s, m) }));
      i++;
    }
  }
  return {
    timeline, sections, loop_to: song.loopTo === undefined ? undefined : song.loopTo + 1,
    end: song.end && (song.end.holdBeats === 0 && song.end.release ? true : { hold_beats: song.end.holdBeats, release: song.end.release }),
  };
}

function kitLetters(m: Meaning): Map<string, string> {
  const kit = new Map<string, string>();
  for (const voice of m.voices) for (const p of voice.patterns.values()) for (const e of p.entries) {
    if (!e.drum || !e.sound || kit.has(e.sound)) continue;
    const letters = `${e.sound.replace(/^lib:/, "")}${e.sound.replace(/^lib:/, "").toUpperCase()}khstopxzijlnquvwy`.replace(/[^A-Za-z]/g, "");
    const letter = [...letters].find((c) => !/[a-gA-GrRmM]/.test(c) && ![...kit.values()].includes(c));
    if (letter) kit.set(e.sound, letter);
  }
  return kit;
}

const DEFAULT_ADSR = stable([2, 2, 10, 3]);

function voice(v: VoicePart, m: Meaning, ctx: Omit<VoiceContext, "voiceSound" | "place">): Record<string, unknown> {
  const uses = new Map<string | undefined, number>();
  for (const p of v.patterns.values()) for (const e of p.entries) if (e.pitch !== undefined && !e.drum) uses.set(e.sound, (uses.get(e.sound) ?? 0) + 1);
  for (const p of v.patterns.values()) if (p.arpeggio) uses.set(p.arpeggio.sound, (uses.get(p.arpeggio.sound) ?? 0) + 1);
  // The voice names an instrument only when every note has one; otherwise a note without one would get it.
  const voiceSound = uses.has(undefined) ? undefined : [...uses].sort((a, b) => b[1] - a[1])[0]?.[0];
  const patterns = Object.fromEntries([...v.patterns].map(([name, p]) => [name, pattern(p, { ...ctx, voiceSound, place: `voices[${v.id}].patterns.${name}` })]));
  const center = v.center && clean(v.center);
  return clean({
    id: v.id, name: v.name === `Voice${v.id}` ? undefined : v.name, role: v.role, instrument: voiceSound,
    waveform: v.waveform === "pulse" ? undefined : v.waveform === "sawtooth" ? "saw" : v.waveform === "triangle" ? "tri" : v.waveform,
    pulse_width: v.pulse_width === undefined ? undefined : width(v.pulse_width), adsr: stable(v.adsr) === DEFAULT_ADSR ? undefined : v.adsr,
    level: v.level, detune: v.detune, center: center && (Object.keys(center).length ? center : true),
    echo: v.echo && clean(v.echo as any), unison: v.unison && clean(v.unison as any), follow: v.follow && clean(v.follow as any),
    patterns: Object.keys(patterns).length ? patterns : undefined,
  });
}

/**
 * `set` needs a note that sounds. A change that follows a rest, also across patterns, becomes part of the rest and is a
 * loss with its length; a pattern that is also played after a note gets a second form.
 */
function settle(meaning: Meaning, losses: Loss[]): Meaning {
  // Off while a repeat is only looked at: what it would lose is counted where it is written.
  let counting = true;
  const look = <T>(run: () => T): T => { counting = false; try { return run(); } finally { counting = true; } };
  const calls = (length: number, tempo: Tempo) => isGrid(tempo)
    ? Math.round(length / tempo.row * tempo.frames.reduce((a, b) => a + b, 0) / tempo.frames.length * meaning.speed) : 0;
  /** The pattern with the changes that reach no note made rests; `state` is what sounds before and after it. */
  const quiet = (pattern: Pattern, state: { sounding: boolean }, place: string, tempo: Tempo): Pattern => {
    let dropped = 0, length = 0;
    const entries = pattern.entries.map((e): Entry => {
      if (e.kind === "attack" || e.kind === "legato") state.sounding = true;
      else if (e.kind === "rest") state.sounding = false;
      else if (!state.sounding && e.change) {
        dropped++; length += e.length;
        return { kind: "rest", length: e.length };
      }
      return e;
    });
    if (pattern.arpeggio) state.sounding = true;
    if (!dropped) return pattern;
    if (counting) addLoss(losses, place, "change where no note sounds", dropped, calls(length, tempo));
    return { ...pattern, entries };
  };
  // A rest inside the pattern itself: this holds wherever the pattern is played.
  const m = { ...meaning, voices: meaning.voices.map((v) => ({
    ...v, patterns: new Map([...v.patterns].map(([name, p]) => [name, quiet(p, { sounding: true }, `voices[${v.id}].patterns.${name}`, v.tempo ?? meaning.tempo)])),
  })) };
  const variants = m.voices.map((v) => new Map(v.patterns));
  /** The name of a pattern of this content, made from `base` if there is none. */
  const formName = (index: number, pattern: Pattern, base: string): string => {
    const wanted = stable(pattern);
    const made = [...variants[index]!].find(([, p]) => stable(p) === wanted)?.[0];
    if (made) return made;
    let name = base;
    for (let n = 2; variants[index]!.has(name); n++) name = `${base}_${n}`;
    variants[index]!.set(name, pattern);
    return name;
  };
  /** One pass of a pattern, as the name of the form that it needs here. */
  const pass = (index: number, item: OrderItem, tempo: Tempo, state: { sounding: boolean }): OrderItem => {
    const voice = m.voices[index]!;
    if (item.pattern === null) { state.sounding = false; return { ...item, count: 1 }; }
    const source = variants[index]!.get(item.pattern)!;
    const changed = quiet(source, state, `voices[${voice.id}].patterns.${item.pattern}`, tempo);
    return { ...item, pattern: changed === source ? item.pattern : formName(index, changed, item.pattern), count: 1 };
  };
  const joined = (passes: OrderItem[]): OrderItem[] => passes.reduce<OrderItem[]>((out, item) => {
    const last = out[out.length - 1];
    if (item.pattern !== null && last?.pattern === item.pattern && last.transpose === item.transpose && !last.fade && !item.fade) last.count += item.count;
    else out.push({ ...item });
    return out;
  }, []);
  const each = (items: OrderItem[]): OrderItem[] => items.flatMap((item) => Array.from({ length: item.count }, () => ({ ...item, count: 1 })));
  const named = (items: OrderItem[]): string => stable(items.map((item) => item.pattern));
  const play = (index: number, items: OrderItem[], tempo: Tempo, state: { sounding: boolean }): OrderItem[] =>
    each(items).map((item) => pass(index, item, tempo, state));
  /** A section repeats its list up to its end; a repeat can start silent where the first pass did not. */
  const fill = (index: number, items: OrderItem[], tempo: Tempo, state: { sounding: boolean }, beats: number, bar: number): OrderItem[] => {
    const list = each(items);
    const length = (item: OrderItem) => {
      if (item.pattern === null) return bar;
      const p = m.voices[index]!.patterns.get(item.pattern)!;
      return p.arpeggio?.length ?? p.entries.reduce((sum, e) => sum + e.length, 0);
    };
    const period = list.reduce((sum, item) => sum + length(item), 0);
    if (!(period > 0)) return joined(play(index, items, tempo, state));
    /** Every pass up to the end of the section, as the language repeats the list. */
    const passes = (from: { sounding: boolean }, form: (item: OrderItem) => OrderItem = (item) => item): [OrderItem, OrderItem][] => {
      const out: [OrderItem, OrderItem][] = [];
      for (let at = 0, i = 0; at < beats - 1e-9 || i < list.length; at += length(list[i % list.length]!), i++) {
        const item = list[i % list.length]!;
        out.push([item, pass(index, form(item), tempo, from)]);
      }
      return out;
    };
    // `transpositions` count the passes of one pattern name: a second form would start its own count.
    const varies = (p: Pattern | undefined) => new Set(p?.transpositions).size > 1;
    const source = (item: OrderItem) => (item.pattern === null ? undefined : variants[index]!.get(item.pattern));
    const split = new Set(look(() => passes({ ...state })).flatMap(([item, made]) => (made.pattern !== item.pattern && varies(source(item)) ? [item.pattern] : [])));
    if (split.size) {
      const counts = new Map<string, number>();
      return joined(passes(state, (item) => {
        if (!split.has(item.pattern)) return item;
        const { transpositions, ...plain } = source(item)!;
        const n = counts.get(item.pattern!) ?? 0;
        counts.set(item.pattern!, n + 1);
        return { ...item, pattern: formName(index, plain, `${item.pattern}_t`), transpose: item.transpose + transpositions![n % transpositions!.length]! };
      }).map(([, made]) => made));
    }
    const first = play(index, items, tempo, state);
    if (period >= beats - 1e-9 || named(look(() => play(index, items, tempo, { ...state }))) === named(first)) return joined(first);
    const out = [...first];
    for (let at = period, i = 0; at < beats - 1e-9; at += length(list[i % list.length]!), i++) out.push(pass(index, list[i % list.length]!, tempo, state));
    return joined(out);
  };
  const orders = m.voices.map((v, i) => {
    // The order list is the voice's part only where no sections say what it plays.
    if (m.songs.some((s) => s.sections)) return { order: v.order, loopTo: v.loopTo };
    const state = { sounding: false };
    let head = play(i, v.order.slice(0, v.loopTo ?? 0), v.tempo ?? m.tempo, state);
    let tail = play(i, v.order.slice(v.loopTo ?? 0), v.tempo ?? m.tempo, state);
    let loops = v.loopTo !== undefined;
    if (!v.once) {
      // The first repeat of the loop can need other forms than the pass before it.
      const repeat = (from: { sounding: boolean }) => play(i, v.order.slice(v.loopTo ?? 0), v.tempo ?? m.tempo, from);
      if (named(look(() => repeat({ ...state }))) !== named(tail)) { head = [...head, ...tail]; tail = repeat(state); loops = true; }
    }
    const before = joined(head);
    return { order: [...before, ...joined(tail)], loopTo: loops ? before.length : undefined };
  });
  const songs = m.songs.map((song) => {
    if (!song.sections) return song;
    const states = m.voices.map(() => ({ sounding: false }));
    return {
      ...song,
      sections: song.sections.map((section) => {
        const out = { ...section.play };
        m.voices.forEach((v, i) => {
          const items = section.play[`v${v.id}`];
          const bar = section.meter?.beats ?? m.meter?.beats ?? 4;
          if (items) out[`v${v.id}`] = fill(i, items, section.tempo ?? song.tempo ?? m.tempo, states[i]!, section.bars * bar, bar);
          else states[i]!.sounding = false;
        });
        return { ...section, play: out };
      }),
    };
  });
  // A pattern that only its second form replaced everywhere is not kept. One that no song played before stays.
  const played = (id: number, order: OrderItem[], forms: SongForm[]) =>
    new Set([...order, ...forms.flatMap((s) => (s.sections ?? []).flatMap((x) => x.play[`v${id}`] ?? []))].map((item) => item.pattern));
  const used = m.voices.map((v, i) => played(v.id, orders[i]!.order, songs));
  const before = m.voices.map((v) => played(v.id, v.order, m.songs));
  const voices = m.voices.map((v, i) => {
    const added = variants[i]!.size > v.patterns.size;
    const patterns = added ? new Map([...variants[i]!].filter(([name]) => used[i]!.has(name) || (v.patterns.has(name) && !before[i]!.has(name)))) : v.patterns;
    const { loopTo, order } = orders[i]!;
    return { ...v, patterns, order, ...(loopTo === undefined ? {} : { loopTo }) };
  });
  return { ...m, voices, songs };
}

/** A grid of one or two frames a row is not a tempo: its rows are made shorter in beats, which keeps every call. */
function beatTempo(m: Meaning): Meaning {
  const grid = m.tempo;
  const fps = m.mode === "NTSC" ? 59.826 : 50.1245;
  if (!isGrid(grid) || m.songs.some((s) => s.sections) || m.voices.some((v) => v.tempo) || timedInBeats(m)) return m;
  const mean = grid.frames.reduce((a, b) => a + b, 0) / grid.frames.length;
  if (mean >= 3) return m;
  const bpm = 60 * fps * grid.row / mean;
  // A tempo that a person reads as one stays as it is, so that writing the text again changes nothing.
  if (bpm <= 180) return m;
  const by = [2, 3, 4, 6, 8, 12].find((k) => bpm / k <= 180);
  if (!by || bpm / by < 30 || grid.row / by < 1 / 128) return m;
  const scale = (p: Pattern): Pattern => ({
    ...p, entries: p.entries.map((e) => ({ ...e, length: e.length / by })),
    ...(p.arpeggio ? { arpeggio: { ...p.arpeggio, length: p.arpeggio.length / by } } : {}),
  });
  return { ...m, tempo: { ...grid, row: grid.row / by }, voices: m.voices.map((v) => ({ ...v, patterns: new Map([...v.patterns].map(([n, p]) => [n, scale(p)])) })) };
}

function player(p: NonNullable<Meaning["player"]>): Record<string, unknown> | undefined {
  const writes = (list: Array<{ reg: number; value: number }>) => list.map((w) => ({ reg: w.reg + 0xd400, value: w.value }));
  return some({
    soft_start: p.softStart ? undefined : false, idle_writes: p.idleWrites === true ? undefined : p.idleWrites, steady_writes: p.steadyWrites,
    gate_first: p.gateFirst, gate_last: p.gateLast, write_order: p.writeOrder, write_gap: p.writeGap, fast_irq: p.fastIrq, raster_line: p.rasterLine,
    start: p.start?.map(writes), init: p.init && writes(p.init),
  });
}

function sids(m: Meaning): unknown {
  if (stable(m.sids) === stable([{ id: "sid1", address: 0xd400, volume: 15 }])) return undefined;
  const fields = (sid: any) => clean({
    model: sid.model, volume: sid.volume === 15 ? undefined : sid.volume, pan: sid.pan,
    filter: sid.filter && clean({
      ...sid.filter,
      filter_mod: sid.filter.filter_mod && { sweep: sid.filter.filter_mod.sweep, beats: sid.filter.filter_mod.amount },
    }),
  });
  // A layout says which SIDs pair up for `center`, so it is kept.
  if (m.layout) return { layout: m.layout, overrides: some(Object.fromEntries(m.sids.map((sid: any) => [sid.id, some(fields(sid))]))) } as any;
  return m.sids.map((sid: any) => ({ id: sid.id, address: `$${sid.address.toString(16).toUpperCase()}`, ...fields(sid) }));
}

function tuning(m: Meaning): Record<string, unknown> | undefined {
  const t = m.tuning;
  if (!t) return undefined;
  const names = t.classes && Object.fromEntries(t.classes.flatMap((c, i) => c ? [[noteName(60 + i).replace(/\d/, ""), c]] : []));
  return some({ cents: names ?? (t.cents || undefined), registers: t.registers.length ? Object.fromEntries(t.registers.map(([n, r]) => [noteName(n), r])) : undefined });
}

// ------------------------------------------------------------------ what has no form in the language

// The fields of each kind of thing in a Meaning. The types keep the lists complete.
const FIELDS = {
  meaning: { title: 1, author: 1, copyright: 1, mode: 1, speed: 1, callRate: 1, callSpacing: 1, cpu: 1, meter: 1, accent: 1, swing: 1, swingUnit: 1, lengthBars: 1,
    tempo: 1, sids: 1, layout: 1, tuning: 1, player: 1, globalFx: 1, instruments: 1, tables: 1, voices: 1, songs: 1, losses: 1 } satisfies Record<keyof Meaning, 1>,
  voice: { id: 1, name: 1, waveform: 1, pulse_width: 1, adsr: 1, echo: 1, unison: 1, detune: 1, level: 1, role: 1, center: 1, follow: 1, order: 1, loopTo: 1,
    once: 1, tempo: 1, patterns: 1 } satisfies Record<keyof VoicePart, 1>,
  song: { name: 1, speed: 1, tempo: 1, loop: 1, sections: 1, loopTo: 1, end: 1 } satisfies Record<keyof SongForm, 1>,
  section: { name: 1, bars: 1, tempo: 1, meter: 1, swing: 1, transpose: 1, level: 1, levels: 1, volume: 1, filter: 1, play: 1 } satisfies Record<keyof Section, 1>,
  "order item": { pattern: 1, transpose: 1, count: 1, fade: 1 } satisfies Record<keyof OrderItem, 1>,
  pattern: { entries: 1, fx: 1, transpositions: 1, gateOff: 1, arpeggio: 1 } satisfies Record<keyof Pattern, 1>,
  note: { kind: 1, length: 1, pitch: 1, cents: 1, sound: 1, drum: 1, chord: 1, accent: 1, level: 1, glide: 1, change: 1, vibrato: 1, portamento: 1,
    portamentoBeats: 1, slideFrom: 1, bend: 1, gateOff: 1, late: 1, lateBeats: 1, fermata: 1 } satisfies Record<keyof Entry, 1>,
};

/** `holder` without the fields that its kind does not have, each of which is a loss. */
function known<T extends object>(holder: T, kind: keyof typeof FIELDS, place: string, losses: Loss[]): T {
  const has = (key: string) => Object.prototype.hasOwnProperty.call(FIELDS[kind], key);
  const unknown = Object.entries(holder).filter(([key, value]) => !has(key) && value !== undefined);
  if (!unknown.length) return holder;
  addLoss(losses, place, `unknown field of a ${kind}`, unknown.length);
  return Object.fromEntries(Object.entries(holder).filter(([key]) => has(key))) as T;
}

/**
 * The Meaning as the text can hold it: what has another form takes that form, and what has none is left out and named
 * as a loss (doc/adr/0003).
 */
function sayable(meaning: Meaning, losses: Loss[]): Meaning {
  const items = (list: OrderItem[], place: string) => list.map((item) => known(item, "order item", place, losses));
  const own = known(meaning, "meaning", "meaning", losses);
  let m: Meaning = {
    ...own,
    voices: meaning.voices.map((voice) => {
      const v = known(voice, "voice", `voices[${voice.id}]`, losses);
      return { ...v, order: items(v.order, `voices[${v.id}].order`), patterns: new Map([...v.patterns].map(([name, pattern]) => {
        const place = `voices[${v.id}].patterns.${name}`;
        const p = known(pattern, "pattern", place, losses);
        return [name, { ...p, entries: p.entries.map((e) => known(e, "note", place, losses)) }];
      })) };
    }),
    songs: meaning.songs.map((song, k) => {
      const s = known(song, "song", `songs[${k}]`, losses);
      return s.sections ? { ...s, sections: s.sections.map((section, i) => {
        const x = known(section, "section", `songs[${k}].sections[${i}]`, losses);
        return { ...x, play: Object.fromEntries(Object.entries(x.play).map(([key, list]) => [key, items(list, `songs[${k}].sections[${i}].${key}`)])) };
      }) } : s;
    }),
  };
  const single = m.songs.length === 1 && !m.songs[0]!.name;
  if (!single && m.songs.some((s) => !s.sections)) {
    throw new Error("the text writer holds order lists for one song without a name only; songs in a list need sections");
  }
  const songs = m.songs.map((song, k): SongForm => {
    const out = { ...song };
    const place = `songs[${k}]`;
    if (out.loop !== false) delete out.loop;
    if (!out.sections) {
      if (out.end) addLoss(losses, place, "end of a song with order lists");
      if (out.loopTo !== undefined) addLoss(losses, place, "loop place of a song with order lists");
      delete out.end; delete out.loopTo;
    }
    // A song in a `songs` list can play once (`loop: false`), but has no `end`.
    if (!single && out.end) {
      addLoss(losses, place, "end of a song in a songs list", 1);
      delete out.end; out.loop = false;
    }
    // A song in a list says its tempo and speed, as a score that is read does.
    if (!single) { out.tempo ??= m.tempo; out.speed ??= m.speed; }
    return out;
  });
  m = { ...m, songs };
  if (!single) return m;
  // One song without a name: its fields are those of the document.
  const { tempo, speed, loop, ...song } = songs[0]!;
  m = { ...m, tempo: tempo ?? m.tempo, speed: speed ?? m.speed, songs: [song] };
  if (loop === false) {
    if (!song.sections) {
      m.voices = m.voices.map(({ loopTo: _never, ...v }) => ({ ...v, once: true }));
    } else if (m.lengthBars !== undefined && !song.end) {
      addLoss(losses, "songs[0]", "a song that plays once with length_bars");
    } else if (!song.end) {
      // `end: true` releases the last notes at the end; a song in a list with `loop: false` stops them and fades out.
      addLoss(losses, "songs[0]", "the fade of a song that plays once");
      song.end = { holdBeats: 0, release: true };
    }
  }
  if (song.end) delete song.loopTo;
  return m;
}

/**
 * Whether something lasts beats or bars outside the entry lengths, which shorter rows would change: a bar of silence in
 * an order list, and every time given in beats.
 */
const timedInBeats = (m: Meaning): boolean => m.lengthBars !== undefined || stable(m.globalFx) !== "{}"
  || m.sids.some((sid: any) => sid.filter?.filter_mod || sid.filter?.filter_env)
  || m.voices.some((v) => v.order.some((item) => item.pattern === null)
    || (v.echo as any)?.delay_beats !== undefined || (v.follow as any)?.delay_beats !== undefined
    || [...v.patterns.values()].some((p) => p.fx
      || p.entries.some((e) => e.portamentoBeats !== undefined || e.lateBeats !== undefined || e.fermata !== undefined
        || [e.bend ?? []].flat().some((bend: any) => bend.beats !== undefined))));

// ------------------------------------------------------------------ the score

function compose(m: Meaning, range: Range): string {
  const head = m.tempo;
  const kit = kitLetters(m);
  const tables = tablesOut(m, range);
  const grids = [head, ...m.songs.flatMap((s) => [s.tempo, ...(s.sections ?? []).map((x) => x.tempo)]), ...m.voices.map((v) => v.tempo)].filter(isGrid);
  const meters = new Set(m.songs.flatMap((s) => (s.sections ?? []).map((x) => x.meter?.beats ?? m.meter?.beats ?? 4)));
  const ctx = { m, kit, range, grid: grids.length ? Math.min(...grids.map((g) => g.row)) : undefined, bar: meters.size > 1 ? undefined : [...meters][0] ?? m.meter?.beats ?? 4 };
  const voices = m.voices.map((v) => voice(v, m, ctx));
  const single = m.songs.length === 1 && !m.songs[0]!.name;
  const first = m.songs[0]!;
  const top: Array<[string, unknown, number?]> = [
    ["sidsource", SIDSOURCE_LATEST_VERSION], ["title", m.title], ["author", m.author], ["copyright", m.copyright], ["mode", m.mode === "PAL" ? undefined : m.mode],
    ["tempo", tempoOut(head)], ["speed", m.speed === 1 || !single ? undefined : m.speed], ["call_rate", m.callRate], ["call_spacing", m.callSpacing],
    ["cpu", m.cpu], ["meter", m.meter && { sig: m.meter.sig, groups: m.meter.groups }],
    ["accent", m.accent], ["swing", m.swing], ["swing_unit", m.swingUnit], ["length_bars", m.lengthBars],
    ["sids", sids(m)], ["tuning", tuning(m)], ["player", m.player && player(m.player)], ["global_fx", some(m.globalFx)],
    ["kit", kit.size ? Object.fromEntries([...kit].map(([sound, letter]) => [letter, sound])) : undefined],
    ["instruments", instrumentsOut(m, tables, range), 1],
    ["tables", some(tables.named), 2],
  ];
  const lines: string[] = [];
  const add = (key: string, value: unknown, depth = 0) => { if (value !== undefined) lines.push(...emit(`${key}:`, value, 0, depth)); };
  for (const [key, value, depth] of top) {
    if (key === "sidsource") lines.push(`sidsource: ${value}`);
    else add(key, value, depth ?? 0);
  }
  lines.push("voices:");
  for (const v of voices) {
    const { patterns, ...fields } = v as Record<string, unknown>;
    const block = Object.entries(fields).flatMap(([k, value]) => emit(`${scalar(k)}:`, value, 4));
    block[0] = `  - ${block[0]!.trimStart()}`;
    lines.push(...block);
    if (patterns) lines.push("    patterns:", ...Object.entries(patterns as object).flatMap(([name, p]) => emit(`${scalar(name)}:`, p, 6)));
  }
  if (!single) {
    const forms = m.songs.map((s) => ({ s, f: form(s, m) }));
    add("sections", some(Object.assign({}, ...forms.map(({ f }) => f.sections))), 1);
    lines.push("songs:");
    for (const { s, f } of forms) {
      const song = clean({ name: s.name, tempo: tempoOut(s.tempo), speed: s.speed, loop: s.loop === false ? false : f.loop_to, timeline: f.timeline });
      const block = Object.entries(song).flatMap(([k, value]) => emit(`${scalar(k)}:`, value, 4));
      block[0] = `  - ${block[0]!.trimStart()}`;
      lines.push(...block);
    }
  } else if (first.sections) {
    const f = form(first, m);
    add("sections", some(f.sections), 1);
    lines.push("timeline:");
    for (const entry of f.timeline) {
      const block = typeof entry === "string" ? [`  - ${scalar(entry)}`] : Object.entries(entry as object).flatMap(([k, value]) => emit(`${scalar(k)}:`, value, 4));
      if (typeof entry !== "string") block[0] = `  - ${block[0]!.trimStart()}`;
      lines.push(...block);
    }
    add("loop_to", f.loop_to);
    add("end", f.end);
  } else {
    add("tracks", Object.fromEntries(m.voices.filter((v) => v.order.length).map((v) => [`v${v.id}`, clean({
      play: orderText(v.order), loop_to: v.loopTo === undefined ? undefined : 1 + v.order.slice(0, v.loopTo).reduce((n, i) => n + i.count, 0),
      loop: v.once ? false : undefined, tempo: tempoOut(v.tempo),
    })])), 1);
  }
  return `${lines.join("\n")}\n`;
}

/** The score of a Meaning, with what could not be said. Throws when no valid score can be made (doc/adr/0009). */
export function writeText(meaning: Meaning): Written {
  if (!meaning.voices.length) throw new Error("no SID voice to write: the song has none that a Meaning holds");
  const range: Range = { top: meaning.mode === "NTSC" ? 107 : 106, losses: meaning.losses.map((l) => ({ ...l })) };
  const m = canonical(settle(canonical(beatTempo(sayable(meaning, range.losses))), range.losses));
  const text = compose(m, range);
  const score = parseSidSource(text);
  // A score that times its writes by the raster exists only as a PRG.
  if (score.player?.rasterLine !== undefined || score.player?.fastIrq) compileSidSourceToPrg(score);
  else checkSidSourceCompiles(score);
  const stats = textStats(text, m.sids.length);
  return { text, losses: range.losses, stats };
}
