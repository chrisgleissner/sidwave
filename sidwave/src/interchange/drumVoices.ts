// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// Drum voice allocation shared by the MIDI and MusicXML importers: which percussion hit of a grid cell plays on which voice.

import { IMPORT_DRUMS } from "./gm.js";

/** One percussion hit: a General MIDI percussion key. */
export interface DrumHit { key: number }

/**
 * Voice a hit belongs to when the drum part has two voices. `body` holds the hits with priority 4 or more (kick, snare,
 * clap, tom), `top` holds the rest (crash, open hat, hat).
 */
export type DrumGroup = "body" | "top" | "all";

const groupOf = (key: number): "body" | "top" => (IMPORT_DRUMS[key]!.priority >= 4 ? "body" : "top");

/** True when some cell has hits for both groups, so a second drum voice keeps a hit that one voice has to drop. */
export function benefitsFromTwoVoices(cells: ReadonlyMap<number, readonly DrumHit[]>): boolean {
  for (const hits of cells.values()) {
    const groups = new Set(hits.filter((h) => IMPORT_DRUMS[h.key]).map((h) => groupOf(h.key)));
    if (groups.size > 1) return true;
  }
  return false;
}

export interface DrumVoiceCells {
  /** Kit letter of the hit that plays in each cell. */
  cells: Map<number, string>;
  /** Known hits that lost against a hit of higher priority in the same cell on this voice. */
  simultaneous: number;
}

/** The hit of each cell that plays on the voice of `group`. The highest priority wins; the others are counted. */
export function selectDrumHits(cells: ReadonlyMap<number, readonly DrumHit[]>, group: DrumGroup): DrumVoiceCells {
  const out: DrumVoiceCells = { cells: new Map(), simultaneous: 0 };
  for (const [cell, hits] of cells) {
    const known = hits.filter((h) => IMPORT_DRUMS[h.key]);
    const mine = group === "all" ? known : known.filter((h) => groupOf(h.key) === group);
    if (!mine.length) continue;
    // A stable sort keeps the earlier hit when two hits have the same priority.
    mine.sort((a, b) => IMPORT_DRUMS[b.key]!.priority - IMPORT_DRUMS[a.key]!.priority);
    out.simultaneous += mine.length - 1;
    out.cells.set(cell, IMPORT_DRUMS[mine[0]!.key]!.letter);
  }
  return out;
}

/** Unknown keys are counted once for the whole drum part, whichever voices it has. */
export function countUnknownHits(cells: ReadonlyMap<number, readonly DrumHit[]>): number {
  let n = 0;
  for (const hits of cells.values()) n += hits.filter((h) => !IMPORT_DRUMS[h.key]).length;
  return n;
}

/** SIDs of a multi-SID score: $D400, $D420, ... three voices each, in the order of the voices (the numbering of modImport). */
export const sidAddress = (i: number): string => `$D${(4 + (i >> 3)).toString(16).toUpperCase()}${((i & 7) * 2).toString(16).toUpperCase()}0`;

export function sidList(voiceCount: number): Array<{ id: string; address: string }> {
  return Array.from({ length: Math.ceil(voiceCount / 3) }, (_, i) => ({ id: `sid${i + 1}`, address: sidAddress(i) }));
}
