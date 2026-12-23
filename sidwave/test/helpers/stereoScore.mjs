// Scores with up to nine voices on up to three SIDs for the stereo tests.
import yaml from "yaml";

const TUNES = ["C4 E4 G4 E4", "E3 ~ G3 ~", "C2 C2 G2 G2", "G4 A4 B4 C5", "C5 ~ ~ D5", "A2 E3 A2 E3", "D4 ~ D4 ~", "F3 ~ ~ ~", "C3 ~ ~ ~"];
const SIDS = [{ id: "left", address: "$D400" }, { id: "right", address: "$D420" }, { id: "third", address: "$D440" }];

/** `voices` lists the voice numbers (1 to 9, three per SID). The third voice of each SID plays through its filter. */
export function stereoScore(voices = [1, 2, 3, 4, 5, 6], extra = {}) {
  return yaml.stringify({
    sidwave: 1.7, title: "Six voices", tempo: 125.3114, sids: SIDS.slice(0, Math.ceil(Math.max(...voices) / 3)),
    instruments: {
      lead: { waveform: "pulse", adsr: [0, 4, 12, 3], pulse_width: 0.5 },
      bass: { waveform: "sawtooth", adsr: [0, 5, 12, 3], filtertable: [{ cutoff: 600, resonance: 9, type: "lowpass", frames: 1 }] },
    },
    voices: voices.map((id) => ({ id, instrument: id % 3 === 0 ? "bass" : "lead", patterns: { a: { length: 1, bars: 1, groove: TUNES[id - 1] } } })),
    timeline: [{ section: "one", bars: 4, layers: Object.fromEntries(voices.map((id) => [`v${id}`, "a"])) }],
    ...extra,
  });
}

/** Per voice the notes of an exported score: the call of the note start and the MIDI note number. */
export const scoreNotes = (score) => score.voices.map((v) => v.notes.map((n) => ({ call: Math.round(n.on.time * score.callRate), midi: n.pitch })));
