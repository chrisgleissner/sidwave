// SPDX-License-Identifier: GPL-2.0-or-later
// SIDWave 1.8 leaves out the instrument columns that carry no information.
import test from "#test/runner";
import assert from "#test/assert";
import YAML from "yaml";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveToPrg } from "../src/sidwaveCompiler.js";
import { compactInstrumentColumns } from "../src/sidwave18/compactColumns.js";
import { compileSidwaveBytes } from "../src/sidwaveOps.js";
import { sharedEngine } from "./helpers/reconstructRoundTrip.mjs";

test("an unread column goes, a constant one becomes an operand, and all others stay", () => {
  const code = compactInstrumentColumns([
    "play:", "  lda i_same,y ; note", "  adc i_mixed,y", "  ldx i_only,y", "  lda xi_unread,y", "  sta i_unread+226,x", "  lda xi_mixed,y", "  sta i_mixed+226,x", "  rts",
    "i_same:", "  .byte $07,$07", "  .byte $07", "i_mixed:", "  .byte $01,$02", "xi_mixed:", "  .byte $03", "i_unread:", "  .byte $01,$02", "xi_unread:", "  .byte $05",
    "i_only:", "  .byte $09,$09", "other:", "  .byte $07",
  ].join("\n"));
  assert.deepEqual(code.split("\n"), [
    // `ldx` has no immediate form of `label,y` here, so its column stays although it is constant.
    "play:", "  lda #$07 ; note", "  adc i_mixed,y", "  ldx i_only,y", "  lda xi_mixed,y", "  sta i_mixed+226,x", "  rts",
    "i_mixed:", "  .byte $01,$02", "xi_mixed:", "  .byte $03", "i_only:", "  .byte $09,$09", "other:", "  .byte $07",
  ]);
});

/** `count` instruments that differ in envelope and pulse width; `extra` adds fields to some of them. */
const score = (version, count, extra = () => ({})) => YAML.stringify({
  sidwave: version, title: "Columns", tempo: 600, player: { soft_start: false },
  instruments: Object.fromEntries(Array.from({ length: count }, (_, n) => [`i${n}`, { waveform: n % 3 ? "pulse" : "saw", pulse_width: 300 + 9 * n, adsr: [n % 4, n % 16, 15 - n % 16, 3],
    pulsetable: { steps: [{ set: 300 + 9 * n, frames: 1 }, { add: n % 7, frames: 20 }] }, ...extra(n) }])),
  voices: [{ id: 1, instrument: "i0", patterns: { a: { length: 1, groove: Array.from({ length: Math.ceil(count / 4) * 4 }, (_, n) => `C4@i${n % count}`) } } }],
  timeline: [{ bars: Math.ceil(count / 4), layers: { v1: "a" } }],
});
const writes = async (text, seconds) => {
  const { bytes } = compileSidwaveBytes(parseSidwave(text), { format: "sid", loop: true });
  const trace = await sharedEngine().trace({ sid: new Uint8Array(bytes), seconds, sampleRate: 8000, maxRecords: 2_000_000 });
  return Array.from({ length: trace.count }, (_, i) => `${trace.records[4 * i + 1]}=${trace.records[4 * i + 2]}`);
};
const vibrato = (n) => (n % 5 ? {} : { vibrato: { depth: 0.3, rate: 5, delay: 2 }, slide: { depth: -2, speed: 3 } });

for (const [name, extra] of [["without effects", undefined], ["with vibrato and slides in some instruments", vibrato]]) {
  test(`a score ${name} writes the same registers in 1.8 as in 1.7 and needs less memory`, async () => {
    const old = score("1.7", 200, extra), now = score("1.8", 200, extra);
    const [a, b] = [await writes(old, 21), await writes(now, 21)];
    const n = Math.min(a.length, b.length);
    assert.ok(n > 5000, `${n} writes`);
    assert.equal(a.findIndex((write, i) => i < n && write !== b[i]), -1);
    const size = (text) => compileSidwaveToPrg(parseSidwave(text)).endAddress;
    // Without effects at least ten columns of 200 bytes go.
    assert.ok(size(old) - size(now) > (extra ? 200 : 2000), `${size(old)} and ${size(now)}`);
  });
}
