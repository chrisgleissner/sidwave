// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2026-2027 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDSource Player Exception.
// SIDSource 1.9 player: a vibrato with `period` and `rise` (spec 0007).

import { SidSourceValidationError } from "../sidsource.js";
import type { Instrument } from "../sidSourceCompiler.js";

/**
 * The swing of a vibrato with `period`. The offset moves by 2 N / H register units in each call, where H is half a period
 * in calls. `step` and `start` are fixed-point numbers with `fraction` bits behind the point.
 */
export interface VibratoSwing {
  /** H, the calls between two turns. */
  half: number;
  step: number;
  /** The offset after the first move, the calls until the first turn from there on, and whether the pitch then falls. */
  start: number;
  count: number;
  down: boolean;
}

const MAX_HALF = 255;
/** Up to this H a fraction of 8 bits gives the exact register values, and 16 bits do up to MAX_HALF. */
const NARROW_HALF = 15;

const fractionBits = (half: number): number => half > NARROW_HALF ? 16 : 8;

/**
 * The instrument fields of `{ depth_reg, period, rise }`. The step is rounded up, so the offset gains less than one unit of
 * the fraction in each call of a rise and loses it again in the fall. `start` holds what the lowest point loses. The sum
 * then stays above the exact offset by at most H units, which is less than 1/H, and every exact offset is a multiple of
 * 1/H. So both have the same whole part, which is the register value.
 *
 * The voice starts with its first move done, and the delay is one call longer. This needs no code for a first rise of half a
 * step or for a start that falls.
 */
export function exactVibrato(vib: Record<string, any>, speed: number, path: string): Partial<Instrument> {
  const depth = Number(vib.depth_reg);
  const half = Math.round(vib.period * speed) / 2;
  const rise = vib.rise === undefined ? half / 2 : Math.round(vib.rise * speed);
  const delay = Number(vib.delay ?? 0) * speed;
  if (half > MAX_HALF) throw new SidSourceValidationError(path, `vibrato.period is ${2 * half} player calls; the player supports at most ${2 * MAX_HALF}`);
  if (delay > 254) throw new SidSourceValidationError(path, `vibrato.delay is ${delay} player calls; beside period the player supports at most 254`);
  const scale = 2 ** fractionBits(half);
  const exact = 2 * depth * scale / half;
  const step = Math.ceil(exact);
  const bias = Math.ceil((half - rise) * (2 * depth * scale % half ? step - exact : 0));
  const first = rise === 0 ? -1 : Number.isInteger(rise) ? 1 : 0.5;
  const rises = Math.ceil(rise);
  // A first rise or fall of one call turns at once.
  const down = rises <= 1 && !(rises === 0 && half === 1);
  const count = rises > 1 ? rises - 1 : rises === 0 && half > 1 ? half - 1 : half;
  return { vibDelay: delay + 1, vibRegDepth: depth, vibRegQuarter: half / 2,
    vibSwing: { half, step, start: bias + Math.round(first * step), count, down } };
}

/** Whether a swing of the score needs 16 bits of fraction. */
export function wideSwing(instruments: readonly Instrument[]): boolean {
  return instruments.some((inst) => inst.vibSwing && fractionBits(inst.vibSwing.half) === 16);
}

/** Whether instruments with `rate` and `depth_reg` stand beside those with `period`. */
export function mixedSwing(instruments: readonly Instrument[]): boolean {
  return instruments.some((inst) => inst.vibRegQuarter && !inst.vibSwing);
}

const bytesOf = (value: number, count: number): number[] => Array.from({ length: count }, (_, i) => Math.floor(value / 2 ** (8 * i)) & 255);

/** The instrument columns. A vibrato with `rate` keeps its own rounding: its column `i_vrn` holds -N, to which the offset is set at each turn. */
export function swingColumns(instruments: readonly Instrument[]): Array<[string, number[]]> {
  const wide = wideSwing(instruments), scale = wide ? 2 ** 16 : 2 ** 8, size = wide ? 4 : 3, names = wide ? ["x", "0", "1", "2"] : ["0", "1", "2"];
  const rows = instruments.map(({ vibSwing: swing, vibRegQuarter: quarter = 0, vibRegStep = 0, vibRegDepth = 0 }) => {
    const raise = swing ? scale / 2 ** fractionBits(swing.half) : scale / 256;
    return { turn: swing?.half ?? 2 * quarter, count: swing?.count ?? quarter, down: swing?.down ? 255 : 0,
      step: bytesOf((swing?.step ?? vibRegStep) * raise, size), start: bytesOf((swing?.start ?? 128) * raise, size), peak: bytesOf(swing ? 0 : -vibRegDepth, 2) };
  });
  return [["i_vrq", rows.map((row) => row.turn)], ["i_vrc", rows.map((row) => row.count)], ["i_vrd", rows.map((row) => row.down)],
    ...names.map((name, i): [string, number[]] => [`i_vrs${name}`, rows.map((row) => row.step[i]!)]),
    ...names.map((name, i): [string, number[]] => [`i_vrb${name}`, rows.map((row) => row.start[i]!)]),
    ...(mixedSwing(instruments) ? [["i_vrnlo", rows.map((row) => row.peak[0]!)], ["i_vrnhi", rows.map((row) => row.peak[1]!)]] as Array<[string, number[]]> : [])];
}

/** The start of a voice's vibrato, for both forms of `depth_reg`. */
export function swingStart(wide: boolean): string {
  return "\nrv_start:\n  ldy v_inst,x\n" + [...(wide ? ["x"] : []), "0", "1", "2"].map((byte) => `  lda i_vrb${byte},y\n  sta v_vro${byte},x\n`).join("") +
    "  lda i_vrd,y\n  sta v_vrdir,x\n  lda i_vrc,y\n  sta v_vrcnt,x\n  lda i_vibdel,y\n  sta v_vibdel,x\n  rts\n";
}

/** One call: counts the delay, moves the offset by the step (v_vrdir is $FF while it falls) and turns. */
export function swingAdvance(wide: boolean, mixed: boolean): string {
  const moves = [...(wide ? ["x"] : []), "0", "1", "2"].map((byte) => `  lda i_vrs${byte},y\n  eor v_vrdir,x\n  adc v_vro${byte},x\n  sta v_vro${byte},x\n`).join("");
  const peak = !mixed ? "" : `  lda i_vrnhi,y
  beq va_rv_done
${wide ? "  lda #0\n  sta v_vrox,x\n" : ""}  lda #$80
  sta v_vro0,x
  lda v_vrdir,x
  asl
  lda i_vrnlo,y
  eor v_vrdir,x
  adc #0
  sta v_vro1,x
  lda i_vrnhi,y
  eor v_vrdir,x
  adc #0
  sta v_vro2,x
`;
  return `va_vib:
  lda i_vrq,y
  bne va_rv_on
  jmp va_rv_none
va_rv_on:
  lda v_vibdel,x
  beq va_rv_run
  dec v_vibdel,x
  jmp va_pw
va_rv_run:
  lda v_vrdir,x
  asl
${moves}  dec v_vrcnt,x
  bne va_rv_done
  lda i_vrq,y
  sta v_vrcnt,x
  lda v_vrdir,x
  eor #$FF
  sta v_vrdir,x
${peak}va_rv_done:
  jmp va_pw
va_rv_none:
`;
}
