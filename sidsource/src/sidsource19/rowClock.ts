// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDSource Player Exception.
// SIDSource 1.9 compile: `row_pause`. The player counts the calls of the rows beside the note streams. The pitch movement and
// the pulse tables read from that clock whether a call is their pause.

import { SidSourceValidationError, type ParsedSidSource, type SidSourceTempoGrid } from "../sidsource.js";
import type { TimelineClock } from "../sidSourceForm.js";
import { entryGrid } from "../sidsource16/clock.js";

/** Player calls from `start` to `end` on one grid: the lengths of the rows, used in turn, and the pause of the pitch. */
export interface RowSpan { start: number; end: number; rows: number[]; pitch?: number }

/** Calls without rows. A row of one call has no pause. */
const NO_ROWS = [1];

function rowSpan(grid: SidSourceTempoGrid | undefined, start: number, end: number, speed: number): RowSpan {
  return { start, end, rows: grid ? grid.frames.map((frames) => Math.round(frames * speed)) : NO_ROWS,
    ...(grid?.rowPause ? { pitch: grid.rowPause.pitch } : {}) };
}

const pausesRows = (doc: ParsedSidSource): boolean => Boolean(doc.features19?.["tempo.row_pause"] || doc.features19?.["instrument.row_pause"]);

/** The rows of a timeline, or nothing in a score without `row_pause`. */
export function timelineRows(doc: ParsedSidSource, clock: TimelineClock): { rows?: RowSpan[] } {
  if (!pausesRows(doc)) return {};
  return { rows: clock.sections.map(({ section, startBeat }, i) => rowSpan(entryGrid(doc, section), clock.frameAt(startBeat),
    i + 1 < clock.sections.length ? clock.frameAt(clock.sections[i + 1]!.startBeat) : Infinity, doc.speed)) };
}

/** The rows of a track. They start again at the loop target, see `clockSpans`. */
export function trackRows(doc: ParsedSidSource, grid: SidSourceTempoGrid | undefined): { rows?: RowSpan[] } {
  return pausesRows(doc) ? { rows: [rowSpan(grid, 0, Infinity, doc.speed)] } : {};
}

/** One song of the player: for each voice its rows, the calls of its first pass and the call that it loops to. */
export interface RowVoice { rows?: RowSpan[]; total: number; loopFrame: number }

/** A part of a clock in the player. `next` follows it; a part that repeats itself counts whole rounds of its rows. */
interface ClockSpan { calls: number; rows: number[]; pitch?: number; next: number }

const MAX_SPAN_CALLS = 0xffff;
const sum = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0);
/** The most calls that one span counts, in whole rounds of its rows. */
const wholeRounds = (rows: readonly number[]): number => Math.floor(MAX_SPAN_CALLS / sum(rows)) * sum(rows);
const sameRows = (a: RowSpan, b: RowSpan): boolean => a.pitch === b.pitch && a.rows.join() === b.rows.join();

/** The spans of one clock, the shortest way to say them. The rows start again at the loop target. A clock that never changes is one span without a length. */
function clockSpans({ rows = [{ start: 0, end: Infinity, rows: NO_ROWS }], total, loopFrame }: RowVoice): ClockSpan[] {
  const parts: RowSpan[] = [];
  const whole = ({ start, end, rows: lengths }: RowSpan): boolean => (end - start) % sum(lengths) === 0;
  const cut = rows.flatMap((span) => span.start < loopFrame && span.end > loopFrame ? [{ ...span, end: loopFrame }, { ...span, start: loopFrame }] : [span])
    .map((span) => ({ ...span, end: Math.min(span.end, total) })).filter(({ start, end }) => end > start);
  if (cut.every((span) => sameRows(span, cut[0]!) && whole(span))) return [{ calls: 0, rows: cut[0]!.rows, ...(cut[0]!.pitch === undefined ? {} : { pitch: cut[0]!.pitch }), next: 0 }];
  for (const span of cut) {
    const last = parts[parts.length - 1];
    if (last && span.start !== loopFrame && whole(last) && sameRows(last, span)) last.end = span.end;
    else parts.push({ ...span });
  }
  const spans: ClockSpan[] = [];
  let loop = 0;
  for (const { start, end, rows: lengths, pitch } of parts) {
    if (start === loopFrame) loop = spans.length;
    const most = wholeRounds(lengths);
    for (let left = end - start; left > 0; left -= most) spans.push({ calls: Math.min(left, most), rows: lengths, ...(pitch === undefined ? {} : { pitch }), next: spans.length + 1 });
  }
  spans[spans.length - 1]!.next = loop;
  return spans;
}

/** What the player needs to know of the rows. */
export interface RowClocks {
  /** Each song: the clock of each voice, and the first span of each clock. */
  songs: Array<{ voices: number[]; first: number[] }>;
  clocks: number;
  spans: ClockSpan[];
  /** A value of the clock that is no pause of anything. */
  idle: number;
  pitch: boolean;
  pulse: boolean;
}

/** The value of the clock in the call that `row_pause` names: the calls that are left in the row, or 255 in its first call. 0 is no pause. */
export const pauseCall = (pause: number | undefined): number => pause === undefined ? 0 : pause || 255;

/** Lays out the clocks of all songs. Nothing when no row can have a pause that is used. */
export function rowClocks(songs: ReadonlyArray<readonly RowVoice[]>, pulsePauses: readonly number[]): RowClocks | undefined {
  const spans: ClockSpan[] = [];
  const placed = songs.map((voices) => {
    const known: string[] = [], first: number[] = [];
    const fallback = voices.find(({ rows }) => rows);
    const numbers = voices.map((voice) => {
      const own = clockSpans(voice.rows || !fallback ? voice : fallback), key = JSON.stringify(own);
      if (!known.includes(key)) {
        const base = spans.length;
        known.push(key);
        first.push(base);
        spans.push(...own.map((span) => ({ ...span, next: span.next + base })));
      }
      return known.indexOf(key);
    });
    return { voices: numbers, first };
  });
  const clocks = Math.max(...placed.map(({ first }) => first.length));
  for (const { first } of placed) while (first.length < clocks) first.push(first[0]!);
  const pitches = spans.flatMap(({ pitch }) => pitch ?? []);
  if (!pitches.length && !pulsePauses.length) return undefined;
  // Only a clock that is alone and never changes needs no count of its calls.
  if (songs.length > 1 || spans.length > 1) for (const span of spans) span.calls ||= wholeRounds(span.rows);
  const rowBytes = sum([...new Set(spans.map(({ rows }) => rows.join()))].map((rows) => rows.split(",").length));
  if (spans.length > 255 || rowBytes > 255) throw new SidSourceValidationError("$.tempo", "row_pause allows at most 255 changes of the grid in one file; use fewer tempo changes");
  const used = new Set([...pitches, ...pulsePauses]);
  let idle = 1;
  while (used.has(idle)) idle += 1;
  return { songs: placed, clocks, spans, idle, pitch: pitches.length > 0, pulse: pulsePauses.length > 0 };
}

/** Cycles of the clocks in a call, at most: the start of a row, and behind a change of the grid also of a span. */
export const rowClockCycles = ({ clocks, spans }: RowClocks): number => spans[0]!.calls ? 205 * clocks : 75;

/** Cycles with which a voice looks whether its pitch and its pulse table have a pause. */
export const ROW_PAUSE_CYCLES = { pitch: 19, pulse: 27 };

function replaceOnce(code: string, from: string, to: string): string {
  if (code.split(from).length !== 2) throw new Error(`SIDSOURCE player code changed: the patch point ${JSON.stringify(from)} of row_pause was not found once`);
  return code.replace(from, () => to);
}

/**
 * Adds the clock to the finished player code. The pitch moves behind the output of a call, for the next call, so the clock
 * runs one call ahead: `rr_next` belongs to the next call and `rr_call` to the present one. `column` writes values that
 * can differ between the songs.
 */
export function addRowClocks(code: string, plan: RowClocks, column: (label: string, values: number[][]) => string): string {
  const { clocks, spans, idle } = plan, x = clocks > 1 ? ",x" : "", y = clocks > 1 ? ",y" : "";
  const fixed = !spans[0]!.calls;
  // Each list of rows is stored once.
  const lengths: number[] = [], lists = new Map<string, number>();
  for (const { rows } of spans) if (!lists.has(rows.join())) { lists.set(rows.join(), lengths.length); lengths.push(...rows); }
  const from = spans.map(({ rows }) => lists.get(rows.join())!), to = spans.map(({ rows }, i) => from[i]! + rows.length);
  const long = lengths.some((length) => length > 255), single = lengths.includes(1);
  const pitch = fixed ? `#${pauseCall(spans[0]!.pitch)}` : `rr_pause${y}`;
  const clock = clocks > 1 ? "  ldy rr_of,x\n" : "", instrument = clocks > 1 ? "  ldy v_inst,x\n" : "";
  const moves = !code.includes("\nva_slide:\nva_vib:\nva_pw:\n"), slides = code.includes("\nvr_fs_add:\n");
  const usesPitch = plan.pitch && (moves || slides), usesPulse = plan.pulse && code.includes("\npt_running:\n");
  if (!usesPitch && !usesPulse) return code;
  if (usesPitch && moves) {
    code = replaceOnce(code, "\nva_slide:\n", `\nva_slide:\n${clock}  lda rr_next${y}\n  cmp ${pitch}\n  bne va_moves\n${instrument}  jmp va_pw\nva_moves:\n${instrument}`);
  }
  if (usesPitch && slides) {
    code = replaceOnce(code, "\nvr_fs_add:\n", `\nvr_fs_add:\n${clock}  lda rr_next${y}\n  cmp ${pitch}\n  bne vr_fs_moves\n  jmp vr_fs_done\nvr_fs_moves:\n${instrument}`);
  }
  // A table that starts acts in any call. The pause of the instrument holds a table that runs already.
  if (usesPulse) {
    code = replaceOnce(code, "\npt_running:\n", `\npt_running:\n  lda v_ptpos,x\n  cmp #$FF\n  beq pt_in_row\n  ldy v_inst,x\n  lda i_ptrow,y\n${clock}  cmp rr_call${y}\n  bne pt_in_row\n  rts\npt_in_row:\n`);
  }
  // Past the jumps that `play` begins with, and past the change of the memory, which the sender of the registers looks for.
  const label = ["play_tick_run", "play_run", "play_tick", "play"].find((name) => code.includes(`\n${name}:\n`))!;
  const bank = "  lda $01\n  pha\n  lda #$36\n  sta $01\n", entry = `\n${label}:\n${code.includes(`\n${label}:\n${bank}`) ? bank : ""}`;
  const every = (routine: string): string => clocks > 1 ? `  ldx #${clocks - 1}\n${routine}_all:\n  jsr ${routine}\n  dex\n  bpl ${routine}_all\n` : `  jsr ${routine}\n`;
  code = replaceOnce(code, entry, `${entry}${every("rr_tick")}`);
  code = replaceOnce(code, "\nini_state:\n", `\nini_state:\n${fixed ? `  lda #1\n  sta rr_left\n${long ? "  lda #0\n  sta rr_left_hi\n" : ""}${lengths.length > 1 ? "  lda #0\n  sta rr_row\n" : ""}  jsr rr_tick\n` : every("rr_start")}`);
  const start = fixed ? "" : `
rr_start:
  lda rr_first${x}
rr_load:
  sta rr_span${x}
  tay
  lda rs_lo,y
  sta rr_lo${x}
  lda rs_hi,y
  sta rr_hi${x}
  lda rs_from,y
  sta rr_row${x}
${usesPitch ? `  lda rs_pause,y\n  sta rr_pause${x}\n` : ""}  lda #1
  sta rr_left${x}
${long ? `  lda #0\n  sta rr_left_hi${x}\n  beq rr_count\n` : "  bne rr_count\n"}`;
  const count = fixed ? "" : `  lda rr_lo${x}
  ora rr_hi${x}
  bne rr_count
  ldy rr_span${x}
  lda rs_next,y
  jmp rr_load
rr_count:
  lda rr_lo${x}
  bne rr_low
  dec rr_hi${x}
rr_low:
  dec rr_lo${x}
`;
  const wrap = fixed ? `  iny\n  cpy #${lengths.length}\n  bcc rr_keep\n  ldy #0\nrr_keep:\n  sty rr_row\n`
    : `  iny\n  tya\n  ldy rr_span${x}\n  cmp rs_to,y\n  bcc rr_keep\n  lda rs_from,y\nrr_keep:\n  sta rr_row${x}\n`;
  const row = fixed && lengths.length === 1 ? `  lda #${lengths[0]! & 255}\n  sta rr_left\n${long ? `  lda #${lengths[0]! >> 8}\n  sta rr_left_hi\n` : ""}`
    : `  ldy rr_row${x}\n  lda rr_len,y\n  sta rr_left${x}\n${long ? `  lda rr_len_hi,y\n  sta rr_left_hi${x}\n` : ""}${wrap}`;
  const firstCall = single && !(fixed && lengths.length === 1) ? `  lda rr_left${x}\n${long ? `  cmp #1\n  bne rr_first_call\n  lda rr_left_hi${x}\n` : "  cmp #1\n"}  beq rr_idle\nrr_first_call:\n` : "";
  // Only a row of more than 255 calls needs a second byte. Its pause is at most 254 calls before the next row.
  const down = long ? `  lda rr_left${x}
  bne rr_left_low
  dec rr_left_hi${x}
rr_left_low:
  dec rr_left${x}
  lda rr_left_hi${x}
  bne rr_idle
  lda rr_left${x}
  beq rr_new
  cmp #$FF
  bne rr_store
rr_idle:
  lda #${idle}
  bne rr_store
rr_new:
` : `  dec rr_left${x}\n  bne rr_same\n`;
  return `${code}${start}
rr_tick:
${usesPulse ? `  lda rr_next${x}\n  sta rr_call${x}\n` : ""}${count}${down}${row}${firstCall}  lda #$FF
${long ? "" : `  bne rr_store\n${firstCall ? `rr_idle:\n  lda #${idle}\n  bne rr_store\n` : ""}rr_same:\n  lda rr_left${x}\n`}rr_store:
  sta rr_next${x}
  rts
${["left", ...(long ? ["left_hi"] : []), "next", ...(usesPulse ? ["call"] : []), ...(fixed && lengths.length === 1 ? [] : ["row"]),
    ...(fixed ? [] : ["span", "lo", "hi", ...(usesPitch ? ["pause"] : [])])].map((name) => `rr_${name}: .byte ${new Array<number>(clocks).fill(0).join(",")}`).join("\n")}
${fixed && lengths.length === 1 ? "" : `rr_len: .byte ${lengths.map((length) => length & 255).join(",")}\n${long ? `rr_len_hi: .byte ${lengths.map((length) => length >> 8).join(",")}\n` : ""}`}${fixed ? "" : `${column("rr_first", plan.songs.map(({ first }) => first))}
${clocks > 1 ? `${column("rr_of", plan.songs.map(({ voices }) => voices))}\n` : ""}rs_lo: .byte ${spans.map(({ calls }) => calls & 255).join(",")}
rs_hi: .byte ${spans.map(({ calls }) => calls >> 8).join(",")}
rs_next: .byte ${spans.map(({ next }) => next).join(",")}
rs_from: .byte ${from.join(",")}
rs_to: .byte ${to.join(",")}
${usesPitch ? `rs_pause: .byte ${spans.map(({ pitch: pause }) => pauseCall(pause)).join(",")}\n` : ""}`}`;
}
