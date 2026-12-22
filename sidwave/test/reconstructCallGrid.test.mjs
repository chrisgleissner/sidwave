// Rows at absolute call positions: the pattern block grid, write-less player calls, late calls, uneven multispeed spacing,
// call rates that are not a whole multiple of the frame rate, the VBI play period of a PSID and the start-up steps on the
// call grid. The inputs are hand-built register traces; no HVSC tune is used.
import YAML from "yaml";
import test from "#test/runner";
import assert from "#test/assert";
import { blockEntries, callGrid, framePartSpacing, onCallGrid, recoverScore, unevenSpacing } from "../src/reconstruct/recover.ts";
import { reconstructSid, vbiPlayPeriod } from "../src/reconstruct/reconstruct.ts";
import { buildIr } from "../src/reconstruct/ir.ts";
import { parseSidwave } from "../src/sidwave.ts";
import { compileSidwaveBytes } from "../src/sidwaveOps.ts";

const FRAME = 19_656;

/**
 * A trace of voice 1: one player call at each cycle of `starts`. Call k plays the frequency register 0x1000 + 64 * note(k)
 * with the gate of gate(k). Every call writes the seven voice registers and the volume; `silent(k)` calls write only the volume.
 */
function trace(starts, { gate = () => 1, note = (k) => k >> 3, silent = () => false } = {}) {
  const writes = [];
  starts.forEach((cycle, k) => {
    const freq = 0x1000 + 64 * note(k);
    const regs = [freq & 255, freq >> 8, 0x00, 0x08, 0x40 | gate(k), 0x09, 0x00];
    if (!silent(k)) regs.forEach((value, reg) => writes.push(0, reg, value, Math.round(cycle) + 10 * reg));
    writes.push(0, 24, 15, Math.round(cycle) + 80);
  });
  return buildIr(Float64Array.from(writes), { clock: "PAL", originCycle: 0, horizonCycles: Math.round(starts.at(-1)) + FRAME });
}

/** Note onsets of voice `v` of a recovered score, in rows (player calls of the score). */
function onsets(recovered, v = 0) {
  const voice = recovered.document.voices[v];
  const sequence = [];
  for (const name of recovered.document.timeline[0].layers[`v${voice.id}`].split(" ")) {
    const [id, times = "1"] = name.split("*");
    for (let i = 0; i < Number(times); i++) sequence.push(voice.patterns[id]);
  }
  let beat = 0;
  const out = [];
  for (const pattern of sequence) {
    // A compact token string holds one token per row.
    const groove = (Array.isArray(pattern.groove) ? pattern.groove : [pattern.groove]).flatMap((e) => (typeof e === "string" ? e.split(" ") : [e]));
    for (const entry of groove) {
      const len = typeof entry === "object" ? entry.len : pattern.length;
      const name = typeof entry === "object" ? entry.note : entry.split("@")[0];
      if (name !== "-" && name !== "~") out.push(Math.round(beat * recovered.callsPerBeat));
      beat += len;
    }
  }
  return out;
}

/** Player calls once per frame for `once` frames, then twice per frame, at the start and a third into it, for `twice` frames. */
const onceThenTwice = (once, twice) => Array.from({ length: once + twice }, (_, frame) => frame < once ? [frame * FRAME] : [frame * FRAME, frame * FRAME + 6600]).flat();

test("a tune that changes from one to two player calls per frame gets a rate that holds both", () => {
  const starts = onceThenTwice(200, 80);
  const spacings = starts.slice(1).map((cycle, i) => cycle - starts[i]);
  assert.equal(framePartSpacing(spacings, FRAME), FRAME / 3);
  // One call per frame throughout, and a rate that has nothing to do with the frame, are left to the other rules.
  assert.equal(framePartSpacing(Array(200).fill(FRAME), FRAME), undefined);
  assert.equal(framePartSpacing(Array(200).fill(9000), FRAME), undefined);
  // Spacings that no part of a frame explains.
  assert.equal(framePartSpacing([...Array(150).fill(FRAME), ...Array.from({ length: 50 }, (_, i) => 3000 + 211 * i)], FRAME), undefined);
});

test("the second player call of a frame is not joined to the first", () => {
  const starts = onceThenTwice(200, 80);
  const writes = starts.flatMap((cycle, k) => [k & 255, 0x10, 0, 8, 0x41, 9, 0xa0].flatMap((value, reg) => [0, reg, value, cycle + 10 * reg]));
  const build = (options) => buildIr(Float64Array.from(writes), { clock: "PAL", originCycle: 0, horizonCycles: starts.at(-1) + FRAME, ...options });
  assert.equal(build({ splitRepeats: true }).calls.length, starts.length);
  assert.equal(build({}).calls.length, 280);
  const grid = callGrid(build({ splitRepeats: true }), 0, undefined, true);
  // Two calls per frame, one and two thirds of a frame apart; the first part of the tune uses every second one.
  assert.equal(grid.speed, 3);
  assert.deepEqual(grid.spacing, [1, 2]);
  assert.deepEqual([...grid.rows.slice(198, 205)], [396, 398, 400, 401, 402, 403, 404]);
  // A call that pauses and then writes other registers stays one call.
  const paused = Array.from({ length: 21 }, (_, k) => [[0, 1], [1, 16], [4, 0x41], [7, 1], [8, 16], [11, 0x41]].flatMap(([reg, value], i) => [0, reg, value + (reg ? 0 : k), k * FRAME + (i < 3 || k % 3 ? 0 : 4000) + 10 * i])).flat();
  assert.equal(buildIr(Float64Array.from(paused), { clock: "PAL", originCycle: 0, horizonCycles: 21 * FRAME, splitRepeats: true }).calls.length, 21);
});

test("writes that are several frames apart are calls of their own in a tune that writes rarely", () => {
  // One write per second, and at the end five writes that are two frames apart.
  const cycles = [...Array.from({ length: 12 }, (_, k) => k * 50 * FRAME), ...Array.from({ length: 5 }, (_, k) => (600 + 2 * k) * FRAME)];
  const writes = cycles.flatMap((cycle, k) => [0, 1, 16 + k, cycle]);
  const build = (splitRepeats) => buildIr(Float64Array.from(writes), { clock: "PAL", originCycle: 0, horizonCycles: 620 * FRAME, splitRepeats }).calls.length;
  assert.equal(build(true), cycles.length);
  assert.ok(build(false) < cycles.length);
});

const note = (len) => ({ kind: "note", seg: { midi: 60 }, len });
const rest = (len) => ({ kind: "rest", len });
const lengths = (blocks) => blocks.map((b) => b.reduce((n, e) => n + e.len, 0));

test("a note that runs past a block boundary ends its block, and the next block ends on the absolute block grid", () => {
  // Block 64: the note of 100 ends at 100, so the following rest fills 100 to 128 and the later blocks end at 192 and 256.
  const blocks = blockEntries([note(100), rest(156)], 64);
  assert.deepEqual(lengths(blocks), [100, 28, 64, 64]);
  assert.equal(blocks[0][0].seg.midi, 60);
  // A note across two boundaries: the next block ends at the first multiple after it (192), not one block after it.
  assert.deepEqual(lengths(blockEntries([rest(10), note(150), rest(96)], 64)), [160, 32, 64]);
});

test("blocks of entries that never cross a boundary are cut at every multiple of the block size", () => {
  const blocks = blockEntries([note(32), note(32), rest(100), note(28)], 64);
  assert.deepEqual(lengths(blocks), [64, 64, 64]);
  assert.ok(blocks.flat().every((e) => e.len > 0));
});

test("a tune with a player call in every frame keeps one row per IR call and the IR itself", () => {
  const ir = trace(Array.from({ length: 40 }, (_, k) => 5000 + k * FRAME));
  const grid = callGrid(ir, 0);
  assert.equal(grid.speed, 1);
  assert.equal(grid.retimed, false);
  assert.deepEqual([...grid.rows], Array.from({ length: 40 }, (_, k) => k));
  assert.equal(grid.filledRows, 0);
  assert.equal(onCallGrid(ir, 0, grid), ir);
});

test("player calls that write nothing are rows of the score: a note after a gap of silent frames starts at its absolute row", () => {
  // Frames 0-15 play note A, frames 16-23 write nothing, frames 24-39 play note B. The IR has 32 calls.
  const frames = [...Array.from({ length: 16 }, (_, k) => k), ...Array.from({ length: 16 }, (_, k) => 24 + k)];
  const ir = trace(frames.map((f) => 5000 + f * FRAME), { gate: (k) => (k === 15 || k === 31 ? 0 : 1), note: (k) => (k < 16 ? 0 : 5) });
  assert.equal(ir.calls.length, 32);
  const grid = callGrid(ir, 0);
  assert.equal(grid.speed, 1);
  assert.equal(grid.retimed, false);
  assert.equal(grid.rowCount, 40);
  assert.equal(grid.filledRows, 8);
  assert.equal(grid.rows[16], 24);
  const gridded = onCallGrid(ir, 0, grid);
  assert.equal(gridded.calls.length, 40);
  // A filled row holds the registers of the call before and writes nothing.
  assert.deepEqual([...gridded.calls[20].sids[0].regs], [...gridded.calls[15].sids[0].regs]);
  assert.equal(gridded.calls[20].sids[0].written, 0);
  const recovered = recoverScore(ir, {});
  assert.equal(recovered.rows, 40);
  assert.equal(recovered.callGrid.filledRows, 8);
  assert.ok(!recovered.unsupported.some((u) => u.kind === "call_rate"));
  assert.deepEqual(onsets(recovered), [0, 24]);
  compileSidwaveBytes(parseSidwave(recovered.text), { format: "sid", loop: true });
});

test("over 60 s of a 1x player with jitter and occasional late calls, every note onset stays within one frame of its time", () => {
  // 3,000 frames. Each call starts up to 300 cycles late; every 37th frame is skipped and the call after it comes 2.15
  // frames after the one before. A note starts every 8 frames.
  const starts = [];
  const frames = [];
  for (let f = 0; f < 3000; f++) {
    if (f % 37 === 36) continue;
    const late = f % 37 === 0 && f > 0 ? 0.15 * FRAME : ((f * 7919) % 301);
    starts.push(5000 + f * FRAME + late);
    frames.push(f);
  }
  const ir = trace(starts, { gate: (k) => (frames[k] % 8 === 7 ? 0 : 1), note: (k) => (frames[k] >> 3) % 5 });
  const grid = callGrid(ir, 0);
  assert.equal(grid.speed, 1);
  assert.equal(grid.retimed, false);
  for (let k = 0; k < frames.length; k++) assert.ok(Math.abs(grid.rows[k] - frames[k]) <= 1, `call ${k}: row ${grid.rows[k]}, frame ${frames[k]}`);
  const recovered = recoverScore(ir, {});
  assert.ok(!recovered.unsupported.some((u) => u.kind === "call_rate"), JSON.stringify(recovered.unsupported));
  // A note starts at a gate-on call after a gate-off call (a skipped frame can remove a gate-off and join two notes).
  const gate = (k) => (frames[k] % 8 === 7 ? 0 : 1);
  const expected = frames.filter((f, k) => gate(k) && (k === 0 || !gate(k - 1)));
  const got = onsets(recovered);
  assert.equal(got.length, expected.length);
  got.forEach((row, i) => assert.ok(Math.abs(row - expected[i]) <= 1, `note ${i}: row ${row}, frame ${expected[i]}`));
});

test("four calls per frame at uneven offsets recover at speed 4 with one row per call, not at the speed of the median spacing", () => {
  // Three short spacings and one long one per frame: the median spacing (4,050 cycles) suggests 4.85 calls per frame.
  const offsets = [0, 4050, 8100, 12_150];
  const starts = [];
  for (let f = 0; f < 30; f++) for (const o of offsets) starts.push(5000 + f * FRAME + o);
  const ir = trace(starts, { note: (k) => k >> 4 });
  assert.equal(ir.callsPerFrame, 5);
  const grid = callGrid(ir, 0);
  assert.equal(grid.speed, 4);
  assert.equal(grid.retimed, false);
  assert.equal(onCallGrid(ir, 0, grid), ir);
  const recovered = recoverScore(ir, {});
  assert.equal(recovered.speed, 4);
  assert.equal(recovered.rows, 120);
  assert.ok(!recovered.unsupported.some((u) => u.kind === "call_rate"), JSON.stringify(recovered.unsupported));
});

test("a timer rate that is not a whole multiple of the frame rate is placed on the nearest frame and the residual is reported", () => {
  // A call every 1.3 frames: speed 1, each call on the frame nearest to its start, offsets of at most half a frame.
  const ir = trace(Array.from({ length: 40 }, (_, k) => 5000 + k * 1.3 * FRAME), { note: (k) => k >> 2 });
  const grid = callGrid(ir, 0);
  assert.equal(grid.speed, 1);
  assert.equal(grid.retimed, true);
  assert.ok(Math.abs(grid.callsPerFrame - 1 / 1.3) < 1e-3, String(grid.callsPerFrame));
  grid.rows.forEach((row, k) => assert.ok(Math.abs(row - k * 1.3) <= 0.5, `call ${k}: row ${row}`));
  assert.equal(grid.rowCount, Math.round(39 * 1.3) + 1);
  assert.ok(grid.maxOffsetCycles <= FRAME / 2 && grid.maxOffsetCycles > 0, String(grid.maxOffsetCycles));
  const recovered = recoverScore(ir, {});
  assert.equal(recovered.rows, Math.round(39 * 1.3) + 1);
  const rate = recovered.unsupported.find((u) => u.kind === "call_rate");
  assert.ok(rate, JSON.stringify(recovered.unsupported));
  assert.match(rate.detail, /0\.769 times per frame.*speed 1.*largest offset \d+ cycles.*30\.0 percent faster/);
  assert.equal(rate.evidence.maxOffsetCycles, grid.maxOffsetCycles);
  assert.equal(recovered.unsupported[0], rate);
  compileSidwaveBytes(parseSidwave(recovered.text), { format: "sid", loop: true });
});

test("a 60 Hz timer on PAL (1.2 calls per frame) runs at speed 2 and keeps every call, so no gate-off is lost", () => {
  // The gate is off on every third call; with speed 1 a fifth of the calls would share a frame.
  const ir = trace(Array.from({ length: 120 }, (_, k) => 5000 + k * (FRAME / 1.2)), { gate: (k) => (k % 3 === 2 ? 0 : 1), note: (k) => Math.floor(k / 3) % 4 });
  const grid = callGrid(ir, 0);
  assert.equal(grid.retimed, true);
  assert.equal(grid.speed, 2);
  for (let k = 1; k < grid.rows.length; k++) assert.ok(grid.rows[k] > grid.rows[k - 1]);
  const gridded = onCallGrid(ir, 0, grid);
  const gateOffCalls = (calls) => calls.filter((c) => c.writes > 0 && !(c.sids[0].regs[4] & 1)).length;
  assert.equal(gateOffCalls(gridded.calls), 40);
  const recovered = recoverScore(ir, {});
  assert.equal(recovered.speed, 2);
  assert.equal(onsets(recovered).length, 40);
  assert.match(recovered.unsupported.find((u) => u.kind === "call_rate").detail, /1\.200 times per frame.*speed 2/);
});

test("a VBI-timed PSID that writes only on some frames is placed on its frames and is not reported as a call-rate loss", () => {
  // Writes on frames 0, 1, 5, 6, 10, 11, ...: the median spacing alone would give 0.4 calls per frame.
  const frames = Array.from({ length: 60 }, (_, k) => 5 * (k >> 1) + (k & 1));
  const ir = trace(frames.map((f) => 5000 + f * FRAME), { gate: (k) => (k & 1 ? 0 : 1), note: (k) => (k >> 1) % 3 });
  const psid = { magic: "PSID", speed: 0 };
  assert.equal(vbiPlayPeriod(psid, 1, ir), FRAME);
  assert.equal(vbiPlayPeriod({ magic: "PSID", speed: 1 }, 1, ir), undefined);
  assert.equal(vbiPlayPeriod({ magic: "RSID", speed: 0 }, 1, ir), undefined);
  const grid = callGrid(ir, 0, FRAME);
  assert.equal(grid.periodSource, "header");
  assert.equal(grid.retimed, false);
  assert.deepEqual([...grid.rows], frames);
  const recovered = recoverScore(ir, { playPeriodCycles: FRAME });
  assert.ok(!recovered.unsupported.some((u) => u.kind === "call_rate"), JSON.stringify(recovered.unsupported));
  assert.deepEqual(onsets(recovered), frames.filter((_, k) => !(k & 1)));
  // Without the header the same calls are measured as a slower rate.
  assert.equal(callGrid(ir, 0).periodSource, "measured");
});

test("the start-up steps use the call grid: a write-less player call before the first note is an empty step", () => {
  // Calls 0 and 1 write only the volume, then nothing is written for one frame, then the notes start (a 1x player).
  const frames = [0, 1, 3, ...Array.from({ length: 30 }, (_, k) => 4 + k)];
  const ir = trace(frames.map((f) => 5000 + f * FRAME), { silent: (k) => k < 2, gate: (k) => (k < 2 ? 0 : 1) });
  const recovered = recoverScore(ir, { playPeriodCycles: FRAME });
  const start = recovered.document.player?.start;
  assert.ok(start, recovered.text);
  assert.deepEqual(start.map((step) => step.length), [1, 1, 0]);
  assert.equal(recovered.rowStart, 3);
  assert.equal(recovered.rows, 31);
});

test("a player that silences its voices and then stops writing: the silencing belongs to the last note, not to a coming one", () => {
  const writes = [];
  for (let k = 0; k < 60; k++) {
    // Gate on, a long release from call 40 on, and everything off in the last two calls.
    const regs = k < 40 ? [0, 16, 0, 8, 0x21, 0x09, 0xaf] : k < 58 ? [0, 16, 0, 8, 0x20, 0x09, 0xaf] : [0, 16, 0, 8, 0x00, 0x00, 0x00];
    regs.forEach((value, reg) => writes.push(0, reg, value, k * FRAME + 10 * reg));
    writes.push(0, 24, 15, k * FRAME + 80);
  }
  const ir = buildIr(Float64Array.from(writes), { clock: "PAL", originCycle: 0, horizonCycles: 60 * FRAME + 5 * 985_248 });
  const score = JSON.stringify(recoverScore(ir, { audible: true, playPeriodCycles: FRAME }).document);
  assert.match(score, /"set":\{"adsr":\[0,0,0,0\]/);
});

test("a tune whose registers change less than once per frame gets at least one player call per frame", () => {
  const starts = Array.from({ length: 80 }, (_, k) => 5000 + k * 60_221);
  const audible = recoverScore(trace(starts, { note: (k) => k }), { audible: true });
  const rate = audible.document.call_rate;
  assert.ok(rate >= 50, `${rate} calls per second`);
  // Whole numbers of player calls lie between two changes.
  const calls = 60_221 / (985_248 / rate);
  assert.ok(Math.abs(calls - Math.round(calls)) < 0.01, `${calls} calls between two changes`);
});

/** A valid SID file for a trace that an engine of the test makes up. */
function anySid() {
  return compileSidwaveBytes(parseSidwave(`sidwave: "1.7"
title: T
tempo: 125
instruments: { a: { waveform: saw } }
voices: [{ id: 1, instrument: a, patterns: { p: { length: 1, groove: "C4 C4 C4 C4" } } }]
timeline: [{ section: A, bars: 1, layers: { v1: p } }]
`), { format: "sid", loop: true }).bytes;
}

test("player calls that lie closer together than the usual pause are separated, and joined again above 480 per second", { timeout: 120_000 }, async () => {
  // 820 calls per second: the writes of each take 454 cycles, which leaves a pause of about 750 cycles. Every call repeats the
  // volume and moves the pitch.
  const records = [];
  for (let k = 0; k < 820 * 3; k += 1) {
    const at = 5000 + Math.round(k * 1229.3), freq = 0x1000 + (k % 400) * 8;
    [[0, freq & 255], [1, freq >> 8], [2, 0], [3, 8], [5, 9], [6, 0xa0], [4, k % 400 === 0 ? 0x40 : 0x41], [24, 15]].forEach(([reg, value], i) => records.push(0, reg, value, at + i * 65));
  }
  const engine = { trace: async () => ({ records: Float64Array.from(records), count: records.length / 4, clock: "PAL", horizonCycles: 3 * 985_248, originCycle: 0 }) };
  const file = anySid();
  const { score } = await reconstructSid(new Uint8Array(file), { engine, seconds: 3, audible: true });
  const rate = Number(/^call_rate: ([\d.]+)/m.exec(score)?.[1]);
  assert.ok(Math.abs(rate - 985_248 / 1229.3 / 2) < 2, `${rate} calls per second`);
});

test("a first call that lies off the grid of the other calls does not move their rows", () => {
  // The first call comes half a call early, and the others wander a little around their grid.
  const starts = Array.from({ length: 200 }, (_, k) => 20_000 + (k + (k ? 0.03 * Math.sin(k) : -0.52)) * FRAME);
  const grid = callGrid(trace(starts.filter((_, k) => k % 10 !== 5)), 0, undefined, true);
  // A missing call leaves its row free, whichever way the calls around it wander.
  assert.deepEqual([...grid.rows].slice(1).map((row) => row - grid.rows[1]), starts.map((_, k) => k).filter((k) => k && k % 10 !== 5).map((k) => k - 1));
  assert.ok(Math.abs(grid.startOffset) > 0.4 * FRAME && Math.abs(grid.startOffset) < 0.6 * FRAME, `${grid.startOffset}`);
});

test("a tune with samples that is called a little more often than once per frame keeps its own rate", { timeout: 120_000 }, async () => {
  const PERIOD = 19_457, writes = [];
  for (let k = 0; k < 250; k += 1) {
    const freq = 0x1000 + 64 * (k >> 3);
    [freq & 255, freq >> 8, 0, 8, k % 8 < 6 ? 0x41 : 0x40, 9, 0].forEach((value, reg) => writes.push([0, reg, value, 5000 + k * PERIOD + 10 * reg]));
  }
  for (let i = 0; i < 250 * PERIOD / 125; i += 1) writes.push([0, 24, (i * 7 + (i >> 4)) % 16, 5060 + i * 125]);
  writes.sort((a, b) => a[3] - b[3]);
  const engine = { trace: async () => ({ records: Float64Array.from(writes.flat()), count: writes.length, clock: "PAL", horizonCycles: 251 * PERIOD, originCycle: 0 }) };
  const sid = new Uint8Array(anySid());
  // The header says that the tune sets its own timer.
  sid.set([0, 0, 0, 1], 18);
  const { score } = await reconstructSid(sid, { engine, seconds: 4.9, audible: true });
  const rate = Number(/^call_rate: ([\d.]+)/m.exec(score)?.[1]);
  assert.ok(Math.abs(rate - 985_248 / PERIOD) < 0.05, `${rate} calls per second`);
});

test("calls that seldom write do not count as uneven calls when they miss one row of a repetition by chance", () => {
  // One call in ten writes, and none of them falls on the second of 23 rows.
  const seldom = Int32Array.from({ length: 1400 }, (_, row) => row).filter((row) => row % 23 !== 1 && (row * 7) % 10 === 0);
  assert.equal(unevenSpacing(seldom), undefined);
  // A tune that writes in all its calls and never on that row does call its player at uneven distances.
  assert.equal(unevenSpacing(Int32Array.from({ length: 1400 }, (_, row) => row).filter((row) => row % 5 < 2))?.join(), "1,4");
});

test("a player that runs once per frame and does not write in some calls keeps the frame as its call distance", () => {
  // Rows 1 and 7 of twelve are free, as when a tune changes no register in these calls of a row pair.
  const free = (period) => callGrid(trace(Array.from({ length: 600 }, (_, k) => k).filter((k) => k % 12 !== 1 && k % 12 !== 7).map((k) => 20_000 + k * period)), 0, undefined, true);
  const grid = free(FRAME);
  assert.equal(grid.spacing, undefined);
  assert.equal(grid.rows.at(-1), 599);
  assert.ok(Math.abs(grid.rowCycles - FRAME) < 1, `${grid.rowCycles} cycles`);
  // At seven calls in five frames the same pattern is a player that is called at uneven distances.
  assert.equal(free(FRAME * 5 / 7).spacing?.length, 5);
});

test("samples that start long before the first call of the player are recovered from their first sound", { timeout: 120_000 }, async () => {
  const writes = [];
  // The start-up writes every register. The player writes its first note 0.6 seconds later, and the samples start in between.
  for (let reg = 0; reg < 25; reg += 1) writes.push([0, reg, 0, 5000 + 10 * reg]);
  let state = 5;
  const levels = Array.from({ length: 12_000 }, () => { state = (state * 1103515245 + 12345) & 0x7fffffff; return 1 + (state >> 16) % 14; });
  for (let i = 0; i < 12_000; i += 1) writes.push([0, 24, levels[i], 100_000 + i * 200]);
  for (let k = 0; k < 90; k += 1) [k & 255, 16, 0, 8, k % 8 < 6 ? 0x41 : 0x40, 9, 0].forEach((value, reg) => writes.push([0, reg, value, 700_000 + k * FRAME + 10 * reg]));
  writes.sort((a, b) => a[3] - b[3]);
  const engine = { trace: async () => ({ records: Float64Array.from(writes.flat()), count: writes.length, clock: "PAL", horizonCycles: 2_500_000, originCycle: 0 }) };
  const { score } = await reconstructSid(new Uint8Array(anySid()), { engine, seconds: 2.5, audible: true });
  const { defs, triggers } = YAML.parse(score).samples, first = triggers.find(({ at }) => at.includes(0)).sample;
  const text = Buffer.from(defs[first].b64, "base64").toString("hex"), start = levels.slice(2, 62).map((level) => level.toString(16)).join("");
  assert.ok(text.slice(0, 80).length === 80 && text.slice(0, 200).includes(start), text.slice(0, 80));
});

test("samples of a tune that keeps the CPU busy play at a lower rate instead of needing cpu: turbo", { timeout: 120_000 }, async () => {
  // Three moving voices, 281 calls per second, and samples at 9,383 Hz, whose interrupt alone takes half of the time.
  const PERIOD = 3500, writes = [];
  for (let k = 0; k < 400; k += 1) for (let v = 0; v < 3; v += 1) {
    const freq = 0x1000 + 64 * (k % (5 + v)), width = 0x400 + 16 * (k % 64);
    [freq & 255, freq >> 8, width & 255, width >> 8, k % 40 < 30 ? 0x41 : 0x40, 9, 0xa0].forEach((value, reg) => writes.push([0, 7 * v + reg, value, 5000 + k * PERIOD + 10 * (7 * v + reg)]));
  }
  for (let i = 0; i < 6000; i += 1) writes.push([0, 24, (i * 7 + (i >> 4)) % 16, 5305 + i * 105]);
  writes.sort((a, b) => a[3] - b[3]);
  const engine = { trace: async () => ({ records: Float64Array.from(writes.flat()), count: writes.length, clock: "PAL", horizonCycles: 401 * PERIOD, originCycle: 0 }) };
  const { score } = await reconstructSid(new Uint8Array(anySid()), { engine, seconds: 2, audible: true });
  const { samples, cpu } = YAML.parse(score);
  assert.equal(cpu, undefined);
  assert.ok(samples.rate >= 4000 && samples.rate <= 9000, `${samples.rate} Hz`);
});

/** A voice with a new note every eight calls, called at the cycles `starts`; `more` adds writes. */
const noteWrites = (starts) => starts.flatMap((at, k) => [(64 * (k >> 3)) & 255, 0x10 + ((64 * (k >> 3)) >> 8), 0, 8, k % 8 < 6 ? 0x41 : 0x40, 9, 0xa0].map((value, reg) => [0, reg, value, at + 10 * reg]));
const engineOf = (writes, horizonCycles) => ({ trace: async () => ({ records: Float64Array.from(writes.sort((a, b) => a[3] - b[3]).flat()), count: writes.length, clock: "PAL", horizonCycles, originCycle: 0 }) });

test("a program that copies its registers to the SID all the time is recovered from the writes that change something", { timeout: 120_000 }, async () => {
  // The program sends eight registers every 400 cycles; the player changes them once per frame.
  const state = new Array(25).fill(0), changes = noteWrites(Array.from({ length: 150 }, (_, k) => 5000 + k * FRAME)), writes = [];
  state[24] = 15;
  for (let at = 1000, next = 0; at < 150 * FRAME; at += 400) {
    for (; next < changes.length && changes[next][3] <= at; next += 1) state[changes[next][1]] = changes[next][2];
    [0, 1, 2, 3, 4, 5, 6, 24].forEach((reg, i) => writes.push([0, reg, state[reg], at + 40 * i]));
  }
  const { score } = await reconstructSid(new Uint8Array(anySid()), { engine: engineOf(writes, 151 * FRAME), seconds: 2.9, audible: true });
  const document = YAML.parse(score);
  assert.ok(document.call_rate === undefined || Math.abs(document.call_rate - 50.125) < 0.1, `${document.call_rate} calls per second`);
  // One note every eight frames, and no note between them.
  const rows = onsets({ document, callsPerBeat: 60 * 985_248 / FRAME / document.tempo });
  assert.deepEqual(rows.map((row) => row - rows[0]), Array.from({ length: 19 }, (_, k) => 8 * k));
});

test("samples start at their time in a tune whose player is called at uneven distances", { timeout: 120_000 }, async () => {
  // Two calls per frame, the second one after 30 % of the frame. The samples begin with the call of the 41st frame.
  const starts = Array.from({ length: 300 }, (_, k) => 5000 + (k >> 1) * FRAME + (k & 1) * Math.round(0.3 * FRAME)), writes = noteWrites(starts);
  let state = 5;
  for (let i = 0; i < 6000; i += 1) { state = (state * 1103515245 + 12345) & 0x7fffffff; writes.push([0, 24, 1 + (state >> 16) % 14, 5100 + 40 * FRAME + i * 200]); }
  const { score } = await reconstructSid(new Uint8Array(anySid()), { engine: engineOf(writes, 151 * FRAME), seconds: 2.9, audible: true });
  const { call_spacing: spacing, samples } = YAML.parse(score);
  assert.equal(spacing?.length, 2);
  assert.equal(Math.min(...samples.triggers.flatMap(({ at }) => at)), 80);
});
