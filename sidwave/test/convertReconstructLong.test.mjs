import test from "#test/runner";
import assert from "#test/assert";
import { classifyError } from "../src/cliCore.ts";
import { convert } from "../src/interchange/convert.ts";
import { parseSidwave } from "../src/sidwave.ts";
import { inputs } from "./helpers/convertMatrix.mjs";
import { haveEngine } from "./helpers/trackerDifferential.mjs";

// Reconstruct at a horizon of 20 s or more (the default horizon is 180 s). Kept apart from the matrix, which has a CPU budget.
const engine = await haveEngine();
const input = inputs().find((i) => i.id === "sid:fuer-elise");

test("a .sid read by reconstruct at a 20 s horizon that yields an invalid score fails as an internal error, never as input", { skip: !engine, timeout: 120_000 }, async () => {
  try {
    await convert(input.bytes, { to: "midi", seconds: 20, inputName: "fuer-elise.sid" });
  } catch (error) {
    const report = classifyError(error);
    assert.equal(report.category, "internal", report.message);
    assert.match(report.message, /reconstruction produced an invalid score \(internal\)/);
  }
});

// At 20 s the recovered score once had a pattern of negative length ($.voices[2].patterns.P6.length: -26.56): the pattern
// blocks ended at (blocks so far + 1) * block, which fell behind the position after a note that crossed more than one
// block boundary, so the next rest got a negative length. Both horizons must give a valid score whose patterns all have
// a positive length.
for (const seconds of [20, 60]) {
  test(`a .sid converts at a ${seconds} s horizon to a valid score`, { skip: !engine, timeout: 240_000 }, async () => {
    const result = await convert(input.bytes, { to: "sidwave", seconds, inputName: "fuer-elise.sid" });
    const doc = parseSidwave(Buffer.from(result.output).toString("utf8"));
    for (const voice of doc.voices) {
      for (const [name, pattern] of Object.entries(voice.patterns)) assert.ok(pattern.length > 0, `voice ${voice.id} pattern ${name}: ${pattern.length}`);
    }
  });
}
