// The language grows only through accepted decision records (doc/adr/0022-reasons-for-an-extension.md).
import test from "#test/runner";
import assert from "#test/assert";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fieldsPath, languageFields, schemaHashes, schemaPath } from "../../../scripts/language-fields.mjs";

const adr = path.dirname(fieldsPath);
const records = fs.readdirSync(adr).filter((name) => /^\d{4}-.*\.md$/.test(name)).sort();
const text = (name) => fs.readFileSync(path.join(adr, name), "utf8");
const headings = (name) => [...text(name).matchAll(/^## (.+)$/gm)].map((match) => match[1]);
const status = (name) => /^Status: (.+)$/m.exec(text(name))?.[1] ?? "";
const EXTENSION = ["Need", "Songs", "What was tried", "Scenarios", "Text", "Default", "Validation", "Cost", "Decision"];
const RECORD = ["Context", "Decision", "Consequences", "How it is checked", "Links"];

/** The language 1.8 as it was when the records were introduced. It is never edited; later changes go to `changes`. */
const BASELINE = "db72f70460e4427e6fef73300002cacebbcd5950ebac2ad1610d913f9df3900b";

/** Why a record does not cover a change of the language; empty when it does. */
function recordProblems(number) {
  const record = records.find((name) => name.startsWith(`${number}-`));
  if (!record) return ["no decision record"];
  if (!status(record).startsWith("Accepted")) return [`record ${number} is not accepted`];
  const spec = /\(\.\.\/specs\/(\d{4}-[\w.-]+\.md)\)/.exec(text(record))?.[1];
  if (!spec) return [`record ${number} links to no spec`];
  const found = headings(path.join("..", "specs", spec));
  return EXTENSION.filter((heading) => !found.includes(heading)).map((heading) => `spec ${spec} has no section "${heading}"`);
}

/** The reasons why a schema is not covered by the records; empty when it is. */
function problems(schema, { baseline, extensions, changes }) {
  const known = new Set(baseline.fields), found = [];
  for (const field of languageFields(schema)) if (!known.has(field)) found.push(...recordProblems(extensions[field]).map((why) => `${field}: ${why}`));
  let last = baseline;
  for (const change of changes) {
    if (change.wording) { if (change.structure !== last.structure) found.push(`"${change.wording}": changes more than wording`); }
    else found.push(...recordProblems(change.record).map((why) => `schema change: ${why}`));
    last = change;
  }
  const now = schemaHashes(schema);
  if (now.schema !== last.schema) found.push("the schema changed without an entry in `changes`");
  else if (now.structure !== last.structure) found.push("the last entry in `changes` has a wrong structure hash");
  return found;
}

const schema = JSON.parse(fs.readFileSync(schemaPath, "utf8")), fields = JSON.parse(fs.readFileSync(fieldsPath, "utf8"));

test("every field and value of the language is in SIDSource 1.8 or has an accepted record", () => {
  assert.deepEqual(problems(schema, fields), []);
});

test("a new field, a new nested field and a new value are found", () => {
  const changed = structuredClone(schema);
  changed.properties.magic = { type: "number" };
  changed.$defs.instrument.properties.magic = { enum: ["on"] };
  assert.deepEqual(problems(changed, fields), ["$defs.instrument.magic: no decision record", "$defs.instrument.magic=on: no decision record", "magic: no decision record",
    "the schema changed without an entry in `changes`"]);
});

test("a record that is not about an extension does not cover a field", () => {
  const changed = structuredClone(schema);
  changed.properties.magic = { type: "number" };
  const found = problems(changed, { ...fields, extensions: { magic: "0001" } });
  assert.ok(found.some((line) => line.includes("links to no spec")), found.join("\n"));
});

test("the overview lists every record with its status, under its topic", () => {
  const overview = text("README.md");
  for (const name of records) {
    const row = overview.split("\n").find((line) => line.includes(`(${name})`));
    assert.ok(row, `${name} is missing in the overview`);
    assert.ok(row.includes(`| ${status(name).split(/[,.]/)[0]} |`), `${name}: the status in the overview differs`);
    const heading = overview.slice(0, overview.indexOf(row)).match(/^### .+$/gm)?.at(-1);
    const topic = /^Topic: (.+)$/m.exec(text(name))?.[1];
    assert.equal(heading, `### ${topic}`, `${name}: the topic in the overview differs`);
  }
});

test("every record has the sections of a record, and the spec template those of an extension", () => {
  for (const name of ["_TEMPLATE.md", ...records]) {
    assert.deepEqual(headings(name), RECORD, name);
    assert.match(text(name), /^# (\d{4}|NNNN)\. .+\n\nDate: .+\n\nTopic: .+\n\nStatus: .+\n/, name);
  }
  for (const heading of EXTENSION) assert.ok(headings("../specs/_TEMPLATE.md").includes(heading), heading);
});

test("the numbers of the records run from 0001 without a gap or a repeat", () => {
  assert.deepEqual(records.map((name) => name.slice(0, 4)), records.map((_, index) => String(index + 1).padStart(4, "0")));
  for (const name of records) assert.ok(text(name).startsWith(`# ${name.slice(0, 4)}. `), `${name}: the title has another number`);
});

test("a wider range, an opened type and a changed text need an entry, and an entry for wording covers wording only", () => {
  const entry = (changed, more) => ({ ...fields, changes: [...fields.changes, { ...schemaHashes(changed), ...more }] });
  for (const edit of [(s) => { s.properties.player.properties.init.maxItems = 64; }, (s) => { s.properties.player.additionalProperties = true; },
    (s) => { delete s.properties.global_table.required; }, (s) => { s.properties.player.description = "Other."; }]) {
    const changed = structuredClone(schema);
    edit(changed);
    assert.deepEqual(problems(changed, fields), ["the schema changed without an entry in `changes`"]);
    const wording = changed.properties.player.description === "Other.";
    assert.equal(problems(changed, entry(changed, { wording: "text" })).length, wording ? 0 : 1);
    assert.equal(problems(changed, entry(changed, { record: "0001" })).length, 1);
    // A change entered as wording with the structure hash from before.
    if (!wording) assert.deepEqual(problems(changed, entry(changed, { wording: "text", structure: schemaHashes(schema).structure })), ["the last entry in `changes` has a wrong structure hash"]);
  }
});

test("the list of SIDSource 1.8 is not edited", () => {
  assert.equal(createHash("sha256").update(JSON.stringify(fields.baseline)).digest("hex"), BASELINE);
});
