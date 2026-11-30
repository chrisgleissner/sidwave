// Freezes the scores that generateSidwave writes, as files in test/compat/generated/.
//
//   node --import tsx/esm scripts/compat-generate.mjs
//
// One file per generator (composer 1 and composer 2), style and seed 1 to 3, for a PAL score in C3. An existing file is
// never overwritten, because the files record what the generators produced when the harness was introduced. Run
// compat-update afterwards to add new files to the manifest.
import fs from "node:fs";
import path from "node:path";
import { stringify } from "yaml";
import { MUSIC_STYLES, generateSidwave } from "../src/audio/generateSidwave.js";
import { PACKAGE_ROOT } from "./compat-core.mjs";

const dir = path.join(PACKAGE_ROOT, "test/compat/generated");
fs.mkdirSync(dir, { recursive: true });
let written = 0;
for (const composer of [1, 2]) {
  for (const style of Object.keys(MUSIC_STYLES)) {
    for (const seed of [1, 2, 3]) {
      const file = path.join(dir, `composer${composer}-${style}-seed${seed}.yaml`);
      if (fs.existsSync(file)) continue;
      const { score } = generateSidwave({ composer, root: "C3", preset: "classic", style, seed, system: "PAL" });
      fs.writeFileSync(file, typeof score === "string" ? score : stringify(score));
      written++;
    }
  }
}
console.log(`compat-generate: ${written} file(s) written`);
