// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// Reader for the file format of the Compute! Sidplayer (".mus", and the second-chip part ".str"). The layout is taken
// from the published descriptions of the format (Compute!'s Music System for the C64, the CGSC format notes and the
// header checks of the libsidplayfp loader); no player code is read or reproduced. This module only decodes the bytes
// into commands. Their meaning (durations, phrases, repeats, state) is in musImport.ts.

import { InterchangeInputError } from "./errors.js";

export class MusError extends InterchangeInputError {
  constructor(message: string, yaml?: string) { super(message, yaml); this.name = "MusError"; }
}

/** The command that ends every voice stream: the two bytes 01 4F. */
export const MUS_HALT = [0x01, 0x4f] as const;
const HEADER = 8;
/** The smallest valid file: load address, three lengths and three halt words. */
const MIN_FILE = HEADER + 6;

/** How long a note lasts. A fraction is a part of a whole note; the others take the length from a command. */
export type MusLength =
  | { kind: "fraction"; denominator: number; dots: 0 | 1 | 2; triplet: boolean }
  | { kind: "utility" }
  | { kind: "utilityVoice" }
  | { kind: "absolute" };

export type MusOp =
  /** `midi` is undefined for a rest. */
  | { op: "note"; midi?: number; length: MusLength; tie: boolean }
  | { op: "cmd"; name: string; value: number };

export interface MusVoiceData { bytes: Uint8Array; ops: MusOp[] }
/** One file of the format: three voice streams and the text lines. */
export interface MusBody { loadAddress: number; voices: MusVoiceData[]; text: string[]; /** Offset after the body (after the text terminator). */ end: number }
/** A song: one body for a MUS file, two bodies for a stereo song (MUS and STR). */
export interface MusFile { parts: MusBody[] }

const SEMITONE = [0, 0, 2, 4, 5, 7, 9, 11];
const DENOMINATOR = [0, 0, 1, 2, 4, 8, 16, 32];

function decodeNote(b1: number, b2: number): MusOp {
  const code = (b1 >> 2) & 7;
  const dot = (b1 & 0x20) !== 0, wide = (b1 & 0x80) !== 0;
  let length: MusLength;
  if (code >= 2) length = { kind: "fraction", denominator: DENOMINATOR[code]!, dots: dot && wide ? 2 : dot ? 1 : 0, triplet: wide && !dot };
  else if (code === 1) length = dot ? { kind: "utilityVoice" } : { kind: "utility" };
  else length = dot ? { kind: "fraction", denominator: 64, dots: 0, triplet: false } : { kind: "absolute" };
  const step = b2 & 7;
  const tie = (b1 & 0x40) !== 0;
  if (step === 0) return { op: "note", length, tie };
  const octave = 7 - ((b2 >> 3) & 7);
  const accidental = b2 >> 6;
  // 10 natural, 01 sharp, 11 flat; 00 is a double sharp on C, D, F and G and a double flat on E, A and B.
  const shift = accidental === 2 ? 0 : accidental === 1 ? 1 : accidental === 3 ? -1 : [1, 2, 4, 5].includes(step) ? 2 : -2;
  return { op: "note", midi: 12 * (octave + 1) + SEMITONE[step]! + shift, length, tie };
}

const SIXES = ["tem", "utl", "pnt", "hed", "flg", "ps", "fs", "vdp", "vrt", "aut", "tps", "aux", "pvd", "pvr", "max", "utv"];
/** DST: the destination 0 to 3 is coded in bits 6-4 of the second byte as 000, 010, 101 and 110, with bit 7 set. */
const DESTINATION = [0, undefined, 1, undefined, undefined, 2, 3, undefined];
const FLAGS = ["bmp", "flt", "rng", "snc", "fx", "v3off", "lfo", "pv"];

/** TPS: bit 0 is the sign, bits 3-1 the octaves, bits 7-4 the extra half steps (counted from the other end for a positive value). */
function transpose(b2: number): number {
  const negative = (b2 & 1) !== 0;
  const octaves = (b2 >> 1) & 7, half = b2 >> 4;
  return negative ? -(12 * octaves + (11 - half)) : 12 * (7 - octaves) + Math.min(11, half);
}

/** Commands whose first byte is 01. The low three bits of the second byte select the group. */
function decodeStandard(b2: number): MusOp {
  const hi = b2 >> 4, bit3 = (b2 >> 3) & 1;
  const cmd = (name: string, value: number): MusOp => ({ op: "cmd", name, value });
  switch (b2 & 7) {
    case 0: return cmd(bit3 ? "rls" : "dcy", hi);
    case 1: return cmd("rup", b2 >> 3);
    case 2: return cmd(bit3 ? "res" : "cal", hi);
    case 3:
      if (hi >= 8) return cmd(bit3 ? "cal" : "def", 16 + hi - 8);
      return cmd(FLAGS[hi]!, bit3 ? 1 : 0);
    case 4: return cmd(b2 & 0x80 ? "sus" : "atk", (b2 >> 3) & 15);
    case 5: return cmd("rdn", b2 >> 3);
    case 6: return cmd(bit3 ? "vol" : "def", hi);
    default:
      if (!bit3) return cmd(b2 & 0x10 ? "fm" : "wav", b2 >> 5);
      if (hi === 0) return cmd("tal", 0);
      if (hi === 2) return cmd("end", 0);
      if (hi === 4) return cmd("hlt", 0);
      if (hi === 1 || hi === 3 || hi === 5) return cmd("src", (b2 >> 5) & 3);
      if (hi >= 8) { const dst = DESTINATION[hi & 7]; return dst === undefined ? cmd("unknown", b2) : cmd("dst", dst); }
      return cmd("unknown", b2);
  }
}

/** Decodes one two-byte word of a voice stream. */
export function decodeWord(b1: number, b2: number): MusOp {
  const cmd = (name: string, value: number): MusOp => ({ op: "cmd", name, value });
  if ((b1 & 3) === 0) return decodeNote(b1, b2);
  if (b1 === 0x01) return b2 === 0x4f ? cmd("hlt", 0) : decodeStandard(b2);
  if ((b1 & 3) === 3) return cmd("por", ((b1 >> 2) << 8) | b2);
  if ((b1 & 3) === 1) return cmd("unknown", (b1 << 8) | b2);
  const hi = b1 >> 4;
  switch (b1 & 15) {
    case 2: return cmd("pw", (hi << 8) | b2);
    case 6: return cmd(SIXES[hi]!, hi === 10 ? transpose(b2) : hi === 5 || hi === 6 || hi === 9 ? (b2 > 127 ? b2 - 256 : b2) : hi === 0 && b2 === 0 ? 256 : b2);
    case 10: { const raw = ((b1 >> 5) << 8) | b2; return cmd("dtn", b1 & 0x10 ? raw - 2048 : raw); }
    default: // 14
      if (hi === 0) return cmd("fc", b2);
      if (hi === 4) return cmd("hld", b2);
      if (hi === 2) return cmd("rtp", b2);
      if (hi === 6) return cmd("sca", b2 > 127 ? b2 - 256 : b2);
      if ((hi & 3) === 1) return cmd("mea", ((b1 >> 6) << 8) | b2);
      if ((hi & 3) === 3) return cmd("jif", ((b1 >> 6) << 8) | b2);
      return cmd("unknown", (b1 << 8) | b2);
  }
}

/** The voice streams of a body are structurally valid: every stream is at least one word, even and ends with the halt command. */
function layout(bytes: Uint8Array, at: number): { ends: number[]; starts: number[] } | undefined {
  if (bytes.length - at < MIN_FILE) return undefined;
  const lengths = [0, 1, 2].map((i) => bytes[at + 2 + 2 * i]! | (bytes[at + 3 + 2 * i]! << 8));
  const starts: number[] = [], ends: number[] = [];
  let p = at + HEADER;
  for (const length of lengths) {
    if (length < 2 || length % 2 !== 0 || p + length > bytes.length) return undefined;
    starts.push(p); p += length; ends.push(p);
    if (bytes[p - 2] !== MUS_HALT[0] || bytes[p - 1] !== MUS_HALT[1]) return undefined;
  }
  return { starts, ends };
}

/** True when the bytes begin with a MUS or STR body: three voice streams that each end with the halt command. */
export function looksLikeMus(bytes: Uint8Array): boolean { return layout(bytes, 0) !== undefined; }

/** Uppercase PETSCII to ASCII. Colour and cursor codes are dropped. */
function petscii(line: Uint8Array): string {
  let out = "";
  for (const b of line) {
    if (b >= 0x20 && b <= 0x7e) out += String.fromCharCode(b);
    else if (b >= 0xc1 && b <= 0xda) out += String.fromCharCode(b - 0x80);
  }
  return out.replace(/\s+/g, " ").trim();
}

function readBody(bytes: Uint8Array, at: number): MusBody {
  const where = layout(bytes, at);
  if (!where) throw new MusError("not a Compute! Sidplayer file: the three voice streams do not fit the file or do not end with the halt command 01 4F");
  const voices = where.starts.map((start, i): MusVoiceData => {
    const data = bytes.subarray(start, where.ends[i]!);
    const ops: MusOp[] = [];
    for (let k = 0; k + 1 < data.length; k += 2) ops.push(decodeWord(data[k]!, data[k + 1]!));
    return { bytes: data, ops };
  });
  const text: string[] = [];
  let p = where.ends[2]!;
  let line: number[] = [];
  while (p < bytes.length && bytes[p] !== 0) {
    if (bytes[p] === 0x0d) { text.push(petscii(Uint8Array.from(line))); line = []; } else line.push(bytes[p]!);
    p++;
  }
  if (line.length) text.push(petscii(Uint8Array.from(line)));
  while (text.length && text[text.length - 1] === "") text.pop();
  return { loadAddress: bytes[at]! | (bytes[at + 1]! << 8), voices, text, end: Math.min(bytes.length, p + 1) };
}

/**
 * Reads a MUS or STR file. When the bytes hold a second body after the text of the first (the two files of a stereo
 * song written one after the other), both are returned.
 */
export function parseMus(bytes: Uint8Array): MusFile {
  const first = readBody(bytes, 0);
  const parts = [first];
  if (layout(bytes, first.end)) parts.push(readBody(bytes, first.end));
  return { parts };
}
