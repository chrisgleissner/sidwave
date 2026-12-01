// Prints the GitHub Release notes for a tag of the form <package>@<version>.
// Source: <package>/release-notes/<version>.md when it exists. Otherwise the "## <version>" section of
// <package>/CHANGELOG.md, followed by the Full Changelog link to the previous tag of the same package.
// Usage: node scripts/release-notes.mjs <tag> [--root <dir>] [--tags <file>]
//   --tags reads the existing tags from a file (one per line) instead of running git.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO_URL = "https://github.com/chrisgleissner/sidwave";
const PACKAGES = ["6502-toolkit", "sidwave"];
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/;

export function parseTag(tag) {
  const at = tag.indexOf("@");
  const pkg = at < 0 ? "" : tag.slice(0, at);
  const version = at < 0 ? "" : tag.slice(at + 1);
  if (!PACKAGES.includes(pkg) || !SEMVER.test(version)) throw new Error(`not a release tag: ${tag}`);
  return { pkg, version };
}

function compareVersions(a, b) {
  const split = (v) => {
    const [core, pre] = v.split(/-(.+)/);
    return { nums: core.split(".").map(Number), pre };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i] - y.nums[i];
  if (x.pre === y.pre) return 0;
  if (x.pre === undefined) return 1;
  if (y.pre === undefined) return -1;
  return x.pre < y.pre ? -1 : 1;
}

/** The tag of the same package with the highest version below the given one, or undefined. */
export function previousTag(tag, existingTags) {
  const { pkg, version } = parseTag(tag);
  const candidates = [];
  for (const t of existingTags) {
    try {
      const parsed = parseTag(t.trim());
      if (parsed.pkg === pkg && compareVersions(parsed.version, version) < 0) candidates.push(parsed);
    } catch {
      // not a release tag of any package
    }
  }
  candidates.sort((a, b) => compareVersions(b.version, a.version));
  return candidates.length > 0 ? `${pkg}@${candidates[0].version}` : undefined;
}

/** The body of the "## <version>" section of a changelog, without the heading, or undefined. */
export function changelogSection(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((l) => l === `## ${version}` || l.startsWith(`## ${version} `));
  if (start < 0) return undefined;
  let end = lines.findIndex((l, i) => i > start && l.startsWith("## "));
  if (end < 0) end = lines.length;
  return lines.slice(start + 1, end).join("\n").trim();
}

export function compareLine(tag, previous) {
  return previous === undefined
    ? `**Full Changelog**: ${REPO_URL}/tree/${tag}`
    : `**Full Changelog**: ${REPO_URL}/compare/${previous}...${tag}`;
}

export function releaseNotes(tag, { root, existingTags }) {
  const { pkg, version } = parseTag(tag);
  const file = path.join(root, pkg, "release-notes", `${version}.md`);
  if (fs.existsSync(file)) return fs.readFileSync(file, "utf8").trim() + "\n";
  const changelogFile = path.join(root, pkg, "CHANGELOG.md");
  const section = fs.existsSync(changelogFile) ? changelogSection(fs.readFileSync(changelogFile, "utf8"), version) : undefined;
  if (!section) throw new Error(`no ${path.join(pkg, "release-notes", `${version}.md`)} and no "## ${version}" section in ${path.join(pkg, "CHANGELOG.md")}`);
  return `${section}\n\n${compareLine(tag, previousTag(tag, existingTags))}\n`;
}

function main(argv) {
  const args = argv.slice(2);
  const tag = args[0];
  if (!tag) throw new Error("usage: node scripts/release-notes.mjs <tag> [--root <dir>] [--tags <file>]");
  const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const root = option("--root") ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
  const tagsFile = option("--tags");
  const existingTags = (tagsFile ? fs.readFileSync(tagsFile, "utf8") : execFileSync("git", ["tag", "-l", "*@*"], { cwd: root, encoding: "utf8" }))
    .split(/\r?\n/)
    .filter(Boolean);
  process.stdout.write(releaseNotes(tag, { root, existingTags }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
    process.exit(1);
  }
}
