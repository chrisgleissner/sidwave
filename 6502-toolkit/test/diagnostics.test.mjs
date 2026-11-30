import test from "#test/runner";
import assert from "#test/assert";
import { assemblyToPrgDetailed, assembleWithDiagnostics, AssemblyError } from "../src/assembler.js";
import { Cpu6502 } from "../src/cpu6502.js";

const errors = (result) => result.diagnostics.filter((d) => d.severity === "error");
const warnings = (result) => result.diagnostics.filter((d) => d.severity === "warning");

test("three independent errors give three diagnostics with file and line (T7 a)", () => {
  const source = [
    "start:",
    "  lda #1",
    "  foo #2", // unknown instruction
    "  sta $d020",
    "  lda ($10),x", // addressing mode that does not exist
    "  rts",
    "  ldx #<1,2", // syntax error
  ].join("\n");
  const result = assembleWithDiagnostics(source, { fileName: "game.asm" });
  assert.equal(result.ok, false);
  assert.equal(result.prg, undefined);
  const found = errors(result).map((d) => [d.file, d.line]);
  assert.deepEqual(found, [["game.asm", 3], ["game.asm", 5], ["game.asm", 7]]);
  assert.match(errors(result)[0].message, /Unknown instruction "FOO"/);
  assert.equal(errors(result)[0].text, "foo #2");
});

test("the throwing functions still stop at the first error", () => {
  const source = "  foo\n  bar\n";
  assert.throws(() => assemblyToPrgDetailed(source), (error) => error instanceof AssemblyError && /:1: Unknown instruction "FOO"/.test(error.message));
});

test("errors of the second pass are collected too (undefined symbols)", () => {
  const result = assembleWithDiagnostics("  jmp nowhere\n  jmp elsewhere\n  rts\n");
  assert.deepEqual(errors(result).map((d) => d.line), [1, 2]);
});

test("collection stops at the error limit", () => {
  const source = Array.from({ length: 80 }, () => "  bogus").join("\n");
  const result = assembleWithDiagnostics(source);
  assert.equal(errors(result).length, 50);
  assert.equal(result.truncated, true);
  const limited = assembleWithDiagnostics(source, { maxErrors: 3 });
  assert.equal(errors(limited).length, 3);
});

test("an unclosed .macro stops collection", () => {
  const result = assembleWithDiagnostics("  ldx #<1,2\n.macro m\n  nop\n  ldx #<1,2\n  ldx #<1,2\n");
  assert.deepEqual(errors(result).map((d) => d.line), [1, 2]);
  assert.match(errors(result)[1].message, /no matching/);
  assert.equal(result.truncated, true);
});

test("errors inside an include name the included file", () => {
  const result = assembleWithDiagnostics('  .include "lib.asm"\n  bogus\n', {
    resolveInclude: () => ({ contents: "  nop\n  oops\n", fileName: "lib.asm" }),
    fileName: "main.asm",
  });
  assert.deepEqual(errors(result).map((d) => [d.file, d.line]), [["lib.asm", 2], ["main.asm", 2]]);
});

test("a misspelt label gets the nearest defined label as suggestion (T7 c)", () => {
  const source = ["screen_clear:", "  rts", "player_x = $fb", "  jsr screen_claer", "  lda plyer_x", ""].join("\n");
  const result = assembleWithDiagnostics(source);
  const [first, second] = errors(result);
  assert.equal(first.suggestion, "screen_clear");
  assert.match(first.message, /did you mean "screen_clear"/);
  assert.equal(second.suggestion, "player_x");
  const far = assembleWithDiagnostics("alpha:\n  jmp zzzzzz\n");
  assert.equal(errors(far)[0].suggestion, undefined);
});

test("the thrown message of an undefined symbol is unchanged", () => {
  assert.throws(() => assemblyToPrgDetailed("loop:\n  jmp lopp\n"), (error) => error.message === '(input):2: Undefined symbol "lopp"\n    jmp lopp' && error.suggestions[0] === "loop");
});

test("listing: address, bytes and cycles per line", () => {
  const result = assembleWithDiagnostics(".org $2000\nstart:\n  lda #$01\n  sta $d020\n  jmp start\n.byte 1,2,3\n");
  assert.equal(result.ok, true);
  const byLine = Object.fromEntries(result.listing.map((e) => [e.line, e]));
  assert.deepEqual(byLine[2], { file: "(input)", line: 2, text: "start:", labels: ["start"], address: 0x2000, bytes: [], byteCount: 0 });
  assert.deepEqual([byLine[3].address, byLine[3].bytes, byLine[3].cycles], [0x2000, [0xa9, 0x01], 2]);
  assert.deepEqual([byLine[4].address, byLine[4].bytes, byLine[4].cycles], [0x2002, [0x8d, 0x20, 0xd0], 4]);
  assert.deepEqual([byLine[5].bytes, byLine[5].cycles], [[0x4c, 0x00, 0x20], 3]);
  assert.deepEqual([byLine[6].address, byLine[6].bytes, byLine[6].cycles], [0x2008, [1, 2, 3], undefined]);
  assert.equal(byLine[1], undefined);
});

test("listing: a branch reports base and maximum cycles", () => {
  const result = assembleWithDiagnostics(".org $2000\nl: dex\n  bne l\n");
  const branch = result.listing.find((e) => e.line === 3);
  assert.deepEqual([branch.cycles, branch.maxCycles], [2, 4]);
  const read = assembleWithDiagnostics(".org $2000\n  lda $3000,x\n  sta $3000,x\n").listing;
  assert.deepEqual(read.map((e) => [e.cycles, e.maxCycles]), [[4, 5], [5, 5]]);
});

test("listing cycle sum equals the Cpu6502 count for a fixed block (T7 b)", () => {
  const source = [
    ".org $2000",
    "entry:",
    "  lda #$00",
    "  sta $10",
    "  ldx #$05",
    "  lda $3000,x",
    "  sta $3100,x",
    "  inc $10",
    "  asl $3000",
    "  clc",
    "  adc ($40),y",
    "  bne skip", // Z is set after the LDA #0 below, so this branch is not taken
    "  ldy #$00",
    "skip:",
    "  php",
    "  pla",
    "  rts",
  ].join("\n").replace("  bne skip", "  lda #$00\n  bne skip");
  const result = assembleWithDiagnostics(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  const sum = result.listing.reduce((total, entry) => total + (entry.cycles ?? 0), 0);
  const mem = new Uint8Array(0x10000);
  mem.set(result.prg.subarray(2), 0x2000);
  mem[0x40] = 0x00;
  mem[0x41] = 0x30;
  const cpu = new Cpu6502(mem);
  const counted = cpu.call(0x2000, { y: 0 });
  assert.equal(counted, sum);
  assert.equal(sum > 40, true);
});

test("warning: a branch that crosses a page", () => {
  const source = ".org $20f0\n  nop\n  beq far\n  .res 20\nfar:\n  rts\n";
  const result = assembleWithDiagnostics(source);
  assert.equal(result.ok, true);
  assert.equal(warnings(result).length, 1);
  assert.equal(warnings(result)[0].line, 3);
  assert.match(warnings(result)[0].message, /crosses a page/);
  assert.equal(warnings(assembleWithDiagnostics(".org $2000\nl: dex\n  bne l\n")).length, 0);
});

test("warning: a zero-page operand assembled as absolute", () => {
  const forward = assembleWithDiagnostics(".org $2000\n  lda counter\n  rts\ncounter = $fb\n");
  assert.equal(forward.ok, true);
  assert.equal(warnings(forward).length, 1);
  assert.equal(warnings(forward)[0].line, 2);
  assert.match(warnings(forward)[0].message, /zero page but is assembled as absolute/);
  assert.equal(warnings(assembleWithDiagnostics("counter = $fb\n  lda counter\n  rts\n")).length, 0);
  // JMP has no zero-page form, so $0010 is not worth a warning.
  assert.equal(warnings(assembleWithDiagnostics("  jmp $0010\n")).length, 0);
});

test("a valid source gives the same bytes as the throwing function", () => {
  const source = ".org $c000\nmain:\n  lda #$00\n  sta $d020\n  jmp main\n";
  const result = assembleWithDiagnostics(source);
  assert.deepEqual([...result.prg], [...assemblyToPrgDetailed(source).prg]);
  assert.equal(result.entryAddress, 0xc000);
  assert.equal(result.symbols.get("main"), 0xc000);
});

test("a failed statement keeps its size, so later labels and branches stay correct", () => {
  const result = assembleWithDiagnostics("* = $c000\n  lda nope\nnext: nop\n  bne next\n");
  assert.deepEqual(errors(result).map((d) => d.line), [2]);
  assert.deepEqual(result.diagnostics.filter((d) => /changed value/.test(d.message)), []);
});

test("a failed .if expression skips both branches and its .endif pairs up", () => {
  const result = assembleWithDiagnostics("  .if nope\n  nop\n  .else\n  inx\n  .endif\n  rts\n");
  assert.deepEqual(errors(result).map((d) => d.line), [1]);
  const nested = assembleWithDiagnostics("  .if 1\n  .if nope\n  nop\n  .else\n  inx\n  .endif\n  .else\n  iny\n  .endif\n");
  assert.deepEqual(errors(nested).map((d) => d.line), [2]);
});

test("a failed block opener skips the body and the closer", () => {
  const dup = assembleWithDiagnostics(".macro m\n  nop\n.endmacro\n.macro m\n  nop\n  inx\n.endmacro\n  rts\n");
  assert.deepEqual(errors(dup).map((d) => d.line), [4]);
  const repeat = assembleWithDiagnostics(".repeat nope\n  nop\n.endrepeat\n  rts\n");
  assert.deepEqual(errors(repeat).map((d) => d.line), [1]);
  const tass = assembleWithDiagnostics("m .macro\n  nop\n.endmacro\nm .macro\n  nop\n  inx\n.endmacro\n  rts\n");
  assert.deepEqual(errors(tass).map((d) => d.line), [4]);
});
