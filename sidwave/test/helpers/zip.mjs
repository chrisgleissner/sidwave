// A minimal zip writer for tests and fixture scripts: stored and deflate entries, fixed timestamps, no extra fields.
import { crc32, deflateRawSync } from "node:zlib";

const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };

/**
 * entries: [{ name, data (Buffer or string), method (0 stored, 8 deflate; default 8) }].
 * Options: `comment` for the archive comment, `crc` to override the recorded checksum of the first entry (a damaged archive).
 */
export function makeZip(entries, options = {}) {
  const parts = [];
  const central = [];
  let offset = 0;
  entries.forEach((entry, index) => {
    const name = Buffer.from(entry.name, "utf8");
    const data = Buffer.from(entry.data);
    const method = entry.method ?? 8;
    const body = method === 8 ? deflateRawSync(data, { level: 9 }) : data;
    const crc = index === 0 && options.crc !== undefined ? options.crc : crc32(data);
    const flags = entry.flags ?? 0;
    const local = Buffer.concat([u32(0x04034b50), u16(20), u16(flags), u16(method), u16(0), u16(0x21), u32(crc), u32(body.length), u32(data.length), u16(name.length), u16(0), name]);
    parts.push(local, body);
    central.push(Buffer.concat([u32(0x02014b50), u16(20), u16(20), u16(flags), u16(method), u16(0), u16(0x21), u32(crc), u32(body.length), u32(data.length), u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), name]));
    offset += local.length + body.length;
  });
  const directory = Buffer.concat(central);
  const comment = Buffer.from(options.comment ?? "");
  return Buffer.concat([...parts, directory, u32(0x06054b50), u16(0), u16(0), u16(entries.length), u16(entries.length), u32(directory.length), u32(offset), u16(comment.length), comment]);
}

/** A compressed MusicXML archive: META-INF/container.xml naming `scoreName`, and the score. */
export function makeMxl(xml, scoreName = "score.xml", options = {}) {
  const container = `<?xml version="1.0" encoding="UTF-8"?>\n<container><rootfiles><rootfile full-path="${scoreName}" media-type="application/vnd.recordare.musicxml+xml"/></rootfiles></container>\n`;
  return makeZip([{ name: "META-INF/container.xml", data: container }, { name: scoreName, data: xml }], options);
}
