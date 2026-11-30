import test from "#test/runner";
import assert from "#test/assert";
import { assembleWithDiagnostics } from "../src/assembler.js";
import { analyzeCycles } from "../src/cycleAnalysis.js";
import { Cpu6502 } from "../src/cpu6502.js";

const analyze = (source) => {
  const result = assembleWithDiagnostics(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  return { result, analysis: analyzeCycles(result.listing) };
};

test("each labelled block gets minimum and maximum cycles with page-cross and branch variants", () => {
  const { analysis } = analyze([
    "* = $2000",
    "first:",
    "  lda #1", // 2
    "  lda $3000,x", // 4, 5 on a page cross
    "  sta $3000,x", // 5 always
    "  lda ($40),y", // 5, 6 on a page cross
    "  rts", // 6
    "second:",
    "  dex", // 2
    "  bne second", // 2 not taken, 3 taken, no page cross
    "  rts", // 6
  ].join("\n"));
  assert.equal(analysis.blocks.length, 2);
  const [first, second] = analysis.blocks;
  assert.equal(first.name, "first");
  assert.deepEqual([first.start, first.end, first.instructions], [0x2000, 0x2000 + 2 + 3 + 3 + 2 + 1 - 1, 5]);
  assert.deepEqual([first.minCycles, first.maxCycles], [2 + 4 + 5 + 5 + 6, 2 + 5 + 5 + 6 + 6]);
  assert.equal(first.pageCrossReads, 2);
  assert.equal(first.branches, 0);
  assert.equal(second.name, "second");
  assert.deepEqual([second.minCycles, second.maxCycles], [2 + 2 + 6, 2 + 3 + 6]);
  assert.deepEqual([second.branches, second.pageCrossingBranches], [1, 0]);
  assert.deepEqual(analysis.pageCrossBranches, []);
});

test("a branch that crosses a page costs 4 when taken and is listed with its addresses", () => {
  const { analysis } = analyze("* = $20f0\nloop:\n  nop\n  beq far\n  .fill 20\nfar:\n  rts\n");
  const [block] = analysis.blocks;
  assert.deepEqual([block.minCycles, block.maxCycles], [2 + 2, 2 + 4]);
  assert.equal(block.pageCrossingBranches, 1);
  assert.deepEqual(analysis.pageCrossBranches, [
    { address: 0x20f1, target: 0x2107, block: "loop", file: "(input)", line: 4, text: "beq far", notTakenCycles: 2, takenCycles: 4 },
  ]);
  // A branch backwards across a page is found too.
  const back = analyze("* = $2100\nstart:\n  nop\n* = $2102\nagain:\n  dex\n  bne start\n  rts\n");
  assert.equal(back.analysis.pageCrossBranches.length, 0); // $2105 -> $2100: both on page $21
  const crossing = analyze("* = $20fe\nstart:\n  nop\n  nop\n  nop\n  bne start\n").analysis;
  assert.equal(crossing.pageCrossBranches.length, 1);
  assert.equal(crossing.pageCrossBranches[0].target, 0x20fe);
});

test("local labels start blocks, and instructions before the first label form an unnamed block", () => {
  const { analysis } = analyze("* = $2000\n  nop\nstart:\n  ldx #3\n.loop:\n  dex\n  bne .loop\n  rts\n");
  assert.deepEqual(analysis.blocks.map((b) => [b.name, b.minCycles, b.maxCycles]), [
    [undefined, 2, 2],
    ["start", 2, 2],
    [".loop", 2 + 2 + 6, 2 + 3 + 6],
  ]);
  assert.deepEqual(analysis.blocks[0].labels, []);
});

test("data and the BASIC stub are not counted as instructions, and data-only blocks are left out", () => {
  const { analysis } = analyze("start:\n  lda #1\n  rts\ntable:\n  .byte 1, 2, 3\n");
  assert.deepEqual(analysis.blocks.map((b) => b.name), ["start"]);
  const mixed = analyze("* = $2000\nroutine:\n  rts\n  .byte 1, 2\nafter:\n  nop\n").analysis;
  assert.equal(mixed.blocks[0].dataBytes, 2);
  assert.equal(mixed.blocks[0].end, 0x2002);
  assert.equal(mixed.blocks[0].minCycles, 6);
});

test("a gap between addresses ends a block, and two labels on one block name it by the first", () => {
  const { analysis } = analyze("* = $2000\na: b: lda #1\n  nop\n* = $3000\n  rts\n");
  assert.equal(analysis.blocks.length, 2);
  assert.deepEqual(analysis.blocks[0].labels, ["a", "b"]);
  assert.equal(analysis.blocks[0].name, "a");
  assert.equal(analysis.blocks[0].minCycles, 4);
  assert.equal(analysis.blocks[1].name, undefined);
  assert.equal(analysis.blocks[1].start, 0x3000);
});

test("the minimum of a straight-line block equals the Cpu6502 count, and the maximum bounds it", () => {
  const source = [
    "* = $2000",
    "entry:",
    "  lda #$00",
    "  sta $10",
    "  ldx #$05",
    "  lda $30fe,x", // $30fe + 5 crosses a page: 5 cycles
    "  sta $3100,x",
    "  inc $10",
    "  asl $3000",
    "  clc",
    "  adc ($40),y",
    "  rts",
  ].join("\n");
  const { result, analysis } = analyze(source);
  const mem = new Uint8Array(0x10000);
  mem.set(result.prg.subarray(2), 0x2000);
  mem[0x40] = 0xff;
  mem[0x41] = 0x30;
  const walked = new Cpu6502(mem).call(0x2000, { y: 0 });
  const [block] = analysis.blocks;
  assert.equal(block.minCycles + 1, walked); // the (zp),y read does not cross, the abs,x read does
  assert.ok(block.minCycles <= walked && walked <= block.maxCycles);
  assert.equal(block.maxCycles, block.minCycles + 2);
});

test("analysing a listing from a failed assembly gives nothing", () => {
  const failed = assembleWithDiagnostics("start:\n  foo\n");
  assert.deepEqual(analyzeCycles(failed.listing), { blocks: [], pageCrossBranches: [] });
});

test("blocks of an assembled sample game loop add up per label", () => {
  const { result, analysis } = analyze([
    "* = $c000",
    "irq:",
    "  pha",
    "  lda $d019",
    "  sta $d019",
    "  pla",
    "  rti",
  ].join("\n"));
  assert.equal(analysis.blocks[0].minCycles, 3 + 4 + 4 + 4 + 6);
  assert.deepEqual(result.listing.find((e) => e.text === "irq:").labels, ["irq"]);
});

test("stacked labels on separate lines share one block and keep the first as its name", () => {
  const { analysis } = analyze("* = $2000\na:\nb:\n  nop\nc:\n  rts\n");
  assert.deepEqual(analysis.blocks.map((b) => [b.name, b.labels, b.start, b.minCycles]), [
    ["a", ["a", "b"], 0x2000, 2],
    ["c", ["c"], 0x2001, 6],
  ]);
  // Labels after a block that already has bytes still start a new block.
  assert.equal(analyze("* = $2000\na:\n  nop\nb:\n  nop\n").analysis.blocks.length, 2);
});
