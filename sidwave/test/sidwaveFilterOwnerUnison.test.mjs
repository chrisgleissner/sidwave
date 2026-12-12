// A unison or echo copy is arranged on its own SID. When the source voice's instrument has a filter table and another
// SID has a filter.owner, that copy's SID has no owner. The player must not index its voice arrays with the unowned
// marker $FF, which wrote into the voice streams and made other voices play wrong notes or run away.
import test from "#test/runner";
import assert from "#test/assert";
import { parseSidwave } from "../src/sidwave.ts";
import { compileSidwaveToPrg } from "../src/sidwaveCompiler.ts";
import { Cpu6502 } from "6502-toolkit/cpu6502";

const score = (follower) => `sidwave: "1.6"
title: Unowned follower
tempo: 120
cpu: turbo
sids:
  - { id: sid1, address: "$D400", filter: { owner: v1, route: [1] } }
  - { id: sid2, address: "$D420" }
  - { id: sid3, address: "$D440" }
instruments:
  pad: { waveform: saw, adsr: [0, 4, 12, 4], filtertable: [{ cutoff: 300, resonance: 4, frames: 4 }, { add: 40, frames: 4 }, { add: -40, frames: 4 }] }
  lead: { waveform: pulse, adsr: [0, 2, 10, 2] }
voices:
  - { id: 1, instrument: pad, patterns: { a: { length: 1, groove: "C3 - - - E3 - - - G3 - - - E3 - - -" } } }
  - { id: 2, instrument: lead, patterns: { b: { length: 1, groove: "C5 D5 E5 G5 C5 D5 E5 G5 A4 B4 C5 D5 E5 D5 C5 B4" } } }
  - { id: 7, instrument: lead, patterns: { c: { length: 1, groove: "G4 - A4 - B4 - C5 - D5 - C5 - B4 - A4 -" } } }
${follower ? "  - { id: 4, unison: { voice: 1, detune: 7 } }\n" : ""}timeline:
  - { bars: 4, layers: { v1: a, v2: b, v7: c } }
`;

/** Runs init and `calls` play calls; returns the SID writes per chip base and every write to the player's own image. */
function run(text, calls = 300) {
  const compiled = compileSidwaveToPrg(parseSidwave(text), { loop: true });
  const mem = new Uint8Array(0x10000);
  mem.set(compiled.prg.subarray(2), compiled.loadAddress);
  mem[0xea31] = 0x60;
  mem[0x02a6] = 1;
  const sid = { sid1: [], sid2: [], sid3: [] };
  const streamStart = compiled.endAddress - compiled.streamBytes.reduce((a, b) => a + b, 0);
  const streamWrites = [];
  let call = 0;
  const cpu = new Cpu6502(mem, { write(address, value) {
    if (address >= streamStart && address < compiled.endAddress) streamWrites.push([call, address]);
    if (address >= 0xd400 && address < 0xd420) sid.sid1.push([call, address, value]);
    else if (address >= 0xd420 && address < 0xd440) sid.sid2.push([call, address, value]);
    else if (address >= 0xd440 && address < 0xd460) sid.sid3.push([call, address, value]);
  } });
  cpu.call(compiled.initAddress, {}, 50_000_000);
  for (; call < calls; call++) cpu.call(compiled.playAddress, {}, 5_000_000);
  return { sid, streamWrites };
}

test("a unison follower on a SID without filter.owner does not disturb the voices of the other SIDs", () => {
  const without = run(score(false));
  const withFollower = run(score(true));
  assert.deepEqual(withFollower.streamWrites, [], "no write into the voice streams");
  assert.deepEqual(withFollower.sid.sid3, without.sid.sid3, "voice 7 on SID 3");
  const sid1Voices = (writes) => writes.filter(([, address]) => address >= 0xd400 && address <= 0xd414);
  assert.deepEqual(sid1Voices(withFollower.sid.sid1), sid1Voices(without.sid.sid1), "voices 1 and 2 on SID 1");
});

test("a unison follower on a SID without filter.owner plays the filter table of its instrument", () => {
  const { sid } = run(score(true));
  const cutoffHigh = new Set(sid.sid2.filter(([, address]) => address === 0xd436).map(([, , value]) => value));
  assert.ok(cutoffHigh.size >= 2, `cutoff of SID 2 takes ${[...cutoffHigh]} (expected the table to move it)`);
});
