// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// Shared back end of the tracker importers: a tracker song (per-voice order lists of shared patterns, with transpose,
// repeat, a loop point and a row tempo) as a SIDWave score that keeps the song structure.

import { SIDWAVE_TEMPO_RANGE } from "../sidwave.js";
import { sidwaveFrameRate } from "../sidwaveCompiler.js";
import {
  GridScoreError, barTempo, buildGridScore, checkScore, scoreText, tokens, type GridBar, type GridCell, type StepLookup,
} from "./gridScore.js";
import type { InstrumentProgram, NoteChange, ProgramLoss, ProgramVersion } from "./program/model.js";
import { noteChangeToSet, programToScore, type SharedTableKind } from "./program/toScore.js";

/**
 * The row clock of a tracker: row k lasts `framesPerRow[k mod n]` video frames, and a row is `rowBeats` beats. With
 * a `speed` above 1 the player runs that many calls per frame; the frame counts stay video frames.
 */
export interface TrackerTempo { framesPerRow: number[]; rowBeats: number }
/** One entry of an order list: `pattern` played `repeat` times (at least 1), each note moved by `transpose` semitones. */
export interface TrackerOrderEntry {
  pattern: string;
  transpose: number;
  repeat: number;
  /** A tempo command of the order list: the voice plays at this tempo from the start of the entry on. */
  tempo?: TrackerTempo;
}
export interface TrackerVoice {
  name?: string;
  order: TrackerOrderEntry[];
  /** 0-based index of the order entry at which the voice continues after its last entry. */
  loopTo: number;
  /** The tempo the voice starts with (per-voice tempo); default the song's tempo. */
  tempo?: TrackerTempo;
}
/** One pattern row: a note, a tie (the note continues) or a rest, with the note fields and mid-note change of a grid cell. */
export interface TrackerRow extends GridCell {
  /**
   * A tempo command in the pattern: the voice plays at this tempo from this row on. On the first row it is a tempo
   * change of the order entry. On a later row it has no exact form in a shared pattern (see `trackerSongToScore`).
   */
  tempo?: TrackerTempo;
}
/** Tracker structure: per-voice order lists before expansion. Patterns are shared by all voices. */
export interface TrackerSong {
  tempo: TrackerTempo;
  /** Player calls per video frame (multispeed), 1 to 8; SIDWave `speed`. Default 1. */
  speed?: number;
  voices: TrackerVoice[];
  patterns: Record<string, TrackerRow[]>;
}

/** Versions a tracker score can declare. */
export type TrackerScoreVersion = Exclude<ProgramVersion, "1.2">;

export interface TrackerScoreOptions {
  title: string;
  author?: string;
  mode?: "PAL" | "NTSC";
  /** Comment lines at the top of the file (without the leading #). */
  header?: string[];
  /** The instruments that the rows name, written with `programToScore`. */
  instruments?: Record<string, InstrumentProgram>;
  /**
   * Instruments that an importer already wrote as SIDWave definitions, with the lowest version that parses them. They are
   * added next to `instruments` unchanged (a name in both is an error).
   */
  instrumentDefs?: { defs: Record<string, Record<string, unknown>>; version: TrackerScoreVersion };
  /** Further top-level keys of the score, such as `sids` or `tuning`. `instrumentDefs.version` covers the version they need. */
  extra?: Record<string, unknown>;
  /** The highest version the score may declare (default 1.6). Below the needed version the output is flattened with typed losses. */
  maxVersion?: TrackerScoreVersion;
  /** true (default): parse and compile the result; "parse": parse and arrange it; false: no check. */
  validate?: boolean | "parse";
}

/** How the song structure was written. */
export type TrackerLayout =
  /** Every voice has the same order structure: shared sections on a `timeline` with `+N`, `*count` and `loop_to`. */
  | "timeline"
  /** Per-voice order lists (SIDWave 1.6 `tracks`), each with its own `loop_to` and tempo. */
  | "tracks"
  /** Per-voice order lists below 1.6: the voices written out over the longest voice's first pass, in sections of at most 4 bars. */
  | "flat";

export interface TrackerScore {
  yaml: string;
  /** The declared version: the lowest that expresses the score as written. */
  version: TrackerScoreVersion;
  layout: TrackerLayout;
  /**
   * Typed losses: `version` for structure, tempo and changes that `maxVersion` forbids; `value` for tempo changes that
   * no SIDWave version places exactly; and the losses of the instruments and `set` changes, with field paths
   * `instruments.<name>.…` and `patterns.<name>[<row>].…`.
   */
  losses: ProgramLoss[];
}

const VERSIONS: readonly ProgramVersion[] = ["1.2", "1.3", "1.4", "1.5", "1.6"];
const later = (a: ProgramVersion, b: ProgramVersion): ProgramVersion => (VERSIONS.indexOf(a) >= VERSIONS.indexOf(b) ? a : b);
/** Beats per bar that a timeline tries, with the metre each one is written as. */
const METRES: ReadonlyArray<[number, string]> = [[4, "4/4"], [3, "3/4"], [2, "2/4"]];
const whole = (value: number): boolean => Math.abs(value - Math.round(value)) < 1e-9;
const shift = (semitones: number): string => (semitones > 0 ? `+${semitones}` : semitones < 0 ? String(semitones) : "");
const sameTempo = (a: TrackerTempo, b: TrackerTempo): boolean => a.rowBeats === b.rowBeats && a.framesPerRow.join() === b.framesPerRow.join();
type TempoValue = number | { frames: number[]; row: number };

/** The tempo of each order entry of one voice. */
interface VoiceTempo {
  start: TrackerTempo;
  /** The tempo at the start of each order entry. */
  at: TrackerTempo[];
  /** True where the entry itself sets the tempo (an entry tempo or a tempo on the first row of its pattern). */
  set: boolean[];
  /** The tempo after the last entry, with which the voice reaches its loop point again. */
  end: TrackerTempo;
}

/**
 * Writes a tracker song as a SIDWave score that keeps its structure, in the lowest version that expresses it.
 *
 * - When every voice has the same order structure (as many entries; the same repeat, pattern length and tempo at each
 *   entry; the same loop point), the entries become sections on a `timeline`: one section per distinct set of
 *   per-voice pattern references and tempo, `+N` on the timeline entry for the most common transpose of the voices
 *   (on a tie the smallest in size), the rest of a voice's transpose on its layer reference, `*count` for a repeat and
 *   `loop_to` for the loop point. Pattern lengths must be whole bars of one metre (4/4, 3/4 or 2/4), and with a frame
 *   grid of n frame counts every entry must be a multiple of n rows, because each timeline entry starts the grid again.
 * - Otherwise each voice gets its own order list in `tracks` (1.6) with its own `loop_to` and starting tempo.
 * - Below 1.6 such a song is flattened: the voices are written out over the longest voice's first pass and the whole
 *   score loops to its start; that is a typed `version` loss of field `tracks`.
 *
 * Patterns keep their names and lengths. A tempo is a BPM number when the row clock is one whole frame count with an
 * integer BPM inside the 1.3 range, else a 1.6 frame grid; below 1.6 the grid becomes the nearest BPM with a loss.
 * Tempo changes of the order list become section tempos on a timeline. A track and the flattened form keep one tempo
 * per voice, and a tempo change inside a pattern (after its first row) takes effect from the next order entry; both
 * are `value` losses. Mid-note changes (`set`) need 1.6 and are left out with a loss below it. A table that
 * instruments share becomes a named table (1.6). Each voice keeps one row length (`rowBeats`).
 */
export function trackerSongToScore(song: TrackerSong, options: TrackerScoreOptions): TrackerScore {
  checkSong(song);
  const maxVersion = options.maxVersion ?? "1.6";
  const allow16 = maxVersion === "1.6";
  const mode = options.mode ?? "PAL";
  const fps = sidwaveFrameRate(mode);
  const speed = song.speed ?? 1;
  const losses: ProgramLoss[] = [];
  const lost = new Set<string>();
  const lose = (loss: ProgramLoss) => {
    if (lost.has(loss.field)) return;
    lost.add(loss.field);
    losses.push(loss);
  };
  let version: ProgramVersion = "1.3";

  // Instruments, their named tables, and where each source table step is written (for set jumps into a table).
  const instruments: Record<string, Record<string, unknown>> = {};
  const tables: Partial<Record<SharedTableKind, Record<string, Record<string, unknown>>>> = {};
  const sharedSteps: Partial<Record<SharedTableKind, Record<string, number[]>>> = {};
  const ownSteps: Record<string, Partial<Record<SharedTableKind, ReadonlyArray<number | undefined>>>> = {};
  for (const [name, program] of Object.entries(options.instruments ?? {})) {
    const out = programToScore(program, { maxVersion, fps, speed });
    instruments[name] = out.def;
    version = later(version, out.version);
    losses.push(...out.losses.map((l) => ({ ...l, field: `instruments.${name}.${l.field}` })));
    ownSteps[name] = { ...out.stepIndex.own };
    for (const [kind, named] of Object.entries(out.tables ?? {}) as Array<[SharedTableKind, Record<string, Record<string, unknown>>]>) {
      for (const [table, def] of Object.entries(named)) {
        const known = tables[kind]?.[table];
        if (known && JSON.stringify(known) !== JSON.stringify(def)) throw new GridScoreError(`the shared ${kind} "${table}" differs between instruments`);
        (tables[kind] ??= {})[table] = def;
        (sharedSteps[kind] ??= {})[table] = out.stepIndex.shared[kind]![table]!;
        // A set jump that names the instrument jumps into its shared table.
        ownSteps[name]![kind] = out.stepIndex.shared[kind]![table]!;
      }
    }
  }
  if (options.instrumentDefs) {
    for (const [name, def] of Object.entries(options.instrumentDefs.defs)) {
      if (instruments[name]) throw new GridScoreError(`the instrument "${name}" is given both as a program and as a definition`);
      instruments[name] = def;
    }
    version = later(version, options.instrumentDefs.version);
  }
  const stepIndex: StepLookup = (kind, table) => sharedSteps[kind]?.[table] ?? ownSteps[table]?.[kind];

  // The patterns that an order list plays, with their set changes written once (or left out below 1.6).
  const patterns: Record<string, TrackerRow[]> = {};
  const sets = new Map<NoteChange, Record<string, unknown> | undefined>();
  for (const name of new Set(song.voices.flatMap((voice) => voice.order.map((e) => e.pattern)))) {
    patterns[name] = song.patterns[name]!.map((row, r) => {
      if (!row.set) return row;
      if (allow16) {
        const out = noteChangeToSet(row.set, { maxVersion: "1.6", speed, fps, stepIndex });
        sets.set(row.set, out.set);
        losses.push(...out.losses.map((l) => ({ ...l, field: `patterns.${name}[${r}].${l.field}` })));
        version = "1.6";
        return row;
      }
      lose({ kind: "version", field: `patterns.${name}[${r}].set`, requires: "1.6", message: "a mid-note change (set) requires sidwave: 1.6; the change is left out" });
      const { set: _set, ...rest } = row;
      return rest;
    });
  }
  // A copy per use: a pattern that two voices play would otherwise be written with YAML anchors.
  const writeSet = (change: NoteChange) => {
    const set = sets.get(change);
    return set && structuredClone(set);
  };

  const voiceTempos = song.voices.map((voice, k) => voiceTempo(song, voice, k, patterns, lose));
  // A row clock is always written as a frame grid. At the real frame rate (50.12 Hz PAL, 59.83 Hz NTSC) a whole number
  // of frames per row is no whole BPM, and a BPM tempo rounds each onset from its beat position, so rows would land up
  // to one frame off the tracker's rows, differently in a loop pass than in the first pass.
  const tempoOf = (t: TrackerTempo, field: string): TempoValue => {
    if (allow16) { version = "1.6"; return { frames: [...t.framesPerRow], row: t.rowBeats }; }
    const approx = Math.min(SIDWAVE_TEMPO_RANGE.max, Math.max(SIDWAVE_TEMPO_RANGE.min, Math.round(meanBpm(t, fps) * 10000) / 10000));
    lose({ kind: "version", field, requires: "1.6", message: `a row clock of [${t.framesPerRow.join(", ")}] frames requires sidwave: 1.6 (tempo: { frames }); ${approx} BPM is written, which places rows up to one frame off` });
    return approx;
  };
  const tempoValue = (t: TempoValue) => (typeof t === "number" ? t : barTempo({ tempo: 0, frames: t }));
  const tempo = tempoOf(song.tempo, "tempo");

  const rowsOf = (entry: TrackerOrderEntry): number => patterns[entry.pattern]!.length;
  const header = options.header ?? [];
  const voiceDefs = () => song.voices.map((voice, i) => voiceDef(voice, i, patterns, voiceTempos[i]!.start.rowBeats, writeSet));
  const head = () => ({
    sidwave: Number(version), title: options.title.slice(0, 80) || "Imported", ...(options.author ? { author: options.author.slice(0, 80) } : {}),
    tempo: tempoValue(tempo), mode, ...(speed > 1 ? { speed } : {}), ...(options.extra ?? {}),
  });
  // Kit hits inside pitched voices: the kit letter and the instrument it plays.
  const inlineKit: Record<string, string> = {};
  for (const rows of Object.values(patterns)) for (const row of rows) if (row.drum !== undefined && row.drumInst !== undefined) inlineKit[row.drum] = row.drumInst;
  const body = () => ({
    ...(Object.keys(tables).length ? { tables } : {}),
    ...(Object.keys(instruments).length ? { instruments } : {}),
    ...(Object.keys(inlineKit).length ? { kit: inlineKit } : {}),
  });
  /** Losses for the tempo changes of voices that keep one tempo (tracks and the flattened form). */
  const keepOneTempo = () => voiceTempos.forEach((vt, k) => vt.at.forEach((t, i) => {
    if (!sameTempo(t, i ? vt.at[i - 1]! : vt.start)) {
      lose({ kind: "value", field: `voices[${k}].order[${i}].tempo`, message: "a tempo change inside a per-voice order list has no SIDWave form; the voice keeps its tempo" });
    }
  }));

  const metre = alignedMetre(song, voiceTempos, rowsOf);
  if (metre) {
    const [beatsPerBar, sig] = metre;
    const sections: Record<string, Record<string, unknown>> = {};
    const names = new Map<string, string>();
    const timeline: string[] = [];
    const first = song.voices[0]!;
    const vt = voiceTempos[0]!;
    first.order.forEach((lead, i) => {
      const entries = song.voices.map((voice) => voice.order[i]!);
      const common = mostCommonTranspose(entries.map((e) => e.transpose));
      const layers = Object.fromEntries(entries.map((e, k) => [`v${k + 1}`, `${e.pattern}${shift(e.transpose - common)}`]));
      const bars = Math.round((rowsOf(lead) * vt.start.rowBeats) / beatsPerBar);
      // A tempo that lasts over several entries is reported once, at the entry that sets it.
      let from = i;
      while (from > 0 && sameTempo(vt.at[from - 1]!, vt.at[i]!)) from--;
      const own = sameTempo(vt.at[i]!, song.tempo) ? {} : { tempo: tempoValue(tempoOf(vt.at[i]!, `voices[0].order[${from}].tempo`)) };
      const key = JSON.stringify([bars, own, layers]);
      let name = names.get(key);
      if (!name) {
        name = `s${names.size + 1}`;
        names.set(key, name);
        sections[name] = { bars, ...own, layers };
      }
      timeline.push(`${name}${shift(common)}${lead.repeat > 1 ? `*${lead.repeat}` : ""}`);
    });
    // The loop target replays the tempo of its section; the tracker reaches it with the tempo it has at the end.
    if (!vt.set[first.loopTo] && !sameTempo(vt.end, vt.at[first.loopTo]!)) {
      lose({ kind: "value", field: "loop_to.tempo", message: "the tempo at the end of the order list differs from the tempo at the loop point; the loop plays at the tempo of the loop point" });
    }
    // loop_to counts the entries of the expanded timeline, so a repeated entry counts as many entries as it repeats.
    const loopTo = 1 + first.order.slice(0, first.loopTo).reduce((n, e) => n + e.repeat, 0);
    const doc = {
      ...head(), ...(sig === "4/4" ? {} : { meter: sig === "3/4" ? 3 : sig }), ...body(),
      voices: voiceDefs(), sections, timeline, ...(loopTo > 1 ? { loop_to: loopTo } : {}),
    };
    return finish(doc, "timeline");
  }

  if (allow16) {
    keepOneTempo();
    const tracks = Object.fromEntries(song.voices.map((voice, i) => {
      const play = voice.order.map((e) => `${e.pattern}${shift(e.transpose)}${e.repeat > 1 ? `*${e.repeat}` : ""}`).join(" ");
      // loop_to counts the items of the expanded list, so a repeated entry counts as many items as it repeats.
      const loopItem = 1 + voice.order.slice(0, voice.loopTo).reduce((n, e) => n + e.repeat, 0);
      const start = voiceTempos[i]!.start;
      const own = sameTempo(start, song.tempo) ? {} : { tempo: tempoValue(tempoOf(start, `voices[${i}].tempo`)) };
      return [`v${i + 1}`, { play, ...(loopItem > 1 ? { loop_to: loopItem } : {}), ...own }];
    }));
    version = "1.6";
    return finish({ ...head(), ...body(), voices: voiceDefs(), tracks }, "tracks");
  }

  // Below 1.6: write the voices out over the longest first pass, in whole 4/4 bars, at the song tempo.
  const barRows = 4 / song.tempo.rowBeats;
  if (!whole(barRows)) throw new GridScoreError(`a row of ${song.tempo.rowBeats} beats does not divide a 4/4 bar; the song cannot be written out below sidwave: 1.6`);
  voiceTempos.forEach((vt, i) => {
    if (!sameTempo(vt.start, song.tempo)) {
      lose({ kind: "version", field: `voices[${i}].tempo`, requires: "1.6", message: "a tempo of one voice requires sidwave: 1.6 (tracks); the voice plays at the song tempo" });
    }
  });
  keepOneTempo();
  const pass = Math.max(...song.voices.map((voice) => voice.order.reduce((n, e) => n + rowsOf(e) * e.repeat, 0)));
  const bars = Math.ceil(pass / barRows);
  lose({
    kind: "version", field: "tracks", requires: "1.6",
    message: `per-voice order lists (tracks) require sidwave: 1.6; the voices are written out for ${bars} bars and the whole score loops to its start`,
  });
  const grid: GridBar[] = Array.from({ length: bars }, () => ({ cells: Math.round(barRows), sig: "4/4", tempo: tempo as number }));
  const yaml = buildGridScore({
    title: options.title, ...(options.author ? { author: options.author } : {}), mode, grid: song.tempo.rowBeats, bars: grid,
    voices: song.voices.map((voice, i) => ({ name: voice.name ?? `Voice ${i + 1}`, cells: expandTrackerVoice({ ...song, patterns }, i, bars * Math.round(barRows)) })),
    instruments, header, validate: options.validate ?? true, minVersion: version, losses, ...(speed > 1 ? { speed } : {}), ...(options.extra ? { extra: options.extra } : {}),
  });
  return { yaml, version: version as TrackerScoreVersion, layout: "flat", losses };

  function finish(doc: Record<string, unknown>, layout: TrackerLayout): TrackerScore {
    doc.sidwave = Number(version);
    const text = scoreText(doc, header, ["sections.*", "tracks.*"]);
    checkScore(doc, text, options.validate ?? true);
    return { yaml: text, version: version as TrackerScoreVersion, layout, losses };
  }
}

/** The BPM of a row clock at the real frame rate `fps`: 60 x fps x rowBeats / mean frames per row. */
function meanBpm(t: TrackerTempo, fps: number): number {
  return (60 * fps * t.rowBeats) / (t.framesPerRow.reduce((a, b) => a + b, 0) / t.framesPerRow.length);
}

/** The most common of the transposes; on a tie the smallest in size (then the lower one). */
function mostCommonTranspose(transposes: number[]): number {
  const counts = new Map<number, number>();
  for (const t of transposes) counts.set(t, (counts.get(t) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || Math.abs(a[0]) - Math.abs(b[0]) || a[0] - b[0])[0]![0];
}

/**
 * The tempo of each order entry of voice `k`. A tempo on the first row of a pattern counts as a tempo of the entry; a
 * tempo on a later row takes effect from the next entry, with a `value` loss. Rejects a voice whose row length changes.
 */
function voiceTempo(song: TrackerSong, voice: TrackerVoice, k: number, patterns: Record<string, TrackerRow[]>, lose: (loss: ProgramLoss) => void): VoiceTempo {
  const start = voice.tempo ?? song.tempo;
  let current = start;
  const at: TrackerTempo[] = [];
  const set: boolean[] = [];
  const check = (t: TrackerTempo) => {
    if (t.rowBeats !== start.rowBeats) throw new GridScoreError(`voice ${k + 1}: the row length changes from ${start.rowBeats} to ${t.rowBeats} beats; a voice keeps one row length`);
    checkTempo(t);
    return t;
  };
  for (const entry of voice.order) {
    const rows = patterns[entry.pattern]!;
    const own = rows[0]!.tempo ?? entry.tempo;
    if (own) current = check(own);
    at.push(current);
    set.push(own !== undefined);
    rows.forEach((row, r) => {
      if (r === 0 || !row.tempo) return;
      current = check(row.tempo);
      lose({ kind: "value", field: `patterns.${entry.pattern}[${r}].tempo`, message: "a tempo change inside a shared pattern has no SIDWave form; it takes effect at the next order entry" });
    });
  }
  return { start, at, set, end: current };
}

/**
 * The metre `[beats per bar, text]` of a timeline for the song, or undefined when the voices do not share one order
 * structure (entries, repeats, pattern lengths, tempos and loop point), when a pattern length is not a whole number of
 * bars of one metre, or when an entry with a frame grid of n counts is not a multiple of n rows (a frame grid restarts
 * at every timeline entry).
 */
function alignedMetre(song: TrackerSong, tempos: VoiceTempo[], rowsOf: (entry: TrackerOrderEntry) => number): [number, string] | undefined {
  const [first, ...others] = song.voices;
  const t0 = tempos[0]!;
  for (const [n, voice] of others.entries()) {
    const t = tempos[n + 1]!;
    if (voice.order.length !== first!.order.length || voice.loopTo !== first!.loopTo || !sameTempo(t.start, t0.start)) return undefined;
    if (voice.order.some((e, i) => e.repeat !== first!.order[i]!.repeat || rowsOf(e) !== rowsOf(first!.order[i]!) || !sameTempo(t.at[i]!, t0.at[i]!))) return undefined;
  }
  const rows = first!.order.map(rowsOf);
  const gridLength = (i: number) => t0.at[i]!.framesPerRow.length;
  if (rows.some((n, i) => n % gridLength(i) !== 0)) return undefined;
  return METRES.find(([beats]) => rows.every((n) => whole((n * t0.start.rowBeats) / beats)));
}

/** A voice definition with the patterns of its order list under their own names; the most common instrument and level are the voice defaults. */
function voiceDef(voice: TrackerVoice, i: number, patterns: Record<string, TrackerRow[]>, rowBeats: number, writeSet: (change: NoteChange) => Record<string, unknown> | undefined): Record<string, unknown> {
  const used = [...new Set(voice.order.map((e) => e.pattern))];
  const notes = used.flatMap((name) => patterns[name]!.filter((row) => row.kind === "note"));
  const inst = mostCommon(notes.filter((row) => row.inst !== undefined).map((row) => row.inst!));
  const level = mostCommon(notes.filter((row) => row.level !== undefined).map((row) => row.level!)) ?? 15;
  return {
    id: i + 1, name: (voice.name ?? `Voice ${i + 1}`).slice(0, 40), ...(inst ? { instrument: inst } : {}), ...(level !== 15 ? { level } : {}),
    patterns: Object.fromEntries(used.map((name) => [name, { length: rowBeats, groove: tokens(patterns[name]!, level, inst, writeSet) }])),
  };
}

function mostCommon<T>(values: T[]): T | undefined {
  const counts = new Map<T, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
}

function checkTempo(t: TrackerTempo): void {
  if (!(t.rowBeats > 0) || !t.framesPerRow.length || t.framesPerRow.some((f) => !Number.isInteger(f) || f < 1 || f > 255)) {
    throw new GridScoreError("a tracker tempo needs 1 to 255 frames per row and a row length above 0 beats");
  }
}

/** Rejects a song whose order lists name missing patterns or have no entries, a bad repeat, speed or loop point. */
function checkSong(song: TrackerSong): void {
  if (!song.voices.length) throw new GridScoreError("the tracker song has no voices");
  checkTempo(song.tempo);
  if (song.speed !== undefined && (!Number.isInteger(song.speed) || song.speed < 1 || song.speed > 8)) throw new GridScoreError(`speed ${song.speed}: the player runs 1 to 8 calls per frame`);
  song.voices.forEach((voice, i) => {
    if (!voice.order.length) throw new GridScoreError(`voice ${i + 1} has an empty order list`);
    if (!Number.isInteger(voice.loopTo) || voice.loopTo < 0 || voice.loopTo >= voice.order.length) {
      throw new GridScoreError(`voice ${i + 1}: loop point ${voice.loopTo} is outside its ${voice.order.length} order entries`);
    }
    for (const entry of voice.order) {
      if (!song.patterns[entry.pattern]?.length) throw new GridScoreError(`voice ${i + 1}: no pattern "${entry.pattern}" with rows`);
      if (!Number.isInteger(entry.repeat) || entry.repeat < 1) throw new GridScoreError(`voice ${i + 1}: pattern "${entry.pattern}" repeats ${entry.repeat} times`);
    }
  });
}

/**
 * The first `rows` rows that voice `index` plays: its order list with repeats and transposition applied, continued at
 * the loop point after the last entry. This is the fully expanded form of the voice.
 */
export function expandTrackerVoice(song: TrackerSong, index: number, rows: number): GridCell[] {
  const voice = song.voices[index]!;
  const out: GridCell[] = [];
  for (let e = 0; out.length < rows; e = e + 1 < voice.order.length ? e + 1 : voice.loopTo) {
    const entry = voice.order[e]!;
    for (let r = 0; r < entry.repeat && out.length < rows; r++) {
      for (const row of song.patterns[entry.pattern]!) {
        if (out.length === rows) break;
        const { tempo: _tempo, ...cell } = row as TrackerRow;
        out.push(cell.kind === "note" && entry.transpose ? { ...cell, pitch: cell.pitch! + entry.transpose } : cell);
      }
    }
  }
  return out;
}

/**
 * The frame grid (`tempo: { frames }`, at most 16 counts) that matches a list of per-row frame counts best. A list that
 * repeats with a period of up to 16 gives that period exactly. Otherwise there are two kinds of candidates: for each period,
 * the most common count of each phase, and the counts that spread the mean row length of the list evenly over the period.
 * The candidate whose row starts move least from the row starts of the list is used, so that the song keeps its length: a
 * grid that matches most rows but has another mean row length moves every later note further. `mismatches` counts the
 * rows that differ from the grid.
 */
export function bestFrameGrid(perRow: readonly number[], max = 16): { frames: number[]; mismatches: number } {
  const periods = Math.min(max, perRow.length);
  const candidates: number[][] = [];
  for (let p = 1; p <= periods; p++) {
    const frames: number[] = [];
    for (let phase = 0; phase < p; phase++) {
      const counts = new Map<number, number>();
      for (let k = phase; k < perRow.length; k += p) counts.set(perRow[k]!, (counts.get(perRow[k]!) ?? 0) + 1);
      frames.push([...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]![0]);
    }
    candidates.push(frames);
  }
  const mean = perRow.reduce((s, v) => s + v, 0) / perRow.length;
  for (let p = 1; p <= periods; p++) {
    const total = Math.round(mean * p);
    const even = Array.from({ length: p }, (_, k) => Math.round(((k + 1) * total) / p) - Math.round((k * total) / p));
    if (even.every((v) => v >= 1)) candidates.push(even);
  }
  const mismatchesOf = (frames: readonly number[]) => perRow.reduce((n, v, k) => n + (v === frames[k % frames.length] ? 0 : 1), 0);
  const drift = (frames: readonly number[]): number => {
    let a = 0, b = 0, worst = 0;
    perRow.forEach((v, k) => { a += v; b += frames[k % frames.length]!; worst = Math.max(worst, Math.abs(a - b)); });
    return worst;
  };
  // Fewest moved frames first, then fewest differing rows, then the shortest grid.
  let best = candidates[0]!, bestKey = [drift(best), mismatchesOf(best), best.length];
  for (const c of candidates.slice(1)) {
    const key = [drift(c), mismatchesOf(c), c.length];
    if (key[0]! < bestKey[0]! || (key[0] === bestKey[0] && (key[1]! < bestKey[1]! || (key[1] === bestKey[1] && key[2]! < bestKey[2]!)))) { best = c; bestKey = key; }
  }
  return { frames: best, mismatches: bestKey[1]! };
}
