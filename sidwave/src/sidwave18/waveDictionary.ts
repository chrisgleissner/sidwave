// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// SIDWave 1.8 compile: a dictionary for wavetable steps. A step takes up to eight bytes (control register, note, mode,
// length and a frequency for each video standard), and large scores repeat few different steps thousands of times. With
// a dictionary the table keeps two bytes per step, the number of its content and its length, and each content is stored
// once. More than 255 contents are split into pages; all steps of one table use the same page.

export const WAVE_DICTIONARY_PAGE = 255;
/** Pages of 255 steps that a wavetable kind with a dictionary can have. */
export const MAX_DICTIONARY_TABLE_PAGES = 32;
/** Bytes that a dictionary has to save before it is used; the code for it takes about this much. */
const LEAST_SAVING = 64;
/** Cycles per call and voice of the second lookup. */
export const WAVE_DICTIONARY_CYCLES = 10;

export interface WaveDictionary<R> {
  /** The step contents per page. */
  pages: R[][];
  /** The page of each table, and the content numbers of its steps. */
  page: number[];
  numbers: number[][];
}

/** Collects the contents of all steps; `columns` is the number of bytes of a step without a dictionary. Returns nothing when it would not save memory. */
export function buildWaveDictionary<R>(tables: ReadonlyArray<readonly R[]>, content: (row: R) => string, columns: number): WaveDictionary<R> | undefined {
  const pages: R[][] = [];
  const known: Array<Map<string, number>> = [];
  const page = tables.map(() => 0);
  const numbers: number[][] = tables.map(() => []);
  const seen = new Map<string, number>();
  let steps = 0;
  const order = tables.map((_, i) => i).sort((a, b) => tables[b]!.length - tables[a]!.length || a - b);
  for (const i of order) {
    const table = tables[i]!;
    if (!table.length) continue;
    const keys = table.map(content);
    const distinct = new Map(keys.map((key, k) => [key, table[k]!]));
    // Equal tables use the same page, so that their steps can still be shared.
    const same = seen.get(JSON.stringify(keys));
    let best = same === undefined ? undefined : { at: same, extra: 0 };
    for (let p = 0; p <= pages.length && best?.extra !== 0; p += 1) {
      const have = known[p] ?? new Map<string, number>();
      const extra = [...distinct.keys()].filter((key) => !have.has(key)).length;
      if (have.size + extra <= WAVE_DICTIONARY_PAGE && (!best || extra < best.extra)) best = { at: p, extra };
    }
    // A table has at most 255 steps, so an empty page always takes it.
    if (!best) return undefined;
    const map = (known[best.at] ??= new Map());
    const rows = (pages[best.at] ??= []);
    for (const [key, row] of distinct) if (!map.has(key)) { map.set(key, rows.length); rows.push(row); }
    if (same === undefined) { seen.set(JSON.stringify(keys), best.at); steps += table.length; }
    page[i] = best.at;
    numbers[i] = keys.map((key) => map.get(key)!);
  }
  const contents = pages.reduce((sum, rows) => sum + rows.length, 0);
  return steps * (columns - 2) - contents * (columns - 1) >= LEAST_SAVING ? { pages, page, numbers } : undefined;
}

/**
 * The dictionary with the length of a step as a part of its content, if that fits into one page: then one lookup gives
 * everything. With several pages the player has to select the page once more, so they are used only when `short` says that
 * the memory is short, and when the dictionary takes less memory than `untimed` and the column of lengths.
 */
export function buildTimedWaveDictionary<R>(tables: ReadonlyArray<readonly R[]>, content: (row: R) => string, columns: number, short = false, untimed?: WaveDictionary<R>): WaveDictionary<R> | undefined {
  const dictionary = buildWaveDictionary(tables, content, columns + 1);
  if (!dictionary || dictionary.pages.length === 1) return dictionary;
  if (!short) return undefined;
  const size = ({ pages }: WaveDictionary<R>, width: number): number => pages.length * WAVE_DICTIONARY_PAGE * width;
  const lengths = tables.reduce((sum, table) => sum + table.length, 0);
  return !untimed || size(dictionary, columns + 1) < size(untimed, columns) + lengths ? dictionary : undefined;
}

/**
 * For `buildTimedWaveDictionary`: the player takes the length of a step from its content. `ov_step`, which asks whether the
 * step sets the waveform, always runs behind that and finds the number of the content in Y.
 */
export function timedDictionaryCode(asm: string, paged = false): string {
  // The page of the contents belongs to the instrument, whose number has to go to Y for a moment.
  const select = paged ? "  pha\n  ldy v_inst,x\n  lda i_wdst,y\n  pla\n" : "";
  return asm.replace(/ {2}lda wt_frames,y\n/g, `  lda wt_number,y\n${select}  tay\n  lda wd_frames,y\n`).replace("  lda wt_setw,y\n", "  lda wd_setw,y\n");
}

/**
 * Lets the player read the contents through the dictionary: the step gives the number, and the columns `wd_...` replace
 * `wt_...` for everything but the length. With `paged`, the page of the instrument is selected first (see `pageTableCode`).
 * With `oneStandard` the frequencies are the same for PAL and NTSC and are stored once.
 */
export function waveDictionaryCode(asm: string, paged: boolean, oneStandard: boolean): string {
  const read = /( {2}lda i_wtst,y\n {2}clc\n {2}adc v_wtpos,x\n {2}tay\n)( {2}lda wt_ctrl,y\n)/g;
  if ([...asm.matchAll(read)].length !== 1) throw new Error("the player no longer reads the wavetable step in one place");
  return asm.replace(read, `${paged ? "  lda i_wdst,y\n" : ""}$1  lda wt_number,y\n  tay\n$2`)
    .replace(/\bwt_(ctrl|note|mode|raw_(?:pal|ntsc)_(?:lo|hi)),y/g, (_, column: string) => `wd_${oneStandard ? column.replace("ntsc", "pal") : column},y`);
}
