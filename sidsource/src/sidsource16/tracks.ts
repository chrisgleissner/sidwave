// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDSource Player Exception.
// SIDSource 1.6 compile: per-voice order lists (spec §3.6).

import { noteInstruments, startsCarrier } from "./player.js";
import { SidSourceValidationError, patternBeats, sectionBarBeats, type FilterModSpec, type ParsedSidSource, type SidSource16Feature, type SidSourceTimelineSection, type SidSourceTrack, type SidSourceVoice } from "../sidsource.js";
import { globalTablesOf } from "../sidsource18/packedGlobalTable.js";
import type { Arrangement, InstrumentPool } from "../sidSourceCompiler.js";
import { makeTimelineClock, type TimelineClock } from "../sidSourceForm.js";
import type { SidSourceFindings } from "../sidSourceLint.js";
import { trackRows } from "../sidsource19/rowClock.js";
import { trackGridClock } from "./clock.js";
import { preparePlayerFeatures } from "./player.js";
import { linearizeTables } from "./tables.js";

/** The 1.6 constructs that `arrangeTracks` compiles. */
export const TRACK_FEATURES: readonly SidSource16Feature[] = ["tracks"];

/** Player calls of silence that a voice with `loop: false` loops over after its last item. */
export const SILENT_TAIL_CALLS = 256;

/** What `arrangeAll` passes to seam R: its own arguments and the two functions of the compiler that the seam needs. */
export interface TrackArrangeContext {
  /** Frames of release tail after the music (from `arrangeSidSource`). Tracks have no `end`, so it is unused. */
  endTail: number;
  /** Called with each SID's part when the caller packs SIDs one at a time. */
  onPart?: (part: Arrangement, chip: number) => void;
  /** The instrument pool shared by the songs of a document with songs. */
  pool?: InstrumentPool;
  /** Creates the instrument pool of a document that has no shared one. */
  createPool: () => InstrumentPool;
  /** The compiler's per-SID arranger, called once per track. `emitStart` is false for all but the first track of a SID. */
  arrangeChip: (doc: ParsedSidSource, pool: InstrumentPool, volume: number, sidMod: FilterModSpec | undefined,
    idByChannel: ReadonlyMap<number, number>, clock: TimelineClock, findings: SidSourceFindings, sid: ParsedSidSource["sids"][number],
    endTail: number, emitStart: boolean) => Arrangement;
  findings: SidSourceFindings;
  /** Player calls per second (video frame rate times speed). */
  fps: number;
  /** The stream opcode of the filter ramp command, to find which SIDs use one. */
  filterModOp: number;
}

/** The text of one `play` item as a timeline layer reference. */
function itemRef(item: SidSourceTrack["items"][number]): string {
  if (!item.pattern) return "-";
  return item.pattern + (item.transpose ? (item.transpose > 0 ? "+" : "") + item.transpose : "");
}

/**
 * The synthetic one-voice document that arranges a track. Each `play` item becomes one timeline entry of one bar whose
 * metre is the item's natural length in beats (the song metre for `-`), so the compiler's own pass logic plays each
 * pattern exactly once without cutting it. The loop target is the entry of the `loop_to` item.
 */
export function trackDoc(doc: ParsedSidSource, track: SidSourceTrack, voice: SidSourceVoice, channel: number): ParsedSidSource {
  const patterns = voice.patterns ?? {};
  const timeline: SidSourceTimelineSection[] = track.items.map((item) => {
    const beats = item.pattern ? patternBeats(patterns[item.pattern]!) : sectionBarBeats({}, doc.song.meter);
    return { bars: 1, meter: { sig: `${beats}/4`, beats, groups: [beats] }, layers: { [`v${channel}`]: itemRef(item) } };
  });
  const globalFx = doc.song.global_fx;
  const { tracks: _tracks, tempoGrid: _grid, ...rest } = doc;
  return {
    ...rest,
    voices: [{ ...voice, id: channel }],
    timeline,
    song: { ...doc.song, tempo: track.tempo ?? doc.song.tempo, length_bars: timeline.length, global_fx: globalFx },
    loopTo: track.loop ? track.loopTo : undefined,
    // A voice that plays once has its last note gated off at the end instead of restarting into the loop target.
    end: track.loop ? undefined : { holdBeats: 0, release: false },
  };
}

/**
 * Seam R. Called first in `arrangeAll` in sidSourceCompiler.ts. Returns the arrangement of a document (or song view)
 * with `tracks`, and undefined for a document without them, which then takes the timeline path unchanged (rule A).
 *
 * Every track is arranged on its own clock: its tempo or frame grid, from its first item to its last. Its notes and
 * events are in track time, where frame 0 is the start of the track. `voices[i].loop` records the stream length and
 * the loop target of each voice, so the packer writes one wait-and-loop stream per voice. `totalFrames` is the longest
 * first pass. A voice without a track is silent and loops over the whole song.
 */
export function arrangeTracks(doc: ParsedSidSource, context: TrackArrangeContext): Arrangement | undefined {
  if (!doc.tracks) return undefined;
  // The seams that `arrangeAll` runs after this one, so that a tracks score supports what a timeline score supports.
  doc = preparePlayerFeatures(linearizeTables(doc));
  const tracks = doc.tracks!;
  const unsupported = doc.voices.find((voice) => voice.echo || voice.unison || voice.follow || voice.center);
  if (unsupported) {
    throw new SidSourceValidationError(`$.voices.v${unsupported.id}`, "echo, unison, follow and center copy a voice in song time and are not available with tracks");
  }
  if (doc.digiVoices?.some((digi) => tracks[digi.id]) || doc.samples) {
    throw new SidSourceValidationError("$.tracks", "sample voices and samples are not available with tracks");
  }
  const pool = context.pool ?? context.createPool();
  const speed = doc.speed;
  const fps = context.fps;
  const globalFx = doc.song.global_fx;
  const voices: Arrangement["voices"] = doc.sids.flatMap(() => [0, 1, 2].map(() => ({ notes: [], events: [] })));
  const placed: Array<{ slot: number; part: Arrangement; clock: TimelineClock }> = [];
  // Every track's clock first: the SID-wide filter ramp is emitted by the track of each SID with the longest loop
  // period (the first voice on a tie), so the ramp restarts as seldom as the arrangement allows.
  const prepared = doc.voices.flatMap((voice) => {
    const track = tracks[`v${voice.id}`];
    if (!track) return [];
    const slot = doc.voiceSlots.get(voice.id)!;
    const channel = slot % 3 + 1;
    const view = trackDoc(doc, track, voice, channel);
    let clock = makeTimelineClock(view, fps);
    if (track.tempoGrid) clock = trackGridClock(clock, track.tempoGrid, speed, fps, view.loopTo);
    const period = track.loop ? clock.totalFrames - (clock.loopFrame ?? 0) : 0;
    return [{ voice, track, slot, channel, view, clock, period }];
  });
  const rampOwner = new Map<number, number>();
  for (const entry of prepared) {
    const chip = Math.floor(entry.slot / 3);
    const best = prepared.find((other) => other.voice.id === rampOwner.get(chip));
    if (!best || entry.period > best.period) rampOwner.set(chip, entry.voice.id);
  }
  for (const { voice, track, slot, channel, view, clock } of prepared) {
    const chip = Math.floor(slot / 3);
    const sid = doc.sids[chip]!;
    const filterEnv = sid.filter?.filter_env ?? (chip === 0 ? globalFx.filter_env : undefined);
    const part = context.arrangeChip({
      ...view, song: { ...view.song, global_fx: { reverb_sim: globalFx.reverb_sim, filter_env: filterEnv } },
    }, pool, sid.volume, sid.filter?.filter_mod, new Map([[channel, voice.id]]), clock, context.findings, sid, 0, rampOwner.get(chip) === voice.id);
    const own = part.voices[channel - 1]!;
    if (part.voices.some(({ notes }, i) => i !== channel - 1 && notes.length)) {
      throw new SidSourceValidationError(`$.tracks.v${voice.id}`, "source_note instruments need the neighbouring channel to play in song time and are not available with tracks");
    }
    // The first pass of a track that plays once ends at its last note; the stream then loops over a silent tail.
    const total = clock.totalFrames;
    // The compiler puts the SID-wide events (filter ramp) on its first channel; they belong to this track's stream.
    const events = channel === 1 ? own.events : [...own.events, ...part.voices[0]!.events];
    voices[slot] = { notes: own.notes, events, ...trackRows(doc, track.tempoGrid), loop: track.loop
      ? { total, frame: clock.loopFrame ?? 0 }
      : { total: total + SILENT_TAIL_CALLS, frame: total, once: true } };
    placed.push({ slot, part, clock });
  }
  if (!placed.length) throw new SidSourceValidationError("$.tracks", "no track plays a declared voice");
  const longest = placed.reduce((best, entry) => (entry.clock.totalFrames > best.clock.totalFrames ? entry : best));
  const totalFrames = longest.clock.totalFrames;
  voices.forEach((voice) => { voice.loop ??= { total: totalFrames, frame: 0 }; });
  // The part of each SID: its first track supplies the instruments and the filter facts; `used` is the union.
  const chips = doc.sids.map((sid, chip) => {
    const own = placed.filter(({ slot }) => Math.floor(slot / 3) === chip);
    const base = (own.find(({ part }) => part.filter.used) ?? own[0] ?? placed[0]!).part;
    const used = own.some(({ part }) => part.filter.used);
    const slots = [chip * 3, chip * 3 + 1, chip * 3 + 2];
    const events = slots.flatMap((slot) => voices[slot]!.events);
    return {
      address: sid.address,
      volume: sid.volume,
      filter: { ...base.filter, used, mode: used ? base.filter.mode : 0 },
      hasFilterTable: slots.some((slot) => voices[slot]!.notes.some((note) => noteInstruments(note).some((inst) => !!pool.instruments[inst]!.filtertable)) || voices[slot]!.events.some(({ bytes }) => startsCarrier(bytes))),
      hasFilterMod: events.some(({ bytes }) => bytes[0] === context.filterModOp),
      hasOffset: false,
      ...(sid.filter?.owner === undefined ? {} : {
        owner: doc.voiceSlots.get(sid.filter.owner)!,
        route: (sid.filter.route ?? [(doc.voiceSlots.get(sid.filter.owner)! % 3) + 1]).reduce((bits, ch) => bits | (1 << (ch - 1)), 0),
      }),
    };
  });
  // The player's table of each voice's detune, by slot. Copies of voices, which add to it, are refused above.
  const tuning = voices.map(() => 0);
  for (const voice of doc.voices) tuning[doc.voiceSlots.get(voice.id)!] = voice.detune ?? 0;
  const result: Arrangement = {
    ...longest.part,
    ...(tuning.some(Boolean) ? { tuning } : {}),
    voices,
    clock: { ...longest.clock, loopFrame: 0 },
    findings: context.findings,
    endTail: 0,
    explicitEnd: false,
    totalFrames,
    chips,
    perVoiceLoops: true,
    turbo: doc.cpu === "turbo",
    softVolume: doc.player?.softStart !== false,
    ...(doc.player?.idleWrites === false ? { idleSilent: true } : {}),
    ...(doc.player?.idleWrites === "control" ? { idleControl: true } : {}),
    ...(doc.player?.start ? { startSteps: doc.player.start } : {}),
    ...(doc.player?.steadyWrites ? { steadyWrites: true } : {}),
    ...(doc.player?.gateFirst ? { gateFirst: doc.player.gateFirst } : {}),
    ...(doc.player?.gateLast ? { gateLast: true } : {}),
    ...(doc.player?.writeGap ? { writeGap: doc.player.writeGap } : {}),
    ...(doc.player?.writeOrder ? { writeOrder: doc.player.writeOrder } : {}),
    ...(doc.player?.fastIrq ? { fastIrq: true } : {}),
    ...(doc.player?.rasterLine === undefined ? {} : { rasterLine: doc.player.rasterLine }),
    ...(doc.version !== "1.7" ? { compactColumns: true } : {}),
    ...(doc.player?.init ? { initWrites: doc.player.init } : {}),
    ...globalTablesOf(doc),
  };
  return result;
}
