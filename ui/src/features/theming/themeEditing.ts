import {
  THEME_COLOR_KEY_MAX_LENGTH,
  THEME_MONACO_COLOR_KEY_PATTERN,
  THEME_MONACO_COLORS_MAX,
  THEMES_MAX,
  ThemeEntry,
  type ThemeCodeFont,
  type ThemeDensity,
  type ThemeFonts,
  type ThemeLayout,
  type ThemeMonacoRule,
  type ThemeScheme,
  type ThemeShadowLayer,
  type ThemesDocument,
} from "@/protocol";
import type { DocumentIssue } from "@/features/settings/settingsSchema";
import { documentToastId, type SaveOutcome } from "@/features/settings/userDocumentsStore";
import { DEFAULT_TERMINAL_THEME } from "@/features/terminal/terminalThemes";
import { DEFAULT_THEME_IDS } from "./builtinThemes";
import {
  compileScheme,
  createThemeLibrary,
  type CompiledScheme,
  type ThemeLibrary,
} from "./compileTheme";
import { cleanTheme, sameTheme, takenThemeIds } from "./themeDraft";
import type { ThemeSelection } from "./themingStore";

/**
 * Edits, checks and saves of the theme editor, without React. Every edit
 * returns a new theme and leaves the old one as it was.
 */

/** Blocks of a theme that map a key to one color. */
export type ColorBlock = "palette" | "seeds" | "colors" | "terminal";
export type ShadowName = "ambient" | "float";
export type FontSurfaceKey = keyof ThemeFonts;
/** Every field any surface takes. A surface takes only some, see `FONT_SURFACE_FIELDS`. */
export type ThemeFontFields = ThemeCodeFont & {
  boldWeight?: NonNullable<ThemeFonts["terminal"]>["boldWeight"];
};

/** Set one color of a block. Empty text unsets it. An empty block goes away. */
export function withColor(
  theme: ThemeEntry,
  block: ColorBlock,
  key: string,
  value: string,
): ThemeEntry {
  const next: Record<string, string> = { ...theme[block] };
  if (value === "") delete next[key];
  else next[key] = value;
  const out: ThemeEntry = { ...theme };
  if (Object.keys(next).length === 0) delete out[block];
  else Object.assign(out, { [block]: next });
  return out;
}

/**
 * Set one field of a surface's font, such as `code.size`. Undefined, or an
 * empty family, unsets it. An empty surface and an empty block go away.
 */
export function withFont<K extends keyof ThemeFontFields>(
  theme: ThemeEntry,
  surface: FontSurfaceKey,
  field: K,
  value: ThemeFontFields[K] | undefined,
): ThemeEntry {
  const font: Record<string, unknown> = { ...theme.fonts?.[surface] };
  if (value === undefined || value === "") delete font[field];
  else font[field] = value;
  const fonts: Record<string, unknown> = { ...theme.fonts };
  if (Object.keys(font).length === 0) delete fonts[surface];
  else fonts[surface] = font;
  return withBlock(theme, "fonts", fonts as ThemeFonts);
}

/** Set the theme of the other scheme this one pairs with. Undefined unsets it. */
export function withPair(theme: ThemeEntry, pair: string | undefined): ThemeEntry {
  const out = { ...theme };
  if (pair === undefined || pair === "") delete out.pair;
  else out.pair = pair;
  return out;
}

export type LayoutValues = Required<ThemeLayout> & { density: ThemeDensity };

/** Set one layout value. Undefined unsets it. */
export function withLayout<K extends keyof LayoutValues>(
  theme: ThemeEntry,
  key: K,
  value: LayoutValues[K] | undefined,
): ThemeEntry {
  const layout: Partial<LayoutValues> = { ...theme.layout };
  if (value === undefined) delete layout[key];
  else layout[key] = value;
  return withBlock(theme, "layout", layout as ThemeLayout);
}

/** Set the layers of one shadow. Undefined inherits it. An empty list draws no shadow. */
export function withShadow(
  theme: ThemeEntry,
  name: ShadowName,
  layers: ThemeShadowLayer[] | undefined,
): ThemeEntry {
  const shadows = { ...theme.shadows };
  if (layers === undefined) delete shadows[name];
  else shadows[name] = layers;
  return withBlock(theme, "shadows", shadows);
}

/** Set the colors of the Monaco block. Rows with empty text stay until removed. */
export function withMonacoColors(theme: ThemeEntry, colors: Record<string, string>): ThemeEntry {
  const monaco = { ...theme.monaco };
  if (Object.keys(colors).length === 0) delete monaco.colors;
  else monaco.colors = colors;
  return withBlock(theme, "monaco", monaco);
}

/** Set the token rules of the Monaco block. */
export function withMonacoRules(theme: ThemeEntry, rules: ThemeMonacoRule[]): ThemeEntry {
  const monaco = { ...theme.monaco };
  if (rules.length === 0) delete monaco.rules;
  else monaco.rules = rules;
  return withBlock(theme, "monaco", monaco);
}

/** Why a new Monaco color id cannot be added, or null when it can. */
export function monacoColorIdProblem(
  id: string,
  colors: Readonly<Record<string, string>>,
): string | null {
  if (id === "") return "Type a color id, such as editor.background.";
  if (id.length > THEME_COLOR_KEY_MAX_LENGTH || !THEME_MONACO_COLOR_KEY_PATTERN.test(id)) {
    return "Not a Monaco color id. Use letters and digits joined by dots, such as editor.background.";
  }
  if (Object.hasOwn(colors, id)) return `${id} is in the list already.`;
  if (Object.keys(colors).length >= THEME_MONACO_COLORS_MAX) {
    return `At most ${THEME_MONACO_COLORS_MAX} Monaco colors.`;
  }
  return null;
}

/** Set the theme this one extends. */
export function withExtends(theme: ThemeEntry, parent: string): ThemeEntry {
  return { ...theme, extends: parent };
}

function withBlock<K extends "fonts" | "layout" | "shadows" | "monaco">(
  theme: ThemeEntry,
  key: K,
  block: NonNullable<ThemeEntry[K]>,
): ThemeEntry {
  const out = { ...theme };
  if (Object.keys(block).length === 0) delete out[key];
  else out[key] = block;
  return out;
}

// Base theme.

/** True when `theme` extends `id`, directly or through its parents. */
function leadsTo(library: ThemeLibrary, theme: ThemeEntry, id: string): boolean {
  const seen = new Set<string>([theme.id]);
  let at: ThemeEntry | undefined = theme;
  while (at?.extends !== undefined) {
    if (at.extends === id) return true;
    if (seen.has(at.extends)) return false;
    seen.add(at.extends);
    at = library.get(at.extends);
  }
  return false;
}

export interface BaseThemeOption {
  value: string;
  label: string;
}

/**
 * Themes a theme can extend: those of its scheme, without itself and the
 * themes that extend it, since either would make a loop. An unknown parent
 * stays in the list, so the select can show it.
 */
export function baseThemeOptions(
  library: ThemeLibrary,
  theme: Pick<ThemeEntry, "id" | "scheme" | "extends">,
): BaseThemeOption[] {
  const options = library.themes
    .filter(
      (entry) =>
        entry.scheme === theme.scheme &&
        entry.id !== theme.id &&
        !leadsTo(library, entry, theme.id),
    )
    .map((entry) => ({ value: entry.id, label: entry.name }));
  if (theme.extends && !options.some((option) => option.value === theme.extends)) {
    const known = library.get(theme.extends);
    options.push({
      value: theme.extends,
      label: known ? `${known.name}, ${known.scheme}` : `${theme.extends}, missing`,
    });
  }
  return options;
}

/** The parent a theme compiles on: its `extends`, else the tmuxde theme of its scheme. */
export function parentThemeId(theme: Pick<ThemeEntry, "scheme" | "extends">): string {
  return theme.extends ?? DEFAULT_THEME_IDS[theme.scheme];
}

/**
 * The draft compiled without some of its blocks, so a field can show what
 * applies while it is unset. Without `colors` that is the seeds and the
 * parent. Without `terminal` it is the palette the colors make.
 */
export function compileWithout(
  themes: readonly ThemeEntry[],
  theme: ThemeEntry,
  blocks: readonly ("colors" | "terminal")[],
): CompiledScheme {
  const entry: ThemeEntry = { ...theme };
  for (const block of blocks) delete entry[block];
  return compileScheme(createThemeLibrary(themes, entry), entry.id, entry.scheme);
}

/** Id of a token's field in the editor, for a jump from the contrast report. */
export function tokenFieldId(prefix: string, key: string): string {
  return `${prefix}token-${key}`;
}

// Checks.

/** `colors.surface.panel` or `monaco.rules[0].token`, like compile issue paths. */
function pathText(path: readonly PropertyKey[]): string | undefined {
  if (path.length === 0) return undefined;
  return path
    .map((part, index) =>
      typeof part === "number" ? `[${part}]` : index > 0 ? `.${String(part)}` : String(part),
    )
    .join("");
}

/** Problems of a theme by the hub's rules, as the protocol schema states them. */
function schemaIssues(theme: unknown): DocumentIssue[] {
  const parsed = ThemeEntry.safeParse(theme);
  if (parsed.success) return [];
  return parsed.error.issues.map((issue) => {
    const path = pathText(issue.path);
    return { severity: "error" as const, message: issue.message, ...(path ? { path } : {}) };
  });
}

export interface DraftCheckContext {
  /** Id of the saved theme the draft edits. Null for a new theme. */
  savedId: string | null;
  /** Saved user themes. */
  themes: readonly ThemeEntry[];
  /** The library the draft compiled in, for the names of parent themes. */
  library: ThemeLibrary;
}

/**
 * Every problem of a draft: the hub's rules, a taken id, the theme limit,
 * then the compile's issues. Errors block Save. Warnings do not. A parent
 * theme's problems are warnings, since this theme cannot fix them.
 */
export function draftIssues(
  theme: ThemeEntry,
  compiled: CompiledScheme,
  context: DraftCheckContext,
): DocumentIssue[] {
  const entry = cleanTheme(theme);
  const issues = schemaIssues(entry);
  if (context.savedId === null) {
    if (takenThemeIds(context.themes).has(entry.id)) {
      issues.push({
        severity: "error",
        path: "id",
        message: `Another theme or terminal palette has the id ${entry.id}.`,
      });
    }
    if (context.themes.length >= THEMES_MAX) {
      issues.push({
        severity: "error",
        message: `You have ${THEMES_MAX} themes, the most that fit. Delete one to save this one.`,
      });
    }
  }
  const covered = new Set(issues.map((issue) => issue.path));
  const seen = new Set<string>();
  for (const issue of compiled.issues) {
    const own = issue.themeId === undefined || issue.themeId === entry.id;
    if (own && issue.path !== undefined && covered.has(issue.path)) continue;
    const parent = own ? null : (context.library.get(issue.themeId!)?.name ?? issue.themeId!);
    const next: DocumentIssue = own
      ? { severity: issue.severity, message: issue.message }
      : { severity: "warning", message: `In ${parent}: ${issue.message}` };
    if (own && issue.path) next.path = issue.path;
    const key = `${next.severity}:${next.path ?? ""}:${next.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    issues.push(next);
  }
  return issues;
}

/** True when any issue is an error. */
export function hasErrors(issues: readonly DocumentIssue[]): boolean {
  return issues.some((issue) => issue.severity === "error");
}

/** The message of the first issue at `path`, for the field that edits it. */
export function issueAt(issues: readonly DocumentIssue[], path: string): string | undefined {
  return issues.find((issue) => issue.path === path)?.message;
}

// JSON.

export interface ThemeJsonResult {
  /** The theme to apply, or null when the text cannot apply. */
  theme: ThemeEntry | null;
  issues: DocumentIssue[];
}

/**
 * Read the JSON field. It applies when it is one theme object that passes
 * the hub's rules. A saved theme keeps its id. A new one may take another
 * id that no theme has. Color and font grammar is checked after apply, by
 * the compile, as for every theme.
 */
export function readThemeJson(
  text: string,
  context: { currentId: string; savedId: string | null; themes: readonly ThemeEntry[] },
): ThemeJsonResult {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "parse error";
    return { theme: null, issues: [{ severity: "error", message: `Not valid JSON: ${reason}` }] };
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return {
      theme: null,
      issues: [{ severity: "error", message: "A theme is one JSON object." }],
    };
  }
  const issues = schemaIssues(data);
  if (issues.length > 0) return { theme: null, issues };
  const theme = cleanTheme(ThemeEntry.parse(data));
  if (theme.id !== context.currentId) {
    if (context.savedId !== null) {
      return {
        theme: null,
        issues: [
          {
            severity: "error",
            path: "id",
            message: `A saved theme keeps its id, ${context.savedId}. Duplicate it for a new id.`,
          },
        ],
      };
    }
    if (takenThemeIds(context.themes).has(theme.id)) {
      return {
        theme: null,
        issues: [
          {
            severity: "error",
            path: "id",
            message: `Another theme or terminal palette has the id ${theme.id}.`,
          },
        ],
      };
    }
  }
  return { theme, issues: [] };
}

/** The JSON field's text for a theme. */
export function themeJson(theme: ThemeEntry): string {
  return `${JSON.stringify(cleanTheme(theme), null, 2)}\n`;
}

// Saves.

/**
 * Put a theme into the document. It replaces the theme with `savedId` in
 * place. A new theme, with `savedId` null, joins at the end, and throws
 * when its id is taken. Pure, so it can run as a themes mutation.
 *
 * `expected` is the stored version the change builds on. When the stored
 * theme differs from it, another browser saved that theme meanwhile. Then
 * this throws, so the save fails with the message instead of replacing
 * the newer version.
 */
export function upsertTheme(
  document: ThemesDocument,
  theme: ThemeEntry,
  savedId: string | null,
  expected?: ThemeEntry,
): ThemesDocument {
  const themes = document.themes ?? [];
  const id = savedId ?? theme.id;
  const at = themes.findIndex((entry) => entry.id === id);
  // A new theme never replaces one. Another browser may have saved one with this id meanwhile.
  if (savedId === null && at >= 0) {
    throw new Error(
      `Another theme now has the id ${id}. Your change is not saved. Rename this theme, then save again.`,
    );
  }
  if (expected && at >= 0 && !sameTheme(themes[at]!, expected)) {
    throw new Error(
      `${theme.name} changed in another browser. Your change is not saved. Look at the new version, then save again.`,
    );
  }
  const next = at < 0 ? [...themes, theme] : themes.map((entry, i) => (i === at ? theme : entry));
  return { ...document, themes: next };
}

/** The document without the theme. Devices stay as they are. */
export function removeTheme(document: ThemesDocument, id: string): ThemesDocument {
  return { ...document, themes: (document.themes ?? []).filter((theme) => theme.id !== id) };
}

/**
 * The error toast for a themes save that did not land. Its id is the one
 * the sync uses for the same failure, so one toast shows, with this text.
 * `lastError` is the reason the documents store holds.
 */
export function themesFailureToast(
  outcome: SaveOutcome,
  lastError: string | null,
): { title: string; id: string } {
  const title =
    outcome === "conflict"
      ? "Themes changed in another browser. Your change is not saved. Try again."
      : (lastError ?? "Couldn't save the themes file.");
  return { title, id: documentToastId("themes", outcome) };
}

/** Saved themes that extend `id` directly. */
export function childThemes(themes: readonly ThemeEntry[], id: string): ThemeEntry[] {
  return themes.filter((theme) => theme.extends === id);
}

/**
 * This device's choice once a theme is deleted. A scheme that used it
 * moves to its parent when the parent has that scheme, else to the tmuxde
 * theme. Terminal colors that used it follow the app again. Null when
 * nothing changes.
 */
export function selectionAfterDelete(
  selection: ThemeSelection,
  deleted: Pick<ThemeEntry, "id" | "scheme" | "extends">,
  library: ThemeLibrary,
): Partial<ThemeSelection> | null {
  const next: Partial<ThemeSelection> = {};
  const parent = deleted.extends === undefined ? undefined : library.get(deleted.extends);
  const replacement = (scheme: ThemeScheme) =>
    parent && parent.scheme === scheme && parent.id !== deleted.id
      ? parent.id
      : DEFAULT_THEME_IDS[scheme];
  if (selection.darkTheme === deleted.id) next.darkTheme = replacement("dark");
  if (selection.lightTheme === deleted.id) next.lightTheme = replacement("light");
  if (selection.terminalTheme === deleted.id) next.terminalTheme = DEFAULT_TERMINAL_THEME;
  return Object.keys(next).length > 0 ? next : null;
}

/**
 * File name of exported themes: `tmuxde-theme-ocean.json` for one theme,
 * `tmuxde-theme-oceanDark-oceanLight.json` for a pair.
 */
export function themeFileName(
  themes: Pick<ThemeEntry, "id"> | readonly Pick<ThemeEntry, "id">[],
): string {
  const list = "id" in themes ? [themes] : themes;
  return `tmuxde-theme-${list.map((theme) => theme.id).join("-")}.json`;
}

/**
 * Text of an exported theme file. One theme is one object, as the JSON
 * field shows it. A pair is a list of both, so one import brings both
 * back. Import themes reads either form.
 */
export function themeFileText(themes: readonly ThemeEntry[]): string {
  if (themes.length === 1) return themeJson(themes[0]!);
  return `${JSON.stringify(themes.map(cleanTheme), null, 2)}\n`;
}
