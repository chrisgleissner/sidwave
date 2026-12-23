// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// Import of SID Factory II songs of the drivers 12 to 16. The drivers share the order lists, the sequences and the rules
// for effects; the modules of the drivers describe the tables. Instruments go through the shared instrument model and the
// song structure through the tracker structure builder.

import { maxSidwaveMidi, sidwaveFrameRate } from "../../sidwaveCompiler.js";
import { registerOfMidi, slideTarget } from "../gridScore.js";
import { LossCode, loss, type TypedLoss } from "../loss.js";
import type { FilterStep, InstrumentProgram, NoteChange, ProgramLoss, ProgramVibrato } from "../program/model.js";
import { Sf2Error, cell, readOrderList, readSequence, requireColumns, sf2FrequencyTable, songCount, type Sf2Event, type Sf2Song } from "../sf2.js";
import type { Sf2ImportOptions, Sf2ImportReport, Sf2ImportResult } from "../sf2Import.js";
import { trackerSongToScore, type TrackerOrderEntry, type TrackerRow, type TrackerVoice } from "../trackerScore.js";
import { requiredTable, tableRow, type Sf2Command, type Sf2DriverDescription, type Sf2InstrumentUse, type Sf2PitchEffect } from "./model.js";
import { ROWS_PER_BEAT, readRowClock } from "./rowClock.js";

/** Value of the driver's frame counter in the first frame of a note on the first row of the song. */
const FIRST_NOTE_FRAME = 4;
const SEMITONE_STEP = 2 ** (1 / 12) - 1;
/** Vibratos below this depth in semitones are not written. */
const LEAST_VIBRATO = 0.015;

/** Parts that a second attempt leaves out when SIDWave does not accept the score with them. */
interface ScoreBudget { phases: boolean; pulse: boolean; filter: boolean; restart: boolean }
const FULL: ScoreBudget = { phases: true, pulse: true, filter: true, restart: true };

interface UsedInstrument { name: string; number: number; use: Sf2InstrumentUse; notes: number; keepsPulse: number; low: number; high: number; jumpTarget?: boolean }
/** One order list entry of a track before the patterns are named. */
interface PlayedEntry { sequence: number; transposition: number; rows: TrackerRow[]; folds: boolean }
/** A slide command of the sounding note: the row that starts it and, once it ended, the row that stops it. */
interface RunningSlide { row: TrackerRow; instrument?: UsedInstrument; add: number; pitch: number; from: number; to?: number; stop?: TrackerRow }

const unset = (value: number): boolean => value === 0x80 || value === 0x90;
const isNote = (event: Sf2Event): boolean => event.note >= 1 && event.note <= 0x6f;

/** The vibrato of an effect on `pitch` as SIDWave depth and rate; undefined when it is too shallow to be heard. */
export function vibratoOf(effect: Sf2PitchEffect | undefined, pitch: number, mode: "PAL" | "NTSC", maxMidi: number): Extract<ProgramVibrato, { kind: "semitone" }> | undefined {
  if (effect?.kind !== "vibrato") return undefined;
  const perFrame = effect.units === undefined ? SEMITONE_STEP / 2 ** effect.shift! : effect.units / registerOfMidi(pitch, mode);
  const depth = 12 * Math.log2(1 + (effect.period / 2) * perFrame);
  if (depth < LEAST_VIBRATO) return undefined;
  const round = (value: number) => Math.round(value * 100) / 100;
  // The top of the swing has to stay below the highest frequency of the SID.
  const room = Math.max(0.03, maxMidi - pitch + 0.5);
  return { kind: "semitone", depth: round(Math.max(0.03, Math.min(6, room, depth))), rateHz: round(Math.max(0.2, Math.min(12, sidwaveFrameRate(mode) / (2 * effect.period)))), delayCalls: 0 };
}

/**
 * True when the period of the vibrato is not a whole number of player steps. The player moves the phase by a whole number
 * of 1/256 per frame, so such a vibrato slowly runs out of phase with the driver.
 */
function drifts(vibrato: { rateHz: number }, period: number, mode: "PAL" | "NTSC"): boolean {
  return Math.round((256 * vibrato.rateHz) / sidwaveFrameRate(mode)) * 2 * period !== 256;
}

/** Imports song 1 of a driver 12 to 16 file. */
export function importDriverSong(song: Sf2Song, driver: Sf2DriverDescription, options: Sf2ImportOptions): Sf2ImportResult {
  requireColumns(song, driver.columns, `driver ${driver.name}`);
  if (song.music.tracks !== 3) throw new Sf2Error(`the song has ${song.music.tracks} tracks; driver ${driver.name} has three`);
  const songNumber = options.song ?? 1;
  if (!Number.isInteger(songNumber) || songNumber < 1) throw new RangeError("song must be a positive integer");
  const fileSongs = songCount(song);
  if (songNumber > 1) throw new RangeError(fileSongs > 1 ? `song ${songNumber} cannot be selected: the file has ${fileSongs} songs and only the one that was current when it was saved can be imported (as song 1)` : `song ${songNumber} does not exist; the file has 1`);

  const reduced: TypedLoss[] = [];
  const budget = { ...FULL };
  for (;;) {
    try {
      const result = convert(song, driver, options, budget, fileSongs);
      result.report.losses.unshift(...reduced);
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (/wavetable data exceeds|more than \d+ distinct voice/.test(message) && budget.phases && driver.framePeriod) {
        budget.phases = false;
        reduced.push(loss(LossCode.WAVETABLE_APPROXIMATED, "approx", "The arpeggios start at the same point in every note: with their exact starts the song needs more wavetable steps or instruments than SIDWave allows in one score."));
      } else if (/pulsetable data exceeds/.test(message) && budget.pulse) {
        budget.pulse = false;
        reduced.push(loss(LossCode.PULSE_APPROXIMATED, "lost", "Pulse programs are not imported (only the initial pulse width): their steps exceed the pulse steps SIDWave allows in one score."));
      } else if (/filtertable data exceeds/.test(message) && budget.filter) {
        budget.filter = false;
        reduced.push(loss(LossCode.FILTER_DROPPED, "lost", "Filter programs are not imported: their steps exceed the filter steps SIDWave allows in one score."));
      } else if (/hard restart/.test(message) && budget.restart) {
        budget.restart = false;
        reduced.push(loss(LossCode.HARD_RESTART_APPROXIMATED, "approx", "The rows are too short for the hard restart in SIDWave; every instrument is imported with a restart of zero frames."));
      } else throw error;
    }
  }
}

function convert(song: Sf2Song, driver: Sf2DriverDescription, options: Sf2ImportOptions, budget: ScoreBudget, fileSongs: number): Sf2ImportResult {
  const mode = options.mode ?? "PAL";
  const maxMidi = maxSidwaveMidi(mode);
  const maxRows = options.maxRows ?? 100_000;
  const losses: Array<string | TypedLoss> = [];
  if (fileSongs > 1) losses.push(loss(LossCode.SONGS_DROPPED, "lost", `The file holds ${fileSongs} songs; only the one that was current when it was saved is imported. The other ${fileSongs - 1} are not imported (select each in SID Factory II and save, then import).`, { count: fileSongs - 1 }));

  const init = driver.tables.init === undefined ? undefined : tableRow(song, driver.tables.init, 0);
  const clock = readRowClock(song, requiredTable(song, driver.tables.tempo), init?.[0] ?? 0);
  if (clock.mismatches) losses.push(loss(LossCode.TEMPO_SIMPLIFIED, "approx", `The tempo table has ${clock.values.length} values; the frame grid keeps at most 16, and ${clock.mismatches} of the ${clock.values.length} values differ from the grid of ${clock.tempo.framesPerRow.join(", ")}.`, { count: clock.mismatches }));

  const instrumentRows = requiredTable(song, 1).rows;
  const used = new Map<string, UsedInstrument>();
  const useOf = (number: number, use: Sf2InstrumentUse): UsedInstrument => {
    if (number >= instrumentRows) throw new Sf2Error(`instrument ${number} is above the number of instruments (${instrumentRows})`);
    const key = JSON.stringify([number, use.slide ?? 0, use.waveRow ?? -1, use.phase ?? 0]);
    let entry = used.get(key);
    if (!entry) {
      const suffix = `${use.slide ? `_s${use.slide < 0 ? "d" : "u"}${Math.abs(use.slide)}` : ""}${use.waveRow === undefined ? "" : `_w${use.waveRow}`}${use.phase ? `_p${use.phase}` : ""}`;
      entry = { name: `i${String(number).padStart(2, "0")}${suffix}`, number, use, notes: 0, keepsPulse: 0, low: 127, high: 0 };
      used.set(key, entry);
    }
    return entry;
  };

  const patterns: Record<string, TrackerRow[]> = {};
  const patternNames = new Map<string, string>();
  const versionsOf = new Map<number, number>();
  const voices: TrackerVoice[] = [];
  const voiceReports: Sf2ImportReport["voices"] = [];
  const loops: Sf2ImportReport["loop"] = [];
  let totalTicks = 0, reopened = 0, releaseCommands = 0, ended = 0, droppedSlides = 0, divingTies = 0, driftingVibratos = 0;
  /** Notes with a filter program by track. */
  const filterNotes = [0, 0, 0];

  for (let track = 0; track < song.music.tracks; track++) {
    const list = readOrderList(song, track);
    const order: TrackerOrderEntry[] = [];
    const played: PlayedEntry[] = [];
    const entryStart: number[] = [];
    let ticks = 0, frame = 0, notes = 0, shifted = 0, legatoNotes = 0;
    let sounding = false, lastPitch = -1;
    /** The instrument that the next note takes, whether it was named since the last attack, and the instrument that plays. */
    let next = 0, named = false, playing = 0;
    let effect: Sf2PitchEffect | undefined;
    let slides: RunningSlide[] = [];
    /** The instrument that the last attack used. */
    let sounded: UsedInstrument | undefined;
    /**
     * A tied note of a new pitch ends the slides of the sounding note, and the driver plays its exact pitch. A free slide of
     * SIDWave keeps its offset through a legato note, so the slide is written in a form that ends at a pitch: as a glide to
     * the tied note when it leads there, else as a bend to the nearest semitone. A bend needs an instrument whose wave
     * program sets no pitch; without one the slide is left out.
     */
    const settleSlides = (pitch: number): boolean => {
      if (slides.length === 0) return false;
      const single = slides.length === 1 ? slides[0]! : undefined;
      let glided = false;
      if (slides[0]!.instrument) {
        const { instrument, row } = slides[0]!, plain = useOf(instrument!.number, { ...instrument!.use, slide: 0 });
        instrument!.notes--; plain.notes++;
        if (instrument!.keepsPulse) { instrument!.keepsPulse--; plain.keepsPulse++; }
        plain.low = Math.min(plain.low, slides[0]!.pitch); plain.high = Math.max(plain.high, slides[0]!.pitch);
        row.inst = plain.name;
      }
      for (const slide of slides) for (const row of [slide.row, slide.stop]) if (row?.set) {
        delete row.set.slide;
        if (Object.keys(row.set).length === 1) delete row.set;
      }
      if (single) {
        const { row, add, from } = single;
        const frames = Math.min(255, (single.to ?? frame) - from), start = registerOfMidi(single.pitch, mode), target = registerOfMidi(pitch, mode);
        const reached = start + add * frames;
        if (!single.instrument && frames > 0 && add * (target - start) > 0 && reached > 0 && Math.abs(12 * Math.log2(reached / target)) <= 1) {
          Object.assign(row, { kind: "note", pitch, level: 15, legato: true, portamento: Math.max(1, Math.min(frames, Math.ceil((target - start) / add))) });
          glided = true;
        } else {
          const nearest = slideTarget(single.pitch, add, frames, mode, maxMidi);
          const pitched = driver.instrument(song, playing, {}).program.wave?.steps.some((step) => "pitch" in step) ?? false;
          if (nearest !== undefined && frames > 1 && !pitched) {
            const needed = Math.ceil((registerOfMidi(nearest, mode) - start) / add);
            Object.assign(row, single.instrument ? {} : { kind: "note", pitch: single.pitch, level: 15, legato: true, inst: sounded!.name }, { bend: { to: nearest - single.pitch, frames: Math.max(1, Math.min(frames - 1, needed)) } });
          } else droppedSlides++;
        }
      } else droppedSlides += slides.length;
      slides = [];
      return glided;
    };
    const slideOf = (): number => (effect?.kind === "slide" ? effect.add : 0) + (driver.ownSlide?.(song, playing) ?? 0);

    for (const entry of list.entries) {
      entryStart.push(order.length);
      if (entry.sequence >= song.music.sequenceCount) throw new Sf2Error(`track ${track + 1}: sequence ${entry.sequence} is above the number of sequences (${song.music.sequenceCount})`);
      const events = readSequence(song, entry.sequence);
      if (events.length === 0) continue;
      ticks += events.length;
      if (ticks > maxRows) throw new Sf2Error(`the song has more than ${maxRows} ticks in track ${track + 1}`);

      // Pitches of a pattern are relative to the transposition of its entry, unless the entry holds notes that cannot be
      // written at their pitch or that ignore the transposition.
      let folds = false;
      const rows: TrackerRow[] = events.map(() => ({ kind: "rest" }));
      const attack = (tick: number, pitch: number, command: Sf2Command | undefined): void => {
        playing = next;
        effect = command?.effect;
        const period = budget.phases ? driver.framePeriod?.(song, playing) ?? 1 : 1;
        const phase = period > 1 ? (FIRST_NOTE_FRAME + frame) % period : 0;
        const instrument = useOf(playing, {
          ...(effect?.kind === "slide" && effect.add ? { slide: effect.add } : {}),
          ...(command?.waveRow === undefined ? {} : { waveRow: command.waveRow }), ...(phase ? { phase } : {}),
        });
        instrument.notes++;
        sounded = instrument;
        if (driver.keepsPulse && !named) instrument.keepsPulse++;
        instrument.low = Math.min(instrument.low, pitch); instrument.high = Math.max(instrument.high, pitch);
        named = false;
        const vibrato = vibratoOf(effect, pitch, mode, maxMidi);
        if (vibrato && effect?.kind === "vibrato" && drifts(vibrato, effect.period, mode)) driftingVibratos++;
        rows[tick] = { kind: "note", pitch, level: 15, inst: instrument.name, ...(vibrato ? { vibrato: { depth: vibrato.depth, rate: vibrato.rateHz } } : {}) };
        slides = effect?.kind === "slide" && effect.add ? [{ row: rows[tick]!, instrument, add: effect.add, pitch, from: frame }] : [];
        if (driver.instrument(song, playing, {}).program.filter) filterNotes[track]!++;
        sounding = true; lastPitch = pitch; notes++;
      };
      /** Applies a command to the sounding note and returns what changes; `pitch` is the pitch after the row. */
      const change = (command: Sf2Command | undefined, pitch: number): NoteChange | undefined => {
        const slideBefore = slideOf(), vibratoBefore = effect?.kind === "vibrato";
        if (pitch !== lastPitch) effect = undefined;
        if (command?.effect) effect = command.effect;
        const slide = slideOf(), vibrato = vibratoOf(effect, pitch, mode, maxMidi);
        const out: NoteChange = { call: 0 };
        if (slide !== slideBefore) out.slide = slide ? { kind: "register", add: slide, wrap: true } : false;
        if (vibrato) {
          if (command?.effect) out.vibrato = vibrato;
          if (command?.effect?.kind === "vibrato" && drifts(vibrato, command.effect.period, mode)) driftingVibratos++;
        } else if (vibratoBefore) out.vibrato = false;
        // The wave program of a note starts after its first step, which holds the pitch of the note before.
        if (command?.waveRow !== undefined) {
          const target = useOf(playing, { waveRow: command.waveRow });
          target.jumpTarget = true;
          target.low = Math.min(target.low, pitch); target.high = Math.max(target.high, pitch);
          out.table = { kind: "wave", table: target.name, step: 1 };
        }
        return Object.keys(out).length > 1 ? out : undefined;
      };

      /** Records the slide that a command starts on a held row, and the end of the one before it. */
      const startSlide = (row: TrackerRow, command: Sf2Command | undefined, pitch: number): void => {
        if (!command?.effect) return;
        const running = slides[slides.length - 1];
        if (running && running.to === undefined) { running.to = frame; running.stop = row; }
        if (command.effect.kind === "slide" && command.effect.add) slides.push({ row, add: command.effect.add, pitch, from: frame });
      };
      events.forEach((event, tick) => {
        if (!unset(event.instrument)) { next = event.instrument & 0x1f; named = true; }
        const command = event.command === 0x80 ? undefined : driver.command?.(song, event.command);
        if (isNote(event)) {
          const instrument = event.tied && sounding ? playing : next;
          const original = 12 + event.note + (driver.untransposed?.(song, instrument) ? 0 : entry.transposition);
          let pitch = original;
          while (pitch < 12) pitch += 12;
          while (pitch > maxMidi) pitch -= 12;
          if (pitch !== original) { shifted++; folds = true; }
          if (event.tied && sounding) {
            // The slide that ends here is settled first; when it became a glide to this pitch, the note only holds.
            const ownSlide = driver.ownSlide?.(song, playing) ?? 0;
            const moves = pitch !== lastPitch;
            if (moves && ownSlide) divingTies++;
            const slid = moves && !ownSlide && slides.length > 0;
            const glided = slid && settleSlides(pitch);
            if (slid && effect?.kind === "slide") effect = undefined;
            const set = change(command, pitch);
            startSlide(rows[tick]!, command, pitch);
            if (!moves || glided) Object.assign(rows[tick]!, { kind: "tie", ...(set ? { set } : {}) });
            else {
              Object.assign(rows[tick]!, { kind: "note", pitch, level: 15, legato: true, ...(set ? { set } : {}) });
              notes++; legatoNotes++;
            }
            lastPitch = pitch;
          } else attack(tick, pitch, command);
        } else if (event.note === 0) {
          sounding = false;
          if (command) releaseCommands++;
        } else if (sounding) {
          const set = change(command, lastPitch);
          startSlide(rows[tick]!, command, lastPitch);
          Object.assign(rows[tick]!, { kind: "tie", ...(set ? { set } : {}) });
        } else if (lastPitch >= 0) {
          // The driver opens the gate again without a new note. SIDWave needs a note for that.
          const wasNamed = named, following = next;
          next = playing;
          attack(tick, lastPitch, command);
          next = following; named = wasNamed;
          reopened++;
        }
        frame += clock.framesOfRow(ticks - events.length + tick);
      });

      order.push({ pattern: "", transpose: 0, repeat: 1 });
      played.push({ sequence: entry.sequence, transposition: entry.transposition, rows, folds });
    }
    // The patterns are named after the whole track is read, because a tied note changes how the slide before it is written.
    played.forEach(({ sequence, transposition, rows, folds }, k) => {
      const transpose = folds ? 0 : transposition;
      for (const row of rows) if (row.pitch !== undefined) row.pitch -= transpose;
      const key = `${sequence}|${folds}|${JSON.stringify(rows)}`;
      let name = patternNames.get(key);
      if (name === undefined) {
        const version = versionsOf.get(sequence) ?? 0;
        versionsOf.set(sequence, version + 1);
        name = `${sequence.toString(16).padStart(2, "0")}${version ? `_${version}` : ""}`;
        patternNames.set(key, name);
        patterns[name] = rows;
      }
      order[k] = { pattern: name, transpose, repeat: 1 };
    });
    if (order.length === 0) {
      patterns.rest ??= Array.from({ length: ROWS_PER_BEAT }, () => ({ kind: "rest" as const }));
      order.push({ pattern: "rest", transpose: 0, repeat: 1 });
    }
    if (list.loop < 0) ended++; else loops.push({ voice: track + 1, entry: list.loop });
    const target = list.loop >= 0 && list.loop < entryStart.length ? entryStart[list.loop]! : 0;
    voices.push({ name: `Track ${track + 1}`, order, loopTo: Math.min(target, order.length - 1) });
    voiceReports.push({ id: track + 1, sequences: list.entries.length, notes, octaveShifted: shifted, legato: legatoNotes });
    totalTicks = Math.max(totalTicks, ticks);
  }
  if (totalTicks === 0) throw new Sf2Error("the song has no events");
  const shiftedTotal = voiceReports.reduce((sum, voice) => sum + voice.octaveShifted, 0);
  if (shiftedTotal) losses.push(loss(LossCode.PITCH_OCTAVE, "approx", `${shiftedTotal} notes are outside the SIDWave range and were moved by octaves.`, { count: shiftedTotal }));
  if (reopened) losses.push(loss(LossCode.TIMING_APPROXIMATED, "approx", `${reopened} row(s) open the gate again after a note off; each is imported as a new note of the same pitch.`, { count: reopened }));
  if (releaseCommands) losses.push(loss(LossCode.COMMAND_DROPPED, "lost", `${releaseCommands} command(s) on a note off row are not imported.`, { count: releaseCommands }));
  if (droppedSlides) losses.push(loss(LossCode.SLIDE_DROPPED, "lost", `${droppedSlides} slide(s) that a tied note ends are not imported, because the instrument sets pitches in its wave program or several slides follow each other.`, { count: droppedSlides }));
  if (driftingVibratos) losses.push(loss(LossCode.VIBRATO_APPROXIMATED, "approx", `${driftingVibratos} vibrato(s) have a period that SIDWave rounds, so they slowly run out of phase with the driver.`, { count: driftingVibratos }));
  if (divingTies) losses.push(loss(LossCode.SLIDE_APPROXIMATED, "approx", `${divingTies} tied note(s) on an instrument with a dive start below their pitch: the dive goes on from the note before.`, { count: divingTies }));
  if (ended) losses.push(loss(LossCode.LOOP_RESTART, "approx", `${ended} track(s) stop at the end of their order list; in the score they start again.`, { count: ended }));

  // Instruments that play the same become one.
  const instruments: Record<string, InstrumentProgram> = {};
  const renames = new Map<string, string>();
  const byContent = new Map<string, string>();
  const reports: Sf2ImportReport["instruments"] = [];
  for (const entry of [...used.values()].filter((x) => x.notes > 0 || x.jumpTarget).sort((a, b) => a.number - b.number || a.name.localeCompare(b.name))) {
    const { program, losses: found } = driver.instrument(song, entry.number, entry.use);
    const notes: TypedLoss[] = [...found];
    if (!budget.pulse) delete program.pulse;
    if (!budget.filter) delete program.filter;
    if (!budget.restart) program.hardRestart = "none";
    const clamped = limitPitches(program, entry, maxMidi);
    if (clamped) notes.push(loss(LossCode.WAVETABLE_APPROXIMATED, "approx", `${clamped} wave table pitch(es) would leave the playable range for the notes this song plays on the instrument; they are limited to the range.`, { count: clamped }));
    if (program.pulse && entry.keepsPulse) {
      // SIDWave decides per instrument whether a note restarts the pulse table; the driver decides it per note.
      const restarts = entry.notes - entry.keepsPulse;
      if (entry.keepsPulse > restarts) program.pulse.reset = false;
      notes.push(loss(LossCode.PULSE_APPROXIMATED, "approx", `${entry.keepsPulse} of ${entry.notes} note(s) continue the pulse width of the note before in the driver; in the score every note starts at the pulse width of the instrument${program.pulse.reset ? "" : " and continues the sweep from there"}.`, { count: entry.keepsPulse }));
    }
    if (!usesPulse(program)) { delete program.pulse; program.pulseWidth ||= 0x800; }
    const content = JSON.stringify(program);
    const same = byContent.get(content);
    if (same !== undefined) { renames.set(entry.name, same); continue; }
    byContent.set(content, entry.name);
    instruments[entry.name] = program;
    reports.push({ number: entry.number, sidwave: entry.name, notes: entry.notes, approximations: notes.map((l) => l.message) });
    losses.push(...notes.map((l) => loss(l.code, l.severity, `Instrument ${entry.number}: ${l.message}`, { count: l.count, where: `instrument ${entry.number}` })));
  }
  if (renames.size) for (const rows of Object.values(patterns)) for (const row of rows) {
    if (row.inst) row.inst = renames.get(row.inst) ?? row.inst;
    if (row.set?.table) row.set.table.table = renames.get(row.set.table.table) ?? row.set.table.table;
  }

  const filter = filterOwner(instruments, filterNotes);
  if (Object.values(instruments).some((program) => program.filter)) {
    losses.push(loss(LossCode.FILTER_APPROXIMATED, "approx", `The filter program of the driver runs on through notes without a filter program; in the score ${filter ? "the filter keeps its last value there" : "it ends with its note, and the newest note with a filter program has the filter"}.`));
  }
  const tuning = sf2FrequencyTable(song);
  const { revision, minor } = song.driver;
  const version = `${driver.major}.${String(minor).padStart(2, "0")}`;
  const built = trackerSongToScore({ tempo: clock.tempo, voices, patterns }, {
    title: options.title ?? "Imported SID Factory II song", mode, instruments,
    header: [`Imported from a SID Factory II song file (driver ${driver.major}.${minor}.${revision}) by SIDWave.`, `One pattern row is one sequence row (${ROWS_PER_BEAT} rows per beat); see the import report for what was approximated or not imported.`],
    validate: options.validate !== false,
    extra: { ...chipSettings(init, filter), ...(tuning ? { tuning: { registers: tuning } } : {}) },
  });
  losses.push(...built.losses.map(programLoss));
  return {
    yaml: built.yaml,
    report: {
      format: "sf2", driver: `${version}.${String(revision).padStart(2, "0")}`, song: 1, songs: 1, ticks: totalTicks, rowsPerBeat: ROWS_PER_BEAT, bars: Math.ceil(totalTicks / (4 * ROWS_PER_BEAT)),
      voices: voiceReports, instruments: reports, tempo: { values: clock.values, framesPerTickRange: clock.range, alternating: clock.values.length > 1 && clock.range[0] !== clock.range[1], clamped: 0 },
      loop: loops, commands: {}, losses: uniqueLosses(losses), warnings: [],
    },
  };
}

/** Main volume and static filter of the init table: column 2 is $D418, and a table with four columns also holds $D417 and $D416. */
function chipSettings(init: number[] | undefined, filter: { owner: string; route: number[] } | undefined): Record<string, unknown> {
  if (init && init.length >= 4 && (init[1]! & 0x70 || init[2])) return { player: { soft_start: false }, global_table: { steps: [{ d415: 0, d416: init[3]!, d417: init[2]!, d418: init[1]! }] } };
  const volume = init ? init[1]! & 0x0f : 15;
  if (volume === 15 && !filter) return {};
  return { sids: [{ id: "sid1", address: "$D400", ...(volume === 15 ? {} : { volume }), ...(filter ? { filter } : {}) }] };
}

/**
 * The filter program of the driver runs on through notes without one. SIDWave keeps the filter running for a voice that
 * owns it, so the track owns the filter when it is the only one that starts filter programs and the routing never changes.
 */
function filterOwner(instruments: Record<string, InstrumentProgram>, notes: readonly number[]): { owner: string; route: number[] } | undefined {
  const tracks = notes.flatMap((count, track) => (count ? [track + 1] : []));
  const steps = Object.values(instruments).flatMap((program) => (program.filter?.steps ?? []) as FilterStep[]);
  const routes = new Set(steps.flatMap((step) => (step.route === undefined ? [] : [step.route])));
  if (tracks.length !== 1 || routes.size !== 1) return undefined;
  const route = [1, 2, 3].filter((channel) => [...routes][0]! & (1 << (channel - 1)));
  if (route.length === 0) return undefined;
  for (const step of steps) delete step.route;
  return { owner: `v${tracks[0]!}`, route };
}

/** True when the pulse waveform can be heard in the instrument. */
function usesPulse(program: InstrumentProgram): boolean {
  return program.waveform.includes("pulse") || (program.wave?.steps.some((step) => "waveform" in step && step.waveform?.includes("pulse")) ?? false);
}

/** Limits the pitches of the wave table to the playable range for the notes of the instrument; returns how many changed. */
function limitPitches(program: InstrumentProgram, played: { low: number; high: number }, maxMidi: number): number {
  let changed = 0;
  for (const step of program.wave?.steps ?? []) {
    if ("jump" in step || step.pitch === undefined || step.pitch === "hold" || "reg" in step.pitch) continue;
    const pitch = step.pitch;
    const limited = "abs" in pitch ? { abs: Math.min(maxMidi, pitch.abs) } : { rel: Math.min(Math.max(0, maxMidi - played.high), pitch.rel) };
    if (JSON.stringify(limited) !== JSON.stringify(pitch)) { step.pitch = limited; changed++; }
  }
  return changed;
}

const LOSS_FIELDS: ReadonlyArray<[RegExp, TypedLoss["code"]]> = [
  [/\.tempo$/, LossCode.TEMPO_SIMPLIFIED], [/vibrato/, LossCode.VIBRATO_APPROXIMATED], [/slide/, LossCode.SLIDE_APPROXIMATED],
  [/pulse/, LossCode.PULSE_APPROXIMATED], [/filter/, LossCode.FILTER_APPROXIMATED], [/wave/, LossCode.WAVETABLE_APPROXIMATED],
];
/** A loss of the instrument model or the structure builder as a loss of the report. */
function programLoss(entry: ProgramLoss): TypedLoss {
  const code = LOSS_FIELDS.find(([pattern]) => pattern.test(entry.field))?.[1] ?? LossCode.INSTRUMENT_SIMPLIFIED;
  return loss(code, "approx", `${entry.field}: ${entry.message}`, { where: entry.field });
}

function uniqueLosses(losses: Array<string | TypedLoss>): Array<string | TypedLoss> {
  const seen = new Set<string>();
  return losses.filter((entry) => { const text = String(entry); if (seen.has(text)) return false; seen.add(text); return true; });
}
