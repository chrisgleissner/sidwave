// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.

// Frame-state intermediate representation (IR) of a SID register trace, the input of SIDWave reconstruction.
//
// The trace is split into player calls with the shared `callGroups` rule of the verification module.
// Writes that do not belong to periodic calls (for example $D418 sample playback from an NMI) are removed
// first and reported as unsupported with their rate and share. For every call and every SID the IR holds
// the 25 write-only registers after the call, the set of registers written in the call and the in-call
// order of the writes to each voice's control register.

import { DEFAULT_BURST_GAP, VerifyError, callGroups, traceWrites, type TraceWrite } from "../verify/index.js";

/** Increment when the IR construction changes in a way that alters features; part of the corpus cache key. */
export const IR_CODE_VERSION = 3;

export type IrClock = "PAL" | "NTSC";

/** CPU clock frequency in Hz. */
export const IR_CLOCK_HZ: Record<IrClock, number> = { PAL: 985_248, NTSC: 1_022_727 };
/** Cycles per video frame: 63 x 312 on PAL, 65 x 263 on NTSC. */
export const IR_FRAME_CYCLES: Record<IrClock, number> = { PAL: 19_656, NTSC: 17_095 };
/** Number of write-only SID registers, $D400 to $D418. */
export const SID_REGISTER_COUNT = 25;

export interface IrSidState {
  /** The 25 write-only registers after the call; zero until written. Every call holds its own copy; do not mutate. */
  readonly regs: Uint8Array;
  /** Bit r is set when register r was written in the call. */
  readonly written: number;
  /** Values written to the control register of voice 1, 2 and 3 in this call, in write order. */
  control: [number[], number[], number[]];
  /** What the call did to the envelope of a voice around its attack; only for voices where the order of the writes matters. */
  attacks?: Partial<Record<0 | 1 | 2, IrAttack>>;
  /** For each voice whose gate goes off in the call: whether the envelope began to fall 33 ms later or at once, where the player has to be told. */
  releases?: Partial<Record<0 | 1 | 2, boolean>>;
}

/** An attack that is shaped within its call. */
export interface IrAttack {
  /** Cycles that the gate stayed off, with the attack/decay and sustain/release that were set in that time. */
  off?: { cycles: number; ad: number; sr: number };
  /** Levels that the envelope rose with a faster attack, whose rate is `rate`, before the attack rate of the note was set. */
  level?: number;
  rate?: number;
  /** Whether the envelope began to rise 33 ms after the gate or at once. Only known where the player has to be told. */
  late?: boolean;
}

export interface IrCall {
  index: number;
  /** Cycle, counted from engine start, of the first write of the call. */
  startCycle: number;
  /** Cycle of the last write of the call. */
  endCycle: number;
  /** Number of writes in the call, over all SIDs. */
  writes: number;
  /** One entry per SID, indexed by the zero-based SID number. */
  sids: IrSidState[];
}

export interface IrUnsupportedStream {
  sid: number;
  register: number;
  writes: number;
  /** Number of separate runs of dense writes. */
  runs: number;
  firstCycle: number;
  lastCycle: number;
  /** Writes per second over the whole horizon. */
  ratePerSecond: number;
}

export interface IrUnsupported {
  /** Writes removed from the call structure. */
  writes: number;
  /** writes divided by all writes inside the horizon (0 when there are none). */
  share: number;
  /** Writes per second over the whole horizon. */
  ratePerSecond: number;
  streams: IrUnsupportedStream[];
}

export interface IrJitter {
  /** A spacing counts as regular when it differs from the period by at most this many cycles. */
  toleranceCycles: number;
  /** Largest absolute deviation from the period among the regular spacings. */
  jitterCycles: number;
  /** Number of spacings between consecutive call starts outside the tolerance. */
  irregularSpacings: number;
  /** irregularSpacings divided by the number of spacings (0 when there is none). */
  irregularShare: number;
  /** Largest absolute deviation from the period among all spacings. */
  maxDeviationCycles: number;
}

export interface FrameIr {
  version: 1;
  clock: IrClock;
  clockHz: number;
  frameCycles: number;
  /** Last cycle that is part of the IR, counted from engine start. */
  horizonCycles: number;
  /** Seconds covered by the IR, from the origin cycle (0 when unknown) to the horizon. */
  seconds: number;
  sidCount: number;
  /** Writes inside the horizon, including the unsupported ones. */
  totalWrites: number;
  /** Writes inside the horizon to register offsets $19 to $1F, which no SID register implements. They are not part of the IR. */
  ignoredWrites: number;
  calls: IrCall[];
  /** Median spacing of call starts in cycles, 0 with fewer than two calls. */
  periodCycles: number;
  /** round(frameCycles / periodCycles), 0 with fewer than two calls. */
  callsPerFrame: number;
  /** frameCycles / periodCycles, 0 with fewer than two calls. */
  callsPerFrameExact: number;
  jitter: IrJitter;
  unsupported: IrUnsupported;
  warnings: string[];
}

export interface IrOptions {
  /** Default PAL. */
  clock?: IrClock;
  /** Records after this cycle are ignored. Default: no limit. */
  horizonCycles?: number;
  /** Cycle at which PCM starts; used for the length of the covered time only. Default 0. */
  originCycle?: number;
  /** Burst gap of the shared call grouping. Default 2,000 cycles. */
  burstGapCycles?: number;
  /** Number of SIDs. Default: highest SID in the trace plus one, at least one. */
  sidCount?: number;
  /** Writes to one register closer than this are dense. Default 1,000 cycles. */
  streamGapCycles?: number;
  /** A dense run of at least this many writes to one register is unsupported. Default 32. */
  streamMinWrites?: number;
  /** Tolerance of the call spacing in cycles. Default 1 percent of the period, at least 1. */
  jitterToleranceCycles?: number;
  /**
   * Splits a call whose writes come in several bursts that set the same registers again, and joins no writes that are
   * more than half a frame apart, also in a tune that writes rarely. Default false.
   */
  splitRepeats?: boolean;
}

export const DEFAULT_STREAM_GAP_CYCLES = 1_000;
export const DEFAULT_STREAM_MIN_WRITES = 32;

/** Register index of the control register of a zero-based voice. */
export function controlRegister(voice: number): number {
  return voice * 7 + 4;
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Marks writes that belong to a dense run of at least `minWrites` writes to one register, each at most `gap`
 * cycles after the previous one. Limits of the rule: a sample player slower than about 985 writes per second
 * (gap 1,000 cycles) is not detected and stays in the call structure; a tight loop of 32 or more writes to one
 * register inside a single call (for example a register clearing or sweeping loop) is detected as a stream.
 */
function findStreams(
  writes: TraceWrite[],
  gap: number,
  minWrites: number,
  seconds: number,
): { dense: Uint8Array; streams: IrUnsupportedStream[] } {
  const dense = new Uint8Array(writes.length);
  const bySource = new Map<number, number[]>();
  writes.forEach((w, i) => {
    const key = w.sid * 32 + w.reg;
    const list = bySource.get(key);
    if (list) list.push(i);
    else bySource.set(key, [i]);
  });
  const streams: IrUnsupportedStream[] = [];
  for (const [key, list] of [...bySource].sort((a, b) => a[0] - b[0])) {
    let count = 0;
    let runs = 0;
    let first = Infinity;
    let last = -Infinity;
    let start = 0;
    const flush = (end: number): void => {
      if (end - start < minWrites) return;
      runs++;
      count += end - start;
      for (let k = start; k < end; k++) dense[list[k]] = 1;
      first = Math.min(first, writes[list[start]].cycle);
      last = Math.max(last, writes[list[end - 1]].cycle);
    };
    for (let k = 1; k < list.length; k++) {
      if (writes[list[k]].cycle - writes[list[k - 1]].cycle > gap) {
        flush(k);
        start = k;
      }
    }
    flush(list.length);
    if (count) {
      streams.push({
        sid: Math.floor(key / 32),
        register: key % 32,
        writes: count,
        runs,
        firstCycle: first,
        lastCycle: last,
        ratePerSecond: seconds > 0 ? count / seconds : 0,
      });
    }
  }
  return { dense, streams };
}

/**
 * Splits groups that hold two player calls. At several calls per frame a call whose writes start late (a note start does
 * more work) can end less than the burst gap before the next call. Such a group is followed by the next one only after
 * about two periods. It is split at its longest pause when that pause leaves each part about one period from its
 * neighbour and the second part writes a register that the first part already wrote.
 */
export function splitMergedCalls(groups: TraceWrite[][]): TraceWrite[][] {
  const period = median(groups.slice(1).map((g, i) => g[0]!.cycle - groups[i]![0]!.cycle));
  if (!period) return groups;
  const out: TraceWrite[][] = [];
  for (let i = 0; i < groups.length; i++) {
    let group = groups[i]!;
    const next = groups[i + 1]?.[0]?.cycle;
    while (next !== undefined && next - group[0]!.cycle > 1.6 * period) {
      const remaining = next - group[0]!.cycle;
      let at = 0;
      let pause = 0;
      const seen = new Set<number>();
      let repeats = new Set<number>();
      for (let j = 1; j < group.length; j++) {
        seen.add(group[j - 1]!.sid * 32 + group[j - 1]!.reg);
        const gap = group[j]!.cycle - group[j - 1]!.cycle;
        const first = group[j]!.cycle - group[0]!.cycle;
        if (gap > pause && first > 0.5 * period && remaining - first > 0.5 * period && remaining - first < 1.5 * period) {
          pause = gap;
          at = j;
          repeats = new Set(seen);
        }
      }
      if (!at || !group.slice(at).some((w) => repeats.has(w.sid * 32 + w.reg))) break;
      out.push(group.slice(0, at));
      group = group.slice(at);
    }
    out.push(group);
  }
  return out;
}

/** Fewest registers that a burst sets again when it is a player call of its own. */
const REPEATED_REGISTERS = 6;
/** Registers that are looked at from a burst on when a slow player makes a burst of each voice. */
const AHEAD_REGISTERS = 12;
/** Pause in cycles between the bursts of a slow player, and the writes per register from which its group is looked at. */
const SLOW_PLAYER_GAP = 500;
const CROWDED_WRITES = 1.8;

/**
 * Splits groups that hold several player calls of one frame. The call grouping joins writes that are less than half a
 * median period apart, because a slow call can pause. A tune that calls its player once per frame in most places and
 * twice, at uneven distances, in others would lose every second call there. A burst after a pause of more than `gap`
 * cycles is a call of its own when most of its registers were set in the call before it. An interrupt for samples slows a
 * player down so much that each voice becomes a burst of its own and no pause between two calls is longer than the ones
 * within them. In a group that still sets its registers about twice, the bursts that follow count too, and a call begins
 * at the burst from which the most registers repeat.
 */
export function splitRepeatedCalls(groups: TraceWrite[][], gap: number): TraceWrite[][] {
  return splitAtRepeats(groups, gap, false).flatMap((group) => {
    const registers = new Set(group.map((w) => w.sid * 32 + w.reg)).size;
    return registers >= AHEAD_REGISTERS && group.length >= CROWDED_WRITES * registers ? splitAtRepeats([group], Math.min(gap, SLOW_PLAYER_GAP), true) : [group];
  });
}

function splitAtRepeats(groups: TraceWrite[][], gap: number, slow: boolean): TraceWrite[][] {
  return groups.flatMap((group) => {
    const parts: TraceWrite[][] = [];
    let part: TraceWrite[] = [];
    const endOf = (from: number): number => {
      let to = from + 1;
      while (to < group.length && group[to]!.cycle - group[to - 1]!.cycle <= gap) to++;
      return to;
    };
    const keyOf = (w: TraceWrite): number => w.sid * 32 + w.reg;
    /** How many of the registers that are set from `from` on were set before, or 0 when they are not the most of them. */
    const repeated = (from: number, before: ReadonlySet<number>): number => {
      const ahead = new Set<number>();
      for (let i = from; i < Math.min(group.length, from + 4 * AHEAD_REGISTERS) && ahead.size < AHEAD_REGISTERS; i++) ahead.add(keyOf(group[i]!));
      const again = [...ahead].filter((key) => before.has(key)).length;
      return ahead.size === AHEAD_REGISTERS && again > AHEAD_REGISTERS / 2 ? again : 0;
    };
    for (let from = 0; from < group.length;) {
      const to = endOf(from);
      const burst = group.slice(from, to);
      const before = new Set(part.map(keyOf));
      const own = new Set(burst.map(keyOf));
      const again = [...own].filter((key) => before.has(key)).length;
      const ahead = slow ? repeated(from, before) : 0;
      if (slow ? ahead && ahead >= repeated(to, new Set([...before, ...own])) : again >= REPEATED_REGISTERS && again > own.size / 2) {
        parts.push(part);
        part = [];
      }
      for (const write of burst) part.push(write);
      from = to;
    }
    parts.push(part);
    return parts;
  });
}

/** A shorter gap or rise makes no audible difference. */
const LEAST_GAP_CYCLES = 400;
const LEAST_RISE = 3;
/** Cycles per level of the fastest attacks. */
const FAST_ATTACK_CYCLES = [9, 32, 63];

/** The attack of one voice in the writes of a call, when the time between its writes shapes it. */
function shapedAttack(writes: TraceWrite[], voice: number, before: Uint8Array): IrAttack | undefined {
  const control = controlRegister(voice);
  let ad = before[control + 1]!, sr = before[control + 2]!, gate = (before[control]! & 1) === 1;
  let offAt: number | undefined, onAt: number | undefined, risen = 0;
  // The envelope that is set for the longest part of the gap.
  let since = 0, longest = 0, held = { ad, sr };
  const hold = (cycle: number): void => {
    if (offAt === undefined) return;
    if (cycle - since > longest) { longest = cycle - since; held = { ad, sr }; }
    since = cycle;
  };
  const attack: IrAttack = {};
  for (const { reg, value, cycle } of writes) {
    if (reg === control) {
      if (gate && !(value & 1)) { offAt = cycle; since = cycle; longest = 0; }
      if (!gate && value & 1) {
        hold(cycle);
        if (offAt !== undefined && longest >= LEAST_GAP_CYCLES) attack.off = { cycles: longest, ...held };
        offAt = undefined;
        onAt = cycle;
        risen = ad >> 4;
      }
      gate = (value & 1) === 1;
    } else if (reg === control + 1) {
      if (gate && onAt !== undefined && value >> 4 > risen && FAST_ATTACK_CYCLES[risen]) {
        const level = Math.round((cycle - onAt) / FAST_ATTACK_CYCLES[risen]!);
        if (level >= LEAST_RISE) { attack.level = level; attack.rate = risen; }
        onAt = undefined;
      }
      if (value !== ad) hold(cycle);
      ad = value;
    } else if (reg === control + 2) {
      if (value !== sr) hold(cycle);
      sr = value;
    }
  }
  return gate && (attack.off || attack.level) ? attack : undefined;
}

/**
 * The registers `after`, where each voice that had noise in the call `before`, but not in the `first` one, keeps the noise
 * and its frequency: longer noise is also in another group. When noise and the other waveform take turns in every call, up to the call `behind`, every second (`odd`)
 * pair has the other one.
 */
function withNoise(first: Uint8Array, before: Uint8Array, after: Uint8Array, behind: Uint8Array, odd: boolean): Uint8Array {
  const regs = Uint8Array.from(after);
  for (const voice of [0, 1, 2] as const) {
    const control = controlRegister(voice), from = before[control]!, to = after[control]!;
    if ((from & 0xf0) !== 0x80 || (to & 0xf0) === 0x80 || !(to & 0xf0) || (from ^ to) & 1) continue;
    if ((first[control]! & 0xf0) === 0x80 || odd && (behind[control]! & 0xf0) === 0x80) continue;
    regs[control] = from;
    regs[control - 4] = before[control - 4]!;
    regs[control - 3] = before[control - 3]!;
  }
  return regs;
}

const NO_REGISTERS = new Uint8Array(32);

/** Registers of a frequency or a pulse width, the bits that count, and the largest step of a sweep in one call, as a share of the value and in units. */
const SWEEPS = [0, 7, 14].flatMap((voice) => [[voice, 0xffff, 0.06, 0], [voice + 2, 0xfff, 0, 600]] as const);

/**
 * Follows the sweeps of two calls that become one. `before`, `at` and `regs` are the registers of three calls behind each
 * other, of which the last two are joined; `behind` is the call after them, and `regs` gets the result. A value above or
 * below those of both neighbours is the peak of a vibrato and stays. Otherwise the middle of the two values is the least early and the least late one. Larger steps
 * are notes of an arpeggio and are left alone, unless the pitch jumps for one call and comes back.
 */
function withSweeps(regs: Uint8Array, before: Uint8Array, at: Uint8Array, behind: Uint8Array, odd: boolean): Uint8Array {
  const value = (from: Uint8Array, reg: number, mask: number): number => (from[reg]! | from[reg + 1]! << 8) & mask;
  for (const [reg, mask, share, units] of SWEEPS) {
    const middle = value(at, reg, mask), last = value(regs, reg, mask), rise = middle - value(before, reg, mask), fall = middle - last;
    if (!rise || !fall) continue;
    // A value of one call between two equal ones is heard as a short jump, whatever its size.
    const jump = rise === fall;
    // Two values that take turns in every call take turns in every pair, or only one of them would be left.
    if (jump && value(behind, reg, mask) === middle && odd) continue;
    if (!jump && (fall * (value(behind, reg, mask) - last) > 0 || Math.max(Math.abs(rise), Math.abs(fall)) > Math.max(units, share * middle))) continue;
    const result = rise * fall > 0 ? middle : (middle + last) >> 1;
    regs[reg] = result & 255;
    regs[reg + 1] = result >> 8;
  }
  return regs;
}

/** Share of the calls in which a voice changes its frequency or its control register, above which two of its calls become one. */
const BUSY_SHARE = 0.5;
/** Largest usual step of a pulse width that moves in most calls and may move every second call instead. */
const SMALL_PULSE_STEP = 100;

/**
 * The IR of a tune that is called at even distances of `period` cycles, in which the voices that change in most calls change in
 * every second call. The other voices keep the time of each change. A voice that does not change costs the player little
 * time, so such a score often fits at the full call rate where the whole one does not. Undefined when no voice is that busy.
 */
export function joinBusyVoices(ir: FrameIr, period: number): FrameIr | undefined {
  const pairs = [0, 1].map((phase) => {
    const joined = joinCalls(ir, 2, period, phase).calls;
    let at = 0;
    const groups = ir.calls.map((call) => { while (joined[at + 1] && joined[at + 1]!.startCycle <= call.startCycle + period / 4) at += 1; return at; });
    return { joined, groups };
  });
  const calls = ir.calls.map((call) => ({ ...call, sids: call.sids.map((sid) => ({ ...sid, regs: Uint8Array.from(sid.regs), attacks: { ...sid.attacks }, control: [...sid.control] as IrSidState["control"] })) }));
  let found = false;
  for (let s = 0; s < ir.sidCount; s += 1) for (const voice of [0, 1, 2] as const) {
    const first = 7 * voice, control = controlRegister(voice), attacks = [0, 0], steps: number[] = [];
    let busy = 0;
    ir.calls.forEach((call, i) => {
      const regs = call.sids[s]!.regs, before = ir.calls[i - 1]?.sids[s]!.regs ?? NO_REGISTERS;
      if ([first, first + 1, control].some((register) => regs[register] !== before[register])) busy += 1;
      const step = Math.abs((regs[first + 2]! | regs[first + 3]! << 8) - (before[first + 2]! | before[first + 3]! << 8));
      if (step) steps.push(step);
      if (regs[control]! & 1 && !(before[control]! & 1)) attacks[pairs[0]!.groups[i] === pairs[0]!.groups[i - 1] ? 1 : 0]! += 1;
    });
    const all = busy > BUSY_SHARE * ir.calls.length;
    if (!all && !(steps.length > BUSY_SHARE * ir.calls.length && steps.sort((a, b) => a - b)[steps.length >> 1]! < SMALL_PULSE_STEP)) continue;
    found = true;
    const { joined, groups } = pairs[attacks[1]! > attacks[0]! ? 1 : 0]!;
    calls.forEach((call, i) => {
      const own = call.sids[s]!, from = joined[groups[i]!]!.sids[s]!, starts = groups[i] !== groups[i - 1];
      for (let register = all ? first : first + 2; register < (all ? first + 7 : first + 4); register += 1) own.regs[register] = from.regs[register]!;
      if (!all) return;
      own.control[voice] = starts ? from.control[voice] : [];
      delete own.attacks[voice];
      const attack = starts ? from.attacks?.[voice] : undefined;
      if (attack) own.attacks[voice] = attack;
    });
  }
  return found ? { ...ir, calls } : undefined;
}

/**
 * The IR of a tune that is called at even distances of `period` cycles, with `size` calls joined to one: its registers
 * are those of the last call. The calls are joined so that as many attacks as possible lie in the first call of a group,
 * which keeps their time. Noise of a single call stays, because its hit would be missing otherwise,
 * and so do the peaks of a vibrato. A sweep takes the middle of the joined values.
 */
export function joinCalls(ir: FrameIr, size: number, period: number, fixedPhase?: number): FrameIr {
  const base = ir.calls[0]?.startCycle ?? 0;
  const slots = ir.calls.map((call) => Math.round((call.startCycle - base) / period));
  const starts = new Array<number>(size).fill(0);
  ir.calls.forEach((call, i) => {
    const before = ir.calls[i - 1];
    call.sids.forEach((sid, s) => [0, 1, 2].forEach((voice) => {
      const control = controlRegister(voice);
      if (sid.regs[control]! & 1 && !(before && before.sids[s]!.regs[control]! & 1)) starts[slots[i]! % size]!++;
    }));
  });
  const phase = fixedPhase ?? starts.indexOf(Math.max(...starts));
  const calls: IrCall[] = [];
  let group = -1;
  ir.calls.forEach((call, i) => {
    const own = Math.floor((slots[i]! - phase + size) / size), last = calls[calls.length - 1];
    if (own !== group || !last) {
      group = own;
      const startCycle = base + Math.max(0, (own - 1) * size + phase) * period;
      calls.push({ ...call, index: calls.length, startCycle, endCycle: startCycle + call.endCycle - call.startCycle });
      return;
    }
    calls[calls.length - 1] = {
      ...last, writes: last.writes + call.writes,
      sids: call.sids.map((sid, s) => {
        const before = last.sids[s]!, attacks = { ...before.attacks, ...sid.attacks };
        return {
          regs: withSweeps(withNoise(i > 1 ? ir.calls[i - 2]!.sids[s]!.regs : NO_REGISTERS, before.regs, sid.regs, (ir.calls[i + 1] ?? call).sids[s]!.regs, calls.length % 2 === 1), (ir.calls[i - 2] ?? ir.calls[i - 1]!).sids[s]!.regs, ir.calls[i - 1]!.sids[s]!.regs, (ir.calls[i + 1] ?? call).sids[s]!.regs, calls.length % 2 === 1), written: before.written | sid.written, ...(Object.keys(attacks).length ? { attacks } : {}),
          control: sid.control.map((list, voice) => [...before.control[voice]!, ...list]) as IrSidState["control"],
        };
      }),
    };
  });
  // A gate that goes on and off again within a group stays on until the next one, or the attack would be lost. A pulse of
  // one call that only sets the test bit sounds with the waveform of the call behind it.
  calls.forEach((call, i) => call.sids.forEach((sid, s) => [0, 1, 2].forEach((voice) => {
    const control = controlRegister(voice), last = sid.regs[control]!, next = calls[i + 1]?.sids[s]!.regs[control];
    if (calls[i - 1] && calls[i - 1]!.sids[s]!.regs[control]! & 1) return;
    const within = !(last & 1) && sid.control[voice as 0 | 1 | 2].some((value) => value & 1);
    if (!within && (next === undefined || (last & 0xf1) !== 1 || next & 1 || !(next & 0xf0))) return;
    const regs = Uint8Array.from(sid.regs);
    regs[control] = (within ? last : next!) | 1;
    call.sids[s] = { ...sid, regs };
  })));
  return { ...ir, calls, periodCycles: ir.periodCycles * size, callsPerFrame: Math.max(1, Math.round(ir.frameCycles / (period * size))), callsPerFrameExact: ir.frameCycles / (period * size) };
}

/** Builds the frame-state IR of a packed trace (four Float64 values per write: sid, register, value, cycle). */
export function buildIr(trace: Float64Array, options: IrOptions = {}): FrameIr {
  const clock = options.clock ?? "PAL";
  if (clock !== "PAL" && clock !== "NTSC") throw new RangeError(`clock must be PAL or NTSC, got ${String(clock)}`);
  const gap = options.burstGapCycles ?? DEFAULT_BURST_GAP;
  const streamGap = options.streamGapCycles ?? DEFAULT_STREAM_GAP_CYCLES;
  const streamMin = options.streamMinWrites ?? DEFAULT_STREAM_MIN_WRITES;
  if (!(gap >= 1) || !(streamGap >= 1) || !(streamMin >= 2)) {
    throw new RangeError("burstGapCycles and streamGapCycles must be at least 1 and streamMinWrites at least 2");
  }
  const clockHz = IR_CLOCK_HZ[clock];
  const frameCycles = IR_FRAME_CYCLES[clock];
  const origin = options.originCycle ?? 0;

  const limit = options.horizonCycles ?? Infinity;
  // The whole trace is validated first, so that an invalid record is never dropped silently. Tunes sometimes
  // write to $D419-$D41F; the trace holds these, but they are not registers of the SID, so they are ignored.
  if (trace.length % 4) throw new VerifyError("invalid_trace", "Trace must contain groups of four Float64 values");
  for (let i = 0; i < trace.length; i += 4) {
    const sid = trace[i]!, reg = trace[i + 1]!, value = trace[i + 2]!, cycle = trace[i + 3]!;
    const finite = Number.isFinite(sid) && Number.isFinite(reg) && Number.isFinite(value) && Number.isFinite(cycle);
    if (!finite || sid < 0 || reg < 0 || reg > 0x1f || value < 0 || value > 255 || cycle < 0) {
      throw new VerifyError("invalid_trace", `Invalid SID write at record ${i / 4}`);
    }
  }
  const wide: number[] = [];
  let ignoredWrites = 0;
  let dropped = false;
  for (let i = 0; i < trace.length; i += 4) {
    if (trace[i + 1] > 0x18) {
      dropped = true;
      if (trace[i + 3] <= limit) ignoredWrites++;
    } else {
      wide.push(trace[i], trace[i + 1], trace[i + 2], trace[i + 3]);
    }
  }
  const all = traceWrites(dropped ? Float64Array.from(wide) : trace);
  const inside = all.filter((w) => w.cycle <= limit);
  const lastCycle = inside.length ? inside[inside.length - 1].cycle : origin;
  const horizonCycles = options.horizonCycles ?? lastCycle;
  const seconds = Math.max(0, horizonCycles - origin) / clockHz;
  let sidCount = options.sidCount ?? 1;
  if (options.sidCount === undefined) for (const w of inside) sidCount = Math.max(sidCount, w.sid + 1);
  if (!Number.isInteger(sidCount) || sidCount < 1) throw new RangeError("sidCount must be a positive integer");
  for (const w of inside) {
    if (w.sid >= sidCount) throw new RangeError(`write to SID ${w.sid} but sidCount is ${sidCount}`);
  }

  const { dense, streams } = findStreams(inside, streamGap, streamMin, seconds);
  const periodic = inside.filter((_, i) => !dense[i]);
  const merged = splitMergedCalls(callGroups(periodic, gap, options.splitRepeats ? frameCycles / 2 : undefined));
  const groups = options.splitRepeats ? splitRepeatedCalls(merged, gap) : merged;

  const zero = (): Uint8Array => new Uint8Array(SID_REGISTER_COUNT);
  let current: Uint8Array[] = Array.from({ length: sidCount }, zero);
  const calls: IrCall[] = groups.map((group, index) => {
    const touched = new Map<number, { regs: Uint8Array; written: number; control: [number[], number[], number[]] }>();
    for (const w of group) {
      let state = touched.get(w.sid);
      if (!state) {
        state = { regs: current[w.sid].slice(), written: 0, control: [[], [], []] };
        touched.set(w.sid, state);
      }
      state.regs[w.reg] = w.value;
      state.written |= 1 << w.reg;
      for (let v = 0; v < 3; v++) if (w.reg === controlRegister(v)) state.control[v].push(w.value);
    }
    const sids: IrSidState[] = current.map((regs, sid) => touched.get(sid) ?? { regs: regs.slice(), written: 0, control: [[], [], []] });
    touched.forEach((state, sid) => {
      const own = group.filter((w) => w.sid === sid);
      for (const v of [0, 1, 2] as const) {
        if (!(state.regs[controlRegister(v)]! & 1) || !(state.written & 1 << controlRegister(v))) continue;
        const attack = shapedAttack(own, v, current[sid]!);
        if (attack) (sids[sid]!.attacks ??= {})[v] = attack;
      }
    });
    current = sids.map((s) => s.regs);
    return {
      index,
      startCycle: group[0].cycle,
      endCycle: group[group.length - 1].cycle,
      writes: group.length,
      sids,
    };
  });

  const spacings = calls.slice(1).map((c, i) => c.startCycle - calls[i].startCycle);
  const periodCycles = median(spacings);
  const tolerance = options.jitterToleranceCycles ?? Math.max(1, Math.round(periodCycles * 0.01));
  let jitterCycles = 0;
  let maxDeviationCycles = 0;
  let irregularSpacings = 0;
  for (const s of spacings) {
    const dev = Math.abs(s - periodCycles);
    maxDeviationCycles = Math.max(maxDeviationCycles, dev);
    if (dev > tolerance) irregularSpacings++;
    else jitterCycles = Math.max(jitterCycles, dev);
  }
  const unsupportedWrites = streams.reduce((n, s) => n + s.writes, 0);
  const warnings: string[] = [];
  if (!calls.length) warnings.push("no periodic call found");
  if (calls.length === 1 && periodic.length > 1000) {
    warnings.push("all writes merged into one call; the call period may be shorter than the burst gap");
  }
  if (calls.length >= 2 && periodCycles < 2 * gap) {
    warnings.push(`call period ${periodCycles} cycles is below twice the burst gap ${gap}; calls may be merged`);
  }
  return {
    version: 1,
    clock,
    clockHz,
    frameCycles,
    horizonCycles,
    seconds,
    sidCount,
    totalWrites: inside.length,
    ignoredWrites,
    calls,
    periodCycles,
    callsPerFrame: periodCycles ? Math.round(frameCycles / periodCycles) : 0,
    callsPerFrameExact: periodCycles ? frameCycles / periodCycles : 0,
    jitter: {
      toleranceCycles: tolerance,
      jitterCycles,
      irregularSpacings,
      irregularShare: spacings.length ? irregularSpacings / spacings.length : 0,
      maxDeviationCycles,
    },
    unsupported: {
      writes: unsupportedWrites,
      share: inside.length ? unsupportedWrites / inside.length : 0,
      ratePerSecond: seconds > 0 ? unsupportedWrites / seconds : 0,
      streams,
    },
    warnings,
  };
}
