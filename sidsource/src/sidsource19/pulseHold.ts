// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDSource Player Exception.
// SIDSource 1.9 compile: `set: { pulsetable: pause }` and `pulsetable: continue`. Both hold the running pulse table for one
// call. With `continue` a note of another instrument goes on with the table, so the voice keeps what the player needs of it.

/** Stream opcode of `set: { pulsetable: pause }`: the running pulse table stands still in this call. */
export const PULSE_PAUSE_OPCODE = 0xf6;
/** Cycles of that command, and of the start of a note when an instrument continues the table of another one. */
export const PULSE_PAUSE_CYCLES = 95, PULSE_CONTINUE_CYCLES = 80;

/** What a voice keeps of the instrument whose table runs. */
const KEPT = ["ptlen", "ptlp", "ptst", "ptpg", "ptreset"] as const;

/** The variables of a voice: the pause of this call, the calls that were left when the table stopped, and the table. */
export function pulseHoldVariables(holds: boolean, continues: boolean): string[] {
  return [...(holds || continues ? ["ptstop"] : []), ...(continues ? ["ptheld", ...KEPT] : [])];
}

/** The column `i_ptkeep`: 1 keeps the pulse width at the attack, bit 7 also keeps the table. */
export function pulseKeepColumn(instruments: ReadonlyArray<{ pulseGoesOn?: true; pulsetable?: { continue?: boolean } }>): number[] {
  return instruments.map(({ pulseGoesOn, pulsetable }) => pulseGoesOn ? 0x80 : Number(pulsetable?.continue === true));
}

function patch(code: string, from: string, to: string): string {
  if (code.split(from).length !== 2) throw new Error(`SIDSOURCE player code changed: the patch point ${JSON.stringify(from)} of the pulse table was not found once`);
  return code.replace(from, () => to);
}

const TAKE = "pt_take:\n  ldy v_inst,x\n";

/** Adds both to the finished player code of a score with pulse tables. `resets` says that a table with `reset: false` is there. */
export function addPulseHold(code: string, pauses: boolean, continues: boolean, resets: boolean): string {
  // The calls that are left are not 0 while the table runs, so they also mark the pause.
  code = patch(code, "\npt_running:\n", "\npt_running:\n  lda v_ptstop,x\n  beq pt_goes\n  lda #0\n  sta v_ptstop,x\n  rts\npt_goes:\n");
  if (pauses) code += "\nc_ptpause:\n  lda v_ptleft,x\n  sta v_ptstop,x\n  jmp v_read\n";
  if (!continues) return code;
  // A table that starts has nothing held. One that stops keeps the calls that are left in its step.
  code = patch(code, "  sta v_ptpos,x\n  ldy v_inst,x\n  lda i_ptlen,y\n  beq pt_stop\n", "  sta v_ptpos,x\n  lda #0\n  sta v_ptheld,x\n  sta v_ptleft,x\n  jsr pt_take\n  lda v_ptlen,x\n  beq pt_stop\n");
  code = patch(code, "\npt_stop:\n", "\npt_stop:\n  lda v_ptleft,x\n  beq pt_stopped\n  sta v_ptheld,x\npt_stopped:\n");
  const set = "  lda #$FF\n  sta v_ptpos,x\n  lda #1\n  sta v_ptleft,x\n";
  if (code.includes(set)) code = patch(code, set, `  jsr pt_take\n${set}`);
  if (resets) {
    code = patch(code, "  cmp v_ptinst,x\n  bne pt_reseed\n  rts\n", "  cmp v_ptinst,x\n  bne pt_reseed\n  jmp pt_resume\n");
    code = patch(code, "pt_maybe_stop:\n  ldy v_inst,x\n  lda i_ptreset,y\n", "pt_maybe_stop:\n  lda v_ptreset,x\n");
    // `tables_end: hard_restart` of the sounding note also stops a continued table with `reset: false`.
    if (code.includes("\nte_restart:\n")) code = patch(code, "\nte_restart:\n  ldy v_inst,x\n", `
te_restart:
  ldy v_inst,x
  lda i_ends,y
  and #$48
  cmp #$40
  bne te_resets
  jsr pt_stop
  ldy v_inst,x
te_resets:
`);
  }
  code = patch(code, "\npt_start:\n", `
pt_resume:
  lda v_ptleft,x
  bne pt_resumed
  lda v_ptheld,x
  sta v_ptleft,x
  lda #0
  sta v_ptheld,x
  lda v_ptleft,x
pt_resumed:
  rts
pt_start:
  ldy v_inst,x
  lda i_ptkeep,y
  bpl pt_own
  jsr pt_resume
  sta v_ptstop,x
  rts
pt_own:
`);
  return code;
}

/** Adds the routine that copies the table of an instrument. The page of the table is selected later, here as in the tick. */
export function addPulseTake(code: string, resets: boolean): string {
  return patch(code, "\npt_resume:\n", `
${TAKE}  lda i_ptlen,y
  sta v_ptlen,x
  lda i_ptlp,y
  sta v_ptlp,x
  lda i_ptst,y
  sta v_ptst,x
${resets ? "  lda i_ptreset,y\n  sta v_ptreset,x\n" : ""}  rts
pt_resume:
`);
}

/** Makes the tick of the pulse table read the copies of `pt_take`. Runs after the page selection, which is part of them. */
export function readKeptPulseTables(code: string): string {
  const section = (from: string, to: string, change: (text: string) => string): void => {
    const start = code.indexOf(from), end = code.indexOf(to, start);
    if (start < 0 || end < 0) throw new Error("SIDSOURCE player code changed: the pulse table tick was not found");
    code = code.slice(0, start) + change(code.slice(start, end)) + code.slice(end);
  };
  section(`\n${TAKE}`, "  rts\n", (text) => text.replace("  sta g_ptpg\n", "  sta v_ptpg,x\n"));
  section("\npt_tick:\n", "\npt_write:\n", (text) => text.replace(/\bi_(ptlen|ptlp|ptst|ptpg),y/g, "v_$1,x"));
  return code;
}
