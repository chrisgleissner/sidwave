// SPDX-License-Identifier: GPL-2.0-or-later
// SIDSource 1.9: `continue` and `delay` of a filter table (doc/specs/0004-filter-tables-that-go-on.md).
//
// `delay`: an attack only notes the table (`ft_start`); the voice starts it after the commands of the call in which the
// delay is over, or in front of a `set` in that call. Until then the older tables go on. `continue`: the table starts from
// the present filter: the values of the table that drives now. Of a driver that has not made its first step yet, only the
// values that a `set` gave it count (`v_ftgot`, the bits of a SET filter mask); the others are the last ones that a table
// wrote to the chip (`g_pf*`, one of each for a SID).

import { patch } from "../sidsource16/player.js";
import type { SidSourceRegisterTable } from "../sidsource.js";

/** `long`: a `delay` that one byte does not count. */
export interface FilterStarts { continues: boolean; delays: boolean; long: boolean }

/** A delayed table waits `delay` calls and the call of its attack: 1 to 255 calls first, then rounds of 255. */
const firstRound = (delay: number) => delay % 255 + 1;
const moreRounds = (delay: number) => Math.floor(delay / 255);

export function filterStarts(tables: ReadonlyArray<SidSourceRegisterTable | undefined>): FilterStarts {
  return { continues: tables.some((table) => table?.continue), delays: tables.some((table) => table?.delay), long: tables.some((table) => moreRounds(table?.delay ?? 0) > 0) };
}

export function filterStartVariables({ continues, delays, long }: FilterStarts): string[] {
  return [...(continues ? ["ftgot"] : []), ...(delays ? ["ftwait", "ftnext"] : []), ...(long ? ["ftrounds"] : [])];
}

/** The last filter of each SID. The route has bit 7 set, because 0 means that no table has written yet. */
export const PRESENT_FILTER = ["g_pflo", "g_pfhi", "g_pfres", "g_pftype", "g_pfroute"] as const;

/** Instrument columns: how long a delayed table waits, and whether a table continues. */
export function filterStartColumns(tables: ReadonlyArray<SidSourceRegisterTable | undefined>): Array<[string, number[]]> {
  const { continues, delays, long } = filterStarts(tables);
  return [
    ...(delays ? [["i_ftwait", tables.map((table) => table?.delay ? firstRound(table.delay) : 0)] as [string, number[]]] : []),
    ...(long ? [["i_ftrounds", tables.map((table) => moreRounds(table?.delay ?? 0))] as [string, number[]]] : []),
    ...(continues ? [["i_ftcont", tables.map((table) => Number(table?.continue === true))] as [string, number[]]] : []),
  ];
}

/** Cycles of a call: for each voice with `delay`, for each SID with `continue`, for the start behind a delay, and for taking the present filter over. */
export const FILTER_DELAY_CYCLES = 12;
export const PRESENT_FILTER_CYCLES = 75;
export const FILTER_START_CYCLES = 300;
export const FILTER_CONTINUE_CYCLES = 330;

/** `chips`: the player has several SIDs. `owners`: a SID can have a `filter.owner`. Runs after `addFilterCarriers`. */
export function addFilterStarts(code: string, { continues, delays, long }: FilterStarts, chips: boolean, owners: boolean): string {
  if (delays) {
    code = patch(code, "ft_start:\n  ldy v_inst,x\n", `ft_start:\n  ldy v_inst,x\n${long ? "  lda i_ftrounds,y\n  sta v_ftrounds,x\n" : ""}  lda i_ftwait,y\n  sta v_ftwait,x\n  beq ft_carry\n  tya\n  sta v_ftnext,x\n  rts\nft_due:\n  ldy v_ftnext,x\n${code.includes("\nft_carry:\n") ? "" : "ft_carry:\n"}`);
    code = patch(code, "v_regs:\n", `v_regs:
  lda v_ftwait,x
  beq v_not_due
  dec v_ftwait,x
  bne v_not_due
${long ? `  lda v_ftrounds,x
  beq v_due
  dec v_ftrounds,x
  lda #255
  sta v_ftwait,x
  bne v_not_due
v_due:
` : ""}  jsr ft_due
v_not_due:
`);
    // The first call of a hard restart cancels a table that waits.
    for (const label of ["c_hr:\n", "c_restart:\n"]) if (code.includes(`\n${label}`)) code = patch(code, `\n${label}`, `\n${label}  lda #0\n  sta v_ftwait,x\n`);
    if (code.includes("\nc_set:\n")) code = patch(code, "\nc_set:\n", `\nc_set:\n  lda v_ftwait,x\n  cmp #1\n  bne set_not_due\n${long ? "  lda v_ftrounds,x\n  bne set_not_due\n" : ""}  dec v_ftwait,x\n  jsr ft_due\nset_not_due:\n`);
  }
  if (code.includes("\nset_carried:\n")) {
    // A SET that names a table cancels the one that waits. One with values has them in this call already, so that a table of
    // another voice can continue from them.
    code = patch(code, "  lda set_mask\n  clc\n  adc ptr\n", "  ldy #0\n  lda (ptr),y\n  and #8\n  sta set_table\n  lda set_mask\n  clc\n  adc ptr\n");
    code = patch(code, "  jsr ft_carry\n  jmp v_read\n", `  jsr ft_carry
  lda set_table
  beq set_holds
${delays ? "  lda #0\n  sta v_ftwait,x\n" : ""}  jmp v_read
set_table: .byte 0
set_holds:
${continues ? "  jsr ft_tick\n" : ""}  jmp v_read
`);
    if (delays && code.includes("set_ft_running:\n")) code = patch(code, "set_ft_running:\n", "set_ft_running:\n  lda #0\n  sta v_ftwait,x\n");
  }
  if (!continues) return code;
  const chip = (text: string) => chips ? text.replace(/(g_pf\w+)/g, "$1,y") : text;
  const index = chips ? "  ldy chip_index\n" : "";
  const keep = (route: string) => chip(`${index}  lda v_cutlo,x
  sta g_pflo
  lda v_cuthi,x
  sta g_pfhi
  lda v_ftres,x
  sta g_pfres
  lda v_fttype,x
  sta g_pftype
  lda v_ftroute,x
${route}  ora #$80
  sta g_pfroute
`);
  const drives = "  lda v_ftnewer,x\n  and g_ftactive\n  bne ft_next_voice\n";
  if (code.includes(drives)) code = patch(code, drives, drives + keep("  bpl ft_wrote_route\n  lda g_ftactive\nft_wrote_route:\n"));
  // An owner writes its values also before its first table, which then starts from the fixed ones.
  if (code.includes("\nft_hold:\n")) code = patch(code, "\nft_hold:\n", `\nft_hold:\n  lda v_ftgot,x\n  beq ft_unused\n${keep("")}ft_unused:\n`);
  // A start reads the present filter before it ends a table, and takes it over after the values of a new table are set.
  code = patch(code, "  beq ft_dry\n  jsr ft_take\n", "  beq ft_dry\n  jsr ft_take\n  lda i_ftcont,y\n  sta fc_used\n  beq ft_fresh\n  jsr ft_present\nft_fresh:\n");
  code = patch(code, "  sta v_ftleft,x\n  rts\nft_dry:\n", "  sta v_ftleft,x\n  lda #0\n  sta v_ftgot,x\n  lda fc_used\n  bne ft_adopt\n  rts\nft_dry:\n");
  code = patch(code, "ft_next:\n  sta v_ftpos,x\n", "ft_next:\n  sta v_ftpos,x\n  lda #$FF\n  sta v_ftgot,x\n  lda v_ftpos,x\n");
  const fields = ["set_fields:\n", "set_filter:\n"].find((label) => code.includes(`\n${label}`));
  if (fields) code = patch(code, `\n${fields}  jsr fetch\n  sta set_mask\n`, `\n${fields}  jsr fetch\n  sta set_mask\n` + "  lda set_mask\n  and #$17\n  sta fc_set\n  ora v_ftgot,x\n  sta v_ftgot,x\n");
  // A SET that moves the running table to one with `continue` has its own values beside the present filter.
  if (code.includes("set_ft_running:\n")) code = patch(code, "  ldy set_inst\n  jsr ft_take\n", "  ldy set_inst\n  jsr ft_take\n  lda i_ftcont,y\n  beq set_ft_moved\n  jsr ft_present\n  txa\n  tay\n  lda fc_set\n  jsr fc_take\n  jsr ft_adopt\nset_ft_moved:\n");
  const voices = chips
    ? { first: "  ldy chip_last\n", next: "  cpy chip_first\n  beq fc_known\n  dey\n  jmp fc_voice\n" }
    : { first: "  ldy #2\n", next: "  dey\n  bpl fc_voice\n  rts\n" };
  const owned = owners ? "  ldy chip_index\n  lda chip_owner,y\n  cmp #$FF\n  bne fc_known\n" : "";
  return `${code}
ft_present:
${chip(`${index}  lda g_pfroute
  beq fc_first
  cmp #$FF
  beq fc_named
  and #$7F
fc_named:
  sta fc_route
  lda g_pflo
  sta fc_lo
  lda g_pfhi
  sta fc_hi
  lda g_pfres
  sta fc_res
  lda g_pftype
  sta fc_type
`)}  jmp fc_driver
fc_first:
  sta fc_lo
  lda #4
  sta fc_hi
  lda #$80
  sta fc_res
  lda #$10
  sta fc_type
  lda #$FF
  sta fc_route
fc_driver:
${owned}${voices.first}fc_voice:
  lda vbit,y
  and g_ftactive
  beq fc_next
  lda v_ftnewer,y
  and g_ftactive
  beq fc_drives
fc_next:
${voices.next}fc_drives:
  lda v_ftgot,y
fc_take:
  sta fc_got
  lsr fc_got
  bcc fc_no_cutoff
  lda v_cutlo,y
  sta fc_lo
  lda v_cuthi,y
  sta fc_hi
fc_no_cutoff:
  lsr fc_got
  bcc fc_no_resonance
  lda v_ftres,y
  sta fc_res
fc_no_resonance:
  lsr fc_got
  bcc fc_no_type
  lda v_fttype,y
  sta fc_type
fc_no_type:
  lsr fc_got
  lsr fc_got
  bcc fc_known
  lda v_ftroute,y
  bpl fc_routed
  lda g_ftactive
fc_routed:
  sta fc_route
fc_known:
  rts
ft_adopt:
  lda fc_lo
  sta v_cutlo,x
  lda fc_hi
  sta v_cuthi,x
  lda fc_res
  sta v_ftres,x
  lda fc_type
  sta v_fttype,x
  lda fc_route
  sta v_ftroute,x
  lda #$FF
  sta v_ftgot,x
  rts
fc_used: .byte 0
fc_got: .byte 0
fc_set: .byte 0
fc_lo: .byte 0
fc_hi: .byte 0
fc_res: .byte 0
fc_type: .byte 0
fc_route: .byte 0
`;
}
