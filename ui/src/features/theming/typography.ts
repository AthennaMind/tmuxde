import { THEME_FONT_FEATURE_PATTERN, THEME_FONT_WEIGHTS, type ThemeFontWeight } from "@/protocol";
import type { FontSurface } from "@/shared/fontCatalog";

/**
 * Per surface typography of a compiled theme, and the CSS variables and
 * consumer options it turns into.
 *
 * Surfaces: `chrome` (sidebar, tab strip, names, titles), `sans` (body and
 * prose), `code` (files, diffs and Monaco) and `terminal` (xterm). Every
 * value here comes from the compile, parsed and in range. CSS text, xterm
 * and Monaco options are built from these values only.
 */

/** The code face of files, diffs and the editor while neither a theme nor a setting names one. */
export const DEFAULT_CODE_FONT = '"Cascadia Code", "IBM Plex Mono", monospace';

export const FONT_SURFACES = [
  "chrome",
  "sans",
  "code",
  "terminal",
] as const satisfies readonly FontSurface[];
/** Defined once in the font catalog, see there. */
export type { FontSurface };

/** One surface's font as the compile resolved it. Unset fields keep today's look. */
export interface CompiledFont {
  /** Font family list in our own quoted form. */
  family?: string;
  weight?: ThemeFontWeight;
  /** Terminal only. Weight of bold output. */
  boldWeight?: ThemeFontWeight;
  /** Code and terminal only, in px. */
  size?: number;
  /** Code and terminal only, a multiple of the size. */
  lineHeight?: number;
  /** In em. */
  letterSpacing?: number;
  /** Chrome, sans and code only. */
  ligatures?: boolean;
  /** Chrome, sans and code only. Normalized tags such as `ss01` or `cv02=3`, one per tag. */
  features?: string[];
}

export type CompiledFonts = Record<FontSurface, CompiledFont>;

export type FontField = keyof CompiledFont;

/** Fields each surface takes, as in `themes.json`. */
export const FONT_SURFACE_FIELDS: Readonly<Record<FontSurface, readonly FontField[]>> = {
  chrome: ["family", "weight", "letterSpacing", "ligatures", "features"],
  sans: ["family", "weight", "letterSpacing", "ligatures", "features"],
  code: ["family", "weight", "size", "lineHeight", "letterSpacing", "ligatures", "features"],
  terminal: ["family", "weight", "boldWeight", "size", "lineHeight", "letterSpacing"],
};

/** An empty font per surface. */
export function emptyFonts(): CompiledFonts {
  return { chrome: {}, sans: {}, code: {}, terminal: {} };
}

/**
 * CSS variables of one surface. `family` is `--ui-font-<surface>`, the rest
 * add a suffix. CSS reads each with today's value as the fallback.
 */
export function fontVars(surface: FontSurface) {
  const base = `--ui-font-${surface}`;
  return {
    family: base,
    weight: `${base}-weight`,
    boldWeight: `${base}-bold-weight`,
    size: `${base}-size`,
    lineHeight: `${base}-leading`,
    letterSpacing: `${base}-tracking`,
    features: `${base}-features`,
    ligatures: `${base}-ligatures`,
  } as const satisfies Record<FontField, string>;
}

const WEIGHTS = new Set<number>(THEME_FONT_WEIGHTS);

export function isFontWeight(value: unknown): value is ThemeFontWeight {
  return typeof value === "number" && WEIGHTS.has(value);
}

/**
 * A feature a theme sets: a tag and its value. A feature a font offers,
 * with a label for a picker, is `CatalogFeature` in `shared/fontCatalog.ts`.
 */
export interface FontFeature {
  /** Four lower case letters or digits. */
  tag: string;
  /** 0 to 99. 1 turns a feature on. */
  value: number;
}

/** Read `ss01` or `cv02=3`. Null for anything else. */
export function parseFontFeature(text: unknown): FontFeature | null {
  if (typeof text !== "string" || !THEME_FONT_FEATURE_PATTERN.test(text)) return null;
  const [tag, value] = text.split("=");
  return { tag: tag!, value: value === undefined ? 1 : Number(value) };
}

/** Our form of a feature: the tag alone when on, else `tag=N`. */
export function formatFontFeature(feature: FontFeature): string {
  return feature.value === 1 ? feature.tag : `${feature.tag}=${String(feature.value)}`;
}

/**
 * Features in our form, one per tag. A later entry for the same tag wins
 * and keeps its place.
 */
export function normalizeFontFeatures(features: readonly FontFeature[]): string[] {
  const byTag = new Map<string, FontFeature>();
  for (const feature of features) {
    byTag.delete(feature.tag);
    byTag.set(feature.tag, feature);
  }
  return [...byTag.values()].map(formatFontFeature);
}

/**
 * A `font-feature-settings` value from normalized features, such as
 * `"ss01", "cv02" 3`. Empty for no features. Tags are checked again, so
 * only our own text comes out.
 */
export function fontFeatureSettings(features: readonly string[] | undefined): string {
  const parts: string[] = [];
  for (const text of features ?? []) {
    const feature = parseFontFeature(text);
    if (!feature) continue;
    parts.push(
      feature.value === 1 ? `"${feature.tag}"` : `"${feature.tag}" ${String(feature.value)}`,
    );
  }
  return parts.join(", ");
}

/** Round to a few decimals so compiled text stays short and stable. */
export function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * CSS variables for one surface's set fields. Unset fields are left out,
 * so CSS keeps today's value.
 */
export function fontCssVars(surface: FontSurface, font: CompiledFont): Record<string, string> {
  const vars = fontVars(surface);
  const out: Record<string, string> = {};
  if (font.family !== undefined) out[vars.family] = font.family;
  if (font.weight !== undefined) out[vars.weight] = String(font.weight);
  if (font.boldWeight !== undefined) out[vars.boldWeight] = String(font.boldWeight);
  if (font.size !== undefined) out[vars.size] = `${String(font.size)}px`;
  if (font.lineHeight !== undefined) out[vars.lineHeight] = String(font.lineHeight);
  if (font.letterSpacing !== undefined) out[vars.letterSpacing] = `${String(font.letterSpacing)}em`;
  if (font.ligatures !== undefined) out[vars.ligatures] = font.ligatures ? "normal" : "none";
  // An empty list turns off the features the surface has by default.
  if (font.features !== undefined)
    out[vars.features] = fontFeatureSettings(font.features) || "normal";
  return out;
}

/**
 * Monaco's `fontLigatures`. Without features it is a boolean: the theme's
 * ligatures, else `fallback`, the editor's own default. With features it
 * is the `font-feature-settings` text, with ligatures turned off in it when
 * the theme or the fallback says so.
 */
export function monacoFontLigatures(
  font: Pick<CompiledFont, "ligatures" | "features">,
  fallback = true,
): boolean | string {
  const ligatures = font.ligatures ?? fallback;
  const features = fontFeatureSettings(font.features);
  if (!features) return ligatures;
  return ligatures ? features : `${features}, "liga" 0, "calt" 0`;
}

/** Letter spacing in whole px for xterm, from em at a font size. */
export function terminalLetterSpacing(em: number, fontSize: number): number {
  const px = Math.round(em * fontSize);
  return Object.is(px, -0) ? 0 : px;
}
