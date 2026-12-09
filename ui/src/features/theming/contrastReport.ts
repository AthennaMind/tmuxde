import { contrastRatio, type Oklch } from "@/shared/color";
import { CONTRAST_PAIRS, tokenByKey, type ContrastPair } from "./tokenRegistry";

/**
 * The theme editor's contrast report, without React: every pair of
 * `CONTRAST_PAIRS`, the list the built in themes are tested against, with
 * its ratio in a compiled theme.
 */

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

/** Every pair whose two colors the theme has. */
export function contrastReport(
  colors: Readonly<Record<string, Oklch>>,
  pairs: readonly ContrastPair[] = CONTRAST_PAIRS,
): ContrastReport {
  const rows: ContrastRow[] = [];
  for (const pair of pairs) {
    const foreground = colors[pair.foreground];
    const background = colors[pair.background];
    if (!foreground || !background) continue;
    const ratio = contrastRatio(foreground, background);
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

/** The ratio of one pair of colors in a compiled theme, or null when one is missing. */
export function pairRatio(
  colors: Readonly<Record<string, Oklch>>,
  foreground: string,
  background: string,
): number | null {
  const a = colors[foreground];
  const b = colors[background];
  return a && b ? contrastRatio(a, b) : null;
}
