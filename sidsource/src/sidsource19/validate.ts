// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDSource Player Exception.

import {
  checkExactVibrato, checkPauseGrid, checkPulseEnd, isRestToken, isTieToken, mergeNoteVibrato, namedTableEnds,
  sectionBarBeats, SidSourceValidationError, type ParsedSidSource, type ResolvedTable,
  type SidSourceGrooveNote, type SidSourceTableKind, type SidSourceTempoGrid, type SidSourceVoice,
} from "../sidsource.js";
import { entryFrame, makeTimelineClock, timelinePatternPasses, type TimelineClock } from "../sidSourceForm.js";
import { songDoc } from "../sidSourceSongs.js";
import { frameGridClock, gridCall, trackGridClock } from "../sidsource16/clock.js";
import { trackDoc } from "../sidsource16/tracks.js";
import { playerCallRate } from "../sidSourceCompiler.js";
import type { SidSourceFinding } from "../sidSourceLint.js";

type CheckTimes = (owner: object | undefined, speed: number) => void;
type TableLookup = (kind: SidSourceTableKind, name: string) => ResolvedTable | undefined;

interface GridSpan {
  grid: SidSourceTempoGrid;
  start: number;
  end: number;
}

/** Count pitch pauses strictly after the attack and before the next entry. */
function pitchPauses(spans: GridSpan[], start: number, end: number, speed: number): number {
  let count = 0;
  for (const span of spans) {
    const pause = span.grid.rowPause?.pitch;
    if (pause === undefined || span.end <= start || span.start >= end) continue;
    const lengths = span.grid.frames.map((n) => Math.round(n * speed));
    const cycle = lengths.reduce((sum, length) => sum + length, 0);
    const until = Math.min(end, span.end) - span.start - 1;
    const since = Math.max(0, start + 1 - span.start);
    let row = 0;
    for (const length of lengths) {
      if (length > pause && length > 1) {
        const offset = row + (pause === 0 ? 0 : length - pause);
        const first = Math.max(0, Math.ceil((since - offset) / cycle));
        const last = Math.floor((until - offset) / cycle);
        count += Math.max(0, last - first + 1);
      }
      row += length;
    }
  }
  return count;
}

interface Entry {
  frame: number;
  end: number;
  path: string;
  rest: boolean;
  tie: boolean;
  note?: Partial<SidSourceGrooveNote>;
  inst?: string;
  fxVibrato?: Record<string, number>;
  grid?: SidSourceTempoGrid;
}

/** The instruments of the voices that follow `id`, also through other copies: they play the same rows. The compiler refuses a circle. */
function followingInstruments(doc: ParsedSidSource, id: number, seen: readonly number[] = []): string[] {
  return doc.voices.flatMap((voice) => {
    const copy = voice.follow ?? voice.echo ?? voice.unison;
    if (copy?.voice !== id || seen.includes(voice.id)) return [];
    return [...(voice.follow?.instrument ? [voice.follow.instrument] : []), ...followingInstruments(doc, voice.id, [...seen, voice.id])];
  });
}

function* voiceEntries(doc: ParsedSidSource, voice: SidSourceVoice, voicePath: string, clock: TimelineClock,
  gridOf: (section: TimelineClock["sections"][number]["section"]) => SidSourceTempoGrid | undefined): Iterable<Entry> {
  const patterns = voice.patterns ?? {};
  for (const { section, startBeat, endBeat } of clock.sections) {
    const grid = gridOf(section);
    const ref = section.layers[`v${voice.id}`];
    const silence = (beat: number, end: number) => ({
      frame: clock.frameAt(beat), end: clock.frameAt(end), path: voicePath, rest: true, tie: false, grid,
    });
    if (!ref) { yield silence(startBeat, endBeat); continue; }
    for (const pass of timelinePatternPasses(ref, patterns, startBeat, endBeat, sectionBarBeats(section, doc.song.meter), voicePath)) {
      const limit = Math.min(endBeat, pass.beat + pass.length);
      if (!pass.pattern) { yield silence(pass.beat, limit); continue; }
      const pattern = patterns[pass.pattern]!;
      const path = `${voicePath}.patterns.${pass.pattern}`;
      const fxVibrato = pattern.fx?.vibrato as Record<string, number> | undefined;
      if (!("groove" in pattern)) {
        yield { ...silence(pass.beat, limit), path, rest: false, inst: voice.instrument, fxVibrato };
        continue;
      }
      let offset = 0;
      for (const [index, raw] of pattern.groove.entries()) {
        const beat = pass.beat + offset;
        if (beat >= limit - 1e-9) break;
        const note = typeof raw === "object" ? raw as Partial<SidSourceGrooveNote> : undefined;
        const spelling = typeof raw === "string" ? raw.trim() : note?.note ?? "";
        const inst = note?.inst ?? (spelling.endsWith("@arp") ? undefined : spelling.split("@")[1]) ?? voice.instrument;
        offset += note?.len ?? pattern.length ?? 1;
        yield { frame: entryFrame(clock, beat, raw), end: clock.frameAt(Math.min(pass.beat + offset, limit), true),
          path: `${path}.groove[${index}]`, rest: isRestToken(spelling), tie: isTieToken(spelling), note, inst, fxVibrato, grid };
      }
    }
  }
}

function validateVoice(source: ParsedSidSource, voice: SidSourceVoice, path: string, clock: TimelineClock,
  gridOf: (section: TimelineClock["sections"][number]["section"]) => SidSourceTempoGrid | undefined,
  spans: GridSpan[], chip: number, lookup: TableLookup | undefined, checkTimes: CheckTimes, find: (finding: SidSourceFinding) => void): void {
  let previous: Entry | undefined;
  let attack: Entry | undefined;
  let attackInstrument: Record<string, any> | undefined;
  let pulseContinuesAcrossRelease = false;
  let hasPulseTable = false;
  const { speed, instruments } = source;
  const sid = source.sids[chip]!;
  const followers = followingInstruments(source, voice.id);
  const checkGlide = (end: number) => {
    if (!attack) return;
    const note = attack.note;
    const duration = note?.bend?.frames ?? (note?.slide_from && typeof note.portamento === "number" ? note.portamento : undefined);
    if (duration === undefined) return;
    const pauses = pitchPauses(spans, attack.frame, end, speed);
    if (pauses && Math.round(duration * speed) >= end - attack.frame - pauses) {
      throw new SidSourceValidationError(attack.path, "bend or slide_from must reach its target during the note; lengthen the note or shorten the movement");
    }
  };
  for (const current of voiceEntries(source, voice, path, clock, gridOf)) {
    const note = current.note;
    const lateRest = current.rest && note?.late !== undefined;
    const previousLateRest = previous?.rest && previous.note?.late !== undefined;
    if (previous && (lateRest || previousLateRest) && current.frame <= previous.frame) {
      const restPath = lateRest ? current.path : previous.path;
      throw new SidSourceValidationError(restPath + ".late", "late moves an entry to or past the start of its neighbour; reduce the offset");
    }
    if (!current.tie) {
      checkGlide(previous && current.frame !== previous.end && !lateRest && !previousLateRest &&
        !(note?.late || note?.late_beats !== undefined) ? previous.end : current.frame);
    }
    const inst = current.inst ? instruments[current.inst] : undefined;
    const attackEntry = !current.rest && !current.tie;
    const legato = attackEntry && attack !== undefined && Boolean(note?.legato ?? inst?.legato);
    if (attackEntry) {
      const instrumentPath = current.inst ? `$.instruments.${current.inst}` : current.path;
      const pausing = legato ? [] : [[instrumentPath, inst] as const, ...followers.map((name) => [`$.instruments.${name}`, instruments[name]] as const)];
      for (const [path, { row_pause } = {}] of pausing) {
        if (row_pause) checkPauseGrid(row_pause.pulsetable, current.grid?.frames.map((n) => Math.round(n * speed)), path + ".row_pause.pulsetable", "pulsetable");
      }
      if (!legato && namedTableEnds(inst?.tables_end).includes("filtertable") && sid.filter?.owner !== undefined) {
        throw new SidSourceValidationError(instrumentPath + ".tables_end.filtertable", "the filter owner already stops its table at the release; remove this field");
      }
      if (!legato && inst?.pulsetable === "continue" && hasPulseTable && !pulseContinuesAcrossRelease &&
          (attackInstrument?.tables_end?.pulsetable ?? "release") === "release") {
        find({ code: "PULSE-CONTINUE", first: current.path, count: 1, message: "The previous pulse table stands still from the release. Use tables_end: next_attack to keep it moving" });
      }
      const base = inst?.vibrato ?? current.fxVibrato;
      checkTimes(base, speed);
      if (note?.vibrato) {
        checkTimes(note.vibrato, speed);
        const vibrato = mergeNoteVibrato(base, note.vibrato);
        if (vibrato.period !== undefined || vibrato.rise !== undefined) checkExactVibrato(vibrato, current.path + ".vibrato", true);
      }
      if ((note?.bend?.beats !== undefined || note?.portamento_beats !== undefined) && current.grid?.rowPause) {
        throw new SidSourceValidationError(current.path + ".bend.beats", "bend.beats cannot be used with tempo.row_pause; use bend.frames");
      }
      attack = current;
      if (!legato) {
        attackInstrument = inst;
        const pulse = inst?.pulsetable;
        if (pulse !== "continue") {
          hasPulseTable = pulse !== undefined;
          pulseContinuesAcrossRelease = (pulse?.use ? lookup?.("pulsetable", pulse.use)?.reset : pulse?.reset) === false;
        }
      }
    }
    const filterTable = inst?.filtertable;
    const filterTarget = filterTable?.use ? lookup?.("filtertable", filterTable.use) : filterTable;
    if (attackEntry && !legato) checkTimes(filterTarget?.steps, speed);
    const set = note?.set;
    if (set) {
      if (set.pulsePause && attackEntry && !legato) {
        throw new SidSourceValidationError(current.path + ".set.pulsetable", "a table that starts has nothing to hold; pause it on a tie or a legato note after a sounding note");
      }
      if (set.vibrato) checkTimes(set.vibrato, speed);
      if (set.pulsetable) {
        hasPulseTable = true;
        pulseContinuesAcrossRelease = lookup?.("pulsetable", set.pulsetable.use)?.reset === false;
        checkPulseEnd(attackInstrument?.tables_end?.pulsetable, !pulseContinuesAcrossRelease, false, current.path + ".set.pulsetable");
      }
      const hasFilter = ["cutoff", "resonance", "type", "route", "voice3_off", "filtertable"].some((field) => field in set);
      if (hasFilter && (source.globalTable || sid.globalTable)) {
        throw new SidSourceValidationError(current.path + ".set", "filter changes cannot be combined with global_table on this SID; remove the filter change or the global table");
      }
      if (set.volume !== undefined && !source.samples?.oscillator &&
          (source.samples?.triggers.some((trigger) => trigger.chip === chip) || source.digiVoices?.some((digi) => digi.chip === chip))) {
        throw new SidSourceValidationError(current.path + ".set.volume", "cannot change volume on a digi SID; move the volume change or the samples to another SID");
      }
      if (hasFilter && attackEntry && !legato && filterTarget) {
        const step = filterTarget.steps[filterTable.step ?? 0];
        if (step && filterTarget.delay === undefined && ((!step.add && set.cutoff !== undefined) ||
            (step.resonance !== undefined && set.resonance !== undefined) || (step.type !== undefined && set.type !== undefined) ||
            (step.route !== undefined && set.route !== undefined) || (step.voice3Off !== undefined && set.voice3_off !== undefined))) {
          find({ code: "SET-FILTER-STEP", first: current.path + ".set", count: 1, message: "The first filter table step replaces a value of set in the same call" });
        }
      }
    }
    if (current.rest) attack = undefined;
    previous = current;
  }
  if (previous) checkGlide(previous.end);
}

export function validateScore19(doc: ParsedSidSource, checkGrid: (grid: SidSourceTempoGrid, speed: number) => void, checkTimes: CheckTimes, lookup?: TableLookup): void {
  const findings = new Map<string, SidSourceFinding>();
  const find = (finding: SidSourceFinding) => { findings.set(`${finding.code}:${finding.first}`, finding); };
  for (const [name, inst] of Object.entries(doc.instruments)) {
    for (const kind of namedTableEnds(inst.tables_end)) if (inst[kind] === undefined && !(kind === "pulsetable" && inst.pulseAlternate)) {
      find({ code: "TABLE-END-UNUSED", first: `$.instruments.${name}.tables_end.${kind}`, count: 1, message: `The instrument has no ${kind} to end` });
    }
  }
  for (const song of doc.songs?.map((_, i) => songDoc(doc, i)) ?? [doc]) {
    const grids = new Set([song.tempoGrid, ...song.timeline.map((section) => section.tempoGrid),
      ...Object.values(song.tracks ?? {}).map((track) => track.tempoGrid)]);
    for (const grid of grids) if (grid) checkGrid(grid, song.speed);
    if (!doc.features19) continue;
    const fps = playerCallRate(song);
    const gridOf = (section: TimelineClock["sections"][number]["section"]) => section.tempoGrid ??
      (section.tempo === undefined ? song.tempoGrid : undefined);
    const clock = song.tracks ? undefined : frameGridClock(song, makeTimelineClock(song, fps), fps);
    const spans = clock?.sections.flatMap(({ section, startBeat, endBeat }) => {
      const grid = gridOf(section);
      return grid ? [{ grid, start: clock.frameAt(startBeat), end: clock.frameAt(endBeat) }] : [];
    }) ?? [];
    for (const [index, voice] of song.voices.entries()) {
      const path = `$.voices[${index}]`;
      const chip = Math.floor(song.voiceSlots.get(voice.id)! / 3);
      if (clock) validateVoice(song, voice, path, clock, gridOf, spans, chip, lookup, checkTimes, find);
      else {
        const track = song.tracks?.[`v${voice.id}`];
        if (!track) continue;
        const view = trackDoc(song, track, voice, voice.id);
        const base = makeTimelineClock(view, fps);
        const grid = track.tempoGrid;
        const placed = grid ? trackGridClock(base, grid, song.speed, fps, view.loopTo) : base;
        const restart = grid && view.loopTo ? gridCall(grid, base.sections[view.loopTo]!.startBeat, song.speed) : 0;
        const trackSpans = grid ? [{ grid, start: 0, end: restart || placed.totalFrames },
          ...(restart ? [{ grid, start: restart, end: placed.totalFrames }] : [])] : [];
        validateVoice(view, voice, path, placed, () => grid, trackSpans, chip, lookup, checkTimes, find);
      }
    }
  }
  if (findings.size) doc.findings19 = [...findings.values()];
}
