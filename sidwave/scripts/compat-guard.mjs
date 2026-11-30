// Fails when a pull request changes or removes a manifest entry of a frozen version.
//
//   node compat-guard.mjs --base <manifest.json of the base branch> --frozen-through <version>
//                         [--head <manifest.json>] [--head-frozen-through <version>]
//
// An entry is frozen when its version is at most `--frozen-through`, the value that test/compat/frozen-through.txt has on
// the base branch. The CI job `compat-guard` runs this file as it is on the base branch, with the base manifest, so a
// pull request cannot weaken the check it is judged by. When the base branch has no manifest the guard passes (the pull
// request that introduces the harness). New entries, and entries of later versions, may change freely. The value of
// frozen-through.txt in the pull request may rise (a release freezes one more version) but not fall.
// This file imports nothing from src/, so it runs without a build.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Compares two "major.minor" version strings numerically. */
export function compareVersions(a, b) {
  const [am = 0, an = 0] = String(a).split(".").map(Number);
  const [bm = 0, bn = 0] = String(b).split(".").map(Number);
  return am - bm || an - bn;
}

/** JSON text of a value with the keys of every object in sorted order, so equal values give equal text. */
export function canonicalJson(value) {
  const sorted = (item) => {
    if (Array.isArray(item)) return item.map(sorted);
    if (item !== null && typeof item === "object") return Object.fromEntries(Object.keys(item).sort().map((key) => [key, sorted(item[key])]));
    return item;
  };
  return JSON.stringify(sorted(value));
}

/** The entries of `base` that are frozen through `through` and are missing from `head` or differ from it, as messages. */
export function frozenChanges(base, head, through) {
  const problems = [];
  for (const [file, before] of Object.entries(base.entries ?? {})) {
    if (compareVersions(before.version, through) > 0) continue;
    const after = head.entries?.[file];
    if (after === undefined) problems.push(`${file}: the entry of version ${before.version} disappeared`);
    else if (canonicalJson(after) !== canonicalJson(before)) problems.push(`${file}: the entry of version ${before.version} changed`);
  }
  return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
  const basePath = option("--base");
  const through = option("--frozen-through");
  const headPath = option("--head", path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "test", "compat", "manifest.json"));
  const headThrough = option("--head-frozen-through", through);
  if (!basePath || !/^\d+\.\d+$/.test(through ?? "") || !/^\d+\.\d+$/.test(headThrough ?? "")) {
    console.error("compat-guard: --base <manifest.json> and --frozen-through <version> are required");
    process.exit(2);
  }
  const problems = [];
  if (compareVersions(headThrough, through) < 0) problems.push(`frozen-through.txt fell from ${through} to ${headThrough}`);
  if (!fs.existsSync(basePath) || fs.readFileSync(basePath, "utf8").trim() === "") {
    if (problems.length === 0) {
      console.log("compat-guard: the base branch has no manifest; nothing to compare");
      process.exit(0);
    }
  } else {
    problems.push(...frozenChanges(JSON.parse(fs.readFileSync(basePath, "utf8")), JSON.parse(fs.readFileSync(headPath, "utf8")), through));
  }
  for (const problem of problems) console.error(`compat-guard: ${problem}`);
  if (problems.length) {
    console.error(`compat-guard: entries of versions up to ${through} are frozen; fix the change that altered the bytes instead of updating the manifest`);
    process.exit(1);
  }
  console.log(`compat-guard: no entry of version ${through} or earlier changed`);
}
