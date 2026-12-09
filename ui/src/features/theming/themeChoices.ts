import {
  THEME_TERMINAL_KEYS,
  type DeviceAppearance,
  type ThemeEntry,
  type ThemeMode,
  type ThemeScheme,
} from "@/protocol";
import {
  DEFAULT_TERMINAL_THEME,
  terminalThemes,
  type TerminalTheme,
} from "@/features/terminal/terminalThemes";
import { contrastRatio, parseColor, toHex } from "@/shared/color";
import { DEFAULT_THEME_IDS, isBuiltinThemeId } from "./builtinThemes";
import {
  compileScheme,
  createThemeLibrary,
  themePair,
  type CompiledScheme,
  type ThemeLibrary,
} from "./compileTheme";
import { CONTRAST_PAIRS } from "./tokenRegistry";

/**
 * What the Theming tab and the theme picker show, without React.
 *
 * Cards compile every theme in the library. Compiles are kept per library,
 * and the library per `themes` array, which the theming store keeps as the
 * same object until the themes change. So a reopened tab, a second gallery
 * row and the palette all reuse the same compiles.
 *
 * The library here leaves out the preview draft. Cards show saved themes.
 */

const libraries = new WeakMap<readonly ThemeEntry[], ThemeLibrary>();
const compiles = new WeakMap<ThemeLibrary, Map<string, CompiledScheme>>();
const warnings = new WeakMap<ThemeLibrary, Map<string, ThemeWarnings>>();

/** Built in and saved user themes, without any preview. */
export function savedThemeLibrary(themes: readonly ThemeEntry[]): ThemeLibrary {
  let library = libraries.get(themes);
  if (!library) {
    library = createThemeLibrary(themes);
    libraries.set(themes, library);
  }
  return library;
}

/** One theme compiled in one scheme, kept for the life of the library. */
export function compiledTheme(
  library: ThemeLibrary,
  id: string,
  scheme: ThemeScheme,
): CompiledScheme {
  let byKey = compiles.get(library);
  if (!byKey) {
    byKey = new Map();
    compiles.set(library, byKey);
  }
  const key = `${scheme}:${id}`;
  let compiled = byKey.get(key);
  if (!compiled) {
    compiled = compileScheme(library, id, scheme);
    byKey.set(key, compiled);
  }
  return compiled;
}

/** Themes of one scheme, built ins first, then user themes in file order. */
export function themesOfScheme(library: ThemeLibrary, scheme: ThemeScheme): ThemeEntry[] {
  return library.themes.filter((theme) => theme.scheme === scheme);
}

/**
 * The card a gallery row shows as chosen: the selected id when the library
 * has it in this scheme, else the tmuxde theme the engine falls back to.
 */
export function shownThemeId(library: ThemeLibrary, scheme: ThemeScheme, selected: string): string {
  const entry = library.get(selected);
  return entry && entry.scheme === scheme ? entry.id : DEFAULT_THEME_IDS[scheme];
}

export interface ThemeWarnings {
  /** Issues of the compile: bad values, unknown keys, broken `extends`. */
  issues: number;
  /** Pairs of `CONTRAST_PAIRS` under their floor. */
  contrast: number;
}

/** Pairs of the registry that fall under their floor in a compiled theme. */
export function contrastFailures(compiled: CompiledScheme): number {
  let count = 0;
  for (const pair of CONTRAST_PAIRS) {
    const foreground = compiled.colors[pair.foreground];
    const background = compiled.colors[pair.background];
    if (foreground && background && contrastRatio(foreground, background) < pair.minimum) {
      count += 1;
    }
  }
  return count;
}

/**
 * Problems a card warns about. Built in themes pass the contrast test, so
 * only user themes are measured.
 */
export function themeWarnings(library: ThemeLibrary, theme: ThemeEntry): ThemeWarnings {
  let byId = warnings.get(library);
  if (!byId) {
    byId = new Map();
    warnings.set(library, byId);
  }
  let found = byId.get(theme.id);
  if (!found) {
    const compiled = compiledTheme(library, theme.id, theme.scheme);
    found = {
      issues: compiled.issues.length,
      contrast: isBuiltinThemeId(theme.id) ? 0 : contrastFailures(compiled),
    };
    byId.set(theme.id, found);
  }
  return found;
}

/** Short text for a warning badge's title. Empty when there is nothing to say. */
export function warningsText({ issues, contrast }: ThemeWarnings): string {
  const parts: string[] = [];
  if (issues > 0) parts.push(issues === 1 ? "1 issue" : `${issues} issues`);
  if (contrast > 0) {
    parts.push(contrast === 1 ? "1 contrast warning" : `${contrast} contrast warnings`);
  }
  return parts.join(", ");
}

export interface TerminalPaletteOption {
  /** `terminal.theme` value. */
  key: string;
  name: string;
  palette: TerminalTheme;
  /** Comes from a user theme. */
  user: boolean;
}

/** Our hex form of a palette color, so case and short forms compare equal. */
function paletteHex(text: string | undefined): string | null {
  const color = text === undefined ? null : parseColor(text);
  return color ? toHex(color, color.alpha < 1) : null;
}

/** True when `palette` has every color `named` sets. Compiles fill the colors it leaves out. */
function repeatsPalette(named: TerminalTheme, palette: TerminalTheme): boolean {
  return THEME_TERMINAL_KEYS.every(
    (key) => named[key] === undefined || paletteHex(named[key]) === paletteHex(palette[key]),
  );
}

/** True when the theme has a terminal block of its own with at least one color. */
function hasTerminalBlock(theme: ThemeEntry): boolean {
  return !!theme.terminal && Object.keys(theme.terminal).length > 0;
}

/**
 * Choices of the terminal palette grid: Match app, the named palettes, then
 * themes with a terminal block of their own. A theme whose id is a named
 * palette is left out, since that name picks the palette. A built in theme
 * that only repeats a named palette is left out too.
 */
export function terminalPaletteOptions(
  library: ThemeLibrary,
  appPalette: TerminalTheme,
): TerminalPaletteOption[] {
  const named = Object.entries(terminalThemes);
  const options: TerminalPaletteOption[] = [
    { key: DEFAULT_TERMINAL_THEME, name: "Match app", palette: appPalette, user: false },
    ...named.map(([key, palette]) => ({ key, name: palette.name, palette, user: false })),
  ];
  for (const theme of library.themes) {
    if (!hasTerminalBlock(theme) || Object.hasOwn(terminalThemes, theme.id)) continue;
    if (theme.id === DEFAULT_TERMINAL_THEME) continue;
    const builtin = isBuiltinThemeId(theme.id);
    const palette = compiledTheme(library, theme.id, theme.scheme).terminal;
    if (builtin && named.some(([, entry]) => repeatsPalette(entry, palette))) continue;
    options.push({ key: theme.id, name: theme.name, palette, user: !builtin });
  }
  return options;
}

/** Display name of a `terminal.theme` value. */
export function terminalPaletteName(key: string, library: ThemeLibrary): string {
  if (key === DEFAULT_TERMINAL_THEME) return "Match app";
  if (Object.hasOwn(terminalThemes, key)) return terminalThemes[key]!.name;
  return library.get(key)?.name ?? key;
}

/** Display name of a theme id. Unknown ids show as they are. */
export function themeName(id: string, library: ThemeLibrary): string {
  return library.get(id)?.name ?? id;
}

const MODE_NAMES: Record<ThemeMode, string> = {
  light: "Light",
  dark: "Dark",
  system: "System",
};

/** "Dark, Tokyo Night" or "System, Nord and Solarized Light", plus its own terminal colors. */
export function deviceChoiceSummary(
  entry: Pick<DeviceAppearance, "mode" | "darkTheme" | "lightTheme" | "terminalTheme">,
  library: ThemeLibrary,
): string {
  const dark = themeName(entry.darkTheme, library);
  const light = themeName(entry.lightTheme, library);
  const themes =
    entry.mode === "dark" ? dark : entry.mode === "light" ? light : `${dark} and ${light}`;
  const terminal = entry.terminalTheme ?? DEFAULT_TERMINAL_THEME;
  const palette =
    terminal === DEFAULT_TERMINAL_THEME
      ? ""
      : `. Terminal colors ${terminalPaletteName(terminal, library)}`;
  return `${MODE_NAMES[entry.mode]}, ${themes}${palette}`;
}

/**
 * What picking `id` offers for the other scheme: its pair, when the pair
 * counts and the other scheme shows something else now. Null otherwise.
 */
export function pairOffer(
  library: ThemeLibrary,
  id: string,
  selection: { darkTheme: string; lightTheme: string },
): { scheme: ThemeScheme; themeId: string } | null {
  const theme = library.get(id);
  const pair = theme ? themePair(library, theme) : null;
  if (!pair) return null;
  const shown = shownThemeId(
    library,
    pair.scheme,
    pair.scheme === "dark" ? selection.darkTheme : selection.lightTheme,
  );
  return shown === pair.id ? null : { scheme: pair.scheme, themeId: pair.id };
}

/** The schemes a device shows in its mode, for its small preview. */
export function deviceSchemes(mode: ThemeMode): ThemeScheme[] {
  return mode === "system" ? ["dark", "light"] : [mode];
}

/** True when two choices match in mode, themes and terminal palette. */
export function sameDeviceChoice(
  a: Pick<DeviceAppearance, "mode" | "darkTheme" | "lightTheme" | "terminalTheme">,
  b: Pick<DeviceAppearance, "mode" | "darkTheme" | "lightTheme" | "terminalTheme">,
): boolean {
  return (
    a.mode === b.mode &&
    a.darkTheme === b.darkTheme &&
    a.lightTheme === b.lightTheme &&
    (a.terminalTheme ?? DEFAULT_TERMINAL_THEME) === (b.terminalTheme ?? DEFAULT_TERMINAL_THEME)
  );
}

/** "Updated just now", "Updated 5 minutes ago", up to a date after a week. */
export function updatedLabel(updatedAt: string, now: number = Date.now()): string {
  const time = Date.parse(updatedAt);
  if (!Number.isFinite(time)) return "Update time unknown";
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return "Updated just now";
  if (minutes < 60) return `Updated ${minutes} ${minutes === 1 ? "minute" : "minutes"} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Updated ${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `Updated ${days} ${days === 1 ? "day" : "days"} ago`;
  return `Updated ${new Date(time).toLocaleDateString()}`;
}

/** Other devices, newest first. This device is left out. */
export function otherDevices(
  devices: Readonly<Record<string, DeviceAppearance>>,
  ownId: string,
): [string, DeviceAppearance][] {
  return Object.entries(devices)
    .filter(([id]) => id !== ownId)
    .sort(([, a], [, b]) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));
}
