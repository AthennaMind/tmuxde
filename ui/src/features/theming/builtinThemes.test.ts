import { describe, expect, it } from "vitest";
import { THEME_ID_PATTERN, ThemeEntry, ThemeList } from "@/protocol";
import { terminalThemes } from "@/features/terminal/terminalThemes";
import {
  BUILTIN_THEMES,
  DEFAULT_THEME_IDS,
  builtinTheme,
  isBuiltinThemeId,
  isTmuxdeThemeId,
} from "./builtinThemes";
import { parseFontFamily } from "./fontFamily";
import { THEME_TOKENS } from "./tokenRegistry";

/** The themes beyond the tmuxde pair, their scheme and their named terminal palette. */
const NEW_THEMES = [
  ["highContrastDark", "High Contrast Dark", "dark", "highContrastDark"],
  ["tokyoNight", "Tokyo Night", "dark", "tokyoNight"],
  ["catppuccinMocha", "Catppuccin Mocha", "dark", "catppuccin"],
  ["nord", "Nord", "dark", "nord"],
  ["solarizedLight", "Solarized Light", "light", "solarizedLight"],
] as const;

/** Faces `app/globals.css` bundles, plus the generic fallbacks. */
const BUNDLED_FAMILIES = new Set([
  "Cascadia Code",
  "IBM Plex Sans",
  "IBM Plex Mono",
  "monospace",
  "sans-serif",
]);

const COLOR_KEYS = THEME_TOKENS.filter((token) => token.kind === "color")
  .map((token) => token.key)
  .sort();

describe("BUILTIN_THEMES", () => {
  it("are valid theme entries with unique ids", () => {
    expect(ThemeList.safeParse(BUILTIN_THEMES).success).toBe(true);
    for (const theme of BUILTIN_THEMES) {
      expect(ThemeEntry.safeParse(theme).success, theme.id).toBe(true);
      expect(theme.id, theme.id).toMatch(THEME_ID_PATTERN);
    }
    const ids = BUILTIN_THEMES.map((theme) => theme.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("start with the tmuxde pair, which list no colors", () => {
    expect(BUILTIN_THEMES.slice(0, 2).map((theme) => theme.id)).toEqual([
      "tmuxdeDark",
      "tmuxdeLight",
    ]);
    for (const id of ["tmuxdeDark", "tmuxdeLight"]) {
      const theme = builtinTheme(id)!;
      expect(theme.colors, id).toBeUndefined();
      expect(theme.seeds, id).toBeUndefined();
      expect(theme.extends, id).toBeUndefined();
    }
    expect(builtinTheme("tmuxdeDark")!.scheme).toBe("dark");
    expect(builtinTheme("tmuxdeLight")!.scheme).toBe("light");
  });

  it("give the tmuxde pair the tmuxde terminal palettes", () => {
    for (const id of ["tmuxdeDark", "tmuxdeLight"]) {
      const { name: _name, ...palette } = terminalThemes[id]!;
      expect(builtinTheme(id)!.terminal, id).toEqual(palette);
    }
  });

  it("follow the tmuxde pair with the five new themes", () => {
    expect(BUILTIN_THEMES.slice(2).map((theme) => [theme.id, theme.name, theme.scheme])).toEqual(
      NEW_THEMES.map(([id, name, scheme]) => [id, name, scheme]),
    );
  });

  it("never set a monaco block", () => {
    for (const theme of BUILTIN_THEMES) expect(theme.monaco, theme.id).toBeUndefined();
  });

  it.each(NEW_THEMES)("%s sets every color token outright as #rrggbb", (id) => {
    const theme = builtinTheme(id)!;
    expect(theme.seeds).toBeUndefined();
    expect(theme.extends).toBeUndefined();
    expect(theme.shadows).toBeUndefined();
    expect(Object.keys(theme.colors ?? {}).sort()).toEqual(COLOR_KEYS);
    for (const [key, value] of Object.entries(theme.colors ?? {})) {
      expect(value, key).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it.each(NEW_THEMES)("%s pairs with its terminal palette", (id, _name, _scheme, palette) => {
    const { name: _paletteName, ...colors } = terminalThemes[palette]!;
    expect(builtinTheme(id)!.terminal).toEqual(colors);
  });

  it.each(NEW_THEMES)("%s names only bundled font faces", (id) => {
    const fonts = builtinTheme(id)!.fonts!;
    for (const key of ["chrome", "sans", "code", "terminal"] as const) {
      const parsed = parseFontFamily(fonts[key]?.family);
      expect(parsed.ok, `${id} fonts.${key}`).toBe(true);
      if (!parsed.ok) continue;
      for (const family of parsed.value.families) {
        expect(BUNDLED_FAMILIES.has(family), `${id} fonts.${key}: ${family}`).toBe(true);
      }
    }
    expect(fonts.sans?.family).toMatch(/^"IBM Plex Sans"/);
    expect(fonts.code?.weight).toBeDefined();
    expect(fonts.terminal?.weight).toBe(fonts.code?.weight);
  });

  it.each(NEW_THEMES)("%s sets a full layout", (id) => {
    const layout = builtinTheme(id)!.layout;
    expect(layout?.density, id).toBeDefined();
    expect(layout?.radius, id).toBeDefined();
    expect(layout?.uiScale, id).toBe(1);
  });

  it("give High Contrast Dark square corners and comfortable rows, Catppuccin round ones", () => {
    expect(builtinTheme("highContrastDark")!.layout).toMatchObject({
      density: "comfortable",
      radius: 0,
    });
    expect(builtinTheme("catppuccinMocha")!.layout?.radius).toBe(1.4);
  });

  it("pair tmuxde Dark and tmuxde Light with each other", () => {
    expect(builtinTheme("tmuxdeDark")?.pair).toBe("tmuxdeLight");
    expect(builtinTheme("tmuxdeLight")?.pair).toBe("tmuxdeDark");
  });

  it("name a built in default per scheme", () => {
    for (const scheme of ["dark", "light"] as const) {
      expect(builtinTheme(DEFAULT_THEME_IDS[scheme])?.scheme).toBe(scheme);
    }
  });

  it("answer id lookups", () => {
    expect(isBuiltinThemeId("tmuxdeDark")).toBe(true);
    expect(isBuiltinThemeId("nord")).toBe(true);
    expect(isBuiltinThemeId("deepSea")).toBe(false);
    expect(isBuiltinThemeId("constructor")).toBe(false);
    expect(builtinTheme("toString")).toBeUndefined();
    expect(builtinTheme("solarizedLight")?.scheme).toBe("light");
    expect(isTmuxdeThemeId("tmuxdeLight")).toBe(true);
    expect(isTmuxdeThemeId("tokyoNight")).toBe(false);
    expect(isTmuxdeThemeId("deepSea")).toBe(false);
  });
});
