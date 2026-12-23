// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// SIDWave 1.8 `samples.bits: 4` for the oscillator method: a sample is stored as the steps from one 8-bit value to the
// next, two steps per byte, which halves its size. A step is one of 16 sizes, small ones close together and large ones far
// apart, so that a quiet sound keeps its detail and a drum its attack.

/** The step sizes at scale 1. Step 0 is the largest fall, because two of them in one byte would be the end mark. */
const STEPS = [-90, 0, -1, 1, -3, 3, -7, 7, -13, 13, -23, 23, -38, 38, -60, 60];
const SCALES = [0.6, 1, 1.5, 2];

export interface PackedSamples {
  /** The 16 step sizes, as the player adds them. */
  steps: number[];
  /** First value, and the steps with the end mark, by sample. */
  samples: Array<{ first: number; bytes: number[] }>;
}

const packed = new WeakMap<object, PackedSamples>();

/** Follows `values` with the nearest steps; `error` is the sum of the squared distances. */
function follow(values: Uint8Array, steps: number[], top: number): { first: number; bytes: number[]; error: number } {
  const first = values[0]!, bytes: number[] = [];
  let level = first, error = 0, high = -1;
  // An odd number of steps is filled up with one that changes nothing.
  for (let i = 1; i < values.length || high >= 0; i += 1) {
    const target = values[Math.min(i, values.length - 1)]!;
    let best = 1, distance = Infinity;
    for (let step = 0; step < 16; step += 1) {
      const next = level + steps[step]!;
      // The level stays within the range of the oscillator, and a byte of 0 ends the sample.
      if (next < 1 || next > top || (step === 0 && high === 0)) continue;
      if (Math.abs(next - target) < distance) { distance = Math.abs(next - target); best = step; }
    }
    level += steps[best]!;
    if (i < values.length) error += distance ** 2;
    if (high < 0) high = best; else { bytes.push(high << 4 | best); high = -1; }
  }
  return { first, bytes: [...bytes, 0], error };
}

/** The samples as steps, with the scale of the step sizes that follows them best. `defs` hold values that end with a 0. */
export function packSamples(defs: ReadonlyMap<string, { data: Uint8Array }>, top: number): PackedSamples {
  const known = packed.get(defs);
  if (known) return known;
  let best: PackedSamples | undefined, least = Infinity;
  for (const scale of SCALES) {
    const steps = STEPS.map((step) => Math.sign(step) * Math.max(Math.abs(Math.sign(step)), Math.round(Math.abs(step) * scale)));
    const samples = [...defs.values()].map(({ data }) => follow(data.subarray(0, data.length - 1), steps, top));
    const error = samples.reduce((sum, sample) => sum + sample.error, 0);
    if (error < least) { least = error; best = { steps, samples: samples.map(({ first, bytes }) => ({ first, bytes })) }; }
  }
  packed.set(defs, best!);
  return best!;
}

/** Bytes that a number of values takes as steps. */
export const packedBytes = (values: number): number => Math.ceil(Math.max(0, values - 1) / 2) + 1;

/** Pages for the two tables that give the step of a byte. The KERNAL above them is switched off while the song plays. */
const HIGH_PAGE = 0xe0;
const LOW_PAGE = 0xe1;
/** Cycles of the longest and the mean step, compared with the plain step to the next byte. */
export const PACKED_EXTRA_CYCLES = 35;
export const PACKED_COMMON_EXTRA_CYCLES = 24;

/**
 * The part of the NMI that works out the next value, as bytes for the zero page address `at`; `done` is the address where
 * the NMI goes on. It runs after the oscillator is released, so its length does not matter for the output.
 */
export function packedStep(at: number, next: number, done: number): { bytes: number[]; fetch: number; half: number } {
  const first = at + 3, end = first + 30, second = end + 5, half = at + 1;
  return {
    fetch: first, half,
    bytes: [
      0x4c, first, 0,
      // The first step of a byte: fetch it, put it into the operands of both table reads, and move on.
      0xad, 0, 0, 0xf0, end - (first + 5), 0x85, first + 16, 0x85, second + 1,
      0xe6, first + 1, 0xd0, 2, 0xe6, first + 2,
      0xad, 0, HIGH_PAGE, 0x18, 0x65, next, 0x85, next, 0xa9, second, 0x85, half, 0x4c, done, 0,
      // The end mark becomes the next value.
      0x85, next, 0x4c, done, 0,
      // The second step of the byte.
      0xad, 0, LOW_PAGE, 0x18, 0x65, next, 0x85, next, 0xa9, first, 0x85, half,
    ],
  };
}

const page = (n: number): string => `$${n.toString(16).toUpperCase()}00`;

/** Fills the two tables from the 16 step sizes. */
export const packedTablesAsm = `  ldx #0
osc_step_table:
  txa
  lsr
  lsr
  lsr
  lsr
  tay
  lda osc_steps,y
  sta ${page(HIGH_PAGE)},x
  txa
  and #$0F
  tay
  lda osc_steps,y
  sta ${page(LOW_PAGE)},x
  inx
  bne osc_step_table
`;
