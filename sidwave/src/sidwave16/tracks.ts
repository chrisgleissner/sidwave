// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// SIDWave 1.6 compile: per-voice order lists (spec §3.6). Owner: WP10.

import type { ParsedSidwave, Sidwave16Feature } from "../sidwave.js";
import type { Arrangement, InstrumentPool } from "../sidwaveCompiler.js";
import { rejectUncompiled } from "./notCompiled.js";

/** The 1.6 constructs that `arrangeTracks` compiles. */
export const TRACK_FEATURES: readonly Sidwave16Feature[] = ["tracks"];

/** What `arrangeAll` passes to seam R: its own arguments. */
export interface TrackArrangeContext {
  /** Frames of release tail after the music (from `arrangeSidwave`). */
  endTail: number;
  /** Called with each SID's part when the caller packs SIDs one at a time. */
  onPart?: (part: Arrangement, chip: number) => void;
  /** The instrument pool shared by the songs of a document with songs. */
  pool?: InstrumentPool;
}

/**
 * Seam R. Called first in `arrangeAll` in sidwaveCompiler.ts:
 * `const tracked = arrangeTracks(doc, { endTail, onPart, pool: sharedPool }); if (tracked) return tracked;`
 *
 * Contract: returns the arrangement of a document (or song view) with `tracks`, and undefined for a document without
 * them, which then takes the timeline path unchanged (rule A). A song view from `songDoc` carries the song's tracks
 * once WP10 extends `songDoc`.
 *
 * Stub: throws "tracks is not compiled yet" at the first `tracks`, including `songs[].tracks`.
 */
export function arrangeTracks(doc: ParsedSidwave, _context: TrackArrangeContext): Arrangement | undefined {
  rejectUncompiled(doc, TRACK_FEATURES);
  return undefined;
}
