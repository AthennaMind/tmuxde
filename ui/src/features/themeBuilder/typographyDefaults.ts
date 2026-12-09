import type { ThemeFontWeight } from "@/protocol";
import type { FontSurface } from "@/shared/fontCatalog";
import { settingDefault } from "@/features/settings/settingsSchema";
import { AUTO_LINE_HEIGHT } from "@/features/terminal/terminalStore";

/**
 * What a surface draws while neither the theme nor its parents set a value
 * and the user has no Text setting for it. The Typography panel shows these
 * as inherited values.
 *
 * Code and terminal values come from the settings registry. The settings
 * bridge falls back to the same defaults, so these are what the terminal,
 * the editor and the file views draw. Interface and reading values have no
 * TypeScript source. They are the fallbacks of the `--ui-font-<surface>-*`
 * variables in `app/globals.css`, and a test reads them there.
 */
export interface UnsetFont {
  /** Null while each element keeps its own weight. */
  weight: ThemeFontWeight | null;
  /** Terminal only. Null elsewhere. */
  boldWeight: ThemeFontWeight | null;
  /** In px. Null while each view keeps its own size. */
  size: number | null;
  /** A multiple of the size. Null while each view picks its own: Auto. */
  lineHeight: number | null;
  /** In em. */
  letterSpacing: number;
}

/** Fallbacks in `app/globals.css`. */
const CSS_FALLBACKS = {
  /** `--ui-font-sans-weight` on the body. */
  sansWeight: 400,
  /** `--ui-font-sans-tracking`, in em. */
  sansLetterSpacing: -0.003,
  /** `--ui-font-chrome-tracking`, in em. */
  chromeLetterSpacing: 0,
} as const;

export function unsetFont(surface: FontSurface): UnsetFont {
  switch (surface) {
    case "chrome":
      // The chrome weight rule has no fallback. Each element keeps its own weight.
      return {
        weight: null,
        boldWeight: null,
        size: null,
        lineHeight: null,
        letterSpacing: CSS_FALLBACKS.chromeLetterSpacing,
      };
    case "sans":
      return {
        weight: CSS_FALLBACKS.sansWeight,
        boldWeight: null,
        size: null,
        lineHeight: null,
        letterSpacing: CSS_FALLBACKS.sansLetterSpacing,
      };
    case "code":
      return {
        weight: settingDefault("editor.fontWeight"),
        boldWeight: null,
        // No setting holds a code size. The editor, file tabs and phones each keep their own.
        size: null,
        lineHeight: settingDefault("editor.lineHeight"),
        letterSpacing: settingDefault("editor.letterSpacing"),
      };
    case "terminal":
      return {
        weight: settingDefault("terminal.fontWeight"),
        boldWeight: settingDefault("terminal.boldWeight"),
        // This device's default. It depends on the window width.
        size: settingDefault("terminal.fontSize"),
        lineHeight: settingDefault("terminal.lineHeight"),
        letterSpacing: settingDefault("terminal.letterSpacing"),
      };
  }
}

/**
 * Where a slider rests while its value is Auto, so a first key press steps
 * from there. Size: the editor's 14px, `MONACO_FONT_SIZE`, which a test
 * checks. That module loads Monaco, so it is not imported here. Line
 * height: `AUTO_LINE_HEIGHT`, where the Code line height row in Text
 * starts too.
 */
export const AUTO_START = { size: 14, lineHeight: AUTO_LINE_HEIGHT } as const;
