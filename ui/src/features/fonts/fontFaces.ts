import { FONT_FORMAT_CSS, weightDescriptor, type UploadedFont } from "./fontFiles";

/**
 * Uploaded fonts as faces CSS can use.
 *
 * Each stored file gets a blob URL and a FontFace with that URL as its
 * source, added to `document.fonts`. The browser reads and decodes a file
 * only when text on the page uses its family, as with bundled fonts, so
 * registering twenty files at boot costs twenty handles. CSP allows
 * `blob:` fonts.
 */

export interface FaceEvents {
  /** The browser loaded the face, because text used it. */
  loaded: () => void;
  /** The browser could not read the file. */
  failed: () => void;
}

export interface FaceRegistry {
  /** Make one font available to CSS. Returns the function that takes it away. */
  add: (font: UploadedFont, blob: Blob, events: FaceEvents) => () => void;
}

/**
 * A FontFace for a name the bare way, or quoted when the browser parses
 * the name as CSS and rejects it. Chromium and WebKit take the name as
 * written. Firefox parses it, so a name such as 0xProto needs quotes there.
 * Names hold no quotes or backslashes, see `checkFamilyName`.
 */
function createFace(family: string, source: string, descriptors: FontFaceDescriptors): FontFace {
  const face = new FontFace(family, source, descriptors);
  if (face.status !== "error") return face;
  face.loaded.catch(() => {});
  return new FontFace(`"${family}"`, source, descriptors);
}

/** Faces in `document.fonts`, or null where the page has no FontFace API. */
export function documentFaceRegistry(): FaceRegistry | null {
  if (
    typeof document === "undefined" ||
    !document.fonts ||
    typeof FontFace === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return null;
  }
  return {
    add(font, blob, events) {
      const url = URL.createObjectURL(blob);
      const face = createFace(
        font.family,
        `url("${url}") format("${FONT_FORMAT_CSS[font.format]}")`,
        {
          weight: weightDescriptor(font.weight),
          style: font.style,
          display: "swap",
        },
      );
      let active = true;
      face.loaded.then(
        () => {
          if (active) events.loaded();
        },
        () => {
          if (active) events.failed();
        },
      );
      try {
        document.fonts.add(face);
      } catch {
        events.failed();
      }
      return () => {
        active = false;
        document.fonts.delete(face);
        URL.revokeObjectURL(url);
      };
    },
  };
}

/**
 * Whether this browser decodes the bytes as a font. Runs once per upload,
 * never at boot. True where the page has no FontFace API to ask.
 */
export async function browserReadsFont(bytes: ArrayBuffer): Promise<boolean> {
  if (typeof FontFace === "undefined") return true;
  try {
    await new FontFace("tmuxde-font-check", bytes).load();
    return true;
  } catch {
    return false;
  }
}
