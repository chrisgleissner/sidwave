# API reference

All functions are synchronous. Apart from the CPU emulator, they are pure: they take values and return values, and they never read files, use the network or keep state between calls. The `Cpu6502` object keeps the state of one emulated CPU. The package has no dependencies.
The signatures below are TypeScript. The package ships its own type declarations.

The package root exports everything. The subpaths `6502-toolkit/assembler`, `6502-toolkit/disassembler`, `6502-toolkit/opcodeInventory`, `6502-toolkit/cpu6502`, `6502-toolkit/cycleAnalysis`, `6502-toolkit/petscii` and `6502-toolkit/ioRange` export one module each.

Contents: [assembler](#assembler), [disassembler](#disassembler), [opcode inventory](#opcode-inventory), [CPU emulator](#cpu-emulator), [cycle analysis](#cycle-analysis), [PETSCII](#petscii), [I/O range](#io-range).

## Assembler

### assemblyToPrg

```ts
function assemblyToPrg(source: string, options?: AssembleOptions): Uint8Array
```

Assembles `source` and returns the PRG file: two load-address bytes, low byte first, followed by the program bytes. Throws [AssemblyError](#assemblyerror) when the source is wrong.
The language is described in [syntax.md](syntax.md), the PRG rules in [commodore.md](commodore.md).

```js
import { assemblyToPrg } from "6502-toolkit";

const prg = assemblyToPrg("* = $c000\n  lda #$01\n  sta $d020\n  rts\n");
console.log(Buffer.from(prg).toString("hex"));
console.log(prg.length);
```

```output
00c0a9018d20d060
8
```

The result is a `Uint8Array`. The package does not use `Buffer` and runs in browsers without polyfills. In Node.js, `Buffer.from(prg)` gives a `Buffer` if you need its methods.

### assemblyToPrgDetailed

```ts
function assemblyToPrgDetailed(source: string, options?: AssembleOptions): AssemblyResult
```

Same as `assemblyToPrg`, and also returns the entry address, the symbols and the warnings.

```js
import { assemblyToPrgDetailed } from "6502-toolkit";

const result = assemblyToPrgDetailed("* = $c000\nstart: ldx #8\n.loop: dex\n  bne .loop\n  rts\nbuffer: .res 2\n");
console.log(Buffer.from(result.prg).toString("hex"));
console.log(result.entryAddress.toString(16));
console.log(JSON.stringify([...result.symbols]));
console.log(result.warnings.length);
```

```output
00c0a208cad0fd600000
c000
[["start",49152],["buffer",49158]]
0
```

### AssembleOptions

```ts
interface AssembleOptions {
  loadAddress?: number;
  fileName?: string;
  resolveInclude?: (requestedPath: string, fromFile: string) => string | { contents: string; fileName?: string };
  resolveIncbin?: (requestedPath: string, fromFile: string) => Uint8Array;
  segments?: Readonly<Record<string, { readonly start: number; readonly end: number }>>;
}
```

| Option | Default | Meaning |
| --- | --- | --- |
| `loadAddress` | `0x0801` | Address of code and data that appear before the first `* =` or `.org`. An integer in 0..65535, otherwise `assemblyToPrg` throws an `AssemblyError`. If it is $0801 and an instruction is assembled there before any origin, the assembler adds a BASIC `10 SYS` stub in front of the code. |
| `fileName` | `"(input)"` | File name shown in error messages and passed to the resolvers as `fromFile`. |
| `resolveInclude` | none | Called for `.include "path"` with the path and the name of the including file. Returns the source text, or an object with the text and a file name for messages. Without it, `.include` is an error. |
| `resolveIncbin` | none | Called for `.incbin "path"` and `!binary "path"` with the path and the name of the including file. Returns at most 65536 bytes. Called once per path. Without it, `.incbin` is an error. |
| `segments` | none | Address ranges of the named segments of `.segment name`, as `{ name: { start, end } }`, both ends inclusive. With it, every `.segment` name must be a key, and a byte or `.res` space outside the range of the current segment is an error that names the segment. Ranges must not overlap, otherwise an `AssemblyError` names both segments and the overlap. Without it, `.segment` groups output and reports it without a limit. See [Segments](syntax.md#segments). |

The stub rule in detail: the stub is added only when an instruction is assembled at the load address before any origin. Data-only source, or data at $0801 followed by code at an explicit origin, gets no stub. A source that sets its own origin, even `* = $0801`, gets no stub. See [commodore.md](commodore.md#basic-sys-stub).

The assembler does not touch the file system. The caller decides what a path means:

```js
import { assemblyToPrg } from "6502-toolkit";

const files = new Map([["border.asm", "border = $d020\n"]]);
const prg = assemblyToPrg('.include "border.asm"\n* = $c000\n  inc border\n', {
  resolveInclude: (path, fromFile) => files.get(path),
});
console.log(Buffer.from(prg).toString("hex"));
```

```output
00c0ee20d0
```

### AssemblyResult

```ts
interface AssemblyResult {
  readonly prg: Uint8Array;
  readonly entryAddress: number;
  readonly symbols: ReadonlyMap<string, number>;
  readonly warnings: readonly string[];
  readonly segments: readonly SegmentReport[];
}
```

| Field | Meaning |
| --- | --- |
| `prg` | The PRG file. Empty (0 bytes, not even a load address) when the source emits no bytes. |
| `entryAddress` | The address to start with `SYS`: the target of a leading BASIC `SYS` line at $0801 (the automatic stub or one the source contains), otherwise the first instruction, otherwise the load address. |
| `symbols` | Global labels and constants with their final values. Local labels (`.name`) are not included. |
| `warnings` | Things that are legal but probably not intended: a name in column 0 that is taken as a label and that nothing refers to, lower-case letters in `.text`, a `!binary` that is padded with zeros, a zero-filled gap or trailing `.res` of 1024 bytes or more, an empty image. |
| `segments` | One [`SegmentReport`](#segmentreport) for each segment selected with `.segment`, in order of first use. Empty when the source has no `.segment`. |

### SegmentReport

```ts
interface SegmentReport {
  readonly name: string;
  readonly start: number;
  readonly end: number;
  readonly used: number;
  readonly range?: { readonly start: number; readonly end: number };
  readonly free?: number;
}
```

`start` and `end` are the lowest and highest address (inclusive) that the segment occupies with bytes or `.res` space. An empty segment has `start` at the beginning of its range (or at the program counter where it was selected) and `end` equal to `start - 1`. `used` is the number of bytes written or reserved. It is smaller than `end - start + 1` when an `.org` leaves a gap inside the segment. `range` and `free` (the unused bytes of the range) are present when the `segments` option maps the name.

### AssemblyError

```ts
class AssemblyError extends Error {
  readonly location: { file: string; line: number; text: string; context?: string };
}
```

Thrown for every error in the source, in an include, in a macro expansion or in the options. `message` is `<file>:<line>: <text>` followed by a new line, four spaces and the trimmed source line. For code produced by a macro or repeat, the first part is `<file>:<line> (in macro name):` or `(in repeat):`.
`location.file` is the file of the line that is wrong: the root file name, or the name an include resolver gave. `location.line` counts from 1. It is 0 for an invalid `loadAddress`. `location.text` is the source line.

```js
import { assemblyToPrg, AssemblyError } from "6502-toolkit";

try {
  assemblyToPrg("  nop\n  lda #300\n", { fileName: "main.asm" });
} catch (error) {
  console.log(error instanceof AssemblyError);
  console.log(JSON.stringify(error.location));
  console.log(error.message);
}
```

```output
true
{"file":"main.asm","line":2,"text":"  lda #300"}
main.asm:2: Immediate operand 300 of LDA is outside -128..255 and would be truncated to one byte
    lda #300
```

### assembleWithDiagnostics

```ts
function assembleWithDiagnostics(source: string, options?: AssembleWithDiagnosticsOptions): DiagnosticsResult;
```

Assembles like `assemblyToPrgDetailed`, but does not throw an `AssemblyError`. It records the error of each statement, skips that statement and continues, so one call reports every independent error. `assemblyToPrg` and `assemblyToPrgDetailed` are unchanged and still throw at the first error.

Collection stops after `maxErrors` errors (default 50) and at an error that makes later lines meaningless: a `.macro` or `.repeat` without its end, runaway macro or repeat expansion, and nesting that is too deep. `truncated` is then `true`. A statement that fails produces no bytes, so addresses after it are not those of a working program, and a later error can be a consequence of an earlier one. A label on a failed line stays defined.

An undefined symbol gets a `suggestion`: the defined name nearest by edit distance (case-insensitive, at most one edit per three characters, at least one). Two warnings are reported that the throwing functions do not give: a zero-page operand assembled as absolute (the symbol was defined after its first use, so the instruction was sized with three bytes), and a relative branch to another page (a taken branch costs one cycle more than inside a page). A branch that is not taken still costs 2 cycles.

For the source `start:`, `jsr strat`, `lda #1,2`, `result.ok` is `false`. Line 2 gives an undefined-symbol error with `suggestion` `"start"`, and line 3 gives a syntax error.

### AssembleWithDiagnosticsOptions

`AssembleOptions` plus `maxErrors?: number` (default 50).

### DiagnosticsResult

```ts
interface DiagnosticsResult {
  readonly ok: boolean;
  readonly prg?: Uint8Array;
  readonly entryAddress?: number;
  readonly symbols?: ReadonlyMap<string, number>;
  readonly diagnostics: readonly AssemblyDiagnostic[];
  readonly listing: readonly ListingEntry[];
  readonly segments: readonly SegmentReport[];
  readonly truncated: boolean;
}
```

`ok` is `true` when there is no error. `prg`, `entryAddress` and `symbols` are present only then, as in `AssemblyResult`. `diagnostics` holds errors and warnings in source order (files in order of first appearance, then by line). `listing` is empty when there are errors. `segments` is filled whenever assembly ran to the end, also when a segment overflow is among the errors, so a caller can show how full each segment is.

### AssemblyDiagnostic

```ts
interface AssemblyDiagnostic {
  readonly severity: "error" | "warning";
  readonly message: string;
  readonly file: string;
  readonly line: number;
  readonly text: string;
  readonly context?: string;
  readonly suggestion?: string;
}
```

`line` is 1-based (0 when no line applies). `text` is the source line. `context` names a macro or repeat expansion. `suggestion` is the nearest defined name for an undefined symbol.

### ListingEntry

```ts
interface ListingEntry {
  readonly file: string;
  readonly line: number;
  readonly text: string;
  readonly context?: string;
  readonly segment?: string;
  readonly labels?: readonly string[];
  readonly address: number;
  readonly bytes: readonly number[];
  readonly byteCount: number;
  readonly cycles?: number;
  readonly maxCycles?: number;
}
```

One entry for each source line that defines a label or produces bytes, plus one for the automatic BASIC `SYS` stub (`line` 0). `address` is the program counter at the line. `segment` is the segment selected by `.segment` when the line starts. `labels` lists the labels defined on the line as written (a local label keeps its leading dot); [`analyzeCycles`](#analyzecycles) uses it to find the blocks. `bytes` holds at most the first `LISTING_MAX_BYTES` (8) bytes and `byteCount` the full count. For an instruction, `cycles` is the count with no page crossing and no branch taken (the table of `OPCODE_CYCLES`), and `maxCycles` the most it can take. The `cycles` of a straight-line block add up to the count `Cpu6502` reports for it.

### LISTING_MAX_BYTES

The number of bytes a `ListingEntry` carries (8).

### prgEntryAddress

```ts
function prgEntryAddress(prg: Uint8Array): number
```

Returns the address to start a PRG with `SYS`. If the PRG loads at $0801 and starts with a BASIC line `SYS <number>` (spaces and an opening parenthesis after the token are skipped), the number is returned. Otherwise the load address is returned.
The function works on any PRG, not only on one from this assembler. An empty array gives 0.

```js
import { assemblyToPrg, prgEntryAddress } from "6502-toolkit";

console.log(prgEntryAddress(assemblyToPrg("  rts")));
console.log(prgEntryAddress(assemblyToPrg("* = $c000\n  rts")));
console.log(prgEntryAddress(Uint8Array.of(0x01, 0x08, 0x0b, 0x08, 0x0a, 0x00, 0x9e, 0x34, 0x30, 0x39, 0x36, 0x00, 0x00, 0x00)));
```

```output
2062
49152
4096
```

## Disassembler

### disassemble

```ts
function disassemble(
  bytes: Uint8Array,
  baseAddress: number,
  countOrOptions?: number | DisassembleOptions,
  symbols?: ReadonlyMap<number, string>,
): DisassemblyLine[]
```

Decodes `bytes` as 6502 machine code that starts at `baseAddress`. The result has one entry per instruction. Decoding stops after `count` instructions or at the end of `bytes`.
The third argument is either a number (the instruction count) or an options object. The fourth argument is the symbol map for the number form.

- Every one of the 256 opcode bytes is decoded. Undocumented opcodes have their canonical mnemonic and `undocumented: true`.
- Operands are always assemblable text. Branch targets are absolute addresses. A symbol for an operand address is reported in `operandLabel`, not in the operand text.
- If `bytes` ends inside an instruction, the remaining bytes are returned as one `.byte` line instead of an instruction with a made-up operand.
- Addresses wrap at $FFFF.

```js
import { disassemble } from "6502-toolkit";

const lines = disassemble(Uint8Array.of(0xa9, 0x01, 0x8d, 0x20, 0xd0, 0xd0, 0xfb, 0x4b, 0x7f), 0xc000);
for (const line of lines) {
  console.log(line.address.toString(16), line.mnemonic, line.operand, line.undocumented);
}
```

```output
c000 LDA #$01 false
c002 STA $D020 false
c005 BNE $C002 false
c007 ALR #$7F true
```

### DisassembleOptions

```ts
interface DisassembleOptions {
  readonly count?: number;
  readonly symbols?: ReadonlyMap<number, string>;
  readonly allowUndocumented?: boolean;
}
```

| Option | Default | Meaning |
| --- | --- | --- |
| `count` | all | Maximum number of instructions. |
| `symbols` | none | Address to name. A name for the address of an instruction is the `label` of that line. A name for a branch target or an absolute operand is the `operandLabel`. |
| `allowUndocumented` | `true` | When `false`, every undocumented opcode becomes a one-byte line with mnemonic `???` and operand `$xx`. |

### DisassemblyLine

```ts
interface DisassemblyLine {
  readonly address: number;
  readonly bytes: readonly number[];
  readonly label: string | undefined;
  readonly mnemonic: string;
  readonly operand: string;
  readonly operandLabel?: string;
  readonly undocumented: boolean;
}
```

### formatDisassembly

```ts
function formatDisassembly(lines: DisassemblyLine[]): string
```

Renders lines as text: a `label:` line for each label, then address, bytes, mnemonic and operand. Undocumented mnemonics get a `*`, and an operand label is added as a comment.

```js
import { disassemble, formatDisassembly } from "6502-toolkit";

const symbols = new Map([[0xc000, "start"], [0xd020, "border"]]);
const lines = disassemble(Uint8Array.of(0xa9, 0x00, 0x8d, 0x20, 0xd0, 0x4b, 0x7f, 0x60), 0xc000, { symbols });
console.log(formatDisassembly(lines));
```

```output
start:
  $C000  A9 00     LDA #$00
  $C002  8D 20 D0  STA $D020  ; border
  $C005  4B 7F     ALR* #$7F
  $C007  60        RTS
```

### isUndocumentedOpcode

```ts
function isUndocumentedOpcode(opcode: number): boolean
```

True for the 105 undocumented opcode bytes. Only the low 8 bits of `opcode` are used.

### opcodeMetadata

```ts
function opcodeMetadata(opcode: number): { mnemonic: string; undocumented: boolean; size: number }
```

Mnemonic, status and instruction length in bytes (1 to 3) of an opcode byte.

```js
import { isUndocumentedOpcode, opcodeMetadata } from "6502-toolkit";

console.log(JSON.stringify(opcodeMetadata(0xa9)));
console.log(JSON.stringify(opcodeMetadata(0x4b)));
console.log(isUndocumentedOpcode(0xea), isUndocumentedOpcode(0xfa));
```

```output
{"mnemonic":"LDA","undocumented":false,"size":2}
{"mnemonic":"ALR","undocumented":true,"size":2}
false true
```

## Opcode inventory

The table that the assembler and the disassembler share. [opcodes.md](opcodes.md) lists all entries.

### OPCODE_INVENTORY

```ts
const OPCODE_INVENTORY: readonly OpcodeInventoryEntry[]
```

256 entries in opcode order; the entry at index `n` describes opcode byte `n`. The array is frozen.

```js
import { OPCODE_INVENTORY } from "6502-toolkit";

console.log(OPCODE_INVENTORY.length);
console.log(JSON.stringify(OPCODE_INVENTORY[0xa9]));
console.log(JSON.stringify(OPCODE_INVENTORY[0x02]));
```

```output
256
{"opcode":169,"mnemonic":"LDA","mode":"immediate","illegal":false}
{"opcode":2,"mnemonic":"JAM","mode":"implied","illegal":true}
```

### OPCODES_BY_BYTE

```ts
const OPCODES_BY_BYTE: readonly OpcodeInventoryEntry[]
```

The same array as `OPCODE_INVENTORY`, under a name that says how it is indexed.

### OpcodeInventoryEntry

```ts
interface OpcodeInventoryEntry {
  readonly opcode: number;
  readonly mnemonic: string;
  readonly mode: OpcodeAddressingMode;
  readonly illegal: boolean;
}
```

`illegal` is true for undocumented opcodes.

### OpcodeAddressingMode

```ts
const OpcodeAddressingMode: {
  Imp: "implied"; Acc: "accumulator"; Imm: "immediate"; Zp: "zeroPage"; ZpX: "zeroPageX"; ZpY: "zeroPageY";
  ZpS: "zeroPageS"; Rel: "relative"; Abs: "absolute"; AbsX: "absoluteX"; AbsY: "absoluteY";
  Ind: "indirect"; IndX: "indirectX"; IndY: "indirectY";
}
type OpcodeAddressingMode = "implied" | "accumulator" | "immediate" | ... // the values above
```

`zeroPageS` (stack relative) is part of the type but no NMOS opcode uses it.

### opcodeSize

```ts
function opcodeSize(mode: OpcodeAddressingMode): number
```

Instruction length in bytes for an addressing mode: 1 for implied and accumulator, 2 for immediate, zero page, relative and the two indirect-indexed modes, 3 for absolute and indirect.

```js
import { OpcodeAddressingMode, opcodeSize } from "6502-toolkit";

console.log(opcodeSize(OpcodeAddressingMode.Imp), opcodeSize(OpcodeAddressingMode.Zp), opcodeSize(OpcodeAddressingMode.Ind));
```

```output
1 2 3
```

### OPCODE_CYCLES

```ts
const OPCODE_CYCLES: readonly OpcodeCycleEntry[]
```

Timing of all 256 opcodes, indexed by opcode byte, for an NMOS 6502/6510. The CPU emulator uses this table.

```js
import { OPCODE_CYCLES } from "6502-toolkit";

const { base, pageCross } = OPCODE_CYCLES[0xbd]; // LDA absolute,X
console.log(base, pageCross);
```

```output
4 true
```

### OpcodeCycleEntry

```ts
interface OpcodeCycleEntry {
  readonly base: number;
  readonly pageCross: boolean;
  readonly branch: boolean;
}
```

`base` is the cycle count with no page crossing and no branch taken. `pageCross` is true when an index that carries into the high byte adds one cycle: reads with absolute,X, absolute,Y and (indirect),Y addressing. Stores and read-modify-write instructions always take their longest time. `branch` is true for the eight relative branches: a taken branch adds one cycle, and one more when the target is on another page. A JAM opcode counts as 2 cycles.

### opcodeAccess

```ts
function opcodeAccess(entry: OpcodeInventoryEntry): "store" | "rmw" | "other"
```

How an instruction accesses its operand: `"store"` (STA, STX, STY and the undocumented stores), `"rmw"` (read-modify-write in memory, including the undocumented SLO, RLA, SRE, RRA, DCP and ISC), or `"other"`.

## CPU emulator

`6502-toolkit/cpu6502` exports an NMOS 6502/6510 interpreter for headless subroutine tests and cycle measurements. It runs all 256 opcodes, including the undocumented ones, and implements decimal mode (with the NMOS flag behaviour), `BRK`, `RTI` and interrupt entry. XAA, AHX, SHY, SHX and TAS use the commonly observed behaviour; real chips differ. Cycle counts come from [OPCODE_CYCLES](#opcode_cycles). The cycle counts of the examples agree with a VICE 3.10 measurement, which the test suite keeps as a fixture.

### Cpu6502

```ts
class Cpu6502 {
  constructor(mem: Uint8Array, hooks?: CpuHooks)
  a: number; x: number; y: number; sp: number; pc: number
  c: number; z: number; i: number; d: number; v: number; n: number
  steps: number; cycles: number
  jammed: boolean; jamOpcode: number
  lastStackDepth: number
  bus: BusCallback | undefined
  step(): void
  call(address: number, registers?: { a?: number; x?: number; y?: number }, limit?: number): number
  irq(): number
  nmi(): number
  status(brk?: boolean): number
  setStatus(p: number): void
}
```

`mem` is the 64 KiB memory the CPU reads and writes. Flags are 0 or 1. `step()` executes one instruction and does nothing while `jammed` is true. A JAM opcode sets `jammed` and `jamOpcode` and leaves `pc` on the opcode; set `jammed` to false to continue.

`call(address, registers, limit)` runs the subroutine at `address` until it returns and returns its cycles. It leaves the stack bytes it used in `lastStackDepth`. It throws when the subroutine jams or runs more than `limit` instructions (default 1,000,000).

`irq()` enters the interrupt handler through the vector at `$FFFE` and returns 7, or returns 0 without any effect when the I flag is set. `nmi()` always enters through `$FFFA` and returns 7. Both push the program counter and the status with the B flag clear, and set the I flag. `status(brk)` returns the status byte as PHP pushes it (`brk` defaults to true).

```js
import { assemblyToPrg, Cpu6502 } from "6502-toolkit";

const prg = assemblyToPrg("* = $c000\n  ldx #$03\nloop:\n  dex\n  bne loop\n  rts\n");
const mem = new Uint8Array(0x10000);
mem.set(prg.subarray(2), 0xc000);
const cpu = new Cpu6502(mem);
console.log(cpu.call(0xc000), cpu.x);
```

```output
22 0
```

### CpuHooks

```ts
interface CpuHooks {
  write?(address: number, value: number): void;
  read?(address: number): number | undefined;
  bus?: BusCallback;
}
```

`write` is called for every operand write and instruction-stream access, with the byte written. `read` may return a byte to use instead of the memory contents. Stack accesses, zero-page pointer reads and vector reads touch `mem` directly. Dummy reads and writes do not call `read` or `write`.

### BusCallback

```ts
type BusCallback = (address: number, data: number, isWrite: boolean) => void
```

Called once per CPU cycle with the address, the byte on the data bus and whether the CPU wrote it. The sequences are those of the NMOS 6502, including the dummy reads of implied and indexed instructions and the dummy write of read-modify-write instructions, so the number of calls for an instruction equals its cycle count (taken branches and page crossings included).

## Cycle analysis

`6502-toolkit/cycleAnalysis` works on the `listing` of `assembleWithDiagnostics`.

### analyzeCycles

```ts
function analyzeCycles(listing: readonly ListingEntry[]): CycleAnalysis;
```

Returns the cycles of every labelled block and the branches that cross a page. A block starts at a listing entry that defines a label (a local label starts one too) and ends before the next label, or where the addresses stop being contiguous, for example after a `.org` or a `.res`. Instructions before the first label form a block without a name. A block without any instruction is left out. The BASIC `SYS` stub is not part of a block.

Each instruction counts once, so a loop is one pass through its text, not its iterations. `minCycles` assumes no page crossing and no branch taken. `maxCycles` adds one cycle for every `absolute,X`, `absolute,Y` and `(indirect),Y` read, and for each branch the cycles of a taken branch: 3, or 4 when the target is on another page than the address after the branch. The target comes from the assembled offset, so the branch cost is exact. Stores and read-modify-write instructions have their longest time in the base count, as in [`OPCODE_CYCLES`](#opcode_cycles). For a block of straight-line code `minCycles` equals the count that `Cpu6502` reports when no read crosses a page.

```js
import { assembleWithDiagnostics, analyzeCycles } from "6502-toolkit";

const { listing } = assembleWithDiagnostics("* = $20f0\nloop:\n  nop\n  beq far\n  .fill 20\nfar:\n  rts\n");
const { blocks, pageCrossBranches } = analyzeCycles(listing);
console.log(blocks[0].name, blocks[0].minCycles, blocks[0].maxCycles);
console.log(pageCrossBranches[0].address.toString(16), pageCrossBranches[0].target.toString(16));
```

```output
loop 4 6
20f1 2107
```

### CycleAnalysis

```ts
interface CycleAnalysis {
  readonly blocks: readonly CycleBlock[];
  readonly pageCrossBranches: readonly PageCrossBranch[];
}
```

`blocks` are in listing order.

### CycleBlock

```ts
interface CycleBlock {
  readonly name?: string;
  readonly labels: readonly string[];
  readonly file: string;
  readonly line: number;
  readonly start: number;
  readonly end: number;
  readonly instructions: number;
  readonly dataBytes: number;
  readonly minCycles: number;
  readonly maxCycles: number;
  readonly pageCrossReads: number;
  readonly branches: number;
  readonly pageCrossingBranches: number;
}
```

`name` is the first label of the block and is absent when the block follows no label. `labels` lists every label at the start of the block. `file` and `line` locate the first listing entry. `start` and `end` are the first and last address (inclusive). `dataBytes` counts bytes from data directives inside the block. `pageCrossReads` counts the instructions that take one more cycle when the index carries. `branches` and `pageCrossingBranches` count relative branches and those whose target is on another page.

### PageCrossBranch

```ts
interface PageCrossBranch {
  readonly address: number;
  readonly target: number;
  readonly block?: string;
  readonly file: string;
  readonly line: number;
  readonly text: string;
  readonly notTakenCycles: number;
  readonly takenCycles: number;
}
```

A relative branch whose target is on a different page than the address after it. `block` is the name of the block it is in. `notTakenCycles` is 2 and `takenCycles` is 4.

## PETSCII

Helpers for PETSCII text and screen codes. The control-code names are listed in [commodore.md](commodore.md#petscii-text).

### encodeStringWithNames

```ts
function encodeStringWithNames(input: string, options?: { foldLowercase?: boolean }): Uint8Array
```

Encodes text with control-code tokens to PETSCII bytes. Tokens are `{name}`, `{$xx}`, `{nn}`, and the older short forms `:name:` and `<name>`. Other characters are passed through, and an unknown token stays literal text. With `foldLowercase`, a-z become the capitals $41-$5A. Throws for a character above 255.

```js
import { encodeStringWithNames } from "6502-toolkit";

console.log(Buffer.from(encodeStringWithNames("{clear}{red}Hi{$0d}")).toString("hex"));
console.log(Buffer.from(encodeStringWithNames("hi{red}", { foldLowercase: true })).toString("hex"));
```

```output
931c48690d
48491c
```

### parseBraceToken

```ts
function parseBraceToken(source: string, startIndex: number): BraceToken | null
```

Parses `{name}`, `{$xx}` or `{nn}` at `startIndex`. Returns `null` when the text is not a token candidate (no closing brace, or characters that a token never contains), and `{ ok: false }` with a reason when it looks like a token but is not a known code. `endIndex` is the index after the closing brace.

```js
import { parseBraceToken } from "6502-toolkit";

console.log(JSON.stringify(parseBraceToken("{red}", 0)));
console.log(JSON.stringify(parseBraceToken("{nope}", 0)));
console.log(JSON.stringify(parseBraceToken("{256}", 0)));
console.log(JSON.stringify(parseBraceToken("{a,b}", 0)));
```

```output
{"ok":true,"value":28,"endIndex":5}
{"ok":false,"token":"{nope}","reason":"unknown control-code name","endIndex":6}
{"ok":false,"token":"{256}","reason":"decimal codes are 0-255","endIndex":5}
null
```

### BraceToken

```ts
type BraceToken =
  | { readonly ok: true; readonly value: number; readonly endIndex: number }
  | { readonly ok: false; readonly token: string; readonly reason: string; readonly endIndex: number };
```

The result of `parseBraceToken`.

### parseNamedCharToken

```ts
function parseNamedCharToken(source: string, startIndex: number): { value: number; endIndex: number } | null
```

Like `parseBraceToken`, and also accepts the short forms `:name:` and `<name>` for a short list of names. Returns `null` for anything that is not a valid token.

### lookupNamedPetscii

```ts
function lookupNamedPetscii(name: string): number | undefined
```

The code of a control-code name. Case, spaces and dashes are ignored: `"Light-Blue"`, `"light blue"` and `"light_blue"` are the same name.

### petsciiControlName

```ts
function petsciiControlName(byte: number): string | undefined
```

The canonical name of a control code, for listings. Codes 7 and 10 have no function on the C64 and give `undefined`.

```js
import { lookupNamedPetscii, petsciiControlName } from "6502-toolkit";

console.log(lookupNamedPetscii("Light-Blue"), petsciiControlName(154), petsciiControlName(147), petsciiControlName(65));
```

```output
154 lblu clr undefined
```

### asciiToPetscii

```ts
function asciiToPetscii(char: string): number
```

Returns the character code for a single character from 0 to 255 and throws otherwise. No letter folding is done; for that, use `encodeStringWithNames` with `foldLowercase`.

### petsciiToAscii

```ts
function petsciiToAscii(bytes: Uint8Array): string
```

Shows PETSCII bytes as text. Printable ASCII characters and the capitals $C1-$DA are mapped, the RETURN codes ($0D, $11, $8D) become a new line, $07 stays the bell character, and every other byte becomes a space.

### petsciiToScreenCode

```ts
function petsciiToScreenCode(petscii: number): number | undefined
```

The screen code that the KERNAL shows for a printable PETSCII code. Control codes ($00-$1F and $80-$9F) have none and give `undefined`.

```js
import { petsciiToScreenCode } from "6502-toolkit";

console.log(petsciiToScreenCode(0x41), petsciiToScreenCode(0x61), petsciiToScreenCode(0xc1), petsciiToScreenCode(0x93));
```

```output
1 65 65 undefined
```

### screenCodesToAscii

```ts
function screenCodesToAscii(bytes: Uint8Array, options?: ScreenAsciiOptions): string
```

Shows a screen memory dump as text lines. Graphics characters appear as [`SCREEN_GRAPHIC_PLACEHOLDER`](#screen_graphic_placeholder).

```js
import { SCREEN_GRAPHIC_PLACEHOLDER, screenCodesToAscii } from "6502-toolkit";

const screen = Uint8Array.of(8, 5, 12, 12, 15, 32, 32, 32, 0x66, 0x66, 32, 32);
console.log(screenCodesToAscii(screen, { columns: 8 }));
console.log(SCREEN_GRAPHIC_PLACEHOLDER === "\u2592");
```

```output
HELLO
▒▒
true
```

### ScreenAsciiOptions

```ts
interface ScreenAsciiOptions {
  readonly columns?: number;           // default 40
  readonly rows?: number;              // default: all rows
  readonly trimTrailingSpaces?: boolean;      // default true
  readonly trimTrailingEmptyRows?: boolean;   // default true
  readonly charset?: "upper" | "lower";       // default "upper"
}
```

### SCREEN_GRAPHIC_PLACEHOLDER

```ts
const SCREEN_GRAPHIC_PLACEHOLDER: "\u2592"
```

The character that `screenCodesToAscii` shows for screen codes that are graphics, not text. It never occurs as a C64 text character.

## I/O range

### IO_RANGE_START and IO_RANGE_END

```ts
const IO_RANGE_START: 0xd000
const IO_RANGE_END: 0xdfff
```

The I/O area of the C64 memory map. A write there reaches the VIC-II, SID, CIA and colour RAM, not RAM.

### rangeOverlapsIo

```ts
function rangeOverlapsIo(start: number, length: number): boolean
```

True when the `length` bytes from `start` overlap $D000-$DFFF. A length of 0 or less, or `NaN`, overlaps nothing. The assembler uses it to refuse a zero-filled gap that would write zeros to I/O registers.

```js
import { rangeOverlapsIo } from "6502-toolkit";

console.log(rangeOverlapsIo(0xcfff, 1), rangeOverlapsIo(0xcfff, 2), rangeOverlapsIo(0xe000, 16));
```

```output
false true false
```
