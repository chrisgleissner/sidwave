// scripts/release-notes.mjs: the notes of a release tag.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { changelogSection, parseTag, previousTag, releaseNotes } from "../../../scripts/release-notes.mjs";

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "scripts", "release-notes.mjs");
const repoRoot = path.join(path.dirname(script), "..");
const tags = ["sidwave@0.9.0", "sidwave@0.9.1", "sidwave@0.10.0", "6502-toolkit@0.9.0", "6502-toolkit@0.10.0", "v1", "sidwave@0.11.0-rc.1"];

test("parseTag accepts only a known package with a semver version", () => {
  assert.deepEqual(parseTag("sidwave@0.10.0"), { pkg: "sidwave", version: "0.10.0" });
  assert.deepEqual(parseTag("6502-toolkit@1.0.0-rc.1"), { pkg: "6502-toolkit", version: "1.0.0-rc.1" });
  for (const bad of ["sidwave", "other@1.0.0", "sidwave@1.0", "sidwave@01.0.0", "@1.0.0"]) assert.throws(() => parseTag(bad), /not a release tag/);
});

test("previousTag compares versions numerically within the same package", () => {
  assert.equal(previousTag("sidwave@0.10.0", tags), "sidwave@0.9.1");
  assert.equal(previousTag("sidwave@0.9.1", tags), "sidwave@0.9.0");
  assert.equal(previousTag("6502-toolkit@0.10.0", tags), "6502-toolkit@0.9.0");
  assert.equal(previousTag("sidwave@0.9.0", tags), undefined);
  assert.equal(previousTag("sidwave@0.11.0", tags), "sidwave@0.11.0-rc.1");
});

test("changelogSection returns the body of one version only", () => {
  const log = "# Changelog\n\n## Unreleased\n\n## 0.2.0 - 2026-01-02\n\n### Added\n\n- b\n\n## 0.1.0 - 2026-01-01\n\n- a\n";
  assert.equal(changelogSection(log, "0.2.0"), "### Added\n\n- b");
  assert.equal(changelogSection(log, "0.1.0"), "- a");
  assert.equal(changelogSection(log, "0.3.0"), undefined);
});

test("notes come from release-notes/<version>.md when it exists, else from the changelog with a compare link", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "release-notes-"));
  try {
    fs.mkdirSync(path.join(root, "sidwave", "release-notes"), { recursive: true });
    fs.writeFileSync(path.join(root, "sidwave", "release-notes", "0.9.1.md"), "Written notes.\n");
    fs.writeFileSync(path.join(root, "sidwave", "CHANGELOG.md"), "# Changelog\n\n## 0.10.0 - 2026-12-01\n\n- c\n\n## 0.9.1 - x\n\n- b\n");
    assert.equal(releaseNotes("sidwave@0.9.1", { root, existingTags: tags }), "Written notes.\n");
    assert.equal(releaseNotes("sidwave@0.10.0", { root, existingTags: tags }),
      "- c\n\n**Full Changelog**: https://github.com/chrisgleissner/sidwave/compare/sidwave@0.9.1...sidwave@0.10.0\n");
    assert.throws(() => releaseNotes("sidwave@0.8.0", { root, existingTags: tags }), /no sidwave\/release-notes\/0\.8\.0\.md/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a changelog section of the first release of a package links to the tree", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "release-notes-"));
  try {
    fs.mkdirSync(path.join(root, "6502-toolkit"));
    fs.writeFileSync(path.join(root, "6502-toolkit", "CHANGELOG.md"), "## 0.1.0 - x\n\n- a\n");
    assert.equal(releaseNotes("6502-toolkit@0.1.0", { root, existingTags: [] }), "- a\n\n**Full Changelog**: https://github.com/chrisgleissner/sidwave/tree/6502-toolkit@0.1.0\n");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the committed release notes of the five published tags exist and end with their Full Changelog line", () => {
  const expected = {
    "sidwave@0.9.0": "https://github.com/chrisgleissner/sidwave/tree/sidwave@0.9.0",
    "sidwave@0.9.1": "https://github.com/chrisgleissner/sidwave/compare/sidwave@0.9.0...sidwave@0.9.1",
    "sidwave@0.10.0": "https://github.com/chrisgleissner/sidwave/compare/sidwave@0.9.1...sidwave@0.10.0",
    "6502-toolkit@0.9.0": "https://github.com/chrisgleissner/sidwave/tree/6502-toolkit@0.9.0",
    "6502-toolkit@0.10.0": "https://github.com/chrisgleissner/sidwave/compare/6502-toolkit@0.9.0...6502-toolkit@0.10.0",
  };
  for (const [tag, link] of Object.entries(expected)) {
    const notes = releaseNotes(tag, { root: repoRoot, existingTags: [] });
    assert.ok(notes.trimEnd().endsWith(`**Full Changelog**: ${link}`), tag);
  }
});

test("the command prints the notes and exits 1 for a bad tag", () => {
  const ok = spawnSync(process.execPath, [script, "sidwave@0.9.1"], { encoding: "utf8" });
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /^SIDWave 0\.9\.1 fixes/);
  const bad = spawnSync(process.execPath, [script, "nope"], { encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /not a release tag/);
});
