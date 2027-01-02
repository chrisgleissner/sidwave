// The texts a visitor meets first stay short, and what they name exists: the two READMEs, the moved reference pages
// and the headers of the bundled scores.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseSidSource } from "../src/sidsource.js";
import { compileSidSourceToPrg } from "../src/sidSourceCompiler.js";

const pkg = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const repo = path.join(pkg, "..");
const read = (file) => fs.readFileSync(file, "utf8");
// The repository README is the front page: it has a centred header, entry cards and a feature grid, so it may be longer.
const READMES = [[path.join(repo, "README.md"), 650, 4], [path.join(pkg, "README.md"), 700, 3]];
const PAGES = [
  ...READMES.map(([file]) => file),
  ...[path.join(pkg, "doc"), path.join(repo, "doc")].flatMap((dir) =>
    fs.readdirSync(dir).filter((name) => name.endsWith(".md")).map((name) => path.join(dir, name))),
];
const withoutCode = (text) => text.replace(/^```[\s\S]*?^```/gm, "");
const rel = (file) => path.relative(repo, file);

test("each README is within its word limit outside code and its badge limit", () => {
  for (const [file, limit, badgeLimit] of READMES) {
    const prose = withoutCode(read(file)).replace(/\]\([^)]*\)/g, "]");
    const words = prose.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
    assert.ok(words <= limit, `${rel(file)} has ${words} words, limit ${limit}`);
    const badges = read(file).match(/!\[[^\]]*\]\([^)]*(?:badge|shields\.io)[^)]*\)/g) ?? [];
    assert.ok(badges.length <= badgeLimit, `${rel(file)} has ${badges.length} badges`);
  }
});

test("every sidsource command and example name in the READMEs exists", () => {
  const checked = new Set();
  for (const [file] of READMES) {
    let found = 0;
    for (const [, block] of read(file).matchAll(/^```sh\n([\s\S]*?)^```/gm)) {
      for (const line of block.split("\n").filter(Boolean)) {
        const used = /^(?:npx )?sidsource ([a-z-]+)(?: ([a-z_]+)(?= |$))?/.exec(line);
        if (!used) {
          assert.match(line, /^npm install (?:sidsource|libsidplayfp-wasm)$/, `${rel(file)}: unchecked command ${line}`);
          continue;
        }
        found += 1;
        const command = used[1];
        if (!checked.has(command)) {
          const help = spawnSync(process.execPath, [path.join(pkg, "bin", "sidsource.js"), command, "--help"], { encoding: "utf8" });
          assert.equal(help.status, 0, `${rel(file)}: no command ${command}: ${help.stderr}`);
          checked.add(command);
        }
        if (used[1] === "examples" && used[2]) assert.ok(fs.existsSync(path.join(pkg, "data/sound/examples", `${used[2]}.yaml`)), used[2]);
      }
    }
    assert.ok(found > 0, `${rel(file)} shows no sidsource command`);
  }
});

const slugs = (file) => new Set([...withoutCode(read(file)).matchAll(/^#{1,6} (.+)$/gm)]
  .map((m) => m[1].toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-")));

test("every relative link of the READMEs and documentation pages names an existing file and heading", () => {
  const broken = [];
  for (const file of PAGES) {
    for (const [, link] of withoutCode(read(file)).matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(?:https?|mailto):/.test(link)) continue;
      const [target, anchor] = link.split("#");
      const resolved = target ? path.resolve(path.dirname(file), target) : file;
      if (!fs.existsSync(resolved) || (anchor && resolved.endsWith(".md") && !slugs(resolved).has(anchor))) broken.push(`${rel(file)}: ${link}`);
    }
  }
  assert.deepEqual(broken, []);
});

test("every page the package README links to is in the published package", () => {
  const published = JSON.parse(read(path.join(pkg, "package.json"))).files;
  for (const [, link] of read(path.join(pkg, "README.md")).matchAll(/\]\((doc\/[^)#]+)/g)) assert.ok(published.includes(link), link);
});

test("the score in the repository README compiles", () => {
  const score = /^```yaml\n([\s\S]*?)^```/m.exec(read(path.join(repo, "README.md")))[1];
  assert.ok(compileSidSourceToPrg(parseSidSource(score)).durationSeconds > 5);
});

test("every bundled score declares 1.9 and starts with at most three short comment lines", () => {
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? (entry.name === "out" ? [] : walk(path.join(dir, entry.name)))
      : entry.name.endsWith(".yaml") ? [path.join(dir, entry.name)] : []);
  const scores = [...walk(path.join(pkg, "data/sound/examples")), ...walk(path.join(pkg, "examples"))];
  assert.ok(scores.length >= 27, `${scores.length} scores`);
  for (const file of scores) {
    const lines = read(file).split("\n");
    const header = lines.findIndex((line) => !line.startsWith("#"));
    assert.ok(header >= 1 && header <= 3, `${rel(file)} starts with ${header} comment lines`);
    assert.ok(lines.slice(0, header).every((line) => line.length <= 100), `${rel(file)} has a long header line`);
    assert.ok(lines.includes("sidsource: 1.9"), `${rel(file)} does not declare 1.9`);
  }
});
