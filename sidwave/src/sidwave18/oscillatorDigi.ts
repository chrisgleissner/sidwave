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
import { packedStep, packedTablesAsm, packSamples, PACKED_COMMON_EXTRA_CYCLES, PACKED_EXTRA_CYCLES } from "./packedSamples.js";
import { startsFromTable, startTable } from "./sampleStarts.js";

/** How the samples of a score reach the output. Absent for the 4-bit volume register method. */
export interface OscillatorDigi {
  chip: number;
  /** 0..2 on its SID. */
  channel: number;
  /** CIA2 timer period in cycles, the same on both clocks. */
  period: number;
  /** The voice also plays notes. A sample takes it from its start to its end. */
  shared?: boolean;
  /** The samples are stored as steps of 4 bits (`bits: 4`). */
  packed?: boolean;
}

/** Cycles from the release of TEST to the write that latches the level, less than the period by the length of the writes. */
const WRITES = 22;
/** The timer is read when `period - READ_OFFSET - padding - lateness` cycles are left; the padding makes the low four bits of that 15. */
const READ_OFFSET = 14;
/** Longest NMI, from the interrupt to the end of RTI, without padding. */
const NMI_CYCLES = 98;
/** The NMI without the page step of the sample address: what it takes on almost every sample. */
const COMMON_NMI_CYCLES = 86;
/** Zero page address of the NMI routine. The KERNAL and BASIC are switched off while the player owns the machine. */
export const ZERO_PAGE = 0x40;
const MARGIN = 8;
/** Cycles that the restart of a looping sample adds before the oscillator is released. */
const LOOP_DELAY = 19;
/** What the restart of packed steps adds to that. */
const PACKED_LOOP_DELAY = 10;
/** Cycles from the timer read in `osc_free` to the last of the four address writes. */
const FREE_CYCLES = 48;
/** The timer value to wait for: at high rates less than FREE_CYCLES, because the NMI leaves no more. */
const freeCycles = (o: OscillatorDigi): number => Math.max(1, Math.min(FREE_CYCLES, o.period - oscillatorNmiCycles(o) - MARGIN));
export const OSCILLATOR_MAX_RATE = 8_000;

export const oscillatorNmiCycles = (o: Pick<OscillatorDigi, "period" | "packed">): number => NMI_CYCLES + padding(o.period) + (o.packed ? PACKED_EXTRA_CYCLES : 0);
/** Cycles in front of the timer read, 0 to 15. */
const padding = (period: number): number => (((period - READ_OFFSET - 15) % 16) + 16) % 16;

/** The timer period nearest to a rate that the late start correction can use: a number of cycles with room for the NMI. */
export function oscillatorPeriod(clock: number, rate: number, packed = false): number {
  let period = Math.round(clock / rate);
  while (period < oscillatorNmiCycles({ period, packed }) + MARGIN) period += 1;
  return period;
}

/** Cycles per sample in which the oscillator rises: the output is this number times the sample value. */
export const runCycles = (period: number): number => period - WRITES;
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
    throw new SidwaveValidationError("$.samples.rate", `the oscillator method needs at least ${least} cycles per sample; the highest rate is ${Math.floor(clock / least)} Hz`);
  }
}

export function oscillatorCyclesPerCall(o: OscillatorDigi, fps: number, clock: number): number {
  return (Math.ceil(clock / o.period / fps) + 1) * (COMMON_NMI_CYCLES + padding(o.period) + (o.packed ? PACKED_COMMON_EXTRA_CYCLES : 0)) + 60;
}

/** Bytes that a late NMI skips, one for each cycle. */
const SLIDE = 9;
/** With the longest padding. */
const NMI_SIZE = 60 + 3 + 7;
const PACKED_NMI_SIZE = NMI_SIZE + 45;
const hex2 = (value: number): string => value.toString(16).toUpperCase().padStart(2, "0");

/**
 * The NMI routine as bytes for the zero page, where it changes its own operands in the fewest cycles, with the offsets
 * of the operands and entry points that the rest of the player uses.
 */
function nmiRoutine(o: OscillatorDigi, base: number): { bytes: number[]; labels: Record<string, number> } {
  const word = (address: number) => [address & 255, address >> 8];
  const control = word(base + 4), frequency = word(base + 1);
  const pad = padding(o.period);
  // An odd cycle of padding comes from saving A with an absolute address.
  const head = pad % 2 ? 3 : 2;
  const wait = Array<number>(Math.floor(pad / 2)).fill(0xea);
  // The timer value that an NMI without delay reads. Its low bits are 15, so the EOR leaves the cycles of delay.
  const onTime = o.period - READ_OFFSET - pad;
  const late = head + wait.length + 11, latch = late + 2 + SLIDE, fetch = latch + 10, store = fetch + 5;
  // Packed samples have their next value in the last byte of the routine, and work out the one behind it.
  const size = o.packed ? PACKED_NMI_SIZE : NMI_SIZE, next = ZERO_PAGE + size - 1;
  const step = (done: number) => packedStep(ZERO_PAGE + store + 8, next, ZERO_PAGE + done);
  const done = store + (o.packed ? 8 + step(0).bytes.length : 14), restore = done + 3, finish = restore + 3;
  const packed = o.packed ? step(done) : undefined;
  const saved = ZERO_PAGE + restore + 1;
  const bytes = [
    ...(pad % 2 ? [0x8d, saved, 0] : [0x85, saved]), ...wait, 0xad, 0x04, 0xdd, 0x49, onTime,
    // A delay longer than the bytes behind the branch goes on without a correction.
    0xc9, SLIDE + 1, 0xb0, 4 + SLIDE, 0x85, ZERO_PAGE + late + 1,
    // Skips one cycle for each cycle of delay. That is mostly up to 8: a taken branch lets one more instruction run before an
    // interrupt. It is more when the interrupt of the player starts just before the NMI, or when a sample starts.
    0x90, 0, 0xc9, 0xc9, 0xc9, 0xc9, 0xc9, 0xc9, 0xc9, 0xc5, 0xea,
    0xa9, 0x11, 0x8d, ...control, 0xa9, 0x09, 0x8d, ...control, // latch the level, reset the oscillator
    0xad, packed ? next : 0, 0, 0xf0, finish - (fetch + 5), 0x8d, ...frequency, 0xa9, 0x01, 0x8d, ...control, // next sample
    ...(packed ? packed.bytes : [0xe6, ZERO_PAGE + fetch + 1, 0xd0, 2, 0xe6, ZERO_PAGE + fetch + 2]),
    0xad, 0x0d, 0xdd, 0xa9, 0, 0x40, 0x4c, 0, 0,
  ];
  if (bytes.length > size - (packed ? 1 : 0)) throw new Error(`the sample NMI takes ${bytes.length} bytes`);
  while (bytes.length < size) bytes.push(0);
  return { bytes, labels: { osc_fetch: packed ? packed.fetch - ZERO_PAGE : fetch, ...(packed ? { osc_half: packed.half - ZERO_PAGE, osc_next: next - ZERO_PAGE } : {}), osc_store: store, osc_done: done, osc_finish: finish } };
}

/**
 * The player with the KERNAL and BASIC switched off while the song plays. The interrupts enter `osc_irq` and a routine of
 * `size` bytes in the zero page directly; `osc_saved` keeps what was there. Setting `osc_stopped` ends that state.
 */
export function ownMachine(code: string, size: number): string {
  // The ROMs stay off while the player owns the machine: the samples may lie under BASIC, and both interrupts reach their
  // routines without the KERNAL. When the song ends, the ROMs and the zero page come back for BASIC.
  const installed = "  sta $0315\n  cli\n  rts\n";
  if (!code.includes(installed)) throw new Error("SIDWAVE player code changed: the end of the installer was not found");
  return code.split("#$36").join("#$35").replace(installed, `  sta $0315
  lda #$35
  sta $01
  cli
osc_playing:
  lda osc_stopped
  beq osc_playing
  sei
  lda #$37
  sta $01
  ldx #${size - 1}
osc_restore:
  lda osc_saved,x
  sta $${hex2(ZERO_PAGE)},x
  dex
  bpl osc_restore
  cli
  rts
osc_stopped: .byte 0
osc_saved: .res ${size}
osc_irq:
  pha
  txa
  pha
  tya
  pha
  jsr play
  lda $DC0D
  pla
  tay
  pla
  tax
  pla
  rti
`);
}

/**
 * Leaves out the register writes of the voice in `slot` while a sample has it. The notes run on. A voice without notes is
 * never written: the player runs the first voice of a SID in every call, also without a part.
 */
function holdBackNotes(code: string, slot: number, shared: boolean): string {
  // An idle voice can have a shorter output of its own in front of the full one.
  const output = /(?: {2}lda v_inst,x\n {2}(?:beq vr_after_write|bne vr_full_write)\n[^;]*?(?:; idle control\n[^;]*?)?)? {2}ldy voff,x\n {2}lda f_lo\n/;
  if (!output.test(code)) throw new Error("SIDWAVE player code changed: the output of a voice was not found");
  return code.replace(output, (text) => `  cpx #${slot}\n  bne osc_notes\n${shared ? "  lda osc_active\n  beq osc_notes\n" : ""}  jmp vr_after_write\nosc_notes:\n${text}`);
}

/** Adds the NMI and the start and stop commands to the player. */
export function addOscillatorDigi(code: string, samples: SidwaveSamples, sids: Array<{ address: number }>, o: OscillatorDigi): string {
  const base = sids[o.chip]!.address + o.channel * 7;
  const at = (reg: number) => "$" + (base + reg).toString(16).toUpperCase();
  const nmi = nmiRoutine(o, base), steps = o.packed ? packSamples(samples.defs, oscillatorTop(o.period)) : undefined;
  code = ownMachine(code, nmi.bytes.length);
  const equates = Object.entries(nmi.labels).map(([name, offset]) => `${name} = $${hex2(ZERO_PAGE + offset)}`).join("\n");
  const names = [...samples.defs.keys()];
  const latch = o.period - 1;
  const rest = oscillatorRest(o.period);
  // A shared voice is set up by the notes; each sample takes it over.
  const setup = o.shared ? "" : "  jsr osc_setup\n";
  if (o.shared || o.channel === 0) code = holdBackNotes(code, o.chip * 3 + o.channel, o.shared === true);
  // init_core clears the SID; the sample voice is set up behind it and stays gated on.
  code = code.replace("  txa\n  jsr init_core", `  txa\n  pha\n  jsr digi_init\n  pla\n  jsr init_core\n${setup.trimEnd()}`);
  code = code.includes("soft_release:")
    ? code.replace("soft_release:\n", "soft_release:\n  jsr digi_stop\n")
    : code.replace(/finish_song:\n  lda \$01\n  pha\n  lda #\$36\n  sta \$01\n/, "$&  jsr digi_stop\n");
  /** Sets the value that a packed sample starts from, and the first step of a byte. */
  const firstStep = (first: number): string => `  lda #osc_fetch
  sta osc_half
  lda #${first}
  sta osc_next
`;
  const tabled = startsFromTable(samples);
  const starts = tabled ? "" : samples.commands.map(({ name }, i) => {
    if (name === undefined) return `
digi_start${i}:
  jsr digi_halt
  jmp v_read
`;
    const index = names.indexOf(name);
    const loop = samples.defs.get(name)!.loop;
    return `
digi_start${i}:
  jsr osc_free
${o.shared ? "  jsr osc_take\n" : ""}  lda #<digi_data${index}
  sta osc_fetch+1
  lda #>digi_data${index}
  sta osc_fetch+2
  lda #<${loop ? `osc_loop${i}` : "osc_end"}
  sta osc_finish+1
  lda #>${loop ? `osc_loop${i}` : "osc_end"}
  sta osc_finish+2
${steps ? firstStep(steps.samples[index]!.first) : ""}  jmp digi_enable
${loop ? `osc_loop${i}:
  lda #<(digi_data${index}${steps ? "" : "+1"})
  sta osc_fetch+1
  lda #>(digi_data${index}${steps ? "" : "+1"})
  sta osc_fetch+2
${steps ? firstStep(steps.samples[index]!.first) : ""}  ; The oscillator starts LOOP_DELAY cycles late here, so the first sample is larger by the same share.
  lda #${Math.min(255, Math.round(samples.defs.get(name)!.data[0]! * runCycles(o.period) / (runCycles(o.period) - LOOP_DELAY - (steps ? PACKED_LOOP_DELAY : 0))))}
  jmp osc_store
` : ""}`;
  }).join("");
  return `${equates}\n` + code + `
digi_init:
  lda #1
  sta $DD0D
  lda #0
  sta $DD0E
  lda $DD0D
${steps ? packedTablesAsm : ""}  ldx #${nmi.bytes.length - 1}
osc_copy:
  lda $${hex2(ZERO_PAGE)},x
  sta osc_saved,x
  lda osc_nmi,x
  sta $${hex2(ZERO_PAGE)},x
  dex
  bpl osc_copy
  lda #$${hex2(ZERO_PAGE)}
  sta $FFFA
  lda #0
  sta $FFFB
  lda #<osc_irq
  sta $FFFE
  lda #>osc_irq
  sta $FFFF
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
  lda $D011
  and #$7F
  ora #$10
  sta $D011
  sta osc_stopped
  rts
; Stops the timer and leaves the voice at its rest level.
digi_halt:
  lda #1
  sta $DD0D
  lda #$10
  sta $DD0E
  lda $DD0D
${o.shared ? `  lda osc_active
  beq osc_given
  lda #0
  sta osc_active
  sta ${at(4)}
osc_given:
  rts
osc_active: .byte 0
; Gate off and the envelope at full level: the first NMI opens the gate, and the level is reached within 2.3 ms.
osc_take:
  lda osc_active
  bne osc_taken
  inc osc_active
  sta ${at(4)}
  sta ${at(5)}
  lda #$F0
  sta ${at(6)}
  lda #$08
  sta ${at(4)}
osc_taken:
  rts
` : ""}osc_rest:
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
${tabled ? `  lda digi_start_hi,y
  beq osc_silence
  jsr osc_free
${o.shared ? "  jsr osc_take\n" : ""}  lda digi_start_lo,y
  sta osc_fetch+1
  lda digi_start_hi,y
  sta osc_fetch+2
  lda #<osc_end
  sta osc_finish+1
  lda #>osc_end
  sta osc_finish+2
${steps ? `  lda #osc_fetch
  sta osc_half
  lda digi_first,y
  sta osc_next
` : ""}  jmp digi_enable
osc_silence:
  jsr digi_halt
  jmp v_read` : `  lda digi_start_hi,y
  pha
  lda digi_start_lo,y
  pha
  rts`}
; Returns with enough cycles left before the next NMI to change its addresses. A sample that follows another one takes
; over at the next NMI, so a recording cut into pieces plays without a gap.
osc_free:
  lda $DD04
  cmp #${freeCycles(o)}
  bcc osc_free
; The video chip can still take 40 cycles, so the NMI is held back until digi_enable: it must not run with half an address.
  lda #1
  sta $DD0D
  rts
digi_enable:
  lda #$81
  sta $DD0D
  lda $DD0E
  lsr
  bcs osc_running
  lda #$11
  sta $DD0E
osc_running:
  jmp v_read
${starts}
${startTable(samples, tabled)}
${tabled && steps ? `digi_first: .byte ${samples.commands.map(({ name }) => name === undefined ? 0 : steps.samples[names.indexOf(name)]!.first).join(",")}\n` : ""}osc_nmi: .byte ${nmi.bytes.join(",")}
${steps ? `osc_steps: .byte ${steps.steps.map((step) => step & 255).join(",")}\n` : ""}osc_end:
  jsr digi_halt
  jmp osc_done
`;
}
