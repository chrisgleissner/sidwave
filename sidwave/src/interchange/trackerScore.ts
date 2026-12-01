// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// Shared back end of the tracker importers: a tracker song (per-voice order lists of shared patterns, with transpose,
// repeat, a loop point and a row tempo) as a SIDWave score that keeps the song structure.

import { SIDWAVE_TEMPO_RANGE } from "../sidwave.js";
import {
  GridScoreError, barTempo, buildGridScore, checkScore, scoreText, setWriter, tokens, type GridBar, type GridCell,
} from "./gridScore.js";
import type { InstrumentProgram, ProgramLoss, ProgramVersion } from "./program/model.js";
import { programToScore, type SharedTableKind } from "./program/toScore.js";

/** The row clock of a tracker: row k lasts `framesPerRow[k mod n]` video frames, and a row is `rowBeats` beats. */
export interface TrackerTempo { framesPerRow: number[]; rowBeats: number }
/** One entry of an order list: `pattern` played `repeat` times (at least 1), each note moved by `transpose` semitones. */
export interface TrackerOrderEntry { pattern: string; transpose: number; repeat: number }
export interface TrackerVoice {
  name?: string;
  order: TrackerOrderEntry[];
  /** 0-based index of the order entry at which the voice continues after its last entry. */
  loopTo: number;
  /** A tempo of the voice's own (per-voice tempo); default the song's tempo. */
  tempo?: TrackerTempo;
}
/** One pattern row: a note, a tie (the note continues) or a rest, with the note fields and mid-note change of a grid cell. */
export type TrackerRow = GridCell;
/** Tracker structure: per-voice order lists before expansion. Patterns are shared by all voices. */
export interface TrackerSong {
  tempo: TrackerTempo;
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
  /** Typed losses: `version` for structure, tempo and changes that `maxVersion` forbids, plus those of the instruments. */
  losses: ProgramLoss[];
}

const VERSIONS: readonly ProgramVersion[] = ["1.2", "1.3", "1.4", "1.5", "1.6"];
const later = (a: ProgramVersion, b: ProgramVersion): ProgramVersion => (VERSIONS.indexOf(a) >= VERSIONS.indexOf(b) ? a : b);
/** Beats per bar that a timeline tries, with the metre each one is written as. */
const METRES: ReadonlyArray<[number, string]> = [[4, "4/4"], [3, "3/4"], [2, "2/4"]];
const whole = (value: number): boolean => Math.abs(value - Math.round(value)) < 1e-9;
const shift = (semitones: number): string => (semitones > 0 ? `+${semitones}` : semitones < 0 ? String(semitones) : "");
const sameTempo = (a: TrackerTempo, b: TrackerTempo): boolean => a.rowBeats === b.rowBeats && a.framesPerRow.join() === b.framesPerRow.join();

/**
 * Writes a tracker song as a SIDWave score that keeps its structure, in the lowest version that expresses it.
 *
 * - When every voice has the same order structure (as many entries, the same repeat and pattern length at each entry,
 *   the same loop point and tempo), the entries become sections on a `timeline`: one section per distinct set of
 *   per-voice pattern references, `+N` for a transpose that all voices share (a voice's own transpose is on its
 *   layer reference), `*count` for a repeat and `loop_to` for the loop point. Pattern lengths must be whole bars of
 *   one metre (4/4, 3/4 or 2/4), and with a frame grid of n frame counts every entry must be a multiple of n rows,
 *   because each timeline entry starts the grid again.
 * - Otherwise each voice gets its own order list in `tracks` (1.6) with its own `loop_to` and tempo.
 * - Below 1.6 such a song is flattened: the voices are written out over the longest voice's first pass and the whole
 *   score loops to its start; that is a typed `version` loss of field `tracks`.
 *
 * Patterns keep their names and lengths. The tempo is a BPM number when the row clock is one whole frame count with an
 * integer BPM inside the 1.3 range, else a 1.6 frame grid; below 1.6 the grid becomes the nearest BPM with a loss.
 * Mid-note changes (`set`) need 1.6 and are left out with a loss below it. A table that instruments share becomes a
 * named table (1.6).
 */
export function trackerSongToScore(song: TrackerSong, options: TrackerScoreOptions): TrackerScore {
  checkSong(song);
  const maxVersion = options.maxVersion ?? "1.6";
  const allow16 = maxVersion === "1.6";
  const mode = options.mode ?? "PAL";
  const fps = mode === "PAL" ? 50 : 60;
  const losses: ProgramLoss[] = [];
  let version: ProgramVersion = "1.3";

  const instruments: Record<string, Record<string, unknown>> = {};
  const tables: Partial<Record<SharedTableKind, Record<string, Record<string, unknown>>>> = {};
  for (const [name, program] of Object.entries(options.instruments ?? {})) {
    const out = programToScore(program, { maxVersion, fps });
    instruments[name] = out.def;
    version = later(version, out.version);
    losses.push(...out.losses.map((l) => ({ ...l, field: `instruments.${name}.${l.field}` })));
    for (const [kind, named] of Object.entries(out.tables ?? {}) as Array<[SharedTableKind, Record<string, Record<string, unknown>>]>) {
      for (const [table, def] of Object.entries(named)) {
        const known = tables[kind]?.[table];
        if (known && JSON.stringify(known) !== JSON.stringify(def)) throw new GridScoreError(`the shared ${kind} "${table}" differs between instruments`);
        (tables[kind] ??= {})[table] = def;
      }
    }
  }

  // Only the patterns that an order list plays are written.
  const patterns: Record<string, TrackerRow[]> = {};
  for (const name of new Set(song.voices.flatMap((voice) => voice.order.map((e) => e.pattern)))) {
    patterns[name] = song.patterns[name]!.map((row, r) => {
      if (!row.set) return row;
      if (allow16) { version = "1.6"; return row; }
      losses.push({ kind: "version", field: `patterns.${name}[${r}].set`, requires: "1.6", message: "a mid-note change (set) requires sidwave: 1.6; the change is left out" });
      const { set: _set, ...rest } = row;
      return rest;
    });
  }

  const tempoOf = (t: TrackerTempo, field: string): number | { frames: number[]; row: number } => {
    const bpm = (60 * fps * t.rowBeats) / (t.framesPerRow.reduce((a, b) => a + b, 0) / t.framesPerRow.length);
    if (t.framesPerRow.length === 1 && whole(bpm) && bpm >= SIDWAVE_TEMPO_RANGE.min && bpm <= SIDWAVE_TEMPO_RANGE.max) return Math.round(bpm);
    if (allow16) { version = "1.6"; return { frames: t.framesPerRow, row: t.rowBeats }; }
    const approx = Math.min(SIDWAVE_TEMPO_RANGE.max, Math.max(SIDWAVE_TEMPO_RANGE.min, Math.round(bpm)));
    losses.push({ kind: "version", field, requires: "1.6", message: `a row clock of [${t.framesPerRow.join(", ")}] frames requires sidwave: 1.6 (tempo: { frames }); ${approx} BPM is written` });
    return approx;
  };
  const tempo = tempoOf(song.tempo, "tempo");
  const tempoValue = (t: number | { frames: number[]; row: number }) => (typeof t === "number" ? t : barTempo({ tempo: 0, frames: t }));

  const rowsOf = (entry: TrackerOrderEntry): number => patterns[entry.pattern]!.length;
  const metre = alignedMetre(song, rowsOf, typeof tempo === "number" ? 1 : song.tempo.framesPerRow.length);
  const header = options.header ?? [];
  const writeSet = setWriter(mode, 1, losses);
  const voiceDefs = (orders: TrackerOrderEntry[][]) => orders.map((order, i) => voiceDef(song.voices[i]!, i, order, patterns, song.tempo.rowBeats, writeSet));
  const head = (v: ProgramVersion) => ({
    sidwave: Number(v), title: options.title.slice(0, 80) || "Imported", ...(options.author ? { author: options.author.slice(0, 80) } : {}),
    tempo: tempoValue(tempo), mode,
  });
  const body = {
    ...(Object.keys(tables).length ? { tables } : {}),
    ...(Object.keys(instruments).length ? { instruments } : {}),
  };

  if (metre) {
    const [beatsPerBar, sig] = metre;
    const sections: Record<string, Record<string, unknown>> = {};
    const names = new Map<string, string>();
    const timeline: string[] = [];
    song.voices[0]!.order.forEach((first, i) => {
      const entries = song.voices.map((voice) => voice.order[i]!);
      const common = entries.every((e) => e.transpose === first.transpose) ? first.transpose : 0;
      const layers = Object.fromEntries(entries.map((e, k) => [`v${k + 1}`, `${e.pattern}${shift(e.transpose - common)}`]));
      const bars = Math.round((rowsOf(first) * song.tempo.rowBeats) / beatsPerBar);
      const key = JSON.stringify([bars, layers]);
      let name = names.get(key);
      if (!name) {
        name = `s${names.size + 1}`;
        names.set(key, name);
        sections[name] = { bars, layers };
      }
      timeline.push(`${name}${shift(common)}${first.repeat > 1 ? `*${first.repeat}` : ""}`);
    });
    const loopTo = song.voices[0]!.loopTo;
    const doc = {
      ...head(version), ...(sig === "4/4" ? {} : { meter: sig === "3/4" ? 3 : sig }), ...body,
      voices: voiceDefs(song.voices.map((v) => v.order)), sections, timeline, ...(loopTo > 0 ? { loop_to: loopTo + 1 } : {}),
    };
    return finish(doc, "timeline");
  }

  if (allow16) {
    const tracks = Object.fromEntries(song.voices.map((voice, i) => {
      const play = voice.order.map((e) => `${e.pattern}${shift(e.transpose)}${e.repeat > 1 ? `*${e.repeat}` : ""}`).join(" ");
      // loop_to counts the items of the expanded list, so a repeated entry counts as many items as it repeats.
      const loopItem = 1 + voice.order.slice(0, voice.loopTo).reduce((n, e) => n + e.repeat, 0);
      const own = voice.tempo && !sameTempo(voice.tempo, song.tempo) ? { tempo: tempoValue(tempoOf(voice.tempo, `voices[${i}].tempo`)) } : {};
      return [`v${i + 1}`, { play, ...(loopItem > 1 ? { loop_to: loopItem } : {}), ...own }];
    }));
    return finish({ ...head("1.6"), ...body, voices: voiceDefs(song.voices.map((v) => v.order)), tracks }, "tracks");
  }

  // Below 1.6: write the voices out over the longest first pass, in whole 4/4 bars.
  const barRows = 4 / song.tempo.rowBeats;
  if (!whole(barRows)) throw new GridScoreError(`a row of ${song.tempo.rowBeats} beats does not divide a 4/4 bar; the song cannot be written out below sidwave: 1.6`);
  song.voices.forEach((voice, i) => {
    if (voice.tempo && !sameTempo(voice.tempo, song.tempo)) {
      losses.push({ kind: "version", field: `voices[${i}].tempo`, requires: "1.6", message: "a tempo of one voice requires sidwave: 1.6 (tracks); the voice plays at the song tempo" });
    }
  });
  const pass = Math.max(...song.voices.map((voice) => voice.order.reduce((n, e) => n + rowsOf(e) * e.repeat, 0)));
  const bars = Math.ceil(pass / barRows);
  losses.push({
    kind: "version", field: "tracks", requires: "1.6",
    message: `per-voice order lists (tracks) require sidwave: 1.6; the voices are written out for ${bars} bars and the whole score loops to its start`,
  });
  const grid: GridBar[] = Array.from({ length: bars }, () => ({ cells: Math.round(barRows), sig: "4/4", tempo: tempo as number }));
  const yaml = buildGridScore({
    title: options.title, ...(options.author ? { author: options.author } : {}), mode, grid: song.tempo.rowBeats, bars: grid,
    voices: song.voices.map((voice, i) => ({ name: voice.name ?? `Voice ${i + 1}`, cells: expandTrackerVoice({ ...song, patterns }, i, bars * Math.round(barRows)) })),
    instruments, header, validate: options.validate ?? true, minVersion: version, losses,
  });
  return { yaml, version: version as TrackerScoreVersion, layout: "flat", losses };

  function finish(doc: Record<string, unknown>, layout: TrackerLayout): TrackerScore {
    const text = scoreText(doc, header, ["sections.*", "tracks.*"]);
    checkScore(doc, text, options.validate ?? true);
    return { yaml: text, version: String(doc.sidwave) as TrackerScoreVersion, layout, losses };
  }
}

/**
 * The metre `[beats per bar, text]` of a timeline for the song, or undefined when the voices do not share one order
 * structure, when a pattern length is not a whole number of bars of one metre, or when an entry is not a multiple of
 * `gridLength` rows (a frame grid restarts at every timeline entry).
 */
function alignedMetre(song: TrackerSong, rowsOf: (entry: TrackerOrderEntry) => number, gridLength: number): [number, string] | undefined {
  const [first, ...others] = song.voices;
  for (const voice of others) {
    if (voice.order.length !== first!.order.length || voice.loopTo !== first!.loopTo) return undefined;
    if (voice.tempo && !sameTempo(voice.tempo, song.tempo)) return undefined;
    if (voice.order.some((e, i) => e.repeat !== first!.order[i]!.repeat || rowsOf(e) !== rowsOf(first!.order[i]!))) return undefined;
  }
  if (first!.tempo && !sameTempo(first!.tempo, song.tempo)) return undefined;
  const rows = first!.order.map(rowsOf);
  if (rows.some((n) => n % gridLength !== 0)) return undefined;
  return METRES.find(([beats]) => rows.every((n) => whole((n * song.tempo.rowBeats) / beats)));
}

/** A voice definition with the patterns of `order` under their own names; the most common instrument and level are the voice defaults. */
function voiceDef(
  voice: TrackerVoice, i: number, order: TrackerOrderEntry[], patterns: Record<string, TrackerRow[]>, rowBeats: number,
  writeSet: ReturnType<typeof setWriter>,
): Record<string, unknown> {
  const used = [...new Set(order.map((e) => e.pattern))];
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

/** Rejects a song whose order lists name missing patterns or have no entries, a bad repeat or a loop point past the end. */
function checkSong(song: TrackerSong): void {
  if (!song.voices.length) throw new GridScoreError("the tracker song has no voices");
  if (!(song.tempo.rowBeats > 0) || !song.tempo.framesPerRow.length || song.tempo.framesPerRow.some((f) => !Number.isInteger(f) || f < 1 || f > 255)) {
    throw new GridScoreError("the tracker tempo needs 1 to 255 frames per row and a row length above 0 beats");
  }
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
        out.push(row.kind === "note" && entry.transpose ? { ...row, pitch: row.pitch! + entry.transpose } : row);
      }
    }
  }
  return out;
}
