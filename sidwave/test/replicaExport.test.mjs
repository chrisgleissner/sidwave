// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// The package subpath sidwave/replica.
import { readFileSync } from "node:fs";
import test from "#test/runner";
import assert from "#test/assert";

test("the package exports the replica measure", async () => {
  const { exports } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const { types, default: target } = exports["./replica"];
  assert.equal(types, target.replace(/\.js$/, ".d.ts"));
  const replica = await import(target.replace("./dist/", "../src/"));
  assert.deepEqual(Object.keys(replica).sort(), ["HEARING_RATE", "REPLICA_SCHEMA", "abxPage", "formatReplica", "judgeReplica"]);
});
