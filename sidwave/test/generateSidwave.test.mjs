// generateSidwave after the removal of the version 1 generator (composer 1) in 0.13.0.
import test from "#test/runner";
import assert from "#test/assert";
import { generateSidwave } from "../src/audio/generateSidwave.js";
import { composeSidwave } from "../src/compose/index.js";

const base = { root: "C3", style: "funk", seed: 7, system: "PAL" };

test("without composer, generateSidwave runs the profile composer of the style", () => {
  const generated = generateSidwave(base);
  const composed = composeSidwave({ profile: generated.profile.name, seed: 7, system: "PAL", root: "C3" });
  assert.deepEqual(generated.score, composed.score);
  assert.equal(generated.score.sidwave, "1.7");
});

test("composer 1 and other composer values are refused with a pointer to sidwave 0.12.1", () => {
  assert.throws(() => generateSidwave({ ...base, composer: 1 }), /composer 1 was removed in sidwave 0\.13\.0.*sidwave 0\.12\.1/);
  assert.throws(() => generateSidwave({ ...base, composer: 3 }), /composer 3 was removed/);
});

test("a 0.12 call without composer but with version 1 options is refused, because its score would change", () => {
  assert.throws(() => generateSidwave({ ...base, preset: "classic" }), /without composer ran the version 1 generator.*options: preset.*composer: 2.*sidwave 0\.12\.1/);
  assert.throws(() => generateSidwave({ ...base, steps: 32, tempoMs: 120 }), /options: steps, tempoMs/);
});

test("with composer: 2 the version 1 options are ignored as in 0.12: preset classic silently, the others with a warning", () => {
  const plain = generateSidwave({ ...base, composer: 2 });
  const classic = generateSidwave({ ...base, composer: 2, preset: "classic" });
  assert.deepEqual(classic.score, plain.score);
  assert.deepEqual(classic.warnings, plain.warnings);
  const legacy = generateSidwave({ ...base, composer: 2, preset: "expression", steps: 16, waveform: "saw" });
  assert.deepEqual(legacy.score, plain.score);
  for (const name of ["preset: expression", "steps", "waveform"]) {
    assert.ok(legacy.warnings.includes(`option "${name}" belongs to the version 1 generator and is ignored by composer 2`), name);
  }
});
