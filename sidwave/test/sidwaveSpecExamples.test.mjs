// The examples of the language specification (data/sound/sidwave.md) are the reference an author or a language model
// learns SIDWave from. This file checks that:
// 1. every complete example (a YAML block with `sidwave:`) parses and compiles with the compiler of this package, and
//    the schema accepts it;
// 2. the library example and the score that imports it compile together;
// 3. together the examples use every field that sidwave.schema.json defines and every value of every enumeration in it;
// 4. a YAML block without `sidwave:` is a fragment and does not look like a complete score;
// 5. the specification names every alias the parser accepts, every lint code and every built-in instrument.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";
import test from "#test/runner";
import assert from "#test/assert";
import { parseSidwave, SIDWAVE_CHORD_QUALITIES, SIDWAVE_REST_TOKENS, SIDWAVE_TIE_TOKENS, SIDWAVE_WAVEFORM_ALIASES } from "../src/sidwave.js";
import { compileSidwaveToPrg, SIDWAVE_INSTRUMENT_LIBRARY } from "../src/sidwaveCompiler.js";
import { SIDWAVE_LINT_CODES } from "../src/sidwaveLint.js";
import { confinedReadOptions } from "../src/sidwaveOps.js";
import { schemaValidator } from "./helpers/schemaErrors.mjs";

const SPEC_FILE = new URL("../data/sound/sidwave.md", import.meta.url).pathname;
const SPEC = fs.readFileSync(SPEC_FILE, "utf8");
const SCHEMA = JSON.parse(fs.readFileSync(new URL("../data/sound/sidwave.schema.json", import.meta.url), "utf8"));
const schemaErrors = schemaValidator(SCHEMA);

// The 1.8 fields have their examples in a section of their own.
const EXPRESSION = fs.readFileSync(new URL("../data/sound/sidwave-1.8-expression.md", import.meta.url), "utf8");
const blocks = [...(SPEC + EXPRESSION).matchAll(/```yaml\n([\s\S]*?)```/g)].map((m, index) => ({ text: m[1], index, data: YAML.parse(m[1]) }));
const isMap = (data) => data !== null && typeof data === "object" && !Array.isArray(data);
const declared = blocks.filter(({ data }) => isMap(data) && "sidwave" in data);
/** Complete examples: scores that compile on their own. */
const complete = declared.filter(({ data }) => !("library" in data) && !("imports" in data));
const library = declared.find(({ data }) => "library" in data);
const importing = declared.find(({ data }) => "imports" in data && !("library" in data));
const label = ({ text, index }) => `block ${index} (${text.split("\n").find((line) => line.startsWith("title")) ?? text.split("\n")[0]})`;

test("every complete example of the specification parses and compiles", () => {
  assert.ok(complete.length >= 15, `${complete.length} complete examples`);
  for (const example of complete) {
    assert.doesNotThrow(() => compileSidwaveToPrg(parseSidwave(example.text, confinedReadOptions(path.dirname(SPEC_FILE), [], SPEC_FILE))), label(example));
  }
});

test("the schema accepts every complete example of the specification, and the library example as a library file", () => {
  for (const example of [...complete, importing]) assert.deepEqual(schemaErrors(example.data), [], label(example));
  assert.deepEqual(schemaValidator(SCHEMA, SCHEMA.$defs.libraryFile)(library.data), []);
});

test("the library example and the score that imports it compile together", () => {
  assert.ok(library && importing, "the specification has a library example and a score that imports it");
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sidwave-spec-lib-")));
  try {
    const entry = importing.data.imports[0];
    fs.writeFileSync(path.join(dir, entry.from), library.text);
    const file = path.join(dir, "score.yaml");
    const doc = parseSidwave(importing.text, confinedReadOptions(dir, [], file));
    assert.deepEqual(doc.libraries.map((l) => l.name), [library.data.library.name]);
    assert.ok(compileSidwaveToPrg(doc).prg.length > 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** Every property name of the schema with the path where it is defined, and every string enumeration value. */
function schemaFeatures() {
  const properties = new Map();
  const values = new Map();
  const walk = (node, where) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach((n) => walk(n, where));
    if (node.properties) {
      for (const [key, child] of Object.entries(node.properties)) {
        // A reserved property (`not: {}`) is one that the language rejects; it has no example.
        const reserved = child && typeof child === "object" && child.not && Object.keys(child.not).length === 0;
        if (!reserved && !properties.has(key)) properties.set(key, `${where}.${key}`);
        walk(child, `${where}.${key}`);
      }
    }
    if (Array.isArray(node.enum)) for (const value of node.enum) if (typeof value === "string" && !values.has(value)) values.set(value, where);
    if (typeof node.const === "string" && !values.has(node.const)) values.set(node.const, where);
    for (const key of ["items", "additionalProperties", "oneOf", "anyOf", "allOf", "then", "else", "if", "prefixItems", "patternProperties"]) {
      if (node[key] && typeof node[key] === "object") walk(key === "patternProperties" ? Object.values(node[key]) : node[key], where);
    }
  };
  walk(SCHEMA, "$");
  for (const [name, def] of Object.entries(SCHEMA.$defs ?? {})) walk(def, name);
  return { properties, values };
}

function usedFeatures() {
  const keys = new Set();
  const strings = new Set();
  const visit = (value) => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (isMap(value)) {
      for (const [key, child] of Object.entries(value)) { keys.add(key); visit(child); }
      return;
    }
    if (typeof value === "string") {
      strings.add(value);
      for (const token of value.split(/[\s,|()]+/)) strings.add(token);
    } else if (value !== null && value !== undefined) strings.add(String(value));
  };
  for (const { data } of [...complete, library, importing]) visit(data);
  return { keys, strings };
}

test("the examples of the specification use every field of the schema", () => {
  const { properties } = schemaFeatures();
  const { keys } = usedFeatures();
  const missing = [...properties].filter(([key]) => !keys.has(key)).map(([, where]) => where);
  assert.deepEqual(missing, [], "schema fields without a compiling example in the specification");
});

// The examples use canonical spellings, so an alias is covered by the alias table instead of an example. A device or
// layout selector, and a default value, is covered by its row in the reference: an example per device would differ in
// one word.
const ALIASES = new Set([...Object.values(SIDWAVE_WAVEFORM_ALIASES), ...SIDWAVE_REST_TOKENS.slice(1), ...SIDWAVE_TIE_TOKENS.slice(1)]);
const SELECTORS = new Set(["c64u", "u64", "u2plus", "u2", "u2plusl", "ultisid8", "ultisid8+sockets", "narrow", "embed"]);
// The schema of this release still lists the retired versions 1.0 to 1.6; the examples declare 1.7 only.
const RETIRED = (where, value) => where === "$.sidwave" && value !== "1.7";

test("the examples of the specification use every enumerated value of the schema", () => {
  const { values } = schemaFeatures();
  const { strings } = usedFeatures();
  const missing = [...values].filter(([value, where]) => !strings.has(value) && !ALIASES.has(value) && !SELECTORS.has(value) && !RETIRED(where, value))
    .map(([value, where]) => `${where} = ${JSON.stringify(value)}`);
  assert.deepEqual(missing, [], "enumerated values without a compiling example in the specification");
  for (const value of [...ALIASES, ...SELECTORS]) assert.ok(SPEC.includes(`\`${value}\``), `the reference names ${value}`);
});

test("a YAML block without sidwave: is a fragment, not a complete score", () => {
  for (const block of blocks.filter(({ data }) => !isMap(data) || !("sidwave" in data))) {
    const keys = isMap(block.data) ? Object.keys(block.data) : [];
    assert.ok(!(keys.includes("voices") && keys.some((k) => ["timeline", "songs", "tracks"].includes(k))), `${label(block)} looks like a score without sidwave:`);
  }
});

test("the first YAML block is a complete score", () => {
  assert.equal(blocks[0].index, complete[0].index);
});

test("the specification names every alias that the parser accepts", () => {
  const aliasTable = SPEC.slice(SPEC.indexOf("## Accepted aliases"), SPEC.indexOf("## Examples"));
  for (const token of [...SIDWAVE_REST_TOKENS, ...SIDWAVE_TIE_TOKENS]) assert.ok(aliasTable.includes(`\`${token}\``), `rest or tie ${token}`);
  for (const [alias, name] of Object.entries(SIDWAVE_WAVEFORM_ALIASES)) assert.ok(aliasTable.includes(`\`${alias}\``) && aliasTable.includes(`\`${name}\``), alias);
  for (const quality of Object.keys(SIDWAVE_CHORD_QUALITIES)) {
    assert.ok(SPEC.includes(`\`C${quality}\``) || SPEC.includes(`| \`${quality}\` |`) || quality === "", `chord quality ${quality}`);
  }
});

test("the specification lists every lint code and every built-in instrument", () => {
  for (const code of SIDWAVE_LINT_CODES) assert.ok(SPEC.includes(`| \`${code}\``), code);
  for (const name of Object.keys(SIDWAVE_INSTRUMENT_LIBRARY)) assert.ok(SPEC.includes(`\`lib:${name}\``), name);
});
