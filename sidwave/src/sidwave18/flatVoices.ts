// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// SIDWave 1.8 compile, scores for several SIDs with `player.steady_writes`: the player checks each voice with its own code
// instead of a loop over the SIDs and their voices. A voice that only waits then takes about 30 cycles per call instead of
// 80, and the loop over the SIDs is not needed at all. Tunes that are called 400 times per second need this to fit at 1 MHz.

/**
 * The loop over the SIDs of a player without filter commands or an end of the song. The first group is there when the loop
 * writes the volume. Otherwise global tables do, whose calls are the second group.
 */
const LOOP = /\n {2}lda sid_io\n {2}pha\n {2}lda sid_io\+1\n {2}pha\n {2}ldx #0\nplay_chip:\n {2}stx chip_index\n {2}jsr chip_base\n {2}lda chip_g_vol,x\n {2}sta g_vol\n\s*lda chip_first_slot,x\n {2}sta chip_first\n {2}clc\n {2}adc #2\n {2}sta chip_last\n {2}ldx chip_first\nplay_channel:\n {2}lda voice_live,x\n {2}beq play_channel_next\n {2}jsr voice\nplay_channel_next:\n {2}cpx chip_last\n {2}beq play_chip_mix\n {2}inx\n {2}bne play_channel\nplay_chip_mix:\n {2}ldx chip_index\n\s*lda g_vol\n( {2}ldy #\$18\n {2}sta \(sid_io\),y\n)?play_chip_next:\n {2}lda g_vol\n {2}sta chip_g_vol,x\n {2}inx\n {2}cpx #\d\n {2}beq play_chips_done\n {2}jmp play_chip\nplay_chips_done:\n((?: {2}jsr gt\d*_tick\n)*) {2}pla\n {2}sta sid_io\+1\n {2}pla\n {2}sta sid_io\n/;
const BUSY = "\n  cmp #2\n  beq vs_pulse\n";
const STEP = "  dec v_wtleft,x\n  bne va_return\n";
const KNOWN = /\nv_regs:\n {2}lda #0\n {2}sta vs_moves\n {2}lda v_note,x\nvr_note:\n {2}sta tmp\n {2}ldy v_inst,x\n {2}lda i_wtlen,y\n {2}bne vr_wt_on\n {2}jmp vr_plain_note\nvr_wt_on:\n {2}lda v_busy,x\n {2}bmi vs_lookup\n((?: {2}lda [^\n]+\n {2}sta g_wdpg\n)?) {2}ldy v_step,x\n {2}jmp vs_known\n/;
const TABLE = "\nva_done:\n  lda i_wtlen,y\n  beq va_return\n";
const VOLUME = "\nc_vol:\n  jsr fetch\n  sta g_vol\n";

/** Registers of one SID in the copy that the player sends. */
const REGISTERS = 25;

/** The page of a step that `php` and `plp` keep apart from its place in the page. A table does not cross a page, so there is no carry. The sum of the page has none either. */
const PAGED = / {2}lda i_(wt|pt)pg,y\n {2}sta g_\1pg\n {2}lda i_\1st,y\n {2}clc\n {2}adc v_\1pos,x\n {2}tay\n {2}php\n {2}clc\n {2}lda g_\1pg\n {2}adc #>(\w+)\n {2}sta (\w+)\+2\n {2}plp\n/g;
const PULSE_STEP = /\npt_next:\n {2}sta v_ptpos,x\n {2}pha\n {2}lda #0\n {2}sta v_ptkept,x\n {2}pla\n {2}clc\n {2}pha\n {2}lda i_ptpg,y\n {2}sta g_ptpg\n {2}pla\n {2}adc i_ptst,y\n {2}tay\n {2}php\n {2}clc\n {2}lda g_ptpg\n {2}adc #>(\w+)\n {2}sta (\w+)\+2\n {2}plp\n/;
/** With several pages of steps a label before the first instruction receives the page, so this is the form with one page. */
const CONTROL = "\nvs_known:\n  lda wd_ctrl,y\n  pha\n  lda v_wtleft,x\n  bne vr_wt_active\n  pla\n  and v_rowbits,x\n";
const ACTIVE = "  jmp vr_wt_ctrl\nvr_wt_active:\n  pla\nvr_wt_ctrl:\n";
const ENVELOPE = "  lda v_ad,x\n  sta sid_copy+5,y\n  lda v_sr,x\n  sta sid_copy+6,y\n";

/** Leaves the registers of a global table alone while its step holds them. Undefined for code that is not known. */
const tableTick = (name: string) => (asm: string): string | undefined => {
  const from = [`  lda ${name}_left\n  bne ${name}_run\n`, `\n${name}_run:\n  dec ${name}_left\n  lda ${name}_mode\n  lsr\n  bcc ${name}_write\n`, `\n${name}_write:\n`];
  const to = [`  lda ${name}_left\n  beq ${name}_step_ends\n  dec ${name}_left\n  lda ${name}_mode\n  lsr\n  bcs ${name}_moves\n  rts\n${name}_step_ends:\n`, `${from[1]}${name}_moves:\n`, `${from[2]}  lda #1\n  sta v_volume\n`];
  return from.every((text) => asm.split(text).length === 2) ? from.reduce((code, text, i) => code.replace(text, () => to[i]!), asm) : undefined;
};

const FREQUENCY = "vr_held:\n  lda f_lo\n  sta v_lflo,x\n  lda f_hi\n  sta v_lfhi,x\n  jsr pt_tick\n  ldy v_copy,x\n  lda f_lo\n  sta sid_copy+0,y\n  lda f_hi\n  sta sid_copy+1,y\n";

const CLOCK = /\n {2}lda wt_clock\n {2}bne (\w+)\n((?: {2}[^\n]+\n)+)\1:\n\2/g;
const PULSE_KEPT = "  adc v_ptaddlo,x\n  sta t_lo\n  lda v_pwhi,x\n  adc v_ptaddhi,x\n  jmp pt_range\n";
/** The first call of a step of the pulse table. An instruction can have a label that receives the page of the table. */
const PULSE_FIRST = /( {2}adc pt_lo,y\n) {2}sta t_lo\n( {2}lda v_pwhi,x\n(?:ptpg_\d+:\n)? {2}adc pt_hi,y\n) {2}pha\n {2}lda #1\n {2}jsr pt_keep\n {2}pla\npt_range:\n/;
/** A voice of which only the pulse table moves. */
const PULSE_ONLY = "\nvs_pulse:\n  jsr pt_tick\n", PULSE_LEFT = "  lda v_ptleft,x\n  bne vs_still\n  sta v_busy,x\nvs_still:\n";
const HOLD = "\nvr_hold:\n  lda v_lflo,x\n  sta f_lo\n  lda v_lfhi,x\n  sta f_hi\n  jmp vr_held\n";

/** Shorter ways to the same values for a voice whose step changes. */
function shortenSteps(asm: string): string {
  let code = asm.replace(PAGED, (_, table: string, numbers: string, load: string) =>
    `  lda i_${table}pg,y\n  clc\n  adc #>${numbers}\n  sta ${load}+2\n  lda i_${table}st,y\n  adc v_${table}pos,x\n  tay\n`)
    .replace(PULSE_STEP, (_, numbers: string, load: string) =>
      `\npt_next:\n  sta v_ptpos,x\n  lda #0\n  sta v_ptkept,x\n  lda i_ptpg,y\n  clc\n  adc #>${numbers}\n  sta ${load}+2\n  lda i_ptst,y\n  adc v_ptpos,x\n  tay\n`);
  if ([CONTROL, ACTIVE].every((text) => code.split(text).length === 2)) code = code
    .replace(CONTROL, () => "\nvs_known:\n  lda v_wtleft,x\n  bne vr_wt_active\n  lda wd_ctrl,y\n  and v_rowbits,x\n")
    .replace(ACTIVE, () => "  jmp vr_wt_ctrl\nvr_wt_active:\n  lda wd_ctrl,y\nvr_wt_ctrl:\n");
  // A score for one video standard has the same frequencies on both sides of the question for the clock.
  code = code.replace(CLOCK, (all, label: string, body: string) => code.split(label).length === 3 ? `\n${body}` : all);
  // A pulse width with a high byte of 1 to 14 is in the range, whatever its low byte is. The others take the long way.
  if (code.split(PULSE_KEPT).length === 2) code = code.replace(PULSE_KEPT, () => `  adc v_ptaddlo,x
  sta v_pwlo,x
  lda v_pwhi,x
  adc v_ptaddhi,x
  beq pt_kept_edge
  cmp #$0F
  bcs pt_kept_edge
  sta v_pwhi,x
  rts
pt_kept_edge:
  pha
  lda v_pwlo,x
  sta t_lo
  pla
  jmp pt_range
`).replace(PULSE_FIRST, (_, low: string, high: string) => `${low}  sta v_pwlo,x
${high}  sta v_pwhi,x
  lda v_ptleft,x
  cmp #2
  bcc pt_first_only
  lda #1
  jsr pt_keep
pt_first_only:
  lda v_pwhi,x
  beq pt_kept_edge
  cmp #$0F
  bcs pt_kept_edge
  rts
pt_range:
`);
  // A voice whose pulse table moves has calls left in its step. The calls that are left in a step of the wavetable can come
  // from the instrument before, so the length of the table is checked when they have passed.
  if ([PULSE_ONLY, PULSE_LEFT, "\nfl_table:\n"].every((text) => code.split(text).length === 2)) code = code
    .replace(PULSE_ONLY, () => "\nvs_pulse:\n  jsr pt_running\n")
    .replace(PULSE_LEFT, () => `  lda v_ptleft,x
  bne vs_count
  sta v_busy,x
vs_count:
  lda v_wtleft,x
  beq vs_counted
  dec v_wtleft,x
  bne vs_counted
  ldy v_inst,x
  lda i_wtlen,y
  beq vs_counted
  jmp fl_step
vs_counted:
  rts
vs_still:
`);
  // `v_env` is set in the call of an event.
  if (code.split(ENVELOPE).length === 2) code = code.replace(ENVELOPE, () => `  lda v_env,x\n  beq fl_same_envelope\n${ENVELOPE}fl_same_envelope:\n`);
  // The frequency goes into the copy at once instead of being loaded again behind the pulse table. A step that holds it leaves
  // the copy as it is. The call of an event writes it, because `player.init` and `player.start` also write to the copy.
  if (code.split(FREQUENCY).length === 2) code = code.replace(FREQUENCY, () => "vr_held:\n  ldy v_copy,x\n  lda f_lo\n  sta v_lflo,x\n  sta sid_copy+0,y\n  lda f_hi\n  sta v_lfhi,x\n  sta sid_copy+1,y\nvr_same:\n  jsr pt_tick\n  ldy v_copy,x\n")
    .replace(HOLD, () => `\nvr_hold:\n  lda v_env,x\n  bne vr_hold_event\n  jmp vr_same\nvr_hold_event:\n${HOLD.slice("\nvr_hold:\n".length)}`);
  return code;
}

/** Writes out the loop over `voices` voices behind the code of `skipStillVoices`. Code that is not known is returned unchanged. */
export function flattenVoices(asm: string, voices: number): string {
  const single = (text: string): boolean => asm.split(text).length === 2;
  if (!LOOP.test(asm) || ![BUSY, STEP, TABLE, "\nv_seq:\n", "\nvs_known:\n", "\nini_state:\n"].every(single)) return asm;
  // Commands may only change the volume of a SID, and no voice may end.
  const players = asm.slice(asm.indexOf("\nvoice:\n"), asm.indexOf("\nchip_index: .res 1\n"));
  if (players.length === 0 || /^ {2}(?:st[axy]|dec|inc) voice_live/m.test(asm.slice(asm.indexOf("\nplay:\n")))) return asm;
  if (asm.split("  sta g_vol\n").length !== (single(VOLUME) ? 3 : 2) + Number(/\n {2}lda #15\n {2}sta g_vol\n/.test(asm))) return asm;
  const own = (voice: number): string => `  dec v_wait+${voice}
  beq fl_events${voice}
  lda v_busy+${voice}
  bne fl_busy${voice}
  lda v_wtleft+${voice}
  beq fl_next${voice}
  dec v_wtleft+${voice}
  bne fl_next${voice}
  ldx #${voice}
  ldy v_inst+${voice}
  jsr fl_step
  jmp fl_next${voice}
fl_events${voice}:
  ldx #${voice}
  jsr v_seq
  jmp fl_next${voice}
fl_busy${voice}:
  ldx #${voice}
  jsr fl_busy
fl_next${voice}:
`;
  const [, volume, tables] = LOOP.exec(asm) as unknown as [string, string | undefined, string];
  // Only a command and the steps of global tables change the volume and the filter.
  const names = [...tables.matchAll(/jsr (gt\d*)_tick/g)].map(([, name]) => name!), still = names.every((name) => tableTick(name)(asm) !== undefined), mark = still ? "  lda #1\n  sta v_volume\n" : "";
  // The first call sends the envelopes that the init left and replaces the volume that `player.init` has written.
  const start = `  lda v_start
  beq fl_started
  lda #0
  sta v_start
${volume === undefined ? "" : Array.from({ length: voices / 3 }, (_, chip) => `  lda chip_g_vol+${chip}\n  sta sid_copy+${chip * REGISTERS + 24}\n`).join("")}  lda #1
${Array.from({ length: voices }, (_, voice) => `  sta v_env+${voice}\n`).join("")}${still ? "  sta v_volume\n" : ""}fl_started:
`;
  // The way to a step whose number is known. With several pages of steps the instrument selects one of them.
  const known = KNOWN.exec(asm);
  const list = (value: (voice: number) => number): string => Array.from({ length: voices }, (_, voice) => value(voice)).join(",");
  return shortenSteps(names.reduce((code, name) => still ? tableTick(name)(code)! : code, asm).replace(LOOP, () => `\n${start}${Array.from({ length: voices }, (_, voice) => own(voice)).join("")}${tables}`)
    .replace("\nini_state:\n", () => "\nini_state:\n  lda #1\n  sta v_start\n")
    // A voice without a wavetable that stands still has nothing to count: 3 in `v_busy`.
    .replace(BUSY, () => `
fl_busy:
  cmp #3
  beq fl_done${known ? `
  tay
  bmi fl_calculate${BUSY}  ldy #0
  sty vs_moves
  lda v_note,x
  sta tmp
${known[1] ? `  ldy v_inst,x\n${known[1]}` : ""}  ldy v_step,x
  jmp vs_known
fl_calculate:
` : BUSY}`)
    .replace(TABLE, () => `
va_done:
  lda i_wtlen,y
  bne fl_table
  lda v_busy,x
  bne fl_done
  lda #3
  sta v_busy,x
fl_done:
  rts
fl_table:
`)
    .replace(STEP, () => `${STEP}fl_step:\n`)
    // Only an event changes the envelope, so its registers are sent in the call behind an event.
    .replace("\nv_seq:\n", () => "\nv_seq:\n  lda #1\n  sta v_env,x\n")
    .replace(VOLUME, () => `\nc_vol:\n  jsr fetch\n${volume === undefined ? "" : `  ldy fl_volume,x\n  sta sid_copy,y\n${mark}`}`)
    .replace("\nchip_index: .res 1\n", () => `\nfl_volume: .byte ${list((voice) => Math.floor(voice / 3) * REGISTERS + 24)}\nv_start: .byte 1\n${still ? "v_volume: .byte 1\n" : ""}v_env: .byte ${list(() => 1)}\nchip_index: .res 1\n`));
}
