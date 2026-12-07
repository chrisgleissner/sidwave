// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.

import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { parseSidwave, SidwaveValidationError, type ParsedSidwave } from "./sidwave.js";
import { compileSidwaveToPrg, compileSidwaveToSid, validateSidwavePsidMap, type CompileResult, type EffectSummary } from "./sidwaveCompiler.js";
import { SIDWAVE_SCORE_RESOURCES, readSidwaveExample } from "./sidwaveExamples.js";
import { createImportResolver } from "./sidwaveLibs.js";
import { formatFinding, isInfoCode, type SidwaveFinding } from "./sidwaveLint.js";
import type { SidwaveFileReader, SidwaveReadOptions, SidwaveUsedLibrary } from "./sidwavePcm.js";

/**
 * Whole-score operations behind the `sidwave` command line. The command line only translates arguments and
 * output; everything it does is one of these functions.
 */

export type SidwaveOutputFormat = "prg" | "sid";

/**
 * A reader for `file:` sample sources that serves only files below `root` or one of `allowedDirs`.
 * Symbolic links are resolved first, so a link that points outside is refused.
 */
export function confinedFileReader(root: string, allowedDirs: readonly string[] = []): SidwaveFileReader {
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
 * Read options for a score. With `scoreFile`, the score's `imports` are resolved relative to that file (SIDWave 1.4
 * asset libraries), confined to its directory and `allowedDirs`.
 */
export function confinedReadOptions(root: string, allowedDirs: readonly string[] = [], scoreFile?: string): SidwaveReadOptions {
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
  /** SIDWave 1.4: the number of songs of a document with `songs`. */
  songs?: number;
}

export function describeSidwave(doc: ParsedSidwave): ScoreDescription {
  return { version: doc.version, title: doc.song.title, mode: doc.song.mode, voices: doc.voices.length, sids: doc.sids.length, ...(doc.songs ? { songs: doc.songs.length } : {}) };
}

/** The path and message of a validation failure, or undefined for any other error. */
export function validationFailure(error: unknown): { path: string; message: string } | undefined {
  return error instanceof SidwaveValidationError ? { path: error.path, message: error.message } : undefined;
}

export interface CompileSummary {
  format: SidwaveOutputFormat;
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
  /** SIDWave 1.4, a score with `imports`: the libraries it uses, so licence obligations are visible. */
  libraries?: SidwaveUsedLibrary[];
  /** SIDWave 1.4, a score with `effects`: the address of the `sfx` entry and the effects with their indexes. */
  sfxAddress?: number;
  effects?: EffectSummary[];
  /** SIDWave 1.7, a score with the Ultimate Audio sampler: the bank and the pitch and cycle figures. */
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
  format?: SidwaveOutputFormat;
  loop?: boolean;
  song?: number;
  /** SIDWave 1.7: `off` leaves the Ultimate Audio sampler voices out (the SID-only program); needed for a PSID of such a score. */
  sampler?: "on" | "off";
  /** SIDWave 1.7: see {@link SidwaveCompileOptions.samplerOriginBeats}. */
  samplerOriginBeats?: number;
}

export function compileSidwaveBytes(doc: ParsedSidwave, options: CompileBytesOptions = {}): CompiledScore {
  const format = options.format ?? "prg";
  if (options.sampler === "off" && doc.sampler) {
    const { sampler: _sampler, ...rest } = doc;
    doc = rest;
  }
  // Refuse a PSID of a sampler score before compiling it.
  if (format === "sid" && doc.sampler) validateSidwavePsidMap(doc);
  const result = compileSidwaveToPrg(doc, { ...(options.loop === undefined ? {} : { loop: options.loop }), ...(options.song === undefined ? {} : { song: options.song }),
    ...(options.samplerOriginBeats === undefined ? {} : { samplerOriginBeats: options.samplerOriginBeats }) });
  const bytes = format === "sid" ? compileSidwaveToSid(doc, result.prg, { startSong: result.startSong ?? 0 }).sid : result.prg;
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
    warnings: result.warnings,
    ...(doc.libraries ? { libraries: doc.libraries } : {}),
    ...(result.effects ? { sfxAddress: result.sfxAddress, effects: result.effects } : {}),
    ...(ua ? { sampler: { load: ua.load, base: ua.base, bankBytes: ua.bank.bytes.length, embeddedBytes: ua.embeddedBytes,
      definitions: ua.bank.entries.length, worstCents: ua.worstCents, worstCyclesPerCall: ua.worstCyclesPerCall } } : {}),
  };
  return { bytes, summary, result };
}

export interface LintReport {
  findings: SidwaveFinding[];
  /** Findings that are not informational notes. */
  actionable: number;
  formatted: string[];
}

export function lintSidwave(doc: ParsedSidwave, options: { loop?: boolean } = {}): LintReport {
  const result = compileSidwaveToPrg(doc, options.loop === undefined ? {} : { loop: options.loop });
  const findings = result.lint ?? [];
  return { findings, actionable: findings.filter((f) => !isInfoCode(f.code)).length, formatted: findings.map(formatFinding) };
}

export interface ExampleInfo { name: string; title: string; style: string }

export function listSidwaveExamples(): ExampleInfo[] {
  return SIDWAVE_SCORE_RESOURCES.map(({ name, title, style }) => ({ name, title, style }));
}

export function isExampleName(name: string): name is (typeof SIDWAVE_SCORE_RESOURCES)[number]["name"] {
  return SIDWAVE_SCORE_RESOURCES.some((example) => example.name === name);
}

export function readExampleScore(name: string): string {
  if (!isExampleName(name)) throw new Error(`unknown example "${name}"`);
  return readSidwaveExample(name);
}
