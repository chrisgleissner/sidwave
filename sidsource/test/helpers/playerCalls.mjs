// SPDX-License-Identifier: GPL-2.0-or-later
// Plays a score as a PRG, as a PSID and as a game build, and gives the registers at the end of each player call.
import assert from "#test/assert";
import { compileSidSourceBytes } from "../../src/sidSourceOps.js";
import { compileSidSource } from "../../src/sidSourceGame.js";
import { parseSidSource } from "../../src/sidsource.js";
import { Cpu } from "./sidSourceEmulator.mjs";

const SIDS = [0xd400, 0xd420];

function run(image, load, init, play, calls, song) {
  const mem = new Uint8Array(0x10000);
  mem.set(image, load);
  mem[1] = 0x37;
  const sids = SIDS.map(() => new Uint8Array(25));
  const cpu = new Cpu(mem, { write(address, value) {
    const sid = SIDS.findIndex((base) => address >= base && address < base + 25);
    if (sid >= 0) sids[sid][address - SIDS[sid]] = value;
  } });
  cpu.call(init, song);
  return Array.from({ length: calls }, () => { cpu.call(play); return sids.map((registers) => [...registers]); });
}

/** Registers of each call, [call][sid][register]. Call 0 is the call in which the first entry starts. `song` counts from 0. */
export function playerCalls(raw, count, song = 0) {
  const doc = parseSidSource({ cpu: "turbo", ...raw, player: { soft_start: false, ...raw.player } });
  const prg = Buffer.from(compileSidSourceBytes(doc, { format: "prg" }).bytes);
  const sid = Buffer.from(compileSidSourceBytes(doc, { format: "sid" }).bytes), body = sid.subarray(sid.readUInt16BE(6));
  const game = compileSidSource(doc, { target: "game", origin: 0x1000 });
  const played = run(prg.subarray(2), prg.readUInt16LE(0), 0x0810, 0x0813, count, song);
  assert.deepEqual(run(body.subarray(2), body.readUInt16LE(0), sid.readUInt16BE(10), sid.readUInt16BE(12), count, song), played);
  assert.deepEqual(run(game.combined, game.combinedOrigin, 0x1000, 0x1003, count, song), played);
  return played;
}

/** Values of voice 1 to 3 of a SID in each call. */
export const voiceOf = (calls, voice = 1, sid = 0) => {
  const at = 7 * (voice - 1), word = (low) => calls.map((call) => call[sid][at + low] | call[sid][at + low + 1] << 8);
  return { frequency: word(0), pulse: word(2), control: calls.map((call) => call[sid][at + 4]) };
};
export const cutoffOf = (calls, sid = 0) => calls.map((call) => call[sid][21] | call[sid][22] << 3);
