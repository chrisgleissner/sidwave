// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// The voices of a score on the channels of a tracker song with one SID (three channels) or two SIDs (six channels).

import type { ExportedVoice } from "./events.js";
import { LossCode, loss, type TypedLoss } from "./loss.js";
import { rankVoices } from "./scorePlan.js";

export interface TrackerVoices {
  voices: ExportedVoice[];
  /** The channel of each voice: 0 to 2 on the first SID, 3 to 5 on the second. */
  slots: number[];
  /** Channels of the song: 3, or 6 for a stereo song. */
  channels: 3 | 6;
  losses: TypedLoss[];
}

export interface TrackerVoiceOptions {
  /** True when the caller named the voices (`voiceIds`); up to three of them fill a song with three channels, whatever their SID. */
  chosen: boolean;
  /** Channels that the format, or the driver given for it, can hold. */
  capacity: 3 | 6;
  /** What holds three channels only, for the loss text. */
  mono: string;
  /** The format has no drums: a drum voice is kept only when no pitched voice needs its channel. */
  drumsLast?: boolean;
}

/**
 * Up to three voices with notes make a song for one SID. More voices make a stereo song: a voice keeps its SID and its channel, a
 * voice of a third or fourth SID takes a free channel, and with more than six voices the ones with the largest number of notes times
 * pitch range are kept, as in the conversion plan (scorePlan.ts).
 */
export function trackerVoices(all: ExportedVoice[], options: TrackerVoiceOptions): TrackerVoices {
  const sounding = all.filter((v) => v.notes.length > 0);
  const losses: TypedLoss[] = [];
  const drop = (kept: ExportedVoice[], reason: string): void => {
    const lost = sounding.filter((v) => !kept.includes(v));
    if (lost.length) losses.push(loss(LossCode.VOICES_DROPPED, "lost", `Voices ${lost.map((v) => `v${v.id}`).join(", ")} are not exported: ${reason}`, { count: lost.length }));
  };
  if (sounding.length <= 3 || options.capacity === 3) {
    const first = all.filter((v) => v.sid === 0);
    const together = options.chosen || (sounding.length <= 3 && sounding.some((v) => v.sid !== 0)) || first.length === 0;
    const ranks = rankVoices(all, 3, options.drumsLast);
    const best = all.filter((v) => ranks.some((r) => r.id === v.id && r.kept));
    const voices = (options.chosen ? (sounding.length > 3 ? best : all) : together ? sounding : first).slice(0, 3);
    drop(voices, options.mono);
    if (new Set(voices.map((v) => v.sid)).size > 1) losses.push(loss(LossCode.INSTRUMENT_SIMPLIFIED, "info", "The voices of more than one SID fit the three channels of one SID and are written there; they share its filter."));
    return { voices, slots: voices.map((_, i) => i), channels: 3, losses };
  }
  const ranks = rankVoices(sounding, 6, options.drumsLast);
  const voices = sounding.filter((v) => ranks.find((r) => r.id === v.id)!.kept);
  drop(voices, "a stereo song has six channels; the voices with the largest number of notes times pitch range are kept.");
  const slots: number[] = voices.map((v) => (v.sid < 2 ? v.sid * 3 + v.channel - 1 : -1));
  slots.forEach((slot, i) => { if (slot < 0 || slot > 5 || slots.indexOf(slot) !== i) slots[i] = -1; });
  const moved: number[] = [];
  slots.forEach((slot, i) => {
    if (slot >= 0) return;
    slots[i] = [0, 1, 2, 3, 4, 5].find((free) => !slots.includes(free))!;
    moved.push(voices[i]!.id);
  });
  if (moved.length) losses.push(loss(LossCode.INSTRUMENT_SIMPLIFIED, "info", `Voices ${moved.map((id) => `v${id}`).join(", ")} play on a free channel of the first two SIDs, because the song has two SIDs.`, { count: moved.length }));
  return { voices, slots, channels: 6, losses };
}
