import test from "#test/runner";
import assert from "#test/assert";
import { readFileSync } from "node:fs";
import YAML from "yaml";
import { parseSidSource } from "../src/sidsource.js";
import { compileSidSourceBytes } from "../src/sidSourceOps.js";
import { formatSidSource, diffSidSource, mergeSidSource } from "../src/format/sidSourceFormat.js";
import { convert } from "../src/interchange/convert.js";
import { findFormat, detectFormat } from "../src/interchange/registry.js";
import { parseA1Rules } from "../src/verify/a1.js";
import { canonicalLibraryHash } from "../src/sidSourceLibs.js";
import { findAudioPlayer } from "../src/play/local.js";
import { findVice } from "../src/play/vice.js";

const score = readFileSync(new URL("../data/sound/examples/learn/01_one_voice.yaml", import.meta.url), "utf8");

test("legacy score keys compile identically in every supported language version", () => {
  for (const version of ["1.7", "1.8"]) {
    const canonical = score.replace("sidsource: 1.9", `sidsource: ${version}`);
    const legacy = canonical.replace(/^"?sidsource"?:/m, '"sidwave":');
    const bytes = compileSidSourceBytes(parseSidSource(canonical), { format: "sid" }).bytes;
    for (const input of [legacy, YAML.parse(legacy)]) {
      assert.deepEqual(compileSidSourceBytes(parseSidSource(input), { format: "sid" }).bytes, bytes);
    }
    assert.deepEqual(diffSidSource(canonical, legacy).changes.map(({ class: kind }) => kind), ["formatting"]);
    assert.match(formatSidSource(legacy), /^"?sidsource"?:/m);
    assert.match(mergeSidSource(legacy, legacy, canonical).merged, /^"?sidsource"?:/m);
    assert.throws(() => parseSidSource(`sidsource: ${version}\n${legacy}`), /version key/);
  }
});

test("legacy format selectors and event artifacts remain detectable", () => {
  assert.equal(findFormat(".SIDWAVE").id, "sidsource");
  assert.equal(detectFormat(Buffer.from("sidwave: 1.7")).best.id, "sidsource");
  assert.equal(detectFormat(Buffer.from('{"schema":"sidwave.events/1"}')).best.id, "events");
});

test("frozen A1 rules still load from their original bytes", () => {
  const text = readFileSync(new URL("../data/verify/a1-rules.json", import.meta.url), "utf8");
  assert.match(parseA1Rules(text).sha256, /^[a-f0-9]{64}$/);
});

test("the published 1.8 library pin still verifies for the original files", () => {
  const root = new URL("../data/sound/examples/learn/", import.meta.url);
  const legacy = readFileSync(new URL("./fixtures/legacy-brand/chip_kit.yml", import.meta.url), "utf8");
  const canonical = readFileSync(new URL("libs/chip_kit.yaml", root), "utf8");
  assert.equal(canonicalLibraryHash(legacy), "40c3925512fdc87c11d03f01df538e31e8eade354ce4392d24cf87c1fae72692");
  assert.notEqual(canonicalLibraryHash(legacy), canonicalLibraryHash(canonical));
});

test("converting a legacy score writes a canonical version key", async () => {
  const legacy = score.replace(/^sidsource:/m, "sidwave:");
  const result = await convert(Buffer.from(legacy), { from: "SIDWAVE", to: "sidsource", inputName: "score.sidwave" });
  assert.match(Buffer.from(result.output).toString("utf8"), /^sidsource:/m);
  assert.doesNotMatch(Buffer.from(result.output).toString("utf8"), /^sidwave:/m);
});

test("the former environment variables still select the player and VICE", () => {
  const env = { PATH: "", SIDWAVE_PLAYER: "legacy-player", SIDWAVE_VICE: "legacy-vice" };
  assert.throws(() => findAudioPlayer(undefined, { env }), /legacy-player/);
  assert.throws(() => findVice(undefined, { sid: true, prg: true }, { env }), /legacy-vice/);
  assert.throws(() => findAudioPlayer(undefined, { env: { ...env, SIDSOURCE_PLAYER: "new-player" } }), /new-player/);
});
