// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// Judges whether a score, compiled and played as a SID program, can be told apart from an original tune, and lists what
// differs, grouped by cause and ordered by how much of it is heard. The report is made for a refinement loop: change
// the score (or the language), run again, compare `score` and `groups`.

import { envelopeStarts, lateAttack, type Attack } from "./attacks.js";
import { fasterVoice, stepsOf } from "./changes.js";
import type { SidEngine, TraceResult } from "../engine/types.js";
import type { SidClock } from "../engine/types.js";
import { DEFAULT_POWER_ON_DELAY, WHOLE_TUNE_RECORDS } from "../engine/types.js";
import type { ScoreModel } from "../analyze/music.js";
import { parseSidFile } from "../sidFile.js";
import { CLOCK, buildTimeline, STEP_SECONDS, stepsIn, type Onset, type Timeline } from "./timeline.js";
import { compareTimelines, waveName, type Difference, type DifferenceClass } from "./differences.js";
import { compareFlutter } from "./flutter.js";
import { HEARING_HOP, HEARING_RATE, loudness, perceivedDifference } from "./hearing.js";

export const REPLICA_SCHEMA = "sidwave-replica/1";
/**
 * Perceived difference (see perceivedDifference) above which a moment is audible, and the hops in a row it must last.
 * Set by scripts/calibrate-replica.mjs: every change that keeps the sound stays below, see the design notes.
 */
export const AUDIBLE_DIFFERENCE = 0.12;
export const AUDIBLE_HOPS = 2;
/**
 * The perceived difference above which a moment counts although no register differs audibly. The same tune differs from
 * itself by up to 0.4 when its player calls start up to 320 cycles late, as they do on a real machine: the oscillators
 * run freely, so voices that share a pitch add up differently on every playback (scripts/calibrate-replica.mjs).
 */
export const AUDIBLE_PHASE_DIFFERENCE = 0.45;
/**
 * Other start delays with which both tunes are played again when a moment is above that limit. Where the original differs
 * from itself as much as from the replica, the phase of the oscillators explains the difference. A drum starts at another
 * place in the noise and the pulse each time, so the largest difference within `CONTROL_HOPS` counts.
 */
const CONTROL_DELAYS = [7000, 5211, 2503];
const CONTROL_HOPS = 8;

/** identical: the registers agree. transparent: every difference is below the hearing thresholds. audible: some are above. */
export type ReplicaVerdict = "identical" | "transparent" | "audible";

export interface ScorePlace { section: string; bar: number; beat: number; voice?: number; note?: string }

export interface DifferenceGroup {
  class: DifferenceClass;
  voice?: number;
  sid: number;
  /** The sound of the original that the differences belong to: ADSR and first waveform. */
  instrument?: string;
  count: number;
  /** Total length in seconds. */
  seconds: number;
  /** Share of the audible difference of the whole tune that falls into these moments, 0..1. */
  impact: number;
  /** Largest difference in units of the hearing threshold. */
  times: number;
  /** What to look at in the score. */
  hint: string;
  /** The largest differences of the group, with their place in the score. */
  examples: Array<Difference & { place?: ScorePlace }>;
}

export interface ReplicaReport {
  schema: typeof REPLICA_SCHEMA;
  /** Only the registers were compared; the verdict needs a run with the sound. */
  registersOnly?: true;
  verdict: ReplicaVerdict;
  /** 100 when nothing is audible; otherwise the share of the sounding time without an audible difference. */
  score: number;
  seconds: number;
  clock: SidClock;
  /** Seconds that the replica starts later than the original; removed before the comparison. */
  lag: number;
  notes: { original: number; replica: number; matched: number };
  audible: {
    /** Seconds with a register difference above its threshold or with a perceived difference above the limit. */
    seconds: number;
    /** Perceived difference of the rendered sound: 0 equal, 1 sound against silence. */
    mean: number;
    /** Seconds in which the sound differs although no register does: free-running oscillators in another phase. Not counted as audible. */
    phaseSeconds: number;
    p95: number;
    worst: number;
  };
  /** Moments to listen to first: seconds from the start of the original. */
  worst: Array<{ start: number; end: number; difference: number; classes: DifferenceClass[] }>;
  classes: Partial<Record<DifferenceClass, { count: number; seconds: number }>>;
  groups: DifferenceGroup[];
  /** All differences in time order; left out of the text report. */
  differences: Difference[];
}

const HINTS: Record<DifferenceClass, string> = {
  missing_note: "add the note, or check that the voice is not muted by a too low sustain, a volume or a hard restart",
  extra_note: "remove the note, tie it (~), or play it legato so that it has no attack of its own",
  wrong_note: "correct the note, the transposition of its section, or source_note of the instrument",
  timing: "move the note: tempo, swing, len, or an on_beat grid that matches the original's frames",
  pitch: "vibrato, slide, portamento, detune, bend, or the note and cents fields of the wavetable steps",
  waveform: "wave, ring, sync and test of the wavetable steps and their frames",
  pulse_width: "pulse_width and the pulsetable: start value, add per frame, turning points, reset",
  level: "adsr, the gate length, hard_restart, level or the volume of the section",
  cutoff: "the filtertable: cutoff, add per frame, to ramps, or filter moves of the section",
  resonance: "resonance of the filtertable or of the SID's filter",
  filter_mode: "type of the filtertable steps",
  filter_route: "route of the filter owner, or filter: true on the voices that go through it",
  sample: "samples: method volume for $D418 samples, method oscillator for samples on a voice",
  flutter: "the speed of an arpeggio, a trill or a table whose steps last one call: calls of the steps, call_rate",
  sound: "no register value differs here: an earlier pitch or timing difference moved the oscillators against each other (fix that first), or the order of writes in a call, hard_restart, test steps or sample data differ. Attacks that begin at different times: gate_first, start_level, or the envelope of the restart. A voice that changes less often: call_rate, or calls of the steps",
};

/** An attack this many seconds before a difference in the sound can be its cause. */
const ATTACK_BEFORE_SOUND = 0.1;
/** The changes of a voice are counted from this many seconds before a difference in the sound until as many behind it. */
const STEPS_AROUND_SOUND = 0.02;

export interface ReplicaInput {
  bytes: Uint8Array;
  song?: number;
  /** Note model of the score, to name bars and beats. */
  model?: ScoreModel;
}

export interface ReplicaOptions {
  seconds: number;
  /** Register traces (SIDLite is enough). */
  engine: SidEngine;
  /** Renders of the sound (reSIDfp). */
  audioEngine: SidEngine;
  signal?: AbortSignal;
  /** Compare the registers only, without rendering the sound: about three times as fast, for the steps of a refinement loop. */
  registersOnly?: boolean;
}

export interface ReplicaResult { report: ReplicaReport; original: Int16Array; replica: Int16Array }

/** Notes that a tune needs before a lag of more than three seconds is believed. */
const LEAST_NOTES = 12;

/** The lag at which most attacks of the two tunes fall together, exact to the median of their distances; undefined without attacks that can belong together. */
export function findStart(a: Onset[][], b: Onset[][]): number | undefined {
  const votesWithin = (from: number, to: number): number[] =>
    a.flatMap((voice, v) => voice.slice(0, 16).flatMap((x) => (b[v] ?? []).slice(0, 16).map((y) => y.time - x.time))).filter((by) => Math.abs(by) >= from && Math.abs(by) < to);
  const matched = (a: Onset[][], b: Onset[][], lag: number) => a.flatMap((voice, v) => {
    const other = b[v] ?? [];
    const out: number[] = [];
    let j = 0;
    for (const x of voice.slice(0, 400)) {
      while (j + 1 < other.length && Math.abs(other[j + 1]!.time - lag - x.time) <= Math.abs(other[j]!.time - lag - x.time)) j += 1;
      if (other[j] && Math.abs(other[j]!.time - lag - x.time) < 0.008) out.push(other[j]!.time - lag - x.time);
    }
    return out;
  });
  const end = Math.max(0, ...[...a, ...b].map((voice) => voice[Math.min(voice.length, 400) - 1]?.time ?? 0));
  const heard = (from: Onset[][], lag: number) =>
    from.reduce((sum, voice) => sum + voice.slice(0, 400).filter(({ time }) => time + lag >= 0 && time + lag <= end).length, 0);
  const residuals = (lag: number) => matched(a, b, lag);
  /** Share of the notes that both tunes have, among those that sound while both play. */
  const share = (lag: number) => (residuals(lag).length + matched(b, a, -lag).length) / Math.max(1, heard(a, lag) + heard(b, -lag));
  /** Notes that both have, less those that only one of them has. */
  const excess = (lag: number) => (2 * share(lag) - 1) * (heard(a, lag) + heard(b, -lag));
  const search = (votes: number[], fit: (lag: number) => number): number | undefined => {
    let best: number | undefined, most = -1;
    for (const lag of new Set(votes.map((n) => Math.round(n * 1000) / 1000))) {
      const hits = fit(lag);
      if (hits > most || (hits === most && Math.abs(lag) < Math.abs(best!))) { most = hits; best = lag; }
    }
    return best;
  };
  let lag = search(votesWithin(0, 3), (by) => residuals(by).length);
  // A tune can begin with a long pause that the score leaves out. Repeated bars also fit at a wrong distance, so a far lag
  // has to place nearly all notes.
  if ((lag === undefined || share(lag) < 0.8) && Math.min(heard(a, 0), heard(b, 0)) >= LEAST_NOTES) lag = search(votesWithin(3, 30).filter((far) => share(far) > 0.9 && heard(a, far) > 0.6 * heard(a, 0)), excess) ?? lag;
  if (lag === undefined) return undefined;
  const rest = residuals(lag).sort((x, y) => x - y);
  return lag + (rest.length ? rest[rest.length >> 1]! : 0);
}

/** The time of the first sample in the volume register, for tunes whose notes do not give a lag; 0 without one. */
function firstSample({ chips, steps }: Timeline): number {
  // A few milliseconds are the volume writes of the program's start, not a sound.
  const least = stepsIn(0.01);
  for (let t = 0; t + least <= steps; t += 1) if (chips.some((chip) => chip.stream.subarray(t, t + least).every(Boolean))) return t * STEP_SECONDS;
  return 0;
}

function modelsOf(bytes: Uint8Array, chips: number): Array<"6581" | "8580"> {
  const file = parseSidFile(bytes);
  return Array.from({ length: chips }, (_, i) => (file.sidModels[i] === "6581" ? "6581" : "8580"));
}

export async function judgeReplica(original: ReplicaInput, replica: ReplicaInput, options: ReplicaOptions): Promise<ReplicaResult> {
  let { seconds } = options;
  const clock: SidClock = parseSidFile(original.bytes).clock === "NTSC" ? "NTSC" : "PAL";
  const model = modelsOf(original.bytes, 1)[0]!;
  // The replica is traced a little longer, because it may start later.
  const margin = 1.5;
  const request = (input: ReplicaInput) => ({ sid: input.bytes, clock, seconds: seconds + margin, ...(input.song === undefined ? {} : { song: input.song }), ...(options.signal ? { signal: options.signal } : {}) });
  const [ta, tb] = [await options.engine.trace({ ...request(original), sampleRate: 8000, maxRecords: WHOLE_TUNE_RECORDS }), await options.engine.trace({ ...request(replica), sampleRate: 8000, maxRecords: WHOLE_TUNE_RECORDS })];
  const [early, late] = [buildTimeline(ta, Math.min(seconds, 40)), buildTimeline(tb, Math.min(seconds, 40))];
  // A few notes next to samples can be gates that only prepare the voices for them, so the samples decide.
  const notes = Math.min(...[early, late].map(({ onsets }) => onsets.reduce((sum, voice) => sum + voice.length, 0)));
  const [sampleA, sampleB] = [firstSample(early), firstSample(late)];
  const lag = (notes < LEAST_NOTES && sampleA && sampleB ? undefined : findStart(early.onsets, late.onsets)) ?? sampleB - sampleA;
  // The comparison ends where the requested time of the first tune ends, or where the recording of the second one does.
  seconds = lag < 0 ? seconds + lag : Math.min(seconds, seconds + margin - lag);
  const shift = (trace: TraceResult, by: number) => ({ records: trace.records, count: trace.count, clock: trace.clock, originCycle: trace.originCycle + by * CLOCK[clock] });
  // Only the later one is moved, so that nothing is cut off at the start.
  const a = buildTimeline(shift(ta, Math.max(0, -lag)), seconds);
  const b = buildTimeline(shift(tb, Math.max(0, lag)), seconds);
  const differences = [...compareTimelines(a, b, modelsOf(original.bytes, a.chips.length)),
    ...compareFlutter(shift(ta, Math.max(0, -lag)), shift(tb, Math.max(0, lag)), a, b)];

  const audio = (input: ReplicaInput) => options.audioEngine.render({ ...request(input), sampleRate: HEARING_RATE, model });
  const none = new Float32Array(0) as unknown as Awaited<ReturnType<typeof audio>>["samples"];
  const pcmA = options.registersOnly ? none : (await audio(original)).samples, pcmB = options.registersOnly ? none : (await audio(replica)).samples;
  const length = Math.floor(seconds * HEARING_RATE);
  const startA = Math.round(Math.max(0, -lag) * HEARING_RATE), startB = Math.round(Math.max(0, lag) * HEARING_RATE);
  const hop = HEARING_HOP / HEARING_RATE;
  const perceived = options.registersOnly ? new Float32Array(Math.floor(seconds / hop)) : perceivedDifference(loudness(pcmA, startA, length), loudness(pcmB, startB, length));

  // Moments that are audible in the sound: AUDIBLE_HOPS in a row.
  const loud = new Uint8Array(perceived.length);
  for (let from = 0; from < perceived.length;) {
    let to = from;
    while (to < perceived.length && perceived[to]! > AUDIBLE_DIFFERENCE) to += 1;
    if (to - from >= AUDIBLE_HOPS) loud.fill(1, from, to);
    from = Math.max(to, from + 1);
  }
  // Before the first note a player only sets up the chip. The volume register then clicks once, at a time that the alignment
  // of the notes does not fix, so the sound is compared from the first note of either file on.
  const firstNote = Math.min(...[...a.onsets, ...b.onsets].map((voice) => voice[0]?.time ?? Infinity));
  if (Number.isFinite(firstNote)) loud.fill(0, 0, Math.min(loud.length, Math.floor(firstNote / hop) + 1));
  const explained = new Uint8Array(perceived.length);
  for (const d of differences) explained.fill(1, Math.max(0, Math.floor(d.start / hop) - 2), Math.min(perceived.length, Math.ceil(d.end / hop) + 3));
  let phaseHops = 0;
  for (let i = 0; i < perceived.length; i += 1) if (loud[i] && !explained[i] && perceived[i]! <= AUDIBLE_PHASE_DIFFERENCE) { loud[i] = 0; phaseHops += 1; }
  const unexplained = () => perceived.some((_, i) => loud[i] && !explained[i]);
  // Two chips that play the same high note cancel or add up in one channel, and 0.2 ms between their attacks decide which. With
  // the chips on two channels a listener does not hear that, and a fault of the replica is still there.
  if (a.chips.length > 1 && unexplained()) {
    const stereo = async (input: ReplicaInput) => (await options.audioEngine.render({ ...request(input), sampleRate: HEARING_RATE, model, channels: 2 })).samples;
    const both = await stereo(original), other = await stereo(replica);
    // The engine plays the other chip at half the level on each side, which the difference of the two sides removes.
    const sides = [0, 1].map((side) => {
      const [m, n] = [both, other].map((samples) => Int16Array.from({ length: samples.length >> 1 }, (_, i) => (samples[2 * i + side]! - samples[2 * i + 1 - side]! / 2) / 1.5)) as [Int16Array, Int16Array];
      return perceivedDifference(loudness(m, startA, length), loudness(n, startB, length));
    });
    for (let i = 0; i < perceived.length; i += 1) {
      if (!loud[i] || explained[i]) continue;
      const apart = Math.max(...sides.flatMap((side) => [...side.subarray(Math.max(0, i - 1), i + 2)]));
      if (apart <= AUDIBLE_PHASE_DIFFERENCE) { loud[i] = 0; phaseHops += 1; }
    }
  }
  for (const powerOnDelay of CONTROL_DELAYS) {
    if (!unexplained()) break;
    // The shorter delay moves the whole tune forward; what is left of the shift is less than one sample.
    const earlier = Math.round(((DEFAULT_POWER_ON_DELAY - powerOnDelay) / CLOCK[clock]) * HEARING_RATE);
    const reference = loudness(pcmA, startA + earlier, length - earlier);
    const against = async (input: ReplicaInput, start: number) =>
      perceivedDifference(reference, loudness((await options.audioEngine.render({ ...request(input), sampleRate: HEARING_RATE, model, powerOnDelay })).samples, start, length - earlier));
    const [control, again] = [await against(original, startA), await against(replica, startB)];
    for (let i = 0; i < perceived.length; i += 1) {
      if (!loud[i] || explained[i]) continue;
      // A fault of the replica is there at every start delay, a difference by chance is not. The hops of the two renderings
      // are up to a few milliseconds apart, so the neighbouring ones belong to the same moment.
      const persists = Math.max(...again.subarray(Math.max(0, i - 1), i + 2));
      const usual = Math.max(AUDIBLE_PHASE_DIFFERENCE, ...control.subarray(Math.max(0, i - CONTROL_HOPS), i + CONTROL_HOPS + 1));
      if (Math.min(perceived[i]!, persists) <= usual) { loud[i] = 0; phaseHops += 1; }
    }
  }
  // What is heard but not seen in the registers is a difference of its own. An attack that begins late is a cause that the
  // order of the writes explains.
  const aligned = unexplained() ? [shift(ta, Math.max(0, -lag)), shift(tb, Math.max(0, lag))] : [];
  const [startsA, startsB] = aligned.map(envelopeStarts), [stepsA, stepsB] = aligned.map(stepsOf);
  const waits = (start: Attack | undefined, release: boolean): string => start ? `${release ? "release" : "attack"} begins ${round(1000 * start.wait / CLOCK[clock], 1)} ms after the gate${release ? " goes off" : ""}` : "";
  for (let from = 0; from < perceived.length; from += 1) {
    if (!loud[from] || explained[from]) continue;
    let to = from, peak = from;
    while (to < perceived.length && loud[to] && !explained[to]) { if (perceived[to]! > perceived[peak]!) peak = to; to += 1; }
    const [first, last] = [(from * hop - ATTACK_BEFORE_SOUND) * CLOCK[clock], to * hop * CLOCK[clock]];
    const attack = lateAttack(startsA!.attacks, startsB!.attacks, first, last);
    const moment = attack ?? lateAttack(startsA!.releases, startsB!.releases, first, last);
    // Without a late attack or release, a voice that one of the tunes changes more often is the cause.
    const [begin, end] = [Math.max(0, from * hop - STEPS_AROUND_SOUND), to * hop + STEPS_AROUND_SOUND];
    const faster = moment ? undefined : fasterVoice(stepsA!, stepsB!, begin * CLOCK[clock], end * CLOCK[clock]);
    const voice = moment ? 3 * moment.original.chip + moment.original.voice : faster?.voice;
    const changes = (steps?: number): string => steps === undefined ? "" : `pitch or waveform changes ${Math.round(steps / (end - begin))} times per second`;
    differences.push({ class: "sound", sid: Math.floor((voice ?? 0) / 3) + 1, ...(voice === undefined ? {} : { voice: voice + 1 }), start: from * hop, end: to * hop, amount: Math.round(perceived[peak]! * 1000) / 1000, unit: "loudness", times: perceived[peak]! / AUDIBLE_PHASE_DIFFERENCE, original: waits(moment?.original, !attack) || changes(faster?.original), replica: waits(moment?.replica, !attack) || changes(faster?.replica) });
    from = to;
  }
  differences.sort((x, y) => x.start - y.start);

  const audibleHops = Uint8Array.from(loud);
  for (const d of differences) audibleHops.fill(1, Math.max(0, Math.floor(d.start / hop)), Math.min(perceived.length, Math.max(Math.floor(d.start / hop) + 1, Math.ceil(d.end / hop))));
  const audibleCount = audibleHops.reduce((n, x) => n + x, 0);
  const sorted = Float32Array.from(perceived).sort();
  const matched = a.onsets.reduce((n, voice, v) => n + voice.length - differences.filter((d) => d.class === "missing_note" && d.voice === v + 1).length, 0);
  const same = differences.length === 0 && registersEqual(a, b);
  const report: ReplicaReport = {
    schema: REPLICA_SCHEMA, ...(options.registersOnly ? { registersOnly: true } : {}),
    verdict: same ? "identical" : differences.length === 0 ? "transparent" : "audible",
    score: Math.floor(1000 * (1 - audibleCount / Math.max(1, perceived.length))) / 10,
    seconds, clock, lag: Math.round(lag * 10_000) / 10_000,
    notes: { original: count(a.onsets), replica: count(b.onsets), matched },
    audible: { seconds: round(audibleCount * hop), mean: round(perceived.reduce((n, x) => n + x, 0) / Math.max(1, perceived.length), 4),
      phaseSeconds: round(phaseHops * hop),
      p95: round(sorted[Math.floor(0.95 * (sorted.length - 1))] ?? 0, 4), worst: round(sorted[sorted.length - 1] ?? 0, 4) },
    worst: worstMoments(perceived, differences, hop),
    classes: {},
    groups: groupDifferences(differences, a, perceived, hop, replica.model, Math.max(0, lag)),
    differences,
  };
  for (const d of differences) {
    const entry = (report.classes[d.class] ??= { count: 0, seconds: 0 });
    entry.count += 1;
    entry.seconds = round(entry.seconds + d.end - d.start);
  }
  return { report, original: pcmA.subarray(startA, startA + length), replica: pcmB.subarray(startB, startB + length) };
}

const count = (onsets: Onset[][]) => onsets.reduce((n, voice) => n + voice.length, 0);
const round = (n: number, digits = 2) => Math.round(n * 10 ** digits) / 10 ** digits;

function registersEqual(a: Timeline, b: Timeline): boolean {
  if (a.chips.length !== b.chips.length) return false;
  return a.chips.every((x, c) => {
    const y = b.chips[c]!;
    const near = (m: ArrayLike<number>, n: ArrayLike<number>) => { for (let t = 1; t < a.steps - 1; t += 1) if (m[t] !== n[t] && m[t] !== n[t - 1] && m[t] !== n[t + 1]) return false; return true; };
    return x.voices.every((p, v) => near(p.freq, y.voices[v]!.freq) && near(p.ctrl, y.voices[v]!.ctrl) && near(p.pulse, y.voices[v]!.pulse) && near(p.ad, y.voices[v]!.ad) && near(p.sr, y.voices[v]!.sr))
      && near(x.cutoff, y.cutoff) && near(x.volume, y.volume) && near(x.mode, y.mode) && near(x.route, y.route) && near(x.resonance, y.resonance);
  });
}

function worstMoments(perceived: Float32Array, differences: Difference[], hop: number): ReplicaReport["worst"] {
  const span = Math.round(2 / hop);
  const taken = new Uint8Array(perceived.length);
  const result: ReplicaReport["worst"] = [];
  // The perceived difference decides; the register differences alone rank below any audible one.
  const weight = Float32Array.from(perceived);
  for (const d of differences) for (let f = Math.max(0, Math.floor(d.start / hop)); f < Math.min(weight.length, Math.ceil(d.end / hop)); f += 1) weight[f]! += 0.01 * Math.min(10, d.times);
  while (result.length < 10) {
    let best = -1, most = 0.05;
    for (let from = 0; from < weight.length; from += Math.max(1, span >> 2)) {
      let sum = 0;
      for (let f = from; f < Math.min(weight.length, from + span); f += 1) sum += taken[f] ? 0 : weight[f]!;
      if (sum / span > most) { most = sum / span; best = from; }
    }
    if (best < 0) break;
    const end = Math.min(weight.length, best + span);
    taken.fill(1, Math.max(0, best - (span >> 1)), Math.min(weight.length, end + (span >> 1)));
    const [from, to] = [best * hop, end * hop];
    result.push({ start: round(from), end: round(to), difference: round(most, 3), classes: [...new Set(differences.filter((d) => d.start < to && d.end > from).map((d) => d.class))] });
  }
  return result;
}

function groupDifferences(differences: Difference[], a: Timeline, perceived: Float32Array, hop: number, model: ScoreModel | undefined, lag: number): DifferenceGroup[] {
  const energy = (d: Difference) => {
    let sum = 0;
    for (let f = Math.max(0, Math.floor(d.start / hop)); f < Math.min(perceived.length, Math.max(Math.ceil(d.end / hop), Math.floor(d.start / hop) + 2)); f += 1) sum += perceived[f]!;
    // A register difference counts a little even where the sound hides it.
    return sum + 0.02 * Math.min(10, d.times) * Math.max(1, (d.end - d.start) / hop);
  };
  const groups = new Map<string, { group: DifferenceGroup; members: Difference[]; energy: number }>();
  let all = 0;
  for (const d of differences) {
    let instrument: string | undefined;
    if (d.voice !== undefined) {
      const voice = a.chips[Math.floor((d.voice - 1) / 3)]?.voices[(d.voice - 1) % 3];
      const onsets = a.onsets[d.voice - 1] ?? [];
      const onset = onsets.filter((o) => o.time <= d.start + 0.01).pop();
      const step = Math.min(a.steps - 1, (onset?.step ?? Math.floor(d.start / STEP_SECONDS)) + stepsIn(0.01));
      if (voice) instrument = `ADSR ${hex(voice.ad[step]!)}${hex(voice.sr[step]!)} ${waveName(voice.ctrl[step]! & 0xf6)}`;
    }
    const key = [d.class, d.voice ?? "", instrument ?? "", d.class === "wrong_note" ? Math.round(d.amount) : ""].join("|");
    const own = energy(d);
    all += own;
    const entry = groups.get(key);
    if (entry) { entry.members.push(d); entry.energy += own; } else {
      groups.set(key, { members: [d], energy: own, group: { class: d.class, sid: d.sid, ...(d.voice === undefined ? {} : { voice: d.voice }), ...(instrument === undefined ? {} : { instrument }), count: 0, seconds: 0, impact: 0, times: 0, hint: HINTS[d.class], examples: [] } });
    }
  }
  const place = scorePlaces(model, a, lag);
  return [...groups.values()].sort((x, y) => Number(x.group.class === "sound") - Number(y.group.class === "sound") || y.energy - x.energy).map(({ group, members, energy: own }) => ({
    ...group, count: members.length, seconds: round(members.reduce((n, d) => n + d.end - d.start, 0)), impact: round(own / Math.max(1e-9, all), 3), times: round(Math.max(...members.map((d) => d.times)), 1),
    examples: [...members].sort((x, y) => y.times * (y.end - y.start) - x.times * (x.end - x.start)).slice(0, 3).map((d) => ({ ...d, start: round(d.start, 3), end: round(d.end, 3), times: round(d.times, 1), ...(place ? { place: place(d.start, d.voice) } : {}) })),
  }));
}

const hex = (n: number) => n.toString(16).toUpperCase().padStart(2, "0");

/** Maps a time to section, bar and beat of the score. The first note of the score falls on the first attack. */
function scorePlaces(model: ScoreModel | undefined, a: Timeline, _lag: number): ((time: number, voice?: number) => ScorePlace) | undefined {
  if (!model || !model.notes.length) return undefined;
  const offsets = model.notes.slice(0, 24).flatMap((note) => (a.onsets[note.voice - 1] ?? []).slice(0, 24).map((o) => Math.round(o.time * model.fps - note.start)));
  const votes = new Map<number, number>();
  for (const n of offsets) votes.set(n, (votes.get(n) ?? 0) + 1);
  const offset = [...votes].sort((x, y) => y[1] - x[1] || Math.abs(x[0]) - Math.abs(y[0]))[0]?.[0] ?? 0;
  return (time, voice) => {
    let frame = Math.max(0, Math.round(time * model.fps - offset));
    if (frame >= model.totalFrames && model.loopFrame !== undefined) frame = model.loopFrame + ((frame - model.loopFrame) % (model.totalFrames - model.loopFrame));
    let bar = 0;
    while (bar + 2 < model.barStarts.length && model.barStarts[bar + 1]! <= frame) bar += 1;
    const section = model.sections.find((s) => frame >= s.startFrame && frame < s.endFrame) ?? model.sections[model.sections.length - 1];
    const length = Math.max(1, (model.barStarts[bar + 1] ?? model.totalFrames) - model.barStarts[bar]!);
    const note = voice === undefined ? undefined : model.notes.filter((n) => n.voice === voice && n.start <= frame + 2).pop();
    return { section: section?.name ?? "", bar: bar + 1, beat: round(1 + ((frame - model.barStarts[bar]!) / length) * model.meterBeats), ...(voice === undefined ? {} : { voice }), ...(note ? { note: noteText(note.midi) } : {}) };
  };
}

const NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const noteText = (midi: number) => `${NOTES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;

export function formatReplica(r: ReplicaReport): string {
  const lines = [
    `${r.verdict.toUpperCase()}  score ${r.score} of 100 over ${r.seconds} s${r.registersOnly ? " (registers only; run without --registers-only for the verdict on the sound)" : ""}`,
    `  audible for ${r.audible.seconds} s; perceived difference: mean ${r.audible.mean}, 95 % ${r.audible.p95}, worst ${r.audible.worst} (audible above ${AUDIBLE_DIFFERENCE})${r.audible.phaseSeconds ? `; ${r.audible.phaseSeconds} s differ only in oscillator phase, as two playbacks of one tune do` : ""}`,
    `  notes: ${r.notes.original} in the original, ${r.notes.replica} in the replica, ${r.notes.matched} matched; the replica starts ${r.lag} s later`,
  ];
  if (r.groups.length) lines.push("What differs, most audible first:");
  for (const g of r.groups.slice(0, 12)) {
    lines.push(`  ${(100 * g.impact).toFixed(1).padStart(5)} %  ${g.class}${g.voice === undefined ? "" : ` voice ${g.voice}`}${g.instrument ? ` (${g.instrument})` : ""}: ${g.count} times, ${g.seconds} s, up to ${g.times} times the threshold`);
    const e = g.examples[0]!;
    lines.push(`           at ${e.start} s${e.place ? ` (${e.place.section} bar ${e.place.bar} beat ${e.place.beat})` : ""}: ${e.original || "?"} against ${e.replica || "?"}, ${e.amount} ${e.unit}`, `           check ${g.hint}`);
  }
  if (r.groups.length > 12) lines.push(`  and ${r.groups.length - 12} more groups in the JSON report`);
  if (r.worst.length) lines.push(`Listen first: ${r.worst.slice(0, 5).map((w) => `${w.start}-${w.end} s (${w.classes.join(", ") || "sound"})`).join("; ")}`);
  return `${lines.join("\n")}\n`;
}
