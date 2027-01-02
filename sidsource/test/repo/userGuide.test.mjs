// The User's Guide (guide/): every listing compiles and is short, the text keeps its own rules, links and figures
// resolve, and the exact values in the text are the values of the compiler. Needs no pandoc and no LaTeX.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import assert from "#test/assert";
import test from "#test/runner";

import { changedScore, EXPERIMENTS } from "../../../guide/experiments.mjs";
import { assertDifferentSeries, FIGURES } from "../../../guide/figures.mjs";
import { commands, libraryDescriptions, noteRows, referenceTables, scoreReference } from "../../../guide/reference.mjs";
import { INDEX_ID, INDEX_TERMS, chapters, envelopeTable, expand, figuresIn, mentions, scoresIn, shownLines, withExperiments, withIds } from "../../../guide/source.mjs";
import { listingPlayback } from "../../../site/guide.mjs";
import { RELEASE_MS } from "../../dist/sidSourceLint.js";
import {
  SIDSOURCE_HARD_RESTART_FRAMES,
  SIDSOURCE_MIN_NOTE_FRAMES,
  arrangeSidSource,
  hzToSidFrequency,
  sidSourceFrameRate,
} from "../../dist/sidSourceCompiler.js";
import { HELP } from "../../dist/cli.js";
import { compileSidSourceBytes, lintSidSource } from "../../dist/sidSourceOps.js";
import { parseSidSource } from "../../dist/sidsource.js";
import { MODERN_LIBRARY } from "../../dist/sidSourceInstrumentLibrary.js";

const ROOT = new URL("../../../", import.meta.url).pathname;
const SCORES = join(ROOT, "guide", "scores");
const book = chapters();
const scores = readdirSync(SCORES).filter((f) => f.endsWith(".yaml")).sort();
const listings = book.flatMap((c) => scoresIn(c.text));
const prose = (text) => text.replace(/<!--[\s\S]*?-->/g, "").replace(/^```[\s\S]*?^```/gm, "").replace(/`[^`]*`/g, "");

test("every score of the guide compiles to PRG and SID, and each lint finding is named in its header", () => {
  for (const file of scores) {
    const source = readFileSync(join(SCORES, file), "utf8");
    assert.match(source, /^sidsource: 1\.9$/m, file);
    const doc = parseSidSource(source);
    for (const format of ["prg", "sid"]) assert.ok(compileSidSourceBytes(doc, { format }).bytes.length > 0, file);
    const header = source.split("\n").filter((l) => l.startsWith("#")).join("\n");
    for (const finding of lintSidSource(doc).findings) {
      assert.ok(header.includes(`# Accepted lint: ${finding.code}.`), `${file}: unexplained ${finding.code}: ${finding.message}`);
    }
  }
});

test("every listing shows at most 20 lines that fit the page, and every score is listed", () => {
  for (const { file, region } of listings) {
    const lines = shownLines(file, region);
    assert.ok(lines.length > 0 && lines.length <= 20, `${file} ${region ?? ""}: ${lines.length} lines`);
    for (const line of lines) assert.ok(line.length <= 78, `${file}: ${line.length} columns: ${line}`);
  }
  assert.deepEqual([...new Set(listings.map((l) => l.file))].sort(), scores);
});

test("complete guide scores are playable from their listings, including excerpts", () => {
  const labels = listings.map(({ file, region }) => {
    const source = readFileSync(join(SCORES, file), "utf8");
    const label = listingPlayback(source, shownLines(file, region).join("\n"));
    assert.ok(label, `${file} ${region ?? ""}`);
    return label;
  });
  assert.ok(labels.length >= 40);
  assert.ok(labels.includes("Play"));
  assert.ok(labels.includes("Play the whole tune"));
  const complete = readFileSync(join(SCORES, "01-four-notes.yaml"), "utf8");
  assert.equal(listingPlayback(complete, shownLines("01-four-notes.yaml").join("\n")), "Play");
  assert.equal(listingPlayback(complete, "sidsource: 1.8"), "Play the whole tune");
  assert.equal(listingPlayback("sidsource: 1.8", "sidsource: 1.8"), undefined);
});

test("the text avoids the words the guide does not use", () => {
  const banned = /\b(simply|just|easy|easily|obviously|don't worry|as you surely know)\b/i;
  const texts = [
    ...book.map((c) => [c.file, c.text]),
    ...scores.map((f) => [f, readFileSync(join(SCORES, f), "utf8")]),
  ];
  for (const [file, text] of texts) assert.strictEqual(banned.exec(text)?.[0], undefined, file);
  for (const { file, text } of book) assert.ok(!prose(text).includes("!"), `${file}: exclamation mark`);
});

test("the first tune is shown before the first table", () => {
  const whole = book.map((c) => c.text).join("\n");
  assert.ok(whole.indexOf("{{score ") < whole.search(/^\|/m));
});

test("chapters from the second on end with a part in depth", () => {
  for (const { file, text } of book.slice(1).filter((c) => !c.file.startsWith("a"))) assert.match(text.trimEnd(), /^::: depth\n## In depth\n[\s\S]*\n:::$/m, file);
});

test("links within the book and into the repository resolve", () => {
  const sources = [...book, { file: "score reference tables", text: scoreReference() }];
  const ids = new Set([INDEX_ID, ...sources.flatMap(({ file, text }) =>
    [...withIds(text, file).matchAll(/^#+ .*\{#([\w-]+)[ }]/gm)].map((m) => m[1]))]);
  for (const { file, text } of sources) {
    for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (target.startsWith("#")) assert.ok(ids.has(target.slice(1)), `${file}: ${target}`);
      else if (target.startsWith("{{repo}}/")) assert.ok(existsSync(join(ROOT, target.slice("{{repo}}/".length).split("#")[0])), `${file}: ${target}`);
      else assert.match(target, /^https:\/\//, `${file}: ${target}`);
    }
  }
});

test("every figure in the text has a drawing and every drawing is in the text", () => {
  const used = book.flatMap((c) => figuresIn(c.text).map((f) => f.name));
  assert.deepEqual([...used].sort(), Object.keys(FIGURES).sort());
});

test("each One thing to change has its own before and after figure in both editions", () => {
  const blockStart = /^(?:\*\*One thing to change:\*\*|#{1,6} ).*$/gim;
  for (const { file, text } of book) {
    const expandedSource = withExperiments(text);
    const starts = [...expandedSource.matchAll(blockStart)];
    for (const [i, start] of starts.entries()) {
      if (!/one thing to change/i.test(start[0])) continue;
      const block = expandedSource.slice(start.index, starts[i + 1]?.index);
      const paragraphs = block.trimEnd().split(/\n\s*\n/);
      const figureParagraph = paragraphs[start[0].startsWith("#") ? 2 : 1] ?? "";
      const [firstFigure] = figuresIn(figureParagraph);
      assert.ok(firstFigure && Object.hasOwn(EXPERIMENTS, firstFigure.name), `${file}: ${start[0]}`);
    }
    for (const { name } of figuresIn(text).filter(({ name }) => Object.hasOwn(EXPERIMENTS, name))) {
      const snippet = text.match(new RegExp(`^\\{\\{experiment ${name}(?: (?:body|figure))?\\}\\}$`, "m"));
      assert.ok(snippet, `${file}: use the experiment directive for ${name}`);
      for (const [format, figure] of [["html", `figures/${name}.svg`], ["latex", `figures/${name}.tex`]]) {
        const [expanded] = expand([{ file, text: snippet[0] }], format, { figureDir: "figures" });
        assert.ok(expanded.includes(figure), `${file}: ${format} omits ${name}`);
      }
    }
  }
});

test("experiment generation rejects missing or ambiguous edits and equal series", () => {
  const edits = [{ before: "tempo: 120", after: "tempo: 90", prefix: "", suffix: "", count: 1 }];
  assert.equal(changedScore("tempo: 120", edits), "tempo: 90");
  assert.throws(() => changedScore("tempo: 100", edits), /Expected 1 occurrence/);
  assert.throws(() => changedScore("tempo: 120\ntempo: 120", edits), /Expected 1 occurrence/);
  assert.throws(() => assertDifferentSeries([null, 1], [null, 1]), /series are equal/);
});

const overview = HELP.split("\n\n").find((section) => section.startsWith("Write "));
assert.ok(overview, "short help lists the command groups");
const inHelp = new Set([
  ...[...HELP.matchAll(/^ {2}sidsource ([a-z][a-z-]*)\b/gm)].map((m) => m[1]),
  ...[...overview.matchAll(/ {2,}([a-z][a-z-]*) /g)].map((m) => m[1]),
]);

test("sidsource commands in the text are commands of the tool", () => {
  for (const { file, text } of book) {
    for (const [, block] of text.matchAll(/^``` sh\n([\s\S]*?)^```/gm)) {
      for (const [, command] of block.matchAll(/^sidsource ([a-z][a-z-]*)\b/gm)) assert.ok(inHelp.has(command), `${file}: ${command}`);
    }
  }
});

test("envelope times in the text are those of the compiler's table", () => {
  const stated = book.flatMap((c) => [...c.text.matchAll(/(attack|decay|release) (\d+) = ([\d.]+) (ms|s)\b/g)]);
  assert.ok(stated.length >= 5);
  for (const [phrase, stage, value, amount, unit] of stated) {
    const ms = RELEASE_MS[Number(value)] / (stage === "attack" ? 3 : 1);
    assert.strictEqual(Number(amount) * (unit === "s" ? 1000 : 1), ms, phrase);
  }
  assert.match(envelopeTable(RELEASE_MS), /\| 2 \| 16 ms \| 48 ms \|/);
});

test("other exact values in the text are those of the compiler", () => {
  const text = book.map((c) => c.text).join("\n").replace(/\s+/g, " ");
  const says = (phrase) => assert.ok(text.includes(phrase), `the guide no longer says "${phrase}"`);
  const frames = sidSourceFrameRate("PAL");

  says(`hard restart of ${SIDSOURCE_HARD_RESTART_FRAMES} frames`);
  says(`at least ${SIDSOURCE_MIN_NOTE_FRAMES} frames`);
  says(`register ${hzToSidFrequency(440, "PAL")} (\`$${hzToSidFrequency(440, "PAL").toString(16).toUpperCase()}\`)`);
  says(`One PAL frame is ${(1000 / frames).toFixed(2)} ms`);
  assert.strictEqual(Math.round((60 * frames) / 125.31), 24);
  says("At `tempo: 125.31` a beat is 24 frames");

  // A voice without instrument fields, and what the levels mf and ff make of its sustain.
  const arrange = (level) => arrangeSidSource(parseSidSource(`sidsource: 1.8
tempo: 125.31
voices: [{ id: 1, patterns: { a: { groove: "A4" } } }]
timeline: [{ bars: 1, ${level}layers: { v1: a } }]`));
  const sustain = (level) => arrange(level).voices[0].notes[0].sustain;
  const plain = arrange("").instruments.at(-1);
  assert.strictEqual(plain.pw, 2048);
  says("pulse wave of width 2048");
  says(`ADSR \`${[plain.ad, plain.sr].map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join("")}\``);
  says(`A sustain of ${plain.sr >> 4}, the default, becomes ${sustain("level: mf, ")} under \`mf\``);
  assert.strictEqual(sustain("level: ff, "), plain.sr >> 4);
});

test("npm run guide starts the build of the guide", () => {
  const { scripts } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.strictEqual(scripts.guide, "node guide/build.mjs");
  assert.ok(existsSync(join(ROOT, "guide", "build.mjs")));
});

test("the command reference names every command of the help text and says what it does", () => {
  const listed = commands();
  assert.deepEqual(listed.map((c) => c.command).sort(), [...inHelp].sort());
  for (const { command, usage, text } of listed) {
    assert.ok(text && text.length > 10, `${command}: no description`);
    for (const line of usage) assert.ok(line.length <= 100, `${command}: ${line}`);
  }
});

test("the score reference has a row for every field of a score and of an instrument", () => {
  const schema = JSON.parse(readFileSync(join(ROOT, "sidsource", "data", "sound", "sidsource.schema.json"), "utf8"));
  const tables = referenceTables();
  const fields = (heading) => new Set(tables.filter((t) => t.heading === heading)
    .flatMap((t) => t.rows.slice(2).flatMap((row) => [...row.split("|")[1].matchAll(/`([^`]+)`/g)].map((m) => m[1]))));
  // These two are described where the reference speaks of the calls of the player, in text.
  const inText = ["call_rate", "call_spacing"];
  const document = fields("Document");
  for (const [name, definition] of Object.entries(schema.properties)) {
    if (!definition.deprecated && !inText.includes(name)) assert.ok(document.has(name), `document field ${name}`);
  }
  const instrument = new Set(tables.flatMap((t) => fields(t.heading).size ? [...fields(t.heading)] : []));
  for (const name of Object.keys(schema.$defs.instrument.properties)) {
    if (!["wave", "extends", "gate_off"].includes(name)) assert.ok(instrument.has(name), `instrument field ${name}`);
  }
  assert.ok(scoreReference().includes("### Wavetable"));
});

test("the instrument appendix describes every built-in instrument", () => {
  const described = libraryDescriptions();
  assert.deepEqual([...described.keys()].sort(), Object.keys(MODERN_LIBRARY).sort());
});

test("the note table has the register values of the compiler", () => {
  const rows = noteRows();
  assert.strictEqual(rows.length, 96);
  const by = new Map(rows.map((r) => [r.note, r]));
  assert.strictEqual(by.get("A4").pal, 7493);
  assert.strictEqual(by.get("B7").pal, null);
  assert.ok(by.get("A#7").pal <= 0xffff && by.get("B7").ntsc <= 0xffff);
});

test("the scores that the tool writes are what it writes today", () => {
  const dir = mkdtempSync(join(tmpdir(), "sidsource-guide-test-"));
  const tool = (...args) => spawnSync(process.execPath, [join(ROOT, "sidsource", "bin", "sidsource.js"), ...args], { cwd: dir, encoding: "utf8" });
  // The guide adds comment lines and the two lines that mark what it shows, and declares the current language version.
  const bare = (text) => text.split("\n").filter((l) => !/^# Accepted lint|^#(\[show|\])$|^sidsource: /.test(l)).join("\n");
  tool("convert", join(SCORES, "06-lantern-road.yaml"), "lantern.mid");
  tool("convert", "lantern.mid", "from-midi.yaml");
  assert.strictEqual(bare(readFileSync(join(SCORES, "14-from-midi.yaml"), "utf8")), bare(readFileSync(join(dir, "from-midi.yaml"), "utf8")));
  tool("compile", join(SCORES, "04-bass.yaml"), "-o", "four.sid");
  const recovery = tool("reconstruct", "four.sid", "--seconds", "8", "-o", "recovered.yaml");
  assert.match(recovery.stdout + recovery.stderr, /a strict match/);
  assert.strictEqual(bare(readFileSync(join(SCORES, "15-recovered.yaml"), "utf8")), bare(readFileSync(join(dir, "recovered.yaml"), "utf8")));
});

test("every index term is in the text and every glossary entry is a word the guide uses", () => {
  const found = new Set(book.flatMap((c) => mentions(withIds(c.text, c.file)).flatMap((p) => [...p.terms.keys()])));
  assert.deepEqual(Object.keys(INDEX_TERMS).filter((t) => !found.has(t)), []);
  const glossary = book.find((c) => c.file === "a6-glossary.md").text;
  const rest = book.filter((c) => !c.file.startsWith("a")).map((c) => c.text).join("\n").toLowerCase();
  for (const [, entry] of glossary.matchAll(/^([A-Z][^\n]*)\n: {3}/gm)) {
    for (const word of entry.split(", ")) assert.ok(rest.includes(word.toLowerCase()), `glossary: ${word}`);
  }
});

test("the generated parts that the text asks for exist", () => {
  const known = ["command-reference", "score-reference", "instrument-reference", "note-table", "envelope-table"];
  for (const { file, text } of book) {
    for (const [, name] of text.matchAll(/^\{\{([\w-]+-(?:reference|table))\}\}$/gm)) assert.ok(known.includes(name), `${file}: ${name}`);
  }
});
