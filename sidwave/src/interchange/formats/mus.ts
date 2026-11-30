// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// Compute! Sidplayer songs (MUS, and MUS with its STR file) in the convert registry (read only). Wraps importMus.

import { InterchangeUsageError } from "../errors.js";
import type { FormatDefinition } from "../formatTypes.js";
import { lossesFromText } from "../loss.js";
import { importMus, musNotes } from "../musImport.js";
import { looksLikeMus, parseMus } from "../sidplayerMus.js";

export const SIDPLAYER_MUS: FormatDefinition = {
  id: "mus", name: "Compute! Sidplayer MUS/STR", extensions: [".mus", ".str"], aliases: ["sidplayer", "str"],
  magic: (bytes) => (looksLikeMus(bytes) ? 0.95 : 0),
  detection: "three voice streams after the load address and three lengths, each ending with the halt command 01 4F",
  caps: { kind: "notation", maxVoices: 6, tempo: "map", instruments: "native", expression: "partial", loop: false, metadata: true },
  lossSummary: "read only: notes, tempo, envelope, waveform, pulse width, volume, ring, sync, transposition, phrases and repeats are imported; vibrato, portamento and the filter are approximated; pulse and filter sweeps, detune, hold and release points, the software LFO and the jiffy length are not imported; a stereo song needs the MUS and STR files written one after the other",
  read: (bytes, ctx) => {
    const result = importMus(bytes, { ...(ctx.title === undefined ? {} : { title: ctx.title }), ...(ctx.grid === undefined ? {} : { grid: ctx.grid }), ...(ctx.mode ? { mode: ctx.mode } : {}), validate: ctx.validate !== false });
    return { yaml: result.yaml, report: result.report, losses: lossesFromText("read", result.losses) };
  },
  sourceNotes: (bytes) => musNotes(bytes),
  describe: (bytes) => {
    try {
      const file = parseMus(bytes);
      const first = file.parts[0]!;
      return { stereo: file.parts.length > 1, voices: file.parts.length * 3, title: first.text[0], credits: file.parts.flatMap((p) => p.text.slice(1)).filter(Boolean), words: file.parts.map((p) => p.voices.map((v) => v.ops.length)) };
    } catch (error) {
      throw new InterchangeUsageError(`not a Compute! Sidplayer file: ${(error as Error).message}`);
    }
  },
};
