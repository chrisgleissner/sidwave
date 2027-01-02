// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDSource Player Exception.
// SIDSource 1.6 player: `set` on a tie (the SET opcode), register-unit modulation and the wavetable step `note: hold`
// (spec "Mid-note changes", "Modulation in register units" and "Wavetable step note: hold").

import { PULSE_PAUSE_OPCODE } from "../sidsource19/pulseHold.js";
import { SidSourceValidationError, type ParsedSidSource, type SidSource16Feature, type SidSourceRegisterTable, type SidSourceSetFields, type SidSourceTableKind, type SidSourceTableRef } from "../sidsource.js";
import type { ArrangedNote, Instrument } from "../sidSourceCompiler.js";
import type { LinearTable } from "./tables.js";
import { mixedSwing, swingAdvance, swingColumns, swingStart, wideSwing } from "../sidsource19/vibrato.js";
import { holdsFilterSteps, SET_VALUE_BITS } from "./tables.js";

/** The 1.6 constructs that the player code compiles. */
export const PLAYER_FEATURES: readonly SidSource16Feature[] = ["set", "depthReg", "portamentoAdd", "slideAdd", "noteHold"];

/**
 * Seam P. Called by `arrangeAll` in sidSourceCompiler.ts right after seam T, once per arrangement pass. The constructs of
 * PLAYER_FEATURES are compiled where the notes are arranged (`applySet`, `vibratoFields`, the portamento of
 * `buildVoiceEvents`) and in the player text (`addPlayerFeatureCode`), so the document is returned unchanged (rule A).
 */
export function preparePlayerFeatures(doc: ParsedSidSource): ParsedSidSource {
  return doc;
}

// ---------------------------------------------------------------------------
// The SET opcode

/** Stream opcode of `set`: `$EE mask [fields]`. */
export const SET_OPCODE = 0xee;
/** The SET handler's position in the player's command table (`cmd_tab`, indexed by opcode - $E0). */
export const SET_COMMAND_INDEX = SET_OPCODE - 0xe0;

/**
 * The bits of the SET mask byte, in the order in which the player handles them. The field bytes follow the mask in the
 * same order. Fields that need no operand restart player state that the new instrument (bit `inst`) describes.
 */
export const SET_BIT = {
  /** 1 byte: the instrument index that holds the replaced vibrato, slide or tables. */
  inst: 0x01,
  /** 2 bytes: attack/decay, sustain/release. */
  adsr: 0x02,
  /** 2 bytes: AND mask and OR value for the control register (waveform, gate, ring, sync, test). */
  ctrl: 0x04,
  /** 2 bytes: pulse width low and high byte. */
  pw: 0x08,
  /** No bytes: restart the vibrato of the new instrument (delay, phase and amplitudes). */
  vibrato: 0x10,
  /** No bytes: start the new instrument's wavetable at its first step. */
  wavetable: 0x20,
  /** No bytes: start the new instrument's pulse table at its first step. */
  pulsetable: 0x40,
  /** 1 byte filter mask (SET_FILTER_BIT), then its fields. */
  filter: 0x80,
} as const;

/** The bits of the filter mask byte that follows a SET mask with SET_BIT.filter. */
export const SET_FILTER_BIT = {
  /** 2 bytes: the voice's filter-table cutoff, 0-2047, low and high byte. */
  cutoff: 0x01,
  /** 1 byte: resonance << 4. */
  resonance: 0x02,
  /** 1 byte: $D418 type bits. */
  type: 0x04,
  /** No bytes: start the new instrument's filter table at its first step. */
  filtertable: 0x08,
  /** 1 byte: the $D417 bits of `route`. */
  route: 0x10,
  /** 1 byte: $80 switches voice 3 off, 0 on. */
  voice3Off: 0x20,
  /** No bytes: start the new instrument's filter table first, unless a table of the voice still drives the filter. */
  startIfIdle: 0x40,
} as const;

/** What `applySet` needs from the arrangement: the instrument pool and the compiler's instrument field builders. */
export interface SetContext {
  instruments: Instrument[];
  instIndex(inst: Instrument): number;
  /** The instrument vibrato fields of a vibrato mapping (see `vibratoFields`). */
  vibrato(vibrato: Record<string, number>, path: string): Partial<Instrument>;
  /** The linearised table that a reference plays. */
  linear(kind: SidSourceTableKind, ref: SidSourceTableRef, path: string): LinearTable;
  /** A linearised wavetable scaled to player calls, as an instrument holds it. */
  wavetable(table: LinearTable): { steps?: Array<Record<string, any>>; loop?: number };
  /** A pulse or filter table scaled to player calls, as an instrument holds it. */
  registerTable(table: SidSourceRegisterTable): SidSourceRegisterTable;
  /** The control-register waveform bits of a wavetable waveform name. */
  wave(name: string): number;
  /** The cutoff (0-2047), the $D418 type bits and the resonance that the 1.x filter of the voice's SID writes. */
  filter: { cutoff: number; type: number; resonance: number };
  /** Something in the score names channels in `route`, so a filter table can still run while its voice plays a note without one. */
  routed: boolean;
}

/** The stream events of the `set` of one groove entry, and the instrument index that is in effect after it. */
export interface SetEvent {
  frame: number;
  bytes: number[];
  /** The instrument that the SET selects (SET_BIT.inst), so the next note knows whether it must select its own. */
  inst?: number;
  /** The groove entry, and whether the SET writes the envelope or the gate (checked against the note's release). */
  path?: string;
  envelope?: boolean;
}

/** The instrument a note plays after its last `set`. */
export function effectiveInstrument(note: ArrangedNote): number {
  for (let i = (note.sets?.length ?? 0) - 1; i >= 0; i -= 1) if (note.sets![i]!.inst !== undefined) return note.sets![i]!.inst!;
  return note.inst;
}

/** Every instrument a note plays: its own and the ones its `set` entries select. */
export function noteInstruments(note: ArrangedNote): number[] {
  return [note.inst, ...(note.sets ?? []).flatMap((event) => event.inst === undefined ? [] : [event.inst])];
}

const SET_SETVOL = 0xe3;

/**
 * The filter fields of a `set`: the filter mask with its operands, and the table that the SET starts. `runs`: the voice has
 * a filter table. `unsure`: another one can run or not, which the player finds out.
 */
export function filterChange(fields: SidSourceSetFields, ctx: SetContext, path: string, runs: boolean, unsure: boolean): { mask: number; operands: number[]; table?: SidSourceRegisterTable } {
  let mask = 0;
  let table: SidSourceRegisterTable | undefined;
  const operands: number[] = [];
  if (fields.filtertable) {
    table = ctx.registerTable(ctx.linear("filtertable", fields.filtertable, path + ".set.filtertable") as SidSourceRegisterTable);
    mask |= SET_FILTER_BIT.filtertable;
    runs = true;
  }
  const filterValues = fields.cutoff !== undefined || fields.resonance !== undefined || fields.type !== undefined;
  const filterStep = fields.route !== undefined || fields.voice3_off !== undefined;
  if (filterValues || filterStep) {
    // A one-step table that holds the values; its cutoff is resolved like a filtertable step's. A field that is not
    // given keeps the value that the SID's 1.x filter writes, so only the named fields change.
    const step = {
      value: typeof fields.cutoff === "number" ? fields.cutoff : ctx.filter.cutoff, add: false, frames: 1,
      ...(typeof fields.cutoff === "string" ? { hz: fields.cutoff } : {}),
      resonance: fields.resonance ?? ctx.filter.resonance,
      type: fields.type ?? ctx.filter.type,
      // Without a mode the filter passes nothing, so a voice that is routed only because its table runs would fall silent.
      ...(fields.route !== undefined ? { route: fields.route } : fields.type === undefined && ctx.filter.type === 0 ? { route: [] } : {}),
      ...(fields.voice3_off === undefined ? {} : { voice3Off: fields.voice3_off }),
    } as SidSourceRegisterTable["steps"][number];
    const held = ctx.registerTable({ steps: [step] } as SidSourceRegisterTable);
    if (fields.filtertable && filterStep) {
      throw new SidSourceValidationError(path + ".set", "set.route and set.voice3_off cannot be combined with set.filtertable; put them on the table's step");
    }
    if (!runs) {
      // The note has no filter table: the voice plays the one-step table, which holds.
      table = held;
      mask |= unsure ? SET_FILTER_BIT.startIfIdle : SET_FILTER_BIT.filtertable;
    }
    if (runs || unsure) {
      // A filter table runs, or can still run: write its state; the table continues from the new values.
      if (fields.cutoff !== undefined) {
        mask |= SET_FILTER_BIT.cutoff;
        operands.push(held.steps[0]!.value & 255, held.steps[0]!.value >> 8);
      }
      if (fields.resonance !== undefined) {
        mask |= SET_FILTER_BIT.resonance;
        operands.push(fields.resonance << 4);
      }
      if (fields.type !== undefined) {
        mask |= SET_FILTER_BIT.type;
        operands.push(fields.type);
      }
      if (fields.route !== undefined) {
        mask |= SET_FILTER_BIT.route;
        operands.push(fields.route.reduce((bits, channel) => bits | (1 << (channel - 1)), 0));
      }
      if (fields.voice3_off !== undefined) {
        mask |= SET_FILTER_BIT.voice3Off;
        operands.push(fields.voice3_off ? 0x80 : 0);
      }
    }
  }
  return { mask, operands, ...(table ? { table } : {}) };
}

/**
 * Compiles the `set` of a tie or a legato note at `frame` into stream events and appends them to `note.sets`.
 *
 * Fields that the player keeps per instrument (vibrato, slide, tables, and filter values when no filter table runs)
 * become a variant of the instrument in effect, which the SET selects; adsr, waveform flags, pulse width and the filter
 * fields of a running filter table are written directly; volume is the existing SETVOL opcode.
 */
export function applySet(note: ArrangedNote, frame: number, fields: SidSourceSetFields, ctx: SetContext, path: string): void {
  const currentIndex = effectiveInstrument(note);
  const current = ctx.instruments[currentIndex]!;
  const variant: Instrument = { ...current };
  let mask = 0;
  const operands: Record<string, number[]> = {};
  if (fields.vibrato !== undefined) {
    for (const key of ["vibUp", "vibDown", "vibRate", "vibDelay", "vibFade", "vibRegDepth", "vibRegQuarter", "vibRegStep", "vibSwing"] as const) delete variant[key];
    if (fields.vibrato === false) Object.assign(variant, { vibUp: [0, 0], vibDown: [0, 0], vibRate: 0, vibDelay: 0 });
    // The parser has checked that the mapping has a depth field and a rate.
    else Object.assign(variant, ctx.vibrato(fields.vibrato, path + ".set.vibrato"));
    mask |= SET_BIT.vibrato;
  }
  if (fields.slide !== undefined) {
    delete variant.slideWrap;
    variant.slideAdd = fields.slide === false ? 0 : fields.slide.add;
    if (fields.slide !== false && fields.slide.wrap) variant.slideWrap = true;
  }
  if (fields.wavetable) {
    const table = ctx.wavetable(ctx.linear("wavetable", fields.wavetable, path + ".set.wavetable"));
    variant.wavetable = table.steps;
    variant.waveloop = table.loop;
    mask |= SET_BIT.wavetable;
  }
  if (fields.pulsetable) {
    variant.pulsetable = ctx.registerTable(ctx.linear("pulsetable", fields.pulsetable, path + ".set.pulsetable") as SidSourceRegisterTable);
    mask |= SET_BIT.pulsetable;
  }
  const filter = filterChange(fields, ctx, path, variant.filtertable !== undefined, ctx.routed);
  if (filter.table) variant.filtertable = filter.table;
  const filterMask = filter.mask;
  if (filterMask) mask |= SET_BIT.filter;
  const index = ctx.instIndex(variant);
  if (index !== currentIndex) mask |= SET_BIT.inst;
  if (fields.adsr) {
    const [a, d, s, r] = fields.adsr;
    mask |= SET_BIT.adsr;
    operands.adsr = [(a << 4) | d, (s << 4) | r];
  }
  const keep = { and: 0xff, or: 0 };
  const flag = (bit: number, on: boolean | undefined) => {
    if (on === undefined) return;
    keep.and &= ~bit & 0xff;
    if (on) keep.or |= bit;
  };
  if (fields.wave !== undefined) {
    keep.and &= 0x0f;
    keep.or |= ctx.wave(fields.wave);
  }
  flag(0x01, fields.gate);
  flag(0x02, fields.sync);
  flag(0x04, fields.ring);
  flag(0x08, fields.test);
  if (keep.and !== 0xff) {
    mask |= SET_BIT.ctrl;
    operands.ctrl = [keep.and, keep.or];
  }
  if (fields.pulse_width !== undefined) {
    mask |= SET_BIT.pw;
    operands.pw = [fields.pulse_width & 255, fields.pulse_width >> 8];
  }
  const sets = (note.sets ??= []);
  (note.setFields ??= []).push({ frame, fields });
  if (mask) {
    const bytes = [SET_OPCODE, mask];
    if (mask & SET_BIT.inst) bytes.push(index);
    bytes.push(...(operands.adsr ?? []), ...(operands.ctrl ?? []), ...(operands.pw ?? []));
    if (mask & SET_BIT.filter) bytes.push(filterMask, ...filter.operands);
    const envelope = !!fields.adsr || fields.gate !== undefined;
    sets.push({ frame, bytes, ...(mask & SET_BIT.inst ? { inst: index } : {}), ...(envelope ? { path, envelope } : {}) });
  }
  if (fields.pulsePause) sets.push({ frame, bytes: [PULSE_PAUSE_OPCODE] });
  if (fields.volume !== undefined) sets.push({ frame, bytes: [SET_SETVOL, fields.volume] });
}

/** A `set` on a new note or a rest (1.9): it changes the SID and not the voice, so it also belongs to the copies of the voice. */
export interface SharedSet {
  frame: number;
  bytes: number[];
  /** The instrument that holds the filter table of the SET; its number in the player is byte CARRIER_BYTE. */
  carrier?: number;
  /** A rest behind a rest whose `set` started a table: the released voice gives the filter back. */
  release?: true;
  /** Not in the first round of the loop, where no note of the voice has sounded before. */
  later?: true;
}
/**
 * A SET of a carrier has the mask 0, which selects nothing. Behind it: the instrument that holds the filter table in place
 * of the voice's own, the length of the rest, the filter mask and its fields. When no table runs, the table of the carrier
 * starts and the player skips the rest, because that table holds the values itself.
 */
const CARRIER_MASK = 0;
export const CARRIER_BYTE = 2;
/** The fields of a `set` that change the filter. */
export const FILTER_SET_FIELDS: readonly string[] = ["cutoff", "resonance", "type", "route", "voice3_off", "filtertable"];

/**
 * Compiles the `set` of a new note or a rest. `runs`: the voice certainly has a filter table of its own in this call.
 * The instrument of the voice stays selected, because a rest does not know it in every round of a loop.
 */
export function sharedSets(frame: number, fields: SidSourceSetFields, ctx: SetContext, path: string, runs: boolean): SharedSet[] {
  const { mask, operands, table } = filterChange(fields, ctx, path, runs, !runs), sets: SharedSet[] = [];
  if (table) {
    // `voice3_off` belongs to the SID, also while the table waits for the filter: a SET of its own writes it, not the table.
    const off = fields.voice3_off, values = off === undefined ? operands : operands.slice(0, -1);
    const held = off === undefined ? table : { ...table, steps: table.steps.map(({ voice3Off: _, ...step }) => step) };
    const carrier = ctx.instIndex({ ...ctx.instruments[0]!, filtertable: held, carrier: true });
    sets.push({ frame, carrier, bytes: [SET_OPCODE, CARRIER_MASK, carrier, values.length + 1, mask & ~(SET_FILTER_BIT.voice3Off | SET_FILTER_BIT.startIfIdle), ...values] });
    if (off !== undefined) sets.push({ frame, bytes: voice3Set(off) });
  } else if (mask) sets.push({ frame, bytes: [SET_OPCODE, SET_BIT.filter, mask, ...operands] });
  if (fields.volume !== undefined) sets.push({ frame, bytes: [SET_SETVOL, fields.volume] });
  return sets;
}

/** The SET that only writes `voice3_off`. */
export function voice3Set(off: boolean): number[] {
  return [SET_OPCODE, SET_BIT.filter, SET_FILTER_BIT.voice3Off, off ? 0x80 : 0];
}

/** Whether a SET starts the filter table of a carrier. */
export function startsCarrier(bytes: readonly number[]): boolean {
  return bytes[0] === SET_OPCODE && bytes[1] === CARRIER_MASK && bytes.length > CARRIER_BYTE;
}

/** A SET of a carrier: the start of its table and the first step, or the fields that a running table gets, for each byte of them. */
const CARRIER_CYCLES = 440;
const CARRIER_FIELD_CYCLES = 30;

/** Play-call cycles of one SET, measured on the bundled emulator (worst case per field, see the spec cost table). */
/** The filter mask of a SET, or 0 when it changes no filter field. */
export function filterMaskOf(bytes: readonly number[]): number {
  const mask = bytes[1]!;
  if (mask === CARRIER_MASK) return bytes[4]!;
  if (!(mask & SET_BIT.filter)) return 0;
  return bytes[2 + (mask & SET_BIT.inst ? 1 : 0) + (mask & SET_BIT.adsr ? 2 : 0) + (mask & SET_BIT.ctrl ? 2 : 0) + (mask & SET_BIT.pw ? 2 : 0)]!;
}

/** Whether a SET names `route`. */
export function setsRoute(bytes: readonly number[]): boolean {
  return bytes[0] === SET_OPCODE && !!(filterMaskOf(bytes) & SET_FILTER_BIT.route);
}

/** Whether a SET routes no channel, so that a later note has to know whether its table has named one before. */
export function clearsRoute(bytes: readonly number[]): boolean {
  if (!setsRoute(bytes)) return false;
  // The route is the last operand of the filter, which is the last field of a SET, but for voice3_off.
  return !bytes[bytes.length - (filterMaskOf(bytes) & SET_FILTER_BIT.voice3Off ? 2 : 1)];
}

export function setCycles(bytes: readonly number[]): number {
  const mask = bytes[1] ?? 0;
  if (startsCarrier(bytes)) return CARRIER_CYCLES + CARRIER_FIELD_CYCLES * bytes[3]!;
  // Dispatch, mask fetch, mask shifts, the return to v_read and the read of the following wait command.
  let cycles = 200;
  if (mask & SET_BIT.inst) cycles += 30;
  if (mask & SET_BIT.adsr) cycles += 70;
  // The operands, and with a wavetable the override that the table step applies on every later call.
  if (mask & SET_BIT.ctrl) cycles += 160;
  if (mask & SET_BIT.pw) cycles += 80;
  // Two 16x8 multiplications for the amplitudes of a semitone vibrato (a depth_reg vibrato needs about 250).
  if (mask & SET_BIT.vibrato) cycles += 1200;
  if (mask & SET_BIT.wavetable) cycles += 60;
  // The table start and its first step on the same call.
  if (mask & SET_BIT.pulsetable) cycles += 130;
  // The filter mask, the field writes, a filter-table start or its new place among the tables, and its first step.
  if (mask & SET_BIT.filter) {
    cycles += 280;
    const fields = filterMaskOf(bytes);
    if (fields & SET_FILTER_BIT.route) cycles += 50;
    if (fields & SET_FILTER_BIT.voice3Off) cycles += 60;
    // Both the start of the table and the direct writes.
    if (fields & SET_FILTER_BIT.startIfIdle) cycles += 160;
  }
  return cycles;
}

// ---------------------------------------------------------------------------
// Instrument fields

/**
 * The register-unit vibrato of `depth_reg: N`. The triangle runs in quarters of `q = round(callsPerSecond / (4 rate))`
 * calls; the offset moves by N / q per call in 16.8 fixed point (rounded to the nearest unit) and is set to exactly
 * plus or minus N at the end of each quarter, so the peaks are exact also when N / q is not a whole number.
 */
export function registerVibrato(depth: number, rate: number, callsPerSecond: number, path: string): Pick<Instrument, "vibRegDepth" | "vibRegQuarter" | "vibRegStep"> {
  const quarter = Math.round(callsPerSecond / (4 * rate));
  // The rate range of 0.2-12 Hz gives at least one call per quarter; the player counts a half period in one byte.
  if (quarter > 127) {
    throw new SidSourceValidationError(path, `depth_reg at rate ${rate} Hz needs a quarter period of ${quarter} calls; the player supports at most 127`);
  }
  return { vibRegDepth: depth, vibRegQuarter: quarter, vibRegStep: Math.round((depth * 256) / quarter) };
}

// ---------------------------------------------------------------------------
// Player code

/** Which pieces of 1.6 player code an arrangement needs. */
export interface PlayerFeatureUse {
  regVibrato: boolean;
  /** SIDSource 1.9: a vibrato with `period`. `wide`: a fraction of 16 bits; `mixed`: others have a `rate`. */
  swing?: { wide: boolean; mixed: boolean };
  slideAdd: boolean;
  /** A legato glide behind a free slide, which can be longer than the compiler counted. */
  slideFold: boolean;
  hold: boolean;
  /** Wavetable steps with `add`. */
  pitchAdd: boolean;
  /** Union of the SET masks of all streams (0 without SET). */
  setMask: number;
  setFilterMask: number;
  /** A SET writes a filter value while a filter table can hold a step that would write it again. */
  holdSetValues: boolean;
  /** SIDSource 1.9: a `set` on a new note or a rest starts a filter table. */
  carriers: boolean;
  /** A SET changes the control register and an instrument has a wavetable, which rewrites it every call. */
  ctrlOverride: boolean;
}

export function playerFeatureUse(instruments: Instrument[], streams: ReadonlyArray<{ events: ReadonlyArray<{ bytes: readonly number[]; foldsSlide?: boolean }> }>, hasWavetable: boolean): PlayerFeatureUse {
  let setMask = 0;
  let setFilterMask = 0;
  let carriers = false;
  for (const { events } of streams) {
    for (const { bytes } of events) {
      if (bytes[0] !== SET_OPCODE) continue;
      const carried = startsCarrier(bytes);
      carriers ||= carried;
      setMask |= carried ? SET_BIT.filter : bytes[1]!;
      setFilterMask |= filterMaskOf(bytes);
    }
  }
  return {
    regVibrato: instruments.some((inst) => inst.vibRegQuarter),
    ...(instruments.some((inst) => inst.vibSwing) ? { swing: { wide: wideSwing(instruments), mixed: mixedSwing(instruments) } } : {}),
    slideAdd: instruments.some((inst) => inst.slideAdd !== undefined),
    slideFold: streams.some(({ events }) => events.some((event) => event.foldsSlide)),
    pitchAdd: instruments.some((inst) => inst.wavetable?.some((step) => step.add)),
    hold: instruments.some((inst) => inst.wavetable?.some((step) => step.note === "hold" || step.add)),
    setMask, setFilterMask, carriers,
    holdSetValues: !!(setFilterMask & SET_VALUE_BITS) && holdsFilterSteps(instruments.map((inst) => inst.filtertable)),
    ctrlOverride: hasWavetable && !!(setMask & SET_BIT.ctrl),
  };
}

/** The per-voice state bytes of the 1.6 player code. */
export function playerFeatureVariables(use: PlayerFeatureUse): string[] {
  return [
    ...(use.regVibrato ? ["vro0", "vro1", "vro2", "vrdir", "vrcnt"] : []),
    ...(use.swing?.wide ? ["vrox"] : []),
    ...(use.slideAdd ? ["fso0", "fso1", "fso2"] : []),
    ...(use.slideFold ? ["fslong"] : []),
    ...(use.hold ? ["lflo", "lfhi"] : []),
    ...(use.ctrlOverride ? ["cand", "cor"] : []),
  ];
}

/** The instrument columns of the 1.6 player code. */
export function playerFeatureColumns(use: PlayerFeatureUse, insts: Instrument[]): Array<[string, number[]]> {
  const columns: Array<[string, number[]]> = [];
  if (use.swing) columns.push(...swingColumns(insts));
  else if (use.regVibrato) {
    const step = insts.map((i) => i.vibRegStep ?? 0);
    const depth = insts.map((i) => i.vibRegDepth ?? 0);
    columns.push(["i_vrq", insts.map((i) => i.vibRegQuarter ?? 0)], ["i_vrs0", step.map((v) => v & 255)],
      ["i_vrs1", step.map((v) => (v >> 8) & 255)], ["i_vrs2", step.map((v) => v >> 16)],
      ["i_vrnlo", depth.map((v) => v & 255)], ["i_vrnhi", depth.map((v) => v >> 8)]);
  }
  if (use.slideAdd) {
    const add = insts.map((i) => (i.slideAdd ?? 0) & 0xffff);
    columns.push(["i_fsalo", add.map((v) => v & 255)], ["i_fsahi", add.map((v) => v >> 8)], ["i_fswr", insts.map((i) => Number(!!i.slideWrap))]);
  }
  return columns;
}

export function patch(code: string, find: string, replace: string): string {
  if (!code.includes(find)) throw new Error(`SIDSOURCE player code changed: the 1.6 patch point ${JSON.stringify(find.split("\n")[0])} was not found`);
  return code.replace(find, replace);
}

// The 1.6 player code is kept in module-level constants; the functions below only select and join them.

const SLIDE_START = "  lda #0\n  sta v_fso0,x\n  sta v_fso1,x\n  sta v_fso2,x\n";
const OVERRIDE_START = "  lda #$FF\n  sta v_cand,x\n  lda #0\n  sta v_cor,x\n";

/** Note start: clears the register-unit vibrato, the free slide and the control override of the voice. */
function noteStartCode(use: PlayerFeatureUse): string {
  return "\nn16_start:\n" + (use.regVibrato ? "  jsr rv_start\n" : "") + (use.slideAdd ? SLIDE_START : "") +
    (use.slideFold ? "  sta v_fslong,x\n" : "") +
    (use.ctrlOverride ? OVERRIDE_START : "") + "  rts\n";
}

const REGISTER_VIBRATO_START = `
rv_start:
  ldy v_inst,x
  lda #$80
  sta v_vro0,x
  lda #0
  sta v_vro1,x
  sta v_vro2,x
  sta v_vrdir,x
  lda i_vrq,y
  sta v_vrcnt,x
  lda i_vibdel,y
  sta v_vibdel,x
  rts
`;

/** Output: adds the integer part of the offset to the frequency with clamping, after the delay. */
const REGISTER_VIBRATO_OUTPUT = `vr_vib:
  ldy v_inst,x
  lda i_vrq,y
  beq vr_rv_skip
  lda v_vibdel,x
  bne vr_rv_out
  clc
  lda f_lo
  adc v_vro1,x
  sta f_lo
  lda f_hi
  adc v_vro2,x
  sta f_hi
  lda v_vro2,x
  bmi vr_rv_neg
  bcc vr_rv_out
  lda #$FF
  sta f_lo
  sta f_hi
  bne vr_rv_out
vr_rv_neg:
  bcs vr_rv_out
  lda #0
  sta f_lo
  sta f_hi
vr_rv_out:
  jmp vr_write
vr_rv_skip:
`;

/** Advance: counts the delay, moves the offset by the step and snaps it to plus or minus N at the end of a quarter. */
const REGISTER_VIBRATO_ADVANCE = `va_vib:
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
  bne va_rv_down
  clc
  lda v_vro0,x
  adc i_vrs0,y
  sta v_vro0,x
  lda v_vro1,x
  adc i_vrs1,y
  sta v_vro1,x
  lda v_vro2,x
  adc i_vrs2,y
  sta v_vro2,x
  jmp va_rv_count
va_rv_down:
  sec
  lda v_vro0,x
  sbc i_vrs0,y
  sta v_vro0,x
  lda v_vro1,x
  sbc i_vrs1,y
  sta v_vro1,x
  lda v_vro2,x
  sbc i_vrs2,y
  sta v_vro2,x
va_rv_count:
  dec v_vrcnt,x
  bne va_rv_done
  lda #$80
  sta v_vro0,x
  lda v_vrdir,x
  bne va_rv_low
  lda i_vrnlo,y
  sta v_vro1,x
  lda i_vrnhi,y
  sta v_vro2,x
  jmp va_rv_turn
va_rv_low:
  sec
  lda #0
  sbc i_vrnlo,y
  sta v_vro1,x
  lda #0
  sbc i_vrnhi,y
  sta v_vro2,x
va_rv_turn:
  lda v_vrdir,x
  eor #1
  sta v_vrdir,x
  lda i_vrq,y
  asl
  sta v_vrcnt,x
va_rv_done:
  jmp va_pw
va_rv_none:
`;

/**
 * The free slide: the 24-bit offset is added to the frequency; without wrap the sum clamps to 0-65535 and the offset
 * stops growing while it clamps. Then the slide's add moves the offset for the next call.
 */
const FREE_SLIDE = `  ldy v_inst,x
  lda v_fso0,x
  ora v_fso1,x
  ora v_fso2,x
  beq vr_fs_add
  clc
  lda f_lo
  adc v_fso0,x
  sta f_lo
  lda f_hi
  adc v_fso1,x
  sta f_hi
  lda v_fso2,x
  adc #0
  beq vr_fs_add
  lda i_fswr,y
  bne vr_fs_add
  lda v_fso2,x
  bmi vr_fs_low
  lda #$FF
  sta f_lo
  sta f_hi
  bne vr_fs_done
vr_fs_low:
  lda #0
  sta f_lo
  sta f_hi
  beq vr_fs_done
vr_fs_add:
  lda i_fsahi,y
  asl
  lda #0
  adc #$FF
  eor #$FF
  sta tmp
  clc
  lda v_fso0,x
  adc i_fsalo,y
  sta v_fso0,x
  lda v_fso1,x
  adc i_fsahi,y
  sta v_fso1,x
  lda v_fso2,x
  adc tmp
  sta v_fso2,x
vr_fs_done:
`;

/** SET vibrato: the amplitudes of a semitone vibrato from the current note, as at a note start. */
const SEMITONE_VIBRATO_RESTART = `  lda i_vupm,y
  beq set_vib_done
  ldy v_note,x
  lda ftlo,y
  sta m_lo
  lda fthi,y
  sta m_hi
  ldy v_inst,x
  lda i_vupm,y
  sta m_fac
  jsr mul
  lda i_vupsh,y
  jsr shr_p
  lda p1
  sta v_vuplo,x
  lda p2
  sta v_vuphi,x
  lda i_vdnm,y
  sta m_fac
  jsr mul
  lda i_vdnsh,y
  jsr shr_p
  lda p1
  sta v_vdnlo,x
  lda p2
  sta v_vdnhi,x
set_vib_done:
`;

const SET_CTRL = "  jsr fetch\n  sta t_lo\n  jsr fetch\n  sta t_hi\n  lda v_ctrl,x\n  and t_lo\n  ora t_hi\n  sta v_ctrl,x\n";
const SET_CTRL_OVERRIDE = "  lda v_cand,x\n  and t_lo\n  sta v_cand,x\n  lda v_cor,x\n  and t_lo\n  ora t_hi\n  sta v_cor,x\n";
const SET_WAVETABLE = "  lda #0\n  sta v_wtpos,x\n  ldy v_inst,x\n  lda i_wtst,y\n  tay\n  lda wt_frames,y\n  sta v_wtleft,x\n";
const SET_VIBRATO = "set_vib:\n  ldy v_inst,x\n  lda i_vibdel,y\n  sta v_vibdel,x\n  lda #0\n  sta v_vibph,x\n  sta v_vuplo,x\n" +
  "  sta v_vuphi,x\n  sta v_vdnlo,x\n  sta v_vdnhi,x\n";
const SET_VIBRATO_FADE = "  sta v_vfl,x\n  sta v_vfh,x\n  lda i_vfslo,y\n  ora i_vfshi,y\n  sta v_vfon,x\n";
const SET_FILTER_CUTOFF = "  bcc set_f1\n  jsr fetch\n  sta v_cutlo,x\n  jsr fetch\n  sta v_cuthi,x\nset_f1:\n";
const SET_FILTER_RESONANCE = "  bcc set_f2\n  jsr fetch\n  sta v_ftres,x\nset_f2:\n";
const SET_FILTER_TYPE = "  bcc set_f4\n  jsr fetch\n  sta v_fttype,x\nset_f4:\n";
// A filter table that runs jumps to its new first step and becomes the one that started last; otherwise the table starts as
// at a note start.
const SET_FILTER_TABLE = "  bcc set_f8\n  lda vbit,x\n  and g_ftactive\n  bne set_ft_running\n  jmp ft_start\nset_ft_running:\n" +
  "  lda vbit,x\n  ldy #2\nset_ft_newer:\n  ora v_ftnewer,y\n  sta v_ftnewer,y\n  lda vbit,x\n  dey\n  bpl set_ft_newer\n  lda #0\n  sta v_ftnewer,x\n" +
  "  lda #$FF\n  sta v_ftpos,x\n  lda #1\n  sta v_ftleft,x\nset_f8:\n";

const SET_FILTER_START = "  bit set_mask\n  bvc set_f64\n  lda vbit,x\n  and g_ftactive\n  bne set_f64\n  jsr ft_start\nset_f64:\n";
// The table of a carrier starts like one of the voice's instrument (`ft_start`), or the running table gets the fields.
const SET_CARRIED = "set_carried:\n  jsr fetch\n  sta set_inst\n  jsr fetch\n  sta set_mask\n  lda vbit,x\n  and g_ftactive\n  bne set_change\n" +
  "  lda set_mask\n  clc\n  adc ptr\n  sta ptr\n  bcc set_skipped\n  inc ptr+1\nset_skipped:\n  ldy set_inst\n  jsr ft_carry\n  jmp v_read\n" +
  "set_change:\n  jsr set_fields\n  jmp v_read\nset_inst: .byte 0\n";
const SET_FILTER_ROUTE = "  bcc set_f16\n  jsr fetch\n  sta v_ftroute,x\nset_f16:\n";
const SET_FILTER_VOICE3 = "  bcc set_f32\n  jsr fetch\n  eor g_vol\n  and #$80\n  eor g_vol\n  sta g_vol\nset_f32:\n";

/** Each call stores the frequency it writes; a hold step writes it again. */
const HOLD_STORE = "vr_held:\n  lda f_lo\n  sta v_lflo,x\n  lda f_hi\n  sta v_lfhi,x\n";

/** The SET handler for the fields that `use.setMask` contains. */
function setCode(use: PlayerFeatureUse, has: { vibrato: boolean; fade: boolean }): string {
  const order = [SET_BIT.inst, SET_BIT.adsr, SET_BIT.ctrl, SET_BIT.pw, SET_BIT.vibrato, SET_BIT.wavetable, SET_BIT.pulsetable, SET_BIT.filter];
  const last = order.filter((bit) => use.setMask & bit).pop()!;
  const field: Record<number, string> = {
    [SET_BIT.inst]: "  jsr fetch\n  sta v_inst,x\n",
    [SET_BIT.adsr]: "  jsr fetch\n  sta v_ad,x\n  jsr fetch\n  sta v_sr,x\n",
    [SET_BIT.ctrl]: SET_CTRL + (use.ctrlOverride ? SET_CTRL_OVERRIDE : ""),
    [SET_BIT.pw]: "  jsr fetch\n  sta v_pwlo,x\n  jsr fetch\n  sta v_pwhi,x\n",
    [SET_BIT.vibrato]: "  jsr set_vib\n",
    [SET_BIT.wavetable]: SET_WAVETABLE + (use.ctrlOverride ? "  jsr ov_step\n" : ""),
    [SET_BIT.pulsetable]: "  lda #$FF\n  sta v_ptpos,x\n  lda #1\n  sta v_ptleft,x\n",
    [SET_BIT.filter]: "  jsr set_filter\n",
  };
  let code = "\nc_set:\n  jsr fetch\n  sta set_mask\n" + (use.carriers ? "  lda set_mask\n  beq set_carried\n" : "");
  for (const bit of order) {
    if (bit > last) break;
    code += "  lsr set_mask\n";
    if (use.setMask & bit) code += `  bcc set_n${bit}\n${field[bit]}set_n${bit}:\n`;
  }
  code += "  jmp v_read\nset_mask: .byte 0\n";
  if (use.setMask & SET_BIT.vibrato) {
    code += SET_VIBRATO + (has.fade ? SET_VIBRATO_FADE : "") + (use.regVibrato ? "  jsr rv_start\n  ldy v_inst,x\n" : "") +
      (has.vibrato ? SEMITONE_VIBRATO_RESTART : "") + "  rts\n";
  }
  if (use.setMask & SET_BIT.filter) {
    const f = use.setFilterMask;
    // A value that is set stays until the step of the table that runs ends (`holdSetFilterValues`).
    const keep = !use.holdSetValues ? "" : "  lda set_mask\n  and #$37\n  beq set_fk_done\n" + (f & SET_FILTER_BIT.voice3Off
      ? "  and #$20\n  beq set_fk_voice\n  lda #$80\nset_fk_voice:\n  ora #1\n  ora v_ftkeep,x\n" : "  lda #1\n") +
      "  sta v_ftkeep,x\nset_fk_done:\n";
    code += "set_filter:\n" + (use.carriers ? "  lda v_inst,x\n  sta set_inst\nset_fields:\n" : "") + "  jsr fetch\n  sta set_mask\n" + (f & SET_FILTER_BIT.startIfIdle ? SET_FILTER_START : "") + keep + "  lsr set_mask\n" + (f & SET_FILTER_BIT.cutoff ? SET_FILTER_CUTOFF : "") +
      "  lsr set_mask\n" + (f & SET_FILTER_BIT.resonance ? SET_FILTER_RESONANCE : "") +
      "  lsr set_mask\n" + (f & SET_FILTER_BIT.type ? SET_FILTER_TYPE : "") +
      "  lsr set_mask\n" + (f & SET_FILTER_BIT.filtertable ? SET_FILTER_TABLE : "") +
      (f & (SET_FILTER_BIT.route | SET_FILTER_BIT.voice3Off) ? "  lsr set_mask\n" + (f & SET_FILTER_BIT.route ? SET_FILTER_ROUTE : "") : "") +
      (f & SET_FILTER_BIT.voice3Off ? "  lsr set_mask\n" + SET_FILTER_VOICE3 : "") + "  rts\n" + (use.carriers ? SET_CARRIED : "");
  }
  return code;
}

/** Wavetable mode 4 (`note: hold`): write the frequency of the previous call again. */
const HOLD_TEST = `  lda wt_mode,y
  bne vr_wt_mode
  jmp vr_plain_note
vr_wt_mode:
  cmp #4
  bne vr_not_hold
  lda v_lflo,x
  sta f_lo
  lda v_lfhi,x
  sta f_hi
  jmp vr_held
vr_not_hold:
`;

/** Wavetable mode 5 (`add`): add the step's register units to the frequency of the previous call. */
const PITCH_ADD = `  beq vr_hold
  cmp #5
  bne vr_not_hold
  lda wt_clock
  bne vr_add_ntsc
  clc
  lda v_lflo,x
  adc wt_raw_pal_lo,y
  sta f_lo
  lda v_lfhi,x
  adc wt_raw_pal_hi,y
  sta f_hi
  jmp vr_held
vr_add_ntsc:
  clc
  lda v_lflo,x
  adc wt_raw_ntsc_lo,y
  sta f_lo
  lda v_lfhi,x
  adc wt_raw_ntsc_hi,y
  sta f_hi
  jmp vr_held
vr_hold:
`;

const OVERRIDE_STEP = `
; Y = the new wavetable step. A step that sets the waveform ends the waveform and flag part of a SET override; the
; gate part lasts for the note.
ov_step:
  lda wt_setw,y
  beq ov_keep
  lda v_cand,x
  ora #$FE
  sta v_cand,x
  lda v_cor,x
  and #1
  sta v_cor,x
ov_keep:
  rts
`;

/**
 * Adds the 1.6 player code that the arrangement uses to the player text. Runs after `omitUnusedVoiceEffects` and the
 * vibrato fade, before the SID multiplexer. Without any 1.6 player construct the text is returned unchanged.
 */
export function addPlayerFeatureCode(code: string, use: PlayerFeatureUse, has: { vibrato: boolean; fade: boolean }): string {
  const hook = use.regVibrato || use.slideAdd || use.ctrlOverride;
  if (hook) {
    code = patch(code, "note_on:\n  sta v_note,x\n", "note_on:\n  sta v_note,x\n  jsr n16_start\n") + noteStartCode(use);
  }
  if (use.regVibrato) {
    code = patch(code, "vr_vib:\n", REGISTER_VIBRATO_OUTPUT);
    code = patch(code, "va_vib:\n", use.swing ? swingAdvance(use.swing.wide, use.swing.mixed) : REGISTER_VIBRATO_ADVANCE) + (use.swing ? swingStart(use.swing.wide) : REGISTER_VIBRATO_START);
  }
  if (use.hold || use.ctrlOverride) {
    // The hold test and the override make the wavetable block longer than a branch reaches.
    code = patch(code, "  lda i_wtlen,y\n  beq vr_plain_note\n", "  lda i_wtlen,y\n  bne vr_wt_on\n  jmp vr_plain_note\nvr_wt_on:\n");
  }
  if (use.hold) {
    code = patch(code, "  lda wt_mode,y\n  beq vr_plain_note\n", use.pitchAdd ? HOLD_TEST.replace("  bne vr_not_hold\n", PITCH_ADD) : HOLD_TEST);
  }
  if (use.slideAdd || use.hold) {
    code = patch(code, "vr_write:\n", "vr_write:\n" + (use.slideAdd ? FREE_SLIDE : "") + (use.hold ? HOLD_STORE : ""));
  }
  if (use.ctrlOverride) {
    code = patch(code, "  lda wt_ctrl,y\n  pha\n", "  lda wt_ctrl,y\n  and v_cand,x\n  ora v_cor,x\n  pha\n");
    code = patch(code, "  lda wt_frames,y\n  sta v_wtleft,x\nva_return:\n", "  lda wt_frames,y\n  sta v_wtleft,x\n  jsr ov_step\nva_return:\n") + OVERRIDE_STEP;
  }
  if (use.slideFold) {
    // A glide with a fixed step whose count ends before its offset goes on for another call.
    code = patch(code, "  sta v_soffhi,x\n  bcs va_vib\n", "  sta v_soffhi,x\n  bcc va_sl_end\n  lda v_scnt,x\n  bne va_vib\n  lda v_fslong,x\n  beq va_vib\n  lda v_soffmd,x\n  ora v_soffhi,x\n  beq va_vib\n  inc v_scnt,x\n  jmp va_vib\nva_sl_end:\n");
  }
  if (use.setMask) code += setCode(use, has);
  return code;
}

/** Adds `c_set` at SET_COMMAND_INDEX of the command list, filling the opcodes between with `c_loop` (never emitted). */
export function addSetCommand(commands: string[]): void {
  while (commands.length < SET_COMMAND_INDEX) commands.push("c_loop");
  commands.push("c_set");
}
