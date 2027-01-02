// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDSource Player Exception.
// SIDSource 1.6 compile: named tables, references, jumps (spec "Named tables, references and jumps") and the filter-table
// extensions (spec "Filter: low-pass + band-pass, per-step routing and voice-3 mute").

import { SidSourceValidationError, type ParsedSidSource, type SidSource16Feature, type SidSourceRegisterTable, type SidSourceTableKind,
  type SidSourceTableRef } from "../sidsource.js";

/** The 1.6 constructs that `linearizeTables` and the filter-table player code compile. */
export const TABLE_FEATURES: readonly SidSource16Feature[] = ["tables", "tableRef", "jump", "lowpassBandpass", "route", "voice3Off"];

const KINDS: readonly SidSourceTableKind[] = ["wavetable", "pulsetable", "filtertable"];
/** The player indexes each table kind with one byte: at most 255 steps per kind. */
export const MAX_TABLE_STEPS = 255;

type Step = Record<string, any>;
interface Source {
  /** `table:<name>` or `instrument:<name>`; a position is `<id>#<step>`. */
  id: string;
  steps: Step[];
  /** The step that follows the last step; undefined when the table ends there. */
  loop?: number;
  reset?: boolean;
  wrap?: boolean;
  continue?: boolean;
  delay?: number;
}

/** A linearised table: steps without jumps and one loop target, as the 1.5 compiler expects. */
export interface LinearTable {
  steps: Step[];
  loop?: number;
  reset?: boolean;
  wrap?: boolean;
  continue?: boolean;
  delay?: number;
}

const isJump = (step: Step): step is { jump: { use?: string; step: number } } => step.jump !== undefined;
const isRef = (field: unknown): field is SidSourceTableRef =>
  typeof field === "object" && field !== null && !Array.isArray(field) && (field as Record<string, unknown>).use !== undefined;

/** The table of `kind` that an instrument holds itself (not through a reference), or undefined. */
function ownTable(doc: ParsedSidSource, kind: SidSourceTableKind, name: string): Source | undefined {
  const inst = doc.instruments[name];
  const field = inst?.[kind];
  if (field === undefined || isRef(field)) return undefined;
  if (kind === "wavetable") return { id: `instrument:${name}`, steps: field as Step[], ...(inst!.loop === undefined ? {} : { loop: Number(inst!.loop) }) };
  const table = field as SidSourceRegisterTable;
  return { id: `instrument:${name}`, steps: table.steps, loop: table.loop, reset: table.reset, wrap: table.wrap, continue: table.continue, delay: table.delay };
}

/**
 * The table that `use: name` means: a table of `doc.tables`, or the table of an instrument, following instrument
 * references to the instrument that holds the steps. The parser has checked that every name exists and that the
 * references do not form a cycle.
 */
function resolveName(doc: ParsedSidSource, kind: SidSourceTableKind, name: string, path: string): Source {
  const seen = new Set<string>();
  for (let current = name; ;) {
    const table = doc.tables?.[kind]?.[current];
    if (table && Object.prototype.hasOwnProperty.call(doc.tables![kind], current)) {
      const register = table as SidSourceRegisterTable;
      return { id: `table:${current}`, steps: table.steps as Step[], loop: table.loop, reset: register.reset, wrap: register.wrap, continue: register.continue, delay: register.delay };
    }
    const own = ownTable(doc, kind, current);
    if (own) return own;
    const field = doc.instruments[current]?.[kind];
    if (!isRef(field) || seen.has(current)) throw new SidSourceValidationError(path, `use ${JSON.stringify(name)}: no ${kind} named ${JSON.stringify(name)}`);
    seen.add(current);
    current = field.use;
  }
}

/**
 * Follows a table from `start` through its jumps and its loop and returns the steps in playing order: every step once,
 * and the loop target at the first step that is reached a second time. Tables have no conditions, so the path from a
 * start position is fixed and a prefix with one loop always describes it. The flags `reset` and `wrap` come from the
 * table at `start`; a jump into a table whose `wrap` or `reset` differs is an error, because the linearised table has
 * one of each.
 */
function linearize(doc: ParsedSidSource, kind: SidSourceTableKind, start: Source, step: number, path: string): LinearTable {
  const steps: Step[] = [];
  const index = new Map<string, number>();
  let table = start;
  let at = step;
  let loop: number | undefined;
  // The jumps passed since the last timed step. The parser rejects a chain of jumps that returns to itself; this check
  // keeps a document that did not come from the parser from looping forever.
  const jumps = new Set<string>();
  for (;;) {
    if (at >= table.steps.length) {
      if (table.loop === undefined) break;
      at = table.loop;
    }
    const key = `${table.id}#${at}`;
    const seen = index.get(key);
    if (seen !== undefined) {
      loop = seen;
      break;
    }
    const current = table.steps[at]!;
    if (isJump(current)) {
      if (jumps.has(key)) throw new SidSourceValidationError(path, "jump cycle without a timed step: a loop must contain at least one step with frames or calls");
      jumps.add(key);
      if (current.jump.use !== undefined) {
        const target = resolveName(doc, kind, current.jump.use, path);
        if (kind === "pulsetable" && !!target.wrap !== !!start.wrap) {
          throw new SidSourceValidationError(path, `the jump into ${JSON.stringify(current.jump.use)} joins tables with different wrap; a linearised pulse table has one wrap`);
        }
        if (kind !== "wavetable" && (target.reset !== false) !== (start.reset !== false)) {
          throw new SidSourceValidationError(path, `the jump into ${JSON.stringify(current.jump.use)} joins tables with different reset; a linearised ${kind} has one reset`);
        }
        table = target;
      }
      at = current.jump.step;
      continue;
    }
    jumps.clear();
    index.set(key, steps.length);
    steps.push(current);
    at += 1;
  }
  if (steps.length > MAX_TABLE_STEPS) {
    throw new SidSourceValidationError(path, `after linearisation the ${kind} tables need ${steps.length} steps; the player holds ${MAX_TABLE_STEPS}`);
  }
  return { steps, ...(loop === undefined ? {} : { loop }), ...(start.reset === undefined ? {} : { reset: start.reset }), ...(start.wrap ? { wrap: true } : {}), ...(start.continue ? { continue: true } : {}), ...(start.delay ? { delay: start.delay } : {}) };
}

/**
 * The linearised table that a reference `{ use, step }` of `kind` plays. Also for the table references of `set`
 * (they switch a voice to the same steps an instrument with this reference would play).
 */
export function linearizeReference(doc: ParsedSidSource, kind: SidSourceTableKind, ref: SidSourceTableRef, path: string): LinearTable {
  return linearize(doc, kind, resolveName(doc, kind, ref.use, path + ".use"), ref.step, path);
}

/**
 * Seam T. Called by `arrangeAll` in sidSourceCompiler.ts before anything is arranged, once per arrangement pass.
 *
 * Returns `doc` itself when the document has no tables, references or jumps (rule A); the filter extensions
 * (`lowpass+bandpass`, `route`, `voice3_off`) need no rewrite here, the filter-table player code compiles them (see
 * `addFilterStepExtensions`). Otherwise it returns a copy whose instruments hold plain 1.5 tables: every table field
 * that is a reference or contains a jump is replaced by its linearised steps, the wavetable's loop moves to the
 * instrument's `loop` (as for a 1.5 wavetable), and `doc` is not changed.
 */
export function linearizeTables(doc: ParsedSidSource): ParsedSidSource {
  const features = doc.features16;
  if (!features || (features.tables === undefined && features.tableRef === undefined && features.jump === undefined)) return doc;
  const instruments: ParsedSidSource["instruments"] = Object.create(null);
  for (const [name, inst] of Object.entries(doc.instruments)) {
    let result = inst;
    for (const kind of KINDS) {
      const field = inst[kind];
      if (field === undefined || field === "continue") continue;
      const path = `$.instruments.${name}.${kind}`;
      let table: LinearTable;
      if (isRef(field)) {
        table = linearizeReference(doc, kind, field, path);
      } else {
        const own = ownTable(doc, kind, name)!;
        if (!own.steps.some(isJump)) continue;
        table = linearize(doc, kind, own, 0, path);
      }
      result = { ...result };
      if (kind === "wavetable") {
        result.wavetable = table.steps;
        if (table.loop === undefined) delete result.loop;
        else result.loop = table.loop;
      } else {
        result[kind] = { steps: table.steps, loop: table.loop, ...(table.reset === undefined ? {} : { reset: table.reset }), ...(table.wrap ? { wrap: true } : {}), ...(table.continue ? { continue: true } : {}), ...(table.delay ? { delay: table.delay } : {}) };
      }
    }
    instruments[name] = result;
  }
  return { ...doc, instruments };
}

/** Which filter-table step extensions the instruments of an arrangement use. */
export function filterStepExtensions(tables: ReadonlyArray<SidSourceRegisterTable | undefined>): { route: boolean; voice3Off: boolean } {
  const steps = tables.flatMap((table) => table?.steps ?? []);
  return { route: steps.some((step) => step.route !== undefined), voice3Off: steps.some((step) => step.voice3Off !== undefined) };
}

/**
 * The per-voice state bytes the filter-table extensions add: `v_ftroute`. `voice3_off` needs none, because it is kept
 * in bit 7 of the chip's volume byte `g_vol`.
 */
export function filterStepVariables(used: { route: boolean; voice3Off: boolean }): string[] {
  return used.route ? ["ftroute"] : [];
}

/** The state of a filter table that goes on while its voice plays another instrument: length, loop, start and page of the table. */
export const LASTING_FILTER_VARIABLES = ["ftlen", "ftlp", "ftst", "ftpg"] as const;
/** The channels that a filter table has named since its start, in a score that also routes none. */
export const NAMED_ROUTE_VARIABLE = "ftnamed";
/** Cycles that the start of a note needs more for a table that can go on. */
export const LASTING_FILTER_CYCLES = 75;

/**
 * A filter table that has named channels in `route` belongs to these channels and not to its note: it goes on when its voice starts a
 * note without a filter table. `ft_take` therefore copies what the player needs of the instrument, because the voice
 * plays another one then. With `mixed` some SIDs have a `filter.owner`, whose table ends as before.
 */
export function addLastingFilterTables(code: string, mixed: boolean, cleared = false): string {
  // Without an empty `route` the current route says whether the table has named channels.
  if (cleared) {
    code = patch(code, "  lda #$FF\n  sta v_ftroute,x\n", "  lda #0\n  sta v_ftnamed,x\n  lda #$FF\n  sta v_ftroute,x\n");
    for (const names of ["  beq ft_keep_route\n  sta v_ftroute,x\n", "  jsr fetch\n  sta v_ftroute,x\n"]) if (code.includes(names)) code = patch(code, names, `${names}  ora v_ftnamed,x\n  sta v_ftnamed,x\n`);
  }
  code = patch(code, "  lda i_ftlen,y\n  beq ft_stop\n", "  lda i_ftlen,y\n  beq ft_dry\n  jsr ft_take\n");
  if (code.includes("set_ft_running:\n")) code = patch(code, "set_ft_running:\n", "set_ft_running:\n  jsr ft_take\n");
  return patch(code, "ft_stop:\n  lda vbit,x\n  eor #$FF\n  and g_ftactive\n  sta g_ftactive\n  rts\n", `ft_dry:
${mixed ? "  ldy chip_index\n  lda chip_owner,y\n  cmp #$FF\n  bne ft_stop\n" : ""}  lda vbit,x
  and g_ftactive
  beq ft_dry_done
${cleared ? "  lda v_ftnamed,x\n  beq ft_stop\n" : "  lda v_ftroute,x\n  beq ft_stop\n  bmi ft_stop\n"}  ; The voice sounds again, so its table can take the filter back from a newer one.
  lda #0
  sta g_ftalone
ft_dry_done:
  rts
ft_stop:
  lda vbit,x
  eor #$FF
  and g_ftactive
  sta g_ftactive
  rts
ft_take:
  ldy v_inst,x
  lda i_ftlen,y
  sta v_ftlen,x
  lda i_ftlp,y
  sta v_ftlp,x
  lda i_ftst,y
  sta v_ftst,x
  rts
`);
}

/** The voices in a filter without an owner: those that `route` names, else every voice whose table runs. */
function routeActiveVoices(code: string, label: string): string {
  return patch(code, "  lda v_ftres,x\n  ora g_ftactive\n", `  lda v_ftroute,x\n  bpl ${label}\n  lda g_ftactive\n${label}:\n  ora v_ftres,x\n`);
}

/** A SID without an owner beside one with an owner follows `route`; the player of 1.8 routes every voice whose table runs there. */
export function routeSharedFilter(code: string): string {
  return code.includes("\nft_shared:\n") ? routeActiveVoices(code, "ft_shared_route") : code;
}

/**
 * The start of a table whose instrument (Y) is not that of the voice, `ft_carry`. Runs after `addLastingFilterTables`.
 * With `mixed` a SET also changes the values that the filter holds while its `filter.owner` is silent. They end with the
 * next note without a table, which sets `v_ftlen` to 0. A SET that names a table starts it.
 */
export function addFilterCarriers(code: string, mixed: boolean): string {
  code = patch(code, "ft_start:\n  ldy v_inst,x\n", "ft_start:\n  ldy v_inst,x\nft_carry:\n");
  code = patch(code, "ft_take:\n  ldy v_inst,x\n", "ft_take:\n");
  if (mixed) {
    code = patch(code, "ft_dry:\n  ldy chip_index\n  lda chip_owner,y\n  cmp #$FF\n  bne ft_stop\n", "ft_dry:\n  ldy chip_index\n  lda chip_owner,y\n  cmp #$FF\n  bne ft_end\n");
    code = patch(code, "ft_stop:\n", "ft_end:\n  lda #0\n  sta v_ftlen,x\nft_stop:\n");
    code = patch(code, "  bne set_change\n", `  bne set_change
  ldy chip_index
  lda chip_owner,y
  cmp #$FF
  beq set_start
  lda v_ftlen,x
  beq set_start
  ldy #0
  lda (ptr),y
  and #${SET_TABLE_BIT}
  beq set_change
set_start:
`);
  }
  return code.includes("set_ft_running:\n") ? patch(code, "set_ft_running:\n", "set_ft_running:\n  ldy set_inst\n") : code;
}

/** Makes the tick of the filter table read the copies of `ft_take`. Runs after the page selection, which is part of them. */
export function readLastingFilterTables(code: string): string {
  const section = (from: string, to: string, change: (text: string) => string): void => {
    const start = code.indexOf(from), end = code.indexOf(to, start);
    if (start < 0 || end < 0) throw new Error("SIDSOURCE player code changed: the filter table tick was not found");
    code = code.slice(0, start) + change(code.slice(start, end)) + code.slice(end);
  };
  section("\nft_take:\n", "  rts\n", (text) => text.replace("  sta g_ftpg\n", "  sta v_ftpg,x\n"));
  section("\nft_tick:\n", "\nft_write:\n", (text) => text.replace(/\bi_(ftlen|ftlp|ftst|ftpg),y/g, "v_$1,x"));
  return code;
}

/**
 * The step columns of the filter-table extensions: `ft_route` holds the `$D417` routing bits of a step with `route`
 * (local channel n is bit n-1) and `ft_v3` the `$D418` bit 7 of a step with `voice3_off`; $FF keeps the previous value.
 */
export function filterStepColumns(steps: SidSourceRegisterTable["steps"], used: { route: boolean; voice3Off: boolean }): Array<[string, number[]]> {
  return [
    ...(used.route ? [["ft_route", steps.map((step) => step.route === undefined ? 0xff
      : step.route.reduce((bits, channel) => bits | (1 << (channel - 1)), 0))] as [string, number[]]] : []),
    ...(used.voice3Off ? [["ft_v3", steps.map((step) => step.voice3Off === undefined ? 0xff : step.voice3Off ? 0x80 : 0)] as [string, number[]]] : []),
  ];
}

/** The cycles that `holdSetFilterValues` adds in a call to each voice with a filter table, step entry and `set` included. */
export const SET_HOLD_CYCLES = 30;
export const SET_HOLD_VARIABLE = "ftkeep";

/** The bits of a SET filter mask that write a value which a step of a filter table names too. */
export const SET_VALUE_BITS = 0x37;
/** The bit of a SET filter mask that starts a filter table. */
const SET_TABLE_BIT = 0x08;

/** Whether a step of a filter table holds for more than one call, and so writes its values again. */
export function holdsFilterSteps(tables: ReadonlyArray<SidSourceRegisterTable | undefined>): boolean {
  return tables.some((table) => table?.steps.some((step) => (step.frames ?? 1) > 1));
}

/**
 * A step writes its values in every call that it lasts. After a `set` of one of them (`v_ftkeep`) the rest of that step
 * only adds: the next step, and an attack, write their values again. Bit 7 of `v_ftkeep` is a set of `voice3_off`, which
 * belongs to the SID and not to the voice, so a step writes it again unless this voice has set it.
 */
export function holdSetFilterValues(code: string, voice3Off: boolean): string {
  const start = code.includes("\nft_carry:\n") ? "ft_carry:\n" : "ft_start:\n";
  code = patch(code, start, start + "  lda #0\n  sta v_ftkeep,x\n");
  code = patch(code, "ft_next:\n  sta v_ftpos,x\n", "ft_next:\n  sta v_ftpos,x\n  lda #0\n  sta v_ftkeep,x\n  lda v_ftpos,x\n");
  code = patch(code, "ft_step:\n", "ft_step:\n  lda v_ftkeep,x\n  bne ft_kept\n");
  code = patch(code, "  lda ft_add,y\n  beq ft_set\n", "  lda ft_add,y\n  beq ft_set\nft_adds:\n");
  return `${code}
ft_kept:
${voice3Off ? `  bmi ft_kept_v3
  lda ft_v3,y
  cmp #$FF
  beq ft_kept_v3
  eor g_vol
  and #$80
  eor g_vol
  sta g_vol
ft_kept_v3:
` : ""}  lda ft_add,y
  bne ft_kept_add
  rts
ft_kept_add:
  jmp ft_adds
`;
}

function patch(code: string, find: string, replace: string): string {
  if (!code.includes(find)) throw new Error(`SIDSOURCE player code changed: the filter-table patch point ${JSON.stringify(find.split("\n")[0])} was not found`);
  return code.split(find).join(replace);
}

/**
 * Adds `route` and `voice3_off` to the filter-table player code. Applied to the finished player text, so it patches
 * both the shared filter globals and the `filter.owner` variant. Without either extension the code is returned as is.
 *
 * - `route` is per voice. A note start resets it to "none" ($FF), like the resonance and type defaults; a step with a
 *   route stores it and a step without one keeps it. `$D417` takes the table route when one is set, otherwise the 1.x
 *   routing (the voices that run a filter table, or the static route of `filter.owner`).
 * - `voice3_off` is chip-global state in bit 7 of `g_vol`, default 0. A step with `voice3_off` sets or clears the bit;
 *   nothing else changes it (a note start does not, and the volume command keeps it). Every `$D418` write of the
 *   player already includes `g_vol` (the filter-table globals, the static filter path, the unfiltered volume write and
 *   the soft-volume mixer, which keeps the high nibble), so the bit holds until a step changes it, also through rests
 *   and on voices without a table. With several voices that run such tables, the step that runs last wins.
 */
export function addFilterStepExtensions(code: string, used: { route: boolean; voice3Off: boolean }): string {
  if (!used.route && !used.voice3Off) return code;
  if (used.route) code = patch(code, "  lda #$10\n  sta v_fttype,x\n", "  lda #$10\n  sta v_fttype,x\n  lda #$FF\n  sta v_ftroute,x\n");
  code = patch(code, "ft_keep_type:\n", `ft_keep_type:\n${used.route ? `  lda ft_route,y
  cmp #$FF
  beq ft_keep_route
  sta v_ftroute,x
ft_keep_route:
` : ""}${used.voice3Off ? `  lda ft_v3,y
  cmp #$FF
  beq ft_keep_v3
  eor g_vol
  and #$80
  eor g_vol
  sta g_vol
ft_keep_v3:
` : ""}`);
  if (used.route) {
    if (code.includes("ft_res_set:\n  ora chip_route,y\n")) {
      code = patch(code, "ft_res_set:\n  ora chip_route,y\n", `ft_res_set:
  sta t_hi
  lda v_ftroute,x
  bpl ft_route_table
  lda chip_route,y
ft_route_table:
  ora t_hi
`);
    } else {
      code = routeActiveVoices(code, "ft_route_table");
    }
  }
  // The volume command replaces the volume and keeps bit 7: (new ^ g_vol) & $7F ^ g_vol.
  if (used.voice3Off) code = patch(code, "c_vol:\n  jsr fetch\n  sta g_vol\n", "c_vol:\n  jsr fetch\n  eor g_vol\n  and #$7F\n  eor g_vol\n  sta g_vol\n");
  return code;
}
