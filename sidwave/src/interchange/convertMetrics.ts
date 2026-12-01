// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// Quality metrics of `sidwave convert --verify`: the output is read back and compared note by note with a reference.

import type { ParsedSidwave } from "../sidwave.js";
import { traceDocument, type DocTrace } from "../compose/trace.js";
import { songDoc } from "../sidwaveSongs.js";
import { exportEvents, type ExportedScore } from "./events.js";
import type { FormatDefinition } from "./formatTypes.js";
import type { ScorePlanResult } from "./scorePlan.js";

/** Agreement of two note lists. Every ratio is 0..1. */
export interface NoteAgreement {
  /** F1 of notes that match in pitch (drum hits: in drum identity) and onset time within the tolerance. */
  noteF1: number;
  precision: number;
  recall: number;
  /** F1 that ignores whether a note is a drum hit: only pitch and onset time count. */
  noteF1PitchOnly: number;
  /** F1 that also accepts a pitch that differs by whole octaves. `octaveShifted` counts these extra matches. */
  noteF1OctaveTolerant: number;
  octaveShifted: number;
  referenceNotes: number;
  outputNotes: number;
  onsetError: { meanMs: number; maxMs: number; matched: number };
  onsetToleranceMs: number;
  /** Mean over matched notes of (overlap of the two note intervals) / (union of the intervals). 1 when note ends agree. */
  durationOverlap: number;
  /** Share of matched notes whose output voice is the voice that most notes of the same reference voice went to (best mapping, invariant under a permutation of the voices). */
  voiceAgreement: number;
  /** Share of matched notes that stay in the voice with the same number. Unlike `voiceAgreement` it is not invariant under a permutation of the voices. */
  voiceAgreementIdentity: number;
  /** Matched drum hits whose output note is also a drum hit of the same kind, over the drum hits of the reference. 1 without drum hits. */
  drumIdentity: number;
}

export interface ConvertMetrics extends Partial<NoteAgreement> {
  /** False when the target cannot be read back, so no comparison is possible. */
  available: boolean;
  reason?: string;
  /** The reference of the numbers above: the score after the import, before reduction, all voices. */
  reference?: "score-after-import";
  durationSeconds?: { reference: number; output: number };
  voicesDropped?: number;
  instruments?: { used: number; mapped: number; unmapped: number };
  /** Agreement of the output with the notes of the source file itself (before the import), for sources that carry notes. */
  sourceVsOutput?: NoteAgreement & { source: string };
  /** Agreement of waveform, pulse width and cutoff per voice and player call, from the register traces of both scores. */
  timbre?: TimbreMetrics;
  /** F-diff of a reconstruct source. A1 is not computed by convert (see sidwave verify). */
  fdiff?: { equal: boolean; differingCalls: number; comparedCalls: number };
}

/** Agreement of one timbre quantity: `agreement` is the share of the `compared` calls in which both sides agree (1 when nothing was compared). */
export interface TimbreMeasure { agreement: number; compared: number }

export interface TimbreVoice { sid: number; voice: number; waveform: TimbreMeasure; pulse: TimbreMeasure; cutoff: TimbreMeasure }

export interface TimbreAgreement {
  /** Over all voices. */
  waveform: TimbreMeasure;
  pulse: TimbreMeasure;
  cutoff: TimbreMeasure;
  voices: TimbreVoice[];
  /** Note pairs whose calls were compared, and the notes of each side that found no partner (their sounding calls count as disagreement). */
  notes: { matched: number; referenceUnmatched: number; outputUnmatched: number };
  /** Calls compared in total (matched calls plus the calls of unmatched notes and of the longer note of a pair). */
  calls: number;
  /** Largest accepted difference of the 12-bit pulse width and of the 11-bit cutoff. */
  pulseTolerance: number;
  cutoffTolerance: number;
}

export type TimbreMetrics = ({ available: true } & TimbreAgreement) | { available: false; reason: string };

/** SID register state after every player call: `regs[(call * sids + sid) * 32 + register]`. */
export interface RegisterTrack { calls: number; sids: number; regs: Uint8Array }

/** One side of a timbre comparison: the register track, the player calls per second and the notes (with their SID and channel). */
export interface TimbreSide { track: RegisterTrack; callRate: number; hits: readonly Hit[] }

const SID_STRIDE = 32;
/** The trace is limited, not resampled: a longer score is compared over its first calls. */
export const TIMBRE_MAX_CALLS = 1500;
export const PULSE_TOLERANCE = 256;
export const CUTOFF_TOLERANCE = 128;

/** Register state after every call of a traced score. Registers keep their value between calls; the writes of init are not part of a trace. */
export function registerTrack(trace: DocTrace, maxCalls = TIMBRE_MAX_CALLS): RegisterTrack {
  const calls = Math.min(trace.callCount, maxCalls);
  let sids = 1;
  for (let i = 0; i < trace.writes.length; i++) sids = Math.max(sids, (trace.writes[i]! >> 13) + 1);
  const regs = new Uint8Array(calls * sids * SID_STRIDE);
  const state = new Uint8Array(sids * SID_STRIDE);
  for (let call = 0; call < calls; call++) {
    for (let w = trace.starts[call]!; w < trace.starts[call + 1]!; w++) { const word = trace.writes[w]!; state[word >> 8] = word & 255; }
    regs.set(state, call * state.length);
  }
  return { calls, sids, regs };
}

type Tally = Record<"waveform" | "pulse" | "cutoff", [number, number]>;
const newTally = (): Tally => ({ waveform: [0, 0], pulse: [0, 0], cutoff: [0, 0] });

/** The register of one SID of a track after a call; 0 outside the track (a SID or call that the side does not have). */
const regOf = (t: RegisterTrack, call: number, sid: number, r: number): number => (sid < t.sids && call >= 0 && call < t.calls ? t.regs[(call * t.sids + sid) * SID_STRIDE + r]! : 0);

/**
 * Compares waveform, pulse width and cutoff note by note. The notes of the two sides are paired with the matching of the
 * note metrics (same pitch or drum, onsets within `tolerance` seconds). For a pair, the calls of both notes are compared
 * relative to their onsets, each side on the SID voice that plays the note, so a different row grid or voice order does
 * not count as a different timbre. A note has the calls from its onset to its end; the longer note of a pair is cut to the
 * shorter one, and its remaining calls, like all calls of an unpaired note, count as disagreement.
 * - waveform: the gate and the control bits for sync, ring and waveform (bits 1, 2 and 4 to 7); compared when the voice sounds
 *   (gate on) on at least one side, so a gate that is on on one side only is a disagreement.
 * - pulse: the 12-bit pulse width, when either side selects the pulse waveform.
 * - cutoff: the 11-bit cutoff, when either side routes the voice through the filter and selects a filter mode.
 */
export function compareTimbre(reference: TimbreSide, output: TimbreSide, tolerance: number, pulseTolerance = PULSE_TOLERANCE, cutoffTolerance = CUTOFF_TOLERANCE): TimbreAgreement {
  const { pairs, refLeft, outLeft } = matchHits(reference.hits, output.hits, tolerance);
  const total = newTally();
  const perVoice = new Map<string, Tally>();
  let compared = 0;
  const voiceTally = (hit: Hit): Tally => {
    const key = `${hit.sid ?? 0}:${hit.channel ?? 1}`;
    return perVoice.get(key) ?? perVoice.set(key, newTally()).get(key)!;
  };
  const range = (side: TimbreSide, hit: Hit): [number, number] => {
    const first = Math.round(hit.time * side.callRate);
    return [first, Math.max(first + 1, Math.round(hit.end * side.callRate))];
  };
  const add = (own: Tally, key: keyof Tally, ok: boolean): void => { for (const t of [own[key], total[key]]) { t[0] += ok ? 1 : 0; t[1]++; } };
  const control = (side: TimbreSide, hit: Hit, call: number): number => regOf(side.track, call, hit.sid ?? 0, ((hit.channel ?? 1) - 1) * 7 + 4);
  // A call of a note that has no partner on the other side: it disagrees in every quantity that the note itself uses.
  const alone = (side: TimbreSide, hit: Hit, from: number, to: number): void => {
    const own = voiceTally(hit);
    for (let call = from; call < to && call < side.track.calls; call++) {
      const ctl = control(side, hit, call);
      if (!(ctl & 1)) continue;
      compared++;
      add(own, "waveform", false);
      if (ctl & 0x40) add(own, "pulse", false);
      const sid = hit.sid ?? 0, voice = (hit.channel ?? 1) - 1;
      if (((regOf(side.track, call, sid, 0x17) >> voice) & 1) && (regOf(side.track, call, sid, 0x18) & 0x70)) add(own, "cutoff", false);
    }
  };
  for (const [a, b] of pairs) {
    const [a0, a1] = range(reference, a), [b0, b1] = range(output, b);
    const length = Math.min(a1 - a0, b1 - b0);
    const own = voiceTally(a);
    const asid = a.sid ?? 0, bsid = b.sid ?? 0, avoice = (a.channel ?? 1) - 1, bvoice = (b.channel ?? 1) - 1;
    for (let k = 0; k < length; k++) {
      const ca = control(reference, a, a0 + k), cb = control(output, b, b0 + k);
      if (!((ca | cb) & 1)) continue;
      const ra = (r: number): number => regOf(reference.track, a0 + k, asid, r);
      const rb = (r: number): number => regOf(output.track, b0 + k, bsid, r);
      compared++;
      add(own, "waveform", (ca & 0xf7) === (cb & 0xf7));
      if ((ca | cb) & 0x40) add(own, "pulse", Math.abs((ra(avoice * 7 + 2) | ((ra(avoice * 7 + 3) & 15) << 8)) - (rb(bvoice * 7 + 2) | ((rb(bvoice * 7 + 3) & 15) << 8))) <= pulseTolerance);
      if ((((ra(0x17) >> avoice) | (rb(0x17) >> bvoice)) & 1) && ((ra(0x18) | rb(0x18)) & 0x70)) {
        add(own, "cutoff", Math.abs(((ra(0x15) & 7) | (ra(0x16) << 3)) - ((rb(0x15) & 7) | (rb(0x16) << 3))) <= cutoffTolerance);
      }
    }
    alone(reference, a, a0 + length, a1);
    alone(output, b, b0 + length, b1);
  }
  for (const h of refLeft) { const [from, to] = range(reference, h); alone(reference, h, from, to); }
  for (const h of outLeft) { const [from, to] = range(output, h); alone(output, h, from, to); }
  const voices: TimbreVoice[] = [...perVoice].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)).flatMap(([key, t]) => {
    if (!t.waveform[1] && !t.pulse[1] && !t.cutoff[1]) return [];
    const [sid, channel] = key.split(":").map(Number) as [number, number];
    return [{ sid, voice: channel, waveform: measure(t.waveform), pulse: measure(t.pulse), cutoff: measure(t.cutoff) }];
  });
  return {
    waveform: measure(total.waveform), pulse: measure(total.pulse), cutoff: measure(total.cutoff), voices,
    notes: { matched: pairs.length, referenceUnmatched: refLeft.length, outputUnmatched: outLeft.length },
    calls: compared, pulseTolerance, cutoffTolerance,
  };
}

const measure = ([agree, compared]: [number, number]): TimbreMeasure => ({ agreement: round(compared ? agree / compared : 1), compared });

export interface TimbreInput {
  reference: ParsedSidwave;
  output: ParsedSidwave;
  /** Song of each score that is traced (0-based). */
  referenceSong?: number;
  outputSong?: number;
  referenceHits: readonly Hit[];
  outputHits: readonly Hit[];
  referenceCallRate: number;
  outputCallRate: number;
  tolerance: number;
}

/**
 * The first sections of a score that last about `maxCalls` player calls. Compiling and tracing a long score costs more than
 * the rest of a conversion, and the trace is limited to `maxCalls` anyway. The loop and the end block are dropped, so the
 * shortened score plays once. A score without a timeline, or one that is short enough, is returned unchanged.
 */
export function headOfScore(doc: ParsedSidwave, maxCalls: number, callRate: number): ParsedSidwave {
  if (!doc.timeline.length) return doc;
  const kept: ParsedSidwave["timeline"] = [];
  let tempo = doc.song.tempo, calls = 0, bars = 0;
  for (const section of doc.timeline) {
    if (typeof section.tempo === "number") tempo = section.tempo;
    else if (section.tempo) tempo = section.tempo.to;
    calls += section.bars * (section.meter?.beats ?? doc.song.meter) * 60 / tempo * callRate;
    bars += section.bars;
    kept.push(section);
    if (calls >= maxCalls) break;
  }
  if (kept.length === doc.timeline.length) return doc;
  return { ...doc, timeline: kept, song: { ...doc.song, length_bars: bars }, loopTo: undefined, end: undefined };
}

function traceSong(doc: ParsedSidwave, song: number | undefined, callRate: number): DocTrace {
  // A PRG holds every song and its init selects one, so the trace runs the document reduced to the selected song.
  const single = doc.songs && song !== undefined ? songDoc(doc, song) : doc;
  try {
    return traceDocument(headOfScore(single, TIMBRE_MAX_CALLS, callRate), { calls: TIMBRE_MAX_CALLS });
  } catch (error) {
    // The shortened score can be one that the compiler refuses (for example a sample schedule that reaches past its end): trace the whole score.
    if (headOfScore(single, TIMBRE_MAX_CALLS, callRate) === single) throw error;
    return traceDocument(single, { calls: TIMBRE_MAX_CALLS });
  }
}

/** Timbre agreement of two scores: both are compiled and run on the player, and the register traces are compared note by note. Never throws. */
export function timbreOfScores(input: TimbreInput): TimbreMetrics {
  try {
    const reference: TimbreSide = { track: registerTrack(traceSong(input.reference, input.referenceSong, input.referenceCallRate)), callRate: input.referenceCallRate, hits: input.referenceHits };
    const output: TimbreSide = { track: registerTrack(traceSong(input.output, input.outputSong, input.outputCallRate)), callRate: input.outputCallRate, hits: input.outputHits };
    return { available: true, ...compareTimbre(reference, output, input.tolerance) };
  } catch (error) {
    return { available: false, reason: `a score could not be traced: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export interface Hit {
  time: number; end: number; pitch: number; voice: number; drum?: string;
  /** Zero-based SID and channel (1..3) of the voice that plays the note, when known. */
  sid?: number; channel?: number;
}

export function hitsOf(score: ExportedScore): Hit[] {
  const out: Hit[] = [];
  for (const v of score.voices) for (const n of v.notes) out.push({ time: n.on.time, end: n.off.time, pitch: n.pitch, voice: v.index, sid: v.sid, channel: v.channel, ...(n.percussion ? { drum: n.drum ?? "drum" } : {}) });
  return out.sort((a, b) => a.time - b.time);
}

const round = (n: number, digits = 3): number => Math.round(n * 10 ** digits) / 10 ** digits;
const FRAME = 0.02;
const TOLERANCE_CAP = 0.1;

/**
 * Onset tolerance in seconds. A format without a grid gets one video frame (20 ms). A row-based target, or an importer
 * that quantises to a grid (MIDI, MusicXML: 0.25 beat by default), gets half a row or grid cell, at most 100 ms: rounding
 * a note start to the nearest row moves it by up to half a row (a sawtooth that does not accumulate), which is the
 * resolution of the format and not an error of the conversion.
 */
export function onsetTolerance(_reference: readonly Hit[], gridSeconds?: number): number {
  return gridSeconds ? Math.min(TOLERANCE_CAP, Math.max(FRAME, gridSeconds / 2 + 0.01)) : FRAME;
}

type Pair = [Hit, Hit];

/** Greedy matching per key of two time-sorted lists. */
function matchBy(ref: readonly Hit[], out: readonly Hit[], tol: number, key: (h: Hit) => string): { pairs: Pair[]; refLeft: Hit[]; outLeft: Hit[] } {
  const groups = new Map<string, Hit[]>();
  for (const h of out) { const k = key(h); const g = groups.get(k); if (g) g.push(h); else groups.set(k, [h]); }
  const next = new Map<string, number>();
  const used = new Set<Hit>();
  const pairs: Pair[] = [];
  const refLeft: Hit[] = [];
  for (const r of ref) {
    const k = key(r);
    const g = groups.get(k);
    let j = next.get(k) ?? 0;
    while (g && j < g.length && g[j]!.time < r.time - tol) j++;
    let m = j;
    while (g && m < g.length && g[m]!.time <= r.time + tol && used.has(g[m]!)) m++;
    if (g && m < g.length && Math.abs(g[m]!.time - r.time) <= tol) { used.add(g[m]!); pairs.push([r, g[m]!]); if (m === j) j++; } else refLeft.push(r);
    next.set(k, j);
  }
  return { pairs, refLeft, outLeft: out.filter((h) => !used.has(h)) };
}

const f1 = (matched: number, ref: number, out: number): { p: number; r: number; f: number } => {
  const p = out ? matched / out : ref ? 0 : 1;
  const r = ref ? matched / ref : 1;
  return { p, r, f: p + r ? (2 * p * r) / (p + r) : 0 };
};

const identity = (h: Hit): string => (h.drum !== undefined ? `d:${h.drum}` : `p:${h.pitch}`);

/** The pairing of the note metrics: notes of the same pitch (drum hits: the same drum) whose onsets differ by at most `tol` seconds. */
export function matchHits(ref: readonly Hit[], out: readonly Hit[], tol: number): { pairs: Array<[Hit, Hit]>; refLeft: Hit[]; outLeft: Hit[] } {
  return matchBy(ref, out, tol, identity);
}

/** Compares two note lists. See NoteAgreement for the meaning of each value. */
export function compareHits(ref: readonly Hit[], out: readonly Hit[], tol: number): NoteAgreement {
  const exact = matchBy(ref, out, tol, identity);
  const pitchOnly = matchBy(ref, out, tol, (h) => `p:${h.pitch}`);
  const octave = matchBy(exact.refLeft, exact.outLeft, tol, (h) => `c:${((h.pitch % 12) + 12) % 12}`);
  const e = f1(exact.pairs.length, ref.length, out.length);
  const o = f1(exact.pairs.length + octave.pairs.length, ref.length, out.length);
  const po = f1(pitchOnly.pairs.length, ref.length, out.length);
  const errors = exact.pairs.map(([a, b]) => Math.abs(a.time - b.time) * 1000);
  const mean = errors.length ? errors.reduce((s, x) => s + x, 0) / errors.length : 0;
  let overlap = 0;
  for (const [a, b] of exact.pairs) {
    const inter = Math.max(0, Math.min(a.end, b.end) - Math.max(a.time, b.time));
    const union = Math.max(a.end, b.end) - Math.min(a.time, b.time);
    overlap += union > 0 ? inter / union : 1;
  }
  // Voice agreement: map every reference voice to the output voice that received most of its matched notes.
  const counts = new Map<number, Map<number, number>>();
  for (const [a, b] of exact.pairs) { const m = counts.get(a.voice) ?? counts.set(a.voice, new Map()).get(a.voice)!; m.set(b.voice, (m.get(b.voice) ?? 0) + 1); }
  let agree = 0;
  for (const m of counts.values()) agree += Math.max(...m.values());
  const sameVoice = exact.pairs.filter(([a, b]) => a.voice === b.voice).length;
  const drumsRef = ref.filter((h) => h.drum !== undefined).length;
  const drumsMatched = exact.pairs.filter(([a]) => a.drum !== undefined).length;
  return {
    noteF1: round(e.f), precision: round(e.p), recall: round(e.r), noteF1PitchOnly: round(po.f), noteF1OctaveTolerant: round(o.f), octaveShifted: octave.pairs.length,
    referenceNotes: ref.length, outputNotes: out.length,
    onsetError: { meanMs: round(mean, 2), maxMs: round(errors.length ? Math.max(...errors) : 0, 2), matched: exact.pairs.length },
    onsetToleranceMs: round(tol * 1000, 1),
    durationOverlap: round(exact.pairs.length ? overlap / exact.pairs.length : ref.length ? 0 : 1),
    voiceAgreement: round(exact.pairs.length ? agree / exact.pairs.length : ref.length ? 0 : 1),
    voiceAgreementIdentity: round(exact.pairs.length ? sameVoice / exact.pairs.length : ref.length ? 0 : 1),
    drumIdentity: round(drumsRef ? drumsMatched / drumsRef : 1),
  };
}

export interface VerifyInput {
  target: FormatDefinition;
  source: FormatDefinition;
  sourceBytes: Uint8Array;
  output: Uint8Array;
  reference: ExportedScore;
  /** The score after the import: the reference of the timbre comparison. */
  referenceDoc?: ParsedSidwave;
  /** The song of the reference that was converted (0-based). */
  song?: number;
  plan: ScorePlanResult;
  options: { mode?: "PAL" | "NTSC"; grid?: number; onsetToleranceSeconds?: number };
  parse: (yaml: string) => ParsedSidwave;
  writeReport: unknown;
}

/** Reads the output back with the target's importer and compares it with the reference (and with the source's own notes). */
export async function verifyOutput(input: VerifyInput): Promise<ConvertMetrics> {
  const { target, reference, plan } = input;
  const used = reference.instruments.length;
  const instruments = target.caps.instruments === "none" ? { used, mapped: 0, unmapped: used } : { used, mapped: used, unmapped: 0 };
  if (!target.read || target.readIsApproximate) {
    return { available: false, reason: target.read ? `reading ${target.id} is a reconstruct; use "sidwave verify" to compare compiled tunes` : `${target.id} cannot be read back`, voicesDropped: plan.dropped.length, instruments };
  }
  // Player settings that the target file does not store (GoatTracker's speed multiplier and hard-restart ADSR) come from the write report.
  const settings = input.writeReport as { multiplier?: number; hardRestartAdsr?: number; tempo?: { rowsPerBeat?: number } } | undefined;
  // Only a whole number of rows per beat can be read back; a constant-row fallback (5.333 rows per beat) cannot.
  const rowsPerBeat = settings?.tempo?.rowsPerBeat;
  const read = await target.read(input.output, {
    name: `output.${target.id}`, validate: false, ...(input.options.mode ? { mode: input.options.mode } : {}), ...(input.options.grid === undefined ? {} : { grid: input.options.grid }),
    ...(settings?.multiplier === undefined ? {} : { speed: settings.multiplier }), ...(settings?.hardRestartAdsr === undefined ? {} : { hardRestartAdsr: settings.hardRestartAdsr }),
    ...(rowsPerBeat !== undefined && Number.isInteger(rowsPerBeat) ? { rowsPerBeat } : {}),
  });
  const outputDoc = input.parse(read.yaml);
  // A target that keeps every song of a multi-song score (SIDWave) is read back with the same songs: compare the selected one. A single-song target has song 0.
  const song = input.song ?? 0;
  const outputSong = input.referenceDoc?.songs && outputDoc.songs?.length === input.referenceDoc.songs.length ? song : 0;
  const again = exportEvents(outputDoc, { song: outputSong });
  const ref = hitsOf(reference), out = hitsOf(again);
  const rowSeconds = (input.writeReport as { rowSeconds?: number } | undefined)?.rowSeconds;
  // An importer that quantises to a grid (MIDI, MusicXML) moves onsets by up to half a grid cell.
  const bpm = reference.tempoMap[0]?.bpm ?? 120;
  const gridSeconds = target.readQuantises ? (input.options.grid ?? 0.25) * 60 / bpm : undefined;
  const tol = input.options.onsetToleranceSeconds ?? onsetTolerance(ref, Math.max(rowSeconds ?? 0, gridSeconds ?? 0) || undefined);
  const metrics: ConvertMetrics = {
    available: true, reference: "score-after-import", ...compareHits(ref, out, tol),
    durationSeconds: { reference: round(reference.durationSeconds, 2), output: round(again.durationSeconds, 2) },
    voicesDropped: plan.dropped.length, instruments,
  };
  if (input.referenceDoc) {
    metrics.timbre = timbreOfScores({
      reference: input.referenceDoc, output: outputDoc, referenceSong: song, outputSong, referenceHits: ref, outputHits: out,
      referenceCallRate: reference.callRate, outputCallRate: again.callRate, tolerance: tol,
    });
  }
  if (input.source.sourceNotes) {
    const notes = input.source.sourceNotes(input.sourceBytes);
    if (notes.length) metrics.sourceVsOutput = { source: `notes of the ${input.source.id} file`, ...compareHits(notes, out.map((h) => ({ ...h, drum: undefined })), onsetTolerance(notes, Math.max(rowSeconds ?? 0, gridSeconds ?? 0) || undefined)) };
  }
  return metrics;
}
