// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDSource Player Exception.
// SIDSource 1.9 compile: `tables_end`. The player keeps for each instrument which of its tables go on through a release and
// through a hard restart. Both commands ask the instrument that sounds, so the note stream stays as it is.

import type { SidSourceTableEnd, SidSourceTableKind } from "../sidsource.js";

/** The tables of an instrument that do not end at the release. */
export type TablesEnd = Partial<Record<SidSourceTableKind, Exclude<SidSourceTableEnd, "release">>>;

interface EndingInstrument { tablesEnd?: TablesEnd }

/** The fields of `tables_end` that differ from the default, or nothing. */
export function tablesEnd(field: Partial<Record<SidSourceTableKind, SidSourceTableEnd>> | undefined): { tablesEnd?: TablesEnd } {
  const later = Object.entries(field ?? {}).filter(([, end]) => end && end !== "release");
  return later.length ? { tablesEnd: Object.fromEntries(later) } : {};
}

// Bits 7 to 5 of `i_ends` belong to the release, bits 4 to 2 to the hard restart, in the order wavetable, pulse table,
// filter table. They mean that the table goes on, but for the filter table in a restart, where the bit stops it.
const RELEASE = { wavetable: 0x80, pulsetable: 0x40, filtertable: 0x20 };
const RESTART = { wavetable: 0x10, pulsetable: 0x08, filtertable: 0x04 };

/** The column `i_ends`. */
export function tableEndBits(instruments: readonly EndingInstrument[]): number[] {
  return instruments.map(({ tablesEnd: ends = {} }) =>
    (ends.wavetable ? RELEASE.wavetable : 0) | (ends.wavetable === "next_attack" ? RESTART.wavetable : 0)
      | (ends.pulsetable ? RELEASE.pulsetable : 0) | (ends.pulsetable === "next_attack" ? RESTART.pulsetable : 0)
      | (ends.filtertable ? RELEASE.filtertable : 0) | (ends.filtertable === "hard_restart" ? RESTART.filtertable : 0));
}

/** The tables of a player for which an instrument names another end than the release. */
export type EndingTables = Record<SidSourceTableKind, boolean>;

export function endingTables(instruments: readonly EndingInstrument[], has: EndingTables): EndingTables | undefined {
  const ends = (kind: SidSourceTableKind): boolean => has[kind] && instruments.some((inst) => inst.tablesEnd?.[kind]);
  const used = { wavetable: ends("wavetable"), pulsetable: ends("pulsetable"), filtertable: ends("filtertable") };
  return used.wavetable || used.pulsetable || used.filtertable ? used : undefined;
}

/** Cycles that a release or a restart needs more. */
export const TABLE_END_CYCLES = 75;

const STOP_WAVETABLE = "  lda #0\n  sta v_wtleft,x\n";
const KEEP_TEST = "  lda #8\n  sta v_rowhold,x\n";

/**
 * Changes the release and the restart commands. `te_stop` stops the tables that do not go on. `v_open` takes the place of the
 * calls that are left in the step: 0 says that the gate stays closed, whatever the wavetable says.
 */
export function addTableEnds(code: string, ends: EndingTables, channels: number): string {
  const once = (text: string, from: string, to: string): string => {
    if (text.split(from).length !== 2) throw new Error(`SIDSOURCE player code changed: the patch point ${JSON.stringify(from)} of tables_end was not found once`);
    return text.replace(from, () => to);
  };
  const command = (label: string, change: (text: string) => string): void => {
    const start = code.indexOf(`\n${label}:\n`) + label.length + 3, end = code.indexOf("  jmp v_read\n", start);
    code = code.slice(0, start) + change(code.slice(start, end)) + code.slice(end);
  };
  // A restart with fields of its own can change what a row of the wavetable keeps of its control register.
  const masks = code.includes("v_rowbits:"), given = code.includes("v_rowhold:"), restart = code.includes("\nc_restart:\n");
  const pulseStop = code.includes("\npt_maybe_stop:\n") ? "pt_maybe_stop" : "pt_stop";
  const withoutStops = (text: string): string => {
    if (ends.pulsetable) text = text.replace(/ {2}jsr pt_(?:maybe_)?stop\n/, "");
    if (ends.wavetable) text = text.replace(STOP_WAVETABLE, "").replace("  lda #$FE\n  sta v_rowbits,x\n", "").replace(KEEP_TEST, "");
    return text;
  };
  const stopFilter = (label: string): string => ends.filtertable ? `  lda te_ends\n  and #$20\n  beq ${label}\n  lda #0\n  sta v_ftleft,x\n${label}:\n` : "";
  command("c_gateoff", (text) => `  jsr te_release\n${ends.filtertable
    ? once(withoutStops(text), "  jsr ft_release\n", "  lda te_ends\n  and #$20\n  bne te_filter\n  jsr ft_release\nte_filter:\n") : withoutStops(text)}`);
  command("c_hr", (text) => `  jsr te_restart\n${stopFilter("te_filter_hr")}${withoutStops(text)}`);
  if (restart) command("c_restart", (text) => `  jsr te_restart\n${stopFilter("te_filter_rs")}${ends.wavetable && masks ? KEEP_TEST : ""}${withoutStops(text)}`);
  if (ends.wavetable) {
    code = once(code, "note_on:\n  sta v_note,x\n", "note_on:\n  sta v_note,x\n  lda #1\n  sta v_open,x\n");
    code = once(code, "  lda v_wtleft,x\n  bne vr_wt_active\n", "  lda v_open,x\n  bne vr_wt_active\n");
    if (masks) {
      if (!given) code = `${once(code, "  and #8\n  ora t_lo\n  jmp vr_wt_ctrl", "  and v_rowhold,x\n  ora t_lo\n  jmp vr_wt_ctrl")}v_rowhold: .byte ${new Array<number>(channels).fill(0).join(",")}\n`;
      // A restart that gives neither a waveform nor the test bit leaves both to the wavetable that goes on.
      code = once(code, "  lda v_ctrl,x\n  and #$F6\n", `  lda t_lo
  bne te_written
  bit te_ends
  bpl te_written
  sta v_rowhold,x
  lda #$FE
  sta v_rowbits,x
te_written:
  lda v_ctrl,x
  and #$F6
`);
    }
  }
  return `${code}
te_restart:
  ldy v_inst,x
  lda i_ends,y
  asl
  asl
  asl
  jmp te_stop
te_release:
  ldy v_inst,x
  lda i_ends,y
te_stop:
  sta te_ends
${ends.wavetable ? `${masks ? "  lda #$FE\n  sta v_rowbits,x\n" : ""}  lda #0
  sta v_open,x
${masks ? "  sta v_rowhold,x\n" : ""}  bit te_ends
  bmi te_wave_goes_on
  sta v_wtleft,x
te_wave_goes_on:
` : ""}${ends.pulsetable ? `  bit te_ends\n  bvs te_stopped\n  jmp ${pulseStop}\nte_stopped:\n` : ""}  rts
te_ends: .byte 0
`;
}
