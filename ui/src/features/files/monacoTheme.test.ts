import { afterEach, describe, expect, it, vi } from "vitest";
import * as monaco from "monaco-editor";
import type { ThemeEntry } from "@/protocol";
import { toHex } from "@/shared/color";
import { BASE_TOKENS } from "@/features/theming/baseTokens";
import { compileThemes } from "@/features/theming/compileTheme";
import {
  applyThemesDocument,
  resetThemingForTests,
  setThemeSelection,
  startTheming,
} from "@/features/theming/themingStore";
import { applyMonacoTheme, monacoFontOptions, monacoThemeData } from "./monacoTheme";

vi.mock("monaco-editor", () => ({ editor: { defineTheme: vi.fn(), setTheme: vi.fn() } }));
vi.mock("@/theme/themeTokens", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/theme/themeTokens")>()),
  applyCompiledTheme: vi.fn(),
}));

afterEach(() => {
  resetThemingForTests();
  vi.clearAllMocks();
});

/** What the old canvas reader gave: each token in `tokens.css` as `#rrggbb`. */
function tokenHex(scheme: "dark" | "light", key: string): string {
  const color = BASE_TOKENS[scheme][key]?.color;
  if (!color) throw new Error(`No base color for ${key}`);
  return toHex(color);
}

function compiled(themes: ThemeEntry[] = [], darkTheme?: string) {
  return compileThemes({ themes, ...(darkTheme ? { darkTheme } : {}) });
}

describe("monacoThemeData", () => {
  it.each(["dark", "light"] as const)("paints tmuxde %s with today's token colors", (scheme) => {
    const data = monacoThemeData(compiled()[scheme]);
    const hex = (key: string) => tokenHex(scheme, key);
    expect(data.base).toBe(scheme === "dark" ? "vs-dark" : "vs");
    expect(data.inherit).toBe(true);
    expect(data.rules).toEqual([
      { token: "", foreground: hex("text") },
      { token: "comment", foreground: hex("syntax.comment") },
      { token: "keyword", foreground: hex("syntax.keyword") },
      { token: "string", foreground: hex("syntax.value") },
      { token: "number", foreground: hex("syntax.number") },
      { token: "type", foreground: hex("syntax.type") },
      { token: "delimiter", foreground: hex("syntax.punctuation") },
    ]);
    expect(data.colors).toMatchObject({
      "editor.background": hex("surface.base"),
      "editor.foreground": hex("text"),
      "editorLineNumber.foreground": hex("text.muted"),
      "editorCursor.foreground": hex("brand"),
      "editor.lineHighlightBackground": hex("surface.raised"),
      "editor.selectionBackground": hex("surface.hover"),
      "editor.inactiveSelectionBackground": `${hex("surface.hover")}99`,
      "editorWidget.background": hex("surface.panel"),
      "editorWidget.border": hex("line"),
      "diffEditor.insertedTextBackground": `${hex("diff.addedText")}22`,
      "diffEditor.removedLineBackground": `${hex("diff.removedText")}11`,
      focusBorder: hex("focus.ring"),
    });
    for (const value of Object.values(data.colors)) {
      expect(value).toMatch(/^#[0-9a-f]{6}([0-9a-f]{2})?$/);
    }
  });

  it("adds rules for the extra syntax roles only when the theme sets them", () => {
    const theme: ThemeEntry = {
      id: "deepSea",
      name: "Deep Sea",
      scheme: "dark",
      colors: { "syntax.function": "#82aaff", "syntax.tag": "#ff5370" },
    };
    const data = monacoThemeData(compiled([theme], "deepSea").dark);
    const tokens = data.rules.map((rule) => rule.token);
    expect(tokens).toContain("function");
    expect(tokens).toContain("tag");
    expect(tokens).not.toContain("constant");
    expect(tokens).not.toContain("attribute.name");
    expect(tokens).not.toContain("operator");
    expect(data.rules.find((rule) => rule.token === "function")?.foreground).toBe("#82aaff");
  });

  it("applies the theme's monaco block last", () => {
    const theme: ThemeEntry = {
      id: "deepSea",
      name: "Deep Sea",
      scheme: "dark",
      monaco: {
        colors: { "editor.background": "#101820", "minimap.background": "#10182080" },
        rules: [
          { token: "comment", foreground: "#637777", fontStyle: "italic" },
          { token: "keyword", fontStyle: "bold" },
        ],
      },
    };
    const data = monacoThemeData(compiled([theme], "deepSea").dark);
    expect(data.colors["editor.background"]).toBe("#101820");
    expect(data.colors["minimap.background"]).toBe("#10182080");
    expect(data.rules.slice(-2)).toEqual([
      { token: "comment", foreground: "#637777", fontStyle: "italic" },
      { token: "keyword", fontStyle: "bold" },
    ]);
  });
});

describe("applyMonacoTheme", () => {
  it("defines the theme from the theming store for the scheme", () => {
    applyThemesDocument({
      themes: [{ id: "deepSea", name: "Deep Sea", scheme: "dark", colors: { text: "#d6deeb" } }],
    });
    setThemeSelection({ darkTheme: "deepSea" });
    startTheming();
    const define = vi.mocked(monaco.editor.defineTheme);

    expect(applyMonacoTheme("dark")).toBe("tmuxde");
    const [name, dark] = define.mock.calls.at(-1)!;
    expect(name).toBe("tmuxde");
    expect(dark.base).toBe("vs-dark");
    expect(dark.colors["editor.foreground"]).toBe("#d6deeb");
    expect(monaco.editor.setTheme).toHaveBeenCalledWith("tmuxde");

    applyMonacoTheme("light");
    const [, light] = define.mock.calls.at(-1)!;
    expect(light.base).toBe("vs");
    expect(light.colors["editor.background"]).toBe(tokenHex("light", "surface.base"));

    // As a `beforeMount` handler it gets the Monaco namespace. Without a
    // document the root counts as dark.
    applyMonacoTheme(monaco);
    const [, fallback] = define.mock.calls.at(-1)!;
    expect(fallback.base).toBe("vs-dark");
    expect(fallback.colors["editor.foreground"]).toBe("#d6deeb");
  });
});

describe("monacoFontOptions", () => {
  it("keeps today's options while the theme sets none", () => {
    expect(monacoFontOptions({}, 1)).toEqual({
      fontSize: 14,
      lineHeight: 0,
      letterSpacing: 0,
      fontLigatures: true,
    });
    expect(monacoFontOptions({}, 1.5, { ligatures: false })).toMatchObject({
      fontSize: 21,
      fontLigatures: false,
    });
  });

  it("takes the theme's size, leading, spacing and features, zoomed", () => {
    const font = { size: 13, lineHeight: 1.6, letterSpacing: 0.05, features: ["ss01", "cv02=3"] };
    expect(monacoFontOptions(font, 2)).toEqual({
      fontSize: 26,
      lineHeight: 1.6,
      letterSpacing: 1.3,
      fontLigatures: '"ss01", "cv02" 3',
    });
    expect(monacoFontOptions({ ...font, ligatures: false }, 1).fontLigatures).toBe(
      '"ss01", "cv02" 3, "liga" 0, "calt" 0',
    );
  });

  it("lets a fixed size win over the theme and the zoom", () => {
    expect(monacoFontOptions({ size: 20 }, 2, { fixedSize: 12 }).fontSize).toBe(12);
  });
});
