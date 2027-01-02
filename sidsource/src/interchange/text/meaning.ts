// A song in SIDSource's terms: what importers fill and exporters read, between a tracker project and the text.
//
// - Names and units are those of the language (data/sound/sidsource.md). Nothing says where a song came from.
// - Positions are musical: an entry lasts `length` beats and the entries of a pattern follow each other without gaps,
//   so there is no separate start time. `Tempo` turns beats into player calls.
// - Times inside a note (restart, gate_off, vibrato delay, table steps) are in frames or calls from the attack, as in
//   the language.
import type {
  SidSourceMeter, SidSourceSetFields, SidSourceTableRef, SidSourceTableEnd, SidSourceFilterMove, SidSourceRamp, SidSourceVoice,
  SidSourceRegisterTable16, SidSourceWaveTable16, SystemMode, ParsedSidSource, PlayerOptions, SidSourceTempoGrid,
} from "../../sidsource.js";

/** Beats per minute, a ramp over a section, or a frame grid: rows of `row` beats that last `frames` frames in turn. */
export type Tempo = number | { from?: number; to: number } | SidSourceTempoGrid;

export interface Meaning {
  title: string;
  author?: string;
  copyright?: string;
  mode: SystemMode;
  speed: number;
  callRate?: number;
  callSpacing?: number[];
  cpu?: "turbo";
  meter?: SidSourceMeter;
  accent?: number;
  swing?: number;
  swingUnit?: number;
  lengthBars?: number;
  tempo: Tempo;
  sids: ParsedSidSource["sids"];
  /** The SIDs are those of this layout. */
  layout?: ParsedSidSource["layout"];
  tuning?: ParsedSidSource["tuning"];
  player?: PlayerOptions;
  globalFx: Record<string, unknown>;
  instruments: Map<string, Sound>;
  tables: Tables;
  voices: VoicePart[];
  /** One form for each song; the first plays by default. */
  songs: SongForm[];
  losses: Loss[];
}

export type TableKind = "wavetable" | "pulsetable" | "filtertable";
export interface Tables {
  wavetable: Map<string, SidSourceWaveTable16>;
  pulsetable: Map<string, SidSourceRegisterTable16>;
  filtertable: Map<string, SidSourceRegisterTable16>;
}

/** An instrument. Fields not listed here (ring, sync, slide, short_step, ...) keep the name and shape of the language. */
export interface Sound {
  adsr?: [number, number, number, number];
  waveform?: string;
  /** Register value, 0..4094. */
  pulse_width?: number;
  hard_restart?: { frames: number; adsr?: number[]; test?: boolean; wave?: string; regate?: boolean | number; start_level?: number; late_start?: boolean; attack_start?: string };
  gate_off?: number;
  legato?: boolean;
  portamento?: number | { add: number };
  vibrato?: Vibrato;
  wavetable?: SidSourceTableRef;
  pulsetable?: SidSourceTableRef | "continue";
  tables_end?: SidSourceTableEnd | Partial<Record<TableKind, SidSourceTableEnd>>;
  row_pause?: { pulsetable: number };
  filtertable?: SidSourceTableRef;
  /** Two pulse widths that take turns call by call. */
  pulseAlternate?: number[];
  [field: string]: unknown;
}

export type Vibrato = { depth?: number; depth_reg?: number; rate?: number; delay?: number; fade?: number; period?: number; rise?: number };

/** One pass, or `count` passes, of a pattern; `pattern: null` is one bar of silence. */
export interface OrderItem { pattern: string | null; transpose: number; count: number; fade?: boolean }

export interface VoicePart extends Omit<SidSourceVoice, "instrument" | "patterns"> {
  /** The voice's own order list; used by a song form without sections. */
  order: OrderItem[];
  /** Index into `order` where the voice continues after its last item. */
  loopTo?: number;
  /** The voice plays its order list once. */
  once?: boolean;
  /** The voice's own tempo (a song form without sections). */
  tempo?: Tempo;
  patterns: Map<string, Pattern>;
}

export interface SongForm {
  name?: string;
  speed?: number;
  tempo?: Tempo;
  loop?: boolean;
  /** Sections that all voices share; without them each voice follows its own order list. */
  sections?: Section[];
  /** Zero-based section where the song continues. */
  loopTo?: number;
  end?: { holdBeats: number; release: boolean };
}

export interface Section {
  name?: string;
  bars: number;
  tempo?: Tempo;
  meter?: SidSourceMeter;
  swing?: number;
  transpose?: number;
  level?: SidSourceRamp;
  levels?: Record<string, SidSourceRamp>;
  volume?: Record<string, SidSourceRamp>;
  filter?: Record<string, SidSourceFilterMove>;
  /** Layer key (`v1`) to what it plays, repeated until the section ends. */
  play: Record<string, OrderItem[]>;
}

export interface Pattern {
  entries: Entry[];
  /** Pattern effects; `filter_mod` is counted in beats, bars or frames. */
  fx?: Record<string, any>;
  transpositions?: number[];
  gateOff?: number;
  /** A pattern that is one entry cycling through `notes` every `frameRate` frames; `entries` is then empty. */
  arpeggio?: { notes: number[]; frameRate: number; length: number; sound?: string };
}

export interface Entry {
  kind: "attack" | "legato" | "tie" | "rest";
  /** Beats. */
  length: number;
  /** MIDI note number, C4 = 60. */
  pitch?: number;
  cents?: number;
  /** Instrument name (or `lib:<name>`); absent: the voice's own waveform and envelope. */
  sound?: string;
  /** A drum of the kit: no transposition reaches it. */
  drum?: boolean;
  chord?: { chord: string; arp?: string; speed?: number };
  accent?: boolean;
  level?: number;
  glide?: boolean;
  /** Changes at the start of this entry (`set`). */
  change?: SidSourceSetFields;
  vibrato?: Vibrato;
  portamento?: number | { add: number };
  portamentoBeats?: number;
  slideFrom?: number;
  bend?: { to: string | number; cents?: number; frames?: number; beats?: number };
  gateOff?: number;
  late?: number;
  lateBeats?: number;
  fermata?: number;
}

/** What could not be held or said, and how much of it. `calls` is 0 where the length in time is not known. */
export interface Loss { place: string; code: string; calls: number; items: number }

export function addLoss(losses: Loss[], place: string, code: string, items = 1, calls = 0): void {
  const found = losses.find((loss) => loss.place === place && loss.code === code);
  if (found) { found.items += items; found.calls += calls; } else losses.push({ place, code, items, calls });
}

export const emptyTables = (): Tables => ({ wavetable: new Map(), pulsetable: new Map(), filtertable: new Map() });
