import { createBring } from "./bring.js";
import { compilerCall, trackOf } from "./compiler-client.js";
import { LESSONS } from "./lessons.js";
import { createPlayer } from "./player.js";
import { createScorebook } from "./scorebook.js";
import { createFrameStrip, createScopes, createScore, drawWave, filterReading, fit } from "./views.js";

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const still = matchMedia("(prefers-reduced-motion: reduce)");
const player = createPlayer();
// Read by the tests: they need to know that something audible left the output.
window.sidSourcePlayer = player;

// ---- the stage in the first view ------------------------------------------------------

const stage = $("#stage");
const teaser = $("#teaser");
const scopes = createScopes($$("#stage canvas"));
const score = createScore($$("[data-row]"), $$("[data-where]"));
const filterText = $("#filter-text");
const cutoffBar = $("#cutoff-bar");
const narrow = matchMedia("(max-width: 559px)");

function loadTeaser() {
  const size = narrow.matches ? "narrow" : "wide";
  teaser.poster = `assets/hero-${size}.jpg`;
  if (still.matches || stage.classList.contains("on")) return;
  teaser.src = teaser.canPlayType('video/webm; codecs="vp9"') ? `assets/hero-${size}.webm` : `assets/hero-${size}.mp4`;
  teaser.play().catch(() => {}); // a browser that refuses autoplay keeps the still image
}
if (document.readyState === "complete") loadTeaser(); else addEventListener("load", loadTeaser, { once: true });
if (narrow.matches) teaser.poster = "assets/hero-narrow.jpg";

function goLive() {
  if (stage.classList.contains("on")) return;
  stage.classList.add("on");
  teaser.pause();
  teaser.removeAttribute("src");
  $("#stage-caption").textContent = "Each trace is one voice, rendered alone by the SID engine. Select a trace to hear only that voice.";
}

for (const button of $$(".scope")) button.addEventListener("click", () => player.solo(Number(button.dataset.voice)));

// ---- playing: one button per thing, the small player for all --------------------------

const toggles = new Map(); // key → { button, label }
function toggle(key, button, start) {
  toggles.set(key, { button, label: button.textContent });
  button.addEventListener("click", async () => {
    if (player.current?.key === key && player.state !== "stopped") return player.stop();
    try {
      player.unlock();
      await start();
    } catch (error) {
      fail(error.message);
    }
  });
}

function fail(message) {
  const notice = $("#hero-error");
  notice.hidden = false;
  notice.textContent = `${message} The downloads on this page still work.`;
  $("#status").textContent = message;
}

async function fetchSong(name, key = `song-${name}`) {
  const [meta, sid] = await Promise.all([
    fetch(`songs/${name}.json`).then((r) => r.json()),
    fetch(`songs/${name}.sid`).then((r) => r.arrayBuffer()),
  ]);
  return trackOf(key, { ...meta, sid: new Uint8Array(sid) });
}
const playSong = async (name) => player.play(await fetchSong(name));

// The tune of the first view is made ready at the first sign of a visitor, so that it sounds at the click. Not before:
// the engine is larger than the rest of the first view.
let heroTrack;
const hero = () => (heroTrack ??= fetchSong("hero", "hero").catch((error) => { heroTrack = undefined; throw error; }));
const signs = ["pointerdown", "touchstart", "keydown"];
let pointer;
function prepare(event) {
  // A press on a link to another page is no sign: the engine would still be loading when the browser leaves, which
  // Firefox reports as an error.
  if (event?.target.closest?.('a[href]:not([href^="#"])')) return;
  for (const sign of signs) removeEventListener(sign, prepare);
  removeEventListener("pointermove", moved);
  // A click reports what goes wrong.
  hero().then((track) => player.prepare(track)).catch(() => {});
}
/** A browser may report a pointer that rests over the page as it loads: only a second place is a movement. */
function moved({ clientX, clientY }) {
  if (pointer && pointer !== `${clientX},${clientY}`) prepare();
  pointer = `${clientX},${clientY}`;
}
for (const sign of signs) addEventListener(sign, prepare, { passive: true });
addEventListener("pointermove", moved, { passive: true });
toggle("hero", $("#hero-play"), async () => player.play(await hero()));
for (const button of $$("[data-listen]")) toggle(`song-${button.dataset.listen}`, button, () => playSong(button.dataset.listen));

const mini = $("#player");
const meters = $$(".meters i");
const clockText = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

player.onChange((kind) => {
  if (kind === "error") return fail(`The sound engine stopped: ${player.error}.`);
  const active = player.state !== "stopped";
  if (kind === "state") {
    mini.hidden = !active;
    document.body.classList.toggle("with-player", active);
    for (const [key, { button, label }] of toggles) {
      const on = active && player.current?.key === key;
      button.textContent = on ? (button.dataset.stop ?? "Stop") : label;
      button.classList.toggle("playing", on);
    }
    $("#player-title").textContent = player.current?.title ?? "";
    $("#player-pause").textContent = player.state === "paused" ? "Resume" : "Pause";
    $("#player-time").textContent = player.state === "loading" ? "loading the SID engine…" : clockText(player.seconds);
    for (const button of $$(".scope")) button.setAttribute("aria-pressed", String(Number(button.dataset.voice) === player.soloVoice));
  } else {
    // Every report carries the frames since the one before, so none is lost to the drawing rate.
    if (player.current?.key === "chord") strip.add(player.frame.frames);
    // The player calls this from an animation frame, so what is drawn here appears with that frame.
    draw();
  }
});

let lastDraw = 0;
function draw() {
  // With reduced motion the displays change twice a second instead of following the signal.
  if (still.matches && performance.now() - lastDraw < 500) return;
  lastDraw = performance.now();
  const frame = player.frame;
  const meta = player.current?.meta;
  // The first view shows tunes only, and only once their signal arrives, so that it is never a set of flat lines:
  // before that it holds the recording, and after Stop the last picture.
  const key = player.current?.key;
  if (frame?.peak > 0.001 && (["hero", "own", "whole", "build", "brought"].includes(key) || key?.startsWith("song-"))) {
    goLive();
    scopes(frame.voices, frame.regs, player.sampleRate());
    score(meta?.map, player.seconds);
    const reading = filterReading(frame?.regs);
    filterText.textContent = reading.text + (meta?.sids > 1 ? ` · the traces show SID 1 of ${meta.sids}` : "");
    cutoffBar.style.width = `${reading.amount * 100}%`;
  }
  if (frame) {
    $("#player-time").textContent = clockText(player.seconds);
    frame.voices.forEach((samples, v) => {
      let low = 1;
      let high = -1;
      for (const s of samples.subarray(-1024)) { low = Math.min(low, s); high = Math.max(high, s); }
      meters[v].style.height = `${Math.min(100, Math.max(0, high - low) * 220 + 4)}%`;
    });
    lightChord(frame.regs);
    if (key === "note" && frame.regs) { noteRegs = frame.regs; noteFields(); }
    if (key === "chord") chordRegs(frame.regs);
  } else lightChord();
}

$("#player-pause").addEventListener("click", () => (player.state === "paused" ? player.resume() : player.pause()));
$("#player-stop").addEventListener("click", () => player.stop());
$("#engine").addEventListener("change", (event) => player.setEngine(event.target.value));

// The small player is fixed to the bottom: the page keeps that much room free below its end.
new ResizeObserver(() => document.documentElement.style.setProperty("--player", `${mini.offsetHeight}px`)).observe(mini);

// ---- your first tune ----------------------------------------------------------------

const editor = $("#score");
const status = $("#status");
const texts = LESSONS.map((lesson) => lesson.score);
const done = new Set();
let step = 0;
let latest; // the last compile of the current step that succeeded

const ATTACK_MS = [2, 8, 16, 24, 38, 56, 68, 80, 100, 250, 500, 800, 1000, 3000, 5000, 8000];
// Attack, decay and release times of the SID's envelope generator: MOS 6581 data sheet, "envelope rates", 1 MHz clock.
const FALL_MS = ATTACK_MS.map((ms) => ms * 3);
const milliseconds = (ms) => (ms < 1000 ? `${ms} ms` : `${ms / 1000} s`);
const envelopeText = ([a, d, s, r]) =>
  `attack ${a} = ${milliseconds(ATTACK_MS[a])} · decay ${d} = ${milliseconds(FALL_MS[d])} · sustain ${s} of 15 · release ${r} = ${milliseconds(FALL_MS[r])}`;

const tabs = $("#step-tabs");
LESSONS.forEach((lesson, i) => {
  const item = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = lesson.short;
  button.addEventListener("click", () => showStep(i));
  item.append(button);
  tabs.append(item);
});

function showStep(i) {
  step = i;
  latest = undefined;
  if (player.current?.key.startsWith("lesson") && player.state !== "stopped") player.stop();
  const lesson = LESSONS[i];
  $("#lesson-title").textContent = `${i + 1}. ${lesson.title}`;
  $("#lesson-what").textContent = lesson.what;
  $("#lesson-change").textContent = lesson.change;
  $("#lesson-next").hidden = i === LESSONS.length - 1;
  $("#lesson-take").hidden = i !== LESSONS.length - 1;
  $("#lesson-values").textContent = "";
  editor.value = texts[i];
  $("#lesson-undo").hidden = texts[i] === lesson.score;
  status.classList.remove("error");
  status.textContent = "The score compiles when you press Play or type.";
  grow();
  [...tabs.children].forEach((item, k) => {
    item.firstChild.setAttribute("aria-current", k === i ? "step" : "false");
    item.classList.toggle("done", done.has(k));
  });
}

/** The editor is as high as its text, so that no line of a score is hidden. */
function grow() {
  editor.style.height = "auto";
  editor.style.height = `${editor.scrollHeight + 2}px`;
}
addEventListener("resize", grow);

/** Compiles the editor. Returns undefined, and says why, when the score has a mistake. */
async function compileEditor() {
  const mine = step;
  const source = editor.value;
  try {
    const built = await compilerCall("build", { source });
    if (mine !== step || source !== editor.value) return undefined;
    latest = { source, built };
    status.classList.remove("error");
    status.textContent = `Compiled: ${built.prg.length} bytes of C64 program.${built.lint.length ? ` Lint: ${built.lint[0].message}.` : ""}`;
    const sounds = built.voices.filter((v) => v.adsr);
    $("#lesson-values").textContent = sounds.length ? `Voice 1: ${envelopeText(sounds[0].adsr)}` : "";
    return built;
  } catch (error) {
    if (mine !== step || source !== editor.value) return undefined;
    status.classList.add("error");
    const where = error.path ? ` at ${error.path.replace(/^\$\.?/, "") || "the top of the score"}` : "";
    const message = error.message.replace(/^Invalid SIDSOURCE at [^:]*:\s*/, "");
    status.textContent = `The compiler stopped${where}: ${message}. Correct that place, or press “Undo my changes”.`;
    return undefined;
  }
}

const playLesson = async (start = 0) => {
  const built = latest?.source === editor.value ? latest.built : await compileEditor();
  if (!built) return;
  await player.play(trackOf(`lesson-${step}`, built), { start });
  done.add(step);
  tabs.children[step].classList.add("done");
};

LESSONS.forEach((_, i) => toggles.set(`lesson-${i}`, { button: $("#lesson-play"), label: "Play" }));
$("#lesson-play").addEventListener("click", async () => {
  if (player.current?.key === `lesson-${step}` && player.state !== "stopped") return player.stop();
  try {
    player.unlock();
    await playLesson();
  } catch (error) {
    fail(error.message);
  }
});

let typing;
editor.addEventListener("input", () => {
  grow();
  texts[step] = editor.value;
  $("#lesson-undo").hidden = editor.value === LESSONS[step].score;
  clearTimeout(typing);
  typing = setTimeout(async () => {
    const at = player.seconds;
    const built = await compileEditor();
    const sounding = player.current?.key === `lesson-${step}` && player.state === "playing";
    if (built && sounding) await player.play(trackOf(`lesson-${step}`, built), { start: at % built.duration });
  }, 500);
});
$("#lesson-undo").addEventListener("click", () => {
  editor.value = LESSONS[step].score;
  editor.dispatchEvent(new Event("input"));
});
$("#lesson-next").addEventListener("click", () => showStep(step + 1));

function download(name, bytes) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}
for (const format of ["prg", "sid"]) {
  $(`#take-${format}`).addEventListener("click", async () => {
    const built = latest?.source === editor.value ? latest.built : await compileEditor();
    if (built) download(`tune.${format}`, built[format]);
  });
}
showStep(0);

$("#take-yaml").addEventListener("click", () => download("tune.yaml", editor.value));
createScorebook({ player, fail, download, fetchSong, headline: $("#hero-play").dataset.song });
createBring({ player, fail, download });

// ---- one note -----------------------------------------------------------------------

const slider = (id) => Number($(`#${id}`).value);
const noteAdsr = () => [slider("attack"), slider("decay"), slider("sustain"), slider("release")];

const hex = (value) => value.toString(16).toUpperCase().padStart(2, "0");
/** "$D405 = $09  $D406 = $86" for the registers from `first`, from a video frame of the SID. */
const registers = (regs, first, count = 1) => Array.from({ length: count }, (_, i) =>
  `$D4${hex(first + i)}\u00a0=\u00a0${regs ? `$${hex(regs[first + i])}` : "$--"}`).join("  ");

let noteRegs; // the newest frame of the note that was played or rendered
function noteFields() {
  const wave = $("[name=wave]:checked").value;
  const fields = {
    wave: [`waveform: ${wave}`, registers(noteRegs, 4)],
    adsr: [`adsr: [${noteAdsr().join(", ")}]`, registers(noteRegs, 5, 2)],
    width: [wave === "pulse" ? `pulse_width: ${slider("width") / 100}` : "", registers(noteRegs, 2, 2)],
    cutoff: [`cutoff: ${slider("cutoff")}Hz`, registers(noteRegs, 21, 2)],
  };
  for (const node of $$("[data-values]")) {
    const [field, register] = fields[node.dataset.values];
    node.replaceChildren(Object.assign(document.createElement("code"), { textContent: field }), " ", register);
  }
}
const chordRegs = (regs) => { $("#chord-regs").textContent = registers(regs, 0, 2); };

function noteValues() {
  const [a, d, s, r] = noteAdsr();
  $("#o-attack").textContent = `${a} = ${milliseconds(ATTACK_MS[a])}`;
  $("#o-decay").textContent = `${d} = ${milliseconds(FALL_MS[d])}`;
  $("#o-sustain").textContent = `${s} of 15`;
  $("#o-release").textContent = `${r} = ${milliseconds(FALL_MS[r])}`;
  $("#o-width").textContent = `${slider("width")} %`;
  $("#o-cutoff").textContent = `${slider("cutoff")} Hz`;
  $("#width").disabled = $("[name=wave]:checked").value !== "pulse";
  noteFields();
}

const noteScore = () => `sidsource: 1.9
title: One bass note
tempo: 60
sids:
  - { id: sid1, address: "$D400", model: "8580", filter: { owner: v1, route: [1] } }
instruments:
  bass:
    waveform: ${$("[name=wave]:checked").value}
    ${$("[name=wave]:checked").value === "pulse" ? `pulse_width: ${slider("width") / 100}` : ""}
    adsr: [${noteAdsr().join(", ")}]
    filtertable: [{ cutoff: ${slider("cutoff")}Hz, resonance: 8, type: lowpass }]
voices:
  - { id: 1, instrument: bass, patterns: { one: { length: 1, bars: 1, groove: "C2 - - -" } } }
timeline:
  - { section: Note, bars: 1, layers: { v1: one } }
end: { hold_beats: 0, release: true }
`;

let noteTurn = 0;
let drawnNote;
async function playNote() {
  const turn = ++noteTurn;
  const built = await compilerCall("build", { source: noteScore() });
  if (turn !== noteTurn) return;
  await player.play(trackOf("note", built));
  const rendered = await player.render(built.sid, 4);
  if (turn !== noteTurn) return;
  drawnNote = { samples: rendered.voices[0], adsr: noteAdsr(), rate: player.sampleRate() };
  // Some way into the note, with its gate still on.
  noteRegs = rendered.regs[Math.min(10, rendered.regs.length - 1)];
  noteFields();
  drawNote();
}

function drawNote() {
  if (!drawnNote) {
    for (const id of ["#note-whole", "#note-zoom"]) {
      const { g, width, height, ratio } = fit($(id));
      g.font = `${13 * ratio}px "IBM Plex Mono", monospace`;
      g.textAlign = "center";
      g.fillStyle = "#8f8da3";
      g.fillText("Press “Play the note” to draw it.", width / 2, height / 2 - 10 * ratio);
    }
    return;
  }
  const { samples, adsr: [a, d, , r], rate } = drawnNote;
  const total = samples.length / rate;
  const gate = 1; // one beat at tempo 60
  const attackEnd = ATTACK_MS[a] / 1000 / total;
  const marks = attackEnd < 0.04 ? [{ at: 0, text: "" }, { at: attackEnd, text: "A D" }] : [{ at: 0, text: "A" }, { at: attackEnd, text: "D" }];
  const sustainAt = (ATTACK_MS[a] + FALL_MS[d]) / 1000;
  if (sustainAt < gate) marks.push({ at: sustainAt / total, text: "S" });
  marks.push({ at: gate / total, text: `R ${milliseconds(FALL_MS[r])}` });
  drawWave($("#note-whole"), samples, { marks });
  drawWave($("#note-zoom"), samples, { from: Math.round(rate * 0.3), count: Math.round((rate * 4) / 65.41) });
}

toggle("note", $("#note-play"), playNote);
for (const input of $$("#one-note input")) {
  input.addEventListener("input", noteValues);
  input.addEventListener("change", async () => {
    try {
      player.unlock();
      await playNote();
    } catch (error) {
      fail(error.message);
    }
  });
}
noteValues();
addEventListener("resize", drawNote);
drawNote();

// ---- one voice, a chord --------------------------------------------------------------

const FRAMES = [25, 12, 6, 3, 2, 1];
const chordLine = () => `chord: { type: arpeggio, notes: [C4, E4, G4], frame_rate: ${FRAMES[slider("speed")]} }`;
const chordScore = () => `sidsource: 1.9
title: One voice, a chord
tempo: 60
voices:
  - id: 1
    waveform: pulse
    pulse_width: 0.3
    adsr: [0, 0, 12, 6]
    patterns:
      ${chordLine().replace(" }", ", length: 4, bars: 1 }")}
timeline:
  - { section: Chord, bars: 2, layers: { v1: chord } }
`;

function chordValues() {
  const frames = FRAMES[slider("speed")];
  const perSecond = 50.12 / frames; // video frames of a PAL C64 per second
  $("#o-speed").textContent = `${frames} frame${frames === 1 ? "" : "s"} a note = ${perSecond.toFixed(perSecond < 10 ? 1 : 0)} notes a second`;
  $("#chord-code").textContent = chordLine();
}

function lightChord(regs) {
  const playing = regs && player.current?.key === "chord";
  const value = playing ? regs[0] | (regs[1] << 8) : 0;
  for (const note of $$(".notes span")) note.classList.toggle("lit", Math.abs(value - Number(note.dataset.note)) < 100);
}

const strip = createFrameStrip($("#frames"), [{ name: "C", value: 4455 }, { name: "E", value: 5613 }, { name: "G", value: 6675 }]);
strip.paint();
addEventListener("resize", () => strip.paint());

async function playChord() {
  strip.clear();
  await player.play(trackOf("chord", await compilerCall("build", { source: chordScore() })));
}
toggle("chord", $("#chord-play"), playChord);
$("#speed").addEventListener("input", chordValues);
$("#speed").addEventListener("change", () => {
  if (player.current?.key === "chord" && player.state === "playing") playChord().catch((error) => fail(error.message));
});
chordValues();
chordRegs();

$("#copy").addEventListener("click", async (event) => {
  try {
    await navigator.clipboard.writeText($("#cmd").textContent);
    event.target.textContent = "Copied";
  } catch {
    getSelection().selectAllChildren($("#cmd"));
  }
});
