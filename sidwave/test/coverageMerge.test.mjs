// The line tables of the coverage shards: text that Bun lists only for functions that never run does not count as code.
import test from "#test/runner";
import assert from "#test/assert";
import { mergeShards } from "../../scripts/run-package-coverage.mjs";

const shard = (lines) => new Map([["src/a.ts", new Map(lines)]]);
const merge = (...shards) => [...mergeShards(shards.map(shard)).get("src/a.ts")].sort(([a], [b]) => a - b);

test("inner lines of a template literal are dropped when another shard runs the code around them", () => {
  // Lines 3 to 5 are assembly text. The first shard only loads the file.
  assert.deepEqual(merge([[1, 1], [2, 0], [3, 0], [4, 0], [5, 0], [6, 0]], [[1, 1], [2, 7], [6, 7]]), [[1, 1], [2, 7], [6, 7]]);
});

test("lines that no shard runs stay uncovered", () => {
  // A branch that is not taken is listed with 0 also where its function runs.
  assert.deepEqual(merge([[2, 0], [3, 0], [4, 0]], [[2, 5], [3, 0], [4, 5]]), [[2, 5], [3, 0], [4, 5]]);
  // The function never runs, or the code on one side of the line does not.
  assert.deepEqual(merge([[2, 0], [3, 0], [4, 0]], [[2, 0], [3, 0], [4, 0]]), [[2, 0], [3, 0], [4, 0]]);
  assert.deepEqual(merge([[2, 0], [3, 0], [4, 0]], [[2, 5], [4, 0]]), [[2, 5], [3, 0], [4, 0]]);
  assert.deepEqual(merge([[3, 0]], [[1, 5]]), [[1, 5], [3, 0]]);
});

test("a line keeps its highest count", () => {
  assert.deepEqual(merge([[1, 2], [2, 0]], [[1, 5], [2, 3]]), [[1, 5], [2, 3]]);
});
