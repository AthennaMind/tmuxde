import { describe, expect, it } from "vitest";
import {
  DeviceAppearance,
  THEME_COLOR_KEY_MAX_LENGTH,
  THEME_DEVICES_MAX,
  THEME_FONT_MAX_BYTES,
  THEME_STRING_MAX_BYTES,
  THEMES_MAX,
  ThemeEntry,
  ThemesDocument,
  isSafeThemeText,
  utf8Length,
} from "./themes";

// The shared fixtures in fixtures/http run in userDocuments.test.ts. These
// cases pin the limits and the charset rule at their edges.

const theme = (extra: Record<string, unknown> = {}) => ({
  id: "deepSea",
  name: "Deep Sea",
  scheme: "dark",
  ...extra,
});

const device = (extra: Record<string, unknown> = {}) => ({
  name: "Pixel",
  mode: "dark",
  darkTheme: "deepSea",
  lightTheme: "tmuxdeLight",
  updatedAt: "2026-12-08T21:00:00.000Z",
  ...extra,
});

describe("charset rule", () => {
  it.each(["#0b1220", "oklch(0.8 0.1 120 / 50%)", '"Cascadia Code", monospace', "urls", "url"])(
    "accepts %j",
    (text) => {
      expect(isSafeThemeText(text)).toBe(true);
    },
  );

  it.each([";", "{", "}", "<", ">", "\\", "url(", "URL(", "Url(", "a url(b)", "expression(x);"])(
    "rejects %j",
    (text) => {
      expect(isSafeThemeText(text)).toBe(false);
    },
  );
});

describe("byte limits", () => {
  it("counts UTF-8 bytes, a lone surrogate as U+FFFD", () => {
    expect(utf8Length("abc")).toBe(3);
    expect(utf8Length("€")).toBe(3);
    expect(utf8Length("\u{1F30A}")).toBe(4);
    expect(utf8Length("\uD800")).toBe(3);
  });

  it("takes 128 bytes in a color and refuses 129", () => {
    const colors = (n: number) => ({ "surface.panel": "#" + "a".repeat(n - 1) });
    expect(ThemeEntry.safeParse(theme({ colors: colors(THEME_STRING_MAX_BYTES) })).success).toBe(
      true,
    );
    expect(
      ThemeEntry.safeParse(theme({ colors: colors(THEME_STRING_MAX_BYTES + 1) })).success,
    ).toBe(false);
  });

  it("takes a 128 character color key and refuses 129", () => {
    const key = (n: number) => "a" + "b".repeat(n - 1);
    const colors = (n: number) => ({ colors: { [key(n)]: "#fff" } });
    const monaco = (n: number) => ({ monaco: { colors: { [key(n)]: "#fff" } } });
    for (const block of [colors, monaco]) {
      expect(ThemeEntry.safeParse(theme(block(THEME_COLOR_KEY_MAX_LENGTH))).success).toBe(true);
      expect(ThemeEntry.safeParse(theme(block(THEME_COLOR_KEY_MAX_LENGTH + 1))).success).toBe(
        false,
      );
    }
  });

  it("takes 256 bytes in a font and refuses 257", () => {
    const fonts = (n: number) => ({ code: "a".repeat(n) });
    expect(ThemeEntry.safeParse(theme({ fonts: fonts(THEME_FONT_MAX_BYTES) })).success).toBe(true);
    expect(ThemeEntry.safeParse(theme({ fonts: fonts(THEME_FONT_MAX_BYTES + 1) })).success).toBe(
      false,
    );
  });

  it("counts a name in UTF-16 units and in bytes", () => {
    // 32 astral characters: 64 units and 128 bytes.
    expect(ThemeEntry.safeParse(theme({ name: "\u{1F30A}".repeat(32) })).success).toBe(true);
    // 43 characters, but 129 bytes.
    expect(ThemeEntry.safeParse(theme({ name: "€".repeat(43) })).success).toBe(false);
  });
});

describe("count limits", () => {
  it("takes 64 themes and refuses 65", () => {
    const themes = (n: number) =>
      Array.from({ length: n }, (_, i) => theme({ id: `theme${i}`, name: `Theme ${i}` }));
    expect(ThemesDocument.safeParse({ themes: themes(THEMES_MAX) }).success).toBe(true);
    expect(ThemesDocument.safeParse({ themes: themes(THEMES_MAX + 1) }).success).toBe(false);
  });

  it("takes 32 devices and refuses 33", () => {
    const devices = (n: number) =>
      Object.fromEntries(
        Array.from({ length: n }, (_, i) => [i.toString(16).padStart(16, "0"), device()]),
      );
    expect(ThemesDocument.safeParse({ devices: devices(THEME_DEVICES_MAX) }).success).toBe(true);
    expect(ThemesDocument.safeParse({ devices: devices(THEME_DEVICES_MAX + 1) }).success).toBe(
      false,
    );
  });

  it("names the duplicate id by its index", () => {
    const result = ThemesDocument.safeParse({ themes: [theme(), theme({ name: "Again" })] });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path)).toEqual([["themes", 1, "id"]]);
  });
});

describe("device appearance", () => {
  it("takes the timestamp Date.toISOString writes", () => {
    const updatedAt = new Date(Date.UTC(2026, 11, 8, 21)).toISOString();
    expect(DeviceAppearance.safeParse(device({ updatedAt })).success).toBe(true);
  });

  it("takes a palette name and refuses one with a dash", () => {
    expect(DeviceAppearance.safeParse(device({ terminalTheme: "tokyoNight" })).success).toBe(true);
    expect(DeviceAppearance.safeParse(device({ terminalTheme: "tokyo-night" })).success).toBe(
      false,
    );
  });
});
