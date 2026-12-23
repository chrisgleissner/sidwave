// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// SIDWave 1.8 compile: `player.steady_writes`. The player normally writes a register as soon as it knows its value, so the
// time of a write within the call depends on what the voices before it had to do. An attack that is about as long as
// the note then sometimes reaches its peak and sometimes does not. With `steady_writes` the player calculates into a copy of the
// registers in memory, and the next call sends the whole copy first. Every register is then written at the same time in
// every call, one call later.

import type { WriteOrder } from "../sidwave.js";
import { steadyRegate } from "./regate.js";

/** Registers of one SID that the player writes. */
const REGISTERS = 25;
/**
 * `player.gate_first` without `steady_writes`: the code of a voice writes the control register before the envelope. The
 * envelope counter of the SID runs at the release rate until the gate goes on. When a slower release is written before the
 * gate, the counter can pass the value at which a faster attack looks for it, and the attack comes up to 33 ms late.
 */
export function gateFirst(code: string): string {
  const own = "  lda v_ad,x\n  sta $D405,y\n  lda v_sr,x\n  sta $D406,y\n  lda v_ctrl,x\n  sta $D404,y\n";
  const base = "  iny\n  lda v_ad,x\n  sta (sid_io),y\n  iny\n  lda v_sr,x\n  sta (sid_io),y\n  dey\n  dey\n  lda v_ctrl,x\n  sta (sid_io),y";
  if (code.split(own).length + code.split(base).length !== 3) throw new Error("SIDWAVE player code changed: the envelope writes of a voice were not found once");
  return code.replace(own, "  lda v_ctrl,x\n  sta $D404,y\n  lda v_ad,x\n  sta $D405,y\n  lda v_sr,x\n  sta $D406,y\n")
    .replace(base, "  lda v_ctrl,x\n  sta (sid_io),y\n  iny\n  lda v_ad,x\n  sta (sid_io),y\n  iny\n  lda v_sr,x\n  sta (sid_io),y");
}

/** Cycles per call for `sids` chips, with `gap` cycles from one voice to the next. */
export function steadyWritesCycles(sids: number, gap = 0): number {
  return 20 + sids * (REGISTERS * 8 + 3 * 17) + Math.max(0, gap - VOICE_CYCLES) * (3 * sids - 1);
}

const hex = (value: number): string => `$${value.toString(16).toUpperCase().padStart(4, "0")}`;

/** Cycles that the writes of a voice take at least. */
const VOICE_CYCLES = 47;

/** Code that takes `cycles` cycles, from 2 on, and leaves A and Y alone; `label` is its own. */
export function delay(cycles: number, label: string): string {
  if (cycles < 2) return "";
  let turns = Math.min(255, Math.floor((cycles - 1) / 5)), left = cycles - 5 * turns - 1;
  if (turns < 2) { turns = 0; left = cycles; } else if (left === 1) { turns -= 1; left += 5; }
  const loop = turns ? `  ldx #${turns}\n${label}:\n  dex\n  bne ${label}\n` : "";
  if (left > 255) return loop + delay(left, `${label}_more`);
  return `${loop}${left % 2 ? "  bit $24\n" : ""}${"  nop\n".repeat((left - 3 * (left % 2)) / 2)}`;
}

/** Calls per second above which the player leaves out writes that change nothing. */
export const HURRIED_CALLS = 200;

/** Rewrites the complete player code; `addresses` are the base addresses of the SIDs in the order of the chip tables. */
export function steadyWrites(asm: string, addresses: readonly number[], regate = false, gate: boolean | "release" = false, last = false, order: WriteOrder = [1, 2, 3, "filter"], hurry = true, gap = 0): string {
  const controlFirst = gate === true;
  const once = (code: string, from: string, to: string): string => {
    if (code.split(from).length !== 2) throw new Error(`SIDWAVE player code changed: the steady write patch point ${JSON.stringify(from)} was not found once`);
    return code.replace(from, () => to);
  };
  let code = asm.replace(/^( {2}j(?:sr|mp)) play$/gm, "$1 play_steady");
  if (code === asm) throw new Error("SIDWAVE player code changed: no caller of the play routine was found");
  // With `gate_first: release` the gate goes off before the envelope changes. Which order is right depends on the tune: the
  // counter of the envelope runs at the rate that is set at that moment, and one that passes the period of the next rate
  // makes the release begin 33 ms late. Both ways through this code take the same time.
  const release = (address: number, copy: number, id: string): string => `  lda sid_copy+${copy + 4}\n  lsr\n  bcs gated_${id}\n  asl\n  sta ${hex(address + 4)} ; steady\n  jmp released_${id}\ngated_${id}:\n  nop\n  nop\n  nop\n  nop\nreleased_${id}:\n`;
  const write = (chip: number, register: number): string => `  lda sid_copy+${chip * REGISTERS + register}\n  sta ${hex(addresses[chip]! + register)} ; steady\n`;
  const before = (chip: number, voice: number): string => `${regate ? steadyRegate(chip, voice) : ""}${gate !== "release" ? "" : release(addresses[chip]! + 7 * voice, chip * REGISTERS + 7 * voice, `${chip}_${7 * voice + 6}`)}`;
  // The code of `flattenVoices` tells which voices had an event. The envelope of the others is already in the SID, and a player
  // in a hurry leaves it out. Any other one writes every register in every call: two SIDs that play the same noise stay in step
  // only when the time between their writes is always the same.
  const events = hurry && asm.includes("\nv_env: "), still = hurry && asm.includes("\nv_volume: ");
  const voiceWrites = (chip: number, voice: number): string => {
    const envelope = `${before(chip, voice)}${(controlFirst ? [4, 5, 6] : [6, 5]).map((register) => write(chip, 7 * voice + register)).join("")}`, id = 3 * chip + voice;
    // With `gate_last` the gate comes about 50 cycles behind the envelope instead of 16. An attack that counts to 32 has then
    // been missed by the counter of the envelope and begins 33 ms late, as in tunes that write their registers in this order.
    const rest = (last ? [3, 2, 1, 0, 4] : events || !controlFirst ? [4, 3, 2, 1, 0] : [3, 2, 1, 0]).map((register) => write(chip, 7 * voice + register)).join("");
    return `${events ? `  lda v_env+${id}\n  beq env_sent${id}\n  lda #0\n  sta v_env+${id}\n${envelope}env_sent${id}:\n` : envelope}${rest}`;
  };
  const common = (chip: number): string => [21, 22, 23, 24].map((register) => write(chip, register)).join("");
  const voice = (part: number): string => voiceWrites(Math.floor((part - 1) / 3), (part - 1) % 3);
  const parts = order.length > 4 ? order.flatMap((part) => part !== "filter" ? [part] : still ? [] : addresses.map((_, chip) => -chip))
    : addresses.flatMap((_, chip) => order.flatMap((part) => part !== "filter" ? [3 * chip + part] : still ? [] : [-chip]));
  // Numbers from 1 are voices, the others are the filter and the volume of a SID. With `write_gap` the player waits behind a
  // voice, for less when a filter is written before the next voice.
  const voiceCycles = 40 + (events ? 7 : 16 + (regate ? 7 : 0) + (gate === "release" ? 17 : 0));
  const send = parts.map((part, i) => {
    if (part < 1) return common(-part);
    const next = parts.findIndex((other, k) => k > i && other > 0);
    return voice(part) + (gap && next > 0 ? delay(gap - voiceCycles - 32 * (next - i - 1), `voice_gap${part}`) : "");
  }).join("");
  const shared = still ? `  lda v_volume\n  beq volume_sent\n  lda #0\n  sta v_volume\n${addresses.map((_, chip) => common(chip)).join("")}volume_sent:\n` : "";

  const writes = order[0] === "filter" ? shared + send : send + shared;

  // `global_table`, `player.start` and `player.init` write a SID by its address. Init also has to reach the copy.
  code = code.replace(/^ {2}sta \$([0-9A-F]{4})( ; init| ; start)?$/gm, (line, digits: string, kind?: string) => {
    const address = Number.parseInt(digits, 16);
    const sid = addresses.findIndex((base) => address >= base && address < base + REGISTERS);
    if (sid < 0) return line;
    const copy = `  sta sid_copy+${sid * REGISTERS + address - addresses[sid]!}`;
    if (kind === " ; init") return `${line}\n${copy}`;
    // A write of `player.start` is no event of the voice.
    const register = (address - addresses[sid]!) % REGISTERS, voice = 3 * sid + Math.floor(register / 7);
    const mark = register >= 21 ? still ? "\n  inc v_volume" : "" : events && register % 7 >= 5 ? `\n  inc v_env+${voice}` : "";
    return copy + mark;
  });
  // The play routine follows. Where it switches the memory itself, the writes go behind that, which switches once per call.
  const banked = "\nplay:\n  lda $01\n  pha\n  lda #$36\n  sta $01\n", bank = banked.slice("\nplay:\n".length);
  code = code.includes(banked) ? once(code, banked, `\nplay_steady:\n${bank}${writes}`)
    : once(code, "\nplay:\n", `\nplay_steady:\n${bank}${writes}  pla\n  sta $01\nplay:\n`);

  // Init and the end of a song that plays once write the SID itself and the copy; everything else writes the copy.
  code = once(code, "ini_chips:\n  jsr chip_base\n", "ini_chips:\n  jsr chip_sid\n");
  code = code.replace(/^finish_chip:\n {2}jsr chip_base\n[\s\S]*?^ {2}bne finish_chip\n/m, (loop) =>
    `${loop.replace(/finish_chip/g, "finish_copy")}  ldx #0\n${loop.replace("jsr chip_base", "jsr chip_sid")}`);
  code = once(code, "ini_state:\n", `ini_state:\n  lda #0\n  ldx #${addresses.length * REGISTERS}\nini_copy:\n  sta sid_copy-1,x\n  dex\n  bne ini_copy\n`);
  const volume = "  lda chip_volume,x\n  ldy #$18\n  sta (sid_io),y\n";
  // With the volume ramp the SIDs start silent, like the cleared copy, and init has no volume write.
  code = code.replace(`${volume}  inx\n`, () => `${volume}  jsr chip_base\n${volume}  inx\n`);
  code = once(code, "\nchip_base:\n", "\nchip_base:\n  lda sid_copy_lo,x\n  sta sid_io\n  lda sid_copy_hi,x\n  sta sid_io+1\n  rts\nchip_sid:\n");
  const pointers = (part: string) => addresses.map((_, i) => `  .byte ${part}(sid_copy+${i * REGISTERS})`).join("\n");
  return once(code, "\nchip_index: .res 1\n", `\nsid_copy_lo:\n${pointers("<")}\nsid_copy_hi:\n${pointers(">")}\nsid_copy: .res ${addresses.length * REGISTERS}\nchip_index: .res 1\n`);
}
