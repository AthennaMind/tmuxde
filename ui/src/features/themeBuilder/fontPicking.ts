import {
  THEME_FONT_FEATURES_MAX,
  THEME_FONT_WEIGHTS,
  type ThemeEntry,
  type ThemeFontWeight,
} from "@/protocol";
import {
  FONT_CATALOG,
  fontByFamily,
  fontStack,
  type CatalogFont,
  type FontKind,
  type FontSurface,
} from "@/shared/fontCatalog";
import { parseFontFamily } from "@/features/theming/fontFamily";
import { withFont } from "@/features/theming/themeEditing";
import {
  FONT_SURFACE_FIELDS,
  normalizeFontFeatures,
  parseFontFeature,
} from "@/features/theming/typography";

/**
 * Font choices of the builder's Typography panel, without React.
 *
 * Picking a family writes its features too: an empty list unless tags are
 * chosen, which compiles to `normal`. A surface has default features for
 * today's faces, such as `zero` and `ss01` on code. Without this, those
 * tags would reach another face and change its glyphs.
 */

/** Most features a surface takes. Some faces offer more, so a picker stops here. */
export const FEATURE_LIMIT = THEME_FONT_FEATURES_MAX;

const WEIGHT_NAMES: Readonly<Record<ThemeFontWeight, string>> = {
  100: "Thin",
  200: "Extra light",
  300: "Light",
  400: "Regular",
  500: "Medium",
  600: "Semibold",
  700: "Bold",
  800: "Extra bold",
  900: "Black",
};

/** True when a surface has a `features` field. The terminal has none. */
export function takesFeatures(surface: FontSurface): boolean {
  return FONT_SURFACE_FIELDS[surface].includes("features");
}

/** The first named family of a font list, or null for a list of generic families only or bad text. */
export function leadFamily(list: string | undefined): string | null {
  if (!list?.trim()) return null;
  const parsed = parseFontFamily(list);
  if (!parsed.ok) return null;
  // Our CSS quotes names and leaves generic families bare.
  const first = parsed.value.css.split(", ").find((part) => part.startsWith('"'));
  return first ? first.slice(1, -1) : null;
}

export interface FontGroup {
  kind: FontKind;
  label: string;
  fonts: CatalogFont[];
}

/**
 * Catalog families for one surface, by kind. Code and terminal list mono
 * faces only. Reading text lists sans first. The interface lists mono
 * first, since tmuxde draws its chrome in the code face.
 */
export function fontGroups(surface: FontSurface, query = ""): FontGroup[] {
  const needle = query.trim().toLowerCase();
  const match = (font: CatalogFont) => !needle || font.family.toLowerCase().includes(needle);
  const group = (kind: FontKind): FontGroup => ({
    kind,
    label: kind === "mono" ? "Monospace" : "Sans serif",
    fonts: FONT_CATALOG.filter((font) => font.kind === kind && match(font)),
  });
  const kinds: FontKind[] =
    surface === "code" || surface === "terminal"
      ? ["mono"]
      : surface === "sans"
        ? ["sans", "mono"]
        : ["mono", "sans"];
  return kinds.map(group).filter((entry) => entry.fonts.length > 0);
}

/** Features in our form, one per tag, at most 16. Text that is not a feature is dropped. */
export function capFeatures(features: readonly string[] | undefined): string[] {
  const parsed = (features ?? []).flatMap((text) => {
    const feature = parseFontFeature(text);
    return feature ? [feature] : [];
  });
  return normalizeFontFeatures(parsed).slice(0, FEATURE_LIMIT);
}

/** The value of one tag in a feature list, 0 when absent. */
export function featureValue(features: readonly string[] | undefined, tag: string): number {
  let value = 0;
  for (const text of features ?? []) {
    const feature = parseFontFeature(text);
    if (feature?.tag === tag) value = feature.value;
  }
  return value;
}

/**
 * The list with one feature set. A value of 0 takes the tag out. A tag
 * already on keeps its place. Null when a new tag would pass the limit of
 * 16, or for a tag that is not four letters or digits.
 */
export function setFeature(
  features: readonly string[] | undefined,
  tag: string,
  value: number,
): string[] | null {
  const list = capFeatures(features);
  const has = (text: string) => parseFontFeature(text)?.tag === tag;
  if (value <= 0) return list.filter((text) => !has(text));
  const level = Math.min(99, Math.round(value));
  const text = level === 1 ? tag : `${tag}=${level}`;
  if (!parseFontFeature(text)) return null;
  if (list.some(has)) return list.map((entry) => (has(entry) ? text : entry));
  return list.length >= FEATURE_LIMIT ? null : [...list, text];
}

/**
 * Pick one family for a surface: our font list for it, and its features.
 * Tags given are kept up to 16. Without tags the surface gets an empty
 * list, so no default feature of another face reaches this one. Null for
 * a name that is not a plain family name.
 */
export function pickFamily(
  theme: ThemeEntry,
  surface: FontSurface,
  family: string,
  features: readonly string[] = [],
): ThemeEntry | null {
  const stack = fontStack(family, surface);
  if (!stack) return null;
  const next = withFont(theme, surface, "family", stack);
  return takesFeatures(surface) ? withFont(next, surface, "features", capFeatures(features)) : next;
}

/**
 * Set a font list as typed. A list that names fonts and has no features
 * yet gets an empty list, for the same reason as `pickFamily`. Empty text
 * unsets the family and leaves features as they are.
 */
export function setFamilyText(theme: ThemeEntry, surface: FontSurface, text: string): ThemeEntry {
  const next = withFont(theme, surface, "family", text);
  if (!takesFeatures(surface) || text.trim() === "") return next;
  return next.fonts?.[surface] && !("features" in next.fonts[surface]!)
    ? withFont(next, surface, "features", [])
    : next;
}

export interface WeightChoice {
  value: ThemeFontWeight;
  label: string;
  /** The family draws this weight itself, without synthesis. True for unknown families. */
  native: boolean;
}

/** Every theme weight, each marked by whether the family has it. */
export function weightChoices(family: string | null): WeightChoice[] {
  const font = family ? fontByFamily(family) : undefined;
  return THEME_FONT_WEIGHTS.map((value) => ({
    value,
    label: WEIGHT_NAMES[value],
    native: !font || font.weights.includes(value),
  }));
}

/** The name of a weight, such as Semibold. */
export function weightName(weight: ThemeFontWeight): string {
  return WEIGHT_NAMES[weight];
}
