import { THEME_PALETTE_KEY_PATTERN } from "@/protocol";
import { parseColor, type Oklch } from "@/shared/color";

/**
 * Theme palettes and the color references that point into them.
 *
 * A theme can name its colors in `palette`. Any other color value can then
 * refer to one as `$key`, or `$key/NN` for NN percent of its alpha. The
 * hub stores a reference as plain text. The compile resolves it here,
 * before any other step, against the palette merged over the `extends`
 * chain. Only the parsed color reaches CSS, never the text.
 */

/**
 * Palette keys of a palette driven theme, in display order. The default
 * role map and the color tools build on these names. A theme may add
 * other keys that match the key pattern.
 */
export const THEME_PALETTE_KEYS = [
  "bg",
  "bgAlt",
  "surface",
  "raised",
  "line",
  "lineStrong",
  "text",
  "textMuted",
  "textFaint",
  "accent",
  "red",
  "orange",
  "yellow",
  "green",
  "cyan",
  "blue",
  "purple",
  "pink",
] as const;
export type ThemePaletteKey = (typeof THEME_PALETTE_KEYS)[number];

/** `$key` or `$key/NN`. NN is checked apart, so `$bg/250` names its own problem. */
const REFERENCE = /^\$([a-z][a-zA-Z0-9]{0,31})(?:\/([0-9]{1,3}))?$/;

export interface ColorReference {
  /** The palette key. */
  key: string;
  /** Percent of the palette color's alpha, 0 to 100. Missing means 100. */
  alpha?: number;
}

/** True for text that is meant as a palette reference: it starts with `$`. */
export function isColorReference(text: unknown): text is string {
  return typeof text === "string" && text.trim().startsWith("$");
}

/** Read `$key` or `$key/NN`. Null when the text is not a well formed reference. */
export function parseColorReference(text: unknown): ColorReference | null {
  if (typeof text !== "string") return null;
  const match = REFERENCE.exec(text.trim());
  if (!match) return null;
  if (match[2] === undefined) return { key: match[1]! };
  const alpha = Number(match[2]);
  return alpha <= 100 ? { key: match[1]!, alpha } : null;
}

/** The reference text for a key and an optional percent alpha, such as `$accent/40`. */
export function formatColorReference(key: string, alpha?: number): string {
  if (alpha === undefined) return `$${key}`;
  const percent = Number.isNaN(alpha) ? 0 : Math.round(Math.min(100, Math.max(0, alpha)));
  return percent >= 100 ? `$${key}` : `$${key}/${String(percent)}`;
}

/** True for a valid palette key. */
export function isPaletteKey(key: string): boolean {
  return THEME_PALETTE_KEY_PATTERN.test(key);
}

export type ResolvedThemeColor =
  | { ok: true; color: Oklch; reference?: ColorReference }
  | { ok: false; reason: string };

/** A short, quoted copy of a bad value for a message. */
function quote(value: unknown): string {
  const text = typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));
  return JSON.stringify(text.length > 40 ? `${text.slice(0, 40)}…` : text);
}

/**
 * A color value of a theme: a color string, or a reference into `palette`.
 * A reference scales the palette color's alpha by its percent. The reason
 * of a failure is a sentence without the fallback, such as
 * `Unknown palette color $bg2`.
 */
export function resolveThemeColor(
  text: unknown,
  palette: ReadonlyMap<string, Oklch>,
): ResolvedThemeColor {
  if (isColorReference(text)) {
    const reference = parseColorReference(text);
    if (!reference) {
      return {
        ok: false,
        reason: `Not a palette reference: ${quote(text)}. Write $key or $key/NN with NN from 0 to 100`,
      };
    }
    const color = palette.get(reference.key);
    if (!color) return { ok: false, reason: `Unknown palette color $${reference.key}` };
    const alpha =
      reference.alpha === undefined ? color.alpha : (color.alpha * reference.alpha) / 100;
    return { ok: true, color: { ...color, alpha }, reference };
  }
  const color = parseColor(text);
  return color ? { ok: true, color } : { ok: false, reason: `Not a color: ${quote(text)}` };
}
