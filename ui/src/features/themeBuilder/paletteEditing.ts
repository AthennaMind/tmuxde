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
import type { PaletteKeyEdit } from "@/features/theming/themeDraft";
import { withColor } from "@/features/theming/themeEditing";

/**
 * Palette edits of the theme builder, without React. Every edit returns a
 * new theme, or the same object when nothing changed. References stay
 * whole: renaming a key rewrites every `$key` and `$key/NN` of the theme,
 * and a delete can point its uses at another key or write their colors.
 * Saved themes based on the theme follow a rename or a delete the same
 * way, see `followPaletteKeyEdits`.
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

function ownsKey(theme: ThemeEntry, key: string): boolean {
  return !!theme.palette && Object.hasOwn(theme.palette, key);
}

/**
 * The themes from `theme` up to `themeId`, that one left out, when `theme`
 * is based on it at any depth and none of them owns `key`. Its references
 * to `key` then resolve in `themeId`. Null otherwise.
 */
function pathToOwner(
  byId: ReadonlyMap<string, ThemeEntry>,
  theme: ThemeEntry,
  themeId: string,
  key: string,
): ThemeEntry[] | null {
  const path: ThemeEntry[] = [];
  const seen = new Set<string>();
  let at: ThemeEntry | undefined = theme;
  while (at && !seen.has(at.id)) {
    if (at.id === themeId) return path;
    if (ownsKey(at, key)) return null;
    seen.add(at.id);
    path.push(at);
    at = at.extends === undefined ? undefined : byId.get(at.extends);
  }
  return null;
}

/**
 * Saved themes based on `themeId`, at any depth, whose values refer to its
 * palette key `key`. A theme on the way that sets the key itself takes
 * those references, so they do not count. A rename or a delete of the key
 * changes these themes too, see `followPaletteKeyEdits`.
 */
export function childPaletteUses(
  themes: readonly ThemeEntry[],
  themeId: string,
  key: string,
): ChildPaletteUse[] {
  const byId = new Map(themes.map((theme) => [theme.id, theme]));
  const found: ChildPaletteUse[] = [];
  for (const theme of themes) {
    if (theme.id === themeId || !pathToOwner(byId, theme, themeId, key)) continue;
    const uses = paletteUses(theme, key).length;
    if (uses > 0) found.push({ id: theme.id, name: theme.name, uses });
  }
  return found;
}

/**
 * Saved themes based on `themeId` that use its key `from` and own `to`,
 * themselves or through a theme on the way. Renaming `from` to `to` would
 * point their uses at that other color.
 */
export function renameClashes(
  themes: readonly ThemeEntry[],
  themeId: string,
  from: string,
  to: string,
): ChildPaletteUse[] {
  const byId = new Map(themes.map((theme) => [theme.id, theme]));
  const found: ChildPaletteUse[] = [];
  for (const theme of themes) {
    if (theme.id === themeId) continue;
    const path = pathToOwner(byId, theme, themeId, from);
    if (!path || !path.some((entry) => ownsKey(entry, to))) continue;
    const uses = paletteUses(theme, from).length;
    if (uses > 0) found.push({ id: theme.id, name: theme.name, uses });
  }
  return found;
}

/** What `find` gives for each id that is not null, each theme once. */
function eachOnce(
  ids: readonly (string | null)[],
  find: (id: string) => ChildPaletteUse[],
): ChildPaletteUse[] {
  const found = new Map<string, ChildPaletteUse>();
  for (const id of ids) {
    if (id === null) continue;
    for (const use of find(id)) found.set(use.id, use);
  }
  return [...found.values()];
}

/** Saved themes based on any of `ids` that use the key, each once. A linked pair passes both ids. */
export function childUsesOf(
  themes: readonly ThemeEntry[],
  ids: readonly (string | null)[],
  key: string,
): ChildPaletteUse[] {
  return eachOnce(ids, (id) => childPaletteUses(themes, id, key));
}

/** Saved themes based on any of `ids` that use `from` and own `to`, each once. */
export function renameClashesOf(
  themes: readonly ThemeEntry[],
  ids: readonly (string | null)[],
  from: string,
  to: string,
): ChildPaletteUse[] {
  return eachOnce(ids, (id) => renameClashes(themes, id, from, to));
}

/** "Kid", "Kid and Teen", "Kid, Teen and Baby", or "Kid, Teen and 2 more". */
export function childNames(children: readonly ChildPaletteUse[]): string {
  const names = children.map((child) => child.name);
  if (names.length <= 2) return names.join(" and ");
  if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} more`;
}

/** The note that names themes based on this one that a rename or a delete changes too. */
export function followersText(children: readonly ChildPaletteUse[]): string {
  const one = children.length === 1;
  return `${childNames(children)} ${one ? "is" : "are"} based on this theme and ${one ? "uses" : "use"} it too. A rename or a delete changes ${one ? "that theme" : "those themes"} too when you save.`;
}

/** Why a rename to `to` would change a color of a theme based on this one, or null. */
export function renameClashText(clashes: readonly ChildPaletteUse[], to: string): string | null {
  if (clashes.length === 0) return null;
  // A theme may own the key, or get it from a theme on the way.
  const have = clashes.length === 1 ? "already has" : "already have";
  return `${childNames(clashes)} ${have} a $${to}. Pick another name.`;
}

/**
 * Who uses a key about to go: "2 values use $wave.", then "Kid uses it
 * too and follows your choice when you save." for themes based on this one.
 */
export function deleteUsersText(
  uses: number,
  children: readonly ChildPaletteUse[],
  key: string,
): string {
  const own =
    uses === 0
      ? `Nothing in this theme uses $${key}.`
      : `${uses === 1 ? "One value uses" : `${uses} values use`} $${key}.`;
  if (children.length === 0) return own;
  const one = children.length === 1;
  return `${own} ${childNames(children)} ${one ? "uses" : "use"} it too and ${one ? "follows" : "follow"} your choice when you save.`;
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

/** Point the uses of `key` as a delete asks. The palette stays. */
function pointUses(theme: ThemeEntry, key: string, removal: PaletteRemoval): ThemeEntry {
  if (removal.kind === "remap" && removal.key !== key) return retarget(theme, key, removal.key);
  if (removal.kind !== "inline") return theme;
  return mapThemeColors(theme, (value) => {
    const ref = parseColorReference(value);
    if (ref?.key !== key) return value;
    const alpha = removal.color.alpha * ((ref.alpha ?? 100) / 100);
    return toHex({ ...removal.color, alpha }, alpha < 1);
  });
}

/** Delete one of the theme's own palette keys and deal with its uses. */
export function removePaletteKey(
  theme: ThemeEntry,
  key: string,
  removal: PaletteRemoval = { kind: "keep" },
): ThemeEntry {
  if (!ownsKey(theme, key)) return theme;
  return pointUses(withColor(theme, "palette", key, ""), key, removal);
}

/** A delete as a draft keeps it, for the themes based on it. */
export function removalEdit(key: string, removal: PaletteRemoval): PaletteKeyEdit {
  if (removal.kind === "remap") return { kind: "remove", key, to: removal.key };
  if (removal.kind === "inline") {
    return { kind: "remove", key, color: toHex(removal.color, removal.color.alpha < 1) };
  }
  return { kind: "remove", key };
}

function removalOf(edit: Extract<PaletteKeyEdit, { kind: "remove" }>): PaletteRemoval {
  if (edit.to !== undefined) return { kind: "remap", key: edit.to };
  const color = edit.color === undefined ? null : parseColor(edit.color);
  return color ? { kind: "inline", color } : { kind: "keep" };
}

/** A rename or a delete on the theme that owns the key. */
export function applyPaletteKeyEdit(theme: ThemeEntry, edit: PaletteKeyEdit): ThemeEntry {
  return edit.kind === "rename"
    ? renamePaletteKey(theme, edit.from, edit.to)
    : removePaletteKey(theme, edit.key, removalOf(edit));
}

/**
 * Saved themes after palette key edits of `themeId`, oldest first. Every
 * theme based on it, at any depth, points its uses as the owner's own
 * values did: a rename follows the new name, a delete remaps, writes the
 * color or leaves them. A theme on the way that owns the key keeps its
 * uses. The same array when nothing changes.
 */
export function followPaletteKeyEdits(
  themes: readonly ThemeEntry[],
  themeId: string,
  edits: readonly PaletteKeyEdit[],
): readonly ThemeEntry[] {
  let out = themes;
  for (const edit of edits) {
    const key = edit.kind === "rename" ? edit.from : edit.key;
    const byId = new Map(out.map((theme) => [theme.id, theme]));
    let next: ThemeEntry[] | null = null;
    for (const [index, theme] of out.entries()) {
      if (theme.id === themeId || !pathToOwner(byId, theme, themeId, key)) continue;
      const followed =
        edit.kind === "rename"
          ? retarget(theme, edit.from, edit.to)
          : pointUses(theme, key, removalOf(edit));
      if (followed === theme) continue;
      next ??= [...out];
      next[index] = followed;
    }
    if (next) out = next;
  }
  return out;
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
