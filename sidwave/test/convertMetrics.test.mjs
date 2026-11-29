import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import { compareHits, compareTimbre, onsetTolerance, registerTrack, timbreOfScores } from "../src/interchange/convertMetrics.ts";
import { parseSidwave } from "../src/sidwave.ts";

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

test("compareTimbre reports full agreement for equal tracks and counts only sounding calls", () => {
  const a = track(10, (call) => (call === 0 ? pulseVoice(0x800) : call === 5 ? { 4: 0x40 } : {}));
  const result = compareTimbre(a, a);
  assert.deepEqual(result.waveform, { agreement: 1, compared: 5 });
  assert.deepEqual(result.pulse, { agreement: 1, compared: 5 });
  assert.deepEqual(result.cutoff, { agreement: 1, compared: 0 });
  assert.deepEqual(result.calls, { reference: 10, output: 10, compared: 10 });
  assert.deepEqual(result.voices.map((v) => [v.sid, v.voice]), [[0, 1]]);
});

test("compareTimbre sees a static pulse width instead of a sweep, a missing filter and a different waveform", () => {
  const sweep = track(20, (call) => ({ ...pulseVoice(0x400 + call * 64), 0x17: 0x01, 0x18: 0x1f, 0x15: 0, 0x16: call * 4 }));
  const fixed = track(20, (call) => (call === 0 ? { ...pulseVoice(0x400), 0x17: 0x01, 0x18: 0x1f } : {}));
  const result = compareTimbre(sweep, fixed);
  assert.equal(result.waveform.agreement, 1);
  assert.equal(result.pulse.compared, 20);
  assert.equal(result.pulse.agreement, 0.25); // the sweep is within 256 of the fixed width (64 * call) in calls 0 to 4
  assert.equal(result.cutoff.compared, 20);
  assert.equal(result.cutoff.agreement, 0.25); // cutoff 32 * call (register $16 = 4 * call) against 0, tolerance 128: calls 0 to 4
  const saw = track(20, (call) => (call === 0 ? { 4: 0x21 } : {}));
  assert.equal(compareTimbre(sweep, saw).waveform.agreement, 0);
});

test("compareTimbre ignores the gate and test bits of the waveform and the pulse of a voice without pulse waveform", () => {
  const result = compareTimbre(track(4, () => ({ 4: 0x21 })), track(4, () => ({ 4: 0x29 })));
  assert.equal(result.waveform.agreement, 1);
  assert.equal(result.pulse.compared, 0);
});

test("compareTimbre compares a voice that exists on one side only with silence", () => {
  const two = track(6, () => ({ 4: 0x41, 11: 0x41 }));
  const one = track(6, () => ({ 4: 0x41 }));
  const result = compareTimbre(two, one);
  assert.equal(result.waveform.compared, 12);
  assert.equal(result.waveform.agreement, 0.5);
  assert.deepEqual(result.voices.map((v) => v.voice), [1, 2]);
  const second = track(6, () => ({ 4: 0x41, 36: 0x21 }), 2);
  const withSecondSid = compareTimbre(second, one);
  assert.deepEqual(withSecondSid.voices.map((v) => [v.sid, v.voice]), [[0, 1], [1, 1]]);
  assert.equal(withSecondSid.voices[1].waveform.agreement, 0);
});

test("compareTimbre compares the shorter of two tracks", () => {
  const result = compareTimbre(track(10, () => ({ 4: 0x41 })), track(4, () => ({ 4: 0x41 })));
  assert.deepEqual(result.calls, { reference: 10, output: 4, compared: 4 });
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
  const same = timbreOfScores(doc, doc);
  assert.equal(same.available, true);
  assert.equal(same.pulse.agreement, 1);
  assert.ok(same.pulse.compared > 100 && same.cutoff.compared > 100);
  const broken = timbreOfScores(doc, { not: "a score" });
  assert.equal(broken.available, false);
  assert.match(broken.reason, /could not be traced/);
});
