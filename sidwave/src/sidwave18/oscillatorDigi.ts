// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// SIDWave 1.8 `samples.method: oscillator`: 8-bit samples through the oscillator of one SID voice.
//
// Every timer period the NMI plays one sample. Selecting the triangle puts the position that the oscillator has reached
// on the voice output. The NMI then selects no waveform, so the output holds that level, resets the oscillator with
// TEST, writes the next sample to the frequency register and releases TEST. Until the next NMI the oscillator runs for
// a constant number of cycles, so the position it reaches, and with it the next output level, is proportional to the
// sample. The volume register is not involved: the other voices and the filter play as usual, and the sample voice can
// be filtered.
//
// The level is proportional to the run time, so the NMI must not start late by a varying number of cycles. It reads the
// timer to find how late it is and waits for the rest. The display is switched off, because the video chip would
// otherwise stop the CPU for up to 43 cycles on every eighth raster line.

import { SidwaveValidationError, type SidwaveSamples } from "../sidwave.js";
import type { RenderedSample } from "../sidwavePcm.js";

/** How the samples of a score reach the output. Absent for the 4-bit volume register method. */
export interface OscillatorDigi {
  chip: number;
  /** 0..2 on its SID. */
  channel: number;
  /** CIA2 timer period in cycles, the same on both clocks. */
  period: number;
  /** The sample data may lie under the BASIC ROM, so the NMI has to select the memory map itself. */
  banked?: boolean;
}

/** Cycles from the release of TEST to the write that latches the level, less than the period by the length of the writes. */
const WRITES = 22;
/** The timer is read when `period - READ_OFFSET - lateness` cycles are left; the period makes the low three bits of that 7. */
const READ_OFFSET = 21;
const BANK_CYCLES = 12;
/** Longest NMI, from the interrupt to the end of RTI, without and with the memory map switch. */
const NMI_CYCLES = 100;
const BANKED_NMI_CYCLES = 117;
const MARGIN = 8;
/** Cycles that the restart of a looping sample adds before the oscillator is released. */
const LOOP_DELAY = 21;
export const OSCILLATOR_MAX_RATE = 8_000;

export const oscillatorNmiCycles = (o: OscillatorDigi): number => o.banked ? BANKED_NMI_CYCLES : NMI_CYCLES;

/** The timer period nearest to a rate that the late start correction can use. */
export function oscillatorPeriod(clock: number, rate: number, banked = false): number {
  const rest = (READ_OFFSET + (banked ? BANK_CYCLES : 0) + 7) % 8;
  const wanted = clock / rate;
  const period = Math.round((wanted - rest) / 8) * 8 + rest;
  const least = (banked ? BANKED_NMI_CYCLES : NMI_CYCLES) + MARGIN;
  return period < least ? period + 8 * Math.ceil((least - period) / 8) : period;
}

const runCycles = (period: number): number => period - WRITES;
/** The largest sample value: the triangle rises until the oscillator is at half its range. */
export const oscillatorTop = (period: number): number => Math.min(255, Math.floor(0x7fff00 / (256 * runCycles(period))));
export const oscillatorRest = (period: number): number => Math.round((oscillatorTop(period) + 1) / 2);

/** Encodes PCM in -1..1 as sample values 1..top followed by the end mark 0. */
export function encodeOscillatorSample(pcm: Float64Array, period: number, options: { gainDb?: number; loop: boolean; source: RenderedSample["stats"]["source"]; rate: number }): RenderedSample {
  const top = oscillatorTop(period);
  const rest = oscillatorRest(period);
  const mean = pcm.reduce((sum, x) => sum + x, 0) / pcm.length;
  const peak = pcm.reduce((max, x) => Math.max(max, Math.abs(x - mean)), 0);
  const gain = options.gainDb === undefined ? (peak ? 1 / peak : 1) : 10 ** (options.gainDb / 20);
  let signal = 0, noise = 0, loudest = 0;
  const data = new Uint8Array(pcm.length + 1);
  pcm.forEach((x, i) => {
    // The last samples of a one-shot move to the rest level, so that it ends without a click.
    const fade = options.loop ? 1 : Math.min(1, (pcm.length - i) / Math.min(32, pcm.length));
    const value = Math.max(-1, Math.min(1, (x - mean) * gain)) * fade;
    const level = Math.max(1, Math.min(top, Math.round(rest + value * (rest - 1))));
    data[i] = level;
    signal += value * value;
    noise += (value - (level - rest) / (rest - 1)) ** 2;
    loudest = Math.max(loudest, Math.abs(value));
  });
  return { data, sampleCount: pcm.length, loop: options.loop, stats: { source: options.source, rate: options.rate, duration: pcm.length / options.rate,
    bytes: data.length, peak: loudest, rms: Math.sqrt(signal / pcm.length), snrDb: signal && noise ? 10 * Math.log10(signal / noise) : null } };
}

export function validateOscillatorRate(o: OscillatorDigi, clock: number, rate: number): void {
  const least = oscillatorNmiCycles(o) + MARGIN;
  if (clock / rate < least - 4) {
    throw new SidwaveValidationError("$.samples.rate", `the oscillator method needs at least ${least} cycles per sample${o.banked ? " when the samples reach past $A000" : ""}; the highest rate is ${Math.floor(clock / least)} Hz`);
  }
}

export function oscillatorCyclesPerCall(o: OscillatorDigi, fps: number, clock: number): number {
  return (Math.ceil(clock / o.period / fps) + 1) * (oscillatorNmiCycles(o) - 4);
}

/** Adds the NMI and the start and stop commands to the player. */
export function addOscillatorDigi(code: string, samples: SidwaveSamples, sids: Array<{ address: number }>, o: OscillatorDigi): string {
  const base = sids[o.chip]!.address + o.channel * 7;
  const at = (reg: number) => "$" + (base + reg).toString(16).toUpperCase();
  const names = [...samples.defs.keys()];
  const latch = o.period - 1;
  const rest = oscillatorRest(o.period);
  const setup = "  jsr osc_setup\n";
  // init_core clears the SID; the sample voice is set up behind it and stays gated on.
  code = code.replace("  txa\n  jsr init_core", `  jsr digi_init\n  txa\n  jsr init_core\n${setup.trimEnd()}`);
  code = code.includes("soft_release:")
    ? code.replace("soft_release:\n", "soft_release:\n  jsr digi_stop\n")
    : code.replace(/finish_song:\n  lda \$01\n  pha\n  lda #\$36\n  sta \$01\n/, "$&  jsr digi_stop\n");
  const starts = samples.commands.map(({ name }, i) => {
    if (name === undefined) return `
digi_start${i}:
  jsr digi_halt
  jmp v_read
`;
    const index = names.indexOf(name);
    const loop = samples.defs.get(name)!.loop;
    return `
digi_start${i}:
  jsr digi_halt
  lda #<digi_data${index}
  sta osc_fetch+1
  lda #>digi_data${index}
  sta osc_fetch+2
  lda #<${loop ? `osc_loop${i}` : "osc_end"}
  sta osc_finish+1
  lda #>${loop ? `osc_loop${i}` : "osc_end"}
  sta osc_finish+2
  jmp digi_enable
${loop ? `osc_loop${i}:
  lda #<(digi_data${index}+1)
  sta osc_fetch+1
  lda #>(digi_data${index}+1)
  sta osc_fetch+2
  ; The oscillator starts LOOP_DELAY cycles late here, so the first sample is larger by the same share.
  lda #${Math.min(255, Math.round(samples.defs.get(name)!.data[0]! * runCycles(o.period) / (runCycles(o.period) - LOOP_DELAY)))}
  jmp osc_store
` : ""}`;
  }).join("");
  return code + `
digi_init:
  lda #1
  sta $DD0D
  lda #0
  sta $DD0E
  lda $DD0D
  lda $0318
  cmp #<digi_nmi
  bne digi_save_vector
  lda $0319
  cmp #>digi_nmi
  beq digi_vector_saved
digi_save_vector:
  lda $0318
  sta digi_chain+1
  lda $0319
  sta digi_chain+2
digi_vector_saved:
  lda #<digi_nmi
  sta $0318
  lda #>digi_nmi
  sta $0319
  lda #${latch & 255}
  sta $DD04
  lda #${latch >> 8}
  sta $DD05
  lda $D011
  and #$6F
  sta $D011
  rts
osc_setup:
  lda #0
  sta ${at(5)}
  sta ${at(0)}
  lda #$F0
  sta ${at(6)}
  jmp osc_rest
digi_stop:
  jsr digi_halt
  lda digi_chain+1
  sta $0318
  lda digi_chain+2
  sta $0319
  lda $D011
  and #$7F
  ora #$10
  sta $D011
  rts
; Stops the timer and leaves the voice at its rest level.
digi_halt:
  lda #1
  sta $DD0D
  lda #0
  sta $DD0E
  lda $DD0D
osc_rest:
  lda #$09
  sta ${at(4)}
  lda #${rest}
  sta ${at(1)}
  lda #$01
  sta ${at(4)}
  ; Run as long as between two samples, then stop the oscillator there.
  lda #${Math.max(1, Math.round((runCycles(o.period) - 7) / 7))}
osc_wait:
  sec
  sbc #1
  bne osc_wait
  sta ${at(1)}
  lda #$11
  sta ${at(4)}
  rts
c_sample:
  jsr fetch
  tay
  lda digi_start_hi,y
  pha
  lda digi_start_lo,y
  pha
  rts
digi_enable:
  lda #$81
  sta $DD0D
  lda #$11
  sta $DD0E
  jmp v_read
${starts}
digi_start_lo: .byte ${samples.commands.map((_, i) => `<(digi_start${i}-1)`).join(",")}
digi_start_hi: .byte ${samples.commands.map((_, i) => `>(digi_start${i}-1)`).join(",")}
; The KERNAL enters through $FE43 (SEI / JMP ($0318)). The branch below must not cross a page.
.align 256
digi_nmi:
  pha
${o.banked ? `  lda $01
  sta osc_bank+1
  lda #$36
  sta $01
` : ""}  ; The low bits of the timer are 7 for an NMI that starts at once and one less for each cycle it is late.
  lda $DD04
  and #7
  eor #7
  sta osc_late+1
osc_late:
  bpl osc_slide
osc_slide:
  .byte $C9,$C9,$C9,$C9,$C9,$C5,$EA
  lda #$11
  sta ${at(4)}
  lda #$09
  sta ${at(4)}
osc_fetch:
  lda $FFFF
  beq osc_finish
osc_store:
  sta ${at(1)}
  lda #$01
  sta ${at(4)}
  inc osc_fetch+1
  bne osc_done
  inc osc_fetch+2
osc_done:
  lda $DD0D
${o.banked ? `osc_bank:
  lda #0
  sta $01
` : ""}  pla
  rti
osc_finish:
  jmp osc_end
osc_end:
  jsr digi_halt
  jmp osc_done
digi_chain:
  jmp $FE47
`;
}
