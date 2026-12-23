// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// SIDWave 1.8 `hard_restart.regate` and `hard_restart.start_level`: what the player does with the gate and the envelope
// within the call of an attack, in front of the usual register writes.
//
// `regate` switches the gate off there, so the note before sounds until then and notes can start in every call. The gate can
// stay off for some time with an envelope of its own, which lowers the level that the attack starts from. `start_level`
// raises it: the gate goes on with the fastest attack, which rises one level in 9 cycles, until the level is reached.

/** The gate goes off and on. */
export const REGATE_OPCODE = 0xf3;
/** The same with attack/decay and sustain/release for the gap, its length and the start level. */
export const REGATEX_OPCODE = 0xf4;
/** The release of this call begins late: turns of the waiting loop with the slowest release before the real one is written. */
export const RELATE_OPCODE = 0xf5;
export const REGATE_CYCLES = 130;
/** Cycles of one turn of a waiting loop, which is also a level of the fastest attack. */
export const REGATE_LOOP_CYCLES = 9;
export const MAX_REGATE_CYCLES = 2_500;
export const MAX_START_LEVEL = 200;

/**
 * Turns of the loop for a gap of `cycles`: the writes around it take about a hundred cycles, and the video chip stops the
 * CPU for a tenth of the time while it shows text.
 */
export const regateTurns = (cycles: number): number => Math.min(255, Math.max(0, Math.round((cycles - 100) / (1.1 * REGATE_LOOP_CYCLES))));

/** Cycles of the command with operands and of its waiting loops. */
export const regatexCycles = (off: number, level: number): number => 420 + REGATE_LOOP_CYCLES * (off + level);

/** Turns of the waiting loop between the slowest release and the gate of an attack that begins late. */
export const LATE_TURNS = 4;

/** Cycles per envelope step for each rate of an attack, a decay and a release. */
const PERIODS = [9, 32, 63, 95, 149, 220, 267, 313, 392, 977, 1954, 3126, 3907, 11_720, 19_532, 31_251];
/** Release rates that a decay can make late: the counter has to pass their period while the player waits. */
export const LATE_RELEASE_RATES = 8;

/** Turns of the waiting loop until the counter of the envelope is past the period of a release. */
export const releaseTurns = (release: number): number => Math.ceil(PERIODS[release]! / REGATE_LOOP_CYCLES) + 1;

/** Cycles from the gate to the sustain level. */
export function sustainAfter(ad: number, sr: number): number {
  let cycles = 255 * PERIODS[ad >> 4]!;
  for (let level = 255; level > (sr >> 4) * 17; level -= 1) cycles += PERIODS[ad & 15]! * (level > 93 ? 1 : level > 54 ? 2 : level > 26 ? 4 : level > 14 ? 8 : level > 6 ? 16 : 30);
  return cycles;
}

const hex = (value: number): string => `$${value.toString(16).toUpperCase().padStart(4, "0")}`;

/** Waits as many turns as A says; the flags are those of A. */
const wait = (label: string): string => `  beq ${label}_done
  sec
${label}:
  sbc #1
  nop
  nop
  bne ${label}
${label}_done:
`;

/** Turns of the waiting loop that switching off the gate of one more voice takes. */
const JOIN_TURNS = 12;

/**
 * Switches off the gate of the later voices of the SID whose attacks come in the same call, before the voice in X waits.
 * The gaps then pass at the same time, and each later voice waits only for what its gap is longer. One after the other,
 * two gaps of 2,200 cycles would last longer than the time between two calls at 400 calls per second.
 */
const joinGaps = (name: string, value: (register: number) => string, store: (register: number) => string): string => `  lda v_rgoff,x
  beq ${name}_off_done
  sta rg_gap
  sta rg_turns
  stx rg_slot
  sty rg_copy
${name}_next:
  inx
  tya
  clc
  adc #7
  tay
  cpy #21
  bcs ${name}_joined
  lda v_regate,x
  bpl ${name}_next
  lda v_rgoff,x
  beq ${name}_next
  sec
  sbc rg_gap
  bcs ${name}_longer
  lda #0
${name}_longer:
  sta v_rgoff,x
${value(4)}  and #$FE
${store(4)}  lda v_rgsr,x
${store(6)}  lda v_rgad,x
${store(5)}  lda rg_turns
  sec
  sbc #${JOIN_TURNS}
  bcs ${name}_shorter
  lda #0
${name}_shorter:
  sta rg_turns
  jmp ${name}_next
${name}_joined:
  ldx rg_slot
  ldy rg_copy
  lda rg_turns
`;

/**
 * The envelope of a gap applies only when the gate stays off for some time. The fast attack of a start level needs the
 * envelope registers that were there before: the envelope counts cycles up to the period of its present rate, and a counter
 * that is past the 9 cycles of the fastest attack goes on to 32768 first. A sustain/release with a slow release therefore
 * delays the attack by 33 ms when it is written before the gate goes on, so it is written after the start level is reached.
 *
 * A note that starts without a gate leaves the routine at once. Its gate goes off with the usual writes, after the envelope:
 * a gate that goes off before a faster release is written keeps the note at its level for 33 ms for the same reason.
 *
 * The routine is for the voice in X; `value` loads what the call is about to write to a register, `store` writes one.
 */
const routine = (name: string, value: (register: number) => string, store: (register: number) => string, join = false): string => `
${name}:
${value(4)}  lsr a
  bcc ${name}_off_now
  asl a
${store(4)}  lda v_regate,x
  bpl ${name}_end
  lda v_rgoff,x
  bne ${name}_gap
  lda v_rgon,x
  bne ${name}_off_done
${name}_gap:
  lda v_rgsr,x
${store(6)}  lda v_rgad,x
${store(5)}${join ? joinGaps(name, value, store) : "  lda v_rgoff,x\n"}${wait(`${name}_off`)}  lda v_rgon,x
  beq ${name}_end
  lda #0
${store(5)}${value(4)}${store(4)}  lda v_rgon,x
${wait(`${name}_on`)}${value(5)}${store(5)}${value(6)}${store(6)}${name}_end:
  lda #0
  sta v_regate,x
  rts
${name}_off_now:
  lda v_regate,x
  cmp #2
  bne ${name}_end
${value(6)}  ora #$0F
${store(6)}${value(4)}${store(4)}  lda v_rgoff,x
${wait(`${name}_late`)}${value(6)}${store(6)}  jmp ${name}_end
`;

/**
 * Adds the two commands and the routine. Without `chips` the voice code calls it before it writes the registers of the
 * voice. With them (`steady_writes`) the registers come from a copy that `steadyWrites` sends, so there is one routine per
 * SID, `rg_run0` and so on, that reads the copy.
 *
 * A gate that a wavetable has switched off before needs no gap. The writes of the call then keep their usual times.
 */
export function addRegate(code: string, channels: number, chips?: readonly number[]): string {
  const commands = "c_gateoff:\n", write = "  ldy voff,x\n  lda f_lo\n";
  if (!code.includes(commands) || !code.includes(write)) throw new Error("SIDWAVE player code changed: the patch points of the gate commands were not found");
  const own: Record<number, string> = { 4: "  lda v_ctrl,x\n", 5: "  lda v_ad,x\n", 6: "  lda v_sr,x\n" };
  const array = (name: string, values: number[]): string => `${name}: .byte ${values.join(",")}\n`;
  const each = (value: (slot: number) => number): number[] => Array.from({ length: channels }, (_, slot) => value(slot));
  const routines = chips
    ? chips.map((address, i) => routine(`rg_run${i}`, (register) => `  lda sid_copy+${25 * i + register},y\n`, (register) => `  sta ${hex(address + register)},y ; steady\n`, true)).join("")
      + ["rg_gap", "rg_turns", "rg_slot", "rg_copy"].map((name) => `${name}: .byte 0\n`).join("")
    : routine("rg_run", (register) => own[register]!, (register) => `  ldy rg_reg${register},x\n  sta (sid_io),y\n`)
      + [4, 5, 6].map((register) => array(`rg_reg${register}`, each((slot) => (slot % 3) * 7 + register))).join("");
  const called = chips ? code : code.replace(write, `  lda v_regate,x\n  beq vr_gated\n  jsr rg_run\nvr_gated:\n${write}`);
  return called.replace(commands, `c_regatex:
  jsr fetch
  sta v_rgad,x
  jsr fetch
  sta v_rgsr,x
  jsr fetch
  sta v_rgoff,x
  jsr fetch
  sta v_rgon,x
  lda #$80
  bne rg_mark
c_relate:
  jsr fetch
  sta v_rgoff,x
  lda #2
  bne rg_mark
c_regate:
  lda v_ctrl,x
  lsr a
  lda #1
  bcc rg_none
rg_mark:
  sta v_regate,x
rg_none:
  jmp v_read
${routines}${["v_regate", "v_rgad", "v_rgsr", "v_rgoff", "v_rgon"].map((name) => array(name, each(() => 0))).join("")}${commands}`);
}

/** The code that `steadyWrites` puts in front of the writes of one voice. */
export const steadyRegate = (chip: number, voice: number): string => `  lda v_regate+${3 * chip + voice}
  beq regated_${chip}_${voice}
  ldx #${3 * chip + voice}
  ldy #${7 * voice}
  jsr rg_run${chip}
regated_${chip}_${voice}:
`;
