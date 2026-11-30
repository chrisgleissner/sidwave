// Shared code of the backward-compatibility harness (test/compat/, scripts/compat-*.mjs).
//
// The harness freezes the compiled bytes of every committed SIDWave score up to the version in
// test/compat/frozen-through.txt. The corpus is every score file below the directories in CORPUS_ROOTS. For each file,
// test/compat/manifest.json records the SHA-256 of
//   - the source file,
//   - the PRG compiled with loop: false and with loop: true,
//   - the PSID of each song,
//   - the game image at a fixed layout.
// A score that is added to one of the directories joins the manifest with `compat-update`. `compat-update` also freezes
// the inline documents of the test files (compat-inline.mjs) and the standalone YAML blocks of the documentation.
//
// Run the scripts with: node --import tsx/esm scripts/compat-<name>.mjs
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as yamlParse, stringify as yamlStringify } from "yaml";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveToPrg, compileSidwaveToSid } from "../src/sidwaveCompiler.js";
import { compileSidwave } from "../src/sidwaveGame.js";
import { confinedReadOptions } from "../src/sidwaveOps.js";
import { canonicalJson, compareVersions } from "./compat-guard.mjs";

export { canonicalJson, compareVersions, frozenChanges } from "./compat-guard.mjs";

/** The package directory (the one that contains src/, test/ and scripts/). */
export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const MANIFEST_FILE = "test/compat/manifest.json";
export const MANIFEST_FORMAT = 1;
/** The highest version whose entries are frozen. The release process raises it (see the README of the repository). */
export const FROZEN_THROUGH_FILE = "test/compat/frozen-through.txt";
/** Directories (relative to the package) whose YAML files are scanned for scores. Subdirectories are included. */
export const CORPUS_ROOTS = ["data/sound/examples", "examples/game", "test/fixtures", "test/projects", "test/compat/inline", "test/compat/spec-blocks", "test/compat/generated"];
/** The fixed game layout of the manifest. The first layout that the score fits is used. */
export const GAME_LAYOUTS = [
  { origin: 0x3001, dataOrigin: 0x9001, zeroPage: 0x40 },
  { origin: 0x3001, dataOrigin: 0x5001, zeroPage: 0x40 },
];

export const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

export function readFrozenThrough(root = PACKAGE_ROOT) {
  const text = fs.readFileSync(path.join(root, FROZEN_THROUGH_FILE), "utf8").trim();
  if (!/^\d+\.\d+$/.test(text)) throw new Error(`${FROZEN_THROUGH_FILE} must contain a version such as 1.5, not "${text}"`);
  return text;
}

function listFiles(dir, pattern) {
  if (!fs.existsSync(dir)) return [];
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listFiles(full, pattern));
    else if (pattern.test(entry.name)) files.push(full);
  }
  return files.sort();
}

/**
 * What a text declares: its `sidwave` version and whether it is a library. The version is read from the text of the
 * `sidwave:` line, not from the parsed number, because YAML reads 1.10 as 1.1. Returns undefined when the text is not a
 * SIDWave document.
 */
export function declaredVersion(text) {
  let raw;
  try { raw = yamlParse(text); } catch { return undefined; }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw) || raw.sidwave === undefined) return undefined;
  const written = /^\s*["']?sidwave["']?\s*:\s*["']?(\d+\.\d+)/m.exec(text);
  const fallback = String(raw.sidwave);
  return { version: written ? written[1] : /^\d+$/.test(fallback) ? `${fallback}.0` : fallback, library: raw.library !== undefined };
}

/** The files of the corpus, as paths relative to the package with forward slashes, sorted. */
export function discoverCorpus(root = PACKAGE_ROOT) {
  const found = [];
  for (const dir of CORPUS_ROOTS) {
    for (const file of listFiles(path.join(root, dir), /\.ya?ml$/)) {
      if (declaredVersion(fs.readFileSync(file, "utf8"))) found.push(path.relative(root, file).split(path.sep).join("/"));
    }
  }
  return [...new Set(found)].sort();
}

const PROJECT_DIR = /^test\/projects\/[^/]+/;

/**
 * Scores of a project under test/projects import libraries relative to their own directory, and `pkg:` imports need the
 * project's `pkgs` directory to be named `node_modules` (which git ignores). A project is therefore compiled from a
 * temporary copy.
 */
export function projectWorkspace(root = PACKAGE_ROOT) {
  const copies = new Map();
  return {
    resolve(rel) {
      const match = PROJECT_DIR.exec(rel);
      if (!match) return path.join(root, rel);
      if (!copies.has(match[0])) {
        const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sidwave-compat-")));
        fs.cpSync(path.join(root, match[0]), dir, { recursive: true });
        if (fs.existsSync(path.join(dir, "pkgs"))) fs.renameSync(path.join(dir, "pkgs"), path.join(dir, "node_modules"));
        copies.set(match[0], dir);
      }
      return path.join(copies.get(match[0]), rel.slice(match[0].length + 1));
    },
    dispose() {
      for (const dir of copies.values()) fs.rmSync(dir, { recursive: true, force: true });
      copies.clear();
    },
  };
}

function attempt(fn) {
  try { return fn(); } catch { return null; }
}

/** Compiles one score and returns the manifest entry: source hash and the hashes of every output. */
export function computeEntry(rel, workspace, root = PACKAGE_ROOT) {
  const bytes = fs.readFileSync(path.join(root, rel));
  const declared = declaredVersion(bytes.toString("utf8"));
  const entry = { version: declared.version, source: sha256(bytes) };
  // A library has no timeline. The scores that import it compile it, and its source hash is part of its entry.
  if (declared.library) return { ...entry, kind: "library" };
  const file = workspace.resolve(rel);
  let doc;
  try {
    doc = parseSidwave(fs.readFileSync(file, "utf8"), confinedReadOptions(path.dirname(file), [], file));
  } catch {
    return { ...entry, kind: "score", parse: "error" };
  }
  entry.kind = "score";
  entry.parse = "ok";
  entry.prg = {
    once: attempt(() => sha256(compileSidwaveToPrg(doc, { loop: false }).prg)),
    loop: attempt(() => sha256(compileSidwaveToPrg(doc, { loop: true }).prg)),
  };
  entry.psid = attempt(() => Array.from({ length: doc.songs?.length ?? 1 }, (_, song) => {
    const compiled = compileSidwaveToPrg(doc, { song });
    return sha256(compileSidwaveToSid(doc, compiled.prg, { startSong: compiled.startSong ?? song }).sid);
  }));
  entry.game = attempt(() => {
    for (const layout of GAME_LAYOUTS) {
      const build = attempt(() => compileSidwave(doc, { target: "game", ...layout, measure: false }));
      if (build) return sha256(Buffer.concat([Buffer.from(String(build.combinedOrigin)), Buffer.from(build.combined)]));
    }
    return null;
  });
  return entry;
}

export function readManifest(root = PACKAGE_ROOT) {
  const file = path.join(root, MANIFEST_FILE);
  if (!fs.existsSync(file)) return { format: MANIFEST_FORMAT, entries: {} };
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function formatManifest(manifest) {
  const entries = Object.fromEntries(Object.entries(manifest.entries).sort(([a], [b]) => (a < b ? -1 : 1)));
  return `${JSON.stringify({ format: MANIFEST_FORMAT, entries }, null, 2)}\n`;
}

export function writeManifest(manifest, root = PACKAGE_ROOT) {
  fs.writeFileSync(path.join(root, MANIFEST_FILE), formatManifest(manifest));
}

// --- Documents that are frozen as files ----------------------------------------------------------------------------

/** Identity of a document: the hash of its parsed content, so formatting and key order do not matter. */
export function documentId(text) {
  return sha256(canonicalJson(yamlParse(text)));
}

/** The ids of every document of the corpus. */
export function corpusIds(root = PACKAGE_ROOT) {
  return new Set(discoverCorpus(root).map((rel) => documentId(fs.readFileSync(path.join(root, rel), "utf8"))));
}

/**
 * The file a new frozen document is written to: test/compat/inline/sidwave-<version>/inline-<id>.yaml. The directory is not
 * below test/fixtures, because other tests read every file there.
 */
export function inlineFileName(text) {
  return `test/compat/inline/sidwave-${declaredVersion(text).version}/inline-${documentId(text).slice(0, 10)}.yaml`;
}

/** Whether the text is a SIDWave score (not a library) that the parser accepts. */
export function isParseableScore(text, options = {}) {
  const declared = declaredVersion(text);
  if (!declared || declared.library) return false;
  try { parseSidwave(text, options); return true; } catch { return false; }
}

/**
 * Documents longer than this many bytes are not frozen as inline documents. A test writes such a document out in a loop
 * or from a generator, and the result is not something a person wrote into the test file.
 */
export const MAX_INLINE_BYTES = 10000;

/** Texts (YAML, or the YAML form of an object) that are not in the corpus yet, once each. */
export function missingDocuments(documents, root = PACKAGE_ROOT) {
  const known = corpusIds(root);
  const missing = new Map();
  for (const document of documents) {
    try {
      const text = typeof document === "string" ? (document.endsWith("\n") ? document : `${document}\n`) : yamlStringify(document);
      if (text.length > MAX_INLINE_BYTES || !isParseableScore(text)) continue;
      const id = documentId(text);
      if (!known.has(id) && !missing.has(id)) missing.set(id, text);
    } catch {
      // A document that cannot be written as YAML (for example one nested thousands of levels deep) is not a score.
    }
  }
  return [...missing.values()];
}

/** Writes the documents that are not in the corpus yet and returns their file names. */
export function freezeDocuments(documents, root = PACKAGE_ROOT) {
  const written = [];
  for (const text of missingDocuments(documents, root)) {
    const rel = inlineFileName(text);
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
    written.push(rel);
  }
  return written;
}

// --- Blocks of YAML in the documentation -------------------------------------------------------------------------

/** Documents scanned for fenced yaml blocks: relative to the package; the glob is every Markdown file of these directories. */
export const SPEC_DIRS = ["doc", "data/sound"];
export const SPEC_FILES = ["README.md", "../README.md"];
export const SPEC_BLOCK_DIR = "test/compat/spec-blocks";

/**
 * The bodies of the fenced yaml blocks of a Markdown text. A fence is three or more backticks or tildes, may be indented
 * by up to three spaces or more inside a list, and may carry further words after `yaml` or `yml` (an info string).
 */
export function yamlBlocks(markdown) {
  const blocks = [];
  const lines = markdown.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const open = /^(\s*)(`{3,}|~{3,})\s*ya?ml\b.*$/i.exec(lines[i]);
    if (!open) continue;
    const [, indent, fence] = open;
    const body = [];
    for (i++; i < lines.length; i++) {
      const close = /^\s*(`{3,}|~{3,})\s*$/.exec(lines[i]);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) break;
      body.push(lines[i].startsWith(indent) ? lines[i].slice(indent.length) : lines[i].trimStart());
    }
    blocks.push(`${body.join("\n")}\n`);
  }
  return blocks;
}

/**
 * The standalone blocks of the documentation as { name, text }, where the name is relative to the spec-blocks directory.
 * A block counts when it parses as a score. Blocks with `imports` are resolved with the import resolver of the
 * repository, relative to the document that contains them.
 */
export function extractSpecBlocks(root = PACKAGE_ROOT) {
  const sources = [...SPEC_FILES, ...SPEC_DIRS.flatMap((dir) => listFiles(path.join(root, dir), /\.md$/).map((file) => path.relative(root, file).split(path.sep).join("/")))];
  const result = new Map();
  for (const source of [...new Set(sources)]) {
    const file = path.join(root, source);
    if (!fs.existsSync(file)) continue;
    const slug = `${source.startsWith("../") ? "repo-" : ""}${path.basename(source, ".md").toLowerCase()}`;
    for (const text of yamlBlocks(fs.readFileSync(file, "utf8"))) {
      if (!isParseableScore(text, confinedReadOptions(path.dirname(file), [], file))) continue;
      // The name comes from the content, so that editing the document elsewhere does not rename a frozen block.
      result.set(`${slug}-${sha256(text).slice(0, 10)}.yaml`, text);
    }
  }
  return result;
}
