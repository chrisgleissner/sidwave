// scripts/revert-proof.mjs: the selection of tests and the decisions it takes before it runs anything.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { assertionFailures, behaviourPaths, onlyVersionChanged, selectTests } from "../../../scripts/revert-proof.mjs";

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "scripts", "revert-proof.mjs");

test("source, data, scripts and package.json files are behaviour-bearing; tests, documentation and CI are exempt", () => {
  assert.deepEqual(behaviourPaths(["sidwave/src/a/b.ts", "sidwave/src/c.ts", "sidwave/data/sound/x.json", "sidwave/scripts/y.mjs", "sidwave/package.json", "package.json", "6502-toolkit/src/z.ts"]),
    ["6502-toolkit/src", "package.json", "sidwave/data", "sidwave/package.json", "sidwave/scripts", "sidwave/src"]);
  assert.deepEqual(behaviourPaths(["sidwave/test/a.test.mjs", "sidwave/test/fixtures/x.yaml", "doc/x.md", "sidwave/README.md", "scripts/revert-proof.mjs", ".github/workflows/ci.yaml", "sidwave/doc/a.md"]), []);
});

test("a version-only package.json change is exempt; any other package.json change is behaviour-bearing", () => {
  const before = JSON.stringify({ name: "p", version: "0.9.1", dependencies: { a: "^1.0.0" } });
  const bump = JSON.stringify({ version: "0.10.0", dependencies: { a: "^1.0.0" }, name: "p" });
  const dep = JSON.stringify({ name: "p", version: "0.10.0", dependencies: { a: "^2.0.0" } });
  assert.equal(onlyVersionChanged(before, bump), true);
  assert.equal(onlyVersionChanged(before, dep), false);
  assert.equal(onlyVersionChanged(before, "not json"), false);
  const decide = (a, b) => (file) => file === "sidwave/package.json" && onlyVersionChanged(a, b);
  assert.deepEqual(behaviourPaths(["sidwave/package.json", "package-lock.json"], decide(before, bump)), []);
  assert.deepEqual(behaviourPaths(["sidwave/package.json"], decide(before, dep)), ["sidwave/package.json"]);
  assert.deepEqual(behaviourPaths(["package.json"], () => true), []);
});

test("Markdown below data is exempt; other files below data stay behaviour-bearing", () => {
  assert.deepEqual(behaviourPaths(["sidwave/data/sound/sidwave.md", "sidwave/data/x/README.md"]), []);
  assert.deepEqual(behaviourPaths(["sidwave/data/sound/sidwave.md", "sidwave/data/sound/x.json"]), ["sidwave/data"]);
  assert.deepEqual(behaviourPaths(["sidwave/data/compose/profiles.md", "sidwave/data/y.yaml"]), ["sidwave/data"]);
});

test("only assertion failures are counted in TAP output; timeouts, load errors and failing parents are not", () => {
  const tap = [
    "TAP version 13",
    "# Subtest: a.test.mjs",
    "    # Subtest: asserts",
    "    not ok 1 - asserts",
    "      ---",
    "      duration_ms: 1",
    "      failureType: 'testCodeFailure'",
    "      error: 'Expected values to be strictly equal'",
    "      code: 'ERR_ASSERTION'",
    "      ...",
    "    # Subtest: times out",
    "    not ok 2 - times out",
    "      ---",
    "      failureType: 'testTimeoutFailure'",
    "      code: 'ERR_TEST_FAILURE'",
    "      ...",
    "    ok 3 - fine",
    "not ok 1 - a.test.mjs",
    "  ---",
    "  failureType: 'subtestsFailed'",
    "  code: 'ERR_TEST_FAILURE'",
    "  ...",
    "not ok 2 - b.test.mjs",
    "  ---",
    "  code: 'ERR_MODULE_NOT_FOUND'",
    "  ...",
  ].join("\n");
  assert.equal(assertionFailures(tap), 1);
  assert.equal(assertionFailures("ok 1 - fine\n"), 0);
});

test("only changed *.test.mjs files are selected, relative to their package", () => {
  assert.deepEqual(selectTests([
    "sidwave/test/a.test.mjs", "sidwave/test/compat/b.test.mjs", "sidwave/test/helpers/h.mjs", "sidwave/test/fixtures/x.yaml",
    "6502-toolkit/test/c.test.mjs", "sidwave/src/a.test.mjs", "README.md",
  ]), { sidwave: ["test/a.test.mjs", "test/compat/b.test.mjs"], "6502-toolkit": ["test/c.test.mjs"] });
});

/** A throwaway repository with a copy of the script, a base commit and a head commit that changes `changes`. */
function repo(changes) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "revert-proof-test-"));
  const run = (...args) => {
    const result = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  };
  const put = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  run("init", "-q", "-b", "main");
  put("scripts/revert-proof.mjs", fs.readFileSync(script));
  put("sidwave/src/a.ts", "export const a = 1;\n");
  put("sidwave/test/a.test.mjs", "// base\n");
  run("add", "-A");
  run("commit", "-q", "-m", "base");
  run("checkout", "-q", "-b", "pr");
  for (const [file, text] of Object.entries(changes)) put(file, text);
  run("add", "-A");
  run("commit", "-q", "-m", "change");
  const result = spawnSync(process.execPath, ["scripts/revert-proof.mjs", "--base", "main", "--dry-run"], { cwd: dir, encoding: "utf8" });
  fs.rmSync(dir, { recursive: true, force: true });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

test("a change without a behaviour-bearing file has nothing to revert", () => {
  const result = repo({ "sidwave/test/new.test.mjs": "// t\n" });
  assert.equal(result.status, 0);
  assert.match(result.output, /nothing to revert/);
});

test("a change below src without a new or changed test file fails", () => {
  const result = repo({ "sidwave/src/a.ts": "export const a = 2;\n" });
  assert.equal(result.status, 1);
  assert.match(result.output, /no \*\.test\.mjs file was added or modified/);
});

test("a change below src with a changed test file lists the tests it would run", () => {
  const result = repo({ "sidwave/src/a.ts": "export const a = 2;\n", "sidwave/test/a.test.mjs": "// changed\n", "sidwave/test/other.test.mjs": "// new\n" });
  assert.equal(result.status, 0);
  assert.match(result.output, /reverting sidwave\/src/);
  assert.match(result.output, /sidwave: test\/a\.test\.mjs test\/other\.test\.mjs/);
});

test("a change below data or scripts counts as behaviour-bearing too", () => {
  for (const file of ["sidwave/data/sound/x.json", "sidwave/scripts/x.mjs", "sidwave/package.json"]) {
    const result = repo({ [file]: "x\n" });
    assert.equal(result.status, 1, file);
    assert.match(result.output, /no \*\.test\.mjs file was added or modified/);
  }
});
