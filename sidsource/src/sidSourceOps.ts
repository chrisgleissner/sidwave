// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDSource Player Exception.

import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { parseSidSource, SidSourceValidationError, type ParsedSidSource } from "./sidsource.js";
import { compileSidSourceToPrg, compileSidSourceToSid, planSidSourceSidExport, type CompileResult, type EffectSummary } from "./sidSourceCompiler.js";
import { SIDSOURCE_SCORE_RESOURCES, readSidSourceExample } from "./sidSourceExamples.js";
import { createImportResolver } from "./sidSourceLibs.js";
import { formatFinding, isInfoCode, type SidSourceFinding } from "./sidSourceLint.js";
import type { SidExportNote, SidExportOptions } from "./sidV5.js";
import type { SidSourceFileReader, SidSourceReadOptions, SidSourceUsedLibrary } from "./sidSourcePcm.js";

/**
 * Whole-score operations behind the `sidsource` command line. The command line only translates arguments and
 * output; everything it does is one of these functions.
 */

export type SidSourceOutputFormat = "prg" | "sid";

/**
 * A reader for `file:` sample sources that serves only files below `root` or one of `allowedDirs`.
 * Symbolic links are resolved first, so a link that points outside is refused.
 */
export function confinedFileReader(root: string, allowedDirs: readonly string[] = []): SidSourceFileReader {
  const roots = [root, ...allowedDirs].map((dir) => realpathSync(resolve(dir)));
  return (file) => {
    const target = realpathSync(resolve(root, file));
    if (!roots.some((dir) => isInside(dir, target))) {
      throw new Error(`${file} is outside the allowed directories (${roots.join(", ")}); pass --allow-dir to permit it`);
    }
    return readFileSync(target);
  };
}

function isInside(dir: string, target: string): boolean {
  const rel = relative(dir, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Read options for a score. With `scoreFile`, the score's `imports` are resolved relative to that file (SIDSource 1.4
 * asset libraries), confined to its directory and `allowedDirs`.
 */
export function confinedReadOptions(root: string, allowedDirs: readonly string[] = [], scoreFile?: string): SidSourceReadOptions {
  return {
    readFile: confinedFileReader(root, allowedDirs),
    ...(scoreFile === undefined ? {} : { imports: createImportResolver({ file: scoreFile, allowedDirs }) }),
  };
}

export interface ScoreDescription {
  version: string;
  title: string;
  mode: string;
  voices: number;
  sids: number;
  /** SIDSource 1.4: the number of songs of a document with `songs`. */
  songs?: number;
}

export function describeSidSource(doc: ParsedSidSource): ScoreDescription {
  return { version: doc.version, title: doc.song.title, mode: doc.song.mode, voices: doc.voices.length, sids: doc.sids.length, ...(doc.songs ? { songs: doc.songs.length } : {}) };
}

/** The path and message of a validation failure, or undefined for any other error. */
export function validationFailure(error: unknown): { path: string; message: string } | undefined {
  return error instanceof SidSourceValidationError ? { path: error.path, message: error.message } : undefined;
}

export interface CompileSummary {
  format: SidSourceOutputFormat;
  /** Size of the output file in bytes. */
  outputBytes: number;
  /** Size of the PRG the player and streams are compiled into (the PSID body). */
  prgBytes: number;
  /** Total bytes of the per-voice command streams. */
  streamBytes: number;
  loadAddress: number;
  entryAddress: number;
  initAddress: number;
  playAddress: number;
  endAddress: number;
  sidCount: number;
  durationSeconds: number;
  totalFrames: number;
  framesPerSecond: number;
  loop: boolean;
  worstCaseCyclesPerCall: number;
  lintFindings: number;
  warnings: string[];
  /** A SID file: its header version, the address of each SID, and what the file changes or cannot hold. */
  sidExport?: { version: number; sids: Array<{ id: string; address: number }>; notes: SidExportNote[] };
  /** SIDSource 1.4, a score with `imports`: the libraries it uses, so licence obligations are visible. */
  libraries?: SidSourceUsedLibrary[];
  /** SIDSource 1.4, a score with `effects`: the address of the `sfx` entry and the effects with their indexes. */
  sfxAddress?: number;
  effects?: EffectSummary[];
  /** SIDSource 1.7, a score with the Ultimate Audio sampler: the bank and the pitch and cycle figures. */
  sampler?: {
    load: "embed" | "external";
    /** REU offset of the bank. */
    base: number;
    bankBytes: number;
    embeddedBytes: number;
    definitions: number;
    worstCents: number;
    worstCyclesPerCall: number;
  };
}

export interface CompiledScore {
  bytes: Buffer;
  summary: CompileSummary;
  result: CompileResult;
}

export interface CompileBytesOptions {
  format?: SidSourceOutputFormat;
  loop?: boolean;
  song?: number;
  /** SIDSource 1.7: `off` leaves the Ultimate Audio sampler voices out (the SID-only program); needed for a PSID of such a score. */
  sampler?: "on" | "off";
  /** SIDSource 1.7: see {@link SidSourceCompileOptions.samplerOriginBeats}. */
  samplerOriginBeats?: number;
  /** `format: "sid"`: the header version and how the SIDs of the score map to it. */
  sid?: SidExportOptions;
  /** Reproduce the SID header of a historical preservation bundle. */
  historicalHeaderCredits?: boolean;
}

export function compileSidSourceBytes(doc: ParsedSidSource, options: CompileBytesOptions = {}): CompiledScore {
  const format = options.format ?? "prg";
  if (options.sampler === "off" && doc.sampler) {
    const { sampler: _sampler, ...rest } = doc;
    doc = rest;
  }
  // The plan refuses a score that no SID file can hold, and gives each SID its address in the file, before the compile.
  const plan = format === "sid" ? planSidSourceSidExport(doc, options.sid) : undefined;
  if (plan) doc = plan.doc;
  const result = compileSidSourceToPrg(doc, { ...(options.loop === undefined ? {} : { loop: options.loop }), ...(options.song === undefined ? {} : { song: options.song }),
    ...(options.samplerOriginBeats === undefined ? {} : { samplerOriginBeats: options.samplerOriginBeats }) });
  const bytes = format === "sid" ? compileSidSourceToSid(doc, result.prg, { startSong: result.startSong ?? 0, plan, ...(options.historicalHeaderCredits ? { historicalHeaderCredits: true } : {}) }).sid : result.prg;
  const ua = result.sampler;
  const summary: CompileSummary = {
    format,
    outputBytes: bytes.length,
    prgBytes: result.prg.length,
    streamBytes: result.streamBytes.reduce((sum, n) => sum + n, 0),
    loadAddress: result.loadAddress,
    entryAddress: result.entryAddress,
    initAddress: result.initAddress,
    playAddress: result.playAddress,
    endAddress: result.endAddress,
    sidCount: doc.sids.length,
    durationSeconds: result.durationSeconds,
    totalFrames: result.totalFrames,
    framesPerSecond: result.framesPerSecond,
    loop: options.loop ?? true,
    worstCaseCyclesPerCall: result.worstCaseCyclesPerCall,
    lintFindings: (result.lint ?? []).length,
    warnings: [...result.warnings, ...(plan ? plan.notes.map(({ code, message }) => `${code}: ${message}`)
      : doc.song.copyright === undefined ? [] : ["SID-COPYRIGHT: PRG output has no copyright field"])],
    ...(plan ? { sidExport: { version: plan.v5 ? 5 : bytes.readUInt16BE(4), sids: doc.sids.map(({ id, address }) => ({ id, address })), notes: plan.notes } } : {}),
    ...(doc.libraries ? { libraries: doc.libraries } : {}),
    ...(result.effects ? { sfxAddress: result.sfxAddress, effects: result.effects } : {}),
    ...(ua ? { sampler: { load: ua.load, base: ua.base, bankBytes: ua.bank.bytes.length, embeddedBytes: ua.embeddedBytes,
      definitions: ua.bank.entries.length, worstCents: ua.worstCents, worstCyclesPerCall: ua.worstCyclesPerCall } } : {}),
  };
  return { bytes, summary, result };
}

export interface LintReport {
  findings: SidSourceFinding[];
  /** Findings that are not informational notes. */
  actionable: number;
  formatted: string[];
}

export function lintSidSource(doc: ParsedSidSource, options: { loop?: boolean } = {}): LintReport {
  const findings = doc.features19 ? doc.findings19 ?? []
    : compileSidSourceToPrg(doc, options.loop === undefined ? {} : { loop: options.loop }).lint ?? [];
  return { findings, actionable: findings.filter((f) => !isInfoCode(f.code)).length, formatted: findings.map(formatFinding) };
}

export interface ExampleInfo { name: string; title: string; style: string }

export function listSidSourceExamples(): ExampleInfo[] {
  return SIDSOURCE_SCORE_RESOURCES.map(({ name, title, style }) => ({ name, title, style }));
}

export function isExampleName(name: string): name is (typeof SIDSOURCE_SCORE_RESOURCES)[number]["name"] {
  return SIDSOURCE_SCORE_RESOURCES.some((example) => example.name === name);
}

export function readExampleScore(name: string): string {
  if (!isExampleName(name)) throw new Error(`unknown example "${name}"`);
  return readSidSourceExample(name);
}
