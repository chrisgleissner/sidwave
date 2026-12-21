// Runs a SID-Wizard module in SID-Wizard's own player. The exporter program of a local SID-Wizard checkout (exporter.asm) is
// assembled with 64tass in a temporary directory; its routines that prepare a loaded module and point the player at it are then
// called in a 6502 emulator, and the prepared memory becomes a PSID. Nothing from the checkout is committed or copied into the
// repository. The assembled program is cached in the temp directory.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { Cpu6502 } from "6502-toolkit/cpu6502";
import { writeSidFile } from "../../src/sidFile.ts";
import { toolPath } from "./differentialTools.mjs";

const SRC = path.join(toolPath("SIDWAVE_SIDWIZARD_DIR"), "native/sources");

const have64tass = () => { try { execFileSync("64tass", ["--version"], { stdio: "ignore" }); return true; } catch { return false; } };

/** True when the SID-Wizard sources and the 64tass assembler are there. */
export const haveSwmPlayer = () => fs.existsSync(path.join(SRC, "exporter.asm")) && have64tass();

/** The exporter program for `sids` SID chips: its memory image and its labels. */
export function buildSwmPlayer(sids = 1) {
  const dir = path.join(os.tmpdir(), "sidwave-swm-player");
  const out = path.join(dir, `exporter${sids}.prg`), labels = path.join(dir, `exporter${sids}.txt`);
  if (!fs.existsSync(out) || !fs.existsSync(labels)) {
    fs.mkdirSync(dir, { recursive: true });
    // Assembled in a copy: the sources write next to themselves and the checkout stays unchanged.
    const work = fs.mkdtempSync(path.join(dir, "src-"));
    fs.cpSync(SRC, work, { recursive: true });
    execFileSync("64tass", ["--dump-labels", "-C", "-a", "-Wno-deprecated", "-DEMULATOR=0", "-DTUI_ONLY=0", "-DOSCILLOSCOPE_SHOWS_ALL_CHANNELS=0", "-D", `SID_AMOUNT=${sids}`, "-D", "SFX_SUPPORT=0",
      "-D", "SLOWDOWN_SUPP=0", "-D", "SWP_EXPORT=0", "-D", "SWversion='1.9'", "-o", `${out}.tmp`, "-l", labels, "exporter.asm"], { cwd: work, stdio: "ignore" });
    fs.renameSync(`${out}.tmp`, out);
    fs.rmSync(work, { recursive: true, force: true });
  }
  const label = new Map();
  for (const line of fs.readFileSync(labels, "utf8").split("\n")) {
    const m = /^\S+:\d+:\d+: (\S+)\s*=\s*(\$[0-9a-f]+|\d+)$/i.exec(line.trim());
    if (m) label.set(m[1], m[2].startsWith("$") ? parseInt(m[2].slice(1), 16) : Number(m[2]));
  }
  return { prg: fs.readFileSync(out), label };
}

function call(cpu, address, a = 0) {
  cpu.mem[0x01ff] = 0xff; cpu.mem[0x01fe] = 0xfe; cpu.sp = 0xfd; cpu.pc = address; cpu.a = a;
  for (let i = 0; i < 20_000_000; i++) { if (cpu.pc === 0xffff) return; cpu.step(); }
  throw new Error(`the SID-Wizard routine at $${address.toString(16)} does not return`);
}

/** The memory of a C64 that holds the player with `swm` (the bytes of an .swm or .sws file) prepared for playing. */
function prepare(swm, sids) {
  const { prg, label } = buildSwmPlayer(sids);
  const at = (name) => { const v = label.get(name); if (v === undefined) throw new Error(`the SID-Wizard sources have no label ${name}`); return v; };
  const mem = new Uint8Array(65536);
  mem.set(prg.subarray(2), prg[0] | (prg[1] << 8));
  // A module file starts with its load address; the exporter loads the rest to MUSICDATA.
  const data = swm.subarray(2);
  mem.set(data, at("MUSICDATA"));
  const end = at("MUSICDATA") + data.length;
  mem[at("compzptr")] = end & 255; mem[at("compzptr") + 1] = end >> 8;
  // The editor passes the address of the second SID to its exporter in memory.
  if (sids > 1) { mem[at("SID2add")] = 0x20; mem[at("SID2add") + 1] = 0xd4; }
  const cpu = new Cpu6502(mem);
  // The module names its player variant (normal, medium, light, extra or bare); the exporter copies it to the player address.
  call(cpu, at("altplayers.CopyPlayer"), data[at("DRIVERTYPE_POS")]);
  call(cpu, at("preparetunedata"));
  const last = mem[at("compzptr")] | (mem[at("compzptr") + 1] << 8);
  call(cpu, at("setplayer"));
  return { mem, cpu, last, start: at("PLAYERADDR") };
}

/** A PSID that plays the module, called once per frame. */
export function psidFromSwm(swm, { sids = 1, clock = "PAL" } = {}) {
  const { mem, last, start } = prepare(swm, sids);
  return Buffer.from(writeSidFile({
    magic: "PSID", version: sids > 1 ? 3 : 2, ...(sids > 1 ? { secondSidAddress: 0xd420 } : {}), loadAddress: start, initAddress: start, playAddress: start + 3, songs: 1, startSong: 1, speed: 0,
    name: "swm", author: "", released: "", clock, payload: mem.subarray(start, last + 16),
  }, { strict: false }));
}

/** The SID registers ($D400 to $D43F) after each of `calls` player calls. */
export function swmPlayerCalls(swm, calls, { sids = 1 } = {}) {
  const { mem, cpu, start } = prepare(swm, sids);
  call(cpu, start);
  return Array.from({ length: calls }, () => { call(cpu, start + 3); return Uint8Array.from(mem.subarray(0xd400, 0xd440)); });
}
