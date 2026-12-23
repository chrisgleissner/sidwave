// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// More than 255 steps per table kind. The player reads a step as `lda column,y`, which reaches 256 steps. With paged
// tables every column is a run of 256-byte pages, the table of one instrument lies inside one page, and the page
// number is put into the high byte of the instruction before it runs. Scores that fit into one page keep the plain
// code and its bytes.

export const TABLE_PAGE_STEPS = 255;
export const MAX_TABLE_PAGES = 16;
export const MAX_TABLE_STEPS_TOTAL = TABLE_PAGE_STEPS * MAX_TABLE_PAGES;
/** Cycles per call and voice that the page selection of one table kind adds. */
export const PAGED_TABLE_CYCLES = 140;

export interface PagedTables<T> { pages: T[][]; page: number[]; starts: number[] }

/**
 * Places tables on pages. Equal runs of steps are stored once per page; a table goes to the page where it adds the
 * fewest steps. Long tables go first.
 */
export function layOutPages<T>(tables: readonly (readonly T[])[], groups: readonly string[] = []): PagedTables<T> {
  const pages: T[][] = [];
  const keys: string[][] = [];
  const page = tables.map(() => 0);
  const starts = tables.map(() => 0);
  const order = tables.map((_, i) => i).sort((a, b) => tables[b]!.length - tables[a]!.length || a - b);
  for (const i of order) {
    const table = tables[i]!;
    if (!table.length) continue;
    const own = table.map((row) => `${groups[i] ?? ""}${JSON.stringify(row)}`);
    let best: { page: number; at: number; extra: number } | undefined;
    for (let p = 0; p <= pages.length; p += 1) {
      const have = keys[p] ?? [];
      let at = have.findIndex((_, s) => s + own.length <= have.length && own.every((key, k) => have[s + k] === key));
      let extra = 0;
      if (at < 0) {
        let overlap = Math.min(own.length - 1, have.length);
        while (overlap > 0 && !own.slice(0, overlap).every((key, k) => have[have.length - overlap + k] === key)) overlap -= 1;
        at = have.length - overlap;
        extra = own.length - overlap;
      }
      if (have.length + extra <= TABLE_PAGE_STEPS && (!best || extra < best.extra)) best = { page: p, at, extra };
      if (best?.extra === 0) break;
    }
    // A table longer than a page cannot be placed; the caller reports the total.
    if (!best) { pages.push([...table]); keys.push(own); page[i] = pages.length - 1; continue; }
    (pages[best.page] ??= []).push(...table.slice(table.length - best.extra));
    (keys[best.page] ??= []).push(...own.slice(own.length - best.extra));
    page[i] = best.page;
    starts[i] = best.at;
  }
  return { pages, page, starts };
}

/** ORA selects a page only when a column starts at a multiple of its size; other page counts would leave large gaps and use ADC. */
export function pagesNeedAdd(pages: number): boolean {
  return (pages & (pages - 1)) !== 0;
}

/** The columns of a paged kind, one 256-byte page per table page. `tight` leaves no gap before them and needs ADC for the page. */
export function pagedColumn(name: string, values: number[][], push: (name: string, values: number[]) => void, align: (line: string) => void, tight = false): void {
  align(`.align ${tight || pagesNeedAdd(values.length) ? 256 : 256 * values.length}`);
  push(name, values.flatMap((page, i) => i === values.length - 1 ? page : [...page, ...Array(256 - page.length).fill(0)]));
}

/** True when the code after `index` sets the carry flag before anything can read it. */
function carryIsDead(lines: readonly string[], index: number): boolean {
  for (let i = index + 1; i < lines.length; i += 1) {
    const op = /^  ([a-z]{3})\b/.exec(lines[i]!)?.[1];
    if (op && ["clc", "sec", "cmp", "cpx", "cpy", "asl", "lsr"].includes(op)) return true;
    if (!op || !["lda", "ldx", "ldy", "sta", "stx", "sty", "and", "ora", "eor", "tax", "tay", "txa", "tya", "inc", "dec", "inx", "iny", "dex", "dey"].includes(op)) return false;
  }
  return false;
}

/** Rewrites the player code of one kind (`wt`, `pt` or `ft`) to select the page of the running instrument. */
export function pageTableCode(asm: string, prefix: string, columns: ReadonlySet<string>, add = false): string {
  let label = 0;
  const lines = asm.split("\n").flatMap((line, index, all) => {
    const start = new RegExp(`^  (lda|adc) i_${prefix}st,y(.*)$`).exec(line);
    if (start) {
      const load = [`  lda i_${prefix}pg,y`, `  sta g_${prefix}pg`];
      return start[1] === "lda" ? [...load, line] : ["  pha", ...load, "  pla", line];
    }
    const access = new RegExp(`^  (lda|adc|and|ora|eor|cmp|sbc) (${prefix}_\\w+),y(.*)$`).exec(line);
    if (!access || !columns.has(access[2]!)) return [line];
    const at = `${prefix}pg_${label += 1}`;
    const keepCarry = add && (["adc", "sbc"].includes(access[1]!) || !carryIsDead(all, index));
    const select = add ? [...(keepCarry ? ["  php"] : []), "  clc", `  lda g_${prefix}pg`, `  adc #>${access[2]}`, `  sta ${at}+2`, ...(keepCarry ? ["  plp"] : [])]
      : [`  lda g_${prefix}pg`, `  ora #>${access[2]}`, `  sta ${at}+2`];
    return access[1] === "lda" ? [...select, `${at}:`, line] : ["  pha", ...select, "  pla", `${at}:`, line];
  });
  return lines.join("\n");
}
