import { isUploadedFamily, useUploadedFontsStore } from "@/features/fonts/uploadedFonts";
import { parseFontFamily } from "./fontFamily";

/**
 * Whether the fonts a theme names exist on this device.
 *
 * A font uploaded on this device counts, as soon as the stored list is
 * read. `document.fonts.check` answers for faces the page declares, such
 * as the bundled fonts. For any other name some browsers answer true even
 * when no such font is installed. So a name the page does not declare is
 * also measured: text set in it must differ in width from the generic
 * fallbacks. Nothing loads from the network. CSP blocks remote fonts anyway.
 */

export interface FontListReport {
  /** Why the text is not a font list, or null. */
  error: string | null;
  /** Named fonts this device lacks, in list order. */
  missing: string[];
  /** The text names at least one font. */
  named: boolean;
}

/** Check a font list against `available`. Generic families such as monospace always exist. */
export function fontListReport(
  text: string,
  available: (family: string) => boolean,
): FontListReport {
  if (text.trim() === "") return { error: null, missing: [], named: false };
  const parsed = parseFontFamily(text);
  if (!parsed.ok) return { error: `${parsed.reason}.`, missing: [], named: false };
  // Our CSS quotes every name and leaves generic families bare. Names hold no commas.
  const names = parsed.value.css
    .split(", ")
    .filter((part) => part.startsWith('"'))
    .map((part) => part.slice(1, -1));
  return {
    error: null,
    missing: names.filter((name) => !available(name)),
    named: names.length > 0,
  };
}

const known = new Map<string, boolean>();
/** The upload list the answers in `known` were found with. */
let knownRevision = 0;
const SAMPLE = "mmmmmmmmmmlli10OWQ@#";
const FALLBACKS = ["monospace", "serif", "sans-serif"] as const;

function declaredByPage(family: string): boolean {
  let found = false;
  document.fonts.forEach((face) => {
    if (face.family.replace(/^["']|["']$/g, "") === family) found = true;
  });
  return found;
}

function measured(family: string): boolean {
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return true;
  return FALLBACKS.some((fallback) => {
    context.font = `72px ${fallback}`;
    const plain = context.measureText(SAMPLE).width;
    context.font = `72px "${family}", ${fallback}`;
    return context.measureText(SAMPLE).width !== plain;
  });
}

/** True when the device can draw the font. True outside a browser. */
export function isFontAvailable(family: string): boolean {
  if (isUploadedFamily(family)) return true;
  if (typeof document === "undefined" || !document.fonts) return true;
  // Uploads come and go, and the page declares their faces while they stay.
  const revision = useUploadedFontsStore.getState().revision;
  if (revision !== knownRevision) {
    known.clear();
    knownRevision = revision;
  }
  const cached = known.get(family);
  if (cached !== undefined) return cached;
  let result: boolean;
  try {
    result =
      declaredByPage(family) || (document.fonts.check(`16px "${family}"`) && measured(family));
  } catch {
    result = true;
  }
  known.set(family, result);
  return result;
}
