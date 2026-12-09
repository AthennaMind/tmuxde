import type { ThemeEntry } from "@/protocol";
import { parseColor } from "@/shared/color";
import type { CompiledScheme } from "@/features/theming/compileTheme";
import { PAGE_TOKEN } from "@/features/theming/contrastReport";
import { parseColorReference } from "@/features/theming/palette";
import { fixPaletteContrast } from "@/features/theming/paletteTools";
import { withColor } from "@/features/theming/themeEditing";
import type { ContrastPair } from "@/features/theming/tokenRegistry";
import { colorTextLike } from "./paletteEditing";

/**
 * Contrast fixes of the builder, without React. A pair moves its text or
 * mark, else its fill when the text sits on a locked surface. Lightness
 * only, so hues stay.
 *
 * Where a color comes from decides what moves. A token that refers to the
 * palette moves that palette entry, and every token on the entry follows.
 * A token with a color of its own moves that color. A token the theme
 * leaves unset gets the fixed color as its own, since its parent cannot
 * change from here.
 */

export interface ContrastFix {
  theme: ThemeEntry;
  /** Palette entries and token colors that moved. */
  moved: string[];
  /** Pairs still under their floor, for example two locked surfaces. */
  unresolved: ContrastPair[];
}

/**
 * Fix `pairs` of a theme. Pass the failing pairs to fix and the passing
 * ones to keep: a color that moves stays readable on every pair it is in.
 */
export function fixThemeContrast(
  theme: ThemeEntry,
  compiled: CompiledScheme,
  pairs: readonly ContrastPair[],
): ContrastFix {
  const roles: Record<string, string> = {};
  // The page too, since translucent colors show over it.
  const tokens = new Set([
    PAGE_TOKEN,
    ...pairs.flatMap((pair) => [pair.foreground, pair.background]),
  ]);
  for (const token of tokens) {
    const own = theme.colors?.[token]?.trim();
    const usable =
      own &&
      (parseColorReference(own)
        ? Object.hasOwn(compiled.palette, parseColorReference(own)!.key)
        : parseColor(own) !== null);
    if (usable) roles[token] = own;
    else if (compiled.hex[token]) roles[token] = compiled.hex[token];
  }
  const result = fixPaletteContrast({
    palette: compiled.palette,
    scheme: compiled.scheme,
    colors: roles,
    pairs,
  });
  let next = theme;
  const moved: string[] = [];
  for (const change of result.changes) {
    const [block, ...rest] = change.key.split(".");
    const key = rest.join(".");
    if (block === "palette") {
      next = withColor(next, "palette", key, colorTextLike(change.after, next.palette?.[key]));
    } else if (block === "colors") {
      next = withColor(next, "colors", key, colorTextLike(change.after, theme.colors?.[key]));
    } else {
      continue;
    }
    moved.push(change.key);
  }
  return { theme: next, moved, unresolved: result.unresolved };
}
