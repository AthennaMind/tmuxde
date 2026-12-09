import {
  THEME_FONT_STYLE_PATTERN,
  THEME_ID_PATTERN,
  THEME_MONACO_COLOR_KEY_PATTERN,
  THEME_MONACO_TOKEN_PATTERN,
  THEME_TERMINAL_KEYS,
  THEME_UI_SCALE_MAX,
  THEME_UI_SCALE_MIN,
  type ThemeCorners,
  type ThemeDensity,
  type ThemeEntry,
  type ThemeFontWeight,
  type ThemeScheme,
  type ThemeTerminalKey,
} from "@/protocol";
import {
  DEFAULT_TERMINAL_THEME,
  terminalThemes,
  type TerminalTheme,
} from "@/features/terminal/terminalThemes";
import { formatOklch, parseColor, toHex, type Oklch } from "@/shared/color";
import { DEFAULT_THEME_META, type ThemeMeta } from "@/theme/themeTokens";
import { BASE_TOKENS, type BaseTokens } from "./baseTokens";
import { BUILTIN_THEMES, DEFAULT_THEME_IDS, isTmuxdeThemeId } from "./builtinThemes";
import { deriveSeeds, type Seeds } from "./deriveSeeds";
import { parseFontFamily } from "./fontFamily";
import { THEME_TOKENS, tokenByKey } from "./tokenRegistry";

/**
 * Compile themes into CSS variables, terminal palettes and a Monaco block.
 *
 * Pure: no DOM, no storage. Every theme is untrusted input. Each value is
 * parsed and written back in our own form, and a bad value becomes an issue
 * while its token keeps the inherited value. A broken theme never breaks the
 * app.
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

export interface CompiledFonts {
  /** CSS font family lists in our own quoted form. Unset means the default. */
  chrome?: string;
  sans?: string;
  code?: string;
  terminal?: string;
  codeWeight?: ThemeFontWeight;
  terminalWeight?: ThemeFontWeight;
}

export interface CompiledLayout {
  density: ThemeDensity;
  corners: ThemeCorners;
  uiScale: number;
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
  /** Terminal palette as hex: the theme's block over a palette derived from its tokens. */
  terminal: TerminalTheme;
  monaco: CompiledMonaco;
  fonts: CompiledFonts;
  layout: CompiledLayout;
  issues: ThemeIssue[];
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

/** Variables the engine writes beyond the color tokens. `tokens.css` reads each with a fallback. */
export const LAYOUT_VARS = {
  uiScale: "--ui-scale",
  row: "--ui-row",
  control: "--ui-control",
  bar: "--ui-bar",
  radius: "--radius",
  radiusControl: "--ui-radius-control",
  radiusPanel: "--ui-radius-panel",
  fontChrome: "--ui-font-chrome",
  fontSans: "--ui-font-sans",
  fontCode: "--ui-font-code",
} as const;

/** Row, control and bar heights. The touch target stays 2.75rem in every density. */
export const DENSITY_SIZES: Readonly<
  Record<ThemeDensity, { row: string; control: string; bar: string }>
> = {
  compact: { row: "1.5rem", control: "1.75rem", bar: "2.5rem" },
  default: { row: "1.75rem", control: "2rem", bar: "2.75rem" },
  comfortable: { row: "2rem", control: "2.25rem", bar: "3rem" },
};

export const CORNER_RADII: Readonly<
  Record<ThemeCorners, { radius: string; control: string; panel: string }>
> = {
  square: { radius: "0rem", control: "0rem", panel: "0rem" },
  default: { radius: "0.625rem", control: "0.375rem", panel: "0.5rem" },
  round: { radius: "0.875rem", control: "0.5rem", panel: "0.75rem" },
};

/** Today's font stacks. The code stack is also the chrome stack. */
export const DEFAULT_FONT_STACKS = {
  code: '"Cascadia Code", "IBM Plex Mono", ui-monospace, SFMono-Regular, monospace',
  sans: '"IBM Plex Sans", ui-sans-serif, system-ui, sans-serif',
} as const;

const FONT_WEIGHTS = new Set<number>([400, 500, 600, 700]);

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

function shadowCss(layers: unknown, report: (message: string) => void): string | null {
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
    const color = parseColor(layer.color);
    if (!color) {
      report(`Not a color: ${quote(layer.color)}. The shadow is ignored.`);
      return null;
    }
    parts.push(
      `${String(x)}px ${String(y)}px ${String(blur)}px ${String(spread)}px ${formatOklch(color)}`,
    );
  }
  return parts.length === 0 ? "none" : parts.join(", ");
}

/**
 * Compile one theme for one scheme. `id` must be in the library. An unknown
 * id compiles the tmuxde theme of the scheme.
 */
export function compileScheme(
  library: ThemeLibrary,
  id: string,
  scheme: ThemeScheme,
  bases: BaseTokens = BASE_TOKENS,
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
  const fonts: CompiledFonts = {};
  const layout: CompiledLayout = { density: "default", corners: "default", uiScale: 1 };

  const chain = resolveChain(library, entry, issues);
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
        const color = parseColor(text);
        if (color) seeds[name] = color;
        else report(`seeds.${name}`, "error", `Not a color: ${quote(text)}. The seed is ignored.`);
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
        const color = parseColor(text);
        if (!color) {
          report(path, "error", `Not a color: ${quote(text)}. The inherited value is used.`);
          continue;
        }
        state.set(key, { color });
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
        const color = parseColor(text);
        if (color) terminal[key as ThemeTerminalKey] = toHex(color, color.alpha < 1);
        else report(path, "error", `Not a color: ${quote(text)}. The inherited value is used.`);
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
        const color = parseColor(text);
        if (color) monacoColors.set(key, toHex(color, color.alpha < 1));
        else report(path, "error", `Not a color: ${quote(text)}. It is ignored.`);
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
          const color = parseColor(rule[field]);
          if (color) out[field] = toHex(color);
          else
            report(
              `${path}.${field}`,
              "error",
              `Not a color: ${quote(rule[field])}. It is ignored.`,
            );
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
      if (key === "chrome" || key === "sans" || key === "code" || key === "terminal") {
        const parsed = parseFontFamily(value);
        if (parsed.ok) fonts[key] = parsed.value.css;
        else report(path, "error", `${parsed.reason}. The inherited font is used.`);
      } else if (key === "codeWeight" || key === "terminalWeight") {
        if (typeof value === "number" && FONT_WEIGHTS.has(value)) {
          fonts[key] = value as ThemeFontWeight;
        } else {
          report(path, "error", `Weight must be 400, 500, 600 or 700, not ${quote(value)}.`);
        }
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
      } else if (key === "corners") {
        if (typeof value === "string" && Object.hasOwn(CORNER_RADII, value)) {
          layout.corners = value as ThemeCorners;
        } else report(path, "error", `Corners are square, default or round, not ${quote(value)}.`);
      } else if (key === "uiScale") {
        if (
          typeof value === "number" &&
          Number.isFinite(value) &&
          value >= THEME_UI_SCALE_MIN &&
          value <= THEME_UI_SCALE_MAX
        ) {
          layout.uiScale = Math.round(value * 1000) / 1000;
        } else {
          report(
            path,
            "error",
            `UI scale is a number from ${THEME_UI_SCALE_MIN} to ${THEME_UI_SCALE_MAX}, not ${quote(value)}.`,
          );
        }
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
      const css = shadowCss(value, (message) => report(path, "error", message));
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

  const density = DENSITY_SIZES[layout.density];
  const corners = CORNER_RADII[layout.corners];
  const scale = String(layout.uiScale);
  Object.assign(vars, {
    [LAYOUT_VARS.uiScale]: scale,
    [LAYOUT_VARS.row]: density.row,
    [LAYOUT_VARS.control]: density.control,
    [LAYOUT_VARS.bar]: density.bar,
    [LAYOUT_VARS.radius]: corners.radius,
    [LAYOUT_VARS.radiusControl]: corners.control,
    [LAYOUT_VARS.radiusPanel]: corners.panel,
    [LAYOUT_VARS.fontCode]: fonts.code ?? DEFAULT_FONT_STACKS.code,
    // Chrome follows the code face until a theme sets it apart.
    [LAYOUT_VARS.fontChrome]: fonts.chrome ?? fonts.code ?? DEFAULT_FONT_STACKS.code,
    [LAYOUT_VARS.fontSans]: fonts.sans ?? DEFAULT_FONT_STACKS.sans,
  });
  if (layout.uiScale !== 1) overrides[LAYOUT_VARS.uiScale] = scale;
  if (layout.density !== "default") {
    // Compact rows are too small for a finger. They apply under a fine pointer only.
    const target = layout.density === "compact" ? fineOverrides : overrides;
    target[LAYOUT_VARS.row] = density.row;
    target[LAYOUT_VARS.control] = density.control;
    target[LAYOUT_VARS.bar] = density.bar;
  }
  if (layout.corners !== "default") {
    overrides[LAYOUT_VARS.radius] = corners.radius;
    overrides[LAYOUT_VARS.radiusControl] = corners.control;
    overrides[LAYOUT_VARS.radiusPanel] = corners.panel;
  }
  if (fonts.code) overrides[LAYOUT_VARS.fontCode] = fonts.code;
  if (fonts.chrome) overrides[LAYOUT_VARS.fontChrome] = fonts.chrome;
  if (fonts.sans) overrides[LAYOUT_VARS.fontSans] = fonts.sans;

  const palette = { name: entry.name } as TerminalTheme;
  for (const key of THEME_TERMINAL_KEYS) {
    const source = DERIVED_PALETTE[scheme][key];
    const fixed = source.startsWith("oklch(") ? parseColor(source) : null;
    palette[key] = terminal[key] ?? toHex(fixed ?? resolve(source));
  }

  return {
    scheme,
    themeId: entry.id,
    name: entry.name,
    vars,
    overrides,
    fineOverrides,
    colors,
    hex,
    terminal: palette,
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
  );
  const light = compileScheme(
    library,
    selectedId(library, "light", input.lightTheme, preview, issues),
    "light",
    bases,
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
