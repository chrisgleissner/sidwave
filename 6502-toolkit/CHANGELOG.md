# Changelog

All notable changes to `6502-toolkit` are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Before 1.0.0, a minor version may contain breaking changes.

## Unreleased

### Removed

- Node.js 20 support: `engines.node` is `>=22.12` (was `>=20.19`), and CI tests Node.js 22 and 24 and Bun. Node.js 20 reached its end of life on 30 April 2026.

## 0.10.0 - 2026-11-30

### Added

- `assembleWithDiagnostics()`: assembles like `assemblyToPrgDetailed` but collects the errors of all statements (up to 50, then or at an unclosed `.macro` it stops) instead of throwing at the first. It returns `diagnostics` with file, line and source text, a "did you mean" `suggestion` for an undefined symbol, warnings for a branch that crosses a page and for a zero-page operand assembled as absolute, and a `listing` with address, bytes, cycles and maximum cycles per line. `assemblyToPrg` and `assemblyToPrgDetailed` still throw at the first error and give the same bytes and messages. New exported types: `AssembleWithDiagnosticsOptions`, `DiagnosticsResult`, `AssemblyDiagnostic`, `ListingEntry`, and the constant `LISTING_MAX_BYTES`. `AssemblyError` gains `detail` (the message without location), `fatal` and `suggestions`.
- `Cpu6502` (`6502-toolkit/cpu6502`), moved from `sidwave` and extended: all 256 opcodes including the undocumented ones, NMOS decimal mode for ADC, SBC, RRA, ISC and ARR, `BRK` and `RTI`, `irq()` and `nmi()` entry (7 cycles), a JAM state (`jammed`, `jamOpcode`; `call()` throws), and an optional per-cycle bus callback `(address, data, isWrite)` that sees one access per cycle, dummy reads and writes included.
- `OPCODE_CYCLES` and `opcodeAccess()` in `opcodeInventory`: base cycles, page-crossing penalty and branch flag for all 256 opcodes. The CPU uses this table.
- Test fixture `test/fixtures/vice-cycle-delta.json`: the cycle delta of a fixed instruction sequence measured on VICE 3.10 (x64sc), which the CPU reproduces.
- `analyzeCycles(listing)` (`6502-toolkit/cycleAnalysis`): from the `listing` of `assembleWithDiagnostics`, returns for each labelled block the minimum cycles (no page crossing, no branch taken) and maximum cycles (indexed reads crossing a page, branches taken, with 4 cycles for a branch to another page), counts of page-cross reads and branches, and the list of branches that cross a page with their addresses. `ListingEntry` gains `labels`. New exported types: `CycleAnalysis`, `CycleBlock`, `PageCrossBranch`.
- Named segments: the `.segment name` directive (also `.segment "name"`) selects a segment with its own program counter, and the `segments` option of `assemblyToPrg`, `assemblyToPrgDetailed` and `assembleWithDiagnostics` maps segment names to inclusive address ranges. A byte or `.res` space outside the range of the current segment is an error that names the segment, its range and the addresses; a name missing from the map and overlapping ranges are errors too. `AssemblyResult` and `DiagnosticsResult` gain `segments`, a list of `SegmentReport` (`name`, `start`, `end`, `used`, and `range` and `free` for a mapped segment), and each `ListingEntry` gains `segment`. A source without `.segment` assembles to the same bytes and has an empty `segments` list. New exported type: `SegmentReport`.

## 0.9.0 - 2026-11-27

First npm release.

### Added

- npm package `6502-toolkit`: 6502 assembler and disassembler, extracted from c64bridge.
- Documentation: a package README with install, quick start, API overview, syntax summary, Commodore support, a comparison with other npm 6502 assemblers and limitations; `doc/syntax.md`, `doc/api.md`, `doc/commodore.md` and a generated `doc/opcodes.md` (all 256 opcodes). The code examples in these pages are run by the test suite, and `doc` is included in the published package.
- Tests: one generated test per opcode for assembling, disassembling and round trip, tables for every addressing mode, directive spelling, PRG rule and PETSCII token, and exact error messages.
- A test that runs the built package in a child process with `Buffer` removed and every `node:` import blocked, and assembles and disassembles a program.
- `sideEffects: false` in `package.json`, so bundlers can drop unused modules.

### Changed

- The assembler is renamed from `c64-asm6502` (directory `asm6502/`) to `6502-toolkit` and now also contains the disassembler, exported as `6502-toolkit/disassembler`.
- Licence: MIT.
- Breaking for callers that use `Buffer` methods on the result: `assemblyToPrg` and the `prg` field of `assemblyToPrgDetailed` are now typed and returned as `Uint8Array`, not `Buffer`. The bytes are unchanged. Callers that only read, index, spread or pass the result on keep working. Callers that use `Buffer` methods such as `readUInt16LE` or `toString("hex")` wrap the result with `Buffer.from(prg)`. The package no longer imports `node:buffer` or any other Node.js module, so it runs in browsers without polyfills.
- The coverage gate requires 98 % line coverage (Bun) and 95 % branch coverage (Node with c8, a new development dependency). The branch records are added to the LCOV file that CI uploads to Codecov.
- `engines.node` is `>=20.19` (was `>=24`).
- Published files include `CHANGELOG.md`.
