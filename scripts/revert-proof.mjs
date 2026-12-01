#!/usr/bin/env node
/**
 * Revert proof: shows that the tests of a pull request fail without the change they test.
 *
 *   node scripts/revert-proof.mjs [--base <ref>] [--root <repository>] [--dry-run]
 *
 * CI runs the copy of this file from the base branch with --root set to the checkout of the pull request, so that a
 * pull request cannot change the check it is judged by.
 *
 * 1. Lists the files that HEAD changed against `git merge-base <ref> HEAD`.
 * 2. Behaviour-bearing files are the files below <package>/src, <package>/data and <package>/scripts, the package.json
 *    of each package and the package.json of the repository. A package.json counts only when a field other than
 *    "version" changed (parsed JSON of the merge-base compared with HEAD), so a version bump alone is exempt.
 *    Markdown files (*.md) are exempt everywhere, also below <package>/data (the language specification is there); other
 *    files below data, such as JSON, YAML and library files, stay behaviour-bearing. When none changed, nothing can be
 *    reverted and the command succeeds. Everything else is exempt: tests, test fixtures, documentation (*.md, doc/), the
 *    repository scripts below scripts/, and .github/. A pull request that changes only exempt files therefore needs no proof, and a change to
 *    scripts/ at the repository root (for example this file) is reviewed by hand.
 * 3. Otherwise it selects the test files (<package>/test/**\/*.test.mjs) that the pull request added or modified. When
 *    there are none, the command fails.
 * 4. It checks out HEAD in a temporary git worktree, replaces each behaviour-bearing path that the pull request changed
 *    by its state at the base commit (a path that did not exist there is removed), builds both packages in the worktree
 *    (so that sidwave and 6502-toolkit resolve to the worktree and 6502-toolkit/dist comes from the reverted sources),
 *    and runs the selected test files there with the Node test runner and the TAP reporter.
 * 5. The proof holds when at least one test failed because an assertion failed (error code ERR_ASSERTION). A run in
 *    which tests fail for another reason (timeouts, a module that cannot be loaded, a build error) and none fails an
 *    assertion is inconclusive and fails the command with status 2. When every selected test passes, the command fails
 *    with status 1.
 *
 * Needs the dependencies installed in this checkout (`npm ci`). The checkout itself is not modified.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const PACKAGES = ["sidwave", "6502-toolkit"];
const REVERT_DIRS = ["src", "data", "scripts"];

/** True when two package.json texts differ only in the "version" field. */
export function onlyVersionChanged(before, after) {
  try {
    const a = JSON.parse(before);
    const b = JSON.parse(after);
    delete a.version;
    delete b.version;
    return JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
  } catch {
    return false;
  }
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((k) => [k, sortKeys(value[k])]));
  return value;
}

/**
 * The paths (relative to the repository) that a change to `files` makes behaviour-bearing: directories and package.json
 * files. `versionOnly(file)` tells whether a changed package.json differs only in its version; such a file is exempt.
 */
export function behaviourPaths(files, versionOnly = () => false) {
  const paths = new Set();
  for (const file of files) {
    if (file === "package.json" && !versionOnly(file)) paths.add(file);
    for (const pkg of PACKAGES) {
      if (file === `${pkg}/package.json` && !versionOnly(file)) paths.add(file);
      if (file.endsWith(".md")) continue;
      for (const dir of REVERT_DIRS) if (file.startsWith(`${pkg}/${dir}/`)) paths.add(`${pkg}/${dir}`);
    }
  }
  return [...paths].sort();
}

/** The added or modified test files, grouped by package, as paths relative to the package. */
export function selectTests(files) {
  const byPackage = {};
  for (const file of files) {
    for (const pkg of PACKAGES) {
      const prefix = `${pkg}/test/`;
      if (file.startsWith(prefix) && file.endsWith(".test.mjs")) (byPackage[pkg] ??= []).push(file.slice(pkg.length + 1));
    }
  }
  return byPackage;
}

/**
 * The number of tests that failed an assertion in the TAP output of the Node test runner. A test failure is a `not ok`
 * line followed by a YAML block; only blocks with the error code ERR_ASSERTION count. Timeouts, load errors and the
 * failures that a failing subtest causes in its parents do not.
 */
export function assertionFailures(tap) {
  let count = 0;
  const lines = tap.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*not ok /.test(lines[i])) continue;
    for (let j = i + 1; j < lines.length && !/^\s*(not ok|ok) /.test(lines[j]); j++) {
      if (/^\s*code: ['"]?ERR_ASSERTION['"]?\s*$/.test(lines[j])) { count++; break; }
    }
  }
  return count;
}

function git(args, cwd) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim()}`);
  return result.stdout;
}

/** A node_modules directory of real entries that link to the installed ones, except the two workspace packages. */
function linkModules(root, work) {
  const source = path.join(root, "node_modules");
  const target = path.join(work, "node_modules");
  fs.mkdirSync(target);
  for (const name of fs.readdirSync(source)) {
    const link = PACKAGES.includes(name) ? path.join(work, name) : path.join(source, name);
    fs.symlinkSync(link, path.join(target, name));
  }
  for (const pkg of PACKAGES) {
    const own = path.join(root, pkg, "node_modules");
    if (fs.existsSync(own)) fs.symlinkSync(own, path.join(work, pkg, "node_modules"), "dir");
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const base = args.includes("--base") ? args[args.indexOf("--base") + 1] : "origin/main";
  const dry = args.includes("--dry-run");
  const root = path.resolve(args.includes("--root") ? args[args.indexOf("--root") + 1] : path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
  const mergeBase = git(["merge-base", base, "HEAD"], root).trim();
  // Added, copied, modified and renamed files; a deleted file is reported by its directory through the other files.
  const files = git(["diff", "--name-only", mergeBase, "HEAD"], root).split("\n").filter(Boolean);
  const show = (ref, file) => spawnSync("git", ["show", `${ref}:${file}`], { cwd: root, encoding: "utf8" });
  const versionOnly = (file) => {
    const before = show(mergeBase, file);
    const after = show("HEAD", file);
    return before.status === 0 && after.status === 0 && onlyVersionChanged(before.stdout, after.stdout);
  };
  const reverted = behaviourPaths(files, versionOnly);
  if (reverted.length === 0) {
    console.log("revert-proof: no behaviour-bearing file changed; there is nothing to revert");
    process.exit(0);
  }
  const selected = Object.entries(selectTests(git(["diff", "--name-only", "--diff-filter=ACMR", mergeBase, "HEAD"], root).split("\n").filter(Boolean)));
  if (selected.length === 0) {
    console.error(`revert-proof: ${reverted.join(", ")} changed but no *.test.mjs file was added or modified`);
    process.exit(1);
  }
  console.log(`revert-proof: base ${mergeBase.slice(0, 10)}; reverting ${reverted.join(", ")}`);
  for (const [pkg, list] of selected) console.log(`  ${pkg}: ${list.join(" ")}`);
  if (dry) process.exit(0);

  const work = fs.mkdtempSync(path.join(os.tmpdir(), "revert-proof-"));
  let proven = 0;
  let inconclusive = 0;
  try {
    git(["worktree", "add", "--detach", work, "HEAD"], root);
    for (const item of reverted) {
      fs.rmSync(path.join(work, item), { recursive: true, force: true });
      if (spawnSync("git", ["cat-file", "-e", `${mergeBase}:${item}`], { cwd: root }).status === 0) git(["checkout", mergeBase, "--", item], work);
    }
    linkModules(root, work);
    const build = spawnSync(process.execPath, [path.join(work, "node_modules", "typescript", "bin", "tsc"), "-b", "6502-toolkit", "sidwave"], { cwd: work, stdio: "inherit" });
    if (build.status !== 0) {
      console.error("revert-proof: inconclusive: the packages do not build with the base sources");
      process.exitCode = 2;
    } else {
      for (const [pkg, list] of selected) {
        const run = spawnSync(process.execPath, ["--import", "tsx/esm", "--test", "--test-reporter=tap", ...list], { cwd: path.join(work, pkg), encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
        process.stdout.write(run.stdout ?? "");
        process.stderr.write(run.stderr ?? "");
        const failed = assertionFailures(run.stdout ?? "");
        console.log(`revert-proof: ${pkg}: exit ${run.status}, ${failed} test(s) failed an assertion`);
        if (failed > 0) proven++;
        else if (run.status !== 0) inconclusive++;
      }
    }
  } finally {
    spawnSync("git", ["worktree", "remove", "--force", work], { cwd: root });
    fs.rmSync(work, { recursive: true, force: true });
  }
  if (process.exitCode === 2) process.exit(2);
  if (proven > 0) {
    console.log("revert-proof: the tests fail against the base sources, as required");
  } else if (inconclusive > 0) {
    console.error("revert-proof: inconclusive: tests failed, but none by an assertion (timeout, load error or crash)");
    process.exit(2);
  } else {
    console.error("revert-proof: every new or changed test passes against the base sources; they do not exercise the change");
    process.exit(1);
  }
}
