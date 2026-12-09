import type { ThemeScheme } from "@/protocol";
import { contrastRatio, fitGamut, mixOklch, type Oklch } from "@/shared/color";

/**
 * Derive a full set of tokens from three seed colors.
 *
 * A theme can name only `background`, `foreground` and `accent`. The rest
 * follows from fixed steps measured on `tokens.css`, so the tmuxde seeds
 * land within a small distance of the tmuxde tokens. `deriveSeeds.test.ts`
 * holds that calibration.
 *
 * - Surfaces step lightness away from the background by fixed offsets and
 *   keep its hue and chroma.
 * - Lines and text sit on a ramp from the background (0) to the foreground
 *   (1). Strong text and the inverse surface go past the foreground.
 * - The accent is `brand.fill`. `brand` moves its lightness away from the
 *   background until it reads at `BRAND_TARGET` on every reading surface.
 *   `brand.contrast` is the background or the inverse surface, whichever
 *   reads better on `brand`.
 * - Signals keep their base values. They carry meaning and need their own
 *   contrast.
 *
 * Only groups a given seed feeds are derived. An accent alone changes the
 * brand group and leaves surfaces and text as the parent theme has them.
 */

export interface Seeds {
  background?: Oklch;
  foreground?: Oklch;
  accent?: Oklch;
}

/** The current resolved color of a token key. */
export type ColorLookup = (key: string) => Oklch;

interface Calibration {
  /** Lightness offsets from the background. */
  surfaces: Record<"raised" | "panel" | "sunken" | "hover", number>;
  /** Ramp positions: 0 is the background, 1 the foreground. */
  ramp: Record<
    | "line.subtle"
    | "line"
    | "line.strong"
    | "text.faint"
    | "text.subtle"
    | "text.muted"
    | "text.strong"
    | "surface.inverse",
    number
  >;
  /** Step from `brand` to `brand.hover`: lightness offset and chroma factor. */
  hover: { lightness: number; chroma: number };
  /** `brand.subtle`: lightness offset from the background and share of accent chroma. */
  subtle: { lightness: number; chroma: number };
}

/*
 * Measured on tokens.css. Ramp positions are (token L - background L) /
 * (foreground L - background L) with `--surface-base` and `--text`.
 */
const CALIBRATION: Record<ThemeScheme, Calibration> = {
  dark: {
    surfaces: { raised: 0.0127, panel: 0.0312, sunken: -0.0099, hover: 0.1121 },
    ramp: {
      "line.subtle": 0.1035,
      line: 0.1549,
      "line.strong": 0.2216,
      "text.faint": 0.5732,
      "text.subtle": 0.7046,
      "text.muted": 0.7638,
      "text.strong": 1.0426,
      "surface.inverse": 1.0426,
    },
    hover: { lightness: 0.0375, chroma: 0.8565 },
    subtle: { lightness: 0.1208, chroma: 0.1034 },
  },
  light: {
    surfaces: { raised: 0.01, panel: -0.025, sunken: -0.045, hover: -0.09 },
    ramp: {
      "line.subtle": 0.1014,
      line: 0.1667,
      "line.strong": 0.2899,
      "text.faint": 0.5797,
      "text.subtle": 0.6812,
      "text.muted": 0.7681,
      "text.strong": 1.1159,
      "surface.inverse": 1.2204,
    },
    hover: { lightness: -0.06, chroma: 0.7857 },
    subtle: { lightness: -0.06, chroma: 0.2905 },
  },
};

/**
 * Contrast `brand` reaches on the weakest reading surface. WCAG asks 4.5:1
 * for text. The margin keeps tinted panels and 8 bit rounding above it, and
 * matches the tmuxde light brand on its sunken surface.
 */
export const BRAND_TARGET = 4.85;

/** Floors for derived secondary text on every reading surface. */
const TEXT_TARGETS: [string, number][] = [
  ["text.muted", 4.5],
  ["text.subtle", 3],
  ["text.faint", 3],
];

/** Chroma eases as `brand` moves away from the accent: share lost per unit of lightness. */
const BRAND_CHROMA_EASE = 0.5128;

const READING_SURFACES = ["surface.base", "surface.raised", "surface.panel", "surface.sunken"];

function opaque(color: Oklch): Oklch {
  return { ...color, alpha: 1 };
}

/** A point on the ramp from `background` (0) to `foreground` (1). Past 1 it keeps going. */
function ramp(background: Oklch, foreground: Oklch, position: number): Oklch {
  if (position <= 1) return fitGamut(mixOklch(background, foreground, position));
  const l = background.l + (foreground.l - background.l) * position;
  return fitGamut({ ...foreground, l });
}

function weakest(color: Oklch, surfaces: Oklch[]): number {
  return Math.min(...surfaces.map((surface) => contrastRatio(color, surface)));
}

/**
 * Move lightness toward `end` until `color` reads at `target` on every
 * surface. Chroma eases by `ease` per unit of lightness moved. A color that
 * passes already comes back as it is. When no step passes, the better of
 * `color` and `end` comes back.
 */
export function reachContrast(
  color: Oklch,
  surfaces: Oklch[],
  target: number,
  end: number,
  ease = 0,
): Oklch {
  if (weakest(color, surfaces) >= target) return color;
  const at = (t: number): Oklch => {
    const l = color.l + (end - color.l) * t;
    const c = color.c * Math.max(0, 1 - ease * Math.abs(l - color.l));
    return fitGamut({ ...color, l, c });
  };
  let low = 0;
  let high = 1;
  for (let step = 0; step < 32; step += 1) {
    const middle = (low + high) / 2;
    if (weakest(at(middle), surfaces) >= target) high = middle;
    else low = middle;
  }
  const reached = at(high);
  const ratio = weakest(reached, surfaces);
  if (ratio >= target) return reached;
  // Out of reach, for example toward the wrong end. Never make it worse.
  return ratio >= weakest(color, surfaces) ? reached : color;
}

/**
 * Tokens derived from `seeds`, by public key. `current` gives the values the
 * theme had before its seeds, used for a seed it leaves out.
 */
export function deriveSeeds(
  seeds: Seeds,
  current: ColorLookup,
  scheme: ThemeScheme,
): Map<string, Oklch> {
  const out = new Map<string, Oklch>();
  const { background: bgSeed, foreground: fgSeed, accent: accentSeed } = seeds;
  if (!bgSeed && !fgSeed && !accentSeed) return out;
  const calibration = CALIBRATION[scheme];
  const background = opaque(bgSeed ?? current("surface.base"));
  const foreground = opaque(fgSeed ?? current("text"));
  // The colors pick the direction, not the scheme, so a light background
  // in a dark theme still moves text and brand away from it. Text moves to
  // the side of the foreground, brand away from the background.
  const textEnd = foreground.l >= background.l ? 1 : 0;
  const brandEnd = background.l < 0.5 ? 1 : 0;
  const get = (key: string) => out.get(key) ?? current(key);

  if (bgSeed) {
    out.set("surface.base", background);
    for (const [name, offset] of Object.entries(calibration.surfaces)) {
      out.set(`surface.${name}`, fitGamut({ ...background, l: background.l + offset }));
    }
    out.set("text.inverse", background);
  }

  if (bgSeed || fgSeed) {
    out.set("text", foreground);
    for (const [key, position] of Object.entries(calibration.ramp)) {
      out.set(key, ramp(background, foreground, position));
    }
    const surfaces = READING_SURFACES.map(get);
    for (const [key, target] of TEXT_TARGETS) {
      out.set(key, reachContrast(get(key), surfaces, target, textEnd));
    }
  }

  if (bgSeed || accentSeed) {
    const accent = opaque(accentSeed ?? current("brand.fill"));
    const surfaces = READING_SURFACES.map(get);
    const brand = reachContrast(accent, surfaces, BRAND_TARGET, brandEnd, BRAND_CHROMA_EASE);
    out.set("brand.fill", accent);
    out.set("brand", brand);
    out.set(
      "brand.hover",
      fitGamut({
        ...brand,
        l: brand.l + calibration.hover.lightness,
        c: brand.c * calibration.hover.chroma,
      }),
    );
    out.set(
      "brand.subtle",
      fitGamut({
        ...accent,
        l: get("surface.base").l + calibration.subtle.lightness,
        c: accent.c * calibration.subtle.chroma,
      }),
    );
    const candidates = [get("surface.base"), get("surface.inverse")];
    const [first, second] = candidates.map((candidate) => contrastRatio(candidate, brand));
    out.set("brand.contrast", second! > first! ? candidates[1]! : candidates[0]!);
  }

  return out;
}
