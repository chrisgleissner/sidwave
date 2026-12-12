// Players that write the SID on only some of their calls: the register-state comparison by call time, the play period
// measured from uneven spacings of the calls that write, the speed of a grid for such a player, and the compact token
// form of recovered grooves. The inputs are hand-built register traces; no HVSC tune is used.
import test from "#test/runner";
import assert from "#test/assert";
import YAML from "yaml";
import { buildIr } from "../src/reconstruct/ir.ts";
import { fdiff, pairCallsByTime } from "../src/reconstruct/fdiff.ts";
import { bestFdiff, stateOnlyIr } from "../src/reconstruct/reconstruct.ts";
import { callGrid, commonCallSpacing, recoverScore } from "../src/reconstruct/recover.ts";
import { parseSidwave } from "../src/sidwave.ts";
import { compileSidwaveBytes } from "../src/sidwaveOps.ts";

const FRAME = 19_656;

/** An IR of voice 1 from calls given as [cycle, freq, gate]: each call writes the frequency, the control register and the volume. */
function voiceIr(calls) {
  const writes = [];
  for (const [cycle, freq, gate] of calls) {
    const at = Math.round(cycle);
    writes.push(0, 0, freq & 255, at, 0, 1, freq >> 8, at + 10, 0, 4, 0x40 | gate, at + 20, 0, 5, 0x09, at + 30, 0, 24, 15, at + 40);
  }
  return buildIr(Float64Array.from(writes), { clock: "PAL", originCycle: 0, horizonCycles: Math.round(calls.at(-1)[0]) + FRAME });
}

/** One call per frame from frame 0 to frames - 1, with the frequency and gate of `at(frame)`. */
const everyFrame = (frames, at) => Array.from({ length: frames }, (_, f) => [5000 + f * FRAME, ...at(f)]);
/** A note change every 6 frames, gate off from the fourth. */
const tune = (f) => [0x1000 + 0x100 * Math.floor(f / 6), f % 6 >= 3 ? 0 : 1];

test("time alignment compares a player that writes on some calls with one that writes on every call by their state at equal times", () => {
  // The original writes only when something changes: at each note start and at each gate-off.
  const sparse = voiceIr(everyFrame(60, tune).filter((_, f) => f % 6 === 0 || f % 6 === 3));
  const dense = voiceIr(everyFrame(60, tune));
  assert.equal(sparse.calls.length, 20);
  // By index, call 1 of the original (the gate-off of frame 3) meets call 1 of the other trace (frame 1).
  const byIndex = fdiff(stateOnlyIr(sparse), stateOnlyIr(dense));
  assert.ok(byIndex.classes.gate.differingCalls > 0);
  assert.ok(byIndex.callCountMismatch);
  const byTime = fdiff(stateOnlyIr(sparse), stateOnlyIr(dense), { alignBy: "time" });
  assert.equal(byTime.equal, true, JSON.stringify(byTime.first));
  assert.equal(byTime.alignment.compared, 60);
  assert.equal(byTime.callCountMismatch, undefined);
  // The register-state comparison of a reconstruction uses the time alignment.
  const best = bestFdiff(stateOnlyIr(sparse), stateOnlyIr(dense), 0, "time");
  assert.equal(best.differingCalls, 0);
});

test("time alignment finds a difference that the other trace writes while the original writes nothing", () => {
  const sparse = voiceIr(everyFrame(60, tune).filter((_, f) => f % 6 === 0 || f % 6 === 3));
  // Frame 8 of the other trace plays another frequency for one frame.
  const dense = voiceIr(everyFrame(60, (f) => (f === 8 ? [0x2000, 1] : tune(f))));
  const result = fdiff(stateOnlyIr(sparse), stateOnlyIr(dense), { alignBy: "time" });
  assert.equal(result.classes.pitch.differingCalls, 1);
  assert.equal(result.first.class, "pitch");
  assert.ok(Math.abs(result.first.timeSeconds - 8 * FRAME / 985_248) < 0.001, String(result.first.timeSeconds));
  for (const cls of ["gate", "waveform", "pulse", "adsr", "filter", "volume", "timing"]) assert.equal(result.classes[cls].differingCalls, 0, cls);
});

test("calls are paired with the nearest call of the other trace, and a change of their offset is a timing difference", () => {
  const a = voiceIr(everyFrame(10, tune));
  // The other trace starts each call 300 cycles later and, from frame 6 on, 3,000 cycles later.
  const b = voiceIr(everyFrame(10, tune).map(([cycle, ...rest], f) => [cycle + (f < 6 ? 300 : 3000), ...rest]));
  const paired = pairCallsByTime(a, b, 0, 0, FRAME / 2);
  assert.equal(paired.expected.length, 10);
  assert.ok(paired.expected.every((c, i) => c === a.calls[i]) && paired.observed.every((c, i) => c === b.calls[i]));
  const result = fdiff(a, b, { alignBy: "time" });
  assert.equal(result.classes.timing.differingCalls, 1);
  assert.equal(result.classes.timing.first.call, 6);
  // A call without a partner within the window is compared with the held state of the other trace.
  const late = voiceIr([[5000, 0x1000, 1], [5000 + FRAME, 0x1000, 1], [5000 + 3 * FRAME, 0x1100, 1]]);
  const early = voiceIr([[5000, 0x1000, 1], [5000 + 2 * FRAME, 0x1100, 1], [5000 + 3 * FRAME, 0x1100, 1]]);
  const unpaired = pairCallsByTime(late, early, 0, 0, FRAME / 2);
  assert.equal(unpaired.expected.length, 4);
  assert.equal(unpaired.expected[2].index, -1);
  assert.equal(unpaired.expected[2].writes, 0);
  assert.equal(unpaired.expected[2].sids[0].regs[1], 0x10);
  assert.equal(fdiff(late, early, { alignBy: "time" }).classes.pitch.differingCalls, 1);
});

/** Starts of a player called every `period` cycles that writes only on the calls at the given call numbers, with jitter. */
const sparseStarts = (period, callNumbers) => callNumbers.map((n, i) => 5000 + n * period + ((i * 7919) % 401) - 200);

test("the common period of uneven spacings is the shortest spacing divided by the calls it spans", () => {
  // A CIA player at 1.645 calls per frame that writes every 3rd, 13th, 16th or 29th call; the first spacing is an init call.
  const period = 10_390;
  const numbers = [0];
  const steps = [3, 29, 3, 29, 3, 13, 16, 3, 29, 3, 13, 16, 3, 29, 3, 29, 3, 13, 16, 3];
  for (const s of steps) numbers.push(numbers.at(-1) + s);
  const starts = [5000 - 17_255 + period, ...sparseStarts(period, numbers)];
  const spacings = starts.slice(1).map((s, i) => s - starts[i]);
  const found = commonCallSpacing(spacings, 17_095);
  assert.ok(found !== undefined && Math.abs(found - period) < 0.05 * period, String(found));
  // Four calls per frame at uneven offsets have no common period of at least a frame divided by the highest speed.
  const uneven = [];
  for (let f = 0; f < 10; f++) for (const o of [0, 4050, 8100, 12_150]) uneven.push(f * FRAME + o);
  assert.equal(commonCallSpacing(uneven.slice(1).map((s, i) => s - uneven[i]), FRAME), undefined);
  // Too few spacings.
  assert.equal(commonCallSpacing(spacings.slice(0, 7), 17_095), undefined);
});

test("a player that writes on no two calls in a row gets its measured call rate, a row per written call and no table-speed loss", () => {
  const period = FRAME / 1.645;
  const numbers = [0];
  // Mostly every third call, so that the IR keeps each written call apart (its call split uses half the median spacing),
  // and spacings of 5, 7 and 8 calls, which a whole number of median spacings does not explain.
  const steps = [3, 3, 3, 3, 5, 3, 3, 7, 3, 3, 3, 3, 5, 3, 3, 3, 3, 8];
  for (let r = 0; r < 3; r++) for (const s of steps) numbers.push(numbers.at(-1) + s);
  const starts = sparseStarts(period, numbers);
  const ir = voiceIr(starts.map((cycle, i) => [cycle, 0x1000 + 0x40 * (i % 7), i % 2]));
  const grid = callGrid(ir, 0);
  assert.ok(Math.abs(grid.callsPerFrame - 1.645) < 0.01, String(grid.callsPerFrame));
  assert.equal(grid.retimed, true);
  assert.equal(grid.sparse, true);
  // The calls that write are at least 3 player calls (1.8 frames) apart: one row per frame keeps every one of them.
  assert.equal(grid.speed, 1);
  assert.ok(grid.maxOffsetCycles <= FRAME / 2 + 1, String(grid.maxOffsetCycles));
  const rows = [...grid.rows];
  assert.ok(rows.every((r, i) => i === 0 || r > rows[i - 1]));
  const recovered = recoverScore(ir, {});
  const loss = recovered.unsupported.find((u) => u.kind === "call_rate");
  assert.match(loss.detail, /1\.64\d times per frame/);
  assert.match(loss.detail, /writes on no two calls in a row/);
  assert.doesNotMatch(loss.detail, /per-call tables/);
  // A dense player at a rate that is no whole number keeps the next speed above its call rate.
  const dense = voiceIr(Array.from({ length: 40 }, (_, k) => [5000 + k * 1.3 * FRAME, 0x1000 + 0x40 * (k >> 2), 1]));
  assert.equal(callGrid(dense, 0).sparse, false);
});

/** The groove of every pattern written with mappings only: a note token and its ties become one mapping with `len`. */
function expandGrooves(document) {
  const copy = structuredClone(document);
  for (const voice of copy.voices) {
    for (const pattern of Object.values(voice.patterns)) {
      const tokens = (Array.isArray(pattern.groove) ? pattern.groove : [pattern.groove]).flatMap((e) => (typeof e === "string" ? e.split(" ") : [e]));
      const out = [];
      for (const t of tokens) {
        if (t === "~" && out.length && typeof out.at(-1) === "object") out.at(-1).len += pattern.length;
        else if (typeof t === "string" && t !== "-" && t !== "~") {
          const [note, inst] = t.split("@");
          out.push({ note, ...(inst ? { inst } : {}), len: pattern.length });
        } else out.push(t);
      }
      pattern.groove = out;
    }
  }
  return copy;
}

test("recovered grooves are compact token strings that compile like the same notes written as mappings", () => {
  // Notes of 5 and 6 frames and rests of 3 frames, so that notes are a whole number of the rest unit.
  const calls = [];
  let f = 0;
  for (let n = 0; n < 24; n++) {
    const len = n % 3 === 0 ? 6 : 5;
    for (let k = 0; k < len; k++, f++) calls.push([5000 + f * FRAME, 0x1000 + 0x80 * (n % 5), 1]);
    for (let k = 0; k < 3; k++, f++) calls.push([5000 + f * FRAME, 0x1000 + 0x80 * (n % 5), 0]);
  }
  const recovered = recoverScore(voiceIr(calls), {});
  const grooves = recovered.document.voices.flatMap((v) => Object.values(v.patterns).map((p) => p.groove));
  assert.ok(grooves.some((g) => (typeof g === "string" ? g : g.find((e) => typeof e === "string") ?? "").includes("~")), JSON.stringify(grooves));
  const compile = (document) => Buffer.from(compileSidwaveBytes(parseSidwave(JSON.stringify(document)), { format: "sid", loop: true }).bytes);
  const expanded = expandGrooves(recovered.document);
  assert.notDeepEqual(expanded, recovered.document);
  assert.ok(compile(expanded).equals(compile(recovered.document)));
  assert.ok(compile(YAML.parse(recovered.text)).equals(compile(recovered.document)));
});
