import type { Terminal } from "@xterm/xterm";
import { parseFontFamily } from "@/features/theming/fontFamily";

export const DEFAULT_TERMINAL_FONT = '"Cascadia Code", "IBM Plex Mono", monospace';

/** Earlier defaults, stored by persisted settings. None was a user choice. */
const RETIRED_DEFAULTS = new Set([
  "'JetBrains Mono', 'Fira Code', 'Cascadia Code', monospace",
  '"IBM Plex Mono", monospace',
]);

/** The text font list for a setting, with retired defaults replaced. */
function textFontFamily(preferred: string): string {
  return RETIRED_DEFAULTS.has(preferred) ? DEFAULT_TERMINAL_FONT : preferred;
}

// This face contains only symbols. Text still uses the user's preferred font.
export function terminalFontFamily(preferred: string) {
  return `"Symbols Nerd Font Mono", ${textFontFamily(preferred)}`;
}

/** Faces the refresh always loads. Cascadia Code is one variable file for every weight. */
const ALWAYS_LOADED = new Set(['"Symbols Nerd Font Mono"', '"Cascadia Code"']);

/**
 * The first family of a font list in quoted CSS form, or null when it is a
 * generic family, one that always loads, or text that is not a font list.
 */
export function firstFontFace(list: string): string | null {
  const parsed = parseFontFamily(list);
  if (!parsed.ok) return null;
  // Our output quotes every name and leaves generic families bare.
  const [first] = parsed.value.css.split(", ");
  if (!first?.startsWith('"') || ALWAYS_LOADED.has(first)) return null;
  return first;
}

/**
 * Wait for the icon face, Cascadia Code and the first face of `font`, then
 * remeasure and repaint. Renderers cache glyphs and cell sizes from the
 * face they saw, and a bundled face such as IBM Plex Mono loads only when
 * asked for.
 */
export async function refreshWhenFontLoads(
  terminal: Pick<Terminal, "element" | "rows" | "clearTextureAtlas" | "refresh">,
  fonts: Pick<FontFaceSet, "load"> = document.fonts,
  onReady: () => void = () => {},
  font?: { family: string; weight: number },
) {
  try {
    const loads = [
      fonts.load('16px "Symbols Nerd Font Mono"', "\ue0b0"),
      // One variable file serves every weight.
      fonts.load('400 16px "Cascadia Code"', "W"),
    ];
    const preferred = font ? firstFontFace(textFontFamily(font.family)) : null;
    // Static faces have one file per weight, so ask for the weight in use.
    if (font && preferred) loads.push(fonts.load(`${font.weight} 16px ${preferred}`, "W"));
    const results = await Promise.allSettled(loads);
    if (!results.some((result) => result.status === "fulfilled")) return;
    if (!terminal.element?.isConnected) return;
    onReady();
    // Renderers can cache missing glyphs before the font download finishes.
    terminal.clearTextureAtlas();
    terminal.refresh(0, terminal.rows - 1);
  } catch {
    // Keep the terminal usable if the font cannot load.
  }
}
