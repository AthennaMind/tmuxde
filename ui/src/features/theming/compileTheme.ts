import {
  THEME_BORDER_WIDTHS,
  THEME_FOCUS_WIDTH_MAX,
  THEME_FOCUS_WIDTH_MIN,
  THEME_FONT_FEATURES_MAX,
  THEME_FONT_SIZE_MAX,
  THEME_FONT_SIZE_MIN,
  THEME_FONT_STYLE_PATTERN,
  THEME_ID_PATTERN,
  THEME_LETTER_SPACING_MAX,
  THEME_LETTER_SPACING_MIN,
  THEME_LINE_HEIGHT_MAX,
  THEME_LINE_HEIGHT_MIN,
  THEME_MONACO_COLOR_KEY_PATTERN,
  THEME_MONACO_TOKEN_PATTERN,
  THEME_PALETTE_KEY_PATTERN,
  THEME_RADIUS_MAX,
  THEME_RADIUS_MIN,
  THEME_TERMINAL_KEYS,
  THEME_UI_SCALE_MAX,
  THEME_UI_SCALE_MIN,
  type ThemeDensity,
  type ThemeEntry,
  type ThemeScheme,
  type ThemeTerminalKey,
} from "@/protocol";
import {
  DEFAULT_TERMINAL_THEME,
  terminalThemes,
  type TerminalTheme,
} from "@/features/terminal/terminalThemes";
import { DEFAULT_TERMINAL_FONT } from "@/features/terminal/terminalFont";
import { formatOklch, parseColor, toHex, type Oklch } from "@/shared/color";
import { DEFAULT_THEME_META, type ThemeMeta } from "@/theme/themeTokens";
import { BASE_TOKENS, type BaseTokens } from "./baseTokens";
import { BUILTIN_THEMES, DEFAULT_THEME_IDS, isTmuxdeThemeId } from "./builtinThemes";
import { deriveSeeds, type Seeds } from "./deriveSeeds";
import { parseFontFamily } from "./fontFamily";
import { isColorReference, resolveThemeColor, type ResolvedThemeColor } from "./palette";
import { THEME_TOKENS, tokenByKey } from "./tokenRegistry";
import {
  FONT_SURFACES,
  FONT_SURFACE_FIELDS,
  emptyFonts,
  fontCssVars,
  fontVars,
  isFontWeight,
  normalizeFontFeatures,
  parseFontFeature,
  roundTo,
  type CompiledFont,
  type CompiledFonts,
  type FontFeature,
  type FontField,
  type FontSurface,
} from "./typography";

/**
 * Compile themes into CSS variables, terminal palettes and a Monaco block.
 *
 * Pure: no DOM, no storage. Every theme is untrusted input. Each value is
 * parsed and written back in our own form, and a bad value becomes an issue
 * while its token keeps the inherited value. A broken theme never breaks the
 * app.
 *
 * Palette references resolve first. The palette merges over the `extends`
 * chain, the child's keys winning, and every `$key` or `$key/NN` in seeds,
 * colors, terminal, Monaco and shadows reads from it. An unknown key or a
 * palette value that does not parse is an issue, and the value keeps what
 * it inherits.
 *
 * Resolution, most specific first: the theme's own `colors`, then its
 * `seeds` derivation, then its `extends` parent the same way, then
 * `tokens.css`. Fonts, layout, shadows, terminal and Monaco blocks merge key
 * by key along the same chain. A `var()` token in `tokens.css`, such as
 * `syntax.prompt`, follows its target until a theme sets it.
 *
 * Output per scheme: `overrides`, only the variables that differ from
 * `tokens.css`, and `vars`, every variable resolved, for scoped previews.
 * The CSS text writes the overrides under `:root.dark` and `:root.light`.
 * The tmuxde themes compile to empty overrides and empty CSS.
 */

/** Most `extends` links followed from one theme. */
export const MAX_EXTENDS_DEPTH = 4;

/** Most `var()` hops followed before a token falls back to its base value. */
const MAX_ALIAS_HOPS = 8;

export type ThemeIssueSeverity = "error" | "warning";

export interface ThemeIssue {
  severity: ThemeIssueSeverity;
  message: string;
  /** Theme the issue belongs to. Missing for issues of the selection. */
  themeId?: string;
  /** Path inside the theme, such as `colors.surface.panel`, or `darkTheme` and `lightTheme`. */
  path?: string;
}

export interface CompiledLayout {
  density: ThemeDensity;
  uiScale: number;
  /** Multiplier of the radius ramp. 0 is square, 1 today's corners. */
  radius: number;
  /** Width of every border, in px. */
  borderWidth: (typeof THEME_BORDER_WIDTHS)[number];
  /** Width of the focus outline, in px. */
  focusWidth: number;
}

export interface CompiledMonacoRule {
  token: string;
  /** `#rrggbb` */
  foreground?: string;
  /** `#rrggbb` */
  background?: string;
  fontStyle?: string;
}

export interface CompiledMonaco {
  /** Monaco color ids to `#rrggbb` or `#rrggbbaa`. */
  colors: Record<string, string>;
  rules: CompiledMonacoRule[];
}

export interface CompiledScheme {
  scheme: ThemeScheme;
  /** Id of the theme that compiled, after any fallback. */
  themeId: string;
  name: string;
  /**
   * Every theme variable resolved, for a scoped preview container. Colors
   * appear twice, as `--surface-base` and as the utility name
   * `--color-surface-base`, so base layer rules follow inside the container.
   */
  vars: Record<string, string>;
  /** Variables that differ from `tokens.css`. */
  overrides: Record<string, string>;
  /** Variables that apply only under a fine pointer: compact density. */
  fineOverrides: Record<string, string>;
  /** Resolved colors by public key. */
  colors: Record<string, Oklch>;
  /** Resolved colors by public key as `#rrggbb`, or `#rrggbbaa` when not opaque. */
  hex: Record<string, string>;
  /** The palette merged over the chain, the child's keys first. Only values that parse. */
  palette: Record<string, Oklch>;
  /** Id of the paired theme of the other scheme, when both name each other. */
  pair?: string;
  /** Terminal palette as hex: the theme's block over a palette derived from its tokens. */
  terminal: TerminalTheme;
  monaco: CompiledMonaco;
  fonts: CompiledFonts;
  layout: CompiledLayout;
  issues: ThemeIssue[];
}

/**
 * Text and layout settings that win over every theme: `editor.fontFamily`,
 * `editor.lineHeight`, `editor.letterSpacing`, `editor.ligatures`,
 * `appearance.fontFamily`, `appearance.uiScale` and `appearance.density`.
 * Only values the user set are here. The settings bridge fills it, see
 * `features/settings/settingsBridge.ts`. The compile reads every value
 * again, so only parsed values reach CSS, and the cached pre paint CSS
 * holds them.
 */
export interface ThemeSettingOverrides {
  /** Font list of the code surface: files, diffs and the editor. */
  codeFamily?: string;
  codeLineHeight?: number;
  /** In em. */
  codeLetterSpacing?: number;
  codeLigatures?: boolean;
  /** Font list of the interface: the chrome and sans surfaces. */
  interfaceFamily?: string;
  uiScale?: number;
  density?: ThemeDensity;
}

export interface CompiledThemes {
  dark: CompiledScheme;
  light: CompiledScheme;
  /** CSS text for `applyCompiledTheme`. Empty when both schemes match `tokens.css`. */
  css: string;
  /** `surface.base` hex per scheme for the `theme-color` meta. */
  meta: ThemeMeta;
  /** Issues of the library, the selection and both compiled themes, without repeats. */
  issues: ThemeIssue[];
}

/**
 * Variables the engine writes beyond the color tokens and the fonts, see
 * `fontVars`. `tokens.css`, `globals.css` and the kit read each with
 * today's value as the fallback.
 */
export const LAYOUT_VARS = {
  uiScale: "--ui-scale",
  row: "--ui-row",
  control: "--ui-control",
  bar: "--ui-bar",
  radiusScale: "--ui-radius-scale",
  borderWidth: "--ui-border-width",
  focusWidth: "--ui-focus-width",
} as const;

/** Layout of a theme that sets none: today's look. */
export const DEFAULT_LAYOUT: Readonly<CompiledLayout> = {
  density: "default",
  uiScale: 1,
  radius: 1,
  borderWidth: 1,
  focusWidth: 2,
};

/** Radius presets of the editor. The old `corners` values map to these. */
export const RADIUS_PRESETS = { square: 0, default: 1, round: 1.6 } as const;

/** Row, control and bar heights. The touch target stays 2.75rem in every density. */
export const DENSITY_SIZES: Readonly<
  Record<ThemeDensity, { row: string; control: string; bar: string }>
> = {
  compact: { row: "1.5rem", control: "1.75rem", bar: "2.5rem" },
  default: { row: "1.75rem", control: "2rem", bar: "2.75rem" },
  comfortable: { row: "2rem", control: "2.25rem", bar: "3rem" },
};

/** Today's font stacks. The code stack is also the chrome stack. */
export const DEFAULT_FONT_STACKS = {
  code: '"Cascadia Code", "IBM Plex Mono", ui-monospace, SFMono-Regular, monospace',
  sans: '"IBM Plex Sans", ui-sans-serif, system-ui, sans-serif',
  terminal: DEFAULT_TERMINAL_FONT,
} as const;

/**
 * Inputs on a coarse pointer under a UI scale other than 1. iOS zooms into
 * a field whose text is under 16px. Terminal and Monaco text areas keep
 * their own sizes.
 */
const COARSE_INPUTS =
  ":is(input:not([type=checkbox],[type=radio],[type=range],[type=color],[type=file]),textarea:not(.xterm-helper-textarea,.inputarea),select)";

/**
 * Where each terminal color comes from when a theme has no `terminal` block,
 * the way `terminalThemes.ts` maps the tmuxde palettes. A token key, or a
 * fixed color for hues the app has no token for.
 */
const DERIVED_PALETTE: Readonly<Record<ThemeScheme, Record<ThemeTerminalKey, string>>> = {
  dark: {
    foreground: "text",
    background: "surface.base",
    cursor: "brand",
    cursorAccent: "brand.contrast",
    selectionBackground: "selection.background",
    selectionForeground: "selection.foreground",
    black: "line",
    red: "signal.failed",
    green: "signal.done",
    yellow: "signal.blocked",
    blue: "oklch(0.75 0.125 250)",
    magenta: "signal.agent",
    cyan: "signal.stalled",
    white: "text",
    brightBlack: "text.subtle",
    brightRed: "oklch(0.78 0.122 21.96)",
    brightGreen: "brand.hover",
    brightYellow: "oklch(0.88 0.108 80)",
    brightBlue: "oklch(0.83 0.084 250)",
    brightMagenta: "oklch(0.83 0.094 299.32)",
    brightCyan: "oklch(0.88 0.07 205.56)",
    brightWhite: "text.strong",
  },
  light: {
    foreground: "text",
    background: "surface.base",
    cursor: "brand",
    cursorAccent: "brand.contrast",
    selectionBackground: "selection.background",
    selectionForeground: "selection.foreground",
    black: "text",
    red: "signal.failed",
    green: "signal.done",
    yellow: "signal.blocked",
    blue: "oklch(0.5 0.153 254)",
    magenta: "signal.agent",
    cyan: "signal.stalled",
    white: "line.subtle",
    brightBlack: "text.subtle",
    brightRed: "oklch(0.43 0.168 27)",
    brightGreen: "oklch(0.41 0.109 150)",
    brightYellow: "oklch(0.43 0.088 75)",
    brightBlue: "oklch(0.43 0.132 254)",
    brightMagenta: "oklch(0.43 0.15 299)",
    brightCyan: "oklch(0.43 0.071 205)",
    brightWhite: "surface.raised",
  },
};

const BLACK: Oklch = { l: 0, c: 0, h: 0, alpha: 1 };

type TokenValue = { color: Oklch } | { alias: string };
type ShadowName = "ambient" | "float";

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** A short, quoted copy of a bad value for an issue message. */
function quote(value: unknown): string {
  const text = typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));
  return JSON.stringify(text.length > 40 ? `${text.slice(0, 40)}…` : text);
}

/** True when an entry has the three fields a theme cannot do without. */
function isUsableEntry(value: unknown): value is ThemeEntry {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    THEME_ID_PATTERN.test(value.id) &&
    typeof value.name === "string" &&
    value.name.length > 0 &&
    (value.scheme === "dark" || value.scheme === "light")
  );
}

export interface ThemeLibrary {
  /** Usable themes: built ins first, then user themes in document order. */
  readonly themes: readonly ThemeEntry[];
  /** Themes left out and why. */
  readonly issues: readonly ThemeIssue[];
  get(id: string): ThemeEntry | undefined;
}

/**
 * Built in and user themes by id. A user theme with a built in id is left
 * out with an issue. A preview draft replaces the theme with its id, built
 * in or not, or joins as a new one. It replaces a built in theme only with
 * the same scheme, since the built in ids are the fallbacks of their scheme.
 */
export function createThemeLibrary(
  themes: readonly ThemeEntry[] = [],
  preview: ThemeEntry | null = null,
): ThemeLibrary {
  const issues: ThemeIssue[] = [];
  const byId = new Map<string, ThemeEntry>();
  for (const theme of BUILTIN_THEMES) byId.set(theme.id, theme);
  const builtin = new Set(byId.keys());
  themes.forEach((theme: unknown, index) => {
    if (!isUsableEntry(theme)) {
      issues.push({
        severity: "error",
        path: `themes[${index}]`,
        message: "A theme needs a valid id, name and scheme. It is ignored.",
      });
      return;
    }
    if (builtin.has(theme.id)) {
      issues.push({
        severity: "error",
        themeId: theme.id,
        path: "id",
        message: `${theme.id} is the id of a built in theme. This theme is ignored. Give it another id.`,
      });
      return;
    }
    if (byId.has(theme.id)) {
      issues.push({
        severity: "error",
        themeId: theme.id,
        path: "id",
        message: `Another theme has the id ${theme.id}. This one is ignored.`,
      });
      return;
    }
    byId.set(theme.id, theme);
  });
  if (preview) {
    const replaced =
      isUsableEntry(preview) && builtin.has(preview.id) ? byId.get(preview.id) : null;
    if (!isUsableEntry(preview)) {
      issues.push({
        severity: "error",
        path: "preview",
        message: "The previewed theme needs a valid id, name and scheme. It is not shown.",
      });
    } else if (replaced && replaced.scheme !== preview.scheme) {
      issues.push({
        severity: "error",
        themeId: preview.id,
        path: "scheme",
        message: `${replaced.name} is a ${replaced.scheme} theme. A preview under its id must be ${replaced.scheme} too. It is not shown.`,
      });
    } else {
      byId.set(preview.id, preview);
    }
  }
  return { themes: [...byId.values()], issues, get: (id) => byId.get(id) };
}

/** The theme and its parents, most specific first. */
function resolveChain(
  library: ThemeLibrary,
  entry: ThemeEntry,
  issues: ThemeIssue[],
): ThemeEntry[] {
  const chain = [entry];
  const seen = new Set([entry.id]);
  let child = entry;
  while (child.extends !== undefined) {
    const parentId: unknown = child.extends;
    const at = (severity: ThemeIssueSeverity, message: string) =>
      issues.push({ severity, message, themeId: child.id, path: "extends" });
    if (chain.length > MAX_EXTENDS_DEPTH) {
      at(
        "error",
        `Themes extend at most ${MAX_EXTENDS_DEPTH} levels deep. ${String(parentId)} and its parents are ignored.`,
      );
      break;
    }
    const parent = typeof parentId === "string" ? library.get(parentId) : undefined;
    if (!parent) {
      at("error", `Extends ${quote(parentId)}, which is not a theme. tokens.css is used instead.`);
      break;
    }
    if (seen.has(parent.id)) {
      at("error", `Extends ${parent.id}, which leads back to this theme. The loop is cut here.`);
      break;
    }
    if (parent.scheme !== child.scheme) {
      at("warning", `Extends ${parent.id}, a ${parent.scheme} theme. Its values still apply.`);
    }
    chain.push(parent);
    seen.add(parent.id);
    child = parent;
  }
  return chain;
}

function shadowCss(
  layers: unknown,
  readColor: (text: unknown) => ResolvedThemeColor,
  report: (message: string) => void,
): string | null {
  if (!Array.isArray(layers)) {
    report("Expected a list of shadow layers. It is ignored.");
    return null;
  }
  if (layers.length > 4) {
    report("At most 4 shadow layers. The shadow is ignored.");
    return null;
  }
  const parts: string[] = [];
  for (const layer of layers) {
    if (!isRecord(layer)) {
      report("A shadow layer must be an object. The shadow is ignored.");
      return null;
    }
    const { x, y, blur, spread } = layer;
    const inRange = (value: unknown, min: number, max: number) =>
      typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
    if (
      !inRange(x, -64, 64) ||
      !inRange(y, -64, 64) ||
      !inRange(spread, -64, 64) ||
      !inRange(blur, 0, 128)
    ) {
      report("Shadow offsets and spread are whole numbers from -64 to 64, blur 0 to 128.");
      return null;
    }
    const color = readColor(layer.color);
    if (!color.ok) {
      report(`${color.reason}. The shadow is ignored.`);
      return null;
    }
    parts.push(
      `${String(x)}px ${String(y)}px ${String(blur)}px ${String(spread)}px ${formatOklch(color.color)}`,
    );
  }
  return parts.length === 0 ? "none" : parts.join(", ");
}

/**
 * The paired theme of `theme`: the theme its `pair` names, when that theme
 * names it back and has the other scheme. Null otherwise.
 */
export function themePair(library: ThemeLibrary, theme: ThemeEntry): ThemeEntry | null {
  if (typeof theme.pair !== "string") return null;
  const other = library.get(theme.pair);
  if (!other || other.id === theme.id || other.scheme === theme.scheme) return null;
  return other.pair === theme.id ? other : null;
}

/** Warnings for a `pair` that does not count. */
function pairIssues(library: ThemeLibrary, theme: ThemeEntry, issues: ThemeIssue[]): void {
  if (theme.pair === undefined) return;
  const at = (message: string) =>
    issues.push({ severity: "warning", message, themeId: theme.id, path: "pair" });
  const id: unknown = theme.pair;
  const other = typeof id === "string" ? library.get(id) : undefined;
  if (!other) {
    at(`Pair ${quote(id)} is not a theme. The pair is ignored.`);
  } else if (other.id === theme.id) {
    at("A theme cannot pair with itself. The pair is ignored.");
  } else if (other.scheme === theme.scheme) {
    at(`${other.name} is a ${other.scheme} theme too. A pair joins a dark and a light theme.`);
  } else if (other.pair !== theme.id) {
    at(`${other.name} does not pair back with this theme. Set its pair to ${theme.id}.`);
  }
}

type FontReport = (path: string, severity: ThemeIssueSeverity, message: string) => void;

function numberIn(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

/** Features of a surface in our form, or null when the list is not usable at all. */
function readFeatures(value: unknown, path: string, report: FontReport): string[] | null {
  if (!Array.isArray(value)) {
    report(path, "error", "Features are a list of tags, such as ss01 or cv02=3. They are ignored.");
    return null;
  }
  if (value.length > THEME_FONT_FEATURES_MAX) {
    report(path, "error", `At most ${THEME_FONT_FEATURES_MAX} features. They are ignored.`);
    return null;
  }
  const features: FontFeature[] = [];
  // An empty list clears the inherited features. A list of only bad tags
  // keeps them.
  value.forEach((text: unknown, index) => {
    const feature = parseFontFeature(text);
    if (feature) features.push(feature);
    else {
      report(
        `${path}[${index}]`,
        "error",
        `Not a font feature: ${quote(text)}. A tag is four lower case letters or digits, with an optional =N from 0 to 99.`,
      );
    }
  });
  if (value.length > 0 && features.length === 0) return null;
  return normalizeFontFeatures(features);
}

/** Merge one surface of a theme's `fonts` into `font`, field by field. */
function readSurfaceFont(
  surface: FontSurface,
  value: unknown,
  font: CompiledFont,
  report: FontReport,
): void {
  const base = `fonts.${surface}`;
  if (!isRecord(value)) {
    report(
      base,
      "error",
      typeof value === "string"
        ? `A font is an object now, such as { "family": ${quote(value)} }. It is ignored.`
        : "Expected an object. It is ignored.",
    );
    return;
  }
  const allowed = new Set<string>(FONT_SURFACE_FIELDS[surface]);
  for (const [key, field] of Object.entries(value)) {
    const path = `${base}.${key}`;
    if (!allowed.has(key)) {
      report(path, "warning", `The ${surface} font has no field ${quote(key)}. It is ignored.`);
      continue;
    }
    switch (key as FontField) {
      case "family": {
        const parsed = parseFontFamily(field);
        if (parsed.ok) font.family = parsed.value.css;
        else report(path, "error", `${parsed.reason}. The inherited font is used.`);
        break;
      }
      case "weight":
      case "boldWeight":
        if (isFontWeight(field)) font[key as "weight" | "boldWeight"] = field;
        else report(path, "error", `Weight is 100 to 900 in steps of 100, not ${quote(field)}.`);
        break;
      case "size":
        if (numberIn(field, THEME_FONT_SIZE_MIN, THEME_FONT_SIZE_MAX))
          font.size = roundTo(field, 2);
        else {
          report(
            path,
            "error",
            `Size is ${THEME_FONT_SIZE_MIN} to ${THEME_FONT_SIZE_MAX} px, not ${quote(field)}.`,
          );
        }
        break;
      case "lineHeight":
        if (numberIn(field, THEME_LINE_HEIGHT_MIN, THEME_LINE_HEIGHT_MAX)) {
          font.lineHeight = roundTo(field, 3);
        } else {
          report(
            path,
            "error",
            `Line height is ${THEME_LINE_HEIGHT_MIN} to ${THEME_LINE_HEIGHT_MAX}, not ${quote(field)}.`,
          );
        }
        break;
      case "letterSpacing":
        if (numberIn(field, THEME_LETTER_SPACING_MIN, THEME_LETTER_SPACING_MAX)) {
          font.letterSpacing = roundTo(field, 3) || 0;
        } else {
          report(
            path,
            "error",
            `Letter spacing is ${THEME_LETTER_SPACING_MIN} to ${THEME_LETTER_SPACING_MAX} em, not ${quote(field)}.`,
          );
        }
        break;
      case "ligatures":
        if (typeof field === "boolean") font.ligatures = field;
        else report(path, "error", `Ligatures is true or false, not ${quote(field)}.`);
        break;
      case "features": {
        const features = readFeatures(field, path, report);
        if (features) font.features = features;
        break;
      }
    }
  }
}

/** The first named family of a font list, lower case, or null. */
function leadFamilyName(list: string | undefined): string | null {
  if (list === undefined) return null;
  const parsed = parseFontFamily(list);
  if (!parsed.ok) return null;
  // Our CSS quotes names and leaves generic families bare.
  const first = parsed.value.css.split(", ").find((part) => part.startsWith('"'));
  return first ? first.slice(1, -1).toLowerCase() : null;
}

/**
 * True when a family the user picked puts another face on a surface than
 * the one it shows. Features chosen for that face are dropped then, since
 * tags such as `ss01` mean something else in another font.
 */
function replacesFace(css: string, shown: string): boolean {
  return leadFamilyName(css) !== leadFamilyName(shown);
}

/** Apply the user's text and layout settings over the theme's values. */
function applySettingOverrides(
  fonts: CompiledFonts,
  layout: CompiledLayout,
  settings: ThemeSettingOverrides,
): void {
  const code = settings.codeFamily === undefined ? null : parseFontFamily(settings.codeFamily);
  if (code?.ok) {
    if (replacesFace(code.value.css, fonts.code.family ?? DEFAULT_FONT_STACKS.code)) {
      fonts.code.features = [];
      // The chrome follows the code face while no one sets it apart, so
      // its features were chosen for the old face too.
      if (fonts.chrome.family === undefined) fonts.chrome.features = [];
    }
    fonts.code.family = code.value.css;
  }
  if (numberIn(settings.codeLineHeight, THEME_LINE_HEIGHT_MIN, THEME_LINE_HEIGHT_MAX)) {
    fonts.code.lineHeight = roundTo(settings.codeLineHeight, 3);
  }
  if (numberIn(settings.codeLetterSpacing, THEME_LETTER_SPACING_MIN, THEME_LETTER_SPACING_MAX)) {
    fonts.code.letterSpacing = roundTo(settings.codeLetterSpacing, 3) || 0;
  }
  if (typeof settings.codeLigatures === "boolean") fonts.code.ligatures = settings.codeLigatures;
  const face =
    settings.interfaceFamily === undefined ? null : parseFontFamily(settings.interfaceFamily);
  if (face?.ok) {
    const chrome = fonts.chrome.family ?? fonts.code.family ?? DEFAULT_FONT_STACKS.code;
    if (replacesFace(face.value.css, chrome)) fonts.chrome.features = [];
    if (replacesFace(face.value.css, fonts.sans.family ?? DEFAULT_FONT_STACKS.sans)) {
      fonts.sans.features = [];
    }
    fonts.chrome.family = face.value.css;
    fonts.sans.family = face.value.css;
  }
  if (numberIn(settings.uiScale, THEME_UI_SCALE_MIN, THEME_UI_SCALE_MAX)) {
    layout.uiScale = roundTo(settings.uiScale, 3);
  }
  if (typeof settings.density === "string" && Object.hasOwn(DENSITY_SIZES, settings.density)) {
    layout.density = settings.density;
  }
}

/** Old `fonts` keys, from before fonts were per surface. */
const RETIRED_FONT_KEYS = new Set(["codeWeight", "terminalWeight"]);

/**
 * Compile one theme for one scheme. `id` must be in the library. An unknown
 * id compiles the tmuxde theme of the scheme.
 */
export function compileScheme(
  library: ThemeLibrary,
  id: string,
  scheme: ThemeScheme,
  bases: BaseTokens = BASE_TOKENS,
  settings: ThemeSettingOverrides = {},
): CompiledScheme {
  const issues: ThemeIssue[] = [];
  const entry = library.get(id) ?? library.get(DEFAULT_THEME_IDS[scheme]) ?? BUILTIN_THEMES[0]!;
  const base = bases[scheme];

  const state = new Map<string, TokenValue>();
  for (const token of THEME_TOKENS) {
    const value = base[token.key];
    if (value?.alias) state.set(token.key, { alias: value.alias });
    else if (value?.color) state.set(token.key, { color: value.color });
  }
  const resolve = (key: string): Oklch => {
    let at = key;
    for (let hop = 0; hop <= MAX_ALIAS_HOPS; hop += 1) {
      const value = state.get(at);
      if (!value) break;
      if ("color" in value) return value.color;
      at = value.alias;
    }
    return base[key]?.color ?? BLACK;
  };

  const set = new Set<string>();
  const shadows: Partial<Record<ShadowName, string>> = {};
  const terminal: Partial<Record<ThemeTerminalKey, string>> = {};
  const monacoColors = new Map<string, string>();
  const monacoRules = new Map<string, CompiledMonacoRule>();
  const fonts: CompiledFonts = emptyFonts();
  const layout: CompiledLayout = { ...DEFAULT_LAYOUT };

  const chain = resolveChain(library, entry, issues);
  pairIssues(library, entry, issues);

  // Palette first, root to child, so the child's keys win. Every reference
  // below reads the merged palette, parents' references included.
  const palette = new Map<string, Oklch>();
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const theme = chain[index]!;
    const block: unknown = theme.palette;
    if (block === undefined) continue;
    const report = (path: string, message: string) =>
      issues.push({ severity: "error", message, themeId: theme.id, path });
    if (!isRecord(block)) {
      report("palette", "Expected an object. It is ignored.");
      continue;
    }
    for (const [key, text] of Object.entries(block)) {
      const path = `palette.${key}`;
      if (!THEME_PALETTE_KEY_PATTERN.test(key)) {
        report(path, `Not a palette key: ${quote(key)}. It is ignored.`);
        continue;
      }
      if (isColorReference(text)) {
        report(path, "A palette color is a color, not a reference. The inherited value is used.");
        continue;
      }
      const color = parseColor(text);
      if (color) palette.set(key, color);
      else report(path, `Not a color: ${quote(text)}. The inherited value is used.`);
    }
  }
  const readColor = (text: unknown) => resolveThemeColor(text, palette);

  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const theme = chain[index]!;
    const report = (path: string, severity: ThemeIssueSeverity, message: string) =>
      issues.push({ severity, message, themeId: theme.id, path });
    const objectAt = (path: string, value: unknown): Record<string, unknown> | null => {
      if (value === undefined) return null;
      if (isRecord(value)) return value;
      report(path, "error", "Expected an object. It is ignored.");
      return null;
    };

    // Seeds first, so the theme's own colors win over what they derive.
    const seedBlock = objectAt("seeds", theme.seeds);
    if (seedBlock) {
      const seeds: Seeds = {};
      for (const [name, text] of Object.entries(seedBlock)) {
        if (name !== "background" && name !== "foreground" && name !== "accent") {
          report(`seeds.${name}`, "warning", `Unknown seed ${name}. It is ignored.`);
          continue;
        }
        const color = readColor(text);
        if (color.ok) seeds[name] = color.color;
        else report(`seeds.${name}`, "error", `${color.reason}. The seed is ignored.`);
      }
      const light = seeds.background ? seeds.background.l >= 0.5 : scheme === "light";
      if (light !== (scheme === "light")) {
        report(
          "seeds.background",
          "warning",
          `A ${light ? "light" : "dark"} background in a ${scheme} theme. Derived surfaces may read poorly.`,
        );
      }
      for (const [key, color] of deriveSeeds(seeds, resolve, scheme)) {
        state.set(key, { color });
        set.add(key);
      }
    }

    const colorBlock = objectAt("colors", theme.colors);
    if (colorBlock) {
      for (const [key, text] of Object.entries(colorBlock)) {
        const path = `colors.${key}`;
        const token = tokenByKey(key);
        if (!token) {
          report(path, "warning", `Unknown token ${quote(key)}. It is ignored.`);
          continue;
        }
        if (token.kind !== "color") {
          report(path, "error", `${key} is a shadow. Set it under shadows.`);
          continue;
        }
        const color = readColor(text);
        if (!color.ok) {
          report(path, "error", `${color.reason}. The inherited value is used.`);
          continue;
        }
        state.set(key, { color: color.color });
        set.add(key);
      }
    }

    // The tmuxde blocks are the palette derived from tokens.css. Inherited,
    // they would pin it, so a child's colors would not reach its terminal.
    const terminalBlock = objectAt("terminal", theme.terminal);
    if (terminalBlock && (index === 0 || !isTmuxdeThemeId(theme.id))) {
      const known = new Set<string>(THEME_TERMINAL_KEYS);
      for (const [key, text] of Object.entries(terminalBlock)) {
        const path = `terminal.${key}`;
        if (!known.has(key)) {
          report(path, "warning", `Unknown terminal color ${quote(key)}. It is ignored.`);
          continue;
        }
        const color = readColor(text);
        if (color.ok) {
          terminal[key as ThemeTerminalKey] = toHex(color.color, color.color.alpha < 1);
        } else report(path, "error", `${color.reason}. The inherited value is used.`);
      }
    }

    const monacoBlock = objectAt("monaco", theme.monaco);
    if (monacoBlock) {
      for (const key of Object.keys(monacoBlock)) {
        if (key !== "colors" && key !== "rules") {
          report(`monaco.${key}`, "warning", `Unknown field ${quote(key)}. It is ignored.`);
        }
      }
      const monacoColorBlock = objectAt("monaco.colors", monacoBlock.colors);
      for (const [key, text] of Object.entries(monacoColorBlock ?? {})) {
        const path = `monaco.colors.${key}`;
        if (!THEME_MONACO_COLOR_KEY_PATTERN.test(key)) {
          report(path, "error", `Not a Monaco color id: ${quote(key)}. It is ignored.`);
          continue;
        }
        const color = readColor(text);
        if (color.ok) monacoColors.set(key, toHex(color.color, color.color.alpha < 1));
        else report(path, "error", `${color.reason}. It is ignored.`);
      }
      const rules: unknown = monacoBlock.rules;
      if (rules !== undefined && !Array.isArray(rules)) {
        report("monaco.rules", "error", "Expected a list of rules. They are ignored.");
      }
      (Array.isArray(rules) ? rules : []).forEach((rule: unknown, ruleIndex) => {
        const path = `monaco.rules[${ruleIndex}]`;
        if (!isRecord(rule) || typeof rule.token !== "string") {
          report(path, "error", "A rule needs a token. It is ignored.");
          return;
        }
        if (!THEME_MONACO_TOKEN_PATTERN.test(rule.token)) {
          report(
            `${path}.token`,
            "error",
            `Not a Monaco token: ${quote(rule.token)}. It is ignored.`,
          );
          return;
        }
        const out: CompiledMonacoRule = { token: rule.token };
        for (const field of ["foreground", "background"] as const) {
          if (rule[field] === undefined) continue;
          const color = readColor(rule[field]);
          if (color.ok) out[field] = toHex(color.color);
          else report(`${path}.${field}`, "error", `${color.reason}. It is ignored.`);
        }
        if (rule.fontStyle !== undefined) {
          if (typeof rule.fontStyle === "string" && THEME_FONT_STYLE_PATTERN.test(rule.fontStyle)) {
            out.fontStyle = rule.fontStyle;
          } else {
            report(`${path}.fontStyle`, "error", `Not a font style: ${quote(rule.fontStyle)}.`);
          }
        }
        // A rule for the same token in a child replaces the parent's.
        monacoRules.delete(out.token);
        monacoRules.set(out.token, out);
      });
    }

    const fontBlock = objectAt("fonts", theme.fonts);
    for (const [key, value] of Object.entries(fontBlock ?? {})) {
      const path = `fonts.${key}`;
      if ((FONT_SURFACES as readonly string[]).includes(key)) {
        readSurfaceFont(key as FontSurface, value, fonts[key as FontSurface], report);
      } else if (RETIRED_FONT_KEYS.has(key)) {
        report(
          path,
          "warning",
          `${key} is now ${key === "codeWeight" ? "code" : "terminal"}.weight. It is ignored.`,
        );
      } else {
        report(path, "warning", `Unknown font field ${quote(key)}. It is ignored.`);
      }
    }

    const layoutBlock = objectAt("layout", theme.layout);
    for (const [key, value] of Object.entries(layoutBlock ?? {})) {
      const path = `layout.${key}`;
      if (key === "density") {
        if (typeof value === "string" && Object.hasOwn(DENSITY_SIZES, value)) {
          layout.density = value as ThemeDensity;
        } else
          report(path, "error", `Density is compact, default or comfortable, not ${quote(value)}.`);
      } else if (key === "uiScale") {
        if (numberIn(value, THEME_UI_SCALE_MIN, THEME_UI_SCALE_MAX)) {
          layout.uiScale = roundTo(value, 3);
        } else {
          report(
            path,
            "error",
            `UI scale is a number from ${THEME_UI_SCALE_MIN} to ${THEME_UI_SCALE_MAX}, not ${quote(value)}.`,
          );
        }
      } else if (key === "radius") {
        if (numberIn(value, THEME_RADIUS_MIN, THEME_RADIUS_MAX)) layout.radius = roundTo(value, 3);
        else {
          report(
            path,
            "error",
            `Radius is a number from ${THEME_RADIUS_MIN} to ${THEME_RADIUS_MAX}, not ${quote(value)}.`,
          );
        }
      } else if (key === "borderWidth") {
        if (value === 1 || value === 2) layout.borderWidth = value;
        else report(path, "error", `Border width is 1 or 2, not ${quote(value)}.`);
      } else if (key === "focusWidth") {
        if (
          Number.isInteger(value) &&
          numberIn(value, THEME_FOCUS_WIDTH_MIN, THEME_FOCUS_WIDTH_MAX)
        ) {
          layout.focusWidth = value;
        } else {
          report(
            path,
            "error",
            `Focus width is a whole number from ${THEME_FOCUS_WIDTH_MIN} to ${THEME_FOCUS_WIDTH_MAX}, not ${quote(value)}.`,
          );
        }
      } else if (key === "corners") {
        report(
          path,
          "warning",
          `Corners are now radius: ${RADIUS_PRESETS.square} square, ${RADIUS_PRESETS.default} default, ${RADIUS_PRESETS.round} round. It is ignored.`,
        );
      } else {
        report(path, "warning", `Unknown layout field ${quote(key)}. It is ignored.`);
      }
    }

    const shadowBlock = objectAt("shadows", theme.shadows);
    for (const [key, value] of Object.entries(shadowBlock ?? {})) {
      const path = `shadows.${key}`;
      if (key !== "ambient" && key !== "float") {
        report(path, "warning", `Unknown shadow ${quote(key)}. It is ignored.`);
        continue;
      }
      const css = shadowCss(value, readColor, (message) => report(path, "error", message));
      if (css !== null) shadows[key] = css;
    }
  }

  const vars: Record<string, string> = {};
  const overrides: Record<string, string> = {};
  const fineOverrides: Record<string, string> = {};
  const colors: Record<string, Oklch> = {};
  const hex: Record<string, string> = {};

  for (const token of THEME_TOKENS) {
    const baseValue = base[token.key];
    if (token.kind === "color") {
      const color = resolve(token.key);
      const text = formatOklch(color);
      colors[token.key] = color;
      hex[token.key] = toHex(color, color.alpha < 1);
      vars[token.cssVar] = text;
      vars[`--color-${token.cssVar.slice(2)}`] = text;
      if (set.has(token.key) && (!baseValue || baseValue.alias || baseValue.value !== text)) {
        overrides[token.cssVar] = text;
      }
      continue;
    }
    const own = shadows[token.key.slice("shadow.".length) as ShadowName];
    vars[token.cssVar] = own ?? baseValue?.value ?? "none";
    if (own !== undefined && own !== baseValue?.value) overrides[token.cssVar] = own;
  }

  // The user's settings win over the theme. They go into the CSS below like
  // theme values, so the pre paint cache holds them too.
  applySettingOverrides(fonts, layout, settings);

  const density = DENSITY_SIZES[layout.density];
  const scale = String(layout.uiScale);
  Object.assign(vars, {
    [LAYOUT_VARS.uiScale]: scale,
    [LAYOUT_VARS.row]: density.row,
    [LAYOUT_VARS.control]: density.control,
    [LAYOUT_VARS.bar]: density.bar,
    [LAYOUT_VARS.radiusScale]: String(layout.radius),
    [LAYOUT_VARS.borderWidth]: `${String(layout.borderWidth)}px`,
    [LAYOUT_VARS.focusWidth]: `${String(layout.focusWidth)}px`,
  });
  if (layout.uiScale !== 1) overrides[LAYOUT_VARS.uiScale] = scale;
  if (layout.density !== "default") {
    // Compact rows are too small for a finger. They apply under a fine pointer only.
    const target = layout.density === "compact" ? fineOverrides : overrides;
    target[LAYOUT_VARS.row] = density.row;
    target[LAYOUT_VARS.control] = density.control;
    target[LAYOUT_VARS.bar] = density.bar;
  }
  if (layout.radius !== DEFAULT_LAYOUT.radius) {
    overrides[LAYOUT_VARS.radiusScale] = String(layout.radius);
  }
  if (layout.borderWidth !== DEFAULT_LAYOUT.borderWidth) {
    overrides[LAYOUT_VARS.borderWidth] = `${String(layout.borderWidth)}px`;
  }
  if (layout.focusWidth !== DEFAULT_LAYOUT.focusWidth) {
    overrides[LAYOUT_VARS.focusWidth] = `${String(layout.focusWidth)}px`;
  }

  // Fonts: set fields override, unset ones keep today's CSS. A scoped
  // preview resets every unset field to `initial`, so CSS falls back to
  // today's value there too, not to the theme on the page.
  for (const surface of FONT_SURFACES) {
    const own = fontCssVars(surface, fonts[surface]);
    Object.assign(overrides, own);
    for (const name of Object.values(fontVars(surface))) vars[name] = own[name] ?? "initial";
  }
  // The family is always written into a preview. Chrome follows the code
  // face until a theme sets it apart.
  vars[fontVars("code").family] = fonts.code.family ?? DEFAULT_FONT_STACKS.code;
  vars[fontVars("chrome").family] =
    fonts.chrome.family ?? fonts.code.family ?? DEFAULT_FONT_STACKS.code;
  vars[fontVars("sans").family] = fonts.sans.family ?? DEFAULT_FONT_STACKS.sans;
  vars[fontVars("terminal").family] = fonts.terminal.family ?? DEFAULT_FONT_STACKS.terminal;

  const terminalPalette = { name: entry.name } as TerminalTheme;
  for (const key of THEME_TERMINAL_KEYS) {
    const source = DERIVED_PALETTE[scheme][key];
    const fixed = source.startsWith("oklch(") ? parseColor(source) : null;
    terminalPalette[key] = terminal[key] ?? toHex(fixed ?? resolve(source));
  }
  const pair = themePair(library, entry);

  return {
    scheme,
    themeId: entry.id,
    name: entry.name,
    vars,
    overrides,
    fineOverrides,
    colors,
    hex,
    palette: Object.fromEntries(palette),
    ...(pair ? { pair: pair.id } : {}),
    terminal: terminalPalette,
    monaco: { colors: Object.fromEntries(monacoColors), rules: [...monacoRules.values()] },
    fonts,
    layout,
    issues,
  };
}

function declarations(values: Record<string, string>): string {
  return Object.entries(values)
    .map(([name, value]) => `${name}:${value}`)
    .join(";");
}

/** CSS text for compiled schemes. Empty when nothing differs from `tokens.css`. */
export function themeCss(schemes: readonly CompiledScheme[]): string {
  const rules: string[] = [];
  for (const compiled of schemes) {
    const body = declarations(compiled.overrides);
    if (body) rules.push(`:root.${compiled.scheme}{${body}}`);
  }
  for (const compiled of schemes) {
    const body = declarations(compiled.fineOverrides);
    if (body) rules.push(`@media (pointer: fine){:root.${compiled.scheme}{${body}}}`);
  }
  for (const compiled of schemes) {
    if (compiled.layout.uiScale === 1) continue;
    rules.push(
      `@media (pointer: coarse){:root.${compiled.scheme} ${COARSE_INPUTS}{font-size:max(1rem,1em)}}`,
    );
  }
  return rules.join("\n");
}

/** Status bar color of a compiled scheme. Today's value while `surface.base` is the base one. */
function metaColor(compiled: CompiledScheme): string {
  const surface = compiled.colors["surface.base"];
  if (!surface || compiled.overrides["--surface-base"] === undefined) {
    return DEFAULT_THEME_META[compiled.scheme];
  }
  return toHex(surface);
}

export interface CompileInput {
  /** User themes from `themes.json`. */
  themes?: readonly ThemeEntry[];
  /** Theme id for the dark scheme. Default `tmuxdeDark`. */
  darkTheme?: string;
  /** Theme id for the light scheme. Default `tmuxdeLight`. */
  lightTheme?: string;
  /** A draft shown in place of the theme of its scheme. */
  preview?: ThemeEntry | null;
  /** The library of `themes` and `preview`, when the caller built it already. */
  library?: ThemeLibrary;
  /** Text and layout settings the user set. They win over both themes. */
  settings?: ThemeSettingOverrides;
}

/**
 * The selected theme for `scheme`, or the tmuxde theme of that scheme with
 * an issue when the selection is unknown or of the other scheme.
 */
function selectedId(
  library: ThemeLibrary,
  scheme: ThemeScheme,
  requested: string | undefined,
  preview: ThemeEntry | null,
  issues: ThemeIssue[],
): string {
  const fallback = DEFAULT_THEME_IDS[scheme];
  if (preview && preview.scheme === scheme && library.get(preview.id) === preview) {
    return preview.id;
  }
  if (requested === undefined || requested === fallback) return fallback;
  const path = scheme === "dark" ? "darkTheme" : "lightTheme";
  const fallbackName = library.get(fallback)?.name ?? fallback;
  const entry = library.get(requested);
  if (!entry) {
    issues.push({
      severity: "warning",
      path,
      message: `Theme ${quote(requested)} is not available. ${fallbackName} is used.`,
    });
    return fallback;
  }
  if (entry.scheme !== scheme) {
    issues.push({
      severity: "warning",
      path,
      message: `${entry.name} is a ${entry.scheme} theme. ${fallbackName} is used for ${scheme}.`,
    });
    return fallback;
  }
  return requested;
}

function withoutRepeats(issues: readonly ThemeIssue[]): ThemeIssue[] {
  const seen = new Set<string>();
  return issues.filter((issue) => {
    const key = JSON.stringify([issue.severity, issue.themeId, issue.path, issue.message]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Compile the selected dark and light themes into one CSS text and its metadata. */
export function compileThemes(
  input: CompileInput = {},
  bases: BaseTokens = BASE_TOKENS,
): CompiledThemes {
  const preview = input.preview ?? null;
  const library = input.library ?? createThemeLibrary(input.themes, preview);
  const issues: ThemeIssue[] = [...library.issues];
  const dark = compileScheme(
    library,
    selectedId(library, "dark", input.darkTheme, preview, issues),
    "dark",
    bases,
    input.settings,
  );
  const light = compileScheme(
    library,
    selectedId(library, "light", input.lightTheme, preview, issues),
    "light",
    bases,
    input.settings,
  );
  return {
    dark,
    light,
    css: themeCss([dark, light]),
    meta: { dark: metaColor(dark), light: metaColor(light) },
    issues: withoutRepeats([...issues, ...dark.issues, ...light.issues]),
  };
}

/**
 * The terminal palette for a `terminal.theme` value. `tmuxde` is the app
 * theme's palette in that scheme. Another value is a named palette from
 * `terminalThemes.ts`, then a theme id from the library. Anything else
 * falls back to the app theme's palette.
 */
export function resolveTerminalPalette(
  name: string,
  scheme: ThemeScheme,
  compiled: Pick<CompiledThemes, "dark" | "light">,
  library: ThemeLibrary,
  bases: BaseTokens = BASE_TOKENS,
): TerminalTheme {
  if (name === DEFAULT_TERMINAL_THEME) return compiled[scheme].terminal;
  if (Object.hasOwn(terminalThemes, name)) return terminalThemes[name]!;
  const theme = library.get(name);
  if (theme) {
    if (compiled[theme.scheme].themeId === theme.id) return compiled[theme.scheme].terminal;
    return compileScheme(library, theme.id, theme.scheme, bases).terminal;
  }
  return compiled[scheme].terminal;
}
