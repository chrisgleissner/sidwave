// Cases of the export loss guard (test/exportLossGuard.test.mjs): one per field of the score schema that changes the compiled
// output. A case is a base score, the same score with the field, and the words with which a loss names the field.

/** A one-voice score; every case changes a copy of it. All content is original test material. */
export function score(...mutators) {
  const d = {
    sidsource: 1.8, title: "Guard", tempo: 120, mode: "PAL",
    instruments: { a: { waveform: "pulse", adsr: [0, 8, 10, 6], pulse_width: 2048 } },
    voices: [{ id: 1, instrument: "a", patterns: { p: { length: 0.25, groove: ["C4", "~", "E4", "~", "G4", "~", "~", ".", "C5", "~", "B4", "A4", "G4", "~", "~", "~"] } } }],
    timeline: [{ bars: 1, layers: { v1: "p" } }, { bars: 1, transpose: 2, layers: { v1: "p" } }],
  };
  for (const mutate of mutators) mutate?.(d);
  return d;
}

const top = (o) => (d) => Object.assign(d, o);
const voice = (o) => (d) => Object.assign(d.voices[0], o);
const pattern = (o) => (d) => Object.assign(d.voices[0].patterns.p, o);
const section = (o) => (d) => Object.assign(d.timeline[1], o);
const inst = (o) => (d) => Object.assign(d.instruments.a, o);
/** Merges `o` into groove entry `i` of the pattern. */
const note = (i, o) => (d) => { const g = d.voices[0].patterns.p.groove; g[i] = typeof g[i] === "string" ? { note: g[i], ...o } : { ...g[i], ...o }; };
const tie = (set) => note(13, { set });
const wt = (steps, loop) => inst({ wavetable: steps, ...(loop === undefined ? {} : { loop }) });
const pt = (table) => inst({ pulsetable: table });
const ft = (table) => inst({ filtertable: table });
const tables = (kind, steps) => top({ tables: { [kind]: { w: { steps } } } });
const sids = (first, ...more) => top({ sids: [{ id: 1, address: "$D400", ...first }, ...more] });
const second = (d) => { d.instruments.b = { waveform: "saw", adsr: [0, 9, 8, 5] }; };
const env = top({ global_fx: { filter_env: { cutoff_base: 600, voices: [1] } } });
const tracks = (d) => {
  delete d.timeline;
  d.voices[0].patterns.q = { length: 1, groove: ["F3", "A3", "F3", "A3"] };
  d.tracks = { v1: { play: "p q" } };
};
const songs = (d) => { d.songs = [{ name: "one", timeline: d.timeline }]; delete d.timeline; };
const vib = { depth: 0.5, rate: 6 };
const v19 = top({ sidsource: 1.9 });
const sweep = [{ set: 700 }, { add: 24, frames: 60 }], fall = [{ cutoff: 1200 }, { add: -8, frames: 90 }];

/** `[schema fields, base mutator or mutators, mutator, names]`; `names` matches the loss that names the field. */
const c = (name, fields, base, mutate, names) => ({ name, fields: fields.split(" "), base: [base].flat(), mutate, names });

export const CASES = [
  // Score
  c("title", "root.title", undefined, top({ title: "Another" }), /title/i),
  c("author", "root.author", undefined, top({ author: "Somebody" }), /author/i),
  c("title longer than a format holds", "root.title", top({ title: "T".repeat(40) }), top({ title: `${"T".repeat(40)}XYZ` }), /title/i),
  c("author longer than a format holds", "root.author", top({ author: "A".repeat(40) }), top({ author: `${"A".repeat(40)}XYZ` }), /author/i),
  c("title outside Latin-1", "root.title", top({ title: "Zo? ?" }), top({ title: "Zoë Δ" }), /title/i),
  c("mode", "root.mode", undefined, top({ mode: "NTSC" }), /NTSC/),
  c("speed", "root.speed", undefined, top({ speed: 2 }), /multispeed|times per frame|call rate/i),
  c("call_rate", "root.call_rate", undefined, top({ call_rate: 200 }), /multispeed|times per frame|call rate/i),
  c("call_spacing", "root.call_spacing", top({ call_rate: 200 }), top({ call_spacing: [1, 2] }), /call_spacing/),
  c("tempo", "root.tempo", undefined, top({ tempo: 144 }), /tempo/i),
  c("tempo grid", "tempoGrid.frames tempoGrid.row", undefined, top({ tempo: { frames: [7, 5] } }), /tempo/i),
  c("tempo ramp", "section.tempo ramp.to", undefined, section({ tempo: { to: 180 } }), /tempo/i),
  c("meter", "root.meter", undefined, top({ meter: 3 }), /met(er|re)/i),
  c("section meter", "section.meter", top({ length_bars: 2 }), section({ meter: 3 }), /met(er|re)/i),
  c("accent", "root.accent", note(0, { accented: true }), top({ accent: 6 }), /accent/i),
  c("swing", "root.swing", undefined, top({ swing: 0.66 }), /swing/i),
  c("swing_unit", "root.swing_unit", top({ swing: 0.66, tempo: 90 }), top({ swing_unit: 0.5 }), /swing/i),
  c("end", "root.end", undefined, top({ end: true }), /\bend\b/i),
  c("loop_to", "root.loop_to", undefined, top({ loop_to: 2 }), /loop/i),
  c("length_bars", "root.length_bars", undefined, top({ length_bars: 3 }), /length/i),
  c("cpu", "root.cpu", undefined, top({ cpu: "turbo" }), /\bcpu\b/i),
  c("player.soft_start", "root.player", undefined, top({ player: { soft_start: false } }), /player/i),
  c("player.idle_writes", "root.player", undefined, top({ player: { idle_writes: false } }), /player/i),
  c("player.steady_writes", "root.player", undefined, top({ player: { steady_writes: true } }), /player/i),
  c("player.gate_first", "root.player", undefined, top({ player: { steady_writes: true, gate_first: true } }), /player/i),
  c("tuning.cents", "root.tuning", undefined, top({ tuning: { cents: 30 } }), /tuning|detune/i),
  c("tuning per pitch class", "root.tuning", undefined, top({ tuning: { cents: { C: 40, E: -40 } } }), /tuning|detune/i),
  c("tuning.registers", "root.tuning", undefined, top({ tuning: { registers: { C4: 4400 } } }), /tuning|detune/i),
  c("global_table", "root.global_table", top({ player: { soft_start: false } }), top({ global_table: { steps: [{ d418: 15 }, { d418: 7 }], loop: 0 } }), /global_table/),
  c("effects", "root.effects", undefined, top({ effects: { boom: { priority: 5, voices: [3], steps: [{ wave: "noise", freq: 1000 }, { wait: 10 }] } } }), /effects|sfx/i),
  c("samples", "root.samples", undefined, top({ samples: { method: "volume", rate: 4000, defs: { k: { synth: { osc: "noise", ms: 100 } } }, triggers: [{ bar: 1, beat: 1, sample: "k" }] } }), /sample/i),
  c("tables", "root.tables instrument.wavetable tableRef.use", tables("wavetable", [{ wave: "noise", frames: 3 }, { wave: "pulse" }]), inst({ wavetable: { use: "w" } }), /wavetable|table/i),
  c("sections and timeline transpose", "section.transpose root.sections root.timeline", undefined, section({ transpose: 7 }), /transpose/i),
  c("section level", "section.level", undefined, section({ level: 9 }), /level/i),
  c("section level ramp", "section.level levelRamp.from levelRamp.to", undefined, section({ level: { from: 15, to: 3 } }), /level/i),
  c("section levels", "section.levels", undefined, section({ levels: { v1: 7 } }), /level/i),
  c("section volume", "section.volume", undefined, section({ volume: 7 }), /volume/i),
  c("section filter", "section.filter filterMove.cutoff filterMove.resonance", undefined, section({ filter: { cutoff: { from: 200, to: 1500 }, resonance: 10 } }), /filter/i),
  c("section filter with filter_env", "section.filter", env, section({ filter: { cutoff: { from: 200, to: 1500 } } }), /filter/i),
  c("section swing", "section.swing", undefined, section({ swing: 0.66 }), /swing/i),
  c("section length", "section.bars", undefined, section({ bars: 2 }), /bars|length/i),

  // Voices
  c("voice level", "root.voices", undefined, voice({ level: 7 }), /level/i),
  c("voice detune", "root.voices", undefined, voice({ detune: 25 }), /detune|tuning/i),
  c("voice gate_off", "root.voices", undefined, pattern({ gate_off: 3 }), /gate_off|gate-off/i),
  c("voice swing", "root.voices", undefined, voice({ swing: 0.66 }), /swing/i),
  c("voice feel", "root.voices", undefined, voice({ feel: [0, 3] }), /feel/i),
  c("voice echo", "echo.voice echo.delay echo.volume", (d) => d.voices.push({ id: 2, instrument: "a", patterns: { z: { length: 4, groove: ["."] } } }), (d) => { d.voices[1] = { id: 2, echo: { voice: 1, delay: 8, volume: 0.5 } }; }, /echo|cop(y|ies)|voice/i),
  c("voice follow", "follow.voice follow.delay follow.transpose", undefined, (d) => d.voices.push({ id: 2, follow: { voice: 1, delay: 8, transpose: 12 } }), /follow|cop(y|ies)|voice/i),
  c("voice unison", "unison.voice unison.detune", sids({}, { id: 2, address: "$D420" }), (d) => d.voices.push({ id: 4, unison: { voice: 1, detune: 20 } }), /unison|cop(y|ies)|voice|detune/i),
  c("pattern swing", "root.voices", undefined, pattern({ swing: 0.66 }), /swing/i),
  c("pattern feel", "root.voices", undefined, pattern({ feel: [0, 3] }), /feel/i),
  c("pattern fx vibrato", "fx.vibrato", undefined, pattern({ fx: { vibrato: vib } }), /vibrato/i),
  c("pattern fx pwm_sweep", "fx.pwm_sweep", undefined, pattern({ fx: { pwm_sweep: { depth: 500, speed: 2 } } }), /pulse|pwm/i),
  c("pattern fx slide", "fx.slide", undefined, pattern({ fx: { slide: { add: 20 } } }), /slide/i),
  c("pattern fx filter_mod", "fx.filter_mod filterMod.sweep", env, pattern({ fx: { filter_mod: { sweep: "+500 over 8 steps" } } }), /filter/i),
  c("chord pattern", "chordArp.chord chordArp.speed", undefined, note(0, { chord: [4, 7] }), /chord|arpeggio|wavetable/i),
  c("drum hit", "drums.kit root.kit grooveEntry.hit", second, (d) => { d.kit = { k: "b" }; d.voices[0].patterns.p.groove[2] = { note: "E4", hit: "k" }; }, /drum|hit|percussion/i),

  // Notes
  c("note cents", "grooveEntry.cents", undefined, note(0, { cents: 35 }), /cents|detune|tuning/i),
  c("note late", "grooveEntry.late", undefined, note(2, { late: 4 }), /late|timing|row/i),
  c("note fermata", "grooveEntry.fermata", undefined, note(12, { fermata: 2 }), /fermata|length/i),
  c("note grace", "grooveEntry.grace", undefined, note(2, { grace: "B3" }), /grace/i),
  c("note trill", "grooveEntry.trill trill.to", undefined, note(12, { trill: 2 }), /trill/i),
  c("note with", "grooveEntry.with", undefined, note(0, { with: { adsr: [2, 2, 2, 2] } }), /with|instrument|adsr/i),
  c("note roll", "grooveEntry.roll", top({ tempo: 90 }), note(12, { roll: 2 }), /roll/i),
  c("note inst", "grooveEntry.inst", second, note(2, { inst: "b" }), /instrument/i),
  c("note len", "grooveEntry.len", undefined, note(8, { len: 0.125 }), /len\b|length/i),
  c("note legato", "grooveEntry.legato", note(1, { note: "D4" }), note(1, { legato: true }), /legato/i),
  c("note portamento", "grooveEntry.portamento", undefined, note(2, { portamento: 6 }), /portamento|glide/i),
  c("note slide_from", "grooveEntry.slide_from", undefined, note(2, { portamento: 6, slide_from: "C2" }), /slide_from|portamento|glide/i),
  c("note bend", "grooveEntry.bend bendPoint.to bendPoint.beats bend.to", undefined, note(12, { bend: { to: 2, beats: 0.25 } }), /bend|glide/i),
  c("note gate_off", "grooveEntry.gate_off", undefined, note(12, { gate_off: 5 }), /gate_off|gate-off/i),
  c("note level", "grooveEntry.level", undefined, note(2, { level: 5 }), /level/i),
  c("note accented", "grooveEntry.accented", undefined, note(2, { accented: true }), /accent/i),
  c("note vibrato", "grooveEntry.vibrato", undefined, note(12, { vibrato: vib }), /vibrato/i),

  // `set` on a tie
  c("set.adsr", "grooveEntry.set setFields.adsr", undefined, tie({ adsr: [0, 0, 3, 9] }), /set\b.*adsr|adsr.*set\b/i),
  c("set.wave", "setFields.wave", undefined, tie({ wave: "noise" }), /set\b.*wave/i),
  c("set.gate", "setFields.gate", undefined, tie({ gate: false }), /set\b.*gate/i),
  c("set.ring", "setFields.ring", inst({ waveform: "triangle" }), tie({ ring: true }), /set\b.*ring/i),
  c("set.sync", "setFields.sync", undefined, tie({ sync: true }), /set\b.*sync/i),
  c("set.test", "setFields.test", undefined, tie({ test: true }), /set\b.*test/i),
  c("set.pulse_width", "setFields.pulse_width", undefined, tie({ pulse_width: 100 }), /set\b.*pulse_width/i),
  c("set.vibrato", "setFields.vibrato", undefined, tie({ vibrato: vib }), /set\b.*vibrato/i),
  c("set.slide", "setFields.slide slideAdd.add", undefined, tie({ slide: { add: 50 } }), /set\b.*slide/i),
  c("set.portamento", "setFields.portamento portamentoAdd.add", note(1, { note: "D4", legato: true }), note(1, { set: { portamento: { add: 50 } } }), /set\b.*portamento|portamento/i),
  c("set.wavetable", "setFields.wavetable", tables("wavetable", [{ wave: "noise" }]), tie({ wavetable: { use: "w" } }), /set\b.*wavetable/i),
  c("set.pulsetable", "setFields.pulsetable", tables("pulsetable", [{ set: 100 }]), tie({ pulsetable: { use: "w" } }), /set\b.*pulsetable/i),
  c("set.filtertable", "setFields.filtertable", tables("filtertable", [{ cutoff: 800, type: "lowpass" }]), tie({ filtertable: { use: "w" } }), /set\b.*filtertable/i),
  c("set.cutoff", "setFields.cutoff", undefined, tie({ cutoff: 900 }), /set\b.*cutoff/i),
  c("set.resonance", "setFields.resonance", undefined, tie({ resonance: 9 }), /set\b.*resonance/i),
  c("set.type", "setFields.type", undefined, tie({ type: "lowpass" }), /set\b.*type/i),
  c("set.route", "setFields.route", undefined, tie({ route: [1] }), /set\b.*route/i),
  c("set.voice3_off", "setFields.voice3_off", undefined, tie({ voice3_off: true }), /set\b.*voice3_off/i),
  c("set.volume", "setFields.volume", undefined, tie({ volume: 3 }), /set\b.*volume/i),

  // Instruments
  c("waveform", "instrument.waveform instrument.wave", undefined, inst({ waveform: "saw" }), /waveform/i),
  c("adsr", "instrument.adsr", undefined, inst({ adsr: [1, 2, 3, 4] }), /adsr/i),
  c("pulse_width", "instrument.pulse_width", undefined, inst({ pulse_width: 512 }), /pulse/i),
  c("ring", "instrument.ring", inst({ waveform: "triangle" }), inst({ ring: true }), /ring/i),
  c("sync", "instrument.sync", undefined, inst({ sync: true }), /sync/i),
  c("extends", "instrument.extends", second, (d) => { d.instruments.b = { extends: "a", adsr: [2, 2, 2, 2] }; d.voices[0].instrument = "b"; }, /adsr|instrument/i),
  c("vibrato", "instrument.vibrato vibrato.depth vibrato.rate", undefined, inst({ vibrato: vib }), /vibrato/i),
  c("vibrato.delay", "vibrato.delay", inst({ vibrato: vib }), inst({ vibrato: { ...vib, delay: 12 } }), /vibrato.*delay|delay.*vibrato/i),
  c("vibrato.fade", "vibrato.fade", inst({ vibrato: vib }), inst({ vibrato: { ...vib, fade: 40 } }), /fade/i),
  c("vibrato.depth_reg", "vibrato.depth_reg", undefined, inst({ vibrato: { depth_reg: 100, rate: 6 } }), /vibrato/i),
  c("slide in semitones", "instrument.slide", undefined, inst({ slide: { depth: -3, speed: 6 } }), /slide/i),
  c("slide.add", "instrument.slide slideAdd.add", undefined, inst({ slide: { add: 20 } }), /slide/i),
  c("slide.wrap", "slideAdd.wrap", inst({ slide: { add: 2000 } }), inst({ slide: { add: 2000, wrap: true } }), /wrap/i),
  c("portamento calls", "instrument.portamento", undefined, inst({ portamento: 4 }), /portamento|glide/i),
  c("portamento.add", "instrument.portamento portamentoAdd.add", undefined, inst({ portamento: { add: 100 } }), /portamento|glide/i),
  c("legato", "instrument.legato", undefined, inst({ legato: true }), /legato/i),
  c("instrument gate_off", "instrument.gate_off", undefined, inst({ gate_off: 3 }), /gate_off|gate-off/i),
  c("tables_end", "instrument.tables_end", [v19, pt(sweep)], inst({ tables_end: "next_attack" }), /tables_end/),
  c("row_pause", "instrument.row_pause", [v19, top({ tempo: { frames: [6] } }), pt(sweep)], inst({ row_pause: { pulsetable: 2 } }), /row_pause/),
  c("tempo row_pause", "tempoGrid.row_pause", [v19, top({ tempo: { frames: [6] } }), inst({ vibrato: vib })], top({ tempo: { frames: [6], row_pause: { pitch: 0 } } }), /row_pause/),
  c("set pulsetable pause", "setFields.pulsetable", [v19, pt(sweep)], tie({ pulsetable: "pause" }), /pulsetable: pause/),
  c("filtertable continue", "filtertable.continue", [v19, ft({ steps: fall })], ft({ continue: true, steps: fall }), /continue of a filter table/),
  c("filtertable delay", "filtertable.delay", [v19, ft({ steps: fall })], ft({ delay: 3, steps: fall }), /delay of a filter table/),
  c("filtertable delay in a named table", "filtertable.delay", [v19, top({ tables: { filtertable: { s: { steps: fall } } } }), ft({ use: "s" })], top({ tables: { filtertable: { s: { delay: 3, steps: fall } } } }), /delay of a filter table/),
  c("filtertable wrap", "filtertable.wrap", [v19, ft({ steps: fall })], ft({ wrap: true, steps: fall }), /wrap of a filter table/),
  c("filter type none", "filterType", [v19, ft(fall)], ft([{ cutoff: 1200, type: "none" }, fall[1]]), /type none/),
  c("vibrato period", "vibrato.period vibrato.rise", [v19, inst({ vibrato: { depth_reg: 40, rate: 6 } })], inst({ vibrato: { depth_reg: 40, period: 8, rise: 0 } }), /vibrato period/),
  c("set on a new note", "grooveEntry.set", [v19, ft(fall)], note(4, { set: { volume: 6 } }), /set of a new note/),
  c("late rest", "grooveEntry.late", v19, note(7, { note: "-", late: -3 }), /late of a rest/),
  c("copyright", "root.copyright", v19, top({ copyright: "2027 Test" }), /copyright/),
  c("release_start", "instrument.release_start", inst({ gate_off: 4 }), inst({ release_start: "late" }), /release_start/),
  c("instrument detune", "instrument.detune", undefined, inst({ detune: 30 }), /detune|tuning/i),
  c("short_step", "instrument.short_step", inst({ hard_restart: { frames: 0 } }), inst({ short_step: { cycles: 1000, wave: "noise" } }), /short_step/),
  c("source_note", "instrument.source_note", inst({ sync: true }), inst({ source_note: "C2" }), /source_note|source oscillator/i),
  c("hard restart off", "instrument.hard_restart hardRestart.frames", undefined, inst({ hard_restart: { frames: 0 } }), /hard.restart/i),
  c("hard restart frames", "hardRestart.frames", undefined, inst({ hard_restart: { frames: 4 } }), /hard.restart/i),
  c("hard restart adsr", "hardRestart.adsr", inst({ hard_restart: { frames: 2 } }), inst({ hard_restart: { frames: 2, adsr: [0, 0, 15, 0] } }), /hard.restart/i),
  c("hard restart test", "hardRestart.test", inst({ hard_restart: { frames: 2 } }), inst({ hard_restart: { frames: 2, test: true } }), /hard.restart/i),
  c("hard restart wave", "hardRestart.wave", inst({ hard_restart: { frames: 2 } }), inst({ hard_restart: { frames: 2, wave: "noise" } }), /hard.restart/i),
  c("hard restart regate", "hardRestart.regate", inst({ hard_restart: { frames: 0 } }), inst({ hard_restart: { frames: 0, regate: true } }), /regate/i),
  c("hard restart start_level", "hardRestart.start_level", undefined, inst({ hard_restart: { start_level: 3 } }), /start_level/),
  c("hard restart late_start", "hardRestart.late_start", undefined, inst({ hard_restart: { late_start: true } }), /late_start/),
  c("hard restart attack_start", "hardRestart.attack_start", inst({ hard_restart: { frames: 2, adsr: [0, 0, 0, 0] } }), inst({ hard_restart: { frames: 2, adsr: [0, 0, 0, 0], attack_start: "at_once" } }), /attack_start/),

  // Wavetables
  c("wavetable waveform", "wavetableStep.wave wavetableStep.frames", undefined, wt([{ wave: "noise", frames: 2 }, { wave: "pulse" }]), /wavetable|wave table/i),
  c("wavetable without waveform", "wavetableStep.wave", undefined, wt([{ wave: "none", frames: 2 }, { wave: "pulse" }]), /wavetable|waveform/i),
  c("wavetable test", "wavetableStep.test", wt([{ wave: "pulse", frames: 3 }, { wave: "pulse" }]), wt([{ wave: "pulse", test: true, frames: 3 }, { wave: "pulse" }]), /test/i),
  c("wavetable gate", "wavetableStep.gate", wt([{ wave: "pulse", frames: 6 }, { wave: "pulse" }]), wt([{ wave: "pulse", frames: 6 }, { wave: "pulse", gate: false }]), /gate/i),
  c("wavetable ring", "wavetableStep.ring", wt([{ wave: "tri", frames: 3 }, { wave: "tri" }]), wt([{ wave: "tri", ring: true, frames: 3 }, { wave: "tri" }]), /ring/i),
  c("wavetable sync", "wavetableStep.sync", wt([{ wave: "pulse", frames: 3 }, { wave: "pulse" }]), wt([{ wave: "pulse", sync: true, frames: 3 }, { wave: "pulse" }]), /sync/i),
  c("wavetable note", "wavetableStep.note", undefined, wt([{ note: "+12", frames: 2 }, { note: "+0" }]), /wavetable|wave table/i),
  c("wavetable absolute note", "wavetableStep.note", undefined, wt([{ note: "C6", frames: 2 }, { note: "+0" }]), /wavetable|wave table/i),
  c("wavetable reg", "wavetableStep.reg", undefined, wt([{ reg: 12345, frames: 2 }, { note: "+0" }]), /register pitch|wavetable/i),
  c("wavetable cents", "wavetableStep.cents", wt([{ note: "+0" }]), wt([{ note: "+0", cents: 40 }]), /cents/i),
  c("wavetable add", "wavetableStep.add", wt([{ note: "+0", frames: 10 }]), wt([{ note: "+0", frames: 2 }, { add: 30, frames: 8 }]), /\badd\b|wavetable/i),
  c("wavetable calls", "wavetableStep.calls", top({ speed: 2 }), wt([{ note: "+12", calls: 3 }, { note: "+0" }]), /wavetable|wave table/i),
  c("wavetable slide_to", "wavetableStep.slide_to", undefined, wt([{ note: "+12", slide_to: "+0", frames: 8 }, { note: "+0" }]), /slide_to|glide/i),
  c("wavetable loop", "instrument.loop", wt([{ note: "+0" }, { note: "+4" }, { note: "+7" }]), inst({ loop: 0 }), /loop|wavetable/i),
  c("wavetable jump", "jumpStep.jump jump.step tableRef.step", wt([{ note: "+0" }, { note: "+7" }]), wt([{ note: "+0" }, { note: "+7" }, { jump: 0 }]), /jump|loop|wavetable/i),

  // Pulse tables
  c("pulsetable set", "instrument.pulsetable pulsetable.steps pulsetableStep.set pulsetableStep.frames", undefined, pt([{ set: 100, frames: 4 }, { set: 3000, frames: 4 }]), /pulse/i),
  c("pulsetable add and loop", "pulsetableStep.add pulsetable.loop", undefined, pt({ steps: [{ set: 512 }, { add: 64, frames: 10 }, { add: -64, frames: 10 }], loop: 1 }), /pulse/i),
  c("pulsetable to", "pulsetableStep.to", pt([{ set: 512 }]), pt([{ set: 512 }, { to: 3000, frames: 40 }]), /pulse/i),
  c("pulsetable curve", "pulsetableStep.curve", pt([{ set: 512 }, { to: 3000, frames: 40 }]), pt([{ set: 512 }, { to: 3000, frames: 40, curve: "exp" }]), /pulse/i),
  c("pulsetable every", "pulsetableStep.every", pt([{ set: 512 }, { add: 32, frames: 40 }]), pt([{ set: 512 }, { add: 32, frames: 40, every: 4 }]), /pulse/i),
  c("pulsetable calls", "pulsetableStep.calls", top({ speed: 2 }), pt([{ set: 100, calls: 3 }, { set: 3000 }]), /pulse/i),
  c("pulsetable wrap", "pulsetable.wrap", pt([{ set: 4000 }, { add: 100, frames: 40 }]), pt({ steps: [{ set: 4000 }, { add: 100, frames: 40 }], wrap: true }), /wrap/i),
  c("pulsetable reset", "pulsetable.reset", pt({ steps: [{ set: 512 }, { add: 5, frames: 200 }] }), pt({ steps: [{ set: 512 }, { add: 5, frames: 200 }], reset: false }), /reset/i),
  c("pulsetable continue", "pulsetable.continue", pt({ steps: [{ add: 5, frames: 200 }] }), pt({ steps: [{ add: 5, frames: 200 }], continue: true }), /continue/i),

  // Filter tables
  c("filtertable", "instrument.filtertable filtertable.steps filtertableStep.cutoff filtertableStep.type filtertableStep.resonance", undefined, ft([{ cutoff: 600, resonance: 8, type: "lowpass" }]), /filter/i),
  c("filtertable resonance", "filtertableStep.resonance", ft([{ cutoff: 600, type: "lowpass", resonance: 2 }]), ft([{ cutoff: 600, type: "lowpass", resonance: 15 }]), /filter|resonance/i),
  c("filtertable type", "filtertableStep.type", ft([{ cutoff: 600, type: "lowpass" }]), ft([{ cutoff: 600, type: "highpass" }]), /filter/i),
  c("filtertable add", "filtertableStep.add filtertableStep.frames", ft([{ cutoff: 600, type: "lowpass" }]), ft([{ cutoff: 600, type: "lowpass" }, { add: 8, frames: 60 }]), /filter/i),
  c("filtertable to", "filtertableStep.to filtertableStep.curve", ft([{ cutoff: 600, type: "lowpass" }]), ft([{ cutoff: 600, type: "lowpass" }, { to: 1500, frames: 60 }]), /filter/i),
  c("filtertable every", "filtertableStep.every", ft([{ cutoff: 600 }, { add: 8, frames: 60 }]), ft([{ cutoff: 600 }, { add: 8, frames: 60, every: 4 }]), /filter/i),
  c("filtertable calls", "filtertableStep.calls", top({ speed: 2 }), ft([{ cutoff: 100, calls: 3 }, { cutoff: 900 }]), /filter/i),
  c("filtertable route", "filtertableStep.route", ft([{ cutoff: 600, type: "lowpass" }]), ft([{ cutoff: 600, type: "lowpass", route: [1, 2] }]), /route/i),
  c("filtertable voice3_off", "filtertableStep.voice3_off", ft([{ cutoff: 600, type: "lowpass" }]), ft([{ cutoff: 600, type: "lowpass", voice3_off: true }]), /voice3_off/i),
  c("filtertable reset", "filtertable.reset", ft({ steps: [{ cutoff: 100 }, { add: 3, frames: 250 }] }), ft({ steps: [{ cutoff: 100 }, { add: 3, frames: 250 }], reset: false }), /reset/i),
  c("filtertable loop", "filtertable.loop", ft({ steps: [{ cutoff: 100 }, { cutoff: 900, frames: 4 }] }), ft({ steps: [{ cutoff: 100 }, { cutoff: 900, frames: 4 }], loop: 0 }), /filter|loop/i),

  // SIDs
  c("sid volume", "root.sids sid.volume", undefined, sids({ volume: 7 }), /volume/i),
  c("sid model", "sid.model", [sids({ model: "6581" }), ft([{ cutoff: "1000hz", type: "lowpass" }])], (d) => { d.sids = [{ ...d.sids[0], model: "8580" }]; }, /model|8580/i),
  c("sid pan", "sid.pan", sids({}), sids({ pan: "Left 3" }), /pan/i),
  c("sid address", "sid.address sid.id", [sids({}, { id: 2, address: "$D420" }), second, (d) => { d.voices.push({ id: 4, instrument: "b", patterns: { z: { length: 1, groove: ["C3"] } } }); d.timeline.forEach((s) => { s.layers.v4 = "z"; }); }], (d) => { d.sids[1].address = "$D500"; }, /address/i),
  c("sid filter", "sid.filter sidFilter.filter_env filterEnv.cutoff_base filterEnv.voices", undefined, sids({ filter: { cutoff_base: 600, voices: [1] } }), /filter/i),
  c("sid filter route", "sidFilter.route sidFilter.owner", undefined, sids({ filter: { route: [1] } }), /filter/i),
  c("sid global_table", "sid.global_table", top({ player: { soft_start: false } }), sids({ global_table: { steps: [{ d418: 15 }, { d418: 7 }], loop: 0 } }), /global_table/),
  c("global_fx.filter_env", "root.global_fx filterEnv.sweep filterEnv.speed filterEnv.resonance filterEnv.type", undefined, top({ global_fx: { filter_env: { cutoff_base: 600, sweep: 500, speed: 1, resonance: 8, type: "lowpass", voices: [1] } } }), /filter/i),
  c("global_fx.reverb_sim", "root.global_fx", undefined, top({ global_fx: { reverb_sim: { depth: 0.5, delay_frames: 6 } } }), /reverb/i),

  // Tracks and songs
  c("tracks", "root.tracks track.play", undefined, tracks, /tracks|loop|voice/i),
  c("track loop_to", "track.loop_to", tracks, (d) => { d.tracks.v1.loop_to = 2; }, /loop/i),
  c("track loop", "track.loop", tracks, (d) => { d.tracks.v1.loop = false; }, /loop/i),
  c("track tempo", "track.tempo", tracks, (d) => { d.tracks.v1.tempo = 144; }, /tempo/i),
  c("further songs", "root.songs", songs, (d) => { d.songs.push({ name: "two", timeline: [{ bars: 1, transpose: 7, layers: { v1: "p" } }] }); }, /songs?|subtune/i),
];

// Fields that the plain score already writes: the loss of the plain score names them too.
for (const item of CASES) if (["title", "title outside Latin-1", "title longer than a format holds", "waveform", "adsr", "pulse_width"].includes(item.name)) item.inBase = true;
// Fields that only the header of a file holds, so the played registers stay the same.
for (const item of CASES) if (/longer than|^sid (model|pan|address|filter route)$/.test(item.name)) item.headerOnly = true;

/** Schema fields that no case writes, with the reason. `def.*` excepts every field of a definition. */
export const EXCEPTIONS = {
  "root.sidsource": "the language version; it selects the parser",
  "root.sidwave": "the former name of root.sidsource",
  "root.imports": "resolved into instruments, patterns, effects and tables, which have cases",
  "root.sampler": "the Ultimate Audio sampler needs sample files and a bank; the whole section is reported by one rule (unheld.ts), tested in exportLoss.test.mjs",
  "root.instruments": "covered by the instrument cases",
  "root.length_bars": "covered",
  "section.use": "names a section of `sections`; the compiled output follows from that section",
  "section.layers": "the pattern references of a section; notes are covered by the note cases",
  "section.section": "a section name; it does not change the compiled output",
  "import.*": "imports are resolved before compiling",
  "libraryFile.*": "a library file is resolved into the score that imports it",
  "meter.sig": "the written signature; it does not change the compiled output",
  "meter.groups": "the written grouping; it does not change the compiled output",
  "ramp.from": "the start of a ramp; covered with ramp.to",
  "ramp.bars": "the length of a ramp; covered with ramp.to",
  "levelRamp.bars": "the length of a ramp; covered with levelRamp.to",
  "echo.delay_beats": "a second unit of echo.delay",
  "echo.adsr": "an instrument variant of the copy, written like any instrument",
  "echo.detune": "added to the voice detune; covered by unison.detune",
  "follow.delay_beats": "a second unit of follow.delay",
  "follow.instrument": "an instrument of the copy, written like any instrument",
  "follow.level": "the level of the copy; covered by the level cases",
  "follow.detune": "added to the voice detune; covered by unison.detune",
  "track.*": "covered",
  "chordArp.arp": "a second spelling of chordArp.chord",
  "chordArp.inst": "covered by grooveEntry.inst",
  "chordArp.len": "covered by grooveEntry.len",
  "chordArp.legato": "covered by grooveEntry.legato",
  "chordArp.level": "covered by grooveEntry.level",
  "chordArp.accented": "covered by grooveEntry.accented",
  "chordArp.glide": "covered by grooveEntry.glide",
  "trill.rate": "the speed of a trill; the trill case covers the notes",
  "bend.frames": "a second unit of bend beats",
  "samplePattern.*": "part of samples; the whole section is reported",
  "sampleSynth.*": "part of samples; the whole section is reported",
  "sampleLayer.*": "part of samples; the whole section is reported",
  "sampleDefinition.*": "part of samples; the whole section is reported",
  "sampleTrigger.*": "part of samples; the whole section is reported",
  "samples.*": "part of samples; the whole section is reported",
  "sampler.*": "part of sampler; the whole section is reported",
  "samplerDefinition.*": "part of sampler; the whole section is reported",
  "samplerInstrument.*": "part of sampler; the whole section is reported",
  "samplerRamp.*": "part of sampler; the whole section is reported",
  "setFields.*": "covered",
  "grooveEntry.note": "the note itself",
  "grooveEntry.chord": "covered by chordArp.chord",
  "grooveEntry.glide": "a second spelling of portamento",
  "grooveEntry.vol": "a second spelling of grooveEntry.level",
  "grooveEntry.pan": "the pan of a sampler or digi hit; reported with the section",
  "wavetableStep.order": "the order of an arpeggio step over chord tones; writes wavetableStep.note steps",
  "sidFilter.filter_mod": "a second place of fx.filter_mod",
  "filterMod.steps": "the length of fx.filter_mod.sweep",
  "filterMod.beats": "the length of fx.filter_mod.sweep",
  "filterMod.bars": "the length of fx.filter_mod.sweep",
  "filterMod.frames": "the length of fx.filter_mod.sweep",
  "jump.use": "a jump into a named table; covered by jumpStep.jump",
  "pulsetableStep.jump": "covered by jumpStep.jump",
  "filtertableStep.jump": "covered by jumpStep.jump",
  "drums.steps": "the step grid of a drum pattern; covered by the drum hit case",
  "wavetableStep.octaves": "the range of an arpeggio step over chord tones; writes wavetableStep.note steps",
};
