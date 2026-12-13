import { FONT_CATALOG, type FontKind, type FontSurface } from "@/shared/fontCatalog";
import { parseFontFamily } from "@/features/theming/fontFamily";

/**
 * Rows of the font picker, without React: bundled families from the
 * catalog and families uploaded on this device.
 */

export interface FontChoice {
  /** Unique among the rows. */
  key: string;
  family: string;
  source: "bundled" | "upload";
  /** Draws coding ligatures by default. Unknown, so false, for uploads. */
  ligatures: boolean;
}

export interface FontGroup {
  kind: FontKind | "device";
  label: string;
  fonts: FontChoice[];
}

/** Heading of uploaded fonts and names typed for installed ones. */
export const DEVICE_GROUP_LABEL = "On this device";

/** The first named family of a font list, or null for a list of generic families only or bad text. */
export function leadFamily(list: string | undefined): string | null {
  if (!list?.trim()) return null;
  const parsed = parseFontFamily(list);
  if (!parsed.ok) return null;
  // Our CSS quotes names and leaves generic families bare.
  const first = parsed.value.css.split(", ").find((part) => part.startsWith('"'));
  return first ? first.slice(1, -1) : null;
}

/** True when `family` is one of `uploads`, without regard to ASCII case. */
export function isUploadIn(family: string, uploads: readonly string[]): boolean {
  const lower = family.toLowerCase();
  return uploads.some((name) => name.toLowerCase() === lower);
}

/**
 * The hint under a font list: the names this device lacks, or a note when
 * the font in use is uploaded here. Null leaves the default hint.
 */
export function fontListStatus(
  missing: readonly string[],
  lead: string | null,
  uploads: readonly string[],
): string | null {
  if (missing.length > 0) {
    return `Not on this device: ${missing.join(", ")}. The next font in the list shows.`;
  }
  if (lead && isUploadIn(lead, uploads)) {
    return `${lead} is uploaded on this device. Other devices show the next font in the list.`;
  }
  return null;
}

/** The row key of a family: its upload when there is one, else its catalog entry. */
export function choiceKey(family: string, uploads: readonly string[] = []): string | null {
  const lower = family.toLowerCase();
  if (isUploadIn(family, uploads)) return `upload:${lower}`;
  const font = FONT_CATALOG.find((entry) => entry.family.toLowerCase() === lower);
  return font ? `bundled:${font.id}` : null;
}

/**
 * Families for one surface. Uploads come first, under On this device,
 * for every surface, since their kind is not known. Then the catalog by
 * kind: code and terminal list mono faces only, reading text lists sans
 * first, and the interface lists mono first, since tmuxde draws its chrome
 * in the code face. `uploads` holds one name per family.
 */
export function fontGroups(
  surface: FontSurface,
  query = "",
  uploads: readonly string[] = [],
): FontGroup[] {
  const needle = query.trim().toLowerCase();
  const match = (family: string) => !needle || family.toLowerCase().includes(needle);
  const device: FontGroup = {
    kind: "device",
    label: DEVICE_GROUP_LABEL,
    fonts: uploads.filter(match).map((family) => ({
      key: `upload:${family.toLowerCase()}`,
      family,
      source: "upload",
      ligatures: false,
    })),
  };
  const group = (kind: FontKind): FontGroup => ({
    kind,
    label: kind === "mono" ? "Monospace" : "Sans serif",
    fonts: FONT_CATALOG.filter((font) => font.kind === kind && match(font.family)).map((font) => ({
      key: `bundled:${font.id}`,
      family: font.family,
      source: "bundled",
      ligatures: font.ligatures,
    })),
  });
  const kinds: FontKind[] =
    surface === "code" || surface === "terminal"
      ? ["mono"]
      : surface === "sans"
        ? ["sans", "mono"]
        : ["mono", "sans"];
  return [device, ...kinds.map(group)].filter((entry) => entry.fonts.length > 0);
}
