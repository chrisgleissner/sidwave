// `pulsetable: { continue: true }`: a note start keeps the pulse width that the note before left.
import YAML from "yaml";
import test from "#test/runner";
import assert from "#test/assert";
import { parseSidwave } from "../src/sidwave.js";
import { compileSidwaveToPrg, SIDWAVE_INIT_ADDRESS, SIDWAVE_PLAY_ADDRESS } from "../src/sidwaveCompiler.js";
import { ctPulseEntries } from "../src/interchange/cheesecutterExport.js";
import { exportGoatTracker } from "../src/interchange/goattrackerExport.js";
import { sf2PulseRows } from "../src/interchange/sf2Export.js";
import { Cpu6502 } from "../src/sidwaveEmulator.js";

const adsr = [0, 6, 6, 1];
const score = (instruments, groove, version = "1.8") => YAML.stringify({ sidwave: version, tempo: 120, player: { soft_start: false }, instruments,
  voices: [{ id: 1, instrument: "a", patterns: { a: { length: 1, groove } } }], timeline: [{ bars: 1, layers: { v1: "a" } }] });

/** The pulse width of voice 1 after every call. */
function widths(text, calls) {
  const { prg } = compileSidwaveToPrg(parseSidwave(text));
  const mem = new Uint8Array(0x10000);
  mem.set(prg.subarray(2), 0x801);
  mem[1] = 0x37;
  const cpu = new Cpu6502(mem);
  cpu.call(SIDWAVE_INIT_ADDRESS);
  return Array.from({ length: calls }, () => { cpu.call(SIDWAVE_PLAY_ADDRESS); return mem[0xd402] | (mem[0xd403] << 8); });
}

const start = { waveform: "pulse", adsr, pulsetable: [{ set: 1000, calls: 1 }, { add: 10, calls: 200 }] };
const run = (extra = {}) => ({ waveform: "pulse", adsr, pulsetable: { steps: [{ add: 10, calls: 200 }], ...extra } });

test("the width runs on across notes and across instruments, and without the field each note sets it again", () => {
  const groove = "C3@a D3@b E3@c F3@b";
  const on = widths(score({ a: start, b: run({ continue: true }), c: { ...run({ continue: true }), waveform: "tri+pulse" } }, groove), 90);
  const at = on.indexOf(1000);
  assert.ok(at >= 0);
  // The table stands still only in the calls of a hard restart; it never goes back.
  for (let k = at + 1; k < on.length; k++) assert.ok(on[k] === on[k - 1] || on[k] === on[k - 1] + 10, `call ${k}: ${on[k - 1]} ${on[k]}`);
  assert.ok(on[89] > 1600, `${on[89]}`);
  const off = widths(score({ a: start, b: run(), c: run() }, groove), 90);
  assert.ok(off.some((value, k) => k > at && value < off[k - 1]));
});

test("continue with wrap passes the end of the range, and a set step still sets the width", () => {
  const wrapped = widths(score({ a: { ...start, pulsetable: [{ set: 4000, calls: 1 }, { add: 0, calls: 1 }] }, b: run({ continue: true, wrap: true }) }, "C3@a D3@b E3@b F3@b"), 90);
  assert.ok(wrapped.some((value, k) => k > 0 && wrapped[k - 1] > 4080 && value < 16), wrapped.join(" "));
  const set = widths(score({ a: start, b: { ...start, pulsetable: { continue: true, steps: [{ set: 300, calls: 1 }] } } }, "C3@a D3@b E3@b F3@b"), 60);
  assert.ok(set.includes(300));
});

test("a shared table keeps the field", () => {
  const text = YAML.parse(score({ a: start, b: { waveform: "pulse", adsr, pulsetable: { use: "sweep" } } }, "C3@a D3@b E3@b F3@b"));
  text.tables = { pulsetable: { sweep: run({ continue: true }).pulsetable } };
  assert.ok(widths(YAML.stringify(text), 90)[89] > 1600);
});

test("a table step of a pattern and a shared table with jumps keep the field", () => {
  const text = YAML.parse(score({ a: start, b: { waveform: "pulse", adsr, pulsetable: { use: "sweep", step: 1 } } }, "C3@a D3@b E3@b F3@b"));
  text.tables = { pulsetable: { sweep: { continue: true, steps: [{ set: 100, calls: 1 }, { add: 10, calls: 200 }] } } };
  assert.ok(widths(YAML.stringify(text), 90)[89] > 1600);
});

test("the exporters write no first width for a table that continues", () => {
  const program = { pulseWidth: 2048 };
  const table = (extra) => ({ steps: [{ add: 10, calls: 20 }], droppedJumps: 0, reset: true, ...extra });
  assert.equal(sf2PulseRows(program, table({}), 0).rows[0][0] & 0x80, 0x80);
  assert.equal(sf2PulseRows(program, table({ continue: true }), 0).rows[0][0] & 0x80, 0);
  assert.notDeepEqual(ctPulseEntries(program, table({}), 1).entries, ctPulseEntries(program, table({ continue: true }), 1).entries);
  // GoatTracker: a pulse table row of $80 or more sets the width.
  const rows = (extra) => [...exportGoatTracker(parseSidwave(score({ a: run(extra) }, "C3 D3 E3 F3"))).bytes].length;
  assert.equal(rows({}) - rows({ continue: true }), 2);
});

test("continue needs 1.8, expects a boolean, and gives a ramp no start value", () => {
  assert.throws(() => parseSidwave(score({ a: run({ continue: true }) }, "C3", "1.7")), /continue in a pulsetable need sidwave: 1\.8/);
  assert.throws(() => parseSidwave(score({ a: run({ continue: 1 }) }, "C3")), /continue: expected boolean/);
  assert.throws(() => parseSidwave(score({ a: { ...run(), pulse_width: 0.5, pulsetable: { continue: true, steps: [{ to: 0.2, frames: 9 }] } } }, "C3")), /no known start value/);
});
