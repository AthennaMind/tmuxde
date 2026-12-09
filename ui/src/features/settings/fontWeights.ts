import { THEME_FONT_WEIGHTS, type ThemeFontWeight } from "@/protocol";
import { SYMBOLS_FONT_FAMILY, fontByFamily } from "@/shared/fontCatalog";
import { parseFontFamily } from "@/features/theming/fontFamily";

/**
 * Weights a Text row offers for a font list.
 *
 * A bundled family offers the weights its files draw without synthesis,
 * from the font catalog. A family uploaded on this device offers the
 * weights its files cover. Any other family, installed or unknown, offers
 * all nine, since the browser picks the nearest face it has. The value in
 * effect is always a choice, so a theme's weight shows even when the
 * family lacks it.
 */

/** One uploaded face: its family and the weights its file draws. */
export interface UploadedWeights {
  family: string;
  weight: { min: number; max: number };
}

export const WEIGHT_NAMES: Readonly<Record<ThemeFontWeight, string>> = {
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

/** The first named family of a font list, skipping the icon face. Null for none. */
export function leadFontFamily(list: string | null | undefined): string | null {
  if (!list) return null;
  const parsed = parseFontFamily(list);
  if (!parsed.ok) return null;
  // Our CSS quotes names and leaves generic families bare.
  for (const part of parsed.value.css.split(", ")) {
    if (!part.startsWith('"')) continue;
    const name = part.slice(1, -1);
    if (name.toLowerCase() !== SYMBOLS_FONT_FAMILY.toLowerCase()) return name;
  }
  return null;
}

/**
 * The weights a row offers for `list`, with `current` among them, lightest
 * first. `uploads` are the faces uploaded on this device.
 */
export function weightChoices(
  list: string | null | undefined,
  current: ThemeFontWeight,
  uploads: readonly UploadedWeights[] = [],
): ThemeFontWeight[] {
  const lead = leadFontFamily(list)?.toLowerCase();
  const faces = lead ? uploads.filter((face) => face.family.toLowerCase() === lead) : [];
  if (faces.length > 0) {
    return THEME_FONT_WEIGHTS.filter(
      (weight) =>
        weight === current ||
        faces.some((face) => face.weight.min <= weight && weight <= face.weight.max),
    );
  }
  const font = lead ? fontByFamily(lead) : undefined;
  return THEME_FONT_WEIGHTS.filter(
    (weight) => weight === current || !font || font.weights.includes(weight),
  );
}
