import {
  THEME_ID_PATTERN,
  THEME_NAME_MAX_LENGTH,
  THEME_PALETTE_KEY_PATTERN,
  THEME_TERMINAL_KEYS,
  type ThemeEntry,
  type ThemeMonacoRule,
  type ThemeScheme,
  type ThemeShadowLayer,
} from "@/protocol";
import { DEFAULT_TERMINAL_THEME, terminalThemes } from "@/features/terminal/terminalThemes";
import { BUILTIN_THEMES, isBuiltinThemeId } from "./builtinThemes";
import type { ThemeLibrary } from "./compileTheme";
import { shownThemeId } from "./themeChoices";
import { THEME_TOKENS } from "./tokenRegistry";
import { FONT_SURFACES, FONT_SURFACE_FIELDS } from "./typography";

/**
 * The theme editor's draft, without React.
 *
 * A draft is a theme as the user edits it. Its text fields hold what was
 * typed, and an empty string means unset. `cleanTheme` turns it into the
 * entry that is previewed, saved and shown as JSON.
 *
 * One draft at a time survives a reload, in localStorage key
 * `tmuxde-theme-draft`, until it is saved or discarded. The editor offers
 * to restore a draft another page left. A draft this page wrote comes back
 * without asking when the same theme opens again.
 */

/** localStorage key of the unsaved draft. */
export const THEME_DRAFT_KEY = "tmuxde-theme-draft";

const DRAFT_VERSION = 1;

/** Longest theme id the id pattern allows. */
const ID_MAX_LENGTH = 48;

/**
 * A rename or a delete of one of a theme's own palette keys. Saved themes
 * based on that theme follow it when it is saved, in the same write.
 */
export type PaletteKeyEdit =
  | { kind: "rename"; from: string; to: string }
  /**
   * `to` points the uses at another key. `color` writes the color they
   * showed, as hex. With neither, the uses stay and inherit.
   */
  | { kind: "remove"; key: string; to?: string; color?: string };

/** Most palette key edits a draft keeps, as many as undo steps. */
export const PALETTE_EDITS_MAX = 100;

export interface ThemeDraft {
  /** The theme as edited. Empty strings mean unset. */
  theme: ThemeEntry;
  /** Id of the saved user theme this edits. Null for a theme not saved yet. */
  savedId: string | null;
  /** The theme as it opened. Changes are measured against it until it is saved. */
  origin: ThemeEntry;
  /**
   * Renames and deletes of the saved theme's palette keys since it opened,
   * oldest first. Saved themes based on it follow them on save.
   */
  paletteEdits?: readonly PaletteKeyEdit[];
}

export interface StoredDraft {
  draft: ThemeDraft;
  /** When it was written, as `Date.toISOString` gives it. */
  updatedAt: string;
  /** The page that wrote it. */
  page: string;
}

/** This page. A draft it wrote opens again without asking. */
const PAGE: string =
  typeof globalThis.crypto?.randomUUID === "function"
    ? globalThis.crypto.randomUUID()
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// Ids, names and copies.

/**
 * Ids a new theme may not take: built in and saved themes, and the names
 * of terminal palettes, since `terminal.theme` reads those as palettes.
 */
export function takenThemeIds(themes: readonly ThemeEntry[]): Set<string> {
  return new Set([
    ...BUILTIN_THEMES.map((theme) => theme.id),
    ...themes.map((theme) => theme.id),
    ...Object.keys(terminalThemes),
    DEFAULT_TERMINAL_THEME,
  ]);
}

/**
 * A theme id from a name: letters and digits in camel case, such as
 * `nordCustom` for "Nord custom". A number is added while the id is taken.
 */
export function themeIdFromName(name: string, taken: ReadonlySet<string>): string {
  const words = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  let base = words
    .map((word, index) =>
      index === 0 ? word.toLowerCase() : word[0]!.toUpperCase() + word.slice(1),
    )
    .join("");
  if (!/^[a-z]/.test(base)) base = `theme${base ? base[0]!.toUpperCase() + base.slice(1) : ""}`;
  base = base.slice(0, ID_MAX_LENGTH);
  if (!taken.has(base)) return base;
  for (let count = 2; ; count += 1) {
    const suffix = String(count);
    const id = `${base.slice(0, ID_MAX_LENGTH - suffix.length)}${suffix}`;
    if (!taken.has(id)) return id;
  }
}

/** The name, or the name with a number when another theme has it. At most 64 characters. */
export function uniqueThemeName(name: string, taken: ReadonlySet<string>): string {
  const base = name.trim().slice(0, THEME_NAME_MAX_LENGTH);
  if (!taken.has(base)) return base;
  for (let count = 2; ; count += 1) {
    const suffix = ` ${count}`;
    const next = `${base.slice(0, THEME_NAME_MAX_LENGTH - suffix.length).trimEnd()}${suffix}`;
    if (!taken.has(next)) return next;
  }
}

function themeNames(library: ThemeLibrary): Set<string> {
  return new Set(library.themes.map((theme) => theme.name));
}

/**
 * A new theme that extends `source`: "Nord custom" with id `nordCustom`,
 * in the same scheme and with nothing of its own yet.
 */
export function customizeTheme(
  source: ThemeEntry,
  library: ThemeLibrary,
  themes: readonly ThemeEntry[],
): ThemeEntry {
  const name = uniqueThemeName(`${source.name} custom`, themeNames(library));
  return {
    id: themeIdFromName(name, takenThemeIds(themes)),
    name,
    scheme: source.scheme,
    extends: source.id,
  };
}

/**
 * A copy of `source` under a new id and the name "<name> copy". `taken`
 * adds ids beyond the saved themes, such as the draft's own. The copy
 * drops `pair`, since the other theme still pairs with the source.
 */
export function duplicateTheme(
  source: ThemeEntry,
  library: ThemeLibrary,
  themes: readonly ThemeEntry[],
  taken: readonly string[] = [],
): ThemeEntry {
  const name = uniqueThemeName(`${source.name} copy`, themeNames(library));
  const ids = takenThemeIds(themes);
  for (const id of taken) ids.add(id);
  const { pair: _pair, ...copy } = structuredClone(cleanTheme(source));
  return { ...copy, id: themeIdFromName(name, ids), name };
}

/**
 * The draft the editor opens. `requested` is a theme id, or null for the
 * theme of `scheme` that `selected` picks. A built in theme opens as a new
 * copy that extends it. A user theme opens as itself. An unknown id opens
 * the theme the scheme shows.
 */
export function openDraft(
  library: ThemeLibrary,
  themes: readonly ThemeEntry[],
  requested: string | null,
  scheme: ThemeScheme,
  selected: string,
): ThemeDraft {
  const fallback = library.get(shownThemeId(library, scheme, selected)) ?? BUILTIN_THEMES[0]!;
  const entry = (requested === null ? undefined : library.get(requested)) ?? fallback;
  if (isBuiltinThemeId(entry.id)) {
    const copy = customizeTheme(entry, library, themes);
    return { theme: copy, savedId: null, origin: copy };
  }
  const theme = cleanTheme(entry);
  return { theme, savedId: entry.id, origin: theme };
}

/**
 * Rename the draft. A theme not saved yet takes an id from its new name.
 * A saved theme keeps its id, since devices refer to it.
 */
export function renameDraft(
  draft: ThemeDraft,
  name: string,
  themes: readonly ThemeEntry[],
): ThemeDraft {
  if (draft.savedId !== null || name.trim() === "") {
    return { ...draft, theme: { ...draft.theme, name } };
  }
  const id = themeIdFromName(name, takenThemeIds(themes));
  return { ...draft, theme: { ...draft.theme, id, name } };
}

// Clean entries.

const SEED_KEYS = ["background", "foreground", "accent"] as const;
const TOKEN_ORDER = new Map(THEME_TOKENS.map((token, index) => [token.key, index]));

/** Text values without the blank ones, trimmed. Keys in `order` first. */
function textRecord(
  value: Readonly<Record<string, unknown>> | undefined,
  order?: (a: string, b: string) => number,
): Record<string, string> | undefined {
  if (!value) return undefined;
  const entries = Object.entries(value).flatMap(([key, text]) =>
    typeof text === "string" && text.trim() !== "" ? [[key, text.trim()] as const] : [],
  );
  if (entries.length === 0) return undefined;
  if (order) entries.sort(([a], [b]) => order(a, b));
  return Object.fromEntries(entries);
}

/** Registry order, then unknown keys in their own order. */
function byTokenOrder(a: string, b: string): number {
  return (TOKEN_ORDER.get(a) ?? Infinity) - (TOKEN_ORDER.get(b) ?? Infinity) || 0;
}

function byListOrder(list: readonly string[]): (a: string, b: string) => number {
  const at = new Map(list.map((key, index) => [key, index]));
  return (a, b) => (at.get(a) ?? Infinity) - (at.get(b) ?? Infinity) || 0;
}

function cleanRule(rule: ThemeMonacoRule): ThemeMonacoRule {
  const out: ThemeMonacoRule = { token: rule.token.trim() };
  if (rule.foreground?.trim()) out.foreground = rule.foreground.trim();
  if (rule.background?.trim()) out.background = rule.background.trim();
  if (rule.fontStyle?.trim()) out.fontStyle = rule.fontStyle.trim();
  return out;
}

type Fonts = NonNullable<ThemeEntry["fonts"]>;
type AnyFont = Record<string, unknown>;

/**
 * One surface's font: the family trimmed, blank text dropped, features
 * trimmed, fields in schema order. Fields the surface does not take stay,
 * so the hub's rules can name them. Undefined when nothing is left.
 */
function cleanFont(font: AnyFont | undefined, fields: readonly string[]): AnyFont | undefined {
  if (!font) return undefined;
  const out: AnyFont = {};
  const keys = [...fields, ...Object.keys(font).filter((key) => !fields.includes(key))];
  for (const key of keys) {
    const value = font[key];
    if (value === undefined) continue;
    if (key === "family") {
      if (typeof value === "string" && value.trim() !== "") out.family = value.trim();
      else if (typeof value !== "string") out.family = value;
    } else if (key === "features" && Array.isArray(value)) {
      out.features = value.map((feature: unknown) =>
        typeof feature === "string" ? feature.trim() : feature,
      );
    } else out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function cleanFonts(fonts: ThemeEntry["fonts"]): Fonts | undefined {
  if (!fonts) return undefined;
  const out: Record<string, AnyFont> = {};
  for (const surface of FONT_SURFACES) {
    const font = cleanFont(fonts[surface] as AnyFont | undefined, FONT_SURFACE_FIELDS[surface]);
    if (font) out[surface] = font;
  }
  return Object.keys(out).length > 0 ? (out as Fonts) : undefined;
}

const LAYOUT_KEYS = ["density", "uiScale", "radius", "borderWidth", "focusWidth"] as const;

function cleanLayers(layers: readonly ThemeShadowLayer[]): ThemeShadowLayer[] {
  return layers.map((layer) => ({
    x: layer.x,
    y: layer.y,
    blur: layer.blur,
    spread: layer.spread,
    color: layer.color.trim(),
  }));
}

/**
 * The entry a draft stands for: blank values and empty blocks dropped,
 * text trimmed, blocks in the order of the schema and colors in registry
 * order. An empty shadow list stays, since it means no shadow. So does an
 * empty feature list, since it drops the parent's features.
 */
export function cleanTheme(theme: ThemeEntry): ThemeEntry {
  const out: ThemeEntry = { id: theme.id, name: theme.name.trim(), scheme: theme.scheme };
  if (theme.extends) out.extends = theme.extends;
  if (theme.pair) out.pair = theme.pair;
  const palette = textRecord(theme.palette);
  if (palette) out.palette = palette;
  const seeds = textRecord(theme.seeds, byListOrder(SEED_KEYS));
  if (seeds) out.seeds = seeds;
  const colors = textRecord(theme.colors, byTokenOrder);
  if (colors) out.colors = colors;
  const terminal = textRecord(theme.terminal, byListOrder(THEME_TERMINAL_KEYS));
  if (terminal) out.terminal = terminal;
  const monacoColors = textRecord(theme.monaco?.colors);
  const rules = (theme.monaco?.rules ?? []).map(cleanRule);
  if (monacoColors || rules.length > 0) {
    out.monaco = {};
    if (monacoColors) out.monaco.colors = monacoColors;
    if (rules.length > 0) out.monaco.rules = rules;
  }
  const fonts = cleanFonts(theme.fonts);
  if (fonts) out.fonts = fonts;
  const layout: Record<string, unknown> = {};
  for (const key of LAYOUT_KEYS) {
    if (theme.layout?.[key] !== undefined) layout[key] = theme.layout[key];
  }
  if (Object.keys(layout).length > 0) out.layout = layout as NonNullable<ThemeEntry["layout"]>;
  const shadows: NonNullable<ThemeEntry["shadows"]> = {};
  if (theme.shadows?.ambient) shadows.ambient = cleanLayers(theme.shadows.ambient);
  if (theme.shadows?.float) shadows.float = cleanLayers(theme.shadows.float);
  if (Object.keys(shadows).length > 0) out.shadows = shadows;
  return out;
}

/** Name a nameless draft takes in its preview, so it still shows while the name is typed. */
const UNTITLED = "Untitled theme";

/** The entry a draft previews and compiles as: clean, and named. */
export function draftPreview(theme: ThemeEntry): ThemeEntry {
  const entry = cleanTheme(theme);
  return entry.name ? entry : { ...entry, name: UNTITLED };
}

/** JSON with object keys sorted, so key order never counts as a change. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    isRecord(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : inner,
  );
}

/** True when two drafts stand for the same entry. */
export function sameTheme(a: ThemeEntry, b: ThemeEntry): boolean {
  return canonicalJson(cleanTheme(a)) === canonicalJson(cleanTheme(b));
}

/** What the draft is measured against: the saved theme, else the theme as it opened. */
export function draftBaseline(draft: ThemeDraft, themes: readonly ThemeEntry[]): ThemeEntry {
  const saved =
    draft.savedId === null ? undefined : themes.find((theme) => theme.id === draft.savedId);
  return saved ?? draft.origin;
}

/** True when the draft holds changes that are not saved. */
export function isDraftDirty(draft: ThemeDraft, themes: readonly ThemeEntry[]): boolean {
  return !sameTheme(draft.theme, draftBaseline(draft, themes));
}

/**
 * The draft back at its saved state, or at the theme as it opened. A saved
 * version becomes the origin too, so a version saved elsewhere does not
 * count as a conflict after the revert.
 */
export function revertDraft(draft: ThemeDraft, themes: readonly ThemeEntry[]): ThemeDraft {
  const saved = savedVersion(draft, themes);
  const kept = withoutPaletteEdits(draft);
  if (!saved) return { ...kept, theme: cleanTheme(draft.origin) };
  const theme = cleanTheme(saved);
  return { ...kept, theme, origin: theme };
}

/** The draft without palette key edits, which only its own changes need. */
function withoutPaletteEdits(draft: ThemeDraft): ThemeDraft {
  if (draft.paletteEdits === undefined) return draft;
  const { paletteEdits: _edits, ...rest } = draft;
  return rest;
}

/** The stored version of the theme a draft edits. Undefined for a new or deleted theme. */
export function savedVersion(
  draft: ThemeDraft,
  themes: readonly ThemeEntry[],
): ThemeEntry | undefined {
  return draft.savedId === null ? undefined : themes.find((theme) => theme.id === draft.savedId);
}

/**
 * The draft after its saved theme changed: in another browser or tab, or
 * by a save from here. A draft without changes of its own takes the new
 * version. A draft equal to the new version takes it as its origin. A draft
 * with other changes stays as it is, see `changedElsewhere`. The same
 * object comes back when nothing changes.
 */
export function followSavedTheme(draft: ThemeDraft, themes: readonly ThemeEntry[]): ThemeDraft {
  const saved = savedVersion(draft, themes);
  if (!saved || sameTheme(saved, draft.origin)) return draft;
  // Without changes of its own, no palette key edit is left to save.
  if (sameTheme(draft.theme, draft.origin)) {
    const theme = cleanTheme(saved);
    return { ...withoutPaletteEdits(draft), theme, origin: theme };
  }
  if (sameTheme(draft.theme, saved)) {
    return { ...withoutPaletteEdits(draft), origin: cleanTheme(saved) };
  }
  return draft;
}

/**
 * True when the saved theme changed since the draft opened and the draft
 * holds other changes. Saving it would replace that newer version.
 */
export function changedElsewhere(draft: ThemeDraft, themes: readonly ThemeEntry[]): boolean {
  const saved = savedVersion(draft, themes);
  return (
    !!saved &&
    !sameTheme(saved, draft.origin) &&
    !sameTheme(draft.theme, draft.origin) &&
    !sameTheme(draft.theme, saved)
  );
}

/**
 * True when two drafts edit the same theme: the same saved theme, or new
 * copies of the same parent.
 */
export function sameDraftTarget(a: ThemeDraft, b: ThemeDraft): boolean {
  if (a.savedId !== null || b.savedId !== null) return a.savedId === b.savedId;
  return a.origin.extends === b.origin.extends;
}

// Stored draft.

/**
 * A theme as stored in a draft: id, name and scheme, and each block only
 * in its own shape. Anything else is dropped. Values stay as typed, so a
 * draft with a bad color still opens and shows the problem.
 */
function readDraftTheme(value: unknown): ThemeEntry | null {
  if (!isRecord(value)) return null;
  const { id, name, scheme } = value;
  if (typeof id !== "string" || !THEME_ID_PATTERN.test(id)) return null;
  if (typeof name !== "string" || name.length > THEME_NAME_MAX_LENGTH) return null;
  if (scheme !== "dark" && scheme !== "light") return null;
  const theme: ThemeEntry = { id, name, scheme };
  if (typeof value.extends === "string") theme.extends = value.extends;
  if (typeof value.pair === "string") theme.pair = value.pair;
  const texts = (block: unknown): Record<string, string> | undefined => {
    if (!isRecord(block)) return undefined;
    const entries = Object.entries(block).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    );
    return entries.length > 0 ? Object.fromEntries(entries) : undefined;
  };
  const palette = texts(value.palette);
  if (palette) theme.palette = palette;
  const seeds = texts(value.seeds);
  if (seeds) theme.seeds = seeds;
  const colors = texts(value.colors);
  if (colors) theme.colors = colors;
  const terminal = texts(value.terminal);
  if (terminal) theme.terminal = terminal;
  if (isRecord(value.monaco)) {
    const monacoColors = texts(value.monaco.colors);
    const rules = Array.isArray(value.monaco.rules)
      ? value.monaco.rules.flatMap((rule: unknown): ThemeMonacoRule[] => {
          if (!isRecord(rule) || typeof rule.token !== "string") return [];
          const out: ThemeMonacoRule = { token: rule.token };
          if (typeof rule.foreground === "string") out.foreground = rule.foreground;
          if (typeof rule.background === "string") out.background = rule.background;
          if (typeof rule.fontStyle === "string") out.fontStyle = rule.fontStyle;
          return [out];
        })
      : [];
    if (monacoColors || rules.length > 0) {
      theme.monaco = {};
      if (monacoColors) theme.monaco.colors = monacoColors;
      if (rules.length > 0) theme.monaco.rules = rules;
    }
  }
  if (isRecord(value.fonts)) {
    const fonts: Record<string, AnyFont> = {};
    for (const surface of FONT_SURFACES) {
      const raw = value.fonts[surface];
      if (!isRecord(raw)) continue;
      const font: AnyFont = {};
      for (const key of FONT_SURFACE_FIELDS[surface]) {
        const field = raw[key];
        if (key === "family" && typeof field === "string") font.family = field;
        else if (key === "ligatures" && typeof field === "boolean") font.ligatures = field;
        else if (key === "features" && Array.isArray(field)) {
          font.features = field.filter((feature): feature is string => typeof feature === "string");
        } else if (typeof field === "number" && Number.isFinite(field)) font[key] = field;
      }
      if (Object.keys(font).length > 0) fonts[surface] = font;
    }
    if (Object.keys(fonts).length > 0) theme.fonts = fonts as Fonts;
  }
  if (isRecord(value.layout)) {
    const layout: Record<string, unknown> = {};
    const { density } = value.layout;
    if (density === "compact" || density === "default" || density === "comfortable") {
      layout.density = density;
    }
    for (const key of ["uiScale", "radius", "borderWidth", "focusWidth"] as const) {
      const number = value.layout[key];
      if (typeof number === "number" && Number.isFinite(number)) layout[key] = number;
    }
    if (Object.keys(layout).length > 0) theme.layout = layout as NonNullable<ThemeEntry["layout"]>;
  }
  if (isRecord(value.shadows)) {
    const shadows: NonNullable<ThemeEntry["shadows"]> = {};
    for (const key of ["ambient", "float"] as const) {
      const layers = value.shadows[key];
      if (!Array.isArray(layers)) continue;
      shadows[key] = layers.flatMap((layer: unknown): ThemeShadowLayer[] => {
        if (!isRecord(layer) || typeof layer.color !== "string") return [];
        const numbers = [layer.x, layer.y, layer.blur, layer.spread];
        if (!numbers.every((number) => typeof number === "number" && Number.isFinite(number))) {
          return [];
        }
        const [x, y, blur, spread] = numbers as number[];
        return [{ x: x!, y: y!, blur: blur!, spread: spread!, color: layer.color }];
      });
    }
    if (Object.keys(shadows).length > 0) theme.shadows = shadows;
  }
  return theme;
}

/** Hex as palette key edits keep a color. */
const EDIT_COLOR = /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/;

function isPaletteKey(value: unknown): value is string {
  return typeof value === "string" && THEME_PALETTE_KEY_PATTERN.test(value);
}

function readPaletteEdit(value: unknown): PaletteKeyEdit | null {
  if (!isRecord(value)) return null;
  if (value.kind === "rename") {
    return isPaletteKey(value.from) && isPaletteKey(value.to)
      ? { kind: "rename", from: value.from, to: value.to }
      : null;
  }
  if (value.kind !== "remove" || !isPaletteKey(value.key)) return null;
  const edit: PaletteKeyEdit = { kind: "remove", key: value.key };
  if (value.to !== undefined) {
    if (!isPaletteKey(value.to)) return null;
    edit.to = value.to;
  }
  if (value.color !== undefined) {
    if (typeof value.color !== "string" || !EDIT_COLOR.test(value.color)) return null;
    edit.color = value.color;
  }
  return edit;
}

/**
 * Stored palette key edits. A list with one bad entry is dropped whole,
 * since each edit builds on the one before.
 */
function readPaletteEdits(value: unknown): PaletteKeyEdit[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > PALETTE_EDITS_MAX) {
    return undefined;
  }
  const edits = value.map(readPaletteEdit);
  return edits.every((edit) => edit !== null) ? (edits as PaletteKeyEdit[]) : undefined;
}

/** The stored text of a draft. */
export function storedDraftText(draft: ThemeDraft, updatedAt: string, page = PAGE): string {
  return JSON.stringify({
    version: DRAFT_VERSION,
    savedId: draft.savedId,
    theme: draft.theme,
    origin: draft.origin,
    ...(draft.paletteEdits && draft.paletteEdits.length > 0
      ? { paletteEdits: draft.paletteEdits }
      : {}),
    updatedAt,
    page,
  });
}

/** Read stored draft text. Null for anything that is not a draft this editor wrote. */
export function parseStoredDraft(text: string | null): StoredDraft | null {
  if (!text) return null;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(data) || data.version !== DRAFT_VERSION) return null;
  const theme = readDraftTheme(data.theme);
  const origin = readDraftTheme(data.origin);
  if (!theme || !origin) return null;
  const savedId =
    data.savedId === null
      ? null
      : typeof data.savedId === "string" && THEME_ID_PATTERN.test(data.savedId)
        ? data.savedId
        : undefined;
  if (savedId === undefined) return null;
  // Only a saved theme has themes based on it.
  const paletteEdits = savedId === null ? undefined : readPaletteEdits(data.paletteEdits);
  return {
    draft: { theme, savedId, origin, ...(paletteEdits ? { paletteEdits } : {}) },
    updatedAt:
      typeof data.updatedAt === "string" && data.updatedAt.length <= 40 ? data.updatedAt : "",
    page: typeof data.page === "string" ? data.page : "",
  };
}

/** True when this page wrote the stored draft. */
export function isOwnDraft(stored: StoredDraft): boolean {
  return stored.page === PAGE;
}

let cachedText: string | null | undefined;
let cachedDraft: StoredDraft | null = null;
const listeners = new Set<() => void>();

function readText(): string | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage.getItem(THEME_DRAFT_KEY);
  } catch {
    return null;
  }
}

function notify(): void {
  for (const listener of listeners) listener();
}

/** The stored draft, or null. The same object until the stored text changes. */
export function getStoredDraft(): StoredDraft | null {
  const text = readText();
  if (text !== cachedText) {
    cachedText = text;
    cachedDraft = parseStoredDraft(text);
  }
  return cachedDraft;
}

/** Calls `listener` when the stored draft changes, here or in another tab. */
export function subscribeStoredDraft(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === THEME_DRAFT_KEY) listener();
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

/** Keep the draft for a reload, as this page's. */
export function writeStoredDraft(draft: ThemeDraft): void {
  const text = storedDraftText(draft, new Date().toISOString());
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(THEME_DRAFT_KEY, text);
  } catch {
    // Full or blocked storage. The draft holds for this page.
    return;
  }
  notify();
}

/** Drop the stored draft. */
export function clearStoredDraft(): void {
  try {
    if (typeof localStorage === "undefined" || localStorage.getItem(THEME_DRAFT_KEY) === null) {
      return;
    }
    localStorage.removeItem(THEME_DRAFT_KEY);
  } catch {
    return;
  }
  notify();
}

/**
 * Take over a draft another page left, so the editor opens it without
 * asking. Returns the theme id to open: the saved theme, else the parent of
 * a new copy.
 */
export function adoptStoredDraft(stored: StoredDraft): string | null {
  writeStoredDraft(stored.draft);
  return stored.draft.savedId ?? stored.draft.origin.extends ?? null;
}
