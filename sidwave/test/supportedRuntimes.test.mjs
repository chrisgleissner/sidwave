// The supported Node.js versions: every package declares the same minimum, and the oldest Node.js version that CI
// tests is the major version of that minimum, so the declared support is the tested support.
import fs from "node:fs";
import test from "#test/runner";
import assert from "#test/assert";

const root = new URL("../../", import.meta.url);
const read = (file) => fs.readFileSync(new URL(file, root), "utf8");
const MINIMUM = ">=22.12";

test("every package requires Node.js 22.12 or later, and CI tests that major version as its oldest", () => {
  for (const file of ["package.json", "sidwave/package.json", "6502-toolkit/package.json"]) {
    assert.equal(JSON.parse(read(file)).engines.node, MINIMUM, file);
  }
  const versions = [...read(".github/workflows/ci.yaml").matchAll(/\{ runtime: node, node: (\d+) \}/g)].map((m) => Number(m[1]));
  assert.ok(versions.length >= 2, `CI tests ${versions.length} Node.js versions`);
  assert.equal(Math.min(...versions), 22);
});
