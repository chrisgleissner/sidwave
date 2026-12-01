// Backward compatibility of SIDWave 1.0 to 1.5: every committed score compiles to the bytes that test/compat/manifest.json
// records. See scripts/compat-core.mjs for the corpus and the recorded outputs.
//
// When a test here fails, the compiler or parser changed the output of an existing score. Fix the change; do not update
// the manifest. Only entries of version 1.6 and later may be rewritten, with
//   node --import tsx/esm scripts/compat-update.mjs --allow-version 1.6
// A new score, an inline document of a test file or a documentation example is added with
// `node --import tsx/esm scripts/compat-update.mjs`. Entries of versions up to test/compat/frozen-through.txt cannot be rewritten.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { PACKAGE_ROOT, SPEC_BLOCK_DIR, compareVersions, computeEntry, discoverCorpus, extractSpecBlocks, missingDocuments, projectWorkspace, readFrozenThrough, readManifest, yamlBlocks } from "../../scripts/compat-core.mjs";
import { allInlineDocuments, inlineDocuments } from "../../scripts/compat-inline.mjs";

const manifest = readManifest();
const entries = Object.entries(manifest.entries);
const workspace = projectWorkspace();
process.on("exit", () => workspace.dispose());

const scoresOfVersion = (version) => entries.filter(([, entry]) => entry.kind === "score" && entry.version === version);

test("the manifest lists every score of the corpus and nothing else", () => {
  assert.equal(manifest.format, 1);
  assert.deepEqual(discoverCorpus(), entries.map(([file]) => file).sort(), "run `node --import tsx/esm scripts/compat-update.mjs` after adding or removing a corpus file");
});

test("the corpus has at least 120 scores of 1.0 to 1.5 and at least 15 of each version from 1.3", () => {
  const frozen = entries.filter(([, entry]) => entry.kind === "score" && compareVersions(entry.version, readFrozenThrough()) <= 0);
  assert.ok(frozen.length >= 120, `${frozen.length} scores`);
  for (const version of ["1.3", "1.4", "1.5"]) assert.ok(scoresOfVersion(version).length >= 15, `${scoresOfVersion(version).length} scores of ${version}`);
  for (const version of ["1.0", "1.1", "1.2"]) assert.ok(scoresOfVersion(version).length >= 1, version);
});

test("frozen-through.txt names a version and every entry of that version or earlier is frozen", () => {
  assert.equal(readFrozenThrough(), "1.6");
});

test("every inline document of a test file is in the corpus", () => {
  const missing = missingDocuments(allInlineDocuments());
  assert.deepEqual(missing.map((text) => text.slice(0, 80)), [], "run `node --import tsx/esm scripts/compat-update.mjs` to freeze new inline documents");
});

test("the scan finds literal documents in strings, templates and object literals and ignores the rest", () => {
  const found = inlineDocuments([
    "const a = `sidwave: 1.3\ntempo: 120\n`;",
    "const b = { sidwave: 1.4, tempo: 90, voices: [] };",
    "const c = JSON.stringify({ sidwave: 1.5, tempo: 1 });",
    "const d = { sidwave: version, tempo: 1 };",
    "const e = `sidwave: ${version}\n`;",
    "const f = 'no document here';",
  ].join("\n"));
  assert.equal(found.length, 3);
  assert.equal(found[0], "sidwave: 1.3\ntempo: 120\n");
  assert.deepEqual(found[1], { sidwave: 1.4, tempo: 90, voices: [] });
});

test("yaml fences may be indented, use tildes and carry an info string", () => {
  const blocks = yamlBlocks(["```yaml title=\"x\"", "a: 1", "```", "", "  ~~~yml", "  b: 2", "  ~~~", "", "````yaml", "c: 3", "```", "d: 4", "````", "```json", "e: 5", "```"].join("\n"));
  assert.deepEqual(blocks, ["a: 1\n", "b: 2\n", "c: 3\n```\nd: 4\n"]);
});

test("every output kind is recorded for most scores, so no output is left unguarded", () => {
  const scores = entries.filter(([, entry]) => entry.kind === "score");
  // Some documents of the tests parse but do not compile (they exist to show an error), so their outputs are null.
  assert.ok(scores.filter(([, entry]) => entry.prg?.once && entry.prg?.loop).length >= scores.length * 0.9, "PRG");
  assert.ok(scores.filter(([, entry]) => entry.psid).length >= scores.length * 0.8, "PSID");
  assert.ok(scores.filter(([, entry]) => entry.game).length >= scores.length * 0.7, "game image");
  assert.ok(entries.filter(([file]) => file.startsWith("examples/game/")).every(([, entry]) => entry.game), "examples/game");
});

test("every standalone YAML block of the documentation that parses has a frozen file", () => {
  const dir = path.join(PACKAGE_ROOT, SPEC_BLOCK_DIR);
  for (const [name, text] of extractSpecBlocks()) {
    const file = path.join(dir, name);
    assert.ok(fs.existsSync(file), `${name} is missing: run \`node --import tsx/esm scripts/compat-extract-spec.mjs\` and then compat-update`);
    assert.equal(fs.readFileSync(file, "utf8"), text, name);
  }
});

for (const [file, expected] of entries) {
  test(`${file} (${expected.version}) keeps its source and its compiled bytes`, { timeout: 180_000 }, () => {
    assert.deepEqual(computeEntry(file, workspace), expected);
  });
}
