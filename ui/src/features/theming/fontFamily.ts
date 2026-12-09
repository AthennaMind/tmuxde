/**
 * Font family lists from themes.
 *
 * A theme names fonts as CSS does, `"Cascadia Code", monospace`. The text is
 * split into family names and each name is checked on its own. Our output
 * quotes every name and keeps generic families bare, so no user text reaches
 * CSS as written. `url(`, `local(`, `;`, braces, backslashes, comments and
 * anything else that is not a family name are rejected. Only fonts the
 * browser has, installed or bundled, can load.
 */

/** Generic families. They stay unquoted, since quoting turns them into names. */
const GENERIC_FAMILIES = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-serif",
  "ui-sans-serif",
  "ui-monospace",
  "ui-rounded",
  "math",
  "emoji",
  "fangsong",
]);

/** Most families in one list. */
export const FONT_FAMILIES_MAX = 12;
/** Longest family name. */
export const FONT_NAME_MAX_LENGTH = 64;

/** Letters, digits and the few marks real family names use. */
const NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._+&-]*$/u;
/** One unquoted word, as CSS reads an identifier. */
const WORD = /^-?[\p{L}_][\p{L}\p{N}_-]*$/u;

export interface FontFamilyList {
  /** Family names in order, generic families included. */
  families: string[];
  /** Our CSS text for `font-family`. */
  css: string;
}

export type FontFamilyResult = { ok: true; value: FontFamilyList } | { ok: false; reason: string };

function fail(reason: string): FontFamilyResult {
  return { ok: false, reason };
}

/** Split on commas outside quotes. Null when a quote is not closed. */
function splitList(text: string): string[] | null {
  const parts: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (const char of text) {
    if (quote) {
      current += char;
      if (char === quote) quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
      current += char;
    } else if (char === ",") {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  if (quote) return null;
  parts.push(current);
  return parts;
}

/** One family: a quoted name, a generic family, or unquoted words. */
function readFamily(raw: string): { name: string; generic: boolean } | string {
  const part = raw.trim();
  if (part === "") return "Empty family name";
  const first = part[0]!;
  if (first === '"' || first === "'") {
    if (part.length < 2 || part[part.length - 1] !== first) return `Bad quotes in ${part}`;
    const name = part.slice(1, -1).trim();
    if (!NAME.test(name)) return `Not a font family name: ${part}`;
    return { name, generic: false };
  }
  const lower = part.toLowerCase();
  if (GENERIC_FAMILIES.has(lower)) return { name: lower, generic: true };
  const words = part.split(/\s+/);
  if (!words.every((word) => WORD.test(word))) return `Not a font family name: ${part}`;
  return { name: words.join(" "), generic: false };
}

/**
 * Read a CSS font family list. Every family must be a quoted name, a
 * generic family or plain words. The result quotes every name.
 */
export function parseFontFamily(text: unknown): FontFamilyResult {
  if (typeof text !== "string") return fail("Font must be text");
  if (text.length > 256) return fail("Font list is too long");
  if (/url\(|local\(|[;{}<>\\()@]|\/\*/i.test(text)) {
    return fail("Font list may name fonts only, not url(), local() or CSS");
  }
  const parts = splitList(text);
  if (!parts) return fail("A quote is not closed");
  if (parts.length > FONT_FAMILIES_MAX) return fail(`At most ${FONT_FAMILIES_MAX} fonts`);
  const families: string[] = [];
  const css: string[] = [];
  for (const raw of parts) {
    const family = readFamily(raw);
    if (typeof family === "string") return fail(family);
    if (family.name.length > FONT_NAME_MAX_LENGTH) return fail("Font name is too long");
    families.push(family.name);
    css.push(family.generic ? family.name : `"${family.name}"`);
  }
  return { ok: true, value: { families, css: css.join(", ") } };
}
