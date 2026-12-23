// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.

import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, resolve } from "node:path";
import { EXIT_FAILED, EXIT_OK, SidwaveOperationError, UsageError, envelope, type CliIo } from "./cliCore.js";
import type { SidClock, SidEmulation } from "./engine/types.js";
import {
  VERIFY_LEVELS, defaultHorizon, loadRoms, loadTune, readInput, readSonglengths, renderTune, traceTune, verifyTunes,
  type LoadedTune, type RunControl, type TraceFormat, type VerifyLevel, type VerifyReport,
} from "./sidwaveTools.js";
import { renderStemsCommand } from "./interchange/renderCli.js";
import { parseA1Rules } from "./verify/a1.js";

/** Flags of verify, render and trace. The parser in cli.ts hands every flag to takeRunFlag first. */
export interface RunFlags {
  /** reconstruct: recover what a listener hears, as a SIDWave 1.8 score. */
  audible?: boolean;
  song?: number;
  seconds?: number;
  level?: VerifyLevel;
  toleranceCycles?: number;
  progress?: boolean;
  maxSeconds?: number;
  maxRecords?: number;
  maxBytes?: number;
  rate?: number;
  /** render only: write one WAV per voice into a directory. */
  stems?: boolean;
  model?: "6581" | "8580";
  engine?: SidEmulation;
  clock?: SidClock;
  roms?: string;
  a1Rules?: string;
  alignCalls?: number;
  songlengths?: string;
  /** render only, SIDWave 1.7: output channels and the Ultimate Audio sampler mix. */
  channels?: 1 | 2;
  noSampler?: boolean;
  samplerGain?: number;
  samplerVolume?: number;
  samplerPan?: [number, number];
}

const FLAGS: Record<string, keyof RunFlags> = {
  "--channels": "channels", "--no-sampler": "noSampler", "--sampler-gain": "samplerGain", "--sampler-volume": "samplerVolume", "--sampler-pan": "samplerPan",
  "--song": "song", "--seconds": "seconds", "--level": "level", "--tolerance-cycles": "toleranceCycles", "--progress": "progress",
  "--max-seconds": "maxSeconds", "--max-records": "maxRecords", "--max-bytes": "maxBytes", "--rate": "rate", "--sample-rate": "rate", "--emulation": "engine", "--stems": "stems", "--model": "model",
  "--engine": "engine", "--clock": "clock", "--roms": "roms", "--a1-rules": "a1Rules", "--align-calls": "alignCalls", "--songlengths": "songlengths",
};

export function flagName(key: string): string {
  return Object.entries(FLAGS).find(([, value]) => value === key)?.[0] ?? `--${key}`;
}

function number(flag: string, text: string, rule: { integer?: boolean; min: number; max?: number; exclusiveMin?: boolean }): number {
  const value = Number(text);
  const bad = text.trim() === "" || !Number.isFinite(value) || (rule.integer && !Number.isInteger(value))
    || (rule.exclusiveMin ? value <= rule.min : value < rule.min) || (rule.max !== undefined && value > rule.max);
  if (bad) throw new UsageError(`${flag} must be ${rule.integer ? "an integer" : "a number"} ${rule.exclusiveMin ? "above" : "of at least"} ${rule.min}${rule.max === undefined ? "" : ` and at most ${rule.max}`}, not "${text}"`);
  return value;
}

function oneOf<T extends string>(flag: string, text: string, values: readonly T[]): T {
  if (!values.includes(text as T)) throw new UsageError(`${flag} must be one of ${values.join(", ")}, not "${text}"`);
  return text as T;
}

/** Consumes `arg` when it is a flag of the verification commands; `next` supplies the value of a separate argument. */
export function takeRunFlag(flags: RunFlags, arg: string, inline: string | undefined, next: () => string | undefined): boolean {
  const key = FLAGS[arg];
  if (key === undefined) return false;
  if (key === "progress" || key === "stems" || key === "noSampler") {
    if (inline !== undefined) throw new UsageError(`${arg} does not take a value`);
    flags[key] = true;
    return true;
  }
  const text = inline ?? next();
  if (text === undefined) throw new UsageError(`${arg} needs a value`);
  switch (key) {
    case "song": flags.song = number(arg, text, { integer: true, min: 1 }); break;
    case "seconds": flags.seconds = number(arg, text, { min: 0, exclusiveMin: true }); break;
    case "toleranceCycles": flags.toleranceCycles = number(arg, text, { integer: true, min: 0 }); break;
    case "alignCalls": flags.alignCalls = number(arg, text, { integer: true, min: -1000, max: 1000 }); break;
    case "maxSeconds": flags.maxSeconds = number(arg, text, { min: 0, exclusiveMin: true }); break;
    case "maxRecords": flags.maxRecords = number(arg, text, { integer: true, min: 0 }); break;
    case "maxBytes": flags.maxBytes = number(arg, text, { integer: true, min: 1 }); break;
    case "rate": flags.rate = number(arg, text, { integer: true, min: 4000 }); break;
    case "level": flags.level = oneOf(arg, text, VERIFY_LEVELS); break;
    case "model": flags.model = oneOf(arg, text, ["6581", "8580"] as const); break;
    case "engine": flags.engine = oneOf(arg, text, ["residfp", "sidlite"] as const); break;
    case "clock": flags.clock = oneOf(arg, text, ["PAL", "NTSC"] as const); break;
    case "channels": flags.channels = Number(oneOf(arg, text, ["1", "2"] as const)) as 1 | 2; break;
    case "samplerGain": flags.samplerGain = number(arg, text, { min: -60, max: 24 }); break;
    case "samplerVolume": flags.samplerVolume = number(arg, text, { integer: true, min: 0, max: 30 }); break;
    case "samplerPan": {
      const parts = text.split(",").map((part) => part.trim());
      if (parts.length !== 2) throw new UsageError(`${arg} needs two pan indexes "left,right" from 0 (Left 5) to 10 (Right 5), such as 2,8, not "${text}"`);
      flags.samplerPan = [number(arg, parts[0]!, { integer: true, min: 0, max: 10 }), number(arg, parts[1]!, { integer: true, min: 0, max: 10 })];
      break;
    }
    default: (flags as Record<string, unknown>)[key] = text;
  }
  return true;
}

export const RUN_HELP = {
  usage: `  sidwave verify   <reference.sid|score> <candidate.sid|score> [--song <n>] [--seconds <s>] [--level T0|T1|A0|A1] [--tolerance-cycles <n>] [run options]
  sidwave render   <file.sid|score> [-o <out.wav>] [--song <n>] [--seconds <s>] [--rate <hz>] [--engine residfp|sidlite] [--channels 1|2] [run options]
                   [--no-sampler] [--sampler-gain <dB>] [--sampler-volume <0-30>] [--sampler-pan <left,right>]
  sidwave render   <score> --stems [-o <dir>] [--force] [--song <n>] [--seconds <s>] [--rate <hz>] [--engine residfp|sidlite] [--model 6581|8580]
  sidwave trace    <file.sid|score> [-o <out>] [--format csv|jsonl] [--song <n>] [--seconds <s>] [run options]
`,
  commands: `  verify     Compare a candidate with a reference at increasing levels: T0 (identical register writes per player
             call), T1 (same writes within --tolerance-cycles), A0 (identical SIDLite PCM) and A1 (calibrated
             windowed audio comparison on reSIDfp). A score is compiled to a PSID first. --level is the weakest
             level that counts as a pass (default A1). Prints the highest level reached, the status of each
             level, the first difference and the horizon. Exit 0 when a level up to the requested one passes, 1
             when none does.
  render     Write 16-bit PCM as a WAV file (default <name>.wav; "-o -" writes to standard output): mono, or stereo
             for a score with the Ultimate Audio sampler, whose voices are mixed in with the firmware
             mixer settings (--sampler-volume index, default 24 = 0 dB; --sampler-pan indexes, default 5,5 = Center; 2,8 = Left 3, Right 3)
             at the level of the calibration in data/sampler/calibration.json plus --sampler-gain dB (default 0). With
             --stems (scores only) write the mix, one WAV per voice and a manifest into the directory -o (default
             <name>-stems); --sample-rate and --emulation are aliases of --rate and --engine. See doc/interchange.md.
  trace      Write the SID register writes as CSV (sid,address,value,cycle) or JSON lines to standard output, or to -o.
`,
  options: `  Run options (verify, render, trace): --progress (progress on standard error), --max-seconds <s>,
                      --max-records <n>, --max-bytes <n> (input and output size), --roms <dir> (kernal.rom, basic.rom,
                      chargen.rom), --model 6581|8580, --clock PAL|NTSC, --songlengths <file>, --a1-rules <file>,
                      --align-calls <n> (verify only: delay the candidate render by n player calls before A1; default 0).
                      Ctrl-C (SIGINT) aborts the run with exit code 5.
`,
};

function control(io: CliIo, flags: RunFlags): RunControl {
  let last = new Map<string, number>();
  return {
    ...(io.signal ? { signal: io.signal } : {}),
    ...(io.createEngine ? { createEngine: io.createEngine } : {}),
    ...(flags.maxSeconds === undefined ? {} : { maxSeconds: flags.maxSeconds }),
    ...(flags.maxRecords === undefined ? {} : { maxRecords: flags.maxRecords }),
    ...(flags.maxBytes === undefined ? {} : { maxBytes: flags.maxBytes }),
    ...(flags.progress
      ? {
        onProgress: (label: string, fraction: number) => {
          const percent = Math.floor(fraction * 10) * 10;
          if (last.get(label) === percent) return;
          last.set(label, percent);
          io.err(`progress: ${label} ${percent}%\n`);
        },
      }
      : {}),
  };
}

function rejectOld(options: CommandOptions, command: string, unsupported: Array<[keyof CommandOptions, string]>): void {
  for (const [key, flag] of unsupported) {
    const value = options[key];
    if (value !== undefined && value !== false && !(Array.isArray(value) && value.length === 0)) throw new UsageError(`${flag} does not apply to ${command}`);
  }
}

/** The part of the parsed command line these commands read. */
interface CommandOptions {
  positional: string[];
  output?: string;
  format?: string;
  loop?: boolean;
  json: boolean;
  strict: boolean;
  force: boolean;
  allowDirs: string[];
  run: RunFlags;
}

const common = (command: string, options: CommandOptions, allow: { output?: boolean; format?: boolean; force?: boolean } = {}) =>
  rejectOld(options, command, [
    ...(allow.output ? [] : [["output", "-o"] as [keyof CommandOptions, string]]),
    ...(allow.format ? [] : [["format", "--format"] as [keyof CommandOptions, string]]),
    ["loop", "--loop/--no-loop"], ["strict", "--strict"], ...(allow.force ? [] : [["force", "--force"] as [keyof CommandOptions, string]]),
  ]);

/** Flags of render that set the output channels and the Ultimate Audio sampler mix. */
const MIX_FLAGS: Array<keyof RunFlags> = ["channels", "noSampler", "samplerGain", "samplerVolume", "samplerPan"];

function reject(options: CommandOptions, command: string, keys: Array<keyof RunFlags>): void {
  for (const key of keys) if (options.run[key] !== undefined) throw new UsageError(`${flagName(key)} does not apply to ${command}`);
}

function loadInputs(io: CliIo, options: CommandOptions, files: string[]): LoadedTune[] {
  return files.map((file) => loadTune(file, { cwd: io.cwd, allowDirs: options.allowDirs, ...(options.run.maxBytes === undefined ? {} : { maxBytes: options.run.maxBytes }) }));
}

function textOf(tune: LoadedTune): string {
  return `${tune.source} (${tune.kind === "score" ? "score, compiled to PSID" : "SID file"})`;
}

function sameFile(a: string, b: string): boolean {
  const real = (p: string) => (existsSync(p) ? realpathSync(p) : resolve(p));
  return real(a) === real(b);
}

function writeOutput(io: CliIo, path: string, bytes: Uint8Array | string, inputs: string[]): void {
  if (inputs.some((input) => sameFile(path, resolve(io.cwd, input)))) throw new UsageError("the output file is an input file; refusing to overwrite it");
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
  } catch (error) {
    throw new SidwaveOperationError("input", `cannot write ${path}: ${(error as NodeJS.ErrnoException).code ?? (error as Error).message}`, { file: path });
  }
}

function formatDifference(report: VerifyReport): string[] {
  const d = report.firstDifference;
  if (!d) return [];
  const where = [
    d.timeSeconds === undefined ? undefined : `${d.timeSeconds.toFixed(3)} s`,
    d.call === undefined ? undefined : `call ${d.call}`,
    d.sid === undefined ? undefined : `SID ${d.sid + 1}`,
    d.voice === undefined ? undefined : `voice ${d.voice}`,
    d.register === undefined ? undefined : `register $${d.register.toString(16).padStart(2, "0")}`,
  ].filter(Boolean).join(", ");
  const values = d.expected !== undefined || d.observed !== undefined ? `; expected ${d.expected ?? "none"}, observed ${d.observed ?? "none"}` : "";
  return [`first difference: ${d.level} ${d.category}${where ? ` at ${where}` : ""}${values}`];
}

export function formatVerify(report: VerifyReport): string {
  const lines = [
    `verify: ${report.verdict === "pass" ? "PASS" : "FAIL"}, highest level reached: ${report.level} (requested ${report.requestedLevel})`,
    `reference: ${report.reference.source} (${report.reference.kind})`,
    `candidate: ${report.candidate.source} (${report.candidate.kind})`,
    `horizon: ${report.horizon.seconds} s, ${report.horizon.calls} player calls`,
    ...(["T0", "T1", "A0", "A1"] as const).map((level) => `  ${level}: ${report.levels[level]}`),
    ...formatDifference(report),
  ];
  if (report.sampler) {
    const s = report.sampler;
    const pairs = (writes: Array<[number, number]>) => writes.length ? writes.map(([o, v]) => `$${(0xdf20 + o).toString(16).toUpperCase()}=$${v.toString(16).toUpperCase().padStart(2, "0")}`).join(" ") : "none";
    lines.push(s.status === "equal"
      ? `Ultimate Audio sampler: writes equal over ${s.calls} player calls`
      : `Ultimate Audio sampler: writes differ at call ${s.firstDifference!.call}; expected ${pairs(s.firstDifference!.expected)}, observed ${pairs(s.firstDifference!.observed)}`);
  }
  if (report.a1) {
    const a = report.a1;
    if (a.reason) lines.push(`A1 (${a.status}): not evaluated (${a.reason})`);
    else {
      lines.push(`A1 (${a.status}): ${a.badWindows} of ${a.windows} windows differ, lag ${a.lagMs} ms${a.truncated ? ", a render ended before the horizon" : ""}` +
        (a.firstBad ? `; first bad window ${a.firstBad.timeSeconds.toFixed(3)} s (${a.firstBad.class})` : ""));
    }
  }
  return lines.join("\n");
}

async function verifyCommand(io: CliIo, options: CommandOptions): Promise<number> {
  common("verify", options);
  reject(options, "verify", ["rate", "engine", "model", "stems", ...MIX_FLAGS]);
  if (options.positional.length !== 2) throw new UsageError("verify needs a reference and a candidate");
  const run = options.run;
  const [reference, candidate] = loadInputs(io, options, options.positional) as [LoadedTune, LoadedTune];
  const songlengths = run.songlengths ? readSonglengths(run.songlengths, { cwd: io.cwd }) : undefined;
  const rom = run.roms ? loadRoms(run.roms, { cwd: io.cwd }) : undefined;
  const rules = run.a1Rules ? parseA1Rules(Buffer.from(readInput(run.a1Rules, { cwd: io.cwd })).toString("utf8")) : undefined;
  const report = await verifyTunes(reference, candidate, {
    ...control(io, run),
    ...(run.level ? { level: run.level } : {}),
    ...(run.song === undefined ? {} : { song: run.song }),
    seconds: run.seconds ?? defaultHorizon(reference, run.song, songlengths),
    ...(run.toleranceCycles === undefined ? {} : { toleranceCycles: run.toleranceCycles }),
    ...(run.clock ? { clock: run.clock } : {}),
    ...(rom ? { roms: rom.roms } : {}),
    ...(rules ? { rules } : {}),
    ...(run.alignCalls ? { alignCalls: run.alignCalls } : {}),
  });
  io.out(options.json ? `${JSON.stringify(envelope("verify", report.verdict === "pass", { result: report }), null, 2)}\n` : `${formatVerify(report)}\n`);
  return report.verdict === "pass" ? EXIT_OK : EXIT_FAILED;
}

function singleInput(options: CommandOptions, command: string): string {
  if (options.positional.length !== 1) throw new UsageError(`${command} needs exactly one file`);
  return options.positional[0]!;
}

async function renderCommand(io: CliIo, options: CommandOptions): Promise<number> {
  common("render", options, { output: true, force: !!options.run.stems });
  reject(options, "render", ["level", "toleranceCycles", "maxRecords", "a1Rules", "alignCalls"]);
  const file = singleInput(options, "render");
  const run = options.run;
  if (run.stems) {
    reject(options, "render --stems", ["clock", "roms", "songlengths", ...MIX_FLAGS]);
    return renderStemsCommand(io, {
      file, json: options.json, force: options.force, allowDirs: options.allowDirs,
      ...(options.output === undefined ? {} : { output: options.output }),
      ...(run.song === undefined ? {} : { song: run.song }), ...(run.seconds === undefined ? {} : { seconds: run.seconds }),
      ...(run.rate === undefined ? {} : { rate: run.rate }), ...(run.model ? { model: run.model } : {}), ...(run.engine ? { engine: run.engine } : {}),
      ...(run.maxSeconds === undefined ? {} : { maxSeconds: run.maxSeconds }), ...(run.maxBytes === undefined ? {} : { maxBytes: run.maxBytes }),
    });
  }
  const [tune] = loadInputs(io, options, [file]) as [LoadedTune];
  if (!tune.sampler) reject(options, "a render without the Ultimate Audio sampler", MIX_FLAGS.filter((key) => key !== "channels"));
  const songlengths = run.songlengths ? readSonglengths(run.songlengths, { cwd: io.cwd }) : undefined;
  const rom = run.roms ? loadRoms(run.roms, { cwd: io.cwd }) : undefined;
  const toStdout = options.output === "-";
  const stem = basename(file, extname(file)).replace(/\.sidwave$/i, "");
  const outPath = toStdout ? undefined : resolve(io.cwd, options.output ?? `${stem}.wav`);
  const { wav, summary } = await renderTune(tune, {
    ...control(io, run),
    seconds: run.seconds ?? defaultHorizon(tune, run.song, songlengths),
    ...(run.song === undefined ? {} : { song: run.song }),
    ...(run.rate === undefined ? {} : { sampleRate: run.rate }),
    ...(run.model ? { model: run.model } : {}), ...(run.clock ? { clock: run.clock } : {}),
    ...(run.engine ? { emulation: run.engine } : {}), ...(rom ? { roms: rom.roms } : {}),
    ...(run.channels ? { channels: run.channels } : {}),
    ...(tune.sampler ? { sampler: {
      ...(run.noSampler ? { off: true } : {}),
      ...(run.samplerGain === undefined ? {} : { gainDb: run.samplerGain }),
      ...(run.samplerVolume === undefined ? {} : { volume: run.samplerVolume }),
      ...(run.samplerPan ? { panLeft: run.samplerPan[0], panRight: run.samplerPan[1] } : {}),
    } } : {}),
  });
  if (outPath === undefined) io.outBytes(wav);
  else writeOutput(io, outPath, wav, [file]);
  const ua = summary.sampler;
  const line = `${outPath ?? "standard output"}: WAV ${summary.wavBytes} bytes, ${summary.seconds.toFixed(1)} s, ${summary.sampleRate} Hz ${summary.channels === 2 ? "stereo" : "mono"}, ${summary.engine.emulation}` +
    (ua ? `; Ultimate Audio sampler level from calibration ${ua.calibration.id} (${ua.calibration.evidence === "measured" ? `measured on ${ua.calibration.provenance.device}` : "model, not measured"}${ua.calibration.exact ? "" : ", carried to this mixer setting by the firmware model"})${ua.gainDb ? `${ua.gainDb > 0 ? " +" : " "}${ua.gainDb} dB` : ""}${ua.clipped ? `, ${ua.clipped} samples clipped` : ""}${ua.saturated ? `, sampler sum saturated in ${ua.saturated} samples` : ""}` : "");
  const report = options.json ? `${JSON.stringify(envelope("render", true, { result: { file, output: outPath ?? null, ...summary } }), null, 2)}\n` : `${line}\n`;
  if (toStdout) io.err(report); else io.out(report);
  return EXIT_OK;
}

async function traceCommand(io: CliIo, options: CommandOptions): Promise<number> {
  common("trace", options, { output: true, format: true });
  reject(options, "trace", ["level", "toleranceCycles", "a1Rules", "alignCalls", "rate", "model", "engine", "stems", ...MIX_FLAGS]);
  const file = singleInput(options, "trace");
  const run = options.run;
  const format = options.format === undefined ? "csv" : oneOf("--format", options.format, ["csv", "jsonl"] as const) as TraceFormat;
  if (options.json && options.output === undefined) throw new UsageError("trace --json needs -o <file>; without it the trace itself is written to standard output");
  const [tune] = loadInputs(io, options, [file]) as [LoadedTune];
  const songlengths = run.songlengths ? readSonglengths(run.songlengths, { cwd: io.cwd }) : undefined;
  const rom = run.roms ? loadRoms(run.roms, { cwd: io.cwd }) : undefined;
  const toStdout = options.output === undefined || options.output === "-";
  const { text, summary } = await traceTune(tune, {
    ...control(io, run), format,
    seconds: run.seconds ?? defaultHorizon(tune, run.song, songlengths),
    ...(run.song === undefined ? {} : { song: run.song }),
    ...(run.clock ? { clock: run.clock } : {}), ...(rom ? { roms: rom.roms } : {}),
  });
  const outPath = toStdout ? undefined : resolve(io.cwd, options.output!);
  if (outPath === undefined) io.out(text);
  else writeOutput(io, outPath, text, [file]);
  const line = `${outPath ?? "standard output"}: ${summary.records} ${summary.samplerWrites === undefined ? "SID writes" : `writes (${summary.samplerWrites} to the Ultimate Audio sampler, sid "ua")`} as ${format}, ${summary.seconds.toFixed(1)} s, ${summary.clock}`;
  const report = options.json ? `${JSON.stringify(envelope("trace", true, { result: { file, output: outPath ?? null, ...summary } }), null, 2)}\n` : `${line}\n`;
  if (toStdout) io.err(report); else io.out(report);
  return EXIT_OK;
}

export const RUN_COMMANDS: Record<string, (io: CliIo, options: any) => number | Promise<number>> = {
  verify: verifyCommand, render: renderCommand, trace: traceCommand,
};

