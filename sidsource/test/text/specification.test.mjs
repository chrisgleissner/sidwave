// The complete examples of the language specification through the same way. An example that a Meaning cannot hold as a
// whole is listed with what it uses.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { confinedReadOptions } from "../../src/sidSourceOps.ts";
import { parseSidSource } from "../../src/sidsource.ts";
import { stable } from "../../src/interchange/text/canonical.ts";
import { firstDifference, registers, roundTrip } from "./kit.mjs";

const data = path.join(import.meta.dirname, "../../data/sound");
const blocks = [...fs.readFileSync(path.join(data, "sidsource.md"), "utf8").matchAll(/```yaml\n(sidsource:[\s\S]*?)```/g)].map((m) => m[1]);
const read = confinedReadOptions(data, [], path.join(data, "examples/learn/x.yaml"));

// By title. "none": no text is made, and the reader names the loss.
const NOT_EQUAL = {
  "One filter sweep per SID": "chip-wide register table",
  "Chip-wide register table": "chip-wide register table",
  "Music with sound effects": "sound effects",
};
const SAMPLES_ONLY = /^(?:sampler|samples):/m;
const NOT_A_SCORE = /^(?:library:|imports:[\s\S]*my-drums)/m;
// `short_step` waits for a CIA2 timer, which this test does not emulate: it is not compared.
const title = (text) => /title: *"?([^"\n#]*)/.exec(text)?.[1]?.trim() ?? "";

const comparable = (text) => registers(text.replace(/,? *(?:raster_line: *\d+|fast_irq: *true)/g, ""), { limit: 6000, read });

for (const [i, text] of blocks.entries()) {
  if (NOT_A_SCORE.test(text)) continue;
  test(`specification example ${i}: ${title(text)}`, () => {
    let result;
    try {
      result = roundTrip(text, read);
    } catch (error) {
      assert.ok(SAMPLES_ONLY.test(text), error.message);
      assert.match(error.message, /no SID voice to write/);
      return;
    }
    const { first, second, written } = result;
    assert.equal(stable({ ...second, losses: [] }), stable({ ...first, losses: [] }), written.text);
    assert.ok(written.stats.longest <= 120, written.text);
    const lost = NOT_EQUAL[title(text)];
    if (lost) assert.ok(written.losses.some((loss) => loss.code === lost), lost);
    // The effects are lost; the music stays the same.
    if (lost === "sound effects") assert.equal(firstDifference(comparable(text), comparable(written.text)), -1, written.text);
    if (lost) return;
    if (SAMPLES_ONLY.test(text)) assert.ok(written.losses.length, "samples are a loss");
    else {
      assert.deepEqual(written.losses, [], written.text);
      if (!/short_step/.test(text)) assert.equal(firstDifference(comparable(text), comparable(written.text)), -1, written.text);
      else assert.ok(parseSidSource(written.text, read));
    }
  });
}
