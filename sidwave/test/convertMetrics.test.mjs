import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import { compareHits, compareTimbre, headOfScore, hitsOf, onsetTolerance, registerTrack, timbreOfScores } from "../src/interchange/convertMetrics.ts";
import { parseSidwave } from "../src/sidwave.ts";
import { exportEvents } from "../src/interchange/events.ts";

const notes = () => [
  { time: 0, end: 0.5, pitch: 60, voice: 0 },
  { time: 1, end: 1.5, pitch: 62, voice: 0 },
  { time: 2, end: 2.5, pitch: 64, voice: 1 },
  { time: 3, end: 3.5, pitch: 65, voice: 1 },
];

test("compareHits reports perfect agreement for identical notes", () => {
  const result = compareHits(notes(), notes(), 0.02);
  assert.equal(result.noteF1, 1);
  assert.equal(result.durationOverlap, 1);
  assert.equal(result.voiceAgreement, 1);
  assert.equal(result.voiceAgreementIdentity, 1);
  assert.equal(result.onsetError.maxMs, 0);
});

test("compareHits measures shortened note durations", () => {
  const ref = notes();
  const out = ref.map((hit) => ({ ...hit, end: hit.end - 0.01 }));
  const result = compareHits(ref, out, 0.02);
  assert.equal(result.durationOverlap, 0.98);
  assert.equal(result.noteF1, 1);
});

test("compareHits applies onset tolerance", () => {
  const ref = notes();
  const out = ref.map((hit) => ({ ...hit, time: hit.time + 0.07, end: hit.end + 0.07 }));
  assert.equal(compareHits(ref, out, 0.02).noteF1, 0);
  const accepted = compareHits(ref, out, 0.0725);
  assert.equal(accepted.noteF1, 1);
  assert.equal(accepted.onsetError.meanMs, 70);
});

test("compareHits distinguishes voice mapping from voice identity", () => {
  const ref = notes();
  const out = ref.map((hit) => ({ ...hit, voice: hit.voice === 0 ? 1 : 0 }));
  const result = compareHits(ref, out, 0.02);
  assert.equal(result.voiceAgreement, 1);
  assert.equal(result.voiceAgreementIdentity, 0);
});

test("compareHits checks drum identity", () => {
  const ref = [{ time: 0, end: 0.5, pitch: 36, voice: 0, drum: "kick" }];
  const pitched = [{ time: 0, end: 0.5, pitch: 36, voice: 0 }];
  const mismatched = compareHits(ref, pitched, 0.02);
  assert.equal(mismatched.drumIdentity, 0);
  assert.equal(mismatched.noteF1, 0);
  assert.equal(compareHits(ref, [{ ...pitched[0], drum: "kick" }], 0.02).drumIdentity, 1);
});

test("compareHits reports octave tolerant matches", () => {
  const ref = notes();
  const out = ref.map((hit) => ({ ...hit, pitch: hit.pitch + 12 }));
  const result = compareHits(ref, out, 0.02);
  assert.equal(result.noteF1, 0);
  assert.equal(result.noteF1OctaveTolerant, 1);
  assert.equal(result.octaveShifted, ref.length);
});

test("compareHits treats two empty note lists as a perfect match", () => {
  const result = compareHits([], [], 0.02);
  assert.equal(result.noteF1, 1);
  assert.equal(result.durationOverlap, 1);
});

test("onsetTolerance uses a frame floor and a 100 ms cap", () => {
  assert.equal(onsetTolerance([], undefined), 0.02);
  assert.ok(Math.abs(onsetTolerance([], 0.125) - 0.0725) <= 1e-9);
  assert.equal(onsetTolerance([], 0.5), 0.1);
  assert.equal(onsetTolerance([], 0.01), 0.02);
});

// ---- timbre agreement -------------------------------------------------------------------------------------------

// A track of `calls` calls; `set(call)` returns the registers written in that call as { register: value }. Registers keep their value.
function track(calls, set, sids = 1) {
  const regs = new Uint8Array(calls * sids * 32);
  const state = new Uint8Array(sids * 32);
  for (let call = 0; call < calls; call++) {
    for (const [register, value] of Object.entries(set(call))) state[Number(register)] = value;
    regs.set(state, call * state.length);
  }
  return { calls, sids, regs };
}
const pulseVoice = (width) => ({ 2: width & 255, 3: width >> 8, 4: 0x41 });
// A side with a call rate of 10 per second, so that a note of `calls` calls starting at call `at` lasts calls / 10 seconds.
const note = (at, calls, extra = {}) => ({ time: at / 10, end: (at + calls) / 10, pitch: 60, voice: 0, sid: 0, channel: 1, ...extra });
const side = (tr, hits) => ({ track: tr, callRate: 10, hits });

test("compareTimbre reports full agreement for equal tracks and counts the calls of the matched notes", () => {
  const a = track(30, (call) => (call === 0 ? pulseVoice(0x800) : call === 25 ? { 4: 0x40 } : {}));
  const hits = [note(0, 10), note(10, 10, { pitch: 62 })];
  const result = compareTimbre(side(a, hits), side(a, hits), 0.02);
  assert.deepEqual(result.waveform, { agreement: 1, compared: 20 });
  assert.deepEqual(result.pulse, { agreement: 1, compared: 20 });
  assert.deepEqual(result.cutoff, { agreement: 1, compared: 0 });
  assert.deepEqual(result.notes, { matched: 2, referenceUnmatched: 0, outputUnmatched: 0 });
  assert.equal(result.calls, 20);
  assert.deepEqual(result.voices.map((v) => [v.sid, v.voice]), [[0, 1]]);
});

test("compareTimbre compares each note relative to its onset: a shifted copy of the same notes agrees", () => {
  const late = (call) => (call >= 4 ? { 4: 0x41, 2: 0, 3: 8 } : {});
  const early = (call) => (call >= 2 ? { 4: 0x41, 2: 0, 3: 8 } : {});
  const shifted = compareTimbre(side(track(20, early), [note(2, 8)]), side(track(20, late), [note(4, 8)]), 0.25);
  assert.deepEqual(shifted.notes, { matched: 1, referenceUnmatched: 0, outputUnmatched: 0 });
  assert.equal(shifted.waveform.agreement, 1);
  assert.equal(shifted.pulse.agreement, 1);
});

test("compareTimbre sees a static pulse width instead of a sweep, a missing filter and a different waveform", () => {
  const sweep = track(20, (call) => ({ ...pulseVoice(0x400 + call * 64), 0x17: 0x01, 0x18: 0x1f, 0x15: 0, 0x16: call * 4 }));
  const fixed = track(20, (call) => (call === 0 ? { ...pulseVoice(0x400), 0x17: 0x01, 0x18: 0x1f } : {}));
  const hits = [note(0, 20)];
  const result = compareTimbre(side(sweep, hits), side(fixed, hits), 0.02);
  assert.equal(result.waveform.agreement, 1);
  assert.equal(result.pulse.compared, 20);
  assert.equal(result.pulse.agreement, 0.25); // the sweep is within 256 of the fixed width (64 * call) in calls 0 to 4
  assert.equal(result.cutoff.compared, 20);
  assert.equal(result.cutoff.agreement, 0.25); // cutoff 32 * call (register $16 = 4 * call) against 0, tolerance 128: calls 0 to 4
  const saw = track(20, (call) => (call === 0 ? { 4: 0x21 } : {}));
  assert.equal(compareTimbre(side(sweep, hits), side(saw, hits), 0.02).waveform.agreement, 0);
});

test("compareTimbre counts a gate that is on on one side only as a waveform disagreement, and ignores the test bit", () => {
  const hits = [note(0, 10)];
  const open = track(10, () => ({ 4: 0x21 }));
  const halfClosed = track(10, (call) => ({ 4: call < 5 ? 0x21 : 0x20 }));
  const result = compareTimbre(side(open, hits), side(halfClosed, hits), 0.02);
  assert.deepEqual(result.waveform, { agreement: 0.5, compared: 10 });
  const test = compareTimbre(side(open, hits), side(track(10, () => ({ 4: 0x29 })), hits), 0.02);
  assert.equal(test.waveform.agreement, 1);
  assert.equal(test.pulse.compared, 0);
});

test("compareTimbre counts the calls of unmatched notes and of the longer note of a pair as disagreement", () => {
  const sounding = track(30, () => ({ 4: 0x41 }));
  const result = compareTimbre(side(sounding, [note(0, 10), note(10, 10, { pitch: 64 })]), side(sounding, [note(0, 6)]), 0.02);
  assert.deepEqual(result.notes, { matched: 1, referenceUnmatched: 1, outputUnmatched: 0 });
  // 6 matched calls agree; 4 calls of the longer note and the 10 calls of the unmatched note disagree.
  assert.deepEqual(result.waveform, { agreement: 0.3, compared: 20 });
  assert.deepEqual(result.pulse, { agreement: 0.3, compared: 20 });
  const surplus = compareTimbre(side(sounding, []), side(sounding, [note(0, 5, { pitch: 70 })]), 0.02);
  assert.deepEqual(surplus.notes, { matched: 0, referenceUnmatched: 0, outputUnmatched: 1 });
  assert.deepEqual(surplus.waveform, { agreement: 0, compared: 5 });
});

test("compareTimbre counts an unpaired note that uses the filter as a cutoff disagreement and reads each side's own SID voice", () => {
  const filtered = track(10, () => ({ 11: 0x41, 0x17: 0x02, 0x18: 0x1f }));
  const lone = compareTimbre(side(filtered, [note(0, 10, { channel: 2 })]), side(filtered, []), 0.02);
  assert.deepEqual(lone.cutoff, { agreement: 0, compared: 10 });
  assert.deepEqual(lone.voices.map((v) => [v.sid, v.voice]), [[0, 2]]);
  const moved = track(10, () => ({ 4: 0x41, 0x17: 0x01, 0x18: 0x1f }));
  const pair = compareTimbre(side(filtered, [note(0, 10, { channel: 2 })]), side(moved, [note(0, 10, { channel: 1 })]), 0.02);
  assert.deepEqual(pair.waveform, { agreement: 1, compared: 10 });
  assert.deepEqual(pair.cutoff, { agreement: 1, compared: 10 });
  const second = track(10, () => ({ 36: 0x21 }), 2);
  const onSecondSid = compareTimbre(side(second, [note(0, 10, { sid: 1 })]), side(second, [note(0, 10, { sid: 1 })]), 0.02);
  assert.deepEqual(onSecondSid.voices.map((v) => [v.sid, v.voice]), [[1, 1]]);
  assert.equal(onSecondSid.waveform.agreement, 1);
});

test("registerTrack keeps registers between calls and sizes the track by the highest SID written", () => {
  const trace = { callCount: 3, starts: Uint32Array.from([0, 1, 1, 3]), writes: Uint32Array.from([(4 << 8) | 0x41, (36 << 8) | 0x21, 7]) };
  const t = registerTrack(trace);
  assert.equal(t.sids, 2);
  assert.equal(t.calls, 3);
  const at = (call, sid, reg) => t.regs[(call * 2 + sid) * 32 + reg];
  assert.equal(at(0, 0, 4), 0x41);
  assert.equal(at(1, 0, 4), 0x41);
  assert.equal(at(1, 1, 4), 0);
  assert.equal(at(2, 1, 4), 0x21);
  assert.equal(at(2, 0, 0), 7);
  assert.equal(registerTrack(trace, 2).calls, 2);
});

test("timbreOfScores compiles and traces both scores, and reports a score that cannot be traced", () => {
  const doc = parseSidwave(fs.readFileSync(new URL("./fixtures/convert/timbre-tables.yaml", import.meta.url), "utf8"));
  const exported = exportEvents(doc, { song: 0 });
  const hits = hitsOf(exported);
  const input = { reference: doc, output: doc, referenceHits: hits, outputHits: hits, referenceCallRate: exported.callRate, outputCallRate: exported.callRate, tolerance: 0.02 };
  const same = timbreOfScores(input);
  assert.equal(same.available, true);
  assert.equal(same.pulse.agreement, 1);
  assert.ok(same.pulse.compared > 100 && same.cutoff.compared > 100);
  const broken = timbreOfScores({ ...input, output: { not: "a score" } });
  assert.equal(broken.available, false);
  assert.match(broken.reason, /could not be traced/);
});

test("headOfScore keeps the first sections that last the requested number of calls and plays them once", () => {
  const yaml = fs.readFileSync(new URL("./fixtures/sidwave-1.2/chamber_waltz.yaml", import.meta.url), "utf8");
  const doc = parseSidwave(yaml);
  const rate = exportEvents(doc, { song: 0 }).callRate;
  const head = headOfScore(doc, 500, rate);
  assert.ok(head.timeline.length > 0 && head.timeline.length < doc.timeline.length, `${head.timeline.length} of ${doc.timeline.length} sections`);
  assert.equal(head.song.length_bars, head.timeline.reduce((sum, s) => sum + s.bars, 0));
  assert.equal(head.loopTo, undefined);
  assert.equal(head.end, undefined);
  const estimate = head.timeline.reduce((sum, s) => sum + s.bars * (s.meter?.beats ?? doc.song.meter) * 60 / doc.song.tempo * rate, 0);
  assert.ok(estimate >= 500, `the head lasts ${estimate} calls`);
  assert.equal(headOfScore(doc, 1e9, rate), doc, "a short score is returned as it is");
  assert.equal(headOfScore({ ...doc, timeline: [] }, 10, rate).timeline.length, 0);
  // A tempo change of a section applies to the following sections. At 300 BPM in 4/4, a bar is 40 calls at 50 calls per second.
  const slow = { ...doc, song: { ...doc.song, tempo: 300, meter: 4 } };
  const sections = [{ bars: 1, layers: {} }, { bars: 1, tempo: 600, layers: {} }, { bars: 1, layers: {} }, { bars: 1, layers: {} }];
  assert.equal(headOfScore({ ...slow, timeline: sections }, 70, 50).timeline.length, 3, "40 + 20 + 20 calls reach 70; without the carried tempo 40 + 40 would stop after two");
  const ramp = headOfScore({ ...slow, timeline: [{ bars: 1, tempo: { to: 60 }, layers: {} }, { bars: 1, layers: {} }, { bars: 1, layers: {} }] }, 100, 50);
  assert.equal(ramp.timeline.length, 1, "a ramp to 60 BPM makes the first bar 200 calls");
});
