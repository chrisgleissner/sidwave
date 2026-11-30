import test from "#test/runner";
import assert from "#test/assert";
import { assemblyToPrgDetailed, assembleWithDiagnostics, AssemblyError } from "../src/assembler.js";

const ranges = { code: { start: 0x0900, end: 0x090f }, data: { start: 0x1000, end: 0x1003 } };

const SOURCE = [
  ".segment code",
  "start: lda #1",
  "  sta $d020",
  "  rts",
  ".segment data",
  "table: .byte 1, 2",
  ".segment code",
  "  nop",
  ".segment data",
  "  .byte 3",
].join("\n");

test("segments start at their mapped ranges and continue where they stopped", () => {
  const result = assemblyToPrgDetailed(SOURCE, { segments: ranges });
  assert.equal(result.symbols.get("start"), 0x0900);
  assert.equal(result.symbols.get("table"), 0x1000);
  // code: lda #1 (2) + sta $d020 (3) + rts (1) + nop (1) = 7 bytes
  assert.deepEqual(result.segments, [
    { name: "code", start: 0x0900, end: 0x0906, used: 7, range: ranges.code, free: 9 },
    { name: "data", start: 0x1000, end: 0x1002, used: 3, range: ranges.data, free: 1 },
  ]);
  assert.deepEqual([...result.prg.subarray(0, 2)], [0x00, 0x09]);
  assert.equal(result.prg[2 + 6], 0xea);
  assert.deepEqual([...result.prg.subarray(2 + 0x700, 2 + 0x703)], [1, 2, 3]);
});

test("overflow is reported with the segment name, range and addresses", () => {
  const source = ".segment data\n  .byte 1, 2, 3, 4\n  .byte 5\n";
  assert.throws(
    () => assemblyToPrgDetailed(source, { segments: ranges }),
    (error) => error instanceof AssemblyError &&
      error.detail === 'segment "data" overflows its range $1000-$1003: 1 byte at $1004 does not fit',
  );
  const fill = assemblyToPrgDetailed(".segment data\n  .byte 1, 2, 3, 4\n", { segments: ranges });
  assert.equal(fill.segments[0].free, 0);
});

test("a .res and a .fill that leave the range overflow too", () => {
  assert.throws(
    () => assemblyToPrgDetailed(".segment data\n  .res 5\n", { segments: ranges }),
    /segment "data" overflows its range \$1000-\$1003: 5 bytes at \$1000-\$1004 do not fit/,
  );
  // .fill writes byte by byte, so it fails at the first byte outside the range.
  assert.throws(
    () => assemblyToPrgDetailed(".segment data\n  .fill 5, 0\n", { segments: ranges }),
    /segment "data" overflows its range \$1000-\$1003: 1 byte at \$1004 does not fit/,
  );
  const reserved = assemblyToPrgDetailed(".segment data\n  .res 4\n", { segments: ranges });
  assert.equal(reserved.segments[0].used, 4);
});

test("an .org out of the range inside a segment overflows on the next byte", () => {
  assert.throws(
    () => assemblyToPrgDetailed(".segment code\n* = $2000\n  nop\n", { segments: ranges }),
    /segment "code" overflows its range \$0900-\$090f: 1 byte at \$2000 does not fit/i,
  );
});

test("an unknown segment name is an error when a map is given", () => {
  assert.throws(
    () => assemblyToPrgDetailed(".segment other\n nop\n", { segments: ranges }),
    /unknown segment "other"; the segments option defines "code", "data"/,
  );
});

test("a bad or overlapping map is an error that names the segments", () => {
  assert.throws(
    () => assemblyToPrgDetailed("nop", { segments: { a: { start: 0x1000, end: 0x1fff }, b: { start: 0x1800, end: 0x2000 } } }),
    /segments "a" and "b" overlap at \$1800-\$1fff/i,
  );
  assert.throws(() => assemblyToPrgDetailed("nop", { segments: { a: { start: 5, end: 4 } } }), /segment "a" has an invalid range/);
  const diagnostics = assembleWithDiagnostics("nop", { segments: { a: { start: 0, end: 0x10000 } } });
  assert.equal(diagnostics.ok, false);
  assert.match(diagnostics.diagnostics[0].message, /invalid range/);
});

test("without a map, segments group output and have no limit", () => {
  const result = assemblyToPrgDetailed("* = $c000\n.segment a\n  .byte 1\n.segment b\n* = $c100\n  .byte 2\n.segment a\n  .byte 3\n");
  assert.deepEqual(result.segments, [
    { name: "a", start: 0xc000, end: 0xc001, used: 2 },
    { name: "b", start: 0xc100, end: 0xc100, used: 1 },
  ]);
});

test("a quoted name, an empty segment and the BASIC stub rule", () => {
  const result = assemblyToPrgDetailed('.segment "code"\n  nop\n.segment later\n', { segments: { code: { start: 0x0801, end: 0x0900 }, later: { start: 0x2000, end: 0x20ff } } });
  assert.deepEqual(result.segments[1], { name: "later", start: 0x2000, end: 0x1fff, used: 0, range: { start: 0x2000, end: 0x20ff }, free: 256 });
  // A segment at $0801 places its own code: no automatic SYS stub in front of it.
  assert.deepEqual([...result.prg], [0x01, 0x08, 0xea]);
  assert.throws(() => assemblyToPrgDetailed(".segment\n"), /\.segment expects a segment name/);
  assert.throws(() => assemblyToPrgDetailed(".segment a b\n"), /\(input\):1:/);
});

test("sources without .segment assemble to the same bytes and an empty segment list", () => {
  const sources = [
    "* = $c000\nstart: lda #$01\n  sta $d020\n  jmp start\n",
    "  lda #1\n  rts\n",
    "* = $2000\n.byte 1,2,3\n* = $2010\n.text \"hi\"\n.res 4\n",
  ];
  for (const source of sources) {
    const plain = assemblyToPrgDetailed(source);
    const mapped = assemblyToPrgDetailed(source, { segments: ranges });
    assert.deepEqual([...mapped.prg], [...plain.prg]);
    assert.deepEqual(plain.segments, []);
    assert.deepEqual(assembleWithDiagnostics(source).segments, []);
  }
});

test("a segmented source assembles to the bytes of the same layout with origins", () => {
  const withOrigins = "* = $0900\nstart: lda #1\n  sta $d020\n  rts\n  nop\n* = $1000\ntable: .byte 1, 2, 3\n";
  const reference = assemblyToPrgDetailed(withOrigins);
  const segmented = assemblyToPrgDetailed(SOURCE, { segments: ranges });
  assert.deepEqual([...segmented.prg], [...reference.prg]);
});

test("assembleWithDiagnostics reports an overflow as a diagnostic and still lists the segments", () => {
  const result = assembleWithDiagnostics(".segment data\n  .byte 1, 2, 3, 4\n  .byte 5\n  .byte 6\n", { segments: ranges, fileName: "g.asm" });
  assert.equal(result.ok, false);
  const errors = result.diagnostics.filter((d) => d.severity === "error");
  assert.deepEqual(errors.map((d) => [d.file, d.line]), [["g.asm", 3], ["g.asm", 4]]);
  assert.match(errors[0].message, /^segment "data" overflows its range \$1000-\$1003: 1 byte at \$1004 does not fit$/);
  assert.equal(result.segments[0].name, "data");
  assert.equal(result.segments[0].used, 4);
});

test("the listing names the segment of each line", () => {
  const result = assembleWithDiagnostics(SOURCE, { segments: ranges });
  assert.equal(result.ok, true);
  assert.deepEqual(result.segments.map((s) => s.name), ["code", "data"]);
  const byText = (text) => result.listing.find((entry) => entry.text === text);
  assert.equal(byText("start: lda #1").segment, "code");
  assert.equal(byText("start: lda #1").address, 0x0900);
  assert.equal(byText("table: .byte 1, 2").segment, "data");
  assert.equal(byText("nop").segment, "code");
  assert.equal(byText("nop").address, 0x0906);
  assert.equal(byText(".byte 3").address, 0x1002);
  // Same bytes as the throwing function.
  assert.deepEqual([...result.prg], [...assemblyToPrgDetailed(SOURCE, { segments: ranges }).prg]);
  // Lines before any .segment carry none.
  const plain = assembleWithDiagnostics("* = $c000\n  nop\n");
  assert.equal(plain.listing[0].segment, undefined);
});

test(".segment works inside a macro", () => {
  const source = [".macro put value", ".segment data", " .byte value", ".endmacro", ".segment code", " nop", " put 7", " nop"].join("\n");
  const result = assemblyToPrgDetailed(source, { segments: ranges });
  // After the macro the output continues in segment data (the macro selected it), not in code.
  assert.deepEqual(result.segments.map((s) => [s.name, s.used]), [["code", 1], ["data", 2]]);
});
