// Statements of data/sound/sidwave.md that were wrong in earlier versions of the specification. Each assertion
// restates the corrected text, so that a change of the behaviour makes the specification and this test disagree.
import test from "#test/runner";
import assert from "#test/assert";
import { parseMotif } from "../src/sidwave.js";
import { hzToSidFrequency } from "../src/sidwaveCompiler.js";

test("motif: a digit after the root letter is an octave number, not a chord quality", () => {
  assert.deepEqual(parseMotif("C6", "C3", "$.motif"), [84], "C6 is the note C6");
  assert.deepEqual(parseMotif("C7", "C3", "$.motif"), [96], "C7 is the note C7");
  assert.throws(() => parseMotif("C9", "C3", "$.motif"), /outside the supported range/);
  assert.deepEqual(parseMotif("0 4 7 10", "C3", "$.motif"), [48, 52, 55, 58], "a dominant seventh is spelled as offsets");
});

test("motif: the chord symbols named in the specification expand to chords", () => {
  for (const symbol of ["C", "Cm", "Cmin", "Cdim", "Caug", "Csus2", "Csus4", "Cm6", "Cmaj7", "Cm7", "Cdim7", "Cm7b5", "Cmaj9", "Cm9", "Cmin9", "Cadd9"]) {
    assert.ok(parseMotif(symbol, "C3", "$.motif").length >= 3, `${symbol} expands to at least three notes`);
  }
});

test("a frequency of B7 does not fit the 16-bit register on PAL and is clamped, but fits on NTSC", () => {
  const b7 = 440 * 2 ** ((107 - 69) / 12);
  assert.equal(hzToSidFrequency(b7, "PAL"), 65535);
  assert.ok(hzToSidFrequency(b7, "NTSC") < 65535);
});
