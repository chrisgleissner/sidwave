// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDSource Player Exception.

import { traceDocument } from "./compose/trace.js";
import { parseSidSource, SIDSOURCE_LATEST_VERSION, SIDSOURCE_VERSION, type ParsedSidSource } from "./sidsource.js";
import type { SidSourceReadOptions } from "./sidSourcePcm.js";
import { compileSidSourceToPrg, type CompileResult } from "./sidSourceCompiler.js";

function equal<T extends Uint8Array | Uint32Array | Int32Array>(a: T | undefined, b: T | undefined): boolean {
  if (!a || !b) return a === b;
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

interface ScoreVersionOptions {
  readOptions?: SidSourceReadOptions;
  loop?: boolean;
  baseline?: CompileResult;
}

/** Prefer the current writer header only when the old and new players produce the same writes on every call. */
export function upgradeScoreVersion(text: string, options?: ScoreVersionOptions): string {
  return preferredScoreVersion(text, options).text;
}

/** Return the parsed score and reuse the checked player when the version changes. */
export function preferredScoreVersion(text: string, options: ScoreVersionOptions = {}): {
  text: string;
  doc?: ParsedSidSource;
  compiled?: CompileResult;
} {
  const header = /^sidsource:[ \t]*(["']?)1\.7\1(?=[ \t]*(?:#|\r?$))/m;
  const candidate = text.replace(header, (_header, quote: string) => `sidsource: ${quote}${SIDSOURCE_LATEST_VERSION}${quote}`);
  if (candidate === text) return { text };
  let before: ParsedSidSource | undefined;
  try {
    before = parseSidSource(text, options.readOptions);
    if (before.version !== SIDSOURCE_VERSION) return { text, doc: before };
    const after = parseSidSource(candidate, options.readOptions);
    const compileOptions = options.loop === undefined ? {} : { loop: options.loop };
    const a = options.baseline ?? compileSidSourceToPrg(before, compileOptions);
    const b = compileSidSourceToPrg(after, compileOptions);
    if (equal(a.prg, b.prg) && equal(a.sampler?.bank.bytes, b.sampler?.bank.bytes)) return { text: candidate, doc: after, compiled: b };
    if (a.sampler || b.sampler || before.songs) return { text, doc: before };
    const left = traceDocument(before, { compiled: a });
    const right = traceDocument(after, { compiled: b });
    if (a.durationSeconds === b.durationSeconds && equal(left.initWrites, right.initWrites) &&
      equal(left.starts, right.starts) && equal(left.writes, right.writes)) return { text: candidate, doc: after, compiled: b };
  } catch {
    // A score that cannot be compiled in both versions cannot be checked here.
  }
  return before ? { text, doc: before } : { text };
}
