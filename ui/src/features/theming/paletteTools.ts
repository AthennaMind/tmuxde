import { THEME_PALETTE_KEY_PATTERN, THEME_PALETTE_MAX, type ThemeScheme } from "@/protocol";
import {
  contrastRatio,
  deltaEOk,
  fitGamut,
  formatOklch,
  fromOklab,
  maxChroma,
  mixOklch,
  oklabFromRgb,
  parseColor,
  toHex,
  type Oklch,
} from "@/shared/color";
import { BASE_TOKENS, type BaseTokens } from "./baseTokens";
import { deriveSeeds } from "./deriveSeeds";
import { parseColorReference, type ColorReference, type ThemePaletteKey } from "./palette";
import {
  DEFAULT_ROLE_MAPS,
  HUE_SLOTS,
  NEUTRAL_KEYS,
  autoMap,
  formatPaletteRef,
  type HueSlot,
  type NeutralKey,
  type Palette,
} from "./roleMap";
import { PAGE_TOKEN, shownRatio } from "./contrastReport";
import { CONTRAST_PAIRS, type ContrastPair } from "./tokenRegistry";

/**
 * Pure color tools for the theme builder: palettes, harmonies, a neutral
 * ramp, contrast fixes, palette extraction from image pixels and the twin
 * of a theme in the other scheme.
 *
 * Inputs are `Oklch` values and plain records. Nothing here touches the
 * DOM or storage. Every color these tools make goes through `fitGamut`, so
 * `formatOklch` and `toHex` write it without clipping. The neutral ramp and
 * hue slots are measured on `tokens.css`: the tmuxde seeds give back the
 * tmuxde palette, see `paletteTools.test.ts`.
 */

/* ------------------------------------------------------------------------
   Palette text
   ------------------------------------------------------------------------ */

/**
 * Parse a palette record from a theme. Keys follow the palette key pattern
 * and values must parse as colors. Entries past the 32nd, bad keys and bad
 * values are listed in `invalid` and left out.
 */
export function parsePalette(record: unknown): {
  palette: Record<string, Oklch>;
  invalid: string[];
} {
  const palette: Record<string, Oklch> = {};
  const invalid: string[] = [];
  if (!record || typeof record !== "object" || Array.isArray(record)) return { palette, invalid };
  let count = 0;
  for (const [key, value] of Object.entries(record)) {
    const color = THEME_PALETTE_KEY_PATTERN.test(key) ? parseColor(value) : null;
    if (!color || count >= THEME_PALETTE_MAX) {
      invalid.push(key);
      continue;
    }
    palette[key] = color;
    count += 1;
  }
  return { palette, invalid };
}

/** Color text for a theme file: hex by default, `#rrggbbaa` when not opaque, or our `oklch()` form. */
export function colorText(color: Oklch, format: "hex" | "oklch" = "hex"): string {
  return format === "hex" ? toHex(color, color.alpha < 1) : formatOklch(color);
}

/** A palette as theme file text. */
export function formatPalette(
  palette: Palette,
  format: "hex" | "oklch" = "hex",
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(palette).map(([key, color]) => [key, colorText(color, format)]),
  );
}

/* ------------------------------------------------------------------------
   Contrast
   ------------------------------------------------------------------------ */

/** A color a fix must read on, with its WCAG floor. */
interface Target {
  color: Oklch;
  minimum: number;
  /**
   * The ratio a candidate reaches against this target as the two show,
   * for a fix where alpha counts. Without it, plain contrast with `color`.
   */
  measure?: (candidate: Oklch) => number;
}

/** Fixes aim this far past the floor, so hex rounding never drops a pair under it. */
const MARGIN = 1.01;

/** The worst ratio over targets, as a share of each floor. 1 or more passes all. */
function score(color: Oklch, targets: readonly Target[], margin = 1): number {
  let worst = Infinity;
  for (const target of targets) {
    const ratio = target.measure ? target.measure(color) : contrastRatio(color, target.color);
    worst = Math.min(worst, ratio / (target.minimum * margin));
  }
  return worst;
}

/** `color` with lightness moved a share `t` of the way to `end`, fitted into sRGB. */
function stepToward(color: Oklch, end: number, t: number): Oklch {
  return fitGamut({ ...color, l: color.l + (end - color.l) * t });
}

/** The smallest move toward `end` that passes every target, or null when the end itself fails. */
function searchToward(color: Oklch, targets: readonly Target[], end: number): Oklch | null {
  for (const margin of [MARGIN, 1]) {
    if (score(stepToward(color, end, 1), targets, margin) < 1) continue;
    let low = 0;
    let high = 1;
    for (let step = 0; step < 30; step += 1) {
      const middle = (low + high) / 2;
      if (score(stepToward(color, end, middle), targets, margin) >= 1) high = middle;
      else low = middle;
    }
    const reached = stepToward(color, end, high);
    if (score(reached, targets) >= 1) return reached;
  }
  return null;
}

/**
 * Move lightness until `color` reads on every target. Hue stays; chroma
 * drops only when the new lightness cannot hold it in sRGB. A color that
 * passes comes back as the same object. With `toward`, that end is tried
 * first; otherwise the shorter passing move wins. When no move passes, the
 * end that reads best comes back if it beats the start, so a fix is never
 * worse.
 */
function fixAgainst(color: Oklch, targets: readonly Target[], toward?: 0 | 1): Oklch {
  if (targets.length === 0 || score(color, targets) >= 1) return color;
  const ends = toward === undefined ? [0, 1] : [toward, 1 - toward];
  let best: Oklch | null = null;
  for (const end of ends) {
    const reached = searchToward(color, targets, end);
    if (!reached) continue;
    if (!best || Math.abs(reached.l - color.l) < Math.abs(best.l - color.l)) best = reached;
    if (toward !== undefined) break;
  }
  if (best) return best;
  const black = stepToward(color, 0, 1);
  const white = stepToward(color, 1, 1);
  const closest = score(black, targets) >= score(white, targets) ? black : white;
  return score(closest, targets) > score(color, targets) ? closest : color;
}

/**
 * `foreground` with lightness nudged until it reads at `minimum` on
 * `background`. The smaller of the two possible moves wins. Never worse:
 * out of reach, it returns black, white or the input, whichever reads best.
 */
export function fixContrast(foreground: Oklch, background: Oklch, minimum: number): Oklch {
  return fixAgainst(foreground, [{ color: background, minimum }]);
}

/** One color a fix moved. */
export interface ContrastChange {
  /** Token key for `fixPairs`. `palette.<key>` or `colors.<token>` for palette fixes. */
  key: string;
  before: Oklch;
  after: Oklch;
}

/** Surfaces that define a theme. Fixes move what sits on them, not the surfaces. */
export const DEFAULT_LOCKED_TOKENS: readonly string[] = [
  "surface.base",
  "surface.raised",
  "surface.panel",
  "surface.sunken",
];

/** Most passes over the pairs. Each pass fixes every variable once. */
const MAX_PASSES = 8;

/** Where a token's color comes from in a fix: a variable the fix may move, or a fixed color. */
interface Binding {
  variable: string | null;
  constant: Oklch;
  /** Share of the color's alpha the token shows, from a `$key/NN` reference. 1 when unset. */
  alpha?: number;
}

/** `color` with its alpha scaled by `share`. */
function scaled(color: Oklch, share: number | undefined): Oklch {
  return share === undefined || share === 1 ? color : { ...color, alpha: color.alpha * share };
}

/** One pair a variable moves for: the other side, its floor, and which side the variable is. */
interface Constraint {
  mover: Binding;
  other: Binding;
  minimum: number;
  side: "foreground" | "background";
}

/**
 * Move variables until pairs pass. A pair moves its foreground's variable,
 * or its background's when the foreground is locked or fixed. Each pass
 * fixes every variable against all its pairs at once, so a fix for one pair
 * keeps the others. Returns the pairs still failing.
 *
 * Pairs measure as they show, as `contrastReport` does: a translucent
 * background over `page`, a translucent foreground over that. So a pair
 * that fails only through alpha moves too.
 */
function solvePairs(
  values: Map<string, Oklch>,
  bindings: ReadonlyMap<string, Binding>,
  pairs: readonly ContrastPair[],
  locked: ReadonlySet<string>,
  page: Binding | undefined,
): ContrastPair[] {
  const colorOf = (binding: Binding) =>
    scaled(
      binding.variable === null ? binding.constant : values.get(binding.variable)!,
      binding.alpha,
    );
  const movable = (binding: Binding) => binding.variable !== null && !locked.has(binding.variable);
  const constraints = new Map<string, Constraint[]>();
  for (const pair of pairs) {
    const foreground = bindings.get(pair.foreground);
    const background = bindings.get(pair.background);
    if (!foreground || !background) continue;
    const constraint: Constraint | null = movable(foreground)
      ? { mover: foreground, other: background, minimum: pair.minimum, side: "foreground" }
      : movable(background)
        ? { mover: background, other: foreground, minimum: pair.minimum, side: "background" }
        : null;
    // A color cannot be moved away from itself.
    if (!constraint || constraint.mover.variable === constraint.other.variable) continue;
    const variable = constraint.mover.variable!;
    const list = constraints.get(variable) ?? [];
    list.push(constraint);
    constraints.set(variable, list);
  }
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    let moved = false;
    for (const [variable, list] of constraints) {
      const current = values.get(variable)!;
      const targets = list.map(({ mover, other, minimum, side }): Target => ({
        color: colorOf(other),
        minimum,
        measure: (candidate) => {
          const shown = scaled(candidate, mover.alpha);
          const ground =
            page === undefined
              ? undefined
              : page.variable === variable
                ? scaled(candidate, page.alpha)
                : colorOf(page);
          const against = colorOf(other);
          return side === "foreground"
            ? shownRatio(shown, against, ground)
            : shownRatio(against, shown, ground);
        },
      }));
      const next = fixAgainst(current, targets);
      if (next !== current) {
        values.set(variable, next);
        moved = true;
      }
    }
    if (!moved) break;
  }
  return pairs.filter((pair) => {
    const foreground = bindings.get(pair.foreground);
    const background = bindings.get(pair.background);
    if (!foreground || !background) return false;
    const ground = page === undefined ? undefined : colorOf(page);
    return shownRatio(colorOf(foreground), colorOf(background), ground) < pair.minimum;
  });
}

export interface FixPairsResult {
  colors: Record<string, Oklch>;
  changes: ContrastChange[];
  /** Pairs that still fail, for example when both sides are locked. */
  unresolved: ContrastPair[];
}

/**
 * Fix a whole set of resolved token colors against `pairs`. Each failing
 * pair moves its foreground, or its background when the foreground is
 * locked. Lightness only, as in `fixContrast`. Pairs with a key missing
 * from `colors` are skipped. `locked` defaults to the reading surfaces.
 */
export function fixPairs(
  colors: Readonly<Record<string, Oklch>>,
  pairs: readonly ContrastPair[] = CONTRAST_PAIRS,
  options: { locked?: Iterable<string> } = {},
): FixPairsResult {
  const values = new Map(Object.entries(colors));
  const bindings = new Map<string, Binding>(
    [...values].map(([key, color]) => [key, { variable: key, constant: color }]),
  );
  const locked = new Set(options.locked ?? DEFAULT_LOCKED_TOKENS);
  const unresolved = solvePairs(values, bindings, pairs, locked, bindings.get(PAGE_TOKEN));
  const changes: ContrastChange[] = [];
  for (const [key, after] of values) {
    const before = colors[key]!;
    if (after !== before) changes.push({ key, before, after });
  }
  return { colors: Object.fromEntries(values), changes, unresolved };
}

export interface PaletteFixInput {
  palette: Palette;
  scheme: ThemeScheme;
  /** Token roles: references or raw colors. Missing means the default role map. */
  colors?: Readonly<Record<string, unknown>>;
  pairs?: readonly ContrastPair[];
  /** Token keys whose colors stay. Defaults to the reading surfaces. */
  locked?: Iterable<string>;
  bases?: BaseTokens;
}

export interface PaletteFixResult {
  palette: Record<string, Oklch>;
  /** The roles, with raw colors the fix moved written back as hex. */
  colors: Record<string, string>;
  changes: ContrastChange[];
  unresolved: ContrastPair[];
}

/** Most `var()` hops followed for a token without a role. */
const MAX_ALIAS_HOPS = 8;

/**
 * Fix a palette driven theme against `pairs`. A token that references the
 * palette moves its palette entry, so every token on that entry moves with
 * it. A token with a raw color moves that color. A token without a role
 * follows its `tokens.css` alias, else stays fixed at its base color.
 * Pairs measure as they show: a `$key/NN` reference keeps its alpha, and
 * translucent colors sit over `surface.base`.
 */
export function fixPaletteContrast(input: PaletteFixInput): PaletteFixResult {
  const { palette, scheme } = input;
  const base = (input.bases ?? BASE_TOKENS)[scheme];
  const roles: Readonly<Record<string, unknown>> = input.colors ?? autoMap(palette, scheme).colors;
  const values = new Map<string, Oklch>();
  for (const [key, color] of Object.entries(palette)) values.set(`palette.${key}`, color);

  const own = (token: string): Binding | null => {
    if (!Object.hasOwn(roles, token)) return null;
    const ref = parseColorReference(roles[token]);
    if (ref) {
      const variable = `palette.${ref.key}`;
      if (!values.has(variable)) return null;
      return { variable, constant: values.get(variable)!, alpha: (ref.alpha ?? 100) / 100 };
    }
    const color = parseColor(roles[token]);
    if (!color) return null;
    const variable = `colors.${token}`;
    values.set(variable, color);
    return { variable, constant: color };
  };
  const bind = (token: string): Binding | null => {
    let at = token;
    for (let hop = 0; hop <= MAX_ALIAS_HOPS; hop += 1) {
      const binding = own(at);
      if (binding) return binding;
      const alias = base[at]?.alias;
      if (!alias) break;
      at = alias;
    }
    const color = base[at]?.color;
    return color ? { variable: null, constant: color } : null;
  };

  // The page too: translucent colors show over it.
  const tokens = new Set<string>([PAGE_TOKEN]);
  const pairs = input.pairs ?? CONTRAST_PAIRS;
  for (const pair of pairs) tokens.add(pair.foreground).add(pair.background);
  const bindings = new Map<string, Binding>();
  for (const token of tokens) {
    const binding = bind(token);
    if (binding) bindings.set(token, binding);
  }
  const before = new Map(values);
  const locked = new Set<string>();
  for (const token of input.locked ?? DEFAULT_LOCKED_TOKENS) {
    const variable = bindings.get(token)?.variable;
    if (variable) locked.add(variable);
  }
  const unresolved = solvePairs(values, bindings, pairs, locked, bindings.get(PAGE_TOKEN));

  const changes: ContrastChange[] = [];
  const outPalette: Record<string, Oklch> = { ...palette };
  const outColors: Record<string, string> = {};
  for (const [token, value] of Object.entries(roles)) {
    if (typeof value === "string") outColors[token] = value;
  }
  for (const [variable, after] of values) {
    const start = before.get(variable)!;
    if (after === start) continue;
    changes.push({ key: variable, before: start, after });
    if (variable.startsWith("palette.")) outPalette[variable.slice("palette.".length)] = after;
    else outColors[variable.slice("colors.".length)] = colorText(after);
  }
  return { palette: outPalette, colors: outColors, changes, unresolved };
}

/* ------------------------------------------------------------------------
   Neutral ramp
   ------------------------------------------------------------------------ */

export type NeutralRamp = Record<NeutralKey, Oklch>;

interface RampCalibration {
  /** Lightness offsets of surfaces from the background. */
  offsets: Record<"bgAlt" | "surface" | "raised", number>;
  /** Ramp positions: 0 is the background, 1 the foreground. */
  positions: Record<"line" | "lineStrong" | "textMuted" | "textFaint", number>;
}

/*
 * Measured on tokens.css with `--surface-base` as background and `--text`
 * as foreground. Palette `surface` is the panel token, `raised` the raised
 * token and `bgAlt` the sunken token. `deriveSeeds.ts` measures the same
 * spacing for seeds.
 */
const RAMP: Readonly<Record<ThemeScheme, RampCalibration>> = {
  dark: {
    offsets: { bgAlt: -0.0099, surface: 0.0312, raised: 0.0127 },
    positions: { line: 0.1549, lineStrong: 0.2216, textMuted: 0.7638, textFaint: 0.5732 },
  },
  light: {
    offsets: { bgAlt: -0.045, surface: -0.025, raised: 0.01 },
    positions: { line: 0.1667, lineStrong: 0.2899, textMuted: 0.7681, textFaint: 0.5797 },
  },
};

/** WCAG floors of derived text on every surface of the ramp. */
const RAMP_TEXT: [NeutralKey, number][] = [
  ["textMuted", 4.5],
  ["textFaint", 3],
];

function opaque(color: Oklch): Oklch {
  return { ...color, alpha: 1 };
}

/**
 * Backgrounds, lines and text from a background and a foreground, with
 * tmuxde's spacing. Surfaces step lightness away from the background and
 * keep its hue. Lines and secondary text sit on the way to the foreground.
 * `text` is the foreground itself. Muted and faint text move toward it
 * until they read at 4.5:1 and 3:1 on every surface.
 */
export function neutralRamp(
  background: Oklch,
  foreground: Oklch,
  scheme: ThemeScheme,
): NeutralRamp {
  const bg = fitGamut(opaque(background));
  const fg = fitGamut(opaque(foreground));
  const { offsets, positions } = RAMP[scheme];
  const step = (offset: number) => fitGamut({ ...bg, l: bg.l + offset });
  const at = (position: number) => fitGamut(mixOklch(bg, fg, position));
  const ramp: NeutralRamp = {
    bg,
    bgAlt: step(offsets.bgAlt),
    surface: step(offsets.surface),
    raised: step(offsets.raised),
    line: at(positions.line),
    lineStrong: at(positions.lineStrong),
    text: fg,
    textMuted: at(positions.textMuted),
    textFaint: at(positions.textFaint),
  };
  const surfaces = [ramp.bg, ramp.bgAlt, ramp.surface, ramp.raised];
  const toward = fg.l >= bg.l ? 1 : 0;
  for (const [key, minimum] of RAMP_TEXT) {
    ramp[key] = fixAgainst(
      ramp[key],
      surfaces.map((color) => ({ color, minimum })),
      toward,
    );
  }
  return ramp;
}

/* ------------------------------------------------------------------------
   Seeds
   ------------------------------------------------------------------------ */

type Lch = Pick<Oklch, "l" | "c" | "h">;

/*
 * Hue slots per scheme. Red, yellow, green, cyan and purple are the tmuxde
 * signals in tokens.css, blue is the tmuxde terminal blue. Orange and pink
 * have no token; they sit at the same lightness and strength.
 */
const SLOTS: Readonly<Record<ThemeScheme, Record<HueSlot, Lch>>> = {
  dark: {
    red: { l: 0.6994, c: 0.1572, h: 21.96 },
    orange: { l: 0.77, c: 0.14, h: 55 },
    yellow: { l: 0.8123, c: 0.1263, h: 76.28 },
    green: { l: 0.8627, c: 0.1721, h: 132.3 },
    cyan: { l: 0.8052, c: 0.0821, h: 205.56 },
    blue: { l: 0.75, c: 0.125, h: 250 },
    purple: { l: 0.746, c: 0.1148, h: 299.32 },
    pink: { l: 0.76, c: 0.13, h: 350 },
  },
  light: {
    red: { l: 0.51, c: 0.2, h: 27 },
    orange: { l: 0.53, c: 0.15, h: 50 },
    yellow: { l: 0.5, c: 0.105, h: 75 },
    green: { l: 0.48, c: 0.13, h: 150 },
    cyan: { l: 0.5, c: 0.085, h: 205 },
    blue: { l: 0.5, c: 0.153, h: 254 },
    purple: { l: 0.5, c: 0.16, h: 299 },
    pink: { l: 0.52, c: 0.18, h: 350 },
  },
};

/** Chroma of the tmuxde accent. Slots follow the seed accent's strength relative to it. */
const TMUXDE_ACCENT_CHROMA = 0.1721;

/** WCAG AA for text. Hue slots are signals and syntax, so they are text. */
const AA_NORMAL = 4.5;

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
}

/**
 * A full palette from three seeds. Neutrals come from `neutralRamp`. The
 * accent is the brand the engine derives from the same seeds, so it reads
 * at 4.85:1 on every surface. Hue slots take tmuxde's lightness and hue,
 * with chroma scaled by the accent's strength. `slots` overrides hue and
 * chroma of a slot, for example from an image. Last, the palette is fixed
 * so every contrast pair passes under the default role map.
 */
export function paletteFromSeeds(
  background: Oklch,
  foreground: Oklch,
  accent: Oklch,
  scheme: ThemeScheme,
  slots: Partial<Record<HueSlot, Oklch>> = {},
): Record<ThemePaletteKey, Oklch> {
  const neutrals = neutralRamp(background, foreground, scheme);
  const seed = fitGamut(opaque(accent));
  const brand = deriveSeeds(
    { background: neutrals.bg, foreground: neutrals.text, accent: seed },
    () => seed,
    scheme,
  ).get("brand")!;
  const surfaces = [neutrals.bg, neutrals.bgAlt, neutrals.surface, neutrals.raised];
  const toward = neutrals.bg.l < 0.5 ? 1 : 0;
  const strength = clampNumber(seed.c / TMUXDE_ACCENT_CHROMA, 0.6, 1.15);
  const palette = { ...neutrals, accent: fitGamut(brand) } as Record<ThemePaletteKey, Oklch>;
  for (const slot of HUE_SLOTS) {
    const calibrated = SLOTS[scheme][slot];
    const given = slots[slot];
    const color = fitGamut({
      l: calibrated.l,
      c: given ? given.c : calibrated.c * strength,
      h: given ? given.h : calibrated.h,
      alpha: 1,
    });
    palette[slot] = fixAgainst(
      color,
      surfaces.map((surface) => ({ color: surface, minimum: AA_NORMAL })),
      toward,
    );
  }
  return fixPaletteContrast({ palette, scheme }).palette as Record<ThemePaletteKey, Oklch>;
}

/* ------------------------------------------------------------------------
   Harmonies
   ------------------------------------------------------------------------ */

export const HARMONY_KINDS = [
  "complementary",
  "analogous",
  "triadic",
  "splitComplementary",
  "tetradic",
  "monochrome",
] as const;
export type HarmonyKind = (typeof HARMONY_KINDS)[number];

/** Hue offsets of each kind. Tetradic is the rectangle: two complementary pairs 60 degrees apart. */
const HARMONY_OFFSETS: Readonly<Record<Exclude<HarmonyKind, "monochrome">, readonly number[]>> = {
  complementary: [0, 180],
  analogous: [0, -30, 30],
  triadic: [0, 120, 240],
  splitComplementary: [0, 150, 210],
  tetradic: [0, 60, 180, 240],
};

/** Lightness steps of a monochrome set, as multiples of the step away from the background. */
const MONOCHROME_STEPS = [0, 1, 2, -1];
const MONOCHROME_STEP = 0.07;

export interface HarmonyOptions {
  /** Target chroma. Each hue gets as much as sRGB holds, up to this. Default 0.14. */
  chroma?: number;
  /** Starting lightness. Default 0.78 on a dark background, 0.52 on a light one. */
  lightness?: number;
  /** Contrast each color keeps on the background. Default 4.5. */
  minimum?: number;
}

/**
 * Accent colors from one hue. The first color is the hue itself, the rest
 * follow the kind. Every color shares one lightness and target chroma, so
 * they look equally strong, then moves away from the background until it
 * reads at `minimum`.
 */
export function harmonies(
  hue: number,
  kind: HarmonyKind,
  background: Oklch,
  options: HarmonyOptions = {},
): Oklch[] {
  const dark = background.l < 0.5;
  const toward = dark ? 1 : 0;
  const lightness = clampNumber(options.lightness ?? (dark ? 0.78 : 0.52), 0, 1);
  const chroma = clampNumber(options.chroma ?? 0.14, 0, 0.37);
  const minimum = clampNumber(options.minimum ?? AA_NORMAL, 1, 21);
  const make = (h: number, l: number, c: number) => {
    const turned = (((Number.isFinite(h) ? h : 0) % 360) + 360) % 360;
    const level = clampNumber(l, 0, 1);
    const color = fitGamut({
      l: level,
      c: Math.min(c, maxChroma(level, turned)),
      h: turned,
      alpha: 1,
    });
    return fixAgainst(color, [{ color: background, minimum }], toward);
  };
  if (kind === "monochrome") {
    const away = dark ? 1 : -1;
    return MONOCHROME_STEPS.map((step, index) =>
      make(hue, lightness + away * step * MONOCHROME_STEP, chroma * (index === 0 ? 1 : 0.8)),
    );
  }
  return HARMONY_OFFSETS[kind].map((offset) => make(hue + offset, lightness, chroma));
}

/* ------------------------------------------------------------------------
   Image palettes
   ------------------------------------------------------------------------ */

export type ImageRole = "background" | "foreground" | "accent" | HueSlot;

export interface ImageColor {
  color: Oklch;
  /** Share of sampled pixels, 0 to 1. */
  weight: number;
  /** The first role this color was picked for, if any. */
  role?: ImageRole;
}

export interface ExtractedPalette {
  scheme: ThemeScheme;
  /** Clusters after merging: role colors first in role order, then the rest by weight. */
  colors: ImageColor[];
  /** The dominant quiet color, moved into a usable background band for the scheme. */
  background: Oklch;
  /** Text: the quiet color furthest from the background, raised to at least 9:1. */
  foreground: Oklch;
  /** The strongest color with real presence. Not yet readable; `paletteFromSeeds` does that. */
  accent: Oklch;
  /** Colors found near each hue slot. */
  slots: Partial<Record<HueSlot, Oklch>>;
}

/** Most pixels sampled. A 256 by 256 image is read at every other pixel and row. */
const MAX_SAMPLES = 16384;
/** Widest and tallest image accepted. */
const MAX_SIDE = 8192;
const MAX_ITERATIONS = 16;
/** Clusters closer than this in OKLab merge. */
const MERGE_DISTANCE = 0.04;
/** Fixed seed, so the same image always gives the same palette. */
const KMEANS_SEED = 0x2f6b3a91;

/** Center hue of each slot in OKLCH degrees. A color joins the nearest slot within 35 degrees. */
const SLOT_HUES: Readonly<Record<HueSlot, number>> = {
  red: 25,
  orange: 55,
  yellow: 90,
  green: 140,
  cyan: 200,
  blue: 255,
  purple: 300,
  pink: 345,
};
const SLOT_REACH = 35;

/** Below this chroma a cluster counts as quiet: a background or text candidate. */
const QUIET_CHROMA = 0.1;
/** At least this chroma for an accent or a slot. */
const VIVID_CHROMA = 0.05;

/** Background lightness bands per scheme. */
const BACKGROUND_BAND: Readonly<Record<ThemeScheme, [number, number]>> = {
  dark: [0.1, 0.26],
  light: [0.93, 0.99],
};
const BACKGROUND_CHROMA = 0.035;
const FOREGROUND_CHROMA = 0.03;
const FOREGROUND_CONTRAST = 9;

/** A small seeded random generator, mulberry32. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** OKLab of pixels on an even grid, skipping mostly transparent ones. Three numbers per sample. */
function samplePixels(pixels: Uint8ClampedArray, width: number, height: number): Float64Array {
  const stride = Math.max(1, Math.ceil(Math.sqrt((width * height) / MAX_SAMPLES)));
  const columns = Math.ceil(width / stride);
  const rows = Math.ceil(height / stride);
  const out = new Float64Array(columns * rows * 3);
  let count = 0;
  for (let y = 0; y < height; y += stride) {
    for (let x = 0; x < width; x += stride) {
      const index = (y * width + x) * 4;
      if (pixels[index + 3]! < 128) continue;
      const [l, a, b] = oklabFromRgb(pixels[index]!, pixels[index + 1]!, pixels[index + 2]!);
      out[count * 3] = l;
      out[count * 3 + 1] = a;
      out[count * 3 + 2] = b;
      count += 1;
    }
  }
  return out.subarray(0, count * 3);
}

interface Cluster {
  lab: [number, number, number];
  size: number;
}

function squaredDistance(data: Float64Array, index: number, center: readonly number[]): number {
  const dl = data[index * 3]! - center[0]!;
  const da = data[index * 3 + 1]! - center[1]!;
  const db = data[index * 3 + 2]! - center[2]!;
  return dl * dl + da * da + db * db;
}

/** k-means in OKLab with k-means++ seeding from a fixed seed. Empty clusters are dropped. */
function kMeans(data: Float64Array, k: number): Cluster[] {
  const total = data.length / 3;
  const random = seededRandom(KMEANS_SEED);
  const centers: number[][] = [];
  const pick = (index: number) => [data[index * 3]!, data[index * 3 + 1]!, data[index * 3 + 2]!];
  centers.push(pick(Math.floor(random() * total)));
  const nearest = new Float64Array(total).fill(Infinity);
  while (centers.length < k) {
    const last = centers[centers.length - 1]!;
    let sum = 0;
    for (let index = 0; index < total; index += 1) {
      const distance = squaredDistance(data, index, last);
      if (distance < nearest[index]!) nearest[index] = distance;
      sum += nearest[index]!;
    }
    // Every sample sits on a center already.
    if (sum <= 1e-12) break;
    let target = random() * sum;
    let chosen = total - 1;
    for (let index = 0; index < total; index += 1) {
      target -= nearest[index]!;
      if (target <= 0) {
        chosen = index;
        break;
      }
    }
    centers.push(pick(chosen));
  }

  const sizes = new Float64Array(centers.length);
  for (let iteration = 0; iteration < MAX_ITERATIONS; iteration += 1) {
    const sums = new Float64Array(centers.length * 3);
    sizes.fill(0);
    for (let index = 0; index < total; index += 1) {
      let best = 0;
      let bestDistance = Infinity;
      for (let center = 0; center < centers.length; center += 1) {
        const distance = squaredDistance(data, index, centers[center]!);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = center;
        }
      }
      sizes[best] = sizes[best]! + 1;
      for (let axis = 0; axis < 3; axis += 1) {
        sums[best * 3 + axis] = sums[best * 3 + axis]! + data[index * 3 + axis]!;
      }
    }
    let shift = 0;
    for (let center = 0; center < centers.length; center += 1) {
      const size = sizes[center]!;
      if (size === 0) continue;
      const next = [
        sums[center * 3]! / size,
        sums[center * 3 + 1]! / size,
        sums[center * 3 + 2]! / size,
      ];
      const old = centers[center]!;
      shift = Math.max(
        shift,
        Math.hypot(next[0]! - old[0]!, next[1]! - old[1]!, next[2]! - old[2]!),
      );
      centers[center] = next;
    }
    if (shift < 1e-4) break;
  }
  return centers.flatMap((center, index) =>
    sizes[index]! > 0
      ? [
          {
            lab: [center[0]!, center[1]!, center[2]!] as [number, number, number],
            size: sizes[index]!,
          },
        ]
      : [],
  );
}

/** Merge clusters closer than `MERGE_DISTANCE`, closest first, by weighted mean. */
function mergeClose(clusters: Cluster[]): Cluster[] {
  const out = clusters.map((cluster) => ({
    lab: [...cluster.lab] as Cluster["lab"],
    size: cluster.size,
  }));
  for (;;) {
    let pair: [number, number] | null = null;
    let closest = MERGE_DISTANCE;
    for (let i = 0; i < out.length; i += 1) {
      for (let j = i + 1; j < out.length; j += 1) {
        const [a, b] = [out[i]!.lab, out[j]!.lab];
        const distance = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        if (distance < closest) {
          closest = distance;
          pair = [i, j];
        }
      }
    }
    if (!pair) return out;
    const [first, second] = [out[pair[0]]!, out[pair[1]]!];
    const size = first.size + second.size;
    first.lab = first.lab.map(
      (value, axis) => (value * first.size + second.lab[axis]! * second.size) / size,
    ) as Cluster["lab"];
    first.size = size;
    out.splice(pair[1], 1);
  }
}

function hueDistance(a: number, b: number): number {
  const delta = Math.abs(a - b) % 360;
  return delta > 180 ? 360 - delta : delta;
}

/** The nearest slot within reach of a hue, or null. */
function slotOf(hue: number): HueSlot | null {
  let found: HueSlot | null = null;
  let closest = SLOT_REACH;
  for (const slot of HUE_SLOTS) {
    const distance = hueDistance(hue, SLOT_HUES[slot]);
    if (distance <= closest) {
      closest = distance;
      found = slot;
    }
  }
  return found;
}

/**
 * Colors of an image, for a theme. `pixels` is RGBA, four bytes per pixel,
 * as in `ImageData`. The image is sampled on a grid of at most 16384
 * pixels, clustered with k-means in OKLab into `count` colors (8 to 12),
 * near duplicates merged. Pixels under half alpha are skipped. Returns null
 * for a bad size or an image with no opaque pixel. The same pixels always
 * give the same result.
 */
export function extractPalette(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  count = 10,
  options: { scheme?: ThemeScheme } = {},
): ExtractedPalette | null {
  if (!Number.isInteger(width) || !Number.isInteger(height)) return null;
  if (width < 1 || height < 1 || width > MAX_SIDE || height > MAX_SIDE) return null;
  if (!(pixels instanceof Uint8ClampedArray) || pixels.length < width * height * 4) return null;
  const k = Math.round(clampNumber(count, 8, 12));
  const data = samplePixels(pixels, width, height);
  if (data.length === 0) return null;
  const clusters = mergeClose(kMeans(data, k));
  const sampled = data.length / 3;
  const items: ImageColor[] = clusters
    .map((cluster) => ({
      color: fitGamut(fromOklab(cluster.lab[0], cluster.lab[1], cluster.lab[2])),
      weight: cluster.size / sampled,
    }))
    .sort((a, b) => b.weight - a.weight);

  // Background: the most common color, quiet ones preferred, on the asked side when given.
  const side = (color: Oklch) =>
    !options.scheme || (options.scheme === "dark") === color.l < 0.5 ? 1 : 0.25;
  const backgroundScore = (item: ImageColor) =>
    item.weight * (1 - Math.min(item.color.c / 0.12, 0.85)) * side(item.color);
  const backgroundSource = items.reduce((best, item) =>
    backgroundScore(item) > backgroundScore(best) ? item : best,
  );
  const scheme = options.scheme ?? (backgroundSource.color.l < 0.5 ? "dark" : "light");
  const [low, high] = BACKGROUND_BAND[scheme];
  const background = fitGamut({
    l: clampNumber(backgroundSource.color.l, low, high),
    c: Math.min(backgroundSource.color.c, BACKGROUND_CHROMA),
    h: backgroundSource.color.h,
    alpha: 1,
  });
  backgroundSource.role = "background";

  // Foreground: the quiet color that stands out most from the background.
  const quiet = items.filter((item) => !item.role && item.color.c < QUIET_CHROMA);
  const foregroundSource = quiet.reduce<ImageColor | null>(
    (best, item) =>
      !best || contrastRatio(item.color, background) > contrastRatio(best.color, background)
        ? item
        : best,
    null,
  );
  if (foregroundSource) foregroundSource.role = "foreground";
  const textBase: Oklch = foregroundSource
    ? {
        ...foregroundSource.color,
        c: Math.min(foregroundSource.color.c, FOREGROUND_CHROMA),
      }
    : {
        l: scheme === "dark" ? 0.92 : 0.25,
        c: Math.min(background.c, 0.02),
        h: background.h,
        alpha: 1,
      };
  const foreground = fixContrast(fitGamut(textBase), background, FOREGROUND_CONTRAST);

  // Accent: strong color with real presence.
  const vivid = items.filter((item) => !item.role && item.color.c >= VIVID_CHROMA);
  const accentScore = (item: ImageColor) => item.color.c * Math.sqrt(item.weight);
  const accentSource = vivid.reduce<ImageColor | null>(
    (best, item) => (!best || accentScore(item) > accentScore(best) ? item : best),
    null,
  );
  if (accentSource) accentSource.role = "accent";
  const accent = accentSource
    ? accentSource.color
    : fitGamut({
        l: scheme === "dark" ? 0.78 : 0.52,
        c: 0.12,
        h: background.c > 0.01 ? background.h : SLOT_HUES.blue,
        alpha: 1,
      });

  // Slots: the strongest color near each slot hue.
  const slots: Partial<Record<HueSlot, Oklch>> = {};
  const slotSources: Partial<Record<HueSlot, ImageColor>> = {};
  for (const item of items) {
    if (item === backgroundSource || item.color.c < VIVID_CHROMA) continue;
    const slot = slotOf(item.color.h);
    if (!slot) continue;
    const current = slotSources[slot];
    if (!current || accentScore(item) > accentScore(current)) slotSources[slot] = item;
  }
  for (const slot of HUE_SLOTS) {
    const source = slotSources[slot];
    if (!source) continue;
    slots[slot] = source.color;
    source.role ??= slot;
  }

  const order: ImageRole[] = ["background", "foreground", "accent", ...HUE_SLOTS];
  const rank = (item: ImageColor) => (item.role ? order.indexOf(item.role) : order.length);
  const colors = [...items].sort((a, b) => rank(a) - rank(b) || b.weight - a.weight);
  return { scheme, colors, background, foreground, accent, slots };
}

/* ------------------------------------------------------------------------
   Twin
   ------------------------------------------------------------------------ */

/*
 * Lightness anchors of the tmuxde themes: background and text. Neutrals
 * flip linearly between them, so tmuxde Dark's background and text land
 * on tmuxde Light's and back.
 */
const NEUTRAL_ANCHORS: Readonly<Record<ThemeScheme, { bg: number; text: number }>> = {
  dark: { bg: 0.1479, text: 0.9278 },
  light: { bg: 0.99, text: 0.3 },
};

/*
 * Accents sit near one lightness per scheme: about 0.78 in tmuxde Dark and
 * 0.5 in tmuxde Light. The flip mirrors the offset around that center and
 * squeezes it, since light accents sit in a narrower band.
 */
const ACCENT_CENTER: Readonly<Record<ThemeScheme, number>> = { dark: 0.78, light: 0.5 };
const ACCENT_SQUEEZE = 0.3;
const ACCENT_BAND: Readonly<Record<ThemeScheme, [number, number]>> = {
  dark: [0.6, 0.95],
  light: [0.3, 0.68],
};

/** Below this chroma a color counts as neutral when flipped. */
const NEUTRAL_CHROMA = 0.04;

function otherScheme(scheme: ThemeScheme): ThemeScheme {
  return scheme === "dark" ? "light" : "dark";
}

/** A neutral moved to the other scheme: lightness mapped from one anchor pair to the other. */
function flipNeutral(color: Oklch, from: ThemeScheme): Oklch {
  const source = NEUTRAL_ANCHORS[from];
  const target = NEUTRAL_ANCHORS[otherScheme(from)];
  const position = (color.l - source.bg) / (source.text - source.bg);
  const l = clampNumber(target.bg + position * (target.text - target.bg), 0, 1);
  return fitGamut({ ...color, l });
}

/** An accent moved to the other scheme: hue and chroma kept, lightness mirrored around the center. */
function flipAccent(color: Oklch, from: ThemeScheme): Oklch {
  const to = otherScheme(from);
  const offset = color.l - ACCENT_CENTER[from];
  const scale = from === "dark" ? ACCENT_SQUEEZE : 1 / ACCENT_SQUEEZE;
  const [low, high] = ACCENT_BAND[to];
  return fitGamut({ ...color, l: clampNumber(ACCENT_CENTER[to] - offset * scale, low, high) });
}

/** Neutral when gray or when it sits in the surface band of its scheme, else an accent. */
function flipColor(color: Oklch, from: ThemeScheme): Oklch {
  const surfaceLike = from === "dark" ? color.l < 0.45 : color.l > 0.85;
  return color.c < NEUTRAL_CHROMA || surfaceLike
    ? flipNeutral(color, from)
    : flipAccent(color, from);
}

function sameRef(a: ColorReference, b: ColorReference): boolean {
  return a.key === b.key && (a.alpha ?? 100) === (b.alpha ?? 100);
}

/**
 * Flip one role record. A reference equal to the source scheme's default
 * role becomes the target scheme's default. Other references stay. Raw
 * colors flip. Values that are neither are dropped and listed.
 */
function flipRecord(
  record: Readonly<Record<string, unknown>>,
  from: ThemeScheme,
  defaults: Readonly<Record<ThemeScheme, Readonly<Record<string, ColorReference>>>>,
  path: string,
  dropped: string[],
): Record<string, string> {
  const out: Record<string, string> = {};
  const to = otherScheme(from);
  for (const [key, value] of Object.entries(record)) {
    const ref = parseColorReference(value);
    if (ref) {
      const source = defaults[from][key];
      const target = defaults[to][key];
      out[key] = formatPaletteRef(source && target && sameRef(ref, source) ? target : ref);
      continue;
    }
    const color = parseColor(value);
    if (color) out[key] = colorText(flipColor(color, from));
    else dropped.push(`${path}.${key}`);
  }
  return out;
}

export interface TwinInput {
  scheme: ThemeScheme;
  palette: Palette;
  /** Token roles: references or raw colors. */
  colors?: Readonly<Record<string, unknown>>;
  /** Terminal roles: references or raw colors. */
  terminal?: Readonly<Record<string, unknown>>;
  bases?: BaseTokens;
}

export interface Twin {
  scheme: ThemeScheme;
  palette: Record<string, Oklch>;
  colors?: Record<string, string>;
  terminal?: Record<string, string>;
  /** Colors the contrast fix moved after the flip. */
  changes: ContrastChange[];
  /** Pairs that still fail. */
  unresolved: ContrastPair[];
  /** Paths of values that were neither a reference nor a color. */
  dropped: string[];
}

/**
 * The same theme for the other scheme. Neutrals flip in lightness: the
 * background and text move between the tmuxde anchors and the rest of the
 * ramp follows tmuxde's spacing for the new scheme. Hues stay, and chroma
 * stays where sRGB holds it. Accent lightness mirrors around the scheme's
 * accent center. Raw colors in the roles flip the same way. References
 * keep pointing at the palette, and a default role becomes the other
 * scheme's default. Then contrast is fixed against `CONTRAST_PAIRS`, with
 * the default role map when `colors` is missing.
 */
export function deriveTwin(input: TwinInput): Twin {
  const from = input.scheme;
  const to = otherScheme(from);
  const source = input.palette;
  const has = (key: string) => Object.hasOwn(source, key);
  const ramp =
    has("bg") && has("text")
      ? neutralRamp(flipNeutral(source.bg!, from), flipNeutral(source.text!, from), to)
      : null;
  const neutral = new Set<string>(NEUTRAL_KEYS);
  const palette: Record<string, Oklch> = {};
  for (const [key, color] of Object.entries(source)) {
    palette[key] =
      ramp && neutral.has(key)
        ? { ...ramp[key as NeutralKey], alpha: color.alpha }
        : flipColor(color, from);
  }

  const dropped: string[] = [];
  const colorDefaults = {
    dark: DEFAULT_ROLE_MAPS.dark.colors,
    light: DEFAULT_ROLE_MAPS.light.colors,
  };
  const terminalDefaults = {
    dark: DEFAULT_ROLE_MAPS.dark.terminal as Readonly<Record<string, ColorReference>>,
    light: DEFAULT_ROLE_MAPS.light.terminal as Readonly<Record<string, ColorReference>>,
  };
  const colors = input.colors && flipRecord(input.colors, from, colorDefaults, "colors", dropped);
  const terminal =
    input.terminal && flipRecord(input.terminal, from, terminalDefaults, "terminal", dropped);

  const fixed = fixPaletteContrast({
    palette,
    scheme: to,
    ...(colors ? { colors } : {}),
    ...(input.bases ? { bases: input.bases } : {}),
  });
  return {
    scheme: to,
    palette: fixed.palette,
    ...(colors ? { colors: fixed.colors } : {}),
    ...(terminal ? { terminal } : {}),
    changes: fixed.changes,
    unresolved: fixed.unresolved,
    dropped,
  };
}

/** Distance between two palettes over their shared keys: the largest OKLab step. For tests and UI hints. */
export function paletteDistance(a: Palette, b: Palette): number {
  let largest = 0;
  for (const [key, color] of Object.entries(a)) {
    if (Object.hasOwn(b, key)) largest = Math.max(largest, deltaEOk(color, b[key]!));
  }
  return largest;
}
