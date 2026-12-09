import { THEME_PALETTE_KEY_PATTERN, THEME_PALETTE_MAX, type ThemeEntry } from "@/protocol";
import {
  OKLCH_RANGES,
  formatOklch,
  parseColor,
  readableText,
  setOklchChannel,
  toHex,
  type Oklch,
  type OklchChannel,
} from "@/shared/color";
import {
  THEME_PALETTE_KEYS,
  formatColorReference,
  parseColorReference,
} from "@/features/theming/palette";
import { HUE_SLOTS, resolveRoleValue } from "@/features/theming/roleMap";
import { withColor } from "@/features/theming/themeEditing";

/**
 * Palette edits of the theme builder, without React. Every edit returns a
 * new theme, or the same object when nothing changed. References stay
 * whole: renaming a key rewrites every `$key` and `$key/NN` of the theme,
 * and a delete can point its uses at another key or write their colors.
 */

/** Text of a color value. Our hex, or our `oklch()` when the old text was one. */
export function colorTextLike(color: Oklch, previous: string | undefined): string {
  return previous?.trim().toLowerCase().startsWith("oklch(")
    ? formatOklch(color)
    : toHex(color, color.alpha < 1);
}

/**
 * Typed color text in our form: a palette reference as `$key` or
 * `$key/NN`, `oklch()` text as ours, any other color as hex. Null for
 * text that is neither.
 */
export function normalizeColorText(text: string): string | null {
  const ref = parseColorReference(text);
  if (ref) return formatColorReference(ref.key, ref.alpha);
  const color = parseColor(text);
  return color ? colorTextLike(color, text) : null;
}

/** Hex of a role value against a palette, or undefined when it does not resolve. */
export function shownColor(
  text: string | undefined,
  palette: Readonly<Record<string, Oklch>>,
): string | undefined {
  const color = text ? resolveRoleValue(palette, text) : null;
  return color ? toHex(color, color.alpha < 1) : undefined;
}

/** Hex of text that reads on a fill. Alpha is left out. */
export function inkOn(color: Oklch): string {
  return toHex(readableText({ ...color, alpha: 1 }));
}

/**
 * Palette keys in display order: the standard keys first, then the rest
 * in the order the theme wrote them.
 */
export function orderedPaletteKeys(palette: Readonly<Record<string, unknown>>): string[] {
  const standard: string[] = THEME_PALETTE_KEYS.filter((key) => Object.hasOwn(palette, key));
  const known = new Set(standard);
  return [...standard, ...Object.keys(palette).filter((key) => !known.has(key))];
}

/**
 * Change every color value of a theme that may hold a reference: seeds,
 * colors, terminal, Monaco colors and rule colors, and shadow layer
 * colors. `map` gets the text and its path, such as `colors.text` or
 * `shadows.float[0].color`. The palette itself holds no references.
 */
export function mapThemeColors(
  theme: ThemeEntry,
  map: (value: string, path: string) => string,
): ThemeEntry {
  let changed = false;
  const record = <T extends Readonly<Record<string, string | undefined>>>(
    block: T | undefined,
    base: string,
  ): T | undefined => {
    if (!block) return block;
    let out: Record<string, string | undefined> | null = null;
    for (const [key, value] of Object.entries(block)) {
      if (typeof value !== "string") continue;
      const next = map(value, `${base}.${key}`);
      if (next === value) continue;
      out ??= { ...block };
      out[key] = next;
    }
    if (!out) return block;
    changed = true;
    return out as T;
  };

  const next: ThemeEntry = { ...theme };
  const seeds = record(theme.seeds, "seeds");
  if (seeds !== theme.seeds) next.seeds = seeds;
  const colors = record(theme.colors, "colors");
  if (colors !== theme.colors) next.colors = colors;
  const terminal = record(theme.terminal, "terminal");
  if (terminal !== theme.terminal) next.terminal = terminal;

  if (theme.monaco) {
    const monacoColors = record(theme.monaco.colors, "monaco.colors");
    let rules = theme.monaco.rules;
    theme.monaco.rules?.forEach((rule, index) => {
      const ruleColors = record(
        { foreground: rule.foreground, background: rule.background },
        `monaco.rules[${index}]`,
      );
      if (ruleColors?.foreground === rule.foreground && ruleColors?.background === rule.background)
        return;
      rules = rules!.map((entry, at) => (at === index ? { ...entry, ...ruleColors } : entry));
    });
    if (monacoColors !== theme.monaco.colors || rules !== theme.monaco.rules) {
      next.monaco = { ...theme.monaco };
      if (monacoColors) next.monaco.colors = monacoColors;
      if (rules) next.monaco.rules = rules;
    }
  }

  if (theme.shadows) {
    let shadows = theme.shadows;
    for (const name of ["ambient", "float"] as const) {
      const layers = theme.shadows[name];
      if (!layers) continue;
      let list = layers;
      layers.forEach((layer, index) => {
        const color = map(layer.color, `shadows.${name}[${index}].color`);
        if (color === layer.color) return;
        if (list === layers) list = [...layers];
        list[index] = { ...layer, color };
      });
      if (list !== layers) {
        if (shadows === theme.shadows) shadows = { ...theme.shadows };
        shadows[name] = list;
        changed = true;
      }
    }
    if (shadows !== theme.shadows) next.shadows = shadows;
  }

  return changed ? next : theme;
}

/** Paths of the theme's values that refer to a palette key. */
export function paletteUses(theme: ThemeEntry, key: string): string[] {
  const paths: string[] = [];
  mapThemeColors(theme, (value, path) => {
    if (parseColorReference(value)?.key === key) paths.push(path);
    return value;
  });
  return paths;
}

/** A saved theme based on another one that uses that theme's palette key. */
export interface ChildPaletteUse {
  id: string;
  name: string;
  /** Values of the child that refer to the key. */
  uses: number;
}

/**
 * Saved themes based on `themeId`, at any depth, whose values refer to its
 * palette key `key`. A theme on the way that sets the key itself takes
 * those references, so they do not count. A rename or a delete of the key
 * here would leave such a child with an unknown palette color.
 */
export function childPaletteUses(
  themes: readonly ThemeEntry[],
  themeId: string,
  key: string,
): ChildPaletteUse[] {
  const byId = new Map(themes.map((theme) => [theme.id, theme]));
  const found: ChildPaletteUse[] = [];
  for (const theme of themes) {
    if (theme.id === themeId) continue;
    let at: ThemeEntry | undefined = theme;
    let reaches = false;
    const seen = new Set<string>();
    while (at && !seen.has(at.id)) {
      if (at.id === themeId) {
        reaches = true;
        break;
      }
      if (at.palette && Object.hasOwn(at.palette, key)) break;
      seen.add(at.id);
      at = at.extends === undefined ? undefined : byId.get(at.extends);
    }
    if (!reaches) continue;
    const uses = paletteUses(theme, key).length;
    if (uses > 0) found.push({ id: theme.id, name: theme.name, uses });
  }
  return found;
}

/** Why a key cannot be a new palette key, or null when it can. */
export function paletteKeyProblem(
  key: string,
  palette: Readonly<Record<string, unknown>>,
  current?: string,
): string | null {
  if (key === "") return "Type a name, such as accent2.";
  if (!THEME_PALETTE_KEY_PATTERN.test(key)) {
    return "Start with a small letter. Then letters and digits, up to 32.";
  }
  if (key !== current && Object.hasOwn(palette, key)) return `${key} is in the palette already.`;
  if (current === undefined && Object.keys(palette).length >= THEME_PALETTE_MAX) {
    return `A palette holds at most ${THEME_PALETTE_MAX} colors.`;
  }
  return null;
}

/** The first free key of the form `color1`, `color2` and on. */
export function newPaletteKey(palette: Readonly<Record<string, unknown>>): string {
  for (let index = 1; ; index += 1) {
    const key = `color${index}`;
    if (!Object.hasOwn(palette, key)) return key;
  }
}

/** Point references to `from` at `to`, alpha kept. */
function retarget(theme: ThemeEntry, from: string, to: string): ThemeEntry {
  return mapThemeColors(theme, (value) => {
    const ref = parseColorReference(value);
    return ref?.key === from ? formatColorReference(to, ref.alpha) : value;
  });
}

/**
 * Rename one of the theme's own palette keys. The entry keeps its place,
 * and every reference to it in the theme follows. Unchanged when the theme
 * does not own `from` or already has `to`.
 */
export function renamePaletteKey(theme: ThemeEntry, from: string, to: string): ThemeEntry {
  const palette = theme.palette;
  if (!palette || from === to || !Object.hasOwn(palette, from) || Object.hasOwn(palette, to)) {
    return theme;
  }
  const renamed = Object.fromEntries(
    Object.entries(palette).map(([key, value]) => [key === from ? to : key, value]),
  );
  return retarget({ ...theme, palette: renamed }, from, to);
}

/** What happens to the uses of a deleted key. */
export type PaletteRemoval =
  /** References stay and show the inherited value, with an issue. */
  | { kind: "keep" }
  /** References point at another key, alpha kept. */
  | { kind: "remap"; key: string }
  /** References become the color they showed, alpha applied. */
  | { kind: "inline"; color: Oklch };

/** Delete one of the theme's own palette keys and deal with its uses. */
export function removePaletteKey(
  theme: ThemeEntry,
  key: string,
  removal: PaletteRemoval = { kind: "keep" },
): ThemeEntry {
  if (!theme.palette || !Object.hasOwn(theme.palette, key)) return theme;
  let next = withColor(theme, "palette", key, "");
  if (removal.kind === "remap" && removal.key !== key) next = retarget(next, key, removal.key);
  if (removal.kind === "inline") {
    next = mapThemeColors(next, (value) => {
      const ref = parseColorReference(value);
      if (ref?.key !== key) return value;
      const alpha = removal.color.alpha * ((ref.alpha ?? 100) / 100);
      return toHex({ ...removal.color, alpha }, alpha < 1);
    });
  }
  return next;
}

/**
 * A slider move. `intent` holds what the sliders asked for, before the
 * sRGB fit lowered chroma. Moving lightness to an end and back brings the
 * asked chroma back. The color is what the theme stores.
 */
export function moveChannel(
  intent: Oklch,
  channel: OklchChannel,
  value: number,
): { intent: Oklch; color: Oklch } {
  const color = setOklchChannel(intent, channel, value);
  const range = OKLCH_RANGES[channel];
  const asked = channel === "h" ? color.h : Math.min(range.max, Math.max(range.min, value));
  return { intent: { ...intent, [channel]: Number.isFinite(asked) ? asked : range.min }, color };
}

/** Degrees between two hues, 0 to 180. */
function hueDistance(a: number, b: number): number {
  const turn = Math.abs(a - b) % 360;
  return turn > 180 ? 360 - turn : turn;
}

/** Furthest a harmony color lands from a slot's hue, as image palettes sort colors into slots. */
const HARMONY_SLOT_REACH = 35;

/**
 * Where harmony colors go. The first is the accent. Each other color takes
 * the free hue slot whose color now is nearest in hue, so red stays the
 * reddest slot. A color with no free slot within 35 degrees is left out,
 * so signals keep hues apart. Slots the palette lacks are skipped.
 */
export function harmonySlots(
  palette: Readonly<Record<string, Oklch>>,
  colors: readonly Oklch[],
): Record<string, Oklch> {
  const out: Record<string, Oklch> = {};
  if (colors.length === 0) return out;
  out.accent = colors[0]!;
  const free: string[] = HUE_SLOTS.filter((slot) => Object.hasOwn(palette, slot));
  for (const color of colors.slice(1)) {
    let best = -1;
    let distance = HARMONY_SLOT_REACH;
    free.forEach((slot, index) => {
      const gap = hueDistance(palette[slot]!.h, color.h);
      if (gap <= distance) {
        best = index;
        distance = gap;
      }
    });
    if (best < 0) continue;
    out[free[best]!] = color;
    free.splice(best, 1);
  }
  return out;
}
