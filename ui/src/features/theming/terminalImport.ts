import {
  THEME_NAME_MAX_LENGTH,
  THEME_STRING_MAX_BYTES,
  THEME_TERMINAL_KEYS,
  isSafeThemeText,
  utf8Length,
  type ThemeEntry,
  type ThemeScheme,
  type ThemeSeeds,
  type ThemeTerminal,
  type ThemeTerminalKey,
} from "@/protocol";
import { contrastRatio, parseColor, toHex, type Oklch } from "@/shared/color";
import { DEFAULT_THEME_IDS } from "./builtinThemes";
import type { ThemeLibrary } from "./compileTheme";
import { takenThemeIds, themeIdFromName, uniqueThemeName, type ThemeDraft } from "./themeDraft";

/**
 * Terminal palettes from other apps: a Windows Terminal scheme, an iTerm2
 * `.itermcolors` file and a base16 YAML file.
 *
 * Every color goes through `parseColor` and comes out as our own
 * `#rrggbb`. Names are cleaned to what `themes.json` allows. Nothing read
 * from the file reaches a theme as it was written. Input over 256 KB is
 * refused before it is parsed, and a shape this cannot read is refused with
 * a message that says what it takes.
 */

/** Largest input read, in UTF-8 bytes. A color scheme is a few KB. */
export const TERMINAL_IMPORT_MAX_BYTES = 256 * 1024;

export type TerminalImportFormat = "windowsTerminal" | "iterm" | "base16";

/** A value left out of a palette. Same shape as the kit IssueList items. */
export interface TerminalImportIssue {
  severity: "warning";
  message: string;
  /** The key in the source file, such as `brightRed` or `Ansi 9 Color`. */
  path?: string;
}

export interface ImportedPalette {
  /** Suggested theme name, safe for `themes.json`. */
  name: string;
  /** Guessed from the background: dark when white text reads better on it than black. */
  scheme: ThemeScheme;
  /** Colors as `#rrggbb` in the order of `THEME_TERMINAL_KEYS`. Keys the source lacks stay out. */
  terminal: ThemeTerminal;
  /** Values the source had that could not be used. */
  warnings: TerminalImportIssue[];
}

export type TerminalImport =
  | {
      ok: true;
      format: TerminalImportFormat;
      /** One palette, or several for a settings file or a file with light and dark colors. */
      palettes: ImportedPalette[];
      /** Parts of the file left out as a whole, such as a scheme with no background. */
      issues: TerminalImportIssue[];
    }
  | { ok: false; error: string };

const MAX_KB = Math.round(TERMINAL_IMPORT_MAX_BYTES / 1024);
const TOO_LARGE = `Larger than ${MAX_KB} KB. A color scheme is much smaller.`;
const EMPTY = "Nothing to read. Choose a file or paste its text.";
const UNKNOWN =
  "Not a color scheme this can read. Use a Windows Terminal scheme, an iTerm2 .itermcolors file or a base16 YAML file.";
const NO_WT_SCHEME =
  "No Windows Terminal color scheme in this JSON. A scheme has a background, a foreground and colors such as red and brightBlue.";
const OWN_THEME = "This is a TmuxDE theme file. Use Import theme under Theme files.";
const NO_ITERM_COLORS =
  "No terminal colors in this plist. An .itermcolors file has Background, Foreground and Ansi 0 to 15 colors.";
const BAD_XML = "Not a valid .itermcolors file. Its XML does not parse.";
const NOT_A_COLOR = "Not a color. It is left out.";

/** Name of a palette whose source gives none. */
export const IMPORTED_NAME = "Imported colors";

const ANSI_KEYS: readonly ThemeTerminalKey[] = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// Colors and names.

const WHITE: Oklch = { l: 1, c: 0, h: 0, alpha: 1 };
const BLACK: Oklch = { l: 0, c: 0, h: 0, alpha: 1 };

/** Our `#rrggbb` for a color text, or null when it does not parse. Alpha is dropped. */
function readColor(text: unknown): string | null {
  const color = parseColor(text);
  return color ? toHex({ ...color, alpha: 1 }) : null;
}

/** Dark when white text has more contrast on the background than black text. */
export function guessScheme(background: Oklch): ThemeScheme {
  return contrastRatio(background, WHITE) >= contrastRatio(background, BLACK) ? "dark" : "light";
}

/**
 * A theme name from text in a file: control characters and the characters
 * `themes.json` refuses become spaces, runs of space collapse, and the name
 * is cut to 64 characters and 128 bytes without splitting a character.
 * Empty text gives `fallback`.
 */
export function importedName(raw: unknown, fallback = IMPORTED_NAME): string {
  if (typeof raw !== "string") return fallback;
  const text = raw
    .normalize("NFC")
    // oxlint-disable-next-line no-control-regex -- control characters are what this removes.
    .replace(/[\u0000-\u001f\u007f-\u009f;{}<>\\]/g, " ")
    .replace(/url\(/gi, "url ")
    .replace(/\s+/g, " ")
    .trim();
  let name = "";
  for (const character of text) {
    const next = name + character;
    if (next.length > THEME_NAME_MAX_LENGTH || utf8Length(next) > THEME_STRING_MAX_BYTES) break;
    name = next;
  }
  name = name.trimEnd();
  return name && isSafeThemeText(name) ? name : fallback;
}

/** A file name without its folder and its extension, as a name. */
function nameFromFile(fileName: string | undefined): string | undefined {
  if (!fileName) return undefined;
  const base = fileName.split(/[\\/]/).pop() ?? "";
  return base.replace(/\.(itermcolors|plist|xml|json|jsonc|ya?ml|txt)$/i, "");
}

/**
 * A palette from `[key, value, source key]` entries. The first usable
 * value of a key wins. A value that is not a color is left out, with one
 * warning for its source key. A palette needs a background and a
 * foreground, else the result is the reason it has none.
 */
function makePalette(
  name: string,
  entries: readonly (readonly [ThemeTerminalKey, unknown, string])[],
): ImportedPalette | string {
  const colors: Partial<Record<ThemeTerminalKey, string>> = {};
  const warnings: TerminalImportIssue[] = [];
  const warned = new Set<string>();
  for (const [key, raw, source] of entries) {
    if (colors[key] !== undefined || raw === undefined) continue;
    const hex = readColor(raw);
    if (hex !== null) {
      colors[key] = hex;
    } else if (!warned.has(source)) {
      warned.add(source);
      warnings.push({ severity: "warning", path: source, message: NOT_A_COLOR });
    }
  }
  if (colors.background === undefined) return `${name} has no usable background color.`;
  if (colors.foreground === undefined) return `${name} has no usable foreground color.`;
  const terminal: ThemeTerminal = {};
  for (const key of THEME_TERMINAL_KEYS) {
    if (colors[key] !== undefined) terminal[key] = colors[key];
  }
  return {
    name,
    scheme: guessScheme(parseColor(colors.background)!),
    terminal,
    warnings,
  };
}

/** The result for palettes and the reasons others were left out. */
function collect(
  format: TerminalImportFormat,
  results: readonly (ImportedPalette | string)[],
  none: string,
): TerminalImport {
  const palettes = results.filter(
    (result): result is ImportedPalette => typeof result !== "string",
  );
  const skipped = results.filter((result): result is string => typeof result === "string");
  if (palettes.length === 0) return { ok: false, error: skipped[0] ?? none };
  return {
    ok: true,
    format,
    palettes,
    issues: skipped.map((message) => ({
      severity: "warning",
      message: `${message} It is left out.`,
    })),
  };
}

// Windows Terminal.

/** Windows Terminal scheme keys and ours. It names magenta purple. */
const WT_KEYS: readonly (readonly [string, ThemeTerminalKey])[] = [
  ["background", "background"],
  ["foreground", "foreground"],
  ["cursorColor", "cursor"],
  ["selectionBackground", "selectionBackground"],
  ["black", "black"],
  ["red", "red"],
  ["green", "green"],
  ["yellow", "yellow"],
  ["blue", "blue"],
  ["purple", "magenta"],
  ["magenta", "magenta"],
  ["cyan", "cyan"],
  ["white", "white"],
  ["brightBlack", "brightBlack"],
  ["brightRed", "brightRed"],
  ["brightGreen", "brightGreen"],
  ["brightYellow", "brightYellow"],
  ["brightBlue", "brightBlue"],
  ["brightPurple", "brightMagenta"],
  ["brightMagenta", "brightMagenta"],
  ["brightCyan", "brightCyan"],
  ["brightWhite", "brightWhite"],
];

const WT_COLOR_NAMES = new Set(WT_KEYS.map(([source]) => source));

/** True for an object with a background or a foreground and at least one other scheme color. */
function looksLikeWtScheme(value: Record<string, unknown>): boolean {
  if (!Object.hasOwn(value, "background") && !Object.hasOwn(value, "foreground")) return false;
  let count = 0;
  for (const key of Object.keys(value)) if (WT_COLOR_NAMES.has(key)) count += 1;
  return count >= 2;
}

/** The items of a list that look like Windows Terminal schemes. */
function wtSchemes(list: readonly unknown[]): Record<string, unknown>[] {
  return list.filter(
    (item): item is Record<string, unknown> => isRecord(item) && looksLikeWtScheme(item),
  );
}

function wtPalette(scheme: Record<string, unknown>, fallback: string): ImportedPalette | string {
  const name = importedName(scheme.name, fallback);
  return makePalette(
    name,
    WT_KEYS.map(
      ([source, key]) =>
        [key, Object.hasOwn(scheme, source) ? scheme[source] : undefined, source] as const,
    ),
  );
}

/**
 * Comments and trailing commas out of JSON text, as Windows Terminal allows
 * them in its settings file. Text inside strings stays as it is.
 */
export function stripJsonComments(text: string): string {
  const parts: string[] = [];
  let start = 0;
  let index = 0;
  let inString = false;
  while (index < text.length) {
    const character = text[index]!;
    if (inString) {
      if (character === "\\") index += 2;
      else {
        if (character === '"') inString = false;
        index += 1;
      }
      continue;
    }
    if (character === '"') {
      inString = true;
      index += 1;
      continue;
    }
    if (character === "/" && (text[index + 1] === "/" || text[index + 1] === "*")) {
      parts.push(text.slice(start, index), " ");
      if (text[index + 1] === "/") {
        const end = text.indexOf("\n", index);
        index = end < 0 ? text.length : end;
      } else {
        const end = text.indexOf("*/", index + 2);
        index = end < 0 ? text.length : end + 2;
      }
      start = index;
      continue;
    }
    // A comment between the comma and the bracket goes later in this pass,
    // so the look ahead skips comments too.
    if (character === "," && followedByClose(text, index + 1)) {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
    index += 1;
  }
  parts.push(text.slice(start));
  return parts.join("");
}

/** Index of the first character from `index` on that is not space or part of a comment. */
function leadingCommentsEnd(text: string, index = 0): number {
  let at = index;
  while (at < text.length) {
    if (/\s/.test(text[at]!)) {
      at += 1;
    } else if (text.startsWith("//", at)) {
      const end = text.indexOf("\n", at);
      at = end < 0 ? text.length : end;
    } else if (text.startsWith("/*", at)) {
      const end = text.indexOf("*/", at + 2);
      at = end < 0 ? text.length : end + 2;
    } else {
      break;
    }
  }
  return at;
}

/** True when only comments and space stand between `index` and a closing bracket. */
function followedByClose(text: string, index: number): boolean {
  const at = leadingCommentsEnd(text, index);
  return text[at] === "}" || text[at] === "]";
}

function readJson(text: string, fileName: string | undefined): TerminalImport {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    try {
      data = JSON.parse(stripJsonComments(text));
    } catch {
      const reason = error instanceof Error ? error.message : "parse error";
      return { ok: false, error: `Not valid JSON: ${reason}` };
    }
  }
  const fallback = nameFromFile(fileName) ?? IMPORTED_NAME;
  if (Array.isArray(data)) {
    const schemes = wtSchemes(data);
    if (schemes.length === 0) return { ok: false, error: NO_WT_SCHEME };
    return collect(
      "windowsTerminal",
      schemes.map((scheme, index) => wtPalette(scheme, `${fallback} ${index + 1}`)),
      NO_WT_SCHEME,
    );
  }
  if (!isRecord(data)) return { ok: false, error: NO_WT_SCHEME };
  if (looksLikeWtScheme(data)) return collect("windowsTerminal", [wtPalette(data, fallback)], "");
  if (Array.isArray(data.schemes)) {
    const schemes = wtSchemes(data.schemes);
    const none = "This settings file has no color schemes in its schemes list.";
    if (schemes.length === 0) return { ok: false, error: none };
    return collect(
      "windowsTerminal",
      schemes.map((scheme, index) => wtPalette(scheme, `Scheme ${index + 1}`)),
      none,
    );
  }
  const ownTheme =
    Object.hasOwn(data, "themes") ||
    Object.hasOwn(data, "devices") ||
    (Object.hasOwn(data, "id") && Object.hasOwn(data, "scheme"));
  return { ok: false, error: ownTheme ? OWN_THEME : NO_WT_SCHEME };
}

// iTerm2.

/** The part of a DOM element the plist reader uses. A DOM Element fits it. */
export interface XmlElementLike {
  readonly tagName: string;
  readonly children: ArrayLike<XmlElementLike>;
  readonly textContent: string | null;
}

/** Reads XML text into its root element, or null when it does not parse. */
export type XmlParser = (text: string) => XmlElementLike | null;

/**
 * The browser's XML parser. It loads no external DTD or entity, so a file
 * cannot make it fetch anything. Null where there is no DOMParser.
 */
export function domXmlParser(text: string): XmlElementLike | null {
  if (typeof DOMParser === "undefined") return null;
  const parsed = new DOMParser().parseFromString(text, "application/xml");
  if (parsed.getElementsByTagName("parsererror").length > 0) return null;
  return parsed.documentElement;
}

/** iTerm2 keys and ours. Ansi 0 to 15 follow. */
const ITERM_KEYS: readonly (readonly [string, ThemeTerminalKey])[] = [
  ["Background Color", "background"],
  ["Foreground Color", "foreground"],
  ["Cursor Color", "cursor"],
  ["Cursor Text Color", "cursorAccent"],
  ["Selection Color", "selectionBackground"],
  ["Selected Text Color", "selectionForeground"],
  ...ANSI_KEYS.map((key, index) => [`Ansi ${index} Color`, key] as const),
];

/**
 * iTerm2 can keep separate colors for light and dark mode, with these
 * suffixes on every key. Plain keys come first.
 */
const ITERM_VARIANTS: readonly (readonly [string, string])[] = [
  ["", ""],
  [" (Dark)", " Dark"],
  [" (Light)", " Light"],
];

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

/** Slack for components a little past 0 or 1 from float rounding. */
const COMPONENT_SLACK = 0.001;

/** Keys and values of a plist `dict`. A key without a value is skipped. */
function dictEntries(dict: XmlElementLike): Map<string, XmlElementLike> {
  const entries = new Map<string, XmlElementLike>();
  const children = Array.from(dict.children);
  for (let index = 0; index + 1 < children.length; index += 1) {
    const key = children[index]!;
    const value = children[index + 1]!;
    if (key.tagName !== "key" || value.tagName === "key") continue;
    entries.set((key.textContent ?? "").trim(), value);
    index += 1;
  }
  return entries;
}

/** One component, 0 to 1, as a byte. Null when it is missing or out of range. */
function component(entries: Map<string, XmlElementLike>, name: string): number | null {
  const node = entries.get(`${name} Component`);
  if (!node || (node.tagName !== "real" && node.tagName !== "integer")) return null;
  const text = (node.textContent ?? "").trim();
  if (!NUMBER.test(text)) return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value < -COMPONENT_SLACK || value > 1 + COMPONENT_SLACK) {
    return null;
  }
  return Math.round(Math.min(1, Math.max(0, value)) * 255);
}

/**
 * A color `dict` as hex text, for `makePalette` to parse. Color space keys
 * and alpha are ignored. Null for a value that is not a color.
 */
function plistColor(value: XmlElementLike): string | null {
  if (value.tagName !== "dict") return null;
  const entries = dictEntries(value);
  const channels = ["Red", "Green", "Blue"].map((name) => component(entries, name));
  if (channels.some((channel) => channel === null)) return null;
  return `#${channels.map((channel) => channel!.toString(16).padStart(2, "0")).join("")}`;
}

function readPlist(
  text: string,
  fileName: string | undefined,
  parseXml: XmlParser,
): TerminalImport {
  const root = parseXml(text);
  if (!root) return { ok: false, error: BAD_XML };
  const dict = Array.from(root.children)[0];
  if (root.tagName !== "plist" || !dict || dict.tagName !== "dict") {
    return { ok: false, error: NO_ITERM_COLORS };
  }
  const top = dictEntries(dict);
  const base = importedName(nameFromFile(fileName));
  const results = ITERM_VARIANTS.filter(([suffix]) => top.has(`Background Color${suffix}`)).map(
    ([suffix, label]) =>
      makePalette(
        importedName(`${base}${label}`),
        ITERM_KEYS.map(([source, key]) => {
          const node = top.get(`${source}${suffix}`);
          return [key, node === undefined ? undefined : plistColor(node), `${source}${suffix}`];
        }),
      ),
  );
  return collect("iterm", results, NO_ITERM_COLORS);
}

// base16.

/** The usual base16 terminal mapping, as base16-shell sets it. */
const BASE16_KEYS: readonly (readonly [ThemeTerminalKey, string])[] = [
  ["background", "base00"],
  ["foreground", "base05"],
  ["cursor", "base05"],
  ["cursorAccent", "base00"],
  ["selectionBackground", "base02"],
  ["selectionForeground", "base05"],
  ["black", "base00"],
  ["red", "base08"],
  ["green", "base0B"],
  ["yellow", "base0A"],
  ["blue", "base0D"],
  ["magenta", "base0E"],
  ["cyan", "base0C"],
  ["white", "base05"],
  ["brightBlack", "base03"],
  ["brightRed", "base08"],
  ["brightGreen", "base0B"],
  ["brightYellow", "base0A"],
  ["brightBlue", "base0D"],
  ["brightMagenta", "base0E"],
  ["brightCyan", "base0C"],
  ["brightWhite", "base07"],
];

const BASE16_NEEDED = [...new Set(BASE16_KEYS.map(([, source]) => source))].sort();

const YAML_LINE = /^\s*([A-Za-z][A-Za-z0-9_]*)\s*:\s*(.*)$/;
const BASE16_KEY = /^base0[0-9a-f]$/i;
const BASE16_HEX = /^#?([0-9a-f]{6})$/i;

/** A YAML scalar of the simple kind: quoted text, or plain text before a comment. */
function yamlScalar(raw: string): string {
  const text = raw.trim();
  const quote = text[0];
  if (quote === '"' || quote === "'") {
    const end = text.indexOf(quote, 1);
    return end < 0 ? text.slice(1) : text.slice(1, end);
  }
  return text.replace(/\s+#.*$/, "").trim();
}

/** The canonical spelling of a base16 key: `base0B`, not `base0b`. */
function base16Key(key: string): string {
  return `base0${key.slice(5).toUpperCase()}`;
}

/**
 * A base16 scheme: `baseXX: "rrggbb"` lines, at the top level or under
 * `palette:`, and a `scheme:` or `name:` line. Other YAML is skipped.
 * Null when the text has no base16 key at all.
 */
function readBase16(text: string, fileName: string | undefined): TerminalImport | null {
  const values = new Map<string, string | null>();
  let name: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    const match = YAML_LINE.exec(line);
    if (!match) continue;
    const key = match[1]!;
    const value = yamlScalar(match[2]!);
    if (BASE16_KEY.test(key)) {
      const canonical = base16Key(key);
      if (values.has(canonical)) continue;
      const hex = BASE16_HEX.exec(value);
      values.set(canonical, hex ? `#${hex[1]!}` : null);
    } else if ((key === "scheme" || key === "name") && name === undefined && value !== "") {
      name = value;
    }
  }
  if (values.size === 0) return null;
  const missing = BASE16_NEEDED.filter((key) => !values.has(key));
  if (missing.length > 0) {
    return {
      ok: false,
      error: `This base16 scheme lacks ${missing.join(", ")}.`,
    };
  }
  const paletteName = importedName(name, importedName(nameFromFile(fileName)));
  const result = makePalette(
    paletteName,
    // A value that is not hex comes through as `false`, which no parse
    // takes, so it is reported and left out.
    BASE16_KEYS.map(([key, source]) => [key, values.get(source) ?? false, source] as const),
  );
  return collect("base16", [result], "");
}

// Entry points.

/**
 * Read a terminal color scheme from text. `fileName` suggests a name when
 * the file has none. `parseXml` reads `.itermcolors` files; tests pass
 * their own, since Node has no DOMParser.
 */
export function readTerminalColors(
  input: string,
  fileName?: string,
  parseXml: XmlParser = domXmlParser,
): TerminalImport {
  if (input.length > TERMINAL_IMPORT_MAX_BYTES || utf8Length(input) > TERMINAL_IMPORT_MAX_BYTES) {
    return { ok: false, error: TOO_LARGE };
  }
  const text = input.replace(/^\uFEFF/, "").trim();
  if (text === "") return { ok: false, error: EMPTY };
  if (text.startsWith("<")) return readPlist(text, fileName, parseXml);
  // Windows Terminal starts its settings file with a comment.
  const first = text[leadingCommentsEnd(text)];
  if (first === "{" || first === "[") return readJson(text, fileName);
  return readBase16(text, fileName) ?? { ok: false, error: UNKNOWN };
}

/** The text of a picked file, or why it is not read. Size is checked before reading. */
export async function readTerminalColorsFile(
  file: Pick<File, "size" | "text">,
): Promise<{ text: string } | { error: string }> {
  if (file.size > TERMINAL_IMPORT_MAX_BYTES) return { error: TOO_LARGE };
  try {
    return { text: await file.text() };
  } catch {
    return { error: "Couldn't read the file. Try again or paste its text." };
  }
}

/** "Paper. Light colors, 2 of 22 set." and where the rest come from. */
export function paletteSummary(palette: ImportedPalette): string {
  const count = Object.keys(palette.terminal).length;
  const total = THEME_TERMINAL_KEYS.length;
  const scheme = palette.scheme === "dark" ? "Dark" : "Light";
  const rest = count < total ? " The rest come from the theme." : "";
  return `${palette.name}. ${scheme} colors, ${count} of ${total} set.${rest}`;
}

// Themes from palettes.

/** Normal and bright colors with a hue, for the accent. */
const CHROMATIC_KEYS: readonly ThemeTerminalKey[] = ANSI_KEYS.filter(
  (key) => !/^(bright)?(black|white)$/i.test(key),
);

/** Below this OKLCH chroma a color reads as gray, too dull for an accent. */
const MIN_ACCENT_CHROMA = 0.06;

/**
 * The palette's accent: bright blue when it has a clear hue, else the most
 * saturated ANSI color. Undefined for a palette of grays.
 */
export function pickAccent(terminal: ThemeTerminal): string | undefined {
  const chroma = (key: ThemeTerminalKey) => parseColor(terminal[key])?.c ?? 0;
  if (terminal.brightBlue && chroma("brightBlue") >= MIN_ACCENT_CHROMA) return terminal.brightBlue;
  let best: string | undefined;
  let bestChroma = 0;
  for (const key of CHROMATIC_KEYS) {
    const value = chroma(key);
    if (value >= MIN_ACCENT_CHROMA && value > bestChroma) {
      best = terminal[key];
      bestChroma = value;
    }
  }
  return best;
}

/** Seeds that tint the app like the palette: its background, foreground and accent. */
export function paletteSeeds(terminal: ThemeTerminal): ThemeSeeds {
  const seeds: ThemeSeeds = {};
  if (terminal.background) seeds.background = terminal.background;
  if (terminal.foreground) seeds.foreground = terminal.foreground;
  const accent = pickAccent(terminal);
  if (accent) seeds.accent = accent;
  return seeds;
}

export interface ImportThemeOptions {
  /** Also set seeds from the palette, so the app takes on its colors. */
  tint: boolean;
  /** Saved user themes, for a free id. */
  themes: readonly ThemeEntry[];
  /** Built in and saved themes, for a free name. */
  library: ThemeLibrary;
}

/**
 * A new unsaved theme from a palette. It extends the tmuxde theme of the
 * palette's scheme and carries the palette as its terminal block. With
 * `tint` it also sets seeds. The draft opens as a change from a plain copy
 * of the tmuxde theme, so the editor keeps it for a reload and asks before
 * it is dropped.
 */
export function terminalImportDraft(
  palette: ImportedPalette,
  options: ImportThemeOptions,
): ThemeDraft {
  const names = new Set(options.library.themes.map((theme) => theme.name));
  const name = uniqueThemeName(palette.name, names);
  const id = themeIdFromName(name, takenThemeIds(options.themes));
  const origin: ThemeEntry = {
    id,
    name,
    scheme: palette.scheme,
    extends: DEFAULT_THEME_IDS[palette.scheme],
  };
  const theme: ThemeEntry = { ...origin };
  if (options.tint) {
    const seeds = paletteSeeds(palette.terminal);
    if (Object.keys(seeds).length > 0) theme.seeds = seeds;
  }
  theme.terminal = { ...palette.terminal };
  return { theme, savedId: null, origin };
}
