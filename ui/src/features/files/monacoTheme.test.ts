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
  setThemeSettingOverrides,
  startTheming,
  useThemingStore,
} from "@/features/theming/themingStore";
import { DEFAULT_EDITOR_SETTINGS } from "@/features/settings/settingsStore";
import {
  applyMonacoTheme,
  monacoDiffOptions,
  monacoEditorOptions,
  monacoModelOptions,
  monacoFontOptions,
  monacoThemeData,
} from "./monacoTheme";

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

describe("code settings in Monaco", () => {
  it("reach the font options through the compiled code font", () => {
    applyThemesDocument({
      themes: [
        {
          id: "tight",
          name: "Tight",
          scheme: "dark",
          fonts: { code: { lineHeight: 1.2, letterSpacing: 0.02, ligatures: true } },
        },
      ],
    });
    setThemeSelection({ darkTheme: "tight" });
    setThemeSettingOverrides({ codeLineHeight: 1.8, codeLetterSpacing: 0.1 });
    startTheming();
    const code = useThemingStore.getState().compiled.dark.fonts.code;
    // The settings win. Ligatures stay the theme's.
    expect(monacoFontOptions(code, 1)).toEqual({
      fontSize: 14,
      lineHeight: 1.8,
      letterSpacing: 1.4,
      fontLigatures: true,
    });
  });

  it("let the ligatures setting win over the conflict view's own default", () => {
    setThemeSettingOverrides({ codeLigatures: true });
    startTheming();
    const code = useThemingStore.getState().compiled.dark.fonts.code;
    expect(monacoFontOptions(code, 1, { ligatures: false }).fontLigatures).toBe(true);
  });
});

describe("monacoEditorOptions", () => {
  it("gives the editor's options of today for the defaults", () => {
    expect(monacoEditorOptions(DEFAULT_EDITOR_SETTINGS)).toEqual({
      minimap: { enabled: false },
      lineNumbers: "on",
      renderWhitespace: "selection",
      // Monaco's own defaults, which the editor left alone.
      cursorStyle: "line",
      cursorBlinking: "blink",
      smoothScrolling: false,
      bracketPairColorization: { enabled: true },
      guides: { indentation: true },
      stickyScroll: { enabled: true },
      tabSize: 2,
    });
  });

  it("maps every setting to its option", () => {
    expect(
      monacoEditorOptions({
        minimap: true,
        lineNumbers: "relative",
        renderWhitespace: "all",
        cursorStyle: "block-outline",
        cursorBlinking: "solid",
        smoothScrolling: true,
        bracketPairColors: false,
        indentGuides: false,
        stickyScroll: false,
        tabSize: 8,
      }),
    ).toEqual({
      minimap: { enabled: true },
      lineNumbers: "relative",
      renderWhitespace: "all",
      cursorStyle: "block-outline",
      cursorBlinking: "solid",
      smoothScrolling: true,
      bracketPairColorization: { enabled: false },
      guides: { indentation: false },
      stickyScroll: { enabled: false },
      tabSize: 8,
    });
  });

  it("keeps the conflict diff's minimap off and its tab size on the models", () => {
    const options = monacoDiffOptions({ ...DEFAULT_EDITOR_SETTINGS, minimap: true, tabSize: 4 });
    expect(options.minimap).toEqual({ enabled: false });
    expect(options).not.toHaveProperty("tabSize");
    expect(options).toMatchObject({ lineNumbers: "on", stickyScroll: { enabled: true } });
  });

  it("gives the models the bracket color setting, which editor options never reach", () => {
    expect(monacoModelOptions(DEFAULT_EDITOR_SETTINGS)).toEqual({
      bracketColorizationOptions: { enabled: true, independentColorPoolPerBracketType: false },
    });
    expect(
      monacoModelOptions({ bracketPairColors: false }).bracketColorizationOptions.enabled,
    ).toBe(false);
  });
});
