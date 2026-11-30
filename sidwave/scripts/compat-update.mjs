// Brings the compatibility corpus and test/compat/manifest.json up to date (see compat-core.mjs).
//
//   node --import tsx/esm scripts/compat-update.mjs [--allow-version 1.6] [--check]
//
// 1. Inline documents of the test files and standalone YAML blocks of the documentation that are not in the corpus are
//    written as files (test/compat/inline/sidwave-<version>/inline-*.yaml and test/compat/spec-blocks/). Existing files are
//    never changed or removed.
// 2. A file that the manifest does not list yet is added to it, whatever its version. An entry that is listed is
//    rewritten only when --allow-version is given and both the old and the new entry have that version or a later one,
//    and that version is above the one in test/compat/frozen-through.txt; such an entry is also removed when its file is
//    gone. Any other difference, or a missing file, is reported and ends with status 1: a frozen entry must keep its
//    bytes.
//
// A score of a new version joins the corpus by being placed in one of the corpus directories (for example
// test/fixtures/sidwave-1.6/) and running this command with --allow-version 1.6.
//
// --check changes nothing and exits with status 1 when a file or the manifest would change.
import fs from "node:fs";
import path from "node:path";
import {
  MANIFEST_FILE, PACKAGE_ROOT, SPEC_BLOCK_DIR, canonicalJson, compareVersions, computeEntry, discoverCorpus, extractSpecBlocks,
  freezeDocuments, missingDocuments, projectWorkspace, readFrozenThrough, readManifest, writeManifest,
} from "./compat-core.mjs";
import { allInlineDocuments } from "./compat-inline.mjs";

const args = process.argv.slice(2);
const allowIndex = args.indexOf("--allow-version");
const allow = allowIndex < 0 ? undefined : args[allowIndex + 1];
const check = args.includes("--check");
const through = readFrozenThrough();
if (allowIndex >= 0 && (!/^\d+\.\d+$/.test(allow ?? "") || compareVersions(allow, through) <= 0)) {
  console.error(`compat-update: --allow-version needs a version above ${through} (frozen-through.txt)`);
  process.exit(2);
}
const rewritable = (version) => allow !== undefined && compareVersions(version, allow) >= 0;

const problems = [];
const changed = [];

// Step 1: documents that are not files yet.
const inline = allInlineDocuments();
if (check) {
  for (const text of missingDocuments(inline)) changed.push(`an inline document of a test file (${text.split("\n", 1)[0]} ...)`);
} else {
  changed.push(...freezeDocuments(inline));
}
for (const [name, text] of extractSpecBlocks()) {
  const file = path.join(PACKAGE_ROOT, SPEC_BLOCK_DIR, name);
  if (fs.existsSync(file)) continue;
  changed.push(`${SPEC_BLOCK_DIR}/${name}`);
  if (!check) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}

// Step 2: the manifest.
const manifest = readManifest();
const workspace = projectWorkspace();
try {
  const files = discoverCorpus();
  for (const rel of files) {
    const before = manifest.entries[rel];
    const entry = computeEntry(rel, workspace);
    if (before === undefined) {
      manifest.entries[rel] = entry;
      changed.push(rel);
    } else if (canonicalJson(before) !== canonicalJson(entry)) {
      if (rewritable(before.version) && rewritable(entry.version)) {
        manifest.entries[rel] = entry;
        changed.push(rel);
      } else {
        problems.push(`${rel}: the entry of version ${before.version} would change to version ${entry.version}`);
      }
    }
  }
  for (const [rel, before] of Object.entries(manifest.entries)) {
    if (files.includes(rel)) continue;
    if (rewritable(before.version)) {
      delete manifest.entries[rel];
      changed.push(rel);
    } else {
      problems.push(`${rel}: the file of an entry of version ${before.version} is missing`);
    }
  }
} finally {
  workspace.dispose();
}

for (const problem of problems) console.error(`compat-update: ${problem}`);
if (problems.length) process.exit(1);
if (check) {
  if (changed.length) {
    console.error(`compat-update: out of date: ${changed.join(", ")}`);
    process.exit(1);
  }
} else if (changed.length) {
  writeManifest(manifest);
  console.log(`compat-update: ${changed.length} change(s); ${MANIFEST_FILE} written`);
} else {
  console.log("compat-update: up to date");
}
