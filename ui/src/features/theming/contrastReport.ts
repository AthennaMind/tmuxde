import { blendOver, contrastRatio, type Oklch } from "@/shared/color";
import { CONTRAST_PAIRS, tokenByKey, type ContrastPair } from "./tokenRegistry";

/**
 * The theme builder's contrast report, without React: every pair of
 * `CONTRAST_PAIRS`, the list the built in themes are tested against, with
 * its ratio in a compiled theme.
 *
 * Translucent colors are measured as they show: the background over the
 * page, `surface.base`, and the foreground over that. `contrastRatio`
 * alone ignores alpha, so a faint token would read better here than on
 * screen.
 */

/** The page every translucent color sits on. */
export const PAGE_TOKEN = "surface.base";

function opaque(color: Oklch): Oklch {
  return color.alpha >= 1 ? color : { ...color, alpha: 1 };
}

/**
 * The ratio of a foreground on a background as they show over the page.
 * Opaque colors measure as they are.
 */
export function shownRatio(foreground: Oklch, background: Oklch, page: Oklch | undefined): number {
  const ground = opaque(page ?? background);
  const back = background.alpha >= 1 ? background : opaque(blendOver(background, ground));
  const front = foreground.alpha >= 1 ? foreground : opaque(blendOver(foreground, back));
  return contrastRatio(front, back);
}

export interface ContrastRow extends ContrastPair {
  /** WCAG 2 ratio, 1 to 21. */
  ratio: number;
  pass: boolean;
  foregroundLabel: string;
  backgroundLabel: string;
}

export interface ContrastReport {
  /** Failing pairs first, the furthest under their floor at the top, then passing pairs. */
  rows: ContrastRow[];
  failing: number;
}

function label(key: string): string {
  return tokenByKey(key)?.label ?? key;
}

/** Every pair whose two colors the theme has, measured as they show over the page. */
export function contrastReport(
  colors: Readonly<Record<string, Oklch>>,
  pairs: readonly ContrastPair[] = CONTRAST_PAIRS,
): ContrastReport {
  const rows: ContrastRow[] = [];
  for (const pair of pairs) {
    const foreground = colors[pair.foreground];
    const background = colors[pair.background];
    if (!foreground || !background) continue;
    const ratio = shownRatio(foreground, background, colors[PAGE_TOKEN]);
    rows.push({
      ...pair,
      ratio,
      pass: ratio >= pair.minimum,
      foregroundLabel: label(pair.foreground),
      backgroundLabel: label(pair.background),
    });
  }
  const failing = rows.filter((row) => !row.pass).sort((a, b) => shortfall(a) - shortfall(b));
  const passing = rows.filter((row) => row.pass);
  return { rows: [...failing, ...passing], failing: failing.length };
}

/** How far a pair reaches toward its floor. Under 1 fails. */
function shortfall(row: ContrastRow): number {
  return row.ratio / row.minimum;
}

/**
 * A ratio as "4.49:1". Rounded down, so a pair just under its floor never
 * reads as reaching it. A hair of slack keeps float noise, such as
 * 20.999998 for white on black, from losing a whole step.
 */
export function formatRatio(ratio: number): string {
  return `${(Math.floor(ratio * 100 + 0.001) / 100).toFixed(2)}:1`;
}

/**
 * The ratio of one pair of colors in a compiled theme, as they show over
 * the page, or null when one is missing.
 */
export function pairRatio(
  colors: Readonly<Record<string, Oklch>>,
  foreground: string,
  background: string,
): number | null {
  const a = colors[foreground];
  const b = colors[background];
  return a && b ? shownRatio(a, b, colors[PAGE_TOKEN]) : null;
}
