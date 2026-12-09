import type { ThemeEntry, ThemeScheme, ThemeTerminalKey } from "@/protocol";
import { parseColor, type Oklch } from "@/shared/color";
import type { CompiledScheme } from "@/features/theming/compileTheme";
import { extractPalette, formatPalette, paletteFromSeeds } from "@/features/theming/paletteTools";
import { autoMap, type HueSlot } from "@/features/theming/roleMap";
import { cleanTheme } from "@/features/theming/themeDraft";
import type { ThemePaletteKey } from "@/features/theming/palette";

/**
 * Start points of the builder's Start panel, without React: a blank theme
 * from three seeds, a theme from an image, a copy of any theme, and a
 * palette taken from a theme's colors. Each returns a theme for the
 * store's `start`, which names it and gives it a fresh id.
 *
 * Images never leave the browser. The panel decodes a picked file to a
 * canvas, reads its pixels and drops them. Only the palette made here is
 * kept, as text in the draft.
 */

/** Longest side an image is read at. */
export const IMAGE_SIDE = 256;

/** Largest image file read, in bytes. */
export const IMAGE_MAX_BYTES = 25 * 1024 * 1024;

/** The size to read an image at: the longest side at most `max`, aspect kept. */
export function fitImageSize(
  width: number,
  height: number,
  max = IMAGE_SIDE,
): { width: number; height: number } {
  const w = Math.max(1, Math.floor(Number.isFinite(width) ? width : 1));
  const h = Math.max(1, Math.floor(Number.isFinite(height) ? height : 1));
  const scale = Math.min(1, max / Math.max(w, h));
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
  };
}

/** Theme blocks of a palette driven theme. */
type PaletteBlocks = Pick<ThemeEntry, "palette" | "seeds" | "colors" | "terminal">;

/**
 * A palette from seeds, every role mapped onto it, and seeds that point
 * at the palette, so a token left unset later still follows it.
 */
function paletteBlocks(
  palette: Record<ThemePaletteKey, Oklch>,
  scheme: ThemeScheme,
): PaletteBlocks {
  const mapped = autoMap(palette, scheme);
  return {
    palette: formatPalette(palette),
    seeds: { background: "$bg", foreground: "$text", accent: "$accent" },
    colors: mapped.colors,
    terminal: mapped.terminal,
  };
}

/** A new palette driven theme from three seed colors. */
export function blankStart(
  seeds: { background: Oklch; foreground: Oklch; accent: Oklch },
  scheme: ThemeScheme,
  name = "New theme",
): ThemeEntry {
  const palette = paletteFromSeeds(seeds.background, seeds.foreground, seeds.accent, scheme);
  return { id: "newTheme", name, scheme, ...paletteBlocks(palette, scheme) };
}

/** What an image gave: the theme, and the colors found, for a strip. */
export interface ImageStart {
  theme: ThemeEntry;
  /** Colors of the image by weight, roles first. */
  colors: Oklch[];
}

/**
 * A palette driven theme from image pixels, RGBA as in `ImageData`. The
 * background, text and accent of the image seed the palette, and the hues
 * it has take their slots. Null when no pixel is opaque enough.
 */
export function imageStart(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  scheme?: ThemeScheme,
  name = "Image theme",
): ImageStart | null {
  const found = extractPalette(pixels, width, height, 10, scheme ? { scheme } : {});
  if (!found) return null;
  const slots: Partial<Record<HueSlot, Oklch>> = found.slots;
  const palette = paletteFromSeeds(
    found.background,
    found.foreground,
    found.accent,
    found.scheme,
    slots,
  );
  return {
    theme: {
      id: "imageTheme",
      name,
      scheme: found.scheme,
      ...paletteBlocks(palette, found.scheme),
    },
    colors: found.colors.map((item) => item.color),
  };
}

/**
 * A theme to start from another: everything it sets, its parent kept. It
 * loses its pair, since the copy has none yet.
 */
export function copyStart(source: ThemeEntry): ThemeEntry {
  const { pair: _pair, ...rest } = cleanTheme(source);
  return structuredClone(rest);
}

/** Where each palette key is read from. Blue and pink have no token, so the terminal gives them. */
const PALETTE_SOURCES: Readonly<
  Record<ThemePaletteKey, { token: string } | { terminal: ThemeTerminalKey } | null>
> = {
  bg: { token: "surface.base" },
  bgAlt: { token: "surface.sunken" },
  surface: { token: "surface.panel" },
  raised: { token: "surface.raised" },
  line: { token: "line" },
  lineStrong: { token: "line.strong" },
  text: { token: "text" },
  textMuted: { token: "text.muted" },
  textFaint: { token: "text.faint" },
  accent: { token: "brand" },
  red: { token: "signal.failed" },
  orange: null,
  yellow: { token: "signal.blocked" },
  green: { token: "signal.done" },
  cyan: { token: "signal.stalled" },
  blue: { terminal: "blue" },
  purple: { token: "signal.agent" },
  pink: { terminal: "magenta" },
};

/**
 * A palette read off a compiled theme's colors, for a theme that has none
 * yet. Keys without a source are left out; the role map falls back for
 * them. Colors come out opaque, as our hex.
 */
export function paletteFromColors(compiled: CompiledScheme): Record<string, string> {
  const palette: Record<string, Oklch> = {};
  for (const [key, source] of Object.entries(PALETTE_SOURCES)) {
    if (!source) continue;
    const color =
      "token" in source
        ? compiled.colors[source.token]
        : parseColor(compiled.terminal[source.terminal]);
    if (color) palette[key] = { ...color, alpha: 1 };
  }
  return formatPalette(palette);
}
