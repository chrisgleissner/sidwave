// The registers of up to two SIDs ($D400 to $D43F) after each play call of a PSID, from the 6502 emulator without a SID model.
import { Cpu6502 } from "6502-toolkit/cpu6502";
import { parseSidFile } from "../../src/sidFile.ts";

function call(cpu, address, a = 0) {
  cpu.mem[0x01ff] = 0xff; cpu.mem[0x01fe] = 0xfe; cpu.sp = 0xfd; cpu.pc = address; cpu.a = a; cpu.x = 0; cpu.y = 0;
  for (let i = 0; i < 5_000_000; i++) { if (cpu.pc === 0xffff) return; cpu.step(); }
  throw new Error(`the routine at $${address.toString(16)} does not return`);
}

export function sidRegisterCalls(bytes, calls) {
  const sid = parseSidFile(bytes);
  const mem = new Uint8Array(65536);
  mem.set(sid.payload, sid.loadAddress);
  const cpu = new Cpu6502(mem);
  call(cpu, sid.initAddress);
  return Array.from({ length: calls }, () => { call(cpu, sid.playAddress); return Uint8Array.from(mem.subarray(0xd400, 0xd440)); });
}

/** Per voice (0 to 5, three per SID) the notes a register trace plays: the call in which the gate opens and the semitone (MIDI) `settle` calls later. */
export function registerNotes(trace, settle = 4) {
  return Array.from({ length: 6 }, (_, voice) => {
    const at = Math.floor(voice / 3) * 0x20 + (voice % 3) * 7;
    const notes = [];
    trace.forEach((r, i) => {
      if (!(r[at + 4] & 1) || (i > 0 && trace[i - 1][at + 4] & 1)) return;
      const s = trace[Math.min(trace.length - 1, i + settle)], frequency = (s[at] | (s[at + 1] << 8)) * 985248 / 16777216;
      notes.push({ call: i, midi: Math.round(69 + 12 * Math.log2(frequency / 440)) });
    });
    return notes;
  });
}
