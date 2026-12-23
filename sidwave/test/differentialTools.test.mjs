import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DifferentialToolError, fetchAll, httpDownload, minimalEnv, fetchVerified, loadLock, main, parseArgs, sha256Of, verifyChecksum } from "../scripts/fetch-differential-tools.mjs";
import { isRequired, skipUnless, toolPath, FALLBACK } from "./helpers/differentialTools.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "sidwave-fetch-"));
const entry = (bytes, extra = {}) => ({ name: "Tool", version: "1.0", url: "https://example.invalid/tool.tar.gz", sha256: sha256Of(bytes), archive: "file", hvscPath: "a/b.sid", ...extra });

test("the lock pins every entry by https URL, SHA-256, version and licence on an official host", () => {
  const lock = loadLock();
  const hosts = new Set(["sourceforge.net", "codeload.github.com", "hvsc.c64.org", "ftp.acc.umu.se"]);
  const ids = Object.keys(lock.entries);
  for (const id of ["goattracker", "sidfactory2", "cheesecutter", "cheesecutter-stereo", "sid-wizard", "cgsc"]) assert.ok(ids.includes(id), id);
  assert.equal(ids.filter((id) => id.startsWith("hvsc-")).length, 3);
  for (const [id, e] of Object.entries(lock.entries)) {
    const url = new URL(e.url);
    assert.equal(url.protocol, "https:", id);
    assert.ok(hosts.has(url.hostname), `${id}: ${url.hostname}`);
    if (e.archive === "files") {
      assert.ok(e.url.endsWith("/") && e.files.length >= 10, id);
      for (const f of e.files) { assert.match(f.sha256, /^[0-9a-f]{64}$/, `${id}/${f.name}`); assert.ok(!f.name.includes(".."), f.name); }
    } else assert.match(e.sha256, /^[0-9a-f]{64}$/, id);
    for (const key of ["name", "version", "license", "source"]) assert.ok(typeof e[key] === "string" && e[key].length > 0, `${id}.${key}`);
    assert.ok(["zip", "tar.gz", "file", "files"].includes(e.archive), id);
    assert.ok(Array.isArray(e.provides) && e.provides.length > 0, id);
  }
  // Branches and floating tags are not allowed: a GitHub archive is a commit SHA or a version tag.
  for (const id of ["sidfactory2", "cheesecutter", "cheesecutter-stereo", "sid-wizard"]) assert.match(lock.entries[id].url, /\/tar\.gz\/(refs\/tags\/v[\d.]+|[0-9a-f]{40})$/, id);
});

test("an unsupported lock schema is refused", () => {
  const dir = tmp();
  try {
    const file = path.join(dir, "lock.json");
    fs.writeFileSync(file, JSON.stringify({ schema: 2, entries: {} }));
    assert.throws(() => loadLock(file), (e) => e instanceof DifferentialToolError && /unsupported lock schema 2/.test(e.message));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a checksum mismatch fails with the entry, the URL and both checksums", async () => {
  const good = Buffer.from("genuine");
  const e = entry(good);
  verifyChecksum("tool", e, good);
  assert.throws(() => verifyChecksum("tool", e, Buffer.from("tampered")), (err) => err instanceof DifferentialToolError
    && err.message.includes("checksum mismatch for tool") && err.message.includes(e.sha256) && err.message.includes(sha256Of(Buffer.from("tampered"))) && err.message.includes(e.url));
  const dir = tmp();
  try {
    await assert.rejects(fetchVerified("tool", e, dir, async () => Buffer.from("tampered")), /checksum mismatch for tool/);
    assert.equal(fs.existsSync(path.join(dir, "downloads")), false, "a rejected download is not stored in the cache");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a verified download is cached, reused, and replaced when the cached file no longer matches", async () => {
  const good = Buffer.from("genuine");
  const e = entry(good);
  const dir = tmp();
  try {
    let calls = 0;
    const download = async () => { calls++; return good; };
    const first = await fetchVerified("tool", e, dir, download);
    assert.equal(first.cached, false);
    const second = await fetchVerified("tool", e, dir, download);
    assert.equal(second.cached, true);
    assert.equal(calls, 1);
    fs.writeFileSync(first.file, "corrupted");
    const third = await fetchVerified("tool", e, dir, download);
    assert.equal(third.cached, false);
    assert.deepEqual(fs.readFileSync(third.file), good);
    assert.equal(calls, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

function tarGz(dir, name, files) {
  const src = path.join(dir, `${name}-src`, "root");
  for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(src, rel)), { recursive: true }); fs.writeFileSync(path.join(src, rel), text); }
  const archive = path.join(dir, `${name}.tar.gz`);
  execFileSync("tar", ["czf", archive, "-C", path.join(dir, `${name}-src`), "root"]);
  return fs.readFileSync(archive);
}

test("fetchAll unpacks archives, places HVSC files under one root and reports the environment of the tests", async () => {
  const dir = tmp();
  try {
    const cc = tarGz(dir, "cc", { "tunes/a.ct": "x" });
    const sf2 = tarGz(dir, "sf2", { "SIDFactoryII/music/a.sf2": "x" });
    const sw = tarGz(dir, "sw", { "native/examples/echo-test.swm": "x" });
    const sid = Buffer.from("PSID");
    const lock = { schema: 1, entries: {
      cheesecutter: entry(cc, { archive: "tar.gz", url: "https://example.invalid/cc.tar.gz" }),
      sidfactory2: entry(sf2, { archive: "tar.gz", url: "https://example.invalid/sf2.tar.gz" }),
      "sid-wizard": entry(sw, { archive: "tar.gz", url: "https://example.invalid/sw.tar.gz" }),
      "hvsc-one": entry(sid, { url: "https://example.invalid/one.sid", hvscPath: "MUSICIANS/X/one.sid" }),
    } };
    const bodies = { "https://example.invalid/cc.tar.gz": cc, "https://example.invalid/sf2.tar.gz": sf2, "https://example.invalid/sw.tar.gz": sw, "https://example.invalid/one.sid": sid };
    const cache = path.join(dir, "cache");
    const logs = [];
    const env = await fetchAll({ lock, cacheDir: cache, download: async (url) => bodies[url], log: (l) => logs.push(l) });
    assert.ok(fs.existsSync(path.join(env.SIDWAVE_CHEESECUTTER_DIR, "tunes/a.ct")));
    assert.ok(fs.existsSync(path.join(env.SIDWAVE_SF2_DIR, "SIDFactoryII/music/a.sf2")));
    assert.ok(fs.existsSync(path.join(env.SIDWAVE_SIDWIZARD_DIR, "native/examples/echo-test.swm")));
    assert.deepEqual(fs.readFileSync(path.join(env.SIDWAVE_HVSC_DIR, "MUSICIANS/X/one.sid")), sid);
    assert.equal(logs.length, 4);
    assert.ok(logs.every((l) => /SHA-256 [0-9a-f]{64} \(downloaded\)/.test(l)));
    // A second run uses the cache and the unpacked directories; a download would throw.
    const again = await fetchAll({ lock, cacheDir: cache, download: async () => { throw new Error("must not download"); } });
    assert.deepEqual(again, env);
    // --only restricts the entries.
    const some = await fetchAll({ lock, cacheDir: cache, only: ["cheesecutter"], download: async () => { throw new Error("must not download"); } });
    assert.deepEqual(Object.keys(some), ["SIDWAVE_CHEESECUTTER_DIR"]);
    // A tampered archive stops the whole run.
    await assert.rejects(fetchAll({ lock, cacheDir: path.join(dir, "other"), download: async () => Buffer.from("tampered") }), DifferentialToolError);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a list of pinned files is downloaded one by one, verified, and written under its names", async () => {
  const dir = tmp();
  try {
    const a = Buffer.from("song a"), b = Buffer.from("song b");
    const lock = { schema: 1, entries: { cgsc: { name: "Songs", version: "1", url: "https://example.invalid/base/", archive: "files", files: [{ name: "X Y/a.mus", sha256: sha256Of(a) }, { name: "b.str", sha256: sha256Of(b) }] } } };
    const urls = [];
    const bodies = { "https://example.invalid/base/X%20Y/a.mus": a, "https://example.invalid/base/b.str": b };
    const env = await fetchAll({ lock, cacheDir: dir, download: async (url) => { urls.push(url); return bodies[url]; } });
    assert.deepEqual(urls, Object.keys(bodies));
    assert.deepEqual(fs.readFileSync(path.join(env.SIDWAVE_CGSC_PINNED_DIR, "X Y/a.mus")), a);
    assert.deepEqual(fs.readFileSync(path.join(env.SIDWAVE_CGSC_PINNED_DIR, "b.str")), b);
    await assert.rejects(fetchAll({ lock, cacheDir: path.join(dir, "bad"), download: async () => Buffer.from("tampered") }), /checksum mismatch for cgsc .*Songs, X Y\/a.mus/);
    const escape = { schema: 1, entries: { cgsc: { ...lock.entries.cgsc, files: [{ name: "../x.mus", sha256: sha256Of(a) }] } } };
    await assert.rejects(fetchAll({ lock: escape, cacheDir: path.join(dir, "esc"), download: async () => a }), /leaves the target directory/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("an archive of an unknown type is refused", async () => {
  const dir = tmp();
  try {
    const bytes = Buffer.from("x");
    const lock = { schema: 1, entries: { odd: entry(bytes, { archive: "rar" }) } };
    await assert.rejects(fetchAll({ lock, cacheDir: dir, download: async () => bytes }), /unknown archive type rar/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a tool that is not installed is reported by name", async () => {
  const dir = tmp();
  const oldPath = process.env.PATH;
  try {
    const bytes = Buffer.from("x");
    const lock = { schema: 1, entries: { cc: entry(bytes, { archive: "tar.gz" }) } };
    process.env.PATH = dir; // no tar on the path
    await assert.rejects(fetchAll({ lock, cacheDir: path.join(dir, "c"), download: async () => bytes }), /tar is not installed/);
  } finally { process.env.PATH = oldPath; fs.rmSync(dir, { recursive: true, force: true }); }
});

test("the command line reads --dir, --only and --github-env, and rejects other arguments", async () => {
  assert.deepEqual(parseArgs(["--dir", "/x", "--only", "a,b", "--github-env"]), { dir: "/x", githubEnv: true, only: ["a", "b"] });
  assert.throws(() => parseArgs(["--bogus"]), DifferentialToolError);
  const dir = tmp();
  try {
    const sid = Buffer.from("PSID");
    let text = "";
    const stdout = { write: (t) => { text += t; } };
    const githubEnv = path.join(dir, "env");
    // The stub serves bytes that do not match the pinned checksum of the real lock, so the run must fail.
    await assert.rejects(main(["--dir", path.join(dir, "c"), "--only", "hvsc-5kj5", "--github-env"], { stdout, githubEnvFile: githubEnv, download: async () => sid }), /checksum mismatch for hvsc-5kj5/);
    await assert.rejects(main(["--dir", path.join(dir, "c"), "--only", "none", "--github-env"], { stdout, githubEnvFile: null, download: async () => sid }), /GITHUB_ENV/);
    const env = await main(["--dir", path.join(dir, "c"), "--only", "none", "--github-env"], { stdout, githubEnvFile: githubEnv, download: async () => sid });
    assert.equal(env.SIDWAVE_DIFFERENTIAL, "1");
    assert.match(fs.readFileSync(githubEnv, "utf8"), /^SIDWAVE_DIFFERENTIAL=1$/m);
    assert.match(text, /^SIDWAVE_DIFFERENTIAL=1$/m);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("httpDownload returns the body and reports an HTTP error status", async () => {
  const server = http.createServer((req, res) => { if (req.url === "/ok") res.end("body"); else { res.statusCode = 404; res.end("no"); } });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    assert.equal((await httpDownload(`${base}/ok`)).toString(), "body");
    await assert.rejects(httpDownload(`${base}/missing`), (e) => e instanceof DifferentialToolError && /HTTP 404/.test(e.message));
  } finally { server.close(); }
});

test("httpDownload retries server errors with backoff, times out a stalled response, and does not retry a 404", async () => {
  let hits = 0, mode = "flaky";
  const server = http.createServer((req, res) => {
    hits++;
    if (mode === "flaky") { if (hits < 3) { res.statusCode = 503; res.end("busy"); } else res.end("body"); }
    else if (mode === "down") { res.statusCode = 500; res.end("x"); }
    else if (mode === "gone") { res.statusCode = 404; res.end("x"); }
    // mode "stall": never answers
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/f`;
  const waits = [];
  const sleep = async (ms) => { waits.push(ms); };
  try {
    assert.equal((await httpDownload(url, { sleep, backoffMs: 10 })).toString(), "body");
    assert.equal(hits, 3);
    assert.deepEqual(waits, [10, 20]);
    mode = "down"; hits = 0;
    await assert.rejects(httpDownload(url, { sleep, backoffMs: 10 }), /HTTP 500.*after 3 attempts/);
    assert.equal(hits, 3);
    mode = "gone"; hits = 0;
    await assert.rejects(httpDownload(url, { sleep }), /HTTP 404/);
    assert.equal(hits, 1);
    mode = "stall"; hits = 0;
    await assert.rejects(httpDownload(url, { sleep, attempts: 2, timeoutMs: 100 }), /no complete response within 100 ms.*after 2 attempts/);
    assert.equal(hits, 2);
    await assert.rejects(httpDownload("http://127.0.0.1:1/x", { sleep, attempts: 2 }), /download of http:\/\/127\.0\.0\.1:1\/x failed.*after 2 attempts/);
  } finally { server.closeAllConnections?.(); server.close(); }
});

test("child processes get only PATH, HOME and the named variables", () => {
  assert.deepEqual(minimalEnv({ CFLAGS: "-O1" }, { PATH: "/p", HOME: "/h", GITHUB_TOKEN: "secret", RUNNER_TEMP: "/t" }), { PATH: "/p", HOME: "/h", CFLAGS: "-O1" });
  assert.ok(minimalEnv({}, {}).PATH);
});

test("gt2reloc is built from the archive's makefile after stale object files are removed, and a missing binary is an error", async () => {
  const dir = tmp();
  try {
    const make = (name, recipe) => tarGz(dir, name, { "src/stale.o": "old", "src/makefile": `../linux/gt2reloc:\n\t@test ! -e stale.o\n\t@mkdir -p ../linux\n\t${recipe}\n`, "linux/README": "x" });
    const built = make("gt-ok", "@echo \"$$CFLAGS\" > ../linux/gt2reloc; echo \"token=$$GITHUB_TOKEN runner=$$RUNNER_TEMP\" >> ../linux/gt2reloc");
    const lock = { schema: 1, entries: { goattracker: entry(built, { archive: "tar.gz", build: "gt2reloc" }) } };
    const saved = [process.env.GITHUB_TOKEN, process.env.RUNNER_TEMP];
    process.env.GITHUB_TOKEN = "secret"; process.env.RUNNER_TEMP = "/runner";
    let env;
    try { env = await fetchAll({ lock, cacheDir: path.join(dir, "ok"), download: async () => built }); } finally {
      for (const [name, value] of [["GITHUB_TOKEN", saved[0]], ["RUNNER_TEMP", saved[1]]]) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    }
    const output = fs.readFileSync(env.GT2RELOC, "utf8");
    assert.match(output, /-fno-stack-protector/);
    assert.match(output, /token= runner=\n/, "the build does not see GITHUB_* or RUNNER_* variables");
    const broken = make("gt-bad", "@true");
    const lockBroken = { schema: 1, entries: { goattracker: entry(broken, { archive: "tar.gz", build: "gt2reloc" }) } };
    await assert.rejects(fetchAll({ lock: lockBroken, cacheDir: path.join(dir, "bad"), download: async () => broken }), /gt2reloc was not built/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("the script exits with status 2 and a message on a bad argument", () => {
  const script = fileURLToPath(new URL("../scripts/fetch-differential-tools.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [script, "--bogus"], { encoding: "utf8" });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /fetch-differential-tools: unknown argument --bogus/);
});

test("a missing tool skips locally and is an error when its variable or SIDWAVE_DIFFERENTIAL is set", () => {
  assert.equal(skipUnless("GT2RELOC", true, "missing", {}), false);
  assert.equal(skipUnless("GT2RELOC", false, "missing", {}), "missing");
  assert.throws(() => skipUnless("GT2RELOC", false, "gt2reloc not found at /x", { GT2RELOC: "/x" }), /setup is broken: gt2reloc not found at \/x/);
  assert.throws(() => skipUnless(["A", "B"], false, "nothing", { SIDWAVE_DIFFERENTIAL: "1" }), /must not be skipped/);
  assert.equal(skipUnless(["A"], false, "nothing", { SIDWAVE_DIFFERENTIAL: "0" }), "nothing");
  assert.equal(isRequired([], {}), false);
  assert.equal(isRequired(["A"], { A: "/p" }), true);
  assert.equal(toolPath("GT2RELOC", { GT2RELOC: "/env/gt2reloc" }), "/env/gt2reloc");
  assert.equal(toolPath("GT2RELOC", {}), FALLBACK.GT2RELOC);
});
