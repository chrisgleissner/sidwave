// Hand-built SID Factory II files for drivers 12 to 16 (table layouts of the drivers, no driver code).
import { seqBytes } from "./sf2Fixtures.mjs";

/** Tables of each driver: [id, name, columns, rows]. */
const LAYOUTS = {
  12: [[0, "Commands", 2, 64], [1, "Instruments", 4, 32], [8, "Init", 2, 32], [7, "Tempo", 1, 256]],
  13: [[0, "Commands", 2, 64], [1, "Instruments", 7, 32], [7, "Tempo", 1, 256], [8, "Init", 2, 32]],
  14: [[0, "Commands", 3, 64], [1, "Instruments", 6, 32], [2, "Wave", 2, 256], [3, "Pulse", 3, 256], [4, "Filter", 3, 256], [7, "Tempo", 1, 256], [8, "Init", 2, 32]],
  15: [[0, "Commands", 2, 64], [1, "Instruments", 5, 32], [2, "Wave", 2, 256], [3, "Tempo", 1, 256]],
  16: [[0, "Commands", 2, 64], [1, "Instruments", 5, 32], [2, "Wave", 2, 256], [3, "Tempo", 1, 256]],
};

/**
 * Builds a song file. `tables` maps a table id to `{ row: [cells] }`, `tempo` is the tempo chain, `sequences` maps a number to
 * rows as `seqBytes` takes them, `tracks` holds one list of [transposition, sequence] per track (a list may end the song
 * with "stop"), and `columns` overrides the number of columns of a table.
 */
export function driverFile(major, { minor = 0, revision = 0, name = `Driver ${major}.00`, tables = {}, tempo = [3], tracks = [[[0, 1]]], sequences = {}, columns = {}, trackCount = 3 } = {}) {
  const load = 0x0c00, image = new Uint8Array(0x10000);
  const word = (at, value) => { image[at] = value & 255; image[at + 1] = value >> 8; };
  const text = (at, value) => { for (let i = 0; i < value.length; i++) image[at + i] = value.charCodeAt(i); return at + value.length + 1; };
  let block = load + 2;
  const add = (id, write) => { const end = write(block + 2); image[block] = id; image[block + 1] = end - block - 2; block = end; };
  word(load, 0x1337);
  add(1, (at) => { word(at + 1, 0x400); const q = text(at + 3, name); word(q, 0x1000); word(q + 2, 0x10); image.set([major, minor, revision], q + 4); return q + 7; });
  add(2, (at) => { word(at, 0x1000); word(at + 2, 0x1003); word(at + 4, 0x1006); return at + 6; });
  let free = 0x1100;
  const layout = LAYOUTS[major] ?? LAYOUTS[12];
  add(3, (at) => {
    for (const [id, title, cols, rows] of layout) {
      const width = columns[id] ?? cols;
      image[at + 1] = id;
      const q = text(at + 3, title);
      image[q] = 1; word(q + 5, free); word(q + 7, width); word(q + 9, rows);
      at = q + 12;
      const cells = title === "Tempo" ? Object.fromEntries([...tempo, 0x7f].map((v, r) => [r, [v]])) : title === "Init" ? { 0: [0, 15], ...tables[id] } : tables[id] ?? {};
      for (const [row, values] of Object.entries(cells)) values.forEach((v, c) => { if (c < width) image[free + c * rows + Number(row)] = v; });
      free += width * rows;
    }
    image[at] = 0xff;
    return at + 1;
  });
  const pointers = free, lists = pointers + 2 * trackCount + 256, first = lists + 256 * trackCount;
  add(5, (at) => {
    image[at] = trackCount; word(at + 1, pointers); word(at + 3, pointers + trackCount); image[at + 5] = 128;
    word(at + 6, pointers + 2 * trackCount); word(at + 8, pointers + 2 * trackCount + 128); word(at + 10, 256); word(at + 12, lists); word(at + 14, 256); word(at + 16, first);
    return at + 18;
  });
  image[block] = 0xff;
  for (let t = 0; t < trackCount; t++) {
    const at = lists + 256 * t, out = [];
    image[pointers + t] = at & 255; image[pointers + trackCount + t] = at >> 8;
    const list = tracks[t] ?? [[0, 0]];
    for (const entry of list) if (entry !== "stop") out.push(0xa0 + entry[0], entry[1]);
    image.set([...out, ...(list.includes("stop") ? [0xfe] : [0xff, 0])], at);
  }
  for (let n = 0; n < 128; n++) {
    const at = first + 256 * n;
    if (at + 256 > 0x10000) { word(0, 0); image[pointers + 2 * trackCount + n] = first & 255; image[pointers + 2 * trackCount + 128 + n] = first >> 8; continue; }
    image[pointers + 2 * trackCount + n] = at & 255; image[pointers + 2 * trackCount + 128 + n] = at >> 8;
    image.set(sequences[n] ? seqBytes(sequences[n]) : [0x80, 0, 0x7f], at);
  }
  const end = Math.min(0x10000, first + 256 * 128);
  return Buffer.from([load & 255, load >> 8, ...image.subarray(load, end)]);
}

/** Rows of a sequence that hold the sounding note. */
export const hold = (count) => Array.from({ length: count }, () => [null, 0x7e]);
