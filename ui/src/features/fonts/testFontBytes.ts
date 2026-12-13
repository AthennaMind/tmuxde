/**
 * Small font files for tests: a TrueType or OpenType table directory with
 * an OS/2 table and an optional fvar table, or a WOFF2 header. No glyphs,
 * so only our own checks read them.
 */

function writeTag(bytes: Uint8Array, at: number, tag: string): void {
  for (let index = 0; index < 4; index++) bytes[at + index] = tag.charCodeAt(index);
}

/** An OS/2 table with a weight class and the italic bit. */
export function os2Table(weight: number, italic = false): Uint8Array {
  const table = new Uint8Array(96);
  const view = new DataView(table.buffer);
  view.setUint16(0, 4);
  view.setUint16(4, weight);
  // Bit 0 italic, bit 6 regular.
  view.setUint16(62, italic ? 0x0001 : 0x0040);
  return table;
}

/** An fvar table with the given axes: tag, min, default, max. */
export function fvarTable(axes: readonly [string, number, number, number][]): Uint8Array {
  const table = new Uint8Array(16 + axes.length * 20);
  const view = new DataView(table.buffer);
  view.setUint16(0, 1);
  view.setUint16(4, 16);
  view.setUint16(6, 2);
  view.setUint16(8, axes.length);
  view.setUint16(10, 20);
  axes.forEach(([tag, min, value, max], index) => {
    const at = 16 + index * 20;
    writeTag(table, at, tag);
    view.setInt32(at + 4, Math.round(min * 65536));
    view.setInt32(at + 8, Math.round(value * 65536));
    view.setInt32(at + 12, Math.round(max * 65536));
    view.setUint16(at + 18, 256 + index);
  });
  return table;
}

/** A TrueType (0x00010000) or OpenType (OTTO) file of the given tables. */
export function sfntFont(
  tables: Readonly<Record<string, Uint8Array>>,
  signature: "ttf" | "otf" | "true" = "ttf",
): Uint8Array {
  const tags = Object.keys(tables);
  let offset = 12 + tags.length * 16;
  const records = tags.map((tag) => {
    const record = { tag, offset, length: tables[tag]!.length };
    offset += Math.ceil(record.length / 4) * 4;
    return record;
  });
  const bytes = new Uint8Array(offset);
  const view = new DataView(bytes.buffer);
  if (signature === "ttf") view.setUint32(0, 0x00010000);
  else writeTag(bytes, 0, signature === "otf" ? "OTTO" : "true");
  view.setUint16(4, tags.length);
  records.forEach((record, index) => {
    const at = 12 + index * 16;
    writeTag(bytes, at, record.tag);
    view.setUint32(at + 8, record.offset);
    view.setUint32(at + 12, record.length);
    bytes.set(tables[record.tag]!, record.offset);
  });
  return bytes;
}

/** A static TrueType font of one weight. */
export function staticFont(weight = 400, italic = false): Uint8Array {
  return sfntFont({ "OS/2": os2Table(weight, italic) });
}

/** The first bytes of a WOFF2 file with the given known table indexes and no transforms. */
export function woff2Head(knownTags: readonly number[]): Uint8Array {
  const bytes = new Uint8Array(48 + knownTags.length * 2 + 16);
  const view = new DataView(bytes.buffer);
  writeTag(bytes, 0, "wOF2");
  view.setUint16(12, knownTags.length);
  let at = 48;
  for (const index of knownTags) {
    // glyf and loca (10 and 11) use version 3 as the null transform.
    bytes[at++] = index === 10 || index === 11 ? index | 0xc0 : index;
    bytes[at++] = 100;
  }
  return bytes;
}
