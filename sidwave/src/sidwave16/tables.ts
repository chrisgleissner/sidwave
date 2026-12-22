// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// SIDWave 1.6 compile: named tables, references, jumps (spec "Named tables, references and jumps") and the filter-table
// extensions (spec "Filter: low-pass + band-pass, per-step routing and voice-3 mute").

import { SidwaveValidationError, type ParsedSidwave, type Sidwave16Feature, type SidwaveRegisterTable, type SidwaveTableKind,
  type SidwaveTableRef } from "../sidwave.js";

/** The 1.6 constructs that `linearizeTables` and the filter-table player code compile. */
export const TABLE_FEATURES: readonly Sidwave16Feature[] = ["tables", "tableRef", "jump", "lowpassBandpass", "route", "voice3Off"];

const KINDS: readonly SidwaveTableKind[] = ["wavetable", "pulsetable", "filtertable"];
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
}

/** A linearised table: steps without jumps and one loop target, as the 1.5 compiler expects. */
export interface LinearTable {
  steps: Step[];
  loop?: number;
  reset?: boolean;
  wrap?: boolean;
  continue?: boolean;
}

const isJump = (step: Step): step is { jump: { use?: string; step: number } } => step.jump !== undefined;
const isRef = (field: unknown): field is SidwaveTableRef =>
  typeof field === "object" && field !== null && !Array.isArray(field) && (field as Record<string, unknown>).use !== undefined;

/** The table of `kind` that an instrument holds itself (not through a reference), or undefined. */
function ownTable(doc: ParsedSidwave, kind: SidwaveTableKind, name: string): Source | undefined {
  const inst = doc.instruments[name];
  const field = inst?.[kind];
  if (field === undefined || isRef(field)) return undefined;
  if (kind === "wavetable") return { id: `instrument:${name}`, steps: field as Step[], ...(inst!.loop === undefined ? {} : { loop: Number(inst!.loop) }) };
  const table = field as SidwaveRegisterTable;
  return { id: `instrument:${name}`, steps: table.steps, loop: table.loop, reset: table.reset, wrap: table.wrap, continue: table.continue };
}

/**
 * The table that `use: name` means: a table of `doc.tables`, or the table of an instrument, following instrument
 * references to the instrument that holds the steps. The parser has checked that every name exists and that the
 * references do not form a cycle.
 */
function resolveName(doc: ParsedSidwave, kind: SidwaveTableKind, name: string, path: string): Source {
  const seen = new Set<string>();
  for (let current = name; ;) {
    const table = doc.tables?.[kind]?.[current];
    if (table && Object.prototype.hasOwnProperty.call(doc.tables![kind], current)) {
      const register = table as SidwaveRegisterTable;
      return { id: `table:${current}`, steps: table.steps as Step[], loop: table.loop, reset: register.reset, wrap: register.wrap, continue: register.continue };
    }
    const own = ownTable(doc, kind, current);
    if (own) return own;
    const field = doc.instruments[current]?.[kind];
    if (!isRef(field) || seen.has(current)) throw new SidwaveValidationError(path, `use ${JSON.stringify(name)}: no ${kind} named ${JSON.stringify(name)}`);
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
function linearize(doc: ParsedSidwave, kind: SidwaveTableKind, start: Source, step: number, path: string): LinearTable {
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
      if (jumps.has(key)) throw new SidwaveValidationError(path, "jump cycle without a timed step: a loop must contain at least one step with frames or calls");
      jumps.add(key);
      if (current.jump.use !== undefined) {
        const target = resolveName(doc, kind, current.jump.use, path);
        if (kind === "pulsetable" && !!target.wrap !== !!start.wrap) {
          throw new SidwaveValidationError(path, `the jump into ${JSON.stringify(current.jump.use)} joins tables with different wrap; a linearised pulse table has one wrap`);
        }
        if (kind !== "wavetable" && (target.reset !== false) !== (start.reset !== false)) {
          throw new SidwaveValidationError(path, `the jump into ${JSON.stringify(current.jump.use)} joins tables with different reset; a linearised ${kind} has one reset`);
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
    throw new SidwaveValidationError(path, `after linearisation the ${kind} tables need ${steps.length} steps; the player holds ${MAX_TABLE_STEPS}`);
  }
  return { steps, ...(loop === undefined ? {} : { loop }), ...(start.reset === undefined ? {} : { reset: start.reset }), ...(start.wrap ? { wrap: true } : {}), ...(start.continue ? { continue: true } : {}) };
}

/**
 * The linearised table that a reference `{ use, step }` of `kind` plays. Also for the table references of `set`
 * (they switch a voice to the same steps an instrument with this reference would play).
 */
export function linearizeReference(doc: ParsedSidwave, kind: SidwaveTableKind, ref: SidwaveTableRef, path: string): LinearTable {
  return linearize(doc, kind, resolveName(doc, kind, ref.use, path + ".use"), ref.step, path);
}

/**
 * Seam T. Called by `arrangeAll` in sidwaveCompiler.ts before anything is arranged, once per arrangement pass.
 *
 * Returns `doc` itself when the document has no tables, references or jumps (rule A); the filter extensions
 * (`lowpass+bandpass`, `route`, `voice3_off`) need no rewrite here, the filter-table player code compiles them (see
 * `addFilterStepExtensions`). Otherwise it returns a copy whose instruments hold plain 1.5 tables: every table field
 * that is a reference or contains a jump is replaced by its linearised steps, the wavetable's loop moves to the
 * instrument's `loop` (as for a 1.5 wavetable), and `doc` is not changed.
 */
export function linearizeTables(doc: ParsedSidwave): ParsedSidwave {
  const features = doc.features16;
  if (!features || (features.tables === undefined && features.tableRef === undefined && features.jump === undefined)) return doc;
  const instruments: ParsedSidwave["instruments"] = Object.create(null);
  for (const [name, inst] of Object.entries(doc.instruments)) {
    let result = inst;
    for (const kind of KINDS) {
      const field = inst[kind];
      if (field === undefined) continue;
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
        result[kind] = { steps: table.steps, loop: table.loop, ...(table.reset === undefined ? {} : { reset: table.reset }), ...(table.wrap ? { wrap: true } : {}), ...(table.continue ? { continue: true } : {}) };
      }
    }
    instruments[name] = result;
  }
  return { ...doc, instruments };
}

/** Which filter-table step extensions the instruments of an arrangement use. */
export function filterStepExtensions(tables: ReadonlyArray<SidwaveRegisterTable | undefined>): { route: boolean; voice3Off: boolean } {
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

/**
 * The step columns of the filter-table extensions: `ft_route` holds the `$D417` routing bits of a step with `route`
 * (local channel n is bit n-1) and `ft_v3` the `$D418` bit 7 of a step with `voice3_off`; $FF keeps the previous value.
 */
export function filterStepColumns(steps: SidwaveRegisterTable["steps"], used: { route: boolean; voice3Off: boolean }): Array<[string, number[]]> {
  return [
    ...(used.route ? [["ft_route", steps.map((step) => step.route === undefined ? 0xff
      : step.route.reduce((bits, channel) => bits | (1 << (channel - 1)), 0))] as [string, number[]]] : []),
    ...(used.voice3Off ? [["ft_v3", steps.map((step) => step.voice3Off === undefined ? 0xff : step.voice3Off ? 0x80 : 0)] as [string, number[]]] : []),
  ];
}

function patch(code: string, find: string, replace: string): string {
  if (!code.includes(find)) throw new Error(`SIDWAVE player code changed: the filter-table patch point ${JSON.stringify(find.split("\n")[0])} was not found`);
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
      code = patch(code, "  lda v_ftres,x\n  ora g_ftactive\n", `  lda v_ftroute,x
  bpl ft_route_table
  lda g_ftactive
ft_route_table:
  ora v_ftres,x
`);
    }
  }
  // The volume command replaces the volume and keeps bit 7: (new ^ g_vol) & $7F ^ g_vol.
  if (used.voice3Off) code = patch(code, "c_vol:\n  jsr fetch\n  sta g_vol\n", "c_vol:\n  jsr fetch\n  eor g_vol\n  and #$7F\n  eor g_vol\n  sta g_vol\n");
  return code;
}
