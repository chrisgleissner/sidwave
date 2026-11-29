import test from "#test/runner";
import assert from "#test/assert";
import { Cpu6502 } from "../src/cpu6502.js";
import { OPCODE_CYCLES, OPCODE_INVENTORY, opcodeAccess } from "../src/opcodeInventory.js";

// Base cycles of the 256 opcodes, one row per high nibble, written out from the NMOS 6502 reference and the usual
// undocumented-opcode timing tables. A JAM opcode is counted as 2 (see OpcodeCycleEntry).
const BASE_CYCLES = [
  "7 6 2 8 3 3 5 5 3 2 2 2 4 4 6 6",
  "2 5 2 8 4 4 6 6 2 4 2 7 4 4 7 7",
  "6 6 2 8 3 3 5 5 4 2 2 2 4 4 6 6",
  "2 5 2 8 4 4 6 6 2 4 2 7 4 4 7 7",
  "6 6 2 8 3 3 5 5 3 2 2 2 3 4 6 6",
  "2 5 2 8 4 4 6 6 2 4 2 7 4 4 7 7",
  "6 6 2 8 3 3 5 5 4 2 2 2 5 4 6 6",
  "2 5 2 8 4 4 6 6 2 4 2 7 4 4 7 7",
  "2 6 2 6 3 3 3 3 2 2 2 2 4 4 4 4",
  "2 6 2 6 4 4 4 4 2 5 2 5 5 5 5 5",
  "2 6 2 6 3 3 3 3 2 2 2 2 4 4 4 4",
  "2 5 2 5 4 4 4 4 2 4 2 4 4 4 4 4",
  "2 6 2 8 3 3 5 5 2 2 2 2 4 4 6 6",
  "2 5 2 8 4 4 6 6 2 4 2 7 4 4 7 7",
  "2 6 2 8 3 3 5 5 2 2 2 2 4 4 6 6",
  "2 5 2 8 4 4 6 6 2 4 2 7 4 4 7 7",
].flatMap((row) => row.split(" ").map(Number));

const CODE = 0x2000;
const TARGET = 0x3000;

/** Runs one instruction at `at` and returns the CPU, the cycles it took and the bus accesses it made. */
function run(bytes, setup = () => {}, at = CODE) {
  const mem = new Uint8Array(0x10000);
  mem.set(bytes, at);
  const bus = [];
  const cpu = new Cpu6502(mem, { bus: (address, data, isWrite) => bus.push({ address, data, isWrite }) });
  cpu.pc = at;
  setup(cpu, mem);
  const before = cpu.cycles;
  cpu.step();
  return { cpu, mem, bus, cycles: cpu.cycles - before };
}

/** Operand bytes that address TARGET (or TARGET+1 for the page-crossing setup) in every mode. */
function operands(entry, cross) {
  switch (entry.mode) {
    case "immediate": case "relative": return [0x00];
    case "zeroPage": case "zeroPageX": case "zeroPageY": return [0x40];
    case "absolute": case "absoluteX": case "absoluteY": return cross ? [0x01, 0x30] : [0x00, 0x30];
    case "indirect": return [0x40, 0x00];
    case "indirectX": case "indirectY": return [0x40];
    default: return [];
  }
}

/** Zero page and registers for the generic cycle runs: x and y are 0 (or $FF for the page-crossing run). */
function prepare(cross) {
  return (cpu, mem) => {
    cpu.x = cpu.y = cross ? 0xff : 0;
    mem[0x40] = cross ? 0x01 : 0x00;
    mem[0x41] = 0x30;
    mem[0x3f + 0xff] = 0x30; // indirect,X pointer at $40+$FF wraps to $3F
    mem[0x3f] = 0x00;
    mem[0x3e] = 0x00;
    mem[0x4f] = 0x00;
  };
}

test("the cycle table has the base cycles of all 256 opcodes", () => {
  assert.equal(OPCODE_CYCLES.length, 256);
  for (let op = 0; op < 256; op++) {
    assert.equal(OPCODE_CYCLES[op].base, BASE_CYCLES[op], `opcode $${op.toString(16).padStart(2, "0")}`);
  }
});

test("only reads with an indexed address add a cycle on a page crossing, and only relative opcodes branch", () => {
  for (const entry of OPCODE_INVENTORY) {
    const timing = OPCODE_CYCLES[entry.opcode];
    const indexed = ["absoluteX", "absoluteY", "indirectY"].includes(entry.mode);
    const jam = entry.mnemonic === "JAM";
    const expected = indexed && opcodeAccess(entry) === "other" && !jam;
    assert.equal(timing.pageCross, expected, `${entry.mnemonic} ${entry.mode}`);
    assert.equal(timing.branch, entry.mode === "relative", `${entry.mnemonic} ${entry.mode}`);
  }
});

test("every opcode takes the table's cycles and puts one access on the bus per cycle", () => {
  for (const entry of OPCODE_INVENTORY) {
    const label = `$${entry.opcode.toString(16).padStart(2, "0")} ${entry.mnemonic} ${entry.mode}`;
    if (entry.mode === "relative") {
      for (const flags of [0, 1]) {
        const { cycles, bus } = run([entry.opcode, 0x00], (cpu) => { cpu.n = cpu.v = cpu.c = cpu.z = flags; });
        assert.ok(cycles === 2 || cycles === 3, label);
        assert.equal(bus.length, cycles, label);
      }
      continue;
    }
    const plain = run([entry.opcode, ...operands(entry, false)], prepare(false));
    assert.equal(plain.cycles, OPCODE_CYCLES[entry.opcode].base, label);
    assert.equal(plain.bus.length, plain.cycles, label);
    if (OPCODE_CYCLES[entry.opcode].pageCross) {
      const crossed = run([entry.opcode, ...operands(entry, true)], prepare(true));
      assert.equal(crossed.cycles, OPCODE_CYCLES[entry.opcode].base + 1, `${label} across a page`);
      assert.equal(crossed.bus.length, crossed.cycles, `${label} across a page`);
    } else if (["absoluteX", "absoluteY", "indirectY"].includes(entry.mode)) {
      const crossed = run([entry.opcode, ...operands(entry, true)], prepare(true));
      assert.equal(crossed.cycles, OPCODE_CYCLES[entry.opcode].base, `${label} across a page`);
      assert.equal(crossed.bus.length, crossed.cycles, `${label} across a page`);
    }
  }
});

test("a taken branch costs one more cycle, and two when it crosses a page", () => {
  const branches = OPCODE_INVENTORY.filter((entry) => entry.mode === "relative");
  assert.equal(branches.length, 8);
  for (const entry of branches) {
    const results = [0, 1].map((flags) => run([entry.opcode, 0x20], (cpu) => { cpu.n = cpu.v = cpu.c = cpu.z = flags; }, 0x20f0));
    const taken = results.filter((r) => r.cpu.pc === 0x2112);
    const notTaken = results.filter((r) => r.cpu.pc === 0x20f2);
    assert.equal(taken.length, 1, entry.mnemonic);
    assert.equal(notTaken.length, 1, entry.mnemonic);
    assert.equal(taken[0].cycles, 4, `${entry.mnemonic} taken across a page`);
    assert.equal(taken[0].bus.length, 4, entry.mnemonic);
    assert.equal(notTaken[0].cycles, 2, entry.mnemonic);
    const near = run([entry.opcode, 0x05], (cpu) => { cpu.n = cpu.v = cpu.c = cpu.z = taken[0].cpu.n; });
    assert.equal(near.cycles, 3, `${entry.mnemonic} taken on the same page`);
    const back = run([entry.opcode, 0xfe], (cpu) => { cpu.n = cpu.v = cpu.c = cpu.z = taken[0].cpu.n; });
    assert.equal(back.cpu.pc, CODE, `${entry.mnemonic} backwards`);
  }
});

test("the bus callback sees the instruction fetch, the operand access and the dummy accesses of a read-modify-write", () => {
  const read = run([0xad, 0x34, 0x12], (cpu, mem) => { mem[0x1234] = 0x77; });
  assert.deepEqual(read.bus, [
    { address: 0x2000, data: 0xad, isWrite: false },
    { address: 0x2001, data: 0x34, isWrite: false },
    { address: 0x2002, data: 0x12, isWrite: false },
    { address: 0x1234, data: 0x77, isWrite: false },
  ]);
  const inc = run([0xee, 0x34, 0x12], (cpu, mem) => { mem[0x1234] = 0x41; });
  assert.deepEqual(inc.bus.slice(3), [
    { address: 0x1234, data: 0x41, isWrite: false },
    { address: 0x1234, data: 0x41, isWrite: true },
    { address: 0x1234, data: 0x42, isWrite: true },
  ]);
  const store = run([0x9d, 0xff, 0x12], (cpu) => { cpu.a = 0x55; cpu.x = 1; });
  assert.deepEqual(store.bus.slice(3), [
    { address: 0x1200, data: 0, isWrite: false },
    { address: 0x1300, data: 0x55, isWrite: true },
  ]);
});

test("the read and write hooks see the operand accesses; the bus can be attached later", () => {
  const mem = new Uint8Array(0x10000);
  mem.set([0xad, 0x00, 0xd0, 0xee, 0x00, 0xd0, 0x48], CODE);
  const writes = [];
  const cpu = new Cpu6502(mem, { read: (address) => (address === 0xd000 ? 0x09 : undefined), write: (address, value) => writes.push([address, value]) });
  cpu.pc = CODE;
  cpu.step();
  assert.equal(cpu.a, 0x09);
  cpu.step();
  assert.deepEqual(writes, [[0xd000, 0x0a]]); // 0x09 + 1, written once
  const seen = [];
  cpu.bus = (address, data, isWrite) => seen.push([address, data, isWrite]);
  cpu.step();
  assert.deepEqual(seen, [[0x2006, 0x48, false], [0x2007, mem[0x2007], false], [0x01fd, 0x09, true]]);
  assert.deepEqual(writes, [[0xd000, 0x0a]], "stack pushes are not hooked");
});

test("decimal mode ADC gives the BCD sum for every pair of BCD operands", () => {
  const bcd = (n) => ((n / 10) | 0) * 16 + (n % 10);
  const mem = new Uint8Array(0x10000);
  mem.set([0x69, 0x00], CODE);
  const cpu = new Cpu6502(mem);
  for (let a = 0; a < 100; a++) {
    for (let b = 0; b < 100; b++) {
      for (const carry of [0, 1]) {
        cpu.pc = CODE; cpu.d = 1; cpu.c = carry; cpu.a = bcd(a); mem[CODE + 1] = bcd(b);
        cpu.step();
        const sum = a + b + carry;
        assert.equal(cpu.a, bcd(sum % 100), `${a}+${b}+${carry}`);
        assert.equal(cpu.c, sum > 99 ? 1 : 0, `${a}+${b}+${carry} carry`);
      }
    }
  }
});

test("decimal mode SBC gives the BCD difference for every pair of BCD operands", () => {
  const bcd = (n) => ((n / 10) | 0) * 16 + (n % 10);
  const mem = new Uint8Array(0x10000);
  mem.set([0xe9, 0x00], CODE);
  const cpu = new Cpu6502(mem);
  for (let a = 0; a < 100; a++) {
    for (let b = 0; b < 100; b++) {
      for (const carry of [0, 1]) {
        cpu.pc = CODE; cpu.d = 1; cpu.c = carry; cpu.a = bcd(a); mem[CODE + 1] = bcd(b);
        cpu.step();
        const diff = a - b - (1 - carry);
        assert.equal(cpu.a, bcd(((diff % 100) + 100) % 100), `${a}-${b}-${1 - carry}`);
        assert.equal(cpu.c, diff >= 0 ? 1 : 0, `${a}-${b} carry`);
      }
    }
  }
});

test("decimal mode ADC and SBC set N, V and Z the NMOS way", () => {
  const adc = (a, v, c) => {
    const { cpu } = run([0x69, v], (cpu) => { cpu.d = 1; cpu.a = a; cpu.c = c; });
    return [cpu.a, cpu.c, cpu.n, cpu.v, cpu.z];
  };
  assert.deepEqual(adc(0x79, 0x00, 1), [0x80, 0, 1, 1, 0]);
  assert.deepEqual(adc(0x99, 0x01, 0), [0x00, 1, 1, 0, 0], "N follows the intermediate $A0, Z the binary sum $9A");
  assert.deepEqual(adc(0x50, 0x50, 0), [0x00, 1, 1, 1, 0]);
  assert.deepEqual(adc(0x58, 0x46, 1), [0x05, 1, 1, 1, 0], "N and V follow the intermediate $A5");
  const sbc = (a, v, c) => {
    const { cpu } = run([0xe9, v], (cpu) => { cpu.d = 1; cpu.a = a; cpu.c = c; });
    return [cpu.a, cpu.c, cpu.n, cpu.z];
  };
  assert.deepEqual(sbc(0x00, 0x01, 1), [0x99, 0, 1, 0], "N follows the binary difference $FF");
  assert.deepEqual(sbc(0x46, 0x12, 1), [0x34, 1, 0, 0]);
  assert.deepEqual(sbc(0x40, 0x13, 1), [0x27, 1, 0, 0]);
});

test("binary ADC and SBC are unchanged when the decimal flag is clear", () => {
  const { cpu: a } = run([0x69, 0x01], (cpu) => { cpu.a = 0x09; });
  assert.equal(a.a, 0x0a);
  const { cpu: s } = run([0xe9, 0x01], (cpu) => { cpu.a = 0x10; cpu.c = 1; });
  assert.equal(s.a, 0x0f);
});

test("BRK pushes pc+2 and the status with B set, takes the IRQ vector and RTI returns after the padding byte", () => {
  const mem = new Uint8Array(0x10000);
  mem[CODE] = 0x00;
  mem[0xfffe] = 0x00; mem[0xffff] = 0x40;
  mem[0x4000] = 0x40; // RTI
  const cpu = new Cpu6502(mem);
  cpu.pc = CODE; cpu.sp = 0xff; cpu.i = 0; cpu.c = 1; cpu.d = 1;
  cpu.step();
  assert.equal(cpu.cycles, 7);
  assert.equal(cpu.pc, 0x4000);
  assert.equal(cpu.sp, 0xfc);
  assert.deepEqual([mem[0x1ff], mem[0x1fe], mem[0x1fd]], [0x20, 0x02, 0x39], "pc high, pc low, status with B and bit 5, C and D");
  assert.equal(cpu.i, 1);
  cpu.step();
  assert.equal(cpu.cycles, 13);
  assert.equal(cpu.pc, CODE + 2);
  assert.equal(cpu.sp, 0xff);
  assert.equal(cpu.i, 0);
  assert.equal(cpu.c, 1);
});

test("irq() enters the handler in 7 cycles with B clear, and is ignored while the I flag is set", () => {
  const mem = new Uint8Array(0x10000);
  mem[0xfffe] = 0x00; mem[0xffff] = 0x50;
  mem[0x5000] = 0x40;
  const bus = [];
  const cpu = new Cpu6502(mem, { bus: (address, data, isWrite) => bus.push([address, data, isWrite]) });
  cpu.pc = 0x1234; cpu.sp = 0xff; cpu.i = 1; cpu.z = 1;
  assert.equal(cpu.irq(), 0);
  assert.equal(cpu.pc, 0x1234);
  assert.equal(bus.length, 0);
  cpu.i = 0;
  assert.equal(cpu.irq(), 7);
  assert.equal(cpu.cycles, 7);
  assert.equal(bus.length, 7);
  assert.deepEqual(bus.slice(2, 5).map(([address, data, isWrite]) => [address, data, isWrite]), [[0x1ff, 0x12, true], [0x1fe, 0x34, true], [0x1fd, 0x22, true]]);
  assert.equal(cpu.pc, 0x5000);
  assert.equal(cpu.i, 1);
  cpu.step();
  assert.equal(cpu.pc, 0x1234);
  assert.equal(cpu.i, 0, "RTI restores the pushed I flag");
  assert.equal(cpu.z, 1);
});

test("nmi() ignores the I flag and takes the NMI vector", () => {
  const mem = new Uint8Array(0x10000);
  mem[0xfffa] = 0x34; mem[0xfffb] = 0x12;
  const cpu = new Cpu6502(mem);
  cpu.pc = 0x4321; cpu.sp = 0xff; cpu.i = 1;
  assert.equal(cpu.nmi(), 7);
  assert.equal(cpu.pc, 0x1234);
  assert.equal(cpu.sp, 0xfc);
  assert.deepEqual([mem[0x1ff], mem[0x1fe]], [0x43, 0x21]);
  assert.equal(mem[0x1fd] & 0x10, 0, "B is clear in the pushed status");
});

test("a JAM opcode stops the CPU until the flag is cleared; call() reports it", () => {
  for (const op of [0x02, 0x12, 0x22, 0x32, 0x42, 0x52, 0x62, 0x72, 0x92, 0xb2, 0xd2, 0xf2]) {
    const { cpu, cycles, bus } = run([op, 0xea]);
    assert.equal(cpu.jammed, true, `$${op.toString(16)}`);
    assert.equal(cpu.jamOpcode, op);
    assert.equal(cpu.pc, CODE);
    assert.equal(cycles, 2);
    assert.equal(bus.length, 2);
    const stepsBefore = cpu.steps;
    cpu.step();
    assert.equal(cpu.steps, stepsBefore, "a jammed CPU does not execute");
    assert.equal(cpu.pc, CODE);
    assert.equal(cpu.irq(), 0);
    assert.equal(cpu.nmi(), 0);
  }
  const mem = new Uint8Array(0x10000);
  mem.set([0xea, 0x02], 0x3000);
  assert.throws(() => new Cpu6502(mem).call(0x3000), /CPU jammed by opcode \$02 at \$3001/);
  const cpu = new Cpu6502(mem);
  cpu.jammed = true; cpu.jamOpcode = 2; cpu.pc = CODE;
  cpu.jammed = false;
  mem[CODE] = 0xea;
  cpu.step();
  assert.equal(cpu.pc, CODE + 1);
});

test("call() returns the cycles of a subroutine and the stack it used", () => {
  const mem = new Uint8Array(0x10000);
  mem.set([0xa9, 0x05, 0x20, 0x00, 0x31, 0x60], 0x3000); // lda #5 / jsr $3100 / rts
  mem.set([0x48, 0x68, 0x60], 0x3100); // pha / pla / rts
  const cpu = new Cpu6502(mem);
  assert.equal(cpu.call(0x3000), 2 + 6 + 3 + 4 + 6 + 6);
  assert.equal(cpu.lastStackDepth, 5);
});

test("undocumented read-modify-write opcodes combine the shift or step with the accumulator operation", () => {
  let r = run([0x07, 0x40], (cpu, mem) => { cpu.a = 0x01; mem[0x40] = 0x81; }); // SLO
  assert.deepEqual([r.mem[0x40], r.cpu.a, r.cpu.c], [0x02, 0x03, 1]);
  r = run([0x27, 0x40], (cpu, mem) => { cpu.a = 0xff; cpu.c = 1; mem[0x40] = 0x40; }); // RLA
  assert.deepEqual([r.mem[0x40], r.cpu.a, r.cpu.c], [0x81, 0x81, 0]);
  r = run([0x47, 0x40], (cpu, mem) => { cpu.a = 0xff; mem[0x40] = 0x03; }); // SRE
  assert.deepEqual([r.mem[0x40], r.cpu.a, r.cpu.c], [0x01, 0xfe, 1]);
  r = run([0x67, 0x40], (cpu, mem) => { cpu.a = 0x10; cpu.c = 1; mem[0x40] = 0x02; }); // RRA: ror 0x02 with carry in = 0x81, c=0, then adc
  assert.deepEqual([r.mem[0x40], r.cpu.a, r.cpu.c], [0x81, 0x91, 0]);
  r = run([0xc7, 0x40], (cpu, mem) => { cpu.a = 0x10; mem[0x40] = 0x11; }); // DCP: 0x11-1 = 0x10, equal to A
  assert.deepEqual([r.mem[0x40], r.cpu.z, r.cpu.c], [0x10, 1, 1]);
  r = run([0xe7, 0x40], (cpu, mem) => { cpu.a = 0x10; cpu.c = 1; mem[0x40] = 0x04; }); // ISC: 0x05, A - 5
  assert.deepEqual([r.mem[0x40], r.cpu.a, r.cpu.c], [0x05, 0x0b, 1]);
});

test("undocumented load, store and immediate opcodes", () => {
  let r = run([0xa7, 0x40], (cpu, mem) => { mem[0x40] = 0x80; }); // LAX
  assert.deepEqual([r.cpu.a, r.cpu.x, r.cpu.n], [0x80, 0x80, 1]);
  r = run([0x87, 0x40], (cpu) => { cpu.a = 0xf0; cpu.x = 0x3c; }); // SAX
  assert.equal(r.mem[0x40], 0x30);
  r = run([0x0b, 0x80], (cpu) => { cpu.a = 0xff; }); // ANC copies N to C
  assert.deepEqual([r.cpu.a, r.cpu.c, r.cpu.n], [0x80, 1, 1]);
  r = run([0x4b, 0x0f], (cpu) => { cpu.a = 0xff; }); // ALR
  assert.deepEqual([r.cpu.a, r.cpu.c], [0x07, 1]);
  r = run([0xcb, 0x01], (cpu) => { cpu.a = 0x0f; cpu.x = 0x07; }); // AXS: (A&X) - imm, no borrow
  assert.deepEqual([r.cpu.x, r.cpu.c], [0x06, 1]);
  r = run([0xeb, 0x01], (cpu) => { cpu.a = 0x05; cpu.c = 1; }); // SBC #imm, second encoding
  assert.equal(r.cpu.a, 0x04);
  r = run([0x8b, 0xff], (cpu) => { cpu.a = 0x00; cpu.x = 0xff; }); // XAA
  assert.equal(r.cpu.a, 0xee);
  r = run([0xbb, 0x00, 0x30], (cpu, mem) => { cpu.y = 0; cpu.sp = 0xf0; mem[0x3000] = 0x3c; }); // LAS
  assert.deepEqual([r.cpu.a, r.cpu.x, r.cpu.sp], [0x30, 0x30, 0x30]);
  r = run([0x1a]); // NOP implied
  assert.equal(r.cpu.pc, CODE + 1);
});

test("ARR in binary and decimal mode", () => {
  let r = run([0x6b, 0xff], (cpu) => { cpu.a = 0xc0; cpu.c = 0; });
  assert.deepEqual([r.cpu.a, r.cpu.c, r.cpu.v, r.cpu.n], [0x60, 1, 0, 0]);
  r = run([0x6b, 0xff], (cpu) => { cpu.a = 0xff; cpu.c = 1; });
  assert.deepEqual([r.cpu.a, r.cpu.c, r.cpu.v, r.cpu.n], [0xff, 1, 0, 1]);
  r = run([0x6b, 0xff], (cpu) => { cpu.a = 0x99; cpu.c = 1; cpu.d = 1; });
  assert.deepEqual([r.cpu.a, r.cpu.c], [0x22, 1]);
  r = run([0x6b, 0x11], (cpu) => { cpu.a = 0x11; cpu.c = 0; cpu.d = 1; });
  assert.deepEqual([r.cpu.a, r.cpu.c], [0x08, 0]);
});

test("unstable stores AND the register with the high address byte plus one, and use the result as high byte when the index crosses a page", () => {
  let r = run([0x9c, 0x00, 0x20], (cpu) => { cpu.y = 0xff; cpu.x = 0x10; }); // SHY $2000,X, no crossing: value = Y & $21
  assert.equal(r.mem[0x2010], 0x21);
  r = run([0x9c, 0xf8, 0x20], (cpu) => { cpu.y = 0x0f; cpu.x = 0x10; }); // crosses to $2108: value $01 becomes the high byte
  assert.equal(r.mem[0x0108], 0x01);
  assert.equal(r.mem[0x2108], 0);
  r = run([0x9e, 0x00, 0x20], (cpu) => { cpu.x = 0xff; cpu.y = 0x10; }); // SHX $2000,Y
  assert.equal(r.mem[0x2010], 0x21);
  r = run([0x9f, 0x00, 0x20], (cpu) => { cpu.a = 0xff; cpu.x = 0x0f; cpu.y = 0x10; }); // AHX $2000,Y
  assert.equal(r.mem[0x2010], 0x0f & 0x21);
  r = run([0x93, 0x40], (cpu, mem) => { cpu.a = 0xff; cpu.x = 0xff; cpu.y = 0x01; mem[0x40] = 0x00; mem[0x41] = 0x20; }); // AHX ($40),Y
  assert.equal(r.mem[0x2001], 0x21);
  r = run([0x9b, 0x00, 0x20], (cpu) => { cpu.a = 0xf3; cpu.x = 0x3f; cpu.y = 0x10; }); // TAS
  assert.deepEqual([r.cpu.sp, r.mem[0x2010]], [0x33, 0x21 & 0x33]);
});

test("PHP, PLA and PLP move the status through the stack, and JMP (indirect) wraps within its page", () => {
  const mem = new Uint8Array(0x10000);
  mem.set([0x08, 0x68, 0x28, 0x6c, 0xff, 0x30], 0x3000); // php / pla / plp / jmp ($30ff)
  mem[0x30ff] = 0x10; mem[0x3000] = 0x08; // the high byte of the pointer comes from $3000, not $3100
  const cpu = new Cpu6502(mem);
  cpu.pc = 0x3000; cpu.c = 1; cpu.z = 1; cpu.n = 1; cpu.v = 1;
  cpu.step();
  assert.equal(mem[0x1fd], 0xf7, "N V bit5 B I(set at reset) Z C");
  cpu.step();
  assert.equal(cpu.a, 0xf7);
  assert.equal(cpu.sp, 0xfd);
  cpu.c = cpu.z = cpu.n = cpu.v = 0;
  mem[0x1fe] = 0x83; // N, Z, C
  cpu.sp = 0xfd;
  cpu.step();
  assert.deepEqual([cpu.n, cpu.v, cpu.z, cpu.c, cpu.i], [1, 0, 1, 1, 0]);
  cpu.step();
  assert.equal(cpu.pc, 0x0810);
  assert.equal(cpu.status(false) & 0x10, 0);
});

test("the cycles of a fixed instruction sequence equal the VICE 3.10 cycle delta recorded in the fixture", async () => {
  const { readFileSync } = await import("node:fs");
  const { assemblyToPrg } = await import("../src/assembler.js");
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/vice-cycle-delta.json", import.meta.url), "utf8"));
  assert.match(fixture.viceVersion, /^VICE 3\.10/);
  const prg = assemblyToPrg(fixture.source);
  assert.equal(Buffer.from(prg).toString("hex"), fixture.prgHex, "the source assembles to the recorded bytes");
  assert.equal(fixture.cycleDelta, ((fixture.second.LIN - fixture.first.LIN + 312) % 312) * 63 + fixture.second.CYC - fixture.first.CYC);
  const mem = new Uint8Array(0x10000);
  mem.set(prg.subarray(2), fixture.loadAddress);
  const cpu = new Cpu6502(mem);
  cpu.pc = fixture.startAddress;
  const before = cpu.cycles;
  let guard = 0;
  while (cpu.pc !== fixture.endAddress) {
    cpu.step();
    assert.ok(++guard < 10000, "the sequence ends");
  }
  assert.equal(cpu.cycles - before, fixture.cycleDelta);
});

test("call() of a trivial RTS routine reports 6 cycles and exactly 6 bus events", () => {
  const mem = new Uint8Array(0x10000);
  mem[0x3000] = 0x60;
  const events = [];
  const cpu = new Cpu6502(mem, { bus: (address, data, isWrite) => events.push([address, data, isWrite]) });
  assert.equal(cpu.call(0x3000), 6);
  assert.equal(events.length, 6);
  assert.ok(cpu.bus, "the bus callback is restored");
});
