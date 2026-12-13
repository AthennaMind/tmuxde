import type { Terminal } from "@xterm/xterm";
import { parseFontFamily } from "@/features/theming/fontFamily";

export const DEFAULT_TERMINAL_FONT = '"Cascadia Code", "IBM Plex Mono", monospace';

/** Earlier defaults, stored by persisted settings. None was a user choice. */
const RETIRED_DEFAULTS = [
  "'JetBrains Mono', 'Fira Code', 'Cascadia Code', monospace",
  '"IBM Plex Mono", monospace',
];

/** A font list in our quoted form, or the text as is when it is not a list. */
function normalized(list: string): string {
  const parsed = parseFontFamily(list);
  return parsed.ok ? parsed.value.css : list;
}

/** As typed and as settings store them, since the settings schema quotes every name. */
const RETIRED = new Set([...RETIRED_DEFAULTS, ...RETIRED_DEFAULTS.map(normalized)]);

/** The text font list for a setting, with retired defaults replaced. */
function textFontFamily(preferred: string): string {
  return RETIRED.has(preferred) ? DEFAULT_TERMINAL_FONT : preferred;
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

/** Font events the watcher listens to. `document.fonts` in the app. */
type FontEvents = Pick<FontFaceSet, "addEventListener" | "removeEventListener">;

/** Subscribes to uploads that come, go, change name or finish loading. Returns a stop function. */
export type UploadChanges = (
  listener: (change: { families: readonly string[] }) => void,
) => () => void;

/**
 * Upload changes from the fonts feature. Its module loads on first use, so
 * the terminal adds nothing to the boot chunk. The app imports it right
 * after the first render anyway.
 */
const uploadedFontChanges: UploadChanges = (listener) => {
  let stop: (() => void) | null = null;
  let stopped = false;
  void import("@/features/fonts/uploadedFonts").then(
    (fonts) => {
      if (!stopped) stop = fonts.onUploadedFontsChange(listener);
    },
    () => {},
  );
  return () => {
    stopped = true;
    stop?.();
  };
};

/** Events that land within this time cause one refresh. */
const FONT_CHANGE_SETTLE_MS = 50;

/** A face's family as a plain lower case name. Chromium quotes names with spaces. */
function plainFamily(family: string): string {
  return family
    .trim()
    .replace(/^(["'])(.*)\1$/, "$2")
    .toLowerCase();
}

/** Lower case names of the named families in a font list. Empty for text that is not a list. */
export function fontListFamilies(list: string): ReadonlySet<string> {
  const parsed = parseFontFamily(list);
  if (!parsed.ok) return new Set();
  // Our output quotes every name and leaves generic families bare.
  return new Set(
    parsed.value.css
      .split(", ")
      .filter((part) => part.startsWith('"'))
      .map((part) => part.slice(1, -1).toLowerCase()),
  );
}

/**
 * Call `onChange` when a face of `list` finishes loading, or when a font
 * uploaded on this device with one of its families comes, goes or loads.
 * A terminal measures its cells once, so it measures again then: a bold
 * face, a fallback face or an upload registered after the terminal opened
 * would otherwise keep the wrong cell size or glyphs. Events close together
 * call it once. Returns the function that stops watching.
 */
export function watchFontFaces(
  list: string,
  onChange: () => void,
  fonts: FontEvents = document.fonts,
  uploads: UploadChanges = uploadedFontChanges,
): () => void {
  const families = fontListFamilies(list);
  if (families.size === 0) return () => {};
  let timer: ReturnType<typeof setTimeout> | null = null;
  const changed = () => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      onChange();
    }, FONT_CHANGE_SETTLE_MS);
  };
  const onLoaded = (event: Event) => {
    const faces = (event as FontFaceSetLoadEvent).fontfaces ?? [];
    if (faces.some((face) => families.has(plainFamily(face.family)))) changed();
  };
  fonts.addEventListener("loadingdone", onLoaded);
  const stopUploads = uploads((change) => {
    if (change.families.some((family) => families.has(plainFamily(family)))) changed();
  });
  return () => {
    fonts.removeEventListener("loadingdone", onLoaded);
    stopUploads();
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
}
