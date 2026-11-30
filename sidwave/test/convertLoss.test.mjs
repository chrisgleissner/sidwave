import test from "#test/runner";
import assert from "#test/assert";
import { LossCode, RULE_CODES, classifyLossText, groupLosses, isTypedLoss, loss, lossText, lossesFromText, onLossFallback } from "../src/interchange/loss.ts";
import { warningLosses } from "../src/interchange/builtinFormats.ts";

// A sentence that the rules of loss.ts classify as `filter.dropped` / `lost`.
const FILTER_SENTENCE = "The SID filter settings of the score are not exported.";

test("loss() builds a typed loss with a default count of 1", () => {
  const l = loss(LossCode.PULSE_MODULATION, "approx", "The pulse table is a static width.");
  assert.equal(isTypedLoss(l), true);
  assert.deepEqual({ code: l.code, severity: l.severity, message: l.message, count: l.count, where: l.where }, { code: "pulse.modulation", severity: "approx", message: "The pulse table is a static width.", count: 1, where: undefined });
  const counted = loss(LossCode.NOTES_DROPPED, "lost", "3 notes", { count: 3, where: "voice 2" });
  assert.equal(counted.count, 3);
  assert.equal(counted.where, "voice 2");
  assert.equal(isTypedLoss("a sentence"), false);
  assert.equal(isTypedLoss(null), false);
});

test("a typed loss bypasses the text rules: the code and severity are the reported ones", () => {
  assert.deepEqual(classifyLossText(FILTER_SENTENCE), { code: "filter.dropped", severity: "lost" });
  const heard = [];
  const previous = onLossFallback((message) => heard.push(message));
  try {
    const [typed] = lossesFromText("write", [loss(LossCode.COMPILE_ADVISORY, "info", FILTER_SENTENCE, { count: 4 })]);
    assert.deepEqual({ stage: typed.stage, code: typed.code, severity: typed.severity, count: typed.count, message: typed.message }, { stage: "write", code: "compile.advisory", severity: "info", count: 4, message: FILTER_SENTENCE });
    assert.deepEqual(heard, [], "a typed loss does not reach the regex fallback");
    const [plain] = lossesFromText("write", [FILTER_SENTENCE]);
    assert.deepEqual({ code: plain.code, severity: plain.severity }, { code: "filter.dropped", severity: "lost" });
    assert.deepEqual(heard, [FILTER_SENTENCE], "a plain sentence is classified by the fallback, which reports it");
  } finally { onLossFallback(previous); }
});

test("typed and plain losses can be mixed in one list and in warnings", () => {
  const losses = lossesFromText("read", ["3 notes are outside the SIDWave range and were moved by octaves.", loss(LossCode.VOICES_DROPPED, "lost", "Voice 4 is dropped.", { where: "voice 4" })]);
  assert.deepEqual(losses.map((l) => [l.code, l.count, l.where]), [["notes.octave", 3, undefined], ["voices.dropped", 1, "voice 4"]]);
  const warnings = warningLosses("write", ["Voice 5 is dropped.", "The row length is 3 frames.", loss(LossCode.TIMING_ROW_GRID, "info", "Typed warning.")]);
  assert.deepEqual(warnings.map((l) => [l.code, l.severity]), [["notes.dropped", "lost"], ["timing.row-grid", "approx"], ["timing.row-grid", "info"]]);
  assert.equal(groupLosses(losses)[0].stage, "read");
});

test("the fallback reports once per code through process.emitWarning when SIDWAVE_DEV is set and no listener is installed", () => {
  const warnings = [];
  const onWarning = (w) => { if (w.code === "SIDWAVE_LOSS_FALLBACK") warnings.push(w.message); };
  process.on("warning", onWarning);
  const had = process.env.SIDWAVE_DEV;
  process.env.SIDWAVE_DEV = "1";
  try {
    lossesFromText("write", ["Pitch bend on 7 notes is dropped (vibrato) or no room.", "Pitch bend on 9 notes is dropped (vibrato) or no room."]);
    lossesFromText("write", [loss(LossCode.BEND_DROPPED, "lost", "Typed.")]);
    return new Promise((resolve) => setImmediate(() => {
      process.off("warning", onWarning);
      assert.equal(warnings.length, 1, warnings.join("\n"));
      assert.match(warnings[0], /report it with loss\(\)/);
      resolve();
    }));
  } finally {
    if (had === undefined) delete process.env.SIDWAVE_DEV; else process.env.SIDWAVE_DEV = had;
  }
});

test("the fallback is silent without SIDWAVE_DEV", () => {
  const had = process.env.SIDWAVE_DEV;
  delete process.env.SIDWAVE_DEV;
  const warnings = [];
  const onWarning = (w) => warnings.push(w);
  process.on("warning", onWarning);
  try {
    lossesFromText("write", ["The ABC file is not UTF-8 and was read as Latin-1 (silent fallback)."]);
    lossesFromText("write", ["Vibrato is not exported (silent fallback)."]);
  } finally { process.off("warning", onWarning); if (had !== undefined) process.env.SIDWAVE_DEV = had; }
  return new Promise((resolve) => setImmediate(() => { assert.deepEqual(warnings.filter((w) => w.code === "SIDWAVE_LOSS_FALLBACK"), []); resolve(); }));
});

test("every code of the text rules is a LossCode, and LossCode values are unique", () => {
  const known = new Set(Object.values(LossCode));
  assert.equal(known.size, Object.values(LossCode).length);
  assert.deepEqual(RULE_CODES.filter((code) => !known.has(code)), []);
  for (const [name, value] of Object.entries(LossCode)) assert.equal(name, value.replace(/[.-]/g, "_").toUpperCase());
});

test("a typed loss prints and serialises as its sentence, never as [object Object]", () => {
  const typed = loss(LossCode.VIBRATO_DROPPED, "lost", "Vibrato is not exported.", { count: 2 });
  assert.equal(`${typed}`, "Vibrato is not exported.");
  assert.equal(String(typed), "Vibrato is not exported.");
  assert.equal(["notice:", typed].join(" "), "notice: Vibrato is not exported.");
  const json = JSON.stringify({ losses: [typed, "a sentence"], report: { warnings: [typed] } });
  assert.equal(json.includes("[object Object]"), false);
  assert.deepEqual(JSON.parse(json), { losses: ["Vibrato is not exported.", "a sentence"], report: { warnings: ["Vibrato is not exported."] } });
  assert.equal(lossText(typed), "Vibrato is not exported.");
  assert.equal(lossText("a sentence"), "a sentence");
  // The structured loss that the report lists keeps the code.
  const [structured] = lossesFromText("write", [typed]);
  assert.equal(JSON.parse(JSON.stringify(structured)).code, "vibrato.dropped");
  const [warning] = warningLosses("write", [typed]);
  assert.equal(JSON.stringify(warning).includes("[object Object]"), false);
});
