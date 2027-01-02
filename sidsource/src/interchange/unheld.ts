// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDSource Player Exception.
// The score features that an export target does not hold. Each rule names the targets that keep the feature; every other
// target reports it, and only for a score that uses it. Every exporter appends these losses to its own.
// test/exportLossGuard.test.mjs checks that no field of the score schema disappears without one.

import type { ParsedSidSource, SidSourceSetFields } from "../sidsource.js";
import { songDoc } from "../sidSourceSongs.js";
import type { ExportedNote, ExportedScore } from "./events.js";
import { LossCode, loss, type LossSeverity, type TypedLoss } from "./loss.js";

export type ExportTarget = "events" | "midi" | "musicxml" | "basic" | "goattracker" | "sidwizard" | "cheesecutter" | "sf2" | "furnace";

const NAMES: Record<ExportTarget, string> = {
  events: "the event list", midi: "a MIDI file", musicxml: "MusicXML", basic: "the BASIC program", goattracker: "a GoatTracker song",
  sidwizard: "an SWM module", cheesecutter: "a CheeseCutter song", sf2: "a SID Factory II song", furnace: "a Furnace module",
};

/** Characters a title or author field holds, and the character set of the field. */
const TEXT_LIMITS: Partial<Record<ExportTarget, { title: number; author: number; latin1?: boolean; ascii?: boolean }>> = {
  goattracker: { title: 31, author: 31, latin1: true },
  sidwizard: { title: 22, author: 16, ascii: true },
  cheesecutter: { title: 32, author: 32, latin1: true },
};

type Instrument = Record<string, any>;

interface Context {
  doc: ParsedSidSource;
  target: ExportTarget;
  notes: ExportedNote[];
  voices: ExportedScore["voices"];
  /** The written definitions of the instruments that notes name. */
  instruments: Array<[string, Instrument]>;
}

interface Rule {
  code: LossCode;
  severity?: LossSeverity;
  held?: readonly ExportTarget[];
  /** What the score uses, as the start of the sentence; undefined when it does not use the feature. */
  use: (context: Context) => { what: string; count: number; where?: string } | undefined;
}

const list = (names: string[]): string => [...new Set(names)].join(", ");

/** A rule about a field of the instruments that notes name. */
const instrumentRule = (field: string, used: (inst: Instrument) => boolean, held: readonly ExportTarget[] = [], code: LossCode = LossCode.INSTRUMENT_SIMPLIFIED): Rule => ({
  code, held,
  use: ({ instruments }) => {
    const names = instruments.filter(([, inst]) => used(inst)).map(([name]) => name);
    return names.length ? { what: `The ${field} of ${names.length} instrument(s)`, count: names.length, where: list(names) } : undefined;
  },
});

const scoreRule = (what: string, used: (doc: ParsedSidSource) => boolean, held: readonly ExportTarget[] = [], code: LossCode = LossCode.PLAYER_DROPPED): Rule => ({
  code, held, use: ({ doc }) => (used(doc) ? { what, count: 1 } : undefined),
});

const steps = (table: unknown): Array<Record<string, any>> =>
  Array.isArray(table) ? table : Array.isArray((table as { steps?: unknown[] } | undefined)?.steps) ? (table as { steps: Array<Record<string, any>> }).steps : [];
const hard = (inst: Instrument): Record<string, any> => (typeof inst.hard_restart === "object" && inst.hard_restart ? inst.hard_restart : {});

/** Targets whose notes carry a pitch in cents, or whose frequency registers are the player's. */
const FINE_PITCH: readonly ExportTarget[] = ["events", "midi", "musicxml", "furnace", "basic"];

const RULES: Rule[] = [
  {
    code: LossCode.TUNING_DROPPED, held: FINE_PITCH,
    use: ({ notes, doc }) => {
      const count = notes.filter((n) => n.cents).length;
      if (!count) return undefined;
      return { what: `The ${doc.tuning ? "tuning" : "detune and note cents"} of ${count} note(s)`, count };
    },
  },
  scoreRule("The player options (player)", (doc) => doc.player !== undefined),
  scoreRule("The cpu setting", (doc) => doc.cpu !== undefined),
  scoreRule("The call_spacing of the player calls", (doc) => doc.callSpacing !== undefined),
  scoreRule("The player rate (several calls per frame, multispeed)", (doc) => doc.speed > 1 || doc.callRate !== undefined, ["events", "basic", "goattracker", "sidwizard", "cheesecutter", "sf2", "furnace"]),
  scoreRule("The filter settings of the score's sections", (doc) => doc.timeline.some((s) => (s as { filter?: unknown }).filter !== undefined), [], LossCode.FILTER_DROPPED),
  scoreRule("The filter_mod effect of a pattern", (doc) => /"filter_mod":/.test(JSON.stringify(doc.voices)), ["basic"], LossCode.FILTER_DROPPED),
  scoreRule("The pwm_sweep (pulse width) effect of a pattern", (doc) => /"pwm_sweep":/.test(JSON.stringify(doc.voices)), ["events", "midi", "musicxml", "basic", "goattracker"], LossCode.PULSE_MODULATION),
  scoreRule("The slide effect of a pattern", (doc) => /"fx":\{[^}]*"slide":/.test(JSON.stringify(doc.voices)), ["events", "goattracker", "sidwizard", "cheesecutter", "sf2", "furnace"], LossCode.SLIDE_DROPPED),
  {
    code: LossCode.EFFECTS_LEGATO, held: ["events", "basic", "goattracker", "sidwizard", "cheesecutter", "furnace"],
    use: ({ notes }) => {
      const count = notes.filter((n) => n.effects?.legato).length;
      return count ? { what: `The legato of ${count} note(s)`, count } : undefined;
    },
  },
  {
    code: LossCode.COMMAND_DROPPED, held: ["events", "musicxml", "basic", "goattracker", "sidwizard", "cheesecutter", "sf2", "furnace"],
    use: ({ notes }) => {
      const count = notes.filter((n) => n.effects?.chord).length;
      return count ? { what: `The arpeggio of ${count} chord note(s)`, count } : undefined;
    },
  },
  {
    code: LossCode.NOTES_DRUMS, held: ["events", "basic", "goattracker", "sidwizard", "cheesecutter", "sf2", "furnace"],
    use: ({ voices }) => {
      const count = voices.filter((v) => v.kind === "pitched" && new Set(v.notes.map((n) => n.instrument)).size > 1).length;
      return count ? { what: `Which instrument (a drum kit hit or a note inst) plays each note of ${count} voice(s)`, count } : undefined;
    },
  },
  scoreRule("A note portamento (glide)", (doc) => /"(portamento|slide_from|glide)":/.test(JSON.stringify(doc.voices)), ["events", "midi", "musicxml", "basic", "goattracker", "cheesecutter", "sf2"], LossCode.GLIDE_DROPPED),
  {
    code: LossCode.METADATA_DROPPED, held: ["events", "midi", "musicxml", "goattracker", "sidwizard", "cheesecutter", "sf2", "furnace"],
    use: ({ doc }) => {
      const fields = [...(doc.song.title ? ["title"] : []), ...(doc.song.author ? ["author"] : [])];
      return fields.length ? { what: `The ${fields.join(" and the ")}`, count: fields.length } : undefined;
    },
  },
  scoreRule("The NTSC mode", (doc) => doc.song.mode === "NTSC", ["events", "basic", "cheesecutter", "sf2", "furnace"]),
  scoreRule("The pan of a SID", (doc) => doc.sids.some((sid) => (sid as { pan?: unknown }).pan !== undefined)),
  scoreRule("The address of a further SID", (doc) => doc.sids.slice(1).some((sid) => sid.address !== 0xd420)),
  scoreRule("The filter routing of a SID (sids filter route)", (doc) => doc.sids.some((sid) => (sid.filter as { route?: unknown } | undefined)?.route !== undefined), ["events", "midi", "musicxml", "sidwizard"], LossCode.FILTER_DROPPED),
  // Every note is in the output; only the sound of the filter and of combined waveforms can differ, as with a missing envelope.
  { ...scoreRule("The SID model", (doc) => doc.sids.some((sid) => sid.model !== undefined), ["cheesecutter", "sf2", "furnace"]), severity: "approx" },
  scoreRule("The Ultimate Audio sampler (sampler)", (doc) => doc.sampler !== undefined, [], LossCode.SAMPLES_DIGI),

  // The additions of SIDSource 1.9; no target writes them.
  instrumentRule("tables_end", (i) => Object.values(i.tables_end ?? {}).some((end) => end !== "release")),
  instrumentRule("row_pause", (i) => i.row_pause !== undefined, [], LossCode.PULSE_MODULATION),
  instrumentRule("pulsetable: continue", (i) => i.pulsetable === "continue", [], LossCode.PULSE_MODULATION),
  ...(["continue", "delay", "wrap"] as const).map((key) => scoreRule(`The ${key} of a filter table`, (doc) => doc.features19?.[`filtertable.${key}`] !== undefined, [], LossCode.FILTER_APPROXIMATED)),
  scoreRule("The filter type none", (doc) => doc.features19?.["type: none"] !== undefined, [], LossCode.FILTER_APPROXIMATED),
  instrumentRule("vibrato period", (i) => i.vibrato?.period !== undefined),
  scoreRule("The vibrato period of a pattern, a note or a set", (doc) => /"period":/.test(JSON.stringify(doc.voices)), [], LossCode.EXPRESSION_DROPPED),
  scoreRule("The row_pause of the tempo", (doc) => doc.features19?.["tempo.row_pause"] !== undefined, [], LossCode.EXPRESSION_DROPPED),
  scoreRule("The pulsetable: pause of a set", (doc) => doc.features19?.["set.pulsetable: pause"] !== undefined, [], LossCode.PULSE_MODULATION),
  scoreRule("The set of a new note or a rest", (doc) => doc.features19?.["set on notes and rests"] !== undefined, [], LossCode.COMMAND_DROPPED),
  scoreRule("The late of a rest", (doc) => doc.features19?.["late on rests"] !== undefined, [], LossCode.EXPRESSION_DROPPED),

  instrumentRule("release_start", (i) => i.release_start !== undefined),
  instrumentRule("short_step", (i) => i.short_step !== undefined),
  instrumentRule("source_note (the pitch of the silent source oscillator)", (i) => i.source_note !== undefined),
  instrumentRule("hard restart settings (hard_restart)", (i) => i.hard_restart !== undefined, ["events", "goattracker"], LossCode.HARD_RESTART_APPROXIMATED),
  instrumentRule("hard restart regate", (i) => !!hard(i).regate, [], LossCode.HARD_RESTART_APPROXIMATED),
  instrumentRule("hard restart start_level", (i) => hard(i).start_level !== undefined, [], LossCode.HARD_RESTART_APPROXIMATED),
  instrumentRule("hard restart late_start", (i) => !!hard(i).late_start, [], LossCode.HARD_RESTART_APPROXIMATED),
  instrumentRule("hard restart attack_start", (i) => hard(i).attack_start !== undefined, [], LossCode.HARD_RESTART_APPROXIMATED),
];

const NOTE_ONLY: readonly ExportTarget[] = ["midi", "musicxml"];
const TRACKERS_NO_GT: readonly ExportTarget[] = ["furnace", "cheesecutter", "sf2", "sidwizard"];

/** Instrument settings that a further target writes the same file with or without. A MIDI file and MusicXML hold none. */
const SETTING_LOST: Record<string, readonly ExportTarget[]> = {
  "vibrato.delay": ["basic", "sf2"],
  "vibrato.fade": ["basic", ...TRACKERS_NO_GT],
  "slide.add": ["basic"],
  "slide.wrap": ["basic", "goattracker", ...TRACKERS_NO_GT],
  legato: ["sf2"],
  portamento: ["furnace", "sidwizard"],
  "portamento.add": TRACKERS_NO_GT,
  "wavetable.test": ["basic", "furnace"],
  "wavetable.ring": ["furnace"],
  "wavetable.sync": ["furnace"],
  "wavetable.cents": ["sf2"],
  loop: ["basic"],
  "pulsetable.curve": ["basic"],
  "pulsetable.every": ["basic"],
  "pulsetable.wrap": ["basic", "cheesecutter", "sf2", "sidwizard"],
  "pulsetable.reset": TRACKERS_NO_GT,
  "pulsetable.continue": ["furnace", "sidwizard"],
  "filtertable.route": ["basic", ...TRACKERS_NO_GT],
  "filtertable.voice3_off": TRACKERS_NO_GT,
  "filtertable.reset": TRACKERS_NO_GT,
};

/** The settings an instrument writes: each field, and as `table.key` what its tables and option blocks set. */
function settings(inst: Instrument): string[] {
  const out: string[] = [];
  for (const [field, value] of Object.entries(inst)) {
    if (value === undefined || field === "name" || field === "sr" || field === "extends") continue;
    out.push(field);
    if (!value || typeof value !== "object") continue;
    if (field === "wavetable" || field === "pulsetable" || field === "filtertable") {
      for (const step of steps(value)) out.push(...Object.keys(step).map((key) => `${field}.${key === "voice3Off" ? "voice3_off" : key}`));
    }
    if (!Array.isArray(value)) out.push(...Object.keys(value).filter((key) => key !== "steps").map((key) => `${field}.${key}`));
  }
  return out;
}

/** The instrument settings the score uses and `target` does not write, as one loss. */
function settingLosses(instruments: Context["instruments"], target: ExportTarget): TypedLoss[] {
  const found = new Set<string>(), where = new Set<string>();
  for (const [name, inst] of instruments) {
    for (const setting of settings(inst)) {
      if (!NOTE_ONLY.includes(target) && !SETTING_LOST[setting]?.includes(target)) continue;
      found.add(setting);
      where.add(name);
    }
  }
  if (!found.size) return [];
  // A MIDI or MusicXML instrument is a General MIDI program, an approximation of the instrument by design.
  return [loss(LossCode.INSTRUMENT_SIMPLIFIED, NOTE_ONLY.includes(target) ? "approx" : "lost", `The instrument settings ${[...found].sort().join(", ")} are not stored in ${NAMES[target]}.`, { count: where.size, where: list([...where]) })];
}

/**
 * The loss for SIDs whose model the file does not hold: a target with a model field has one for all SIDs, or one for each
 * of the SIDs it plays. `written` is the model that the file stores for the SID at an index of the score's `sids`.
 */
export function sidModelLosses(doc: ParsedSidSource, target: ExportTarget, written: (sid: number) => "6581" | "8580" | undefined): TypedLoss[] {
  const other = doc.sids.flatMap((sid, i) => (sid.model !== undefined && sid.model !== written(i) ? [`${sid.id} (${sid.model})`] : []));
  return other.length ? [loss(LossCode.PLAYER_DROPPED, "approx", `The SID model of ${other.length} SID(s): not stored in ${NAMES[target]}, which holds a different model.`, { count: other.length, where: list(other) })] : [];
}

/** The note about a model that the file stores although the score names none: on import it is the score's own. */
export function sidModelAdded(target: ExportTarget, model: "6581" | "8580"): TypedLoss {
  return loss(LossCode.SID_MODEL_ADDED, "info", `The score names no SID model; ${NAMES[target]} stores one, and the ${model} is written.`);
}

/** Fields of `set` that a target writes; an exporter that writes some of them reports the others itself. */
const SET_HELD: Partial<Record<ExportTarget, true>> = { events: true, goattracker: true, furnace: true };

/** The losses of `set` fields, counted over the ties that set them. */
export function setLosses(fields: ReadonlyArray<keyof SidSourceSetFields>, target: ExportTarget): TypedLoss[] {
  const counts = new Map<string, number>();
  for (const field of fields) counts.set(field, (counts.get(field) ?? 0) + 1);
  return [...counts].map(([field, count]) => loss(LossCode.SET_DROPPED, "lost", `${count} change(s) of set.${field} on tied or legato notes are not written to ${NAMES[target]}.`, { count }));
}

/**
 * The losses of the event export that hold for a tracker too. A tracker exporter writes filter and pulse tables, vibrato and
 * wavetables itself and reports what it leaves out of them, so the sentences about the note list are not repeated.
 */
export const trackerLosses = (losses: readonly string[]): string[] =>
  losses.filter((l) => !/^(Filter settings, cutoff sweeps|Pulse width modulation is described|Pitches are the written notes)/.test(l));

/**
 * True when the score writes a level or a volume: in the song, a voice's sections, the global table or an instrument. The
 * strength of accents (`accent`) counts only with an accented note, because without one it changes nothing.
 */
export function writesLevels(doc: ParsedSidSource): boolean {
  const written = JSON.stringify([doc.timeline, doc.voices, doc.sids.filter((sid) => sid.volume !== 15), doc.globalTable, doc.song.global_fx]);
  return /"(volume|volume_fast|vol|level|levels)":/.test(written) || (doc.accent !== 0 && written.includes('"accented":true'));
}

/** True when song `song` of the score stops at its end: `end` of the score, or `loop: false` of a song in `songs`. */
export const playsOnce = (doc: ParsedSidSource, song: number): boolean => (doc.songs ? !doc.songs[song]!.loop : !!doc.end);

/**
 * The losses of what the score uses and `target` does not hold. `score` is the event export that the target writes, so
 * only the notes and instruments of the exported voices count.
 */
export function unheldLosses(parsed: ParsedSidSource, target: ExportTarget, score: ExportedScore): TypedLoss[] {
  const doc = parsed.songs ? songDoc(parsed, score.song) : parsed;
  const notes = score.voices.flatMap((v) => v.notes);
  const names = [...new Set(score.instruments.flatMap((i) => (i.name === undefined ? [] : [i.name.replace(/^lib:/, "")])))];
  const context: Context = { doc, target, notes, voices: score.voices, instruments: names.flatMap((name): Array<[string, Instrument]> => (doc.instruments[name] ? [[name, doc.instruments[name]!]] : [])) };
  const losses: TypedLoss[] = [];
  for (const rule of RULES) {
    if (rule.held?.includes(target)) continue;
    const use = rule.use(context);
    // Every target applies a hard restart of its own, and a note-only target replaces the instrument with a General MIDI program.
    const approximated = rule.code === LossCode.HARD_RESTART_APPROXIMATED || (NOTE_ONLY.includes(target) && rule.code === LossCode.INSTRUMENT_SIMPLIFIED);
    if (use) losses.push(loss(rule.code, approximated ? "approx" : rule.severity ?? "lost", `${use.what}: not stored in ${NAMES[target]}.`, { count: use.count, ...(use.where ? { where: use.where } : {}) }));
  }
  losses.push(...settingLosses(context.instruments, target));
  if (!SET_HELD[target]) {
    losses.push(...setLosses(notes.flatMap((n) => (n.effects?.sets ?? []).flatMap((set) => Object.keys(set.fields) as Array<keyof SidSourceSetFields>)), target));
  }
  const limits = TEXT_LIMITS[target];
  if (limits) {
    for (const [field, text] of [["title", doc.song.title], ["author", doc.song.author ?? ""]] as const) {
      if ([...text].length > limits[field]) losses.push(loss(LossCode.METADATA_TRUNCATED, "approx", `The ${field} is cut to the ${limits[field]} characters that ${NAMES[target]} holds.`));
      const outside = limits.ascii ? /[^\x20-\x7e]/ : /[^\x00-\xff]/;
      if (outside.test(text)) losses.push(loss(LossCode.METADATA_TRUNCATED, "approx", `Characters of the ${field} that ${NAMES[target]} cannot hold are replaced.`));
    }
  }
  const songs = parsed.songs?.length ?? 1;
  if (songs > 1 && target !== "events") {
    losses.push(loss(LossCode.SONGS_DROPPED, "lost", `Conversion through the score keeps subtune ${score.song + 1} and drops ${songs - 1} other subtune(s).`, { count: songs - 1 }));
  }
  if (target !== "cheesecutter" && target !== "sf2" && target !== "events" && doc.tracks) {
    const own = Object.values(doc.tracks).filter((track) => track.loopTo > 0 || !track.loop);
    if (own.length) losses.push(loss(LossCode.LOOP_RESTART, "lost", `The own loop point (loop_to) or loop: false of ${own.length} track(s) is not stored in ${NAMES[target]}.`, { count: own.length, where: own.map((t) => t.voice).join(", ") }));
  }
  if (playsOnce(parsed, score.song) && (target === "goattracker" || target === "sidwizard" || target === "cheesecutter" || target === "sf2")) {
    const what = parsed.songs ? "The play-once setting (loop: false) of the song" : "The end of the score (end)";
    losses.push(loss(LossCode.LOOP_RESTART, "lost", `${what} is not stored in ${NAMES[target]}; the song repeats.`));
  }
  return losses;
}
