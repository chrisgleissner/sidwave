// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// SIDWave 1.8 compile, scores with `player.steady_writes`: the registers of a voice are kept in a copy in memory. As long as a
// wavetable step holds and the pulse table stands, the calculation gives the values that the copy already has. The player
// then only counts the wait of the voice and the calls of the step, which takes about a third of the time. For the other
// voices it keeps the number of the wavetable step until the step ends, and it writes the copy without a pointer.

/** Variables of a voice that the calculation may set: they follow from the note and the table step alone. */
const DERIVED = new Set(["v_ctrl", "v_lflo", "v_lfhi"]);
/** Subroutines of the calculation that keep nothing for the next call, apart from the pulse table, whose counter is checked. */
const PURE = new Set(["pt_tick", "tune_lo", "tune_hi", "select_tuning", "tune_prepare_sub"]);
const ADDS = "  cmp #5\n  bne vr_not_hold\n";
const LOOKUP = "\nvr_wt_on:\n";
const NUMBER = "  lda wt_number,y\n  tay\n";
/** The output of a voice: frequency, pulse width, envelope and at last the control register. */
const OUTPUT = `  ldy voff,x\n${["f_lo", "f_hi", "v_pwlo,x", "v_pwhi,x", "", "v_ad,x", "v_sr,x"].map((from) => from ? `  lda ${from}\n  sta (sid_io),y\n` : "").join("  iny\n")}  dey\n  dey\n  lda v_ctrl,x\n  sta (sid_io),y\n`;
const DIRECT = `  ldy v_copy,x\n${["f_lo", "f_hi", "v_pwlo,x", "v_pwhi,x", "v_ctrl,x", "v_ad,x", "v_sr,x"].map((from, register) => `  lda ${from}\n  sta sid_copy+${register},y\n`).join("")}`;

/**
 * Keeps what a step of the pulse table adds, or that it only sets the pulse width, so that the calls after its first one do
 * not look the step up again. Code that is not known is returned unchanged.
 */
function keepPulseSteps(asm: string, voices: number): string {
  const fraction = asm.includes("  adc pt_frac,y\n"), wraps = asm.includes("  beq pt_nowrap\n");
  const patches: Array<[string, string]> = [
    ["\npt_next:\n  sta v_ptpos,x\n", "\npt_next:\n  sta v_ptpos,x\n  pha\n  lda #0\n  sta v_ptkept,x\n  pla\n"],
    ["\npt_current:\n", `
pt_current:
  lda v_ptkept,x
  beq pt_lookup
  cmp #$40
  bne pt_kept
  rts
pt_kept:
  clc
${fraction ? "  lda v_ptfrac,x\n  adc v_ptaddfrac,x\n  sta v_ptfrac,x\n" : ""}  lda v_pwlo,x
  adc v_ptaddlo,x
  sta t_lo
${wraps ? "  lda v_ptkept,x\n  bmi pt_kept_wrap\n" : ""}  lda v_pwhi,x
  adc v_ptaddhi,x
  jmp pt_range
${wraps ? "pt_kept_wrap:\n  lda v_pwhi,x\n  adc v_ptaddhi,x\n  jmp pt_turn\n" : ""}pt_lookup:
`],
    // A step that sets the pulse width gives the same value in each of its calls.
    ["  sta v_pwhi,x\n  rts\npt_write:\n", "  sta v_pwhi,x\n  lda v_ptleft,x\n  cmp #2\n  bcc pt_set_done\n  lda #$40\n  sta v_ptkept,x\npt_set_done:\n  rts\npt_write:\n"],
    ...(wraps ? [["  beq pt_nowrap\n  pla\n  and #$0F\n", "  beq pt_nowrap\n  lda #$80\n  jsr pt_keep\n  pla\npt_turn:\n  and #$0F\n"],
    ["\npt_nowrap:\n  pla\n", "\npt_nowrap:\n  lda #1\n  jsr pt_keep\n  pla\npt_range:\n"]] as Array<[string, string]> : [["  adc pt_hi,y\n  bmi pt_min\n", "  adc pt_hi,y\n  pha\n  lda #1\n  jsr pt_keep\n  pla\npt_range:\n  bmi pt_min\n"]] as Array<[string, string]>),
    ["\npt_start:\n", `
pt_keep:
  sta vs_moves+1
  lda v_ptleft,x
  cmp #2
  bcc pt_keep_done
  lda vs_moves+1
  sta v_ptkept,x
${["lo", "hi", ...(fraction ? ["frac"] : [])].map((part) => {
    // In a table of several pages the instruction before has the page of the step.
    const page = new RegExp(`(ptpg_\\d+):\\n {2}adc pt_${part},y`).exec(asm)?.[1];
    return `${page ? `  lda ${page}+2\n  sta pt_keep_${part}+2\n` : ""}pt_keep_${part}:\n  lda pt_${part},y\n  sta v_ptadd${part},x\n`;
  }).join("")}pt_keep_done:
  rts
pt_start:
`],
    ["\nchip_index: .res 1\n", `\nv_ptkept: .byte ${new Array<number>(voices).fill(0).join(",")}\nv_ptaddlo: .res ${voices}\nv_ptaddhi: .res ${voices}\n${fraction ? `v_ptaddfrac: .res ${voices}\n` : ""}chip_index: .res 1\n`],
    // An event can give the voice another instrument.
    ["\nv_seq:\n", "\nv_seq:\n  lda #0\n  sta v_ptkept,x\n"],
  ];
  if (!patches.every(([from]) => asm.split(from).length === 2)) return asm;
  return patches.reduce((code, [from, to]) => code.replace(from, () => to), asm);
}

/** Adds the short way for voices whose registers start at `offsets` in the copy. Code in which more than the tables can move a voice is returned unchanged. */
export function skipStillVoices(asm: string, offsets: readonly number[]): string {
  const single = (text: string): boolean => asm.split(text).length === 2;
  const pulse = asm.includes("\npt_tick:\n");
  const patches: Array<[string, string]> = [
    ["\nvoice:\n  dec v_wait,x\n  beq v_seq\n  jmp v_regs\n",
      "\nvoice:\n  dec v_wait,x\n  beq v_seq\n  lda v_busy,x\n  beq vs_still\n  jmp v_regs\nvs_still:\n  ldy v_inst,x\n  jmp va_done\n"],
    ["\nv_seq:\n", "\nv_seq:\n  lda #$80\n  sta v_busy,x\n"],
    ["\nv_regs:\n", "\nv_regs:\n  lda #0\n  sta vs_moves\n"],
    ["\nvr_after_write:\n", `\nvr_after_write:\n  lda vs_moves\n${pulse ? "  ora v_ptleft,x\n" : ""}  sta v_busy,x\n`],
    ["\nva_wt_load:\n", "\nva_wt_load:\n  lda #$80\n  sta v_busy,x\n"],
    ["\nchip_index: .res 1\n", `\nvs_moves: .byte 0,0\nv_busy: .byte ${offsets.map(() => "$80").join(",")}\nv_step: .res ${offsets.length}\nv_copy: .byte ${offsets.join(",")}\nchip_index: .res 1\n`],
  ];
  if (!patches.every(([from]) => single(from)) || !single("\nva_slide:\nva_vib:\nva_pw:\nva_done:\n")) return asm;
  const work = asm.slice(asm.indexOf("\nv_regs:\n"), asm.indexOf("\nvr_after_write:\n"));
  const moves = [...work.matchAll(/^ {2}(?:st[axy]|inc|dec|asl|lsr|rol|ror) (v_\w+)/gm)].some(([, name]) => !DERIVED.has(name!));
  const calls = [...work.matchAll(/^ {2}jsr (\w+)/gm)].some(([, name]) => !PURE.has(name!));
  if (moves || calls || (work.includes("  cmp #5\n") && !single(ADDS))) return asm;
  // Bit 7 of `v_busy` says that the step has changed since its number was looked up.
  // With several pages of steps the instrument selects one of them first.
  const page = /\nvr_wt_on:\n((?: {2}lda [^\n]+\n {2}sta g_wdpg\n)?)/.exec(asm)?.[1] ?? "";
  const contents = single(NUMBER) ? NUMBER : `${NUMBER}  lda wd_ctrl,y\n`;
  if (single(LOOKUP) && single(contents)) patches.push(
    [LOOKUP, `${LOOKUP}  lda v_busy,x\n  bmi vs_lookup\n${page}  ldy v_step,x\n  jmp vs_known\nvs_lookup:\n`],
    [contents, contents.replace(NUMBER, "  lda wt_number,y\n  sta v_step,x\n  tay\nvs_known:\n")]);
  // With the length in the dictionary, the number is known as soon as the step starts.
  const load = "  tay\n  lda wd_frames,y\n  sta v_wtleft,x\nva_return:\n";
  if (single(LOOKUP) && single(contents) && single(load)) {
    patches.push([load, `  sta v_step,x\n${load}`]);
    patches.splice(patches.findIndex(([from]) => from === "\nva_wt_load:\n"), 1, ["\nva_wt_load:\n", "\nva_wt_load:\n  lda #1\n  sta v_busy,x\n"]);
  }
  if (single(OUTPUT)) patches.push([OUTPUT, DIRECT]);
  // While only the pulse width moves, its table and its two registers are all the work.
  if (pulse && asm.includes(`  jsr pt_tick\n${OUTPUT}`)) {
    patches.push(
      ["  beq vs_still\n  jmp v_regs\nvs_still:\n", `  beq vs_still
  cmp #2
  beq vs_pulse
  jmp v_regs
vs_pulse:
  jsr pt_tick
  ldy v_copy,x
  lda v_pwlo,x
  sta sid_copy+2,y
  lda v_pwhi,x
  sta sid_copy+3,y
  lda v_ptleft,x
  bne vs_still
  sta v_busy,x
vs_still:
`],
      ["  lda vs_moves\n  ora v_ptleft,x\n  sta v_busy,x\n", "  lda vs_moves\n  bne vs_busy\n  lda v_ptleft,x\n  beq vs_busy\n  lda #2\nvs_busy:\n  sta v_busy,x\n"]);
  }
  let code = asm;
  for (const [from, to] of patches) code = code.replace(from, () => to);
  // A step that adds to the frequency moves the voice in every call.
  return keepPulseSteps(code.replace(ADDS, `${ADDS}  inc vs_moves\n`), offsets.length);
}
