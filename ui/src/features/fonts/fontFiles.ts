import { FONT_NAME_MAX_LENGTH, parseFontFamily } from "@/features/theming/fontFamily";
import { SYMBOLS_FONT_FAMILY, fontByFamily, fontStack } from "@/shared/fontCatalog";

/**
 * Checks for font files a user adds on this device, without React or storage.
 *
 * A file is untrusted. Its first bytes must be a WOFF2, TrueType or OpenType
 * signature, it must be at most 10 MB, and a device keeps at most 20. A few
 * numbers from its table directory give the weight range and style. Nothing
 * here decodes glyphs. The browser does that, and refuses a damaged file.
 *
 * Names follow the rule of `parseFontFamily`. A name may not be a bundled
 * family or a generic one. Two uploads may share a family only as different
 * faces of it, such as Regular and Bold, so files of one family group.
 */

export type UploadedFontFormat = "woff2" | "ttf" | "otf";
export type UploadedFontStyle = "normal" | "italic";

/** Largest file a device keeps, in bytes. */
export const UPLOADED_FONT_MAX_BYTES = 10 * 1024 * 1024;
/** Most files a device keeps. */
export const UPLOADED_FONTS_MAX = 20;
/** Bytes read from the start of a file for its signature and table directory. */
export const FONT_HEAD_BYTES = 4096;
/** For the file picker. The signature decides, not the name. */
export const UPLOADED_FONT_ACCEPT = ".woff2,.ttf,.otf,font/woff2,font/ttf,font/otf";
/** Longest file name kept for the list. */
const FILE_NAME_MAX = 255;

export const FONT_FORMAT_LABELS: Readonly<Record<UploadedFontFormat, string>> = {
  woff2: "WOFF2",
  ttf: "TTF",
  otf: "OTF",
};

/** The `format()` hint of a CSS font source. */
export const FONT_FORMAT_CSS: Readonly<Record<UploadedFontFormat, string>> = {
  woff2: "woff2",
  ttf: "truetype",
  otf: "opentype",
};

export const FONT_FORMAT_MIME: Readonly<Record<UploadedFontFormat, string>> = {
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
};

export interface FontWeightRange {
  min: number;
  max: number;
}

/** One stored file: the face it registers and facts for the list. */
export interface UploadedFont {
  id: string;
  family: string;
  /** One weight, or the range of a variable font. Whole numbers 1 to 1000. */
  weight: FontWeightRange;
  style: UploadedFontStyle;
  format: UploadedFontFormat;
  /** File size in bytes. */
  size: number;
  /** When it was added, in ms since 1970. */
  addedAt: number;
  /** File name as picked. Shown in the list, never used as a path. */
  fileName: string;
}

/** The parts of a font that decide whether two uploads are the same face. */
export type FaceKey = Pick<UploadedFont, "family" | "weight" | "style"> & { id?: string };

export type FontCheck<T> = { ok: true; value: T } | { ok: false; reason: string };

function fail<T>(reason: string): FontCheck<T> {
  return { ok: false, reason };
}

function tagAt(bytes: Uint8Array, at: number): string {
  if (at + 4 > bytes.length) return "";
  return String.fromCharCode(bytes[at]!, bytes[at + 1]!, bytes[at + 2]!, bytes[at + 3]!);
}

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** What the first four bytes say the file is. WOFF 1 and collections are named so the error can say why. */
export type FontSignature = UploadedFontFormat | "woff" | "collection" | null;

export function fontSignature(head: Uint8Array): FontSignature {
  const tag = tagAt(head, 0);
  if (tag === "wOF2") return "woff2";
  if (tag === "OTTO") return "otf";
  if (tag === "true" || tag === "\u0000\u0001\u0000\u0000") return "ttf";
  if (tag === "wOFF") return "woff";
  if (tag === "ttcf") return "collection";
  return null;
}

/**
 * Check a file before anything reads it whole: the count this device holds,
 * the size and the signature. `head` is the start of the file.
 */
export function checkFontFile(
  file: { size: number },
  head: Uint8Array,
  count: number,
): FontCheck<UploadedFontFormat> {
  if (count >= UPLOADED_FONTS_MAX) {
    return fail(`This device keeps at most ${UPLOADED_FONTS_MAX} fonts. Remove one first.`);
  }
  if (file.size === 0) return fail("The file is empty.");
  if (file.size > UPLOADED_FONT_MAX_BYTES) return fail("The file is larger than 10 MB.");
  const signature = fontSignature(head);
  switch (signature) {
    case "woff2":
    case "ttf":
    case "otf":
      return { ok: true, value: signature };
    case "woff":
      return fail("WOFF 1 files are not supported. Use WOFF2, TTF or OTF.");
    case "collection":
      return fail("Font collections are not supported. Add each font as its own file.");
    default:
      return fail("Not a font file. Use WOFF2, TTF or OTF.");
  }
}

interface TableRecord {
  tag: string;
  offset: number;
  length: number;
}

/** Most table records read. Real fonts have about 30. */
const TABLES_MAX = 128;

/**
 * The table directory of a TrueType or OpenType file, from its head.
 * Records past the head or past the end of the file are left out.
 */
export function sfntTables(head: Uint8Array, fileSize: number): TableRecord[] {
  if (head.length < 12) return [];
  const data = view(head);
  const count = Math.min(data.getUint16(4), TABLES_MAX);
  const tables: TableRecord[] = [];
  for (let index = 0; index < count; index++) {
    const at = 12 + index * 16;
    if (at + 16 > head.length) break;
    const offset = data.getUint32(at + 8);
    const length = data.getUint32(at + 12);
    if (offset + length > fileSize) continue;
    tables.push({ tag: tagAt(head, at), offset, length });
  }
  return tables;
}

/** Tags of the WOFF2 known table list, in order. Index 63 means the tag follows. */
const WOFF2_TAGS = (
  "cmap,head,hhea,hmtx,maxp,name,OS/2,post,cvt ,fpgm,glyf,loca,prep,CFF ,VORG,EBDT,EBLC,gasp," +
  "hdmx,kern,LTSH,PCLT,VDMX,vhea,vmtx,BASE,GDEF,GPOS,GSUB,EBSC,JSTF,MATH,CBDT,CBLC,COLR,CPAL," +
  "SVG ,sbix,acnt,avar,bdat,bloc,bsln,cvar,fdsc,feat,fmtx,fvar,gvar,hsty,just,lcar,mort,morx," +
  "opbd,prop,trak,Zapf,Silf,Glat,Gloc,Feat,Sill"
).split(",");

/** A WOFF2 UIntBase128 at `at`: its value and the next offset, or null when malformed. */
function readBase128(bytes: Uint8Array, at: number): { value: number; next: number } | null {
  let value = 0;
  for (let index = 0; index < 5; index++) {
    const byte = bytes[at + index];
    if (byte === undefined) return null;
    // No leading zeros, and no value past 32 bits.
    if (index === 0 && byte === 0x80) return null;
    if (value > 0x1ffffff) return null;
    value = value * 128 + (byte & 0x7f);
    if ((byte & 0x80) === 0) return { value, next: at + index + 1 };
  }
  return null;
}

/**
 * Table tags of a WOFF2 file, from its head. The tables themselves are
 * compressed, so only their presence is known. Reading stops at the first
 * malformed entry.
 */
export function woff2Tags(head: Uint8Array): string[] {
  if (head.length < 48) return [];
  const count = Math.min(view(head).getUint16(12), TABLES_MAX);
  const tags: string[] = [];
  let at = 48;
  for (let index = 0; index < count; index++) {
    const flags = head[at];
    if (flags === undefined) break;
    at += 1;
    const known = flags & 0x3f;
    const version = flags >> 6;
    let tag: string;
    if (known === 63) {
      tag = tagAt(head, at);
      if (tag === "") break;
      at += 4;
    } else {
      tag = WOFF2_TAGS[known]!;
    }
    const length = readBase128(head, at);
    if (!length) break;
    at = length.next;
    // glyf and loca use version 3 as the null transform, other tables 0.
    const transformed = tag === "glyf" || tag === "loca" ? version !== 3 : version !== 0;
    if (transformed) {
      const transformLength = readBase128(head, at);
      if (!transformLength) break;
      at = transformLength.next;
    }
    tags.push(tag);
  }
  return tags;
}

function clampWeight(value: number): number {
  return Math.min(1000, Math.max(1, Math.round(value)));
}

/** usWeightClass and the italic bit of an OS/2 table, or null when it is too short. */
export function readOs2(table: Uint8Array): { weight: number; italic: boolean } | null {
  if (table.length < 64) return null;
  const data = view(table);
  const weight = data.getUint16(4);
  const selection = data.getUint16(62);
  return {
    weight: weight >= 1 && weight <= 1000 ? weight : 400,
    // Bit 0 is italic, bit 9 oblique.
    italic: (selection & 0x0201) !== 0,
  };
}

/** The `wght` axis range of an fvar table, or null without one. */
export function readFvarWeight(table: Uint8Array): FontWeightRange | null {
  if (table.length < 16) return null;
  const data = view(table);
  const axesAt = data.getUint16(4);
  const count = Math.min(data.getUint16(8), 64);
  const size = data.getUint16(10);
  if (size < 20) return null;
  for (let index = 0; index < count; index++) {
    const at = axesAt + index * size;
    if (at + 20 > table.length) break;
    if (tagAt(table, at) !== "wght") continue;
    const min = clampWeight(data.getInt32(at + 4) / 65536);
    const max = clampWeight(data.getInt32(at + 12) / 65536);
    return min <= max ? { min, max } : null;
  }
  return null;
}

/** What the tables say about a face. Each fact is absent when the file does not tell. */
export interface TableFacts {
  /** The file has an fvar table. */
  variable: boolean;
  /** The wght axis range, from a TrueType or OpenType fvar table. */
  weightRange?: FontWeightRange;
  /** usWeightClass from OS/2. */
  weight?: number;
  italic?: boolean;
}

/** Bytes read from one table, at most. OS/2 needs 64, fvar about 100. */
const TABLE_READ_MAX = 1024;

/**
 * Read the facts of a face. `read` returns bytes of the file. Only OS/2
 * and fvar of a TrueType or OpenType file are read, each at most 1 KB.
 */
export async function readTableFacts(
  head: Uint8Array,
  format: UploadedFontFormat,
  fileSize: number,
  read: (offset: number, length: number) => Promise<Uint8Array>,
): Promise<TableFacts> {
  if (format === "woff2") return { variable: woff2Tags(head).includes("fvar") };
  const tables = sfntTables(head, fileSize);
  const table = (tag: string) => tables.find((entry) => entry.tag === tag);
  const facts: TableFacts = { variable: table("fvar") !== undefined };
  const os2 = table("OS/2");
  if (os2) {
    const parsed = readOs2(await read(os2.offset, Math.min(os2.length, TABLE_READ_MAX)));
    if (parsed) {
      facts.weight = parsed.weight;
      facts.italic = parsed.italic;
    }
  }
  const fvar = table("fvar");
  if (fvar) {
    const range = readFvarWeight(await read(fvar.offset, Math.min(fvar.length, TABLE_READ_MAX)));
    if (range) facts.weightRange = range;
  }
  return facts;
}

/** Weights named in file names, such as JetBrainsMono-SemiBoldItalic. */
const WEIGHT_WORDS: Readonly<Record<string, number>> = {
  thin: 100,
  hairline: 100,
  extralight: 200,
  ultralight: 200,
  light: 300,
  regular: 400,
  normal: 400,
  book: 400,
  roman: 400,
  medium: 500,
  semibold: 600,
  demibold: 600,
  bold: 700,
  extrabold: 800,
  ultrabold: 800,
  black: 900,
  heavy: 900,
};

const STYLE_WORD = new RegExp(
  `^(${Object.keys(WEIGHT_WORDS).join("|")})?(italic|oblique)?$|^(variable|vf)$`,
  "i",
);

/** Facts a file name gives: a family and maybe a weight and italic. */
export interface NameFacts {
  family: string;
  weight?: number;
  italic?: boolean;
}

/** A name that passes the family rule, from any text. Empty when nothing is left. */
function cleanName(text: string): string {
  const kept = text
    .replace(/[^\p{L}\p{N} ._+&-]/gu, " ")
    .replace(/\s+/g, " ")
    .replace(/^[^\p{L}\p{N}]+/u, "")
    .trim();
  return kept.slice(0, FONT_NAME_MAX_LENGTH).trim();
}

/**
 * A family name from a file name. The extension, variable font axes and
 * trailing style words such as Bold or Italic go, and those words give the
 * weight and style. Hyphens and underscores between words become spaces.
 */
export function nameFacts(fileName: string): NameFacts {
  const base = fileName
    .replace(/\.[^.]*$/, "")
    .replace(/\[.*$/, "")
    .replace(/[-_ ]?VariableFont.*$/i, "");
  const words = base.split(/[-_\s]+/).filter(Boolean);
  const facts: NameFacts = { family: "" };
  while (words.length > 1) {
    const match = STYLE_WORD.exec(words[words.length - 1]!);
    if (!match || match[0] === "") break;
    words.pop();
    if (match[1]) facts.weight ??= WEIGHT_WORDS[match[1].toLowerCase()];
    if (match[2]) facts.italic = true;
  }
  facts.family = cleanName(words.join(" "));
  return facts;
}

/**
 * The face a file registers. A variable font takes its wght range, or 100
 * to 900 when a WOFF2 hides it. A static font takes OS/2, then its file
 * name, then Regular.
 */
export function resolveFace(
  tables: TableFacts,
  name: NameFacts,
): Pick<UploadedFont, "weight" | "style"> {
  const single = (value: number) => ({ min: clampWeight(value), max: clampWeight(value) });
  const weight =
    tables.weightRange ??
    (tables.variable && tables.weight === undefined
      ? { min: 100, max: 900 }
      : single(tables.weight ?? name.weight ?? 400));
  const italic = tables.italic ?? name.italic ?? false;
  return { weight, style: italic ? "italic" : "normal" };
}

/** Same family, same style and weights that overlap. */
function sameFace(a: FaceKey, b: FaceKey): boolean {
  return (
    a.family.toLowerCase() === b.family.toLowerCase() &&
    a.style === b.style &&
    a.weight.min <= b.weight.max &&
    b.weight.min <= a.weight.max
  );
}

/** A family name by the rule of `parseFontFamily`, spaces normalized. */
export function checkFamilyName(text: string): FontCheck<string> {
  const family = text.trim().replace(/\s+/g, " ");
  if (family === "") return fail("Enter a name.");
  if (family.length > FONT_NAME_MAX_LENGTH) {
    return fail(`Use at most ${FONT_NAME_MAX_LENGTH} characters.`);
  }
  const parsed = parseFontFamily(`"${family}"`);
  if (!parsed.ok || parsed.value.families.length !== 1 || parsed.value.families[0] !== family) {
    return fail("Use letters, digits, spaces and . _ + & - only. Start with a letter or a digit.");
  }
  // A picker cannot write a list for a generic family such as monospace.
  if (fontStack(family, "code") === null) {
    return fail(`${family} is a generic family. Pick another name.`);
  }
  return { ok: true, value: family };
}

/**
 * A name for one upload: the family rule, not a bundled family, and no
 * other upload with the same family, style and weight. `face.id` leaves
 * the font itself out, for a rename.
 */
export function checkUploadName(
  text: string,
  face: Omit<FaceKey, "family">,
  others: readonly FaceKey[],
): FontCheck<string> {
  const name = checkFamilyName(text);
  if (!name.ok) return name;
  const family = name.value;
  if (fontByFamily(family) || family.toLowerCase() === SYMBOLS_FONT_FAMILY.toLowerCase()) {
    return fail(`${family} is a bundled font. Pick another name.`);
  }
  const clash = others.some(
    (other) =>
      (face.id === undefined || other.id !== face.id) && sameFace(other, { ...face, family }),
  );
  if (clash) return fail("Another font on this device has this name, style and weight.");
  return name;
}

const FALLBACK_NAME = "Uploaded font";

/**
 * The first free name for a new upload: the name from its file, else that
 * name with 2, 3 and on after it.
 */
export function defaultFamily(
  base: string,
  face: Omit<FaceKey, "family" | "id">,
  others: readonly FaceKey[],
): string {
  const start = checkFamilyName(base).ok ? base : FALLBACK_NAME;
  if (checkUploadName(start, face, others).ok) return start;
  // A device keeps 20 fonts, so one of the first 22 numbers is free.
  for (let number = 2; number < 100; number++) {
    const suffix = ` ${number}`;
    const name = `${start.slice(0, FONT_NAME_MAX_LENGTH - suffix.length).trim()}${suffix}`;
    if (checkUploadName(name, face, others).ok) return name;
  }
  return FALLBACK_NAME;
}

/** A file name to keep for the list. */
export function keptFileName(name: string): string {
  return name.slice(0, FILE_NAME_MAX);
}

const WEIGHT_NAMES: Readonly<Record<number, string>> = {
  100: "Thin",
  200: "Extra light",
  300: "Light",
  400: "Regular",
  500: "Medium",
  600: "Semibold",
  700: "Bold",
  800: "Extra bold",
  900: "Black",
};

/** The face in words, such as "Bold 700, italic" or "Weights 100 to 900". */
export function faceLabel(font: Pick<UploadedFont, "weight" | "style">): string {
  const { min, max } = font.weight;
  const weight =
    min === max ? `${WEIGHT_NAMES[min] ?? "Weight"} ${min}` : `Weights ${min} to ${max}`;
  return font.style === "italic" ? `${weight}, italic` : weight;
}

/** The weight descriptor of a FontFace: one weight, or a range. */
export function weightDescriptor(weight: FontWeightRange): string {
  return weight.min === weight.max ? String(weight.min) : `${weight.min} ${weight.max}`;
}
