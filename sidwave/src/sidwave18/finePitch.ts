// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// Pitches between the semitones. The player looks a note up in a table of 96 semitones and reaches 256 entries, so the
// pitches that a score uses with a cents offset are stored behind the semitones, one run of consecutive semitones per
// offset. An entry of such a run behaves like a semitone: vibrato, slides, glides and relative wavetable steps work on it.

import { SidwaveValidationError } from "../sidwave.js";
import { noteInstruments } from "../sidwave16/player.js";
import type { ArrangedNote, Instrument, StreamEvent } from "../sidwaveCompiler.js";

/** Semitones C0 to B7 of the plain table. */
export const SEMITONES = 96;
/** Entries that remain for pitches with a cents offset. */
export const MAX_FINE_PITCHES = 256 - SEMITONES;
/** NOTEX: a note whose table index is 96 or higher. */
export const NOTEX_OPCODE = 0xf1;
export const NOTEX_CODE = "\nc_notex:\n  jsr fetch\n  jmp note_on\n";

export interface FinePitch { midi: number; cents: number }
type Step = Record<string, any>;

export const roundCents = (cents: number): number => Math.round(cents * 100) / 100;

/** A wavetable step whose pitch follows the played note, with its distance in semitones; undefined for a fixed pitch. */
export function relativeStep(step: Step): number | undefined {
  if (step.reg !== undefined || step.add || step.slide_to !== undefined) return undefined;
  if (step.note === undefined) return 0;
  return /^[+-]/.test(String(step.note)) ? Number(step.note) : undefined;
}

/**
 * Lays out the pitches with a cents offset and writes their table indices into the note commands and wavetable steps.
 * With `modulate` (SIDWave 1.8) a relative wavetable step of a voice with vibrato, slide or glide is marked, so that the
 * player applies them to it. Every run recomputes the indices, so an arrangement can be prepared more than once.
 */
export function assignFinePitches(parts: ReadonlyArray<{ voices: ReadonlyArray<{ notes: ArrangedNote[]; events: StreamEvent[] }> }>,
  instruments: Instrument[], modulate: boolean): FinePitch[] {
  const ranges = new Map<number, { lo: number; hi: number }>();
  const need = (cents: number, midi: number) => {
    if (!cents) return;
    const range = ranges.get(cents);
    if (!range) ranges.set(cents, { lo: midi, hi: midi });
    else { range.lo = Math.min(range.lo, midi); range.hi = Math.max(range.hi, midi); }
  };
  // A step with cents holds the frequency for the note of its instrument. It needs an entry of the table only when the
  // pitch moves: with vibrato, a slide or a glide, or when a slur continues the instrument on another note.
  const gliding = new Set<number>();
  const played = new Map<number, string>();
  const slurred = new Set<number>();
  const allNotes = parts.flatMap(({ voices }) => voices.flatMap(({ notes }) => notes));
  for (const note of allNotes) for (const index of noteInstruments(note)) {
    if (note.portamento || note.portamentoAdd) gliding.add(index);
    const pitch = `${note.midi}:${note.cents ?? 0}`;
    if (played.has(index) && played.get(index) !== pitch) slurred.add(index);
    played.set(index, pitch);
  }
  const modulated = instruments.map((inst, index) => modulate && (gliding.has(index) || inst.vibRate > 0 || !!inst.vibRegQuarter || inst.slideSpeed > 0));
  const follows = (step: Step, index: number) => relativeStep(step) !== undefined && !!step.cents && (modulated[index]! || slurred.has(index));
  for (const note of allNotes) {
    const cents = note.cents ?? 0;
    need(cents, note.midi);
    for (const index of noteInstruments(note)) {
      const inst = instruments[index]!;
      if (cents) for (const offset of [...inst.arp, ...(inst.slideSemis ? [-inst.slideSemis] : [])]) need(cents, note.midi + offset);
      for (const step of inst.wavetable ?? []) {
        const offset = relativeStep(step);
        if (offset === undefined || (step.cents && !follows(step, index))) continue;
        if (step.cents && (step.fineFrom ?? 0) !== cents) {
          throw new SidwaveValidationError("$.voices", `${note.path ?? "a note"}: a slur cannot connect notes with different cents on an instrument whose wavetable also has cents; start the note anew or remove the cents of the table`);
        }
        need(roundCents(cents + (step.cents ?? 0)), note.midi + offset);
      }
    }
  }
  /** Table index of a pitch minus its MIDI note, per cents offset. */
  const shift = new Map<number, number>([[0, -12]]);
  const pitches: FinePitch[] = [];
  for (const [cents, { lo, hi }] of [...ranges].sort((a, b) => a[0] - b[0])) {
    shift.set(cents, SEMITONES + pitches.length - lo);
    for (let midi = lo; midi <= hi; midi += 1) pitches.push({ midi, cents });
  }
  if (pitches.length > MAX_FINE_PITCHES) {
    throw new SidwaveValidationError("$.voices", `the notes with cents need ${pitches.length} pitches (${ranges.size} different cents offsets, each with the semitones from its lowest to its highest note); the player holds ${MAX_FINE_PITCHES}. Use fewer offsets, or tuning: { cents: { E: -50 } } for a scale`);
  }
  for (const { voices } of parts) for (const { events } of voices) for (const event of events) {
    if (event.fine) event.bytes[1] = shift.get(event.fine.cents)! + event.fine.midi;
  }
  instruments.forEach((inst, index) => {
    const moves = modulated[index]!;
    if (!inst.wavetable?.some((step) => follows(step, index) || (moves && !step.cents && step.note !== undefined && relativeStep(step) !== undefined))) return;
    inst.wavetable = inst.wavetable.map((step) => {
      const offset = relativeStep(step);
      if (offset === undefined || (step.cents ? !follows(step, index) : step.note === undefined)) return step;
      const from = step.cents ? step.fineFrom ?? 0 : 0;
      const target = shift.get(step.cents ? roundCents(from + step.cents) : 0);
      // An instrument that no note plays has no pitches; its steps keep the semitone.
      const entry = step.cents ? (target ?? -12) + offset - shift.get(target === undefined ? 0 : from)! : offset;
      const { hz: _hz, ...rest } = step;
      return { ...rest, index: entry, ...(moves ? { modulated: true } : {}) };
    });
  });
  return pitches;
}

/** Wavetable mode 6: a pitch relative to the note that continues into the slide, glide and vibrato code. */
export const MODULATED_STEP = `  cmp #6
  bne vr_wt_fixed
  lda v_note,x
  clc
  adc wt_note,y
  sta tmp
  jmp vr_plain_note
vr_wt_fixed:
  cmp #1
  bne vr_abs_table_note
`;

/** Copies the longer pitch table at init. The loops of the plain table end on a negative index, which 128 entries exceed. */
export function extendPitchTable(code: string, entries: number): string {
  for (const label of ["ini_pal", "ini_ntsc"]) {
    const loop = `  dey\n  bpl ${label}\n`;
    if (!code.includes(loop)) throw new Error("SIDWAVE player code changed: the pitch table copy was not found");
    code = code.replace(loop, `  dey\n  cpy #$FF\n  bne ${label}\n`);
  }
  if (!code.includes("  ldy #95\n")) throw new Error("SIDWAVE player code changed: the pitch table size was not found");
  return code.replace("  ldy #95\n", `  ldy #${entries - 1}\n`);
}
