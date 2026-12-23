#!/usr/bin/env node
// Measures how much `sidwave replica` reports for a change that no listener notices: the tune compared with itself when
// every player call starts up to 320 cycles late (about what screen DMA and interrupt latency do on a real machine).
// Usage: node scripts/calibrate-replica.mjs <file.sid> [seconds] [mask, default 63: 5 cycles per count]
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const [file, seconds = "10", mask = "63"] = process.argv.slice(2);
if (!file) throw new Error("usage: calibrate-replica.mjs <file.sid> [seconds] [mask]");
const sid = readFileSync(file);
const offset = sid.readUInt16BE(6);
const play = sid.readUInt16BE(12);
if (!play) throw new Error("the tune installs its own interrupt; the jitter needs a play address");
const inline = sid.readUInt16BE(8) === 0;
const load = inline ? sid.readUInt16LE(offset) : sid.readUInt16BE(8);
const at = load + sid.length - offset - (inline ? 2 : 0);
const seed = at + 23;
const word = (v) => [v & 255, v >> 8];
// lda seed; asl; bcc +2; eor #$1d; sta seed; and #mask; tax; inx; dex; bne -3; jmp play
const code = [0xad, ...word(seed), 0x0a, 0x90, 2, 0x49, 0x1d, 0x8d, ...word(seed), 0x29, Number(mask), 0xaa, 0xe8, 0xca, 0xd0, 0xfd, 0x4c, ...word(play), 0xea, 0xea];
const out = Buffer.concat([sid, Buffer.from([...code, 0x5a])]);
if (out.length - offset + load > 0xffff) throw new Error("no room behind the tune");
out.writeUInt16BE(at, 12);
const target = join(mkdtempSync(join(tmpdir(), "sidwave-calibrate-")), "jitter.sid");
writeFileSync(target, out);
const bin = fileURLToPath(new URL("../dist/bin.js", import.meta.url));
const run = spawnSync("node", [bin, "replica", file, target, "--seconds", seconds], { encoding: "utf8" });
process.stdout.write(run.stdout + run.stderr);
