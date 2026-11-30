// Regenerates the golden files in test/fixtures/convert/golden/ (one file per input): the losses that `sidwave convert`
// reports for every importer x exporter pair of the conversion test matrix, and the timbre agreement of the pairs that
// can be read back. Never edit the files by hand. Run:
//   node --import tsx/esm scripts/regenerate-convert-golden.mjs [--only <format>[,<format>...]]
// then review the diff: a changed loss or timbre value is a changed conversion. `--only` rewrites only the files of the
// inputs of the named formats (the format ids of the registry, for example `midi`) and leaves the others untouched, so
// a package regenerates the goldens of its own format. The engine (libsidplayfp-wasm) must be installed, because the
// .sid and trace inputs and the WAV and VICE dump targets are part of the matrix.
import fs from "node:fs";
import { GOLDEN_DIR, READABLE_FORMATS, caseKey, caseList, goldenFile, runCase } from "../test/helpers/convertMatrix.mjs";

function onlyFormats(argv) {
  const index = argv.indexOf("--only");
  if (index < 0) return undefined;
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) { console.error("--only needs a format id, for example --only midi"); process.exit(2); }
  const formats = value.split(",").map((f) => f.trim()).filter(Boolean);
  const unknown = formats.filter((f) => !READABLE_FORMATS.includes(f));
  if (unknown.length) { console.error(`unknown or unreadable format ${unknown.join(", ")}; the inputs of the matrix are ${READABLE_FORMATS.join(", ")}`); process.exit(2); }
  return new Set(formats);
}

const only = onlyFormats(process.argv.slice(2));
try { await import("libsidplayfp-wasm"); } catch { console.error("libsidplayfp-wasm is not installed; the golden files need the engine cases"); process.exit(1); }
if (!only) fs.rmSync(GOLDEN_DIR, { recursive: true, force: true });
fs.mkdirSync(GOLDEN_DIR, { recursive: true });
const byInput = new Map();
for (const { input, target } of caseList({ withEngine: true })) {
  if (only && !only.has(input.format)) continue;
  const entry = byInput.get(input.id) ?? { input, golden: {} };
  entry.golden[caseKey(input, target)] = (await runCase(input, target)).golden;
  byInput.set(input.id, entry);
}
let cases = 0;
for (const { input, golden } of byInput.values()) { fs.writeFileSync(goldenFile(input), `${JSON.stringify(golden, null, 1)}\n`); cases += Object.keys(golden).length; }
console.log(`${cases} cases in ${byInput.size} files written to ${GOLDEN_DIR}`);
