// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// SIDWave 1.8 `samples.method: volume_fast`: 4-bit samples through the volume register of one SID in about half the CPU
// time of `method: volume`.
//
// The KERNAL and BASIC are switched off while the song plays, so the NMI enters its routine directly. The routine lies in
// the zero page and changes its own operands. It has two halves, one for each nibble of a byte, and each half points the
// NMI vector to the other one. A byte of 0 ends a sample. Two nibbles of 0 are common in a sample, so all data is
// stored with both nibbles exclusive-ored with a constant that keeps 0 free, and the filter mode bits, which the routine
// combines with each nibble anyway, carry the same constant.

import { SidwaveValidationError, type SidwaveSamples } from "../sidwave.js";
import { ownMachine, ZERO_PAGE } from "./oscillatorDigi.js";
import { startsFromTable, startTable } from "./sampleStarts.js";

/**
 * Highest and lowest rate. At the highest one an NMI still ends before the next one when the video chip takes 40 cycles
 * from it in a line with characters. Below the lowest one the timer needs its high byte, and the usual method has time enough.
 */
export const FAST_VOLUME_MAX_RATE = 10_000;
export const FAST_VOLUME_MIN_RATE = 4_000;
/** Cycles of the two halves with the interrupt entry, and of the step to the next page of the sample. */
const HIGH_CYCLES = 53;
const LOW_CYCLES = 48;
const PAGE_CYCLES = 4;
/** Cycles that the end of a looping sample adds. */
const LOOP_CYCLES = 40;
/** Cycles of a command that starts a sample, with the NMI held back for most of them. */
const START_CYCLES = 90;

export const fastVolumePeakCycles = (samples: SidwaveSamples): number =>
  HIGH_CYCLES + PAGE_CYCLES + ([...samples.defs.values()].some(({ loop }) => loop) ? LOOP_CYCLES : 0);

export function fastVolumeCyclesPerCall(samples: SidwaveSamples, fps: number, clock: number): number {
  const ticks = Math.ceil(samples.rate / fps) + 1;
  const loops = [...samples.defs.values()].filter(({ loop }) => loop).map(({ sampleCount }) => Math.ceil(ticks / sampleCount));
  return Math.ceil(ticks / 2) * (HIGH_CYCLES + LOW_CYCLES) + Math.ceil(ticks / 512) * PAGE_CYCLES + Math.max(0, ...loops) * LOOP_CYCLES + START_CYCLES
    + Math.ceil(clock / fps / 1e6);
}

export function validateFastVolume(samples: Pick<SidwaveSamples, "rate"> & { triggers: ReadonlyArray<{ chip: number; pitch: number; path: string }> }): void {
  if (samples.rate < FAST_VOLUME_MIN_RATE) throw new SidwaveValidationError("$.samples.rate", `method: volume_fast needs a rate of ${FAST_VOLUME_MIN_RATE} to ${FAST_VOLUME_MAX_RATE} Hz; use method: volume below it`);
  const chip = samples.triggers[0]?.chip;
  for (const trigger of samples.triggers) {
    if (trigger.chip !== chip) throw new SidwaveValidationError(trigger.path, "method: volume_fast plays samples on one SID; use method: volume for several");
    if (trigger.pitch !== 0) throw new SidwaveValidationError(trigger.path, "method: volume_fast has one rate for all samples and takes no pitch");
  }
}

/** The constant for both nibbles that turns the fewest bytes of the samples into the end mark. */
export function fastVolumeMask(samples: Pick<SidwaveSamples, "defs">): number {
  const pairs = new Array<number>(16).fill(0);
  for (const { data, of } of samples.defs.values()) if (!of) for (const value of data) if (value % 17 === 0) pairs[value / 17]! += 1;
  return pairs.indexOf(Math.min(...pairs));
}

/** The data of a sample with its end mark. A byte that would become the end mark is one level off in its second nibble. */
export const fastVolumeData = (data: Uint8Array, mask: number): number[] => [...Array.from(data, (value) => value ^ (mask * 17) || 1), 0];

const hex2 = (value: number): string => value.toString(16).toUpperCase().padStart(2, "0");

/** The two halves as bytes for the zero page; `mode` is the address of the filter mode bits. */
function nmiRoutine(volume: number): { size: number; asm: string; labels: Record<string, number> } {
  const word = (address: number) => [address & 255, address >> 8];
  // Offsets of the parts. The address of the filter mode is a label of the player, so the assembler fills it in.
  const high = 0, fetch = 2, highAck = 24, low = 30, finish = 59;
  const at = (offset: number) => ZERO_PAGE + offset;
  const vector = (target: number) => [0xa9, at(target), 0x8d, 0xfa, 0xff];
  const bytes = (values: number[]) => `  .byte ${values.join(",")}`;
  const asm = [
    // High nibble: STA restore, LDA sample, BEQ finish, STA byte of the low half, LSR four times, EOR mode, STA volume, the
    // vector, LDA $DD0D, LDA restore, RTI.
    bytes([0x85, at(highAck + 4), 0xad, 0, 0, 0xf0, finish - 7, 0x85, at(low + 3), 0x4a, 0x4a, 0x4a, 0x4a, 0x4d]), "  .byte <fast_mode,>fast_mode",
    bytes([0x8d, ...word(volume), ...vector(low), 0xad, 0x0d, 0xdd, 0xa9, 0, 0x40]),
    // Low nibble: STA restore, LDA byte, AND #$0F, EOR mode, STA volume, the vector, the next byte, then as above.
    bytes([0x85, at(finish - 2), 0xa9, 0, 0x29, 0x0f, 0x4d]), "  .byte <fast_mode,>fast_mode",
    bytes([0x8d, ...word(volume), ...vector(high), 0xe6, at(fetch + 1), 0xd0, 2, 0xe6, at(fetch + 2), 0xad, 0x0d, 0xdd, 0xa9, 0, 0x40]),
    // End of the sample.
    bytes([0x4c, 0, 0]),
  ].join("\n");
  return { size: finish + 3, asm, labels: { fast_high: at(high), fast_fetch: at(fetch), fast_again: at(fetch), fast_done: at(highAck), fast_finish: at(finish) } };
}

/** Adds the NMI and the start and stop commands to a player whose volume writes already go through `digi_volume`. */
export function addFastVolumeDigi(code: string, samples: SidwaveSamples, sids: Array<{ address: number }>, latches: number[], volumeInit: string): string {
  const chip = samples.commands[0]!.chip;
  const volume = sids[chip]!.address + 24;
  const store = "$" + volume.toString(16).toUpperCase();
  const nmi = nmiRoutine(volume), mask = fastVolumeMask(samples);
  const names = [...samples.defs.keys()];
  const tabled = startsFromTable(samples);
  const starts = tabled ? "" : samples.commands.map(({ name }, i) => {
    if (name === undefined) return `
digi_start${i}:
  jsr digi_halt
  jmp v_read
`;
    const index = names.indexOf(name);
    const { loop } = samples.defs.get(name)!;
    return `
digi_start${i}:
  jsr fast_hold
  lda #<digi_data${index}
  sta fast_fetch+1
  lda #>digi_data${index}
  sta fast_fetch+2
  lda #<${loop ? `fast_loop${i}` : "fast_end"}
  sta fast_finish+1
  lda #>${loop ? `fast_loop${i}` : "fast_end"}
  sta fast_finish+2
  jmp digi_enable
${loop ? `fast_loop${i}:
  lda #<digi_data${index}
  sta fast_fetch+1
  lda #>digi_data${index}
  sta fast_fetch+2
  jmp fast_again
` : ""}`;
  }).join("");
  return `${Object.entries(nmi.labels).map(([name, address]) => `${name} = $${hex2(address)}`).join("\n")}\n${ownMachine(code, nmi.size)}
digi_init:
  stx digi_clock
  lda #1
  sta $DD0D
  lda #0
  sta $DD0E
  lda $DD0D
  ldx #${nmi.size - 1}
fast_copy:
  lda $${hex2(ZERO_PAGE)},x
  sta osc_saved,x
  lda fast_nmi,x
  sta $${hex2(ZERO_PAGE)},x
  dex
  bpl fast_copy
  lda #fast_high
  sta $FFFA
  lda #0
  sta $FFFB
  lda #<osc_irq
  sta $FFFE
  lda #>osc_irq
  sta $FFFF
  ldx digi_clock
  lda digi_latch_lo,x
  sta $DD04
  lda digi_latch_hi,x
  sta $DD05
  ldy #${sids.length - 1}
digi_reset:
  lda #0
  sta digi_active,y
  lda #${mask}
  sta digi_mode,y
  ${volumeInit}
  sta digi_mix,y
  dey
  bpl digi_reset
  rts
digi_stop:
  jsr digi_halt
  sta osc_stopped
  rts
; Stops the timer and gives the volume register back to the player. Leaves a value other than 0 in A.
digi_halt:
  lda #1
  sta $DD0D
  lda #0
  sta $DD0E
  sta digi_active+${chip}
  lda $DD0D
  lda digi_mix+${chip}
  sta ${store}
  lda #1
  rts
c_sample:
  jsr fetch
  tay
${tabled ? `  lda digi_start_hi,y
  beq fast_silence
  jsr fast_hold
  lda digi_start_lo,y
  sta fast_fetch+1
  lda digi_start_hi,y
  sta fast_fetch+2
  lda #<fast_end
  sta fast_finish+1
  lda #>fast_end
  sta fast_finish+2
  jmp digi_enable
fast_silence:
  jsr digi_halt
  jmp v_read` : `  lda digi_start_hi,y
  pha
  lda digi_start_lo,y
  pha
  rts`}
; Holds the NMI back while its addresses change. The timer keeps running, and an NMI that falls due in between comes when
; digi_enable allows it again, so a sample can follow another one without a gap.
fast_hold:
  lda #1
  sta $DD0D
  lda #fast_high
  sta $FFFA
  rts
digi_enable:
  lda #1
  sta digi_active+${chip}
  lda #$81
  sta $DD0D
  lda $DD0E
  lsr
  bcs fast_running
  lda #$11
  sta $DD0E
fast_running:
  jmp v_read
; The NMI after the last sample: the timer stops.
fast_end:
  lda #0
  sta $DD0E
  sta digi_active+${chip}
  lda digi_mix+${chip}
  sta ${store}
  jmp fast_done
digi_volume:
  stx digi_save_x
  ldx chip_index
  sta digi_mix,x
  and #$F0
${mask ? `  ora #${mask}\n` : ""}  sta digi_mode,x
  lda digi_active,x
  bne digi_volume_done
  lda digi_mix,x
  ldy #$18
  sta (sid_io),y
digi_volume_done:
  ldx digi_save_x
  rts
${starts}
digi_latch_lo: .byte ${latches.map((n) => n & 255).join(",")}
digi_latch_hi: .byte ${latches.map((n) => n >> 8).join(",")}
${startTable(samples, tabled)}
digi_clock: .res 1
digi_save_x: .res 1
digi_active: .res ${sids.length}
digi_mix: .res ${sids.length}
digi_mode: .res ${sids.length}
fast_mode = digi_mode+${chip}
fast_nmi:
${nmi.asm}
`;
}
