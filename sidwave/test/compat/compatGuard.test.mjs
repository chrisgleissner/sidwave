// The compat-guard script: it rejects a change to a manifest entry of a frozen version and accepts changes to later versions.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { frozenChanges } from "../../scripts/compat-guard.mjs";

const guard = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "compat-guard.mjs");
const entry = (version, hash = "aa") => ({ version, source: hash, kind: "score", parse: "ok", prg: { once: hash, loop: hash }, psid: [hash], game: hash });
const base = () => ({ format: 1, entries: { "a15.yaml": entry("1.5"), "a10.yaml": entry("1.0"), "b16.yaml": entry("1.6") } });

function run(baseManifest, headManifest, extra = ["--frozen-through", "1.5"]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "compat-guard-"));
  try {
    const head = path.join(dir, "head.json");
    fs.writeFileSync(head, JSON.stringify(headManifest));
    const args = [guard, "--head", head, ...extra];
    if (baseManifest !== undefined) {
      fs.writeFileSync(path.join(dir, "base.json"), JSON.stringify(baseManifest));
      args.push("--base", path.join(dir, "base.json"));
    } else {
      args.push("--base", path.join(dir, "missing.json"));
    }
    const result = spawnSync(process.execPath, args, { encoding: "utf8" });
    return { status: result.status, output: `${result.stdout}${result.stderr}` };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("an unchanged manifest and new entries of any version pass", () => {
  assert.deepEqual(frozenChanges(base(), base(), "1.5"), []);
  const head = base();
  head.entries["new15.yaml"] = entry("1.5");
  head.entries["new16.yaml"] = entry("1.6");
  assert.deepEqual(frozenChanges(base(), head, "1.5"), []);
});

test("a hand-edited 1.5 entry is rejected, whichever field changed", () => {
  for (const edit of [(e) => { e.prg.once = "bb"; }, (e) => { e.prg.loop = "bb"; }, (e) => { e.psid = ["bb"]; }, (e) => { e.game = null; }, (e) => { e.source = "bb"; }, (e) => { e.version = "1.6"; }]) {
    const head = base();
    edit(head.entries["a15.yaml"]);
    assert.deepEqual(frozenChanges(base(), head, "1.5"), ["a15.yaml: the entry of version 1.5 changed"]);
  }
});

test("a removed entry of 1.0 to 1.5 is rejected", () => {
  const head = base();
  delete head.entries["a10.yaml"];
  assert.deepEqual(frozenChanges(base(), head, "1.5"), ["a10.yaml: the entry of version 1.0 disappeared"]);
});

test("entries of 1.6 may change or disappear", () => {
  const head = base();
  head.entries["b16.yaml"] = entry("1.6", "cc");
  assert.deepEqual(frozenChanges(base(), head, "1.5"), []);
  delete head.entries["b16.yaml"];
  assert.deepEqual(frozenChanges(base(), head, "1.5"), []);
});

test("the version threshold compares numbers, not text", () => {
  assert.deepEqual(frozenChanges({ entries: { "x.yaml": entry("1.10") } }, { entries: {} }, "1.5"), []);
  assert.deepEqual(frozenChanges({ entries: { "x.yaml": entry("1.9") } }, { entries: {} }, "1.10"), ["x.yaml: the entry of version 1.9 disappeared"]);
  assert.deepEqual(frozenChanges({ entries: { "x.yaml": entry("1.5") } }, { entries: {} }, "1.5"), ["x.yaml: the entry of version 1.5 disappeared"]);
});

test("the command exits with status 1 for a hand-edited 1.5 entry and names the file", () => {
  const head = base();
  head.entries["a15.yaml"].prg.once = "bb";
  const result = run(base(), head);
  assert.equal(result.status, 1);
  assert.match(result.output, /a15\.yaml: the entry of version 1\.5 changed/);
});

test("the command passes for an unchanged manifest, for a changed 1.6 entry and when the base has no manifest", () => {
  assert.equal(run(base(), base()).status, 0);
  const head = base();
  head.entries["b16.yaml"] = entry("1.6", "cc");
  assert.equal(run(base(), head).status, 0);
  const none = run(undefined, base());
  assert.equal(none.status, 0);
  assert.match(none.output, /no manifest/);
});

test("entries are compared by content, not by the order of their keys", () => {
  const head = base();
  head.entries["a15.yaml"] = { game: "aa", psid: ["aa"], prg: { loop: "aa", once: "aa" }, parse: "ok", kind: "score", source: "aa", version: "1.5" };
  assert.deepEqual(frozenChanges(base(), head, "1.5"), []);
});

test("the command needs --base and --frozen-through", () => {
  assert.equal(spawnSync(process.execPath, [guard], { encoding: "utf8" }).status, 2);
  assert.equal(spawnSync(process.execPath, [guard, "--base", "x.json"], { encoding: "utf8" }).status, 2);
});

test("the frozen version may rise in a pull request but not fall", () => {
  assert.equal(run(base(), base(), ["--frozen-through", "1.5", "--head-frozen-through", "1.6"]).status, 0);
  const result = run(base(), base(), ["--frozen-through", "1.5", "--head-frozen-through", "1.4"]);
  assert.equal(result.status, 1);
  assert.match(result.output, /fell from 1\.5 to 1\.4/);
});

test("the version of an entry that the base freezes is the one of the base, whatever the head says", () => {
  const head = base();
  head.entries["a15.yaml"].prg.once = "bb";
  assert.equal(run(base(), head, ["--frozen-through", "1.5", "--head-frozen-through", "1.9"]).status, 1);
});
