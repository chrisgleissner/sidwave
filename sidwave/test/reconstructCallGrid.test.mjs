// Rows at absolute call positions: the pattern block grid, write-less player calls, uneven multispeed spacing and call
// rates that are not a whole multiple of the frame rate. The inputs are hand-built register traces; no HVSC tune is used.
import test from "#test/runner";
import assert from "#test/assert";
import { blockEntries, callGrid, onCallGrid, recoverScore } from "../src/reconstruct/recover.ts";
import { buildIr } from "../src/reconstruct/ir.ts";
import { parseSidwave } from "../src/sidwave.ts";
import { compileSidwaveBytes } from "../src/sidwaveOps.ts";

const FRAME = 19_656;

/**
 * A trace of voice 1: one player call at each cycle of `starts`. Call k plays the frequency register 0x1000 + 64 * note(k)
 * with the gate of gate(k). Every call writes the seven voice registers and the volume.
 */
function trace(starts, { gate = () => 1, note = (k) => k >> 3 } = {}) {
  const writes = [];
  starts.forEach((cycle, k) => {
    const freq = 0x1000 + 64 * note(k);
    const regs = [freq & 255, freq >> 8, 0x00, 0x08, 0x40 | gate(k), 0x09, 0x00];
    regs.forEach((value, reg) => writes.push(0, reg, value, Math.round(cycle) + 10 * reg));
    writes.push(0, 24, 15, Math.round(cycle) + 80);
  });
  return buildIr(Float64Array.from(writes), { clock: "PAL", originCycle: 0, horizonCycles: Math.round(starts.at(-1)) + FRAME });
}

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
  // The second note starts at row 24: 24 calls of 16 per beat after the first.
  const groove = recovered.document.voices[0].patterns;
  const starts = [];
  for (const name of recovered.document.timeline[0].layers.v1.split(" ")) {
    const [id, times = "1"] = name.split("*");
    for (let i = 0; i < Number(times); i++) starts.push(groove[id]);
  }
  let beat = 0;
  const onsets = [];
  for (const pattern of starts) {
    for (const entry of pattern.groove) {
      const len = typeof entry === "object" ? entry.len : pattern.length;
      const name = typeof entry === "object" ? entry.note : entry;
      if (name !== "-" && name !== "~") onsets.push(beat * recovered.callsPerBeat);
      beat += len;
    }
  }
  assert.deepEqual(onsets.map((x) => Math.round(x)), [0, 24]);
  compileSidwaveBytes(parseSidwave(recovered.text), { format: "sid", loop: true });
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
  assert.deepEqual([...grid.rows], Array.from({ length: 40 }, (_, k) => Math.round(k * 1.3)));
  assert.equal(grid.droppedCalls, 0);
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

test("calls faster than the score's player calls share a row: the later state is kept and the dropped calls are reported", () => {
  // 1.25 calls per frame rounds to speed 1, so one call in five lands on the same frame as the next one.
  const ir = trace(Array.from({ length: 50 }, (_, k) => 5000 + k * 0.8 * FRAME), { note: (k) => k >> 3 });
  const grid = callGrid(ir, 0);
  assert.equal(grid.speed, 1);
  assert.equal(grid.retimed, true);
  assert.equal(grid.rowCount, Math.round(49 * 0.8) + 1);
  assert.equal(grid.droppedCalls, 50 - grid.rowCount);
  const gridded = onCallGrid(ir, 0, grid);
  assert.equal(gridded.calls.length, grid.rowCount);
  // The last row holds the state of the last IR call.
  assert.deepEqual([...gridded.calls.at(-1).sids[0].regs], [...ir.calls.at(-1).sids[0].regs]);
  const recovered = recoverScore(ir, {});
  assert.match(recovered.unsupported.find((u) => u.kind === "call_rate").detail, new RegExp(`${grid.droppedCalls} calls that share a player call`));
});
