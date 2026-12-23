#!/usr/bin/env node
// Fetches the third-party tools and example songs of the differential tests, as pinned in
// test/fixtures/differential.lock.json, and prints the environment variables that make the tests find them.
//
//   node scripts/fetch-differential-tools.mjs [--dir <cache>] [--github-env] [--only <id,...>]
//
// Every download is verified against the SHA-256 of the lock file before it is stored or extracted. A mismatch stops the
// script with a message that names the entry, the URL and both checksums. Archives that are already in the cache are
// verified again and reused; nothing is written into the repository. GoatTracker's gt2reloc is built from the source
// archive (needs gcc, g++, make, unzip and the SDL 1.2 development files for sdl-config).
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

export const LOCK_PATH = fileURLToPath(new URL("../test/fixtures/differential.lock.json", import.meta.url));

export class DifferentialToolError extends Error {
  constructor(message) { super(message); this.name = "DifferentialToolError"; }
}

export function loadLock(file = LOCK_PATH) {
  const lock = JSON.parse(fs.readFileSync(file, "utf8"));
  if (lock.schema !== 1) throw new DifferentialToolError(`${file}: unsupported lock schema ${lock.schema}`);
  return lock;
}

export const sha256Of = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

/** Throws a DifferentialToolError that names the entry, the URL and both checksums when the bytes do not match the lock. */
export function verifyChecksum(id, entry, bytes) {
  const actual = sha256Of(bytes);
  if (actual !== entry.sha256) {
    throw new DifferentialToolError(
      `checksum mismatch for ${id} (${entry.name} ${entry.version}): expected SHA-256 ${entry.sha256}, got ${actual} from ${entry.url}. ` +
      "The download is not the file the lock pins. Do not update the lock unless the new file has been checked against its project.");
  }
}

/**
 * Downloads a URL. Each attempt times out after `timeoutMs`; a failed attempt (network error, timeout, HTTP 5xx or 429)
 * is retried with a doubling backoff. Other HTTP errors fail at once. `sleep` is replaced in tests.
 */
export async function httpDownload(url, { attempts = 3, timeoutMs = 120_000, backoffMs = 2000, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  let last;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (attempt > 1) await sleep(backoffMs * 2 ** (attempt - 2));
    try {
      const response = await fetch(url, { redirect: "follow", headers: { "user-agent": "sidwave-differential-fetch" }, signal: AbortSignal.timeout(timeoutMs) });
      if (response.ok) return Buffer.from(await response.arrayBuffer());
      last = new DifferentialToolError(`download of ${url} failed: HTTP ${response.status}`);
      if (response.status < 500 && response.status !== 429) throw last;
    } catch (error) {
      if (error === last) throw error;
      last = new DifferentialToolError(`download of ${url} failed: ${error.name === "TimeoutError" ? `no complete response within ${timeoutMs} ms` : error.message}`);
    }
  }
  throw new DifferentialToolError(`${last.message} (after ${attempts} attempts)`);
}

/** Returns the verified bytes of an entry, from the cache when present, else from `download` (stored only after the check). */
export async function fetchVerified(id, entry, cacheDir, download = httpDownload) {
  const file = path.join(cacheDir, "downloads", `${entry.sha256}-${path.basename(new URL(entry.url).pathname.replace(/\/download$/, "")) || id}`);
  if (fs.existsSync(file)) {
    const cached = fs.readFileSync(file);
    try { verifyChecksum(id, entry, cached); return { file, bytes: cached, cached: true }; } catch { fs.rmSync(file, { force: true }); }
  }
  const bytes = await download(entry.url);
  verifyChecksum(id, entry, bytes);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
  return { file, bytes, cached: false };
}

/**
 * The environment of every child process: only PATH and HOME, plus the variables the caller names. The downloaded
 * sources are third-party code, so the build must not see the credentials and tokens of the CI runner (GITHUB_*, RUNNER_*).
 */
export const minimalEnv = (extra = {}, env = process.env) => ({ PATH: env.PATH ?? "/usr/bin:/bin", HOME: env.HOME ?? os.homedir(), ...extra });

const run = (cmd, args, options = {}) => {
  try { return execFileSync(cmd, args, { stdio: ["ignore", "pipe", "pipe"], env: minimalEnv(), ...options }); } catch (error) {
    throw new DifferentialToolError(`${cmd} ${args.join(" ")} failed: ${error.code === "ENOENT" ? `${cmd} is not installed` : String(error.stderr ?? error.message).slice(-2000)}`);
  }
};

function extract(entry, archive, target) {
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });
  if (entry.archive === "tar.gz") run("tar", ["xzf", archive, "-C", target, "--strip-components=1"]);
  else if (entry.archive === "zip") run("unzip", ["-q", archive, "-d", target]);
  else throw new DifferentialToolError(`unknown archive type ${entry.archive}`);
}

/** The Makefile of GoatTracker 2.77 needs these flags on current compilers (see doc/interchange.md). The zip ships stale object files for Windows. */
function buildGt2reloc(root) {
  const src = path.join(root, "src");
  run("find", [src, "-name", "*.o", "-delete"]);
  run("make", ["-j", String(Math.max(1, Math.min(4, os.availableParallelism()))), "../linux/gt2reloc"], { cwd: src, env: minimalEnv({ CFLAGS: "-U_FORTIFY_SOURCE -fno-stack-protector -w" }) });
  const binary = path.join(root, "linux", "gt2reloc");
  if (!fs.existsSync(binary)) throw new DifferentialToolError(`gt2reloc was not built at ${binary}`);
  return binary;
}

/**
 * Fetches, verifies, unpacks and (for GoatTracker) builds every entry. Returns the environment variables for the tests.
 * `download` replaces the HTTP client in tests.
 */
export async function fetchAll({ lock = loadLock(), cacheDir, only, download = httpDownload, log = () => {} } = {}) {
  const env = {};
  const hvscRoot = path.join(cacheDir, "hvsc");
  for (const [id, entry] of Object.entries(lock.entries)) {
    if (only && !only.includes(id)) continue;
    if (entry.archive === "files") {
      // A list of single files under one base URL, each pinned by its own SHA-256 (the CGSC songs of the MUS tests).
      const root = path.join(cacheDir, id);
      fs.rmSync(root, { recursive: true, force: true });
      for (const f of entry.files) {
        const target = path.resolve(root, f.name);
        if (!target.startsWith(`${path.resolve(root)}${path.sep}`)) throw new DifferentialToolError(`${id}: file name ${f.name} leaves the target directory`);
        const single = { name: `${entry.name}, ${f.name}`, version: entry.version, url: new URL(f.name.split("/").map(encodeURIComponent).join("/"), entry.url).href, sha256: f.sha256 };
        const { bytes } = await fetchVerified(id, single, cacheDir, download);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, bytes);
      }
      log(`${id}: ${entry.name}, ${entry.files.length} files, each verified against its SHA-256`);
      env.SIDWAVE_CGSC_PINNED_DIR = root;
      continue;
    }
    const { file, bytes, cached } = await fetchVerified(id, entry, cacheDir, download);
    log(`${id}: ${entry.name} ${entry.version}, SHA-256 ${entry.sha256} ${cached ? "(cached)" : "(downloaded)"}`);
    if (entry.archive === "file") {
      const target = path.join(hvscRoot, entry.hvscPath);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, bytes);
      env.SIDWAVE_HVSC_DIR = hvscRoot;
      continue;
    }
    const root = path.join(cacheDir, "tools", `${id}-${entry.sha256.slice(0, 12)}`);
    // Unpacked and built on every run from the verified archive; only downloads are ever reused.
    extract(entry, file, root);
    if (entry.build === "gt2reloc") buildGt2reloc(root);
    if (id === "goattracker") { env.GT2RELOC = path.join(root, "linux", "gt2reloc"); env.SIDWAVE_GT_EXAMPLES = path.join(root, "examples"); }
    else if (id === "sidfactory2") env.SIDWAVE_SF2_DIR = root;
    else if (id === "cheesecutter") env.SIDWAVE_CHEESECUTTER_DIR = root;
    else if (id === "cheesecutter-stereo") env.SIDWAVE_CHEESECUTTER_STEREO_DIR = root;
    else if (id === "sid-wizard") env.SIDWAVE_SIDWIZARD_DIR = root;
  }
  return env;
}

export function parseArgs(argv) {
  const options = { dir: process.env.SIDWAVE_DIFFERENTIAL_DIR ?? path.join(os.homedir(), ".cache", "sidwave-differential"), githubEnv: false, only: undefined };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--dir") options.dir = path.resolve(argv[++i] ?? "");
    else if (argv[i] === "--github-env") options.githubEnv = true;
    else if (argv[i] === "--only") options.only = (argv[++i] ?? "").split(",").filter(Boolean);
    else throw new DifferentialToolError(`unknown argument ${argv[i]}`);
  }
  return options;
}

export async function main(argv, { stdout = process.stdout, githubEnvFile = process.env.GITHUB_ENV, download = httpDownload } = {}) {
  const options = parseArgs(argv);
  const env = await fetchAll({ cacheDir: options.dir, only: options.only, download, log: (line) => stdout.write(`# ${line}\n`) });
  // SIDWAVE_DIFFERENTIAL=1 turns every skipped differential test into an error (test/helpers/differentialTools.mjs).
  env.SIDWAVE_DIFFERENTIAL = "1";
  const lines = Object.entries(env).map(([k, v]) => `${k}=${v}`);
  stdout.write(`${lines.join("\n")}\n`);
  if (options.githubEnv) {
    if (!githubEnvFile) throw new DifferentialToolError("--github-env needs the GITHUB_ENV environment variable");
    fs.appendFileSync(githubEnvFile, `${lines.join("\n")}\n`);
  }
  return env;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`fetch-differential-tools: ${error.message}\n`);
    process.exit(error instanceof DifferentialToolError ? 2 : 1);
  });
}
