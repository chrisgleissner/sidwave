// The shipped example scores compile to the bytes recorded in test/golden/example-hashes.json. A new language
// version only adds fields, so it must leave these bytes unchanged. A change of the player or the compiler that is
// meant to change them updates the file with:
//   SIDWAVE_UPDATE_HASHES=1 node --import tsx/esm --test test/sidwaveExampleHashes.test.mjs
// and the pull request says why the output changed.
import test from "#test/runner";
import assert from "#test/assert";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveBytes, confinedReadOptions } from "../src/sidwaveOps.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const hashFile = path.join(root, "test", "golden", "example-hashes.json");
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

/** Every score under data/sound/examples (libraries excluded) and examples/game, as paths relative to the package. */
function exampleScores() {
  const found = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) { if (entry.name !== "libs") walk(rel); } else if (entry.name.endsWith(".yaml")) found.push(rel);
    }
  };
  walk("data/sound/examples");
  walk("examples/game");
  return found.sort();
}

function hashes(rel) {
  const file = path.join(root, rel);
  const doc = parseSidwave(fs.readFileSync(file, "utf8"), confinedReadOptions(path.dirname(file), [], file));
  const result = { prg: sha(compileSidwaveBytes(doc, { format: "prg" }).bytes) };
  try {
    result.psid = sha(compileSidwaveBytes(doc, { format: "sid" }).bytes);
  } catch (err) {
    if (!/PSID|sampler|digi|SIDs/i.test(err.message)) throw err;
  }
  return result;
}

test("the example scores compile to the recorded bytes", () => {
  const actual = Object.fromEntries(exampleScores().map((rel) => [rel, hashes(rel)]));
  if (process.env.SIDWAVE_UPDATE_HASHES === "1") {
    fs.mkdirSync(path.dirname(hashFile), { recursive: true });
    fs.writeFileSync(hashFile, `${JSON.stringify(actual, null, 1)}\n`);
  }
  const recorded = JSON.parse(fs.readFileSync(hashFile, "utf8"));
  assert.deepEqual(Object.keys(actual), Object.keys(recorded), "the list of examples changed; update test/golden/example-hashes.json (see the top of this file)");
  for (const rel of Object.keys(actual)) assert.deepEqual(actual[rel], recorded[rel], `${rel} compiles to other bytes; update test/golden/example-hashes.json only for an intended change of the output`);
});
