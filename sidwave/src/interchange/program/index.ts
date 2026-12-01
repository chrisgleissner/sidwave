// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// The shared instrument-program model of the converters: types, reading from a score, writing to a score.

export * from "./model.js";
export {
  compileInstrument, programFromArrangement, programFromCompiled, programFromScore,
  type CompiledContext, type ProgramFromScoreOptions,
} from "./fromScore.js";
export {
  noteChangeToSet, programToScore, type NoteChangeSet, type ProgramToScoreOptions, type ProgramScore, type SharedTableKind, type StepIndex,
} from "./toScore.js";
