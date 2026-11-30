// SPDX-License-Identifier: MIT
// Copyright (c) 2025-2026 Christian Gleissner

/**
 * NMOS 6502/6510 interpreter for headless subroutine tests and cycle measurements.
 *
 * - All 256 opcodes: the official set, the undocumented opcodes (SLO, RLA, SRE, RRA, SAX, LAX, DCP, ISC, ANC, ALR, ARR,
 *   XAA, AXS, AHX, SHY, SHX, TAS, LAS, the extra NOP and SBC forms) and the JAM opcodes, which stop the CPU.
 * - Decimal mode for ADC, SBC, RRA, ISC and ARR with the NMOS flag behaviour.
 * - BRK, RTI and interrupt entry through {@link Cpu6502.irq} and {@link Cpu6502.nmi}.
 * - Cycle counts from the table `OPCODE_CYCLES` in `opcodeInventory.ts`: base cycles, plus one for a page crossing on an
 *   indexed read, plus one for a taken branch and one more when the branch target is on another page.
 * - An optional bus callback that sees one access per cycle, including the dummy reads and writes of the NMOS
 *   addressing sequences.
 *
 * The undocumented opcodes with unstable results (XAA, AHX, SHY, SHX, TAS) use the commonly observed behaviour: XAA ORs
 * the accumulator with $EE, and a store whose index crosses a page replaces the high byte of the address with the
 * stored value. Real chips differ in these.
 *
 * Dummy reads and dummy writes are reported to the bus callback only. The `read` and `write` hooks see the operand
 * and instruction-stream accesses, so a read-modify-write instruction calls the `write` hook once, with the final
 * value. Stack accesses, zero-page pointer reads and vector reads touch memory directly and are not hooked; the bus
 * callback sees all of them.
 */

import { OPCODE_CYCLES, OPCODE_INVENTORY, OpcodeAddressingMode as M, opcodeAccess } from "./opcodeInventory.js";

/** Called for every bus cycle: the address, the byte on the data bus, and whether the CPU wrote it. */
export type BusCallback = (address: number, data: number, isWrite: boolean) => void;

export interface CpuHooks {
  /** Called for every write, after the value has been masked to a byte. */
  write?(address: number, value: number): void;
  /** Returns a value to override the memory byte at `address`, or undefined to read memory. */
  read?(address: number): number | undefined;
  /** Called for every bus cycle (see {@link BusCallback}). */
  bus?: BusCallback;
}

/** Return address pushed by {@link Cpu6502.call}: execution stops when the callee returns to it. */
const RETURN_TRAP = 0xfff0;
const VECTOR_NMI = 0xfffa;
const VECTOR_IRQ = 0xfffe;

type Read = (c: Cpu6502, value: number) => void;
type Modify = (c: Cpu6502, value: number) => number;
type Store = (c: Cpu6502, highPlusOne: number) => number;
type Implied = (c: Cpu6502) => void;

const enum Kind { Read, Store, Modify, Accumulator, Implied, Branch, Special }

const READS: Record<string, Read> = {
  LDA: (c, v) => { c.a = c.nz(v); }, LDX: (c, v) => { c.x = c.nz(v); }, LDY: (c, v) => { c.y = c.nz(v); },
  ADC: (c, v) => c.adc(v), SBC: (c, v) => c.sbc(v),
  AND: (c, v) => { c.a = c.nz(c.a & v); }, ORA: (c, v) => { c.a = c.nz(c.a | v); }, EOR: (c, v) => { c.a = c.nz(c.a ^ v); },
  CMP: (c, v) => c.compare(c.a, v), CPX: (c, v) => c.compare(c.x, v), CPY: (c, v) => c.compare(c.y, v),
  BIT: (c, v) => { c.z = +((c.a & v) === 0); c.n = v >> 7; c.v = (v >> 6) & 1; },
  NOP: () => {},
  LAX: (c, v) => { c.a = c.x = c.nz(v); },
  ANC: (c, v) => { c.a = c.nz(c.a & v); c.c = c.n; },
  ALR: (c, v) => { const t = c.a & v; c.c = t & 1; c.a = c.nz(t >> 1); },
  ARR: (c, v) => c.arr(v),
  XAA: (c, v) => { c.a = c.nz((c.a | 0xee) & c.x & v); },
  AXS: (c, v) => { const t = c.a & c.x; c.c = +(t >= v); c.x = c.nz(t - v); },
  LAS: (c, v) => { const t = v & c.sp; c.a = c.x = c.sp = c.nz(t); },
};

const asl: Modify = (c, v) => { c.c = v >> 7; return c.nz(v << 1); };
const lsr: Modify = (c, v) => { c.c = v & 1; return c.nz(v >> 1); };
const rol: Modify = (c, v) => { const r = (v << 1) | c.c; c.c = v >> 7; return c.nz(r); };
const ror: Modify = (c, v) => { const r = (v >> 1) | (c.c << 7); c.c = v & 1; return c.nz(r); };

const MODIFIES: Record<string, Modify> = {
  ASL: asl, LSR: lsr, ROL: rol, ROR: ror,
  INC: (c, v) => c.nz(v + 1), DEC: (c, v) => c.nz(v - 1),
  SLO: (c, v) => { const r = asl(c, v); c.a = c.nz(c.a | r); return r; },
  RLA: (c, v) => { const r = rol(c, v); c.a = c.nz(c.a & r); return r; },
  SRE: (c, v) => { const r = lsr(c, v); c.a = c.nz(c.a ^ r); return r; },
  RRA: (c, v) => { const r = ror(c, v); c.adc(r); return r; },
  DCP: (c, v) => { const r = (v - 1) & 0xff; c.compare(c.a, r); return r; },
  ISC: (c, v) => { const r = (v + 1) & 0xff; c.sbc(r); return r; },
};

const STORES: Record<string, Store> = {
  STA: (c) => c.a, STX: (c) => c.x, STY: (c) => c.y, SAX: (c) => c.a & c.x,
  AHX: (c, h) => c.a & c.x & h, SHY: (c, h) => c.y & h, SHX: (c, h) => c.x & h,
  TAS: (c, h) => { c.sp = c.a & c.x; return c.sp & h; },
};
const UNSTABLE_STORES = new Set(["AHX", "SHY", "SHX", "TAS"]);

const IMPLIED: Record<string, Implied> = {
  INX: (c) => { c.x = c.nz(c.x + 1); }, INY: (c) => { c.y = c.nz(c.y + 1); },
  DEX: (c) => { c.x = c.nz(c.x - 1); }, DEY: (c) => { c.y = c.nz(c.y - 1); },
  TAX: (c) => { c.x = c.nz(c.a); }, TAY: (c) => { c.y = c.nz(c.a); },
  TXA: (c) => { c.a = c.nz(c.x); }, TYA: (c) => { c.a = c.nz(c.y); },
  TSX: (c) => { c.x = c.nz(c.sp); }, TXS: (c) => { c.sp = c.x; },
  CLC: (c) => { c.c = 0; }, SEC: (c) => { c.c = 1; }, CLI: (c) => { c.i = 0; }, SEI: (c) => { c.i = 1; },
  CLD: (c) => { c.d = 0; }, SED: (c) => { c.d = 1; }, CLV: (c) => { c.v = 0; }, NOP: () => {},
};

const BRANCHES: Record<string, (c: Cpu6502) => boolean> = {
  BPL: (c) => !c.n, BMI: (c) => !!c.n, BVC: (c) => !c.v, BVS: (c) => !!c.v,
  BCC: (c) => !c.c, BCS: (c) => !!c.c, BNE: (c) => !c.z, BEQ: (c) => !!c.z,
};

const SPECIAL = new Set(["BRK", "JSR", "RTS", "RTI", "JMP", "PHA", "PHP", "PLA", "PLP", "JAM"]);

const KIND: Kind[] = [];
const MODE: string[] = [];
const NAME: string[] = [];
const BASE: number[] = [];
const PAGE_CROSS: boolean[] = [];
const FN: Array<Read | Modify | Store | Implied | ((c: Cpu6502) => boolean)> = [];
const UNSTABLE: boolean[] = [];
for (const entry of OPCODE_INVENTORY) {
  const op = entry.opcode;
  const name = entry.mnemonic;
  const mode = entry.mode;
  NAME[op] = name;
  MODE[op] = mode;
  BASE[op] = OPCODE_CYCLES[op]!.base;
  PAGE_CROSS[op] = OPCODE_CYCLES[op]!.pageCross;
  const access = opcodeAccess(entry);
  if (SPECIAL.has(name)) {
    KIND[op] = Kind.Special;
  } else if (mode === M.Rel) {
    KIND[op] = Kind.Branch;
    FN[op] = BRANCHES[name]!;
  } else if (access === "store") {
    KIND[op] = Kind.Store;
    FN[op] = STORES[name]!;
    UNSTABLE[op] = UNSTABLE_STORES.has(name);
  } else if (name in MODIFIES) {
    KIND[op] = mode === M.Acc ? Kind.Accumulator : Kind.Modify;
    FN[op] = MODIFIES[name]!;
  } else if (mode === M.Imp) {
    KIND[op] = Kind.Implied;
    FN[op] = IMPLIED[name]!;
  } else {
    KIND[op] = Kind.Read;
    FN[op] = READS[name]!;
  }
  if (!FN[op] && KIND[op] !== Kind.Special) throw new Error(`cpu6502: no handler for ${name} at opcode $${op.toString(16)}`);
}

export class Cpu6502 {
  a = 0; x = 0; y = 0; sp = 0xfd; pc = 0;
  c = 0; z = 0; i = 1; d = 0; v = 0; n = 0;
  steps = 0;
  cycles = 0;
  /** True after a JAM opcode: {@link step} does nothing until this is cleared. */
  jammed = false;
  /** The JAM opcode that stopped the CPU (valid while `jammed`); `pc` is left on its address. */
  jamOpcode = 0;
  /** Lowest stack pointer seen since the start of the last call (the stack grows down from $FF). */
  minSp = 0xff;
  /** Bytes of stack the last {@link call} used, counting the return address pushed for it. */
  lastStackDepth = 0;
  /** Per-cycle bus callback; may be set or cleared at any time. */
  bus: BusCallback | undefined;

  private eaBase = 0;
  private crossed = false;

  constructor(readonly mem: Uint8Array, private readonly hooks: CpuHooks = {}) {
    this.bus = hooks.bus;
  }

  /** Status register as pushed by PHP and BRK (`brk` sets bit 4); bit 5 is always set. */
  status(brk = true): number {
    return (this.n << 7) | (this.v << 6) | 0x20 | ((brk ? 1 : 0) << 4) | (this.d << 3) | (this.i << 2) | (this.z << 1) | this.c;
  }
  setStatus(p: number): void {
    this.n = p >> 7; this.v = (p >> 6) & 1; this.d = (p >> 3) & 1; this.i = (p >> 2) & 1; this.z = (p >> 1) & 1; this.c = p & 1;
  }

  /** @internal Instruction handlers use these members. A real read: one bus cycle. */
  rd(address: number): number {
    address &= 0xffff;
    const override = this.hooks.read?.(address);
    const value = override === undefined ? this.mem[address]! : override;
    if (this.bus) this.bus(address, value, false);
    return value;
  }
  /** A write: one bus cycle. */
  wr(address: number, value: number): void {
    address &= 0xffff;
    value &= 0xff;
    this.hooks.write?.(address, value);
    this.mem[address] = value;
    if (this.bus) this.bus(address, value, true);
  }
  private dummy(address: number): void {
    if (this.bus) { address &= 0xffff; this.bus(address, this.mem[address]!, false); }
  }
  private dummyWrite(address: number, value: number): void {
    if (this.bus) this.bus(address & 0xffff, value, true);
  }
  /** A read of plain memory that bypasses the `read` hook: stack pops, zero-page pointers and vectors. */
  private rdMem(address: number): number {
    address &= 0xffff;
    const value = this.mem[address]!;
    if (this.bus) this.bus(address, value, false);
    return value;
  }
  push(value: number): void {
    value &= 0xff;
    const address = 0x100 + this.sp;
    this.mem[address] = value;
    if (this.bus) this.bus(address, value, true);
    this.sp = (this.sp - 1) & 0xff;
    if (this.sp < this.minSp) this.minSp = this.sp;
  }
  pop(): number {
    this.sp = (this.sp + 1) & 0xff;
    return this.rdMem(0x100 + this.sp);
  }
  nz(value: number): number {
    value &= 0xff;
    this.z = +(value === 0);
    this.n = value >> 7;
    return value;
  }
  adc(value: number): void {
    const a = this.a;
    const carry = this.c;
    const sum = a + value + carry;
    if (!this.d) {
      this.v = (~(a ^ value) & (a ^ sum) & 0x80) ? 1 : 0;
      this.c = +(sum > 0xff);
      this.a = this.nz(sum);
      return;
    }
    // NMOS decimal mode: Z comes from the binary sum, N and V from the result before the high digit adjustment.
    this.z = +((sum & 0xff) === 0);
    let low = (a & 0x0f) + (value & 0x0f) + carry;
    if (low >= 0x0a) low = ((low + 6) & 0x0f) + 0x10;
    let result = (a & 0xf0) + (value & 0xf0) + low;
    this.n = (result >> 7) & 1;
    this.v = (~(a ^ value) & (a ^ result) & 0x80) ? 1 : 0;
    if (result >= 0xa0) result += 0x60;
    this.c = +(result >= 0x100);
    this.a = result & 0xff;
  }
  sbc(value: number): void {
    const a = this.a;
    const carry = this.c;
    const sum = a + (value ^ 0xff) + carry;
    // All flags come from the binary subtraction, in decimal mode too (NMOS).
    this.v = (~(a ^ value ^ 0xff) & (a ^ sum) & 0x80) ? 1 : 0;
    this.c = +(sum > 0xff);
    const binary = this.nz(sum);
    if (!this.d) {
      this.a = binary;
      return;
    }
    let low = (a & 0x0f) - (value & 0x0f) + carry - 1;
    if (low < 0) low = ((low - 6) & 0x0f) - 0x10;
    let result = (a & 0xf0) - (value & 0xf0) + low;
    if (result < 0) result -= 0x60;
    this.a = result & 0xff;
  }
  arr(value: number): void {
    const t = this.a & value;
    const result = (t >> 1) | (this.c << 7);
    this.n = this.c;
    this.z = +(result === 0);
    this.v = ((t ^ result) >> 6) & 1;
    if (!this.d) {
      this.a = result;
      this.c = (result >> 6) & 1;
      return;
    }
    const high = t >> 4;
    const low = t & 0x0f;
    let adjusted = result;
    if (low + (low & 1) > 5) adjusted = (adjusted & 0xf0) | ((adjusted + 6) & 0x0f);
    if (high + (high & 1) > 5) {
      adjusted = (adjusted + 0x60) & 0xff;
      this.c = 1;
    } else {
      this.c = 0;
    }
    this.a = adjusted;
  }
  compare(register: number, value: number): void {
    this.c = +(register >= value);
    this.nz(register - value);
  }

  private fetch(): number {
    const value = this.rd(this.pc);
    this.pc = (this.pc + 1) & 0xffff;
    return value;
  }
  private fetch16(): number {
    const low = this.fetch();
    return low | (this.fetch() << 8);
  }
  /** Adds an index to a base address. Reads that cross a page pay a cycle when `penalty`; every other case reads the uncorrected address first. */
  private indexed(base: number, index: number, penalty: boolean): number {
    const address = (base + index) & 0xffff;
    const crossed = address >> 8 !== base >> 8;
    this.eaBase = base;
    this.crossed = crossed;
    if (penalty) {
      if (crossed) {
        this.cycles += 1;
        this.dummy((base & 0xff00) | (address & 0xff));
      }
    } else {
      this.dummy((base & 0xff00) | (address & 0xff));
    }
    return address;
  }
  private zp16(address: number): number {
    const low = this.rdMem(address & 0xff);
    return low | (this.rdMem((address + 1) & 0xff) << 8);
  }
  private effective(mode: string, penalty: boolean): number {
    switch (mode) {
      case M.Zp: return this.fetch();
      case M.ZpX: { const zp = this.fetch(); this.dummy(zp); return (zp + this.x) & 0xff; }
      case M.ZpY: { const zp = this.fetch(); this.dummy(zp); return (zp + this.y) & 0xff; }
      case M.Abs: return this.fetch16();
      case M.AbsX: return this.indexed(this.fetch16(), this.x, penalty);
      case M.AbsY: return this.indexed(this.fetch16(), this.y, penalty);
      case M.IndX: { const zp = this.fetch(); this.dummy(zp); return this.zp16((zp + this.x) & 0xff); }
      case M.IndY: return this.indexed(this.zp16(this.fetch()), this.y, penalty);
      default: { // immediate: the operand byte is read from the instruction stream
        const address = this.pc;
        this.pc = (this.pc + 1) & 0xffff;
        return address;
      }
    }
  }

  /** Executes one instruction. Does nothing while {@link jammed}. */
  step(): void {
    if (this.jammed) return;
    const at = this.pc;
    const op = this.fetch();
    this.steps += 1;
    this.cycles += BASE[op]!;
    const mode = MODE[op]!;
    switch (KIND[op]) {
      case Kind.Read: {
        const address = this.effective(mode, PAGE_CROSS[op]!);
        (FN[op] as Read)(this, this.rd(address));
        break;
      }
      case Kind.Store: {
        let address = this.effective(mode, false);
        const value = (FN[op] as Store)(this, ((this.eaBase >> 8) + 1) & 0xff) & 0xff;
        if (UNSTABLE[op] && this.crossed) address = (value << 8) | (address & 0xff);
        this.wr(address, value);
        break;
      }
      case Kind.Modify: {
        const address = this.effective(mode, false);
        const old = this.rd(address);
        this.dummyWrite(address, old);
        this.wr(address, (FN[op] as Modify)(this, old));
        break;
      }
      case Kind.Accumulator:
        this.dummy(this.pc);
        this.a = (FN[op] as Modify)(this, this.a);
        break;
      case Kind.Implied:
        this.dummy(this.pc);
        (FN[op] as Implied)(this);
        break;
      case Kind.Branch: {
        const offset = this.fetch();
        if ((FN[op] as (c: Cpu6502) => boolean)(this)) {
          this.cycles += 1;
          this.dummy(this.pc);
          const target = (this.pc + ((offset << 24) >> 24)) & 0xffff;
          if (target >> 8 !== this.pc >> 8) {
            this.cycles += 1;
            this.dummy((this.pc & 0xff00) | (target & 0xff));
          }
          this.pc = target;
        }
        break;
      }
      default:
        this.special(NAME[op]!, op, at);
    }
  }

  private special(name: string, op: number, at: number): void {
    switch (name) {
      case "JAM":
        this.dummy(this.pc);
        this.jammed = true;
        this.jamOpcode = op;
        this.pc = at;
        break;
      case "JMP":
        if (MODE[op] === M.Abs) {
          this.pc = this.fetch16();
        } else {
          const pointer = this.fetch16();
          const low = this.rd(pointer);
          this.pc = low | (this.rd((pointer & 0xff00) | ((pointer + 1) & 0xff)) << 8);
        }
        break;
      case "JSR": {
        const low = this.fetch();
        this.dummy(0x100 + this.sp);
        this.push(this.pc >> 8);
        this.push(this.pc & 0xff);
        this.pc = low | (this.rd(this.pc) << 8);
        break;
      }
      case "RTS": {
        this.dummy(this.pc);
        this.dummy(0x100 + this.sp);
        const low = this.pop();
        this.pc = low | (this.pop() << 8);
        this.dummy(this.pc);
        this.pc = (this.pc + 1) & 0xffff;
        break;
      }
      case "RTI": {
        this.dummy(this.pc);
        this.dummy(0x100 + this.sp);
        this.setStatus(this.pop());
        const low = this.pop();
        this.pc = low | (this.pop() << 8);
        break;
      }
      case "BRK":
        // BRK skips its padding byte: the pushed return address is the BRK address plus 2, and B is set in the pushed status.
        this.fetch();
        this.enter(true, VECTOR_IRQ);
        break;
      case "PHA": this.dummy(this.pc); this.push(this.a); break;
      case "PHP": this.dummy(this.pc); this.push(this.status(true)); break;
      case "PLA": this.dummy(this.pc); this.dummy(0x100 + this.sp); this.a = this.nz(this.pop()); break;
      default: this.dummy(this.pc); this.dummy(0x100 + this.sp); this.setStatus(this.pop()); break; // PLP
    }
  }

  /** Pushes pc and status (B as given), sets I and loads pc from the vector. The BRK opcode fetch and padding byte are already counted. */
  private enter(brk: boolean, vector: number): void {
    this.push(this.pc >> 8);
    this.push(this.pc & 0xff);
    this.push(this.status(brk));
    this.i = 1;
    const low = this.rdMem(vector);
    this.pc = low | (this.rdMem(vector + 1) << 8);
  }

  private interrupt(vector: number): number {
    if (this.jammed) return 0;
    this.dummy(this.pc);
    this.dummy(this.pc);
    this.enter(false, vector);
    this.cycles += 7;
    return 7;
  }

  /** Requests an interrupt. Returns the 7 cycles the entry took, or 0 when the I flag masks it. */
  irq(): number {
    return this.i ? 0 : this.interrupt(VECTOR_IRQ);
  }

  /** Non-maskable interrupt. Returns the 7 cycles the entry took (0 while jammed). */
  nmi(): number {
    return this.interrupt(VECTOR_NMI);
  }

  /**
   * Calls the subroutine at `address` with the given registers and returns the number of cycles until it returns.
   * The stack depth the callee used (the return address pushed for it included) is left in {@link lastStackDepth}.
   * Throws when the callee executes a JAM opcode or runs for more than `limit` instructions.
   */
  call(address: number, registers: { a?: number; x?: number; y?: number } = {}, limit = 1_000_000): number {
    this.a = registers.a ?? 0;
    if (registers.x !== undefined) this.x = registers.x;
    if (registers.y !== undefined) this.y = registers.y;
    // The return address is harness setup, not CPU cycles: keep it off the bus.
    const bus = this.bus;
    this.bus = undefined;
    this.push((RETURN_TRAP - 1) >> 8);
    this.push((RETURN_TRAP - 1) & 0xff);
    this.bus = bus;
    const base = (this.sp + 2) & 0xff;
    this.minSp = this.sp;
    this.pc = address;
    const startSteps = this.steps;
    const startCycles = this.cycles;
    while (!(this.pc === RETURN_TRAP && this.sp === base)) {
      this.step();
      if (this.jammed) throw new Error(`CPU jammed by opcode $${this.jamOpcode.toString(16).padStart(2, "0")} at $${this.pc.toString(16)}`);
      if (this.steps - startSteps > limit) throw new Error(`call $${address.toString(16)} did not return (pc=$${this.pc.toString(16)})`);
    }
    this.lastStackDepth = base - this.minSp;
    return this.cycles - startCycles;
  }
}
