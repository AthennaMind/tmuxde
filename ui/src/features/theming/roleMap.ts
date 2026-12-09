import { THEME_TERMINAL_KEYS, type ThemeScheme, type ThemeTerminalKey } from "@/protocol";
import { parseColor, type Oklch } from "@/shared/color";
import { BASE_TOKENS, type BaseTokens } from "./baseTokens";
import {
  formatColorReference,
  parseColorReference,
  type ColorReference,
  type ThemePaletteKey,
} from "./palette";
import { THEME_TOKENS } from "./tokenRegistry";

/**
 * Roles: which palette entry each token and terminal color takes when a
 * theme is palette driven.
 *
 * A palette is a short named list of colors. Tokens point at it with a
 * reference, `$key` or `$key/NN` with NN an alpha percent. The default role
 * map below is the tmuxde look written as references: a palette made from
 * the tmuxde seeds and mapped through it compiles close to tmuxde Dark and
 * passes every contrast pair in both schemes. `roleMap.test.ts` holds that
 * calibration.
 *
 * Pure: no DOM, no storage. Values are parsed here and written back in our
 * own form.
 */

/** Neutral palette keys: backgrounds, lines and text. */
export const NEUTRAL_KEYS = [
  "bg",
  "bgAlt",
  "surface",
  "raised",
  "line",
  "lineStrong",
  "text",
  "textMuted",
  "textFaint",
] as const satisfies readonly ThemePaletteKey[];
export type NeutralKey = (typeof NEUTRAL_KEYS)[number];

/** Hue slots of the palette, in hue order. */
export const HUE_SLOTS = [
  "red",
  "orange",
  "yellow",
  "green",
  "cyan",
  "blue",
  "purple",
  "pink",
] as const satisfies readonly ThemePaletteKey[];
export type HueSlot = (typeof HUE_SLOTS)[number];

/** Palette colors by key. */
export type Palette = Readonly<Record<string, Oklch>>;

/** `$key`, or `$key/NN` when the reference carries alpha under 100. */
export function formatPaletteRef(ref: ColorReference): string {
  return formatColorReference(ref.key, ref.alpha);
}

/**
 * The color a reference points at, or null when the palette lacks the key.
 * The reference alpha scales the entry's own alpha.
 */
export function resolvePaletteRef(palette: Palette, ref: ColorReference): Oklch | null {
  if (!Object.hasOwn(palette, ref.key)) return null;
  const color = palette[ref.key]!;
  if (ref.alpha === undefined) return color;
  return { ...color, alpha: color.alpha * (ref.alpha / 100) };
}

/** A role value: a reference resolved against the palette, or a raw color parsed. */
export function resolveRoleValue(palette: Palette, value: unknown): Oklch | null {
  const ref = parseColorReference(value);
  return ref ? resolvePaletteRef(palette, ref) : parseColor(value);
}

export interface RoleMap {
  /** Every color token key to a palette reference. */
  colors: Readonly<Record<string, ColorReference>>;
  /** Every terminal key to a palette reference. */
  terminal: Readonly<Record<ThemeTerminalKey, ColorReference>>;
}

function paletteRef(key: ThemePaletteKey, alpha?: number): ColorReference {
  return alpha === undefined ? { key } : { key, alpha };
}

/**
 * Today's tokens are opaque, so roles are opaque too, with one exception:
 * `line.subtle` is `line` at partial alpha. It is in no contrast pair, and
 * over the page it lands on today's subtle divider. Contrast math ignores
 * alpha, so a translucent role on a contrast pair would read better in the
 * report than on screen.
 */
function colorRoles(scheme: ThemeScheme): Record<string, ColorReference> {
  // Tints behind signals, active rows and diff lines. Dark tmuxde draws
  // them at the line step, light tmuxde at the sunken step.
  const tint = scheme === "dark" ? paletteRef("line") : paletteRef("bgAlt");
  const roles: Record<string, ColorReference> = {
    "surface.base": paletteRef("bg"),
    "surface.raised": paletteRef("raised"),
    "surface.panel": paletteRef("surface"),
    "surface.sunken": paletteRef("bgAlt"),
    "surface.inverse": paletteRef("text"),
    "surface.hover": paletteRef("line"),

    "line.subtle": paletteRef("line", scheme === "dark" ? 62 : 52),
    line: paletteRef("line"),
    "line.strong": paletteRef("lineStrong"),
    "line.control": paletteRef("lineStrong"),

    "text.strong": paletteRef("text"),
    text: paletteRef("text"),
    "text.muted": paletteRef("textMuted"),
    "text.subtle": paletteRef("textMuted"),
    "text.faint": paletteRef("textFaint"),
    "text.inverse": paletteRef("bg"),

    brand: paletteRef("accent"),
    "brand.hover": paletteRef("accent"),
    "brand.contrast": paletteRef("bg"),
    "brand.subtle": tint,
    "brand.fill": paletteRef("accent"),

    "signal.done": paletteRef("green"),
    "signal.blocked": paletteRef("yellow"),
    "signal.stalled": paletteRef("cyan"),
    "signal.failed": paletteRef("red"),
    "signal.agent": paletteRef("purple"),
    "signal.done.surface": tint,
    "signal.blocked.surface": tint,
    "signal.stalled.surface": tint,
    "signal.failed.surface": tint,
    "signal.agent.surface": tint,

    "focus.ring": paletteRef("accent"),
    "selection.background": paletteRef("accent"),
    "selection.foreground": paletteRef("bg"),
    "scrollbar.thumb": paletteRef("lineStrong"),
    "scrollbar.thumbHover": paletteRef("textFaint"),

    "syntax.prompt": paletteRef("accent"),
    "syntax.path": paletteRef("cyan"),
    "syntax.value": paletteRef("green"),
    "syntax.comment": paletteRef("textFaint"),
    "syntax.keyword": paletteRef("purple"),
    "syntax.flag": paletteRef("cyan"),
    "syntax.added": paletteRef("green"),
    "syntax.removed": paletteRef("red"),
    "syntax.function": paletteRef("cyan"),
    "syntax.type": paletteRef("cyan"),
    "syntax.number": paletteRef("green"),
    "syntax.constant": paletteRef("green"),
    "syntax.tag": paletteRef("cyan"),
    "syntax.attribute": paletteRef("cyan"),
    "syntax.operator": paletteRef("purple"),
    "syntax.punctuation": paletteRef("text"),

    "diff.addedLine": tint,
    "diff.removedLine": tint,
    "diff.addedText": paletteRef("green"),
    "diff.removedText": paletteRef("red"),

    "graph.lane1": paletteRef("green"),
    "graph.lane2": paletteRef("purple"),
    "graph.lane3": paletteRef("cyan"),
    "graph.lane4": paletteRef("yellow"),
    "graph.lane5": paletteRef("red"),
    "graph.lane6": paletteRef("accent"),
  };
  return roles;
}

/** The terminal side of the role map, after the tmuxde palettes in `terminalThemes.ts`. */
function terminalRoles(scheme: ThemeScheme): Record<ThemeTerminalKey, ColorReference> {
  const dark = scheme === "dark";
  return {
    foreground: paletteRef("text"),
    background: paletteRef("bg"),
    cursor: paletteRef("accent"),
    cursorAccent: paletteRef("bg"),
    selectionBackground: paletteRef("accent"),
    selectionForeground: paletteRef("bg"),
    black: dark ? paletteRef("line") : paletteRef("text"),
    red: paletteRef("red"),
    green: paletteRef("green"),
    yellow: paletteRef("yellow"),
    blue: paletteRef("blue"),
    magenta: paletteRef("purple"),
    cyan: paletteRef("cyan"),
    white: dark ? paletteRef("text") : paletteRef("line"),
    // The palette has no bright steps, so bright colors share their hue.
    brightBlack: paletteRef("textMuted"),
    brightRed: paletteRef("red"),
    brightGreen: paletteRef("green"),
    brightYellow: paletteRef("yellow"),
    brightBlue: paletteRef("blue"),
    brightMagenta: paletteRef("purple"),
    brightCyan: paletteRef("cyan"),
    brightWhite: dark ? paletteRef("text") : paletteRef("raised"),
  };
}

/** The default role map of each scheme. Shadows are not colors and have no role. */
export const DEFAULT_ROLE_MAPS: Readonly<Record<ThemeScheme, RoleMap>> = {
  dark: { colors: colorRoles("dark"), terminal: terminalRoles("dark") },
  light: { colors: colorRoles("light"), terminal: terminalRoles("light") },
};

/** Palette keys to try, in order, when a palette lacks the key a role wants. */
const FALLBACKS: Readonly<Record<ThemePaletteKey, readonly ThemePaletteKey[]>> = {
  bg: [],
  bgAlt: ["bg"],
  surface: ["raised", "bg"],
  raised: ["surface", "bg"],
  line: ["lineStrong"],
  lineStrong: ["line"],
  text: [],
  textMuted: ["text"],
  textFaint: ["textMuted", "text"],
  accent: [],
  red: ["accent"],
  orange: ["yellow", "red", "accent"],
  yellow: ["orange", "accent"],
  green: ["accent"],
  cyan: ["blue", "accent"],
  blue: ["cyan", "accent"],
  purple: ["pink", "blue", "accent"],
  pink: ["purple", "red", "accent"],
};

/** The scheme a palette reads as: dark when its `bg` is darker than mid gray, else light. */
export function paletteScheme(palette: Palette): ThemeScheme {
  const background = Object.hasOwn(palette, "bg") ? palette.bg : undefined;
  return background && background.l >= 0.5 ? "light" : "dark";
}

function pick(palette: Palette, role: ColorReference): string | null {
  const key = role.key as ThemePaletteKey;
  const keys = [key, ...(FALLBACKS[key] ?? [])];
  const found = keys.find((candidate) => Object.hasOwn(palette, candidate));
  return found === undefined ? null : formatPaletteRef({ ...role, key: found });
}

/**
 * The default role map written as references into `palette`. A role whose
 * key the palette lacks takes the nearest key it has, or is left out so
 * the token keeps its inherited value. `scheme` defaults to the scheme the
 * palette reads as.
 */
export function autoMap(
  palette: Palette,
  scheme: ThemeScheme = paletteScheme(palette),
): { colors: Record<string, string>; terminal: Record<string, string> } {
  const map = DEFAULT_ROLE_MAPS[scheme];
  const colors: Record<string, string> = {};
  const terminal: Record<string, string> = {};
  for (const [token, role] of Object.entries(map.colors)) {
    const value = pick(palette, role);
    if (value !== null) colors[token] = value;
  }
  for (const key of THEME_TERMINAL_KEYS) {
    const value = pick(palette, map.terminal[key]);
    if (value !== null) terminal[key] = value;
  }
  return { colors, terminal };
}

const BLACK: Oklch = { l: 0, c: 0, h: 0, alpha: 1 };

/** Most `var()` hops followed for a token without a value of its own. */
const MAX_ALIAS_HOPS = 8;

/**
 * Every color token resolved the way compile would for a theme with only
 * these `colors` on top of `tokens.css`: own value first, then the token a
 * base value follows, then the base color. A reference to a missing key or
 * a value that does not parse counts as unset.
 */
export function resolveTokenColors(
  palette: Palette,
  colors: Readonly<Record<string, unknown>> | undefined,
  scheme: ThemeScheme,
  bases: BaseTokens = BASE_TOKENS,
): Record<string, Oklch> {
  const base = bases[scheme];
  const own = (key: string): Oklch | null =>
    colors && Object.hasOwn(colors, key) ? resolveRoleValue(palette, colors[key]) : null;
  const resolve = (key: string): Oklch => {
    let at = key;
    for (let hop = 0; hop <= MAX_ALIAS_HOPS; hop += 1) {
      const value = own(at);
      if (value) return value;
      const alias = base[at]?.alias;
      if (!alias) return base[at]?.color ?? BLACK;
      at = alias;
    }
    return base[key]?.color ?? BLACK;
  };
  const out: Record<string, Oklch> = {};
  for (const token of THEME_TOKENS) {
    if (token.kind === "color") out[token.key] = resolve(token.key);
  }
  return out;
}
