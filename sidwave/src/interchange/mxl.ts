// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// Compressed MusicXML (.mxl): a zip archive whose META-INF/container.xml names the score file. Only stored and deflate
// entries are read, with node:zlib and no other dependency. The archive is read in memory; no entry is ever written to disk.

import { crc32, inflateRawSync } from "node:zlib";
import { InterchangeInputError } from "./errors.js";
import { child, childrenOf, parseXml } from "./xml.js";

export class MxlError extends InterchangeInputError {
  constructor(message: string) { super(message); this.name = "MxlError"; }
}

export interface MxlLimits {
  /** Largest size of the score file after decompression. Default 16 MiB. */
  maxScoreBytes?: number;
  /** Largest number of entries in the archive. Default 1024. */
  maxEntries?: number;
}

interface ZipEntry { name: string; method: number; flags: number; compressed: number; size: number; crc: number; offset: number }

const u16 = (b: Uint8Array, at: number): number => b[at]! | (b[at + 1]! << 8);
const u32 = (b: Uint8Array, at: number): number => (b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16) | (b[at + 3]! << 24)) >>> 0;

/** True when the bytes start like a zip archive (local file header). */
export const isZip = (bytes: Uint8Array): boolean => bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4;

function centralDirectory(bytes: Uint8Array, maxEntries: number): ZipEntry[] {
  // The end-of-central-directory record is within the last 22 + 65535 bytes (a comment can follow it).
  let eocd = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at--) {
    if (u32(bytes, at) === 0x06054b50) { eocd = at; break; }
  }
  if (eocd < 0) throw new MxlError("the .mxl file is not a valid zip archive (no end-of-central-directory record)");
  const count = u16(bytes, eocd + 10);
  const size = u32(bytes, eocd + 12);
  const offset = u32(bytes, eocd + 16);
  if (u16(bytes, eocd + 4) !== 0 || u16(bytes, eocd + 6) !== 0) throw new MxlError("the .mxl archive spans several disks, which is not supported");
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) throw new MxlError("zip64 .mxl archives are not supported");
  if (count > maxEntries) throw new MxlError(`the .mxl archive has ${count} entries; the limit is ${maxEntries}`);
  if (offset + size > eocd) throw new MxlError("the central directory of the .mxl archive is out of range");
  const entries: ZipEntry[] = [];
  let at = offset;
  for (let i = 0; i < count; i++) {
    if (at + 46 > bytes.length || u32(bytes, at) !== 0x02014b50) throw new MxlError("the central directory of the .mxl archive is damaged");
    const nameLength = u16(bytes, at + 28);
    const extraLength = u16(bytes, at + 30);
    const commentLength = u16(bytes, at + 32);
    if (at + 46 + nameLength > bytes.length) throw new MxlError("the central directory of the .mxl archive is damaged");
    entries.push({
      name: Buffer.from(bytes.subarray(at + 46, at + 46 + nameLength)).toString("utf8").replace(/\\/g, "/"),
      flags: u16(bytes, at + 8), method: u16(bytes, at + 10), crc: u32(bytes, at + 16), compressed: u32(bytes, at + 20), size: u32(bytes, at + 24), offset: u32(bytes, at + 42),
    });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function extract(bytes: Uint8Array, entry: ZipEntry, maxBytes: number): Uint8Array {
  if (entry.flags & 1) throw new MxlError(`the .mxl entry ${entry.name} is encrypted, which is not supported`);
  if (entry.size > maxBytes) throw new MxlError(`the .mxl entry ${entry.name} is ${entry.size} bytes uncompressed; the limit is ${maxBytes}`);
  if (entry.offset + 30 > bytes.length || u32(bytes, entry.offset) !== 0x04034b50) throw new MxlError(`the local header of the .mxl entry ${entry.name} is damaged`);
  const start = entry.offset + 30 + u16(bytes, entry.offset + 26) + u16(bytes, entry.offset + 28);
  if (start + entry.compressed > bytes.length) throw new MxlError(`the data of the .mxl entry ${entry.name} is cut off`);
  const raw = bytes.subarray(start, start + entry.compressed);
  let data: Uint8Array;
  if (entry.method === 0) data = raw;
  else if (entry.method === 8) {
    try { data = inflateRawSync(raw, { maxOutputLength: maxBytes }); } catch (error) {
      const code = (error as { code?: string }).code;
      throw new MxlError(code === "ERR_BUFFER_TOO_LARGE" ? `the .mxl entry ${entry.name} is larger than ${maxBytes} bytes after decompression` : `the .mxl entry ${entry.name} does not inflate (${(error as Error).message})`);
    }
  } else throw new MxlError(`the .mxl entry ${entry.name} uses compression method ${entry.method}; only stored (0) and deflate (8) are supported`);
  if (data.length !== entry.size || crc32(data) !== entry.crc) throw new MxlError(`the .mxl entry ${entry.name} does not match its recorded size and checksum`);
  return data;
}

/** Path inside the archive with a leading `./` or `/` removed, for comparison. */
const normalise = (name: string): string => name.replace(/^(?:\.?\/)+/, "");

/**
 * Returns the bytes of the score file of a compressed MusicXML archive. The file is the first `rootfile` of
 * META-INF/container.xml; without a container the first .xml or .musicxml entry outside META-INF is used.
 */
export function readMxl(bytes: Uint8Array, limits: MxlLimits = {}): Uint8Array {
  const maxBytes = limits.maxScoreBytes ?? 16 * 1024 * 1024;
  const entries = centralDirectory(bytes, limits.maxEntries ?? 1024);
  const byName = new Map(entries.map((e) => [normalise(e.name), e]));
  let target: ZipEntry | undefined;
  const container = byName.get("META-INF/container.xml");
  if (container) {
    const root = parseXml(Buffer.from(extract(bytes, container, 1024 * 1024)).toString("utf8"));
    const rootfiles = child(root, "rootfiles");
    const first = rootfiles ? childrenOf(rootfiles, "rootfile")[0] : undefined;
    const path = first?.attrs["full-path"];
    if (!path) throw new MxlError("META-INF/container.xml of the .mxl archive names no rootfile");
    target = byName.get(normalise(path.replace(/\\/g, "/")));
    if (!target) throw new MxlError(`META-INF/container.xml names ${path}, which is not in the .mxl archive`);
  } else {
    target = entries.find((e) => /\.(?:xml|musicxml)$/i.test(e.name) && !normalise(e.name).startsWith("META-INF/"));
    if (!target) throw new MxlError("the .mxl archive has no META-INF/container.xml and no .xml or .musicxml file");
  }
  return extract(bytes, target, maxBytes);
}
