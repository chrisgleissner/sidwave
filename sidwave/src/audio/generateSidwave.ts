// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.

import { type SystemMode } from "../sidwave.js";
import { composeSidwave } from "../compose/compose.js";

/**
 * The styles of `sidwave generate`. Each selects a default profile (DEFAULT_COMPOSER2_PROFILES). The tempo, speed, bass
 * and drum fields described the version 1 generator, which sidwave 0.13.0 removed; they are kept for callers that read them.
 */
export const MUSIC_STYLES = {
  chiptune: { tempo: 130, speed: 2, bass: "lib:filter_bass", drumLine: "kB.hO.sB.hOkBhs." },
  ambient: { tempo: 80, speed: 1, bass: "lib:filter_bass", drumLine: "B..h..O...sB..k." },
  funk: { tempo: 105, speed: 2, bass: "lib:bass_pluck", drumLine: "kB.Oh.Bs.Bh.OkB." },
} as const;

export const DEFAULT_MUSIC_SEED = 65;
export type MusicStyle = keyof typeof MUSIC_STYLES;

/** The composer profile used for a style when no `profile` is given. */
export const DEFAULT_COMPOSER2_PROFILES: Record<MusicStyle, string> = {
  chiptune: "chip-aaba-minor",
  ambient: "soft-aaba-minor",
  funk: "funk-vc-dorian",
};

export interface GenerateOptions {
  /**
   * Composer version. Only 2 exists: the composer with form, harmony, melody, counterpoint, motif development, rhythm
   * and instrumentation (see `compose/`). The version 1 generator was removed in sidwave 0.13.0, because it wrote
   * SIDWave 1.1; sidwave 0.12.1 still has it.
   */
  composer?: 2;
  /**
   * @deprecated Options of the version 1 generator, which sidwave 0.13.0 removed. With `composer: 2` they are ignored
   * as in 0.12 (`preset: "classic"` silently, the others with a warning). Without `composer` they are refused, because
   * in 0.12 such a call ran the version 1 generator and the profile composer writes another score.
   */
  preset?: "classic" | "expression";
  /** @deprecated See `preset`. */
  intervals?: number[];
  /** @deprecated See `preset`. */
  steps?: number;
  /** @deprecated See `preset`. */
  tempoMs?: number;
  /** @deprecated See `preset`. */
  waveform?: "pulse" | "saw" | "tri" | "noise";
  /** The name of a profile from `PROFILES`; default the profile of `style`. */
  profile?: string;
  /** Largest cycles for one player call (default 80 % of a video frame divided by the speed). */
  cycleBudget?: number;
  /** Tonic; only the pitch class matters. */
  root: string;
  style: MusicStyle;
  seed: number;
  system: SystemMode;
}

/** Composes a seeded SIDWave score with composer 2. */
export function generateSidwave(options: GenerateOptions) {
  if ((options.composer as number | undefined) !== undefined && options.composer !== 2) {
    throw new Error(`composer ${String(options.composer)} was removed in sidwave 0.13.0; use composer 2, or sidwave 0.12.1 for the version 1 generator`);
  }
  const legacy = (["preset", "steps", "tempoMs", "intervals", "waveform"] as const).filter((name) => options[name] !== undefined);
  if (options.composer === undefined && legacy.length) {
    throw new Error(`generateSidwave without composer ran the version 1 generator, which sidwave 0.13.0 removed (options: ${legacy.join(", ")}); pass composer: 2 for the profile composer, which writes a different score, or use sidwave 0.12.1`);
  }
  const result = composeSidwave({
    profile: options.profile ?? DEFAULT_COMPOSER2_PROFILES[options.style], seed: options.seed, system: options.system,
    root: options.root, ...(options.cycleBudget === undefined ? {} : { cycleBudget: options.cycleBudget }),
  });
  const warnings = [...result.warnings];
  for (const name of legacy) {
    if (name === "preset" && options.preset === "classic") continue;
    warnings.push(`option "${name === "preset" ? `preset: ${options.preset}` : name}" belongs to the version 1 generator and is ignored by composer 2`);
  }
  if (options.profile !== undefined && options.style !== undefined) warnings.push(`option "style" only selects a default profile and is ignored because profile "${options.profile}" was given`);
  return { ...result, warnings };
}
