import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseColor } from "@/shared/color";
import type { FontSurface } from "@/shared/fontCatalog";
import { MONACO_FONT_SIZE, monacoFontOptions } from "@/features/files/monacoTheme";
import {
  AUTO_LINE_HEIGHT,
  getDefaultFontSize,
  useTerminalStore,
} from "@/features/terminal/terminalStore";
import { compileScheme, createThemeLibrary } from "@/features/theming/compileTheme";
import { compiledTheme, savedThemeLibrary } from "@/features/theming/themeChoices";
import { draftPreview } from "@/features/theming/themeDraft";
import { parentThemeId } from "@/features/theming/themeEditing";
import type { PanelProps } from "./BuilderPanelFields";
import { BuilderPanelTypography, SurfaceFonts } from "./BuilderPanelTypography";
import { blankStart } from "./startPoints";
import { AUTO_START, unsetFont } from "./typographyDefaults";

vi.mock("monaco-editor", () => ({ editor: { defineTheme: vi.fn(), setTheme: vi.fn() } }));
vi.mock("@/features/connection/userDocumentsApi", () => ({
  getUserDocument: vi.fn(),
  putUserDocument: vi.fn(),
}));

/* A server render reads a store's first state. This hook reads it as the test set it. */
vi.mock("@/features/terminal/terminalStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/terminal/terminalStore")>();
  const api = actual.useTerminalStore;
  type State = ReturnType<typeof api.getState>;
  const hook = (selector: (state: State) => unknown) => selector(api.getState());
  return { ...actual, useTerminalStore: Object.assign(hook, api) };
});

afterEach(() => {
  useTerminalStore.setState(useTerminalStore.getInitialState());
  vi.unstubAllGlobals();
});

const GLOBALS_CSS = fs.readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../app/globals.css"),
  "utf8",
);

/** The fallback of a `var(--name, fallback)` in `globals.css`. */
function cssFallback(name: string): string {
  const match = new RegExp(`var\\(${name}, ([^)]+)\\)`).exec(GLOBALS_CSS);
  if (!match) throw new Error(`${name} has no fallback in globals.css`);
  return match[1]!.trim();
}

const theme = blankStart(
  {
    background: parseColor("#14161c")!,
    foreground: parseColor("#e6e6ea")!,
    accent: parseColor("#7aa2f7")!,
  },
  "dark",
);

function panelProps(): PanelProps {
  const shown = draftPreview(theme);
  const library = createThemeLibrary([], shown);
  return {
    layout: "desktop",
    scheme: theme.scheme,
    draft: { theme, savedId: null, origin: theme },
    theme,
    shown,
    compiled: compileScheme(library, shown.id, shown.scheme),
    parent: compiledTheme(savedThemeLibrary([]), parentThemeId(shown), shown.scheme),
    issues: [],
    themes: [],
    edit: () => {},
  };
}

function renderSurface(surface: FontSurface): string {
  return renderToStaticMarkup(
    createElement(SurfaceFonts, { ...panelProps(), surface, font: `${surface} font`, hint: "" }),
  );
}

/** The value beside a slider's label. */
function sliderValue(markup: string, label: string): string | undefined {
  const at = markup.indexOf(`>${label}</span>`);
  if (at < 0) return undefined;
  return /^<span[^>]*>([^<]*)<\/span>/.exec(markup.slice(at + label.length + 8))?.[1];
}

describe("unset typography", () => {
  it("shows the weights code and terminal text draw", () => {
    const store = useTerminalStore.getInitialState();
    expect(unsetFont("code").weight).toBe(store.codeWeight);
    expect(unsetFont("terminal").weight).toBe(store.terminalWeight);
    expect(unsetFont("terminal").boldWeight).toBe(store.terminalBoldWeight);
    expect(unsetFont("code").weight).toBe(600);
    expect(unsetFont("terminal").weight).toBe(600);
    expect(unsetFont("terminal").boldWeight).toBe(700);
  });

  it("shows this device's terminal size, line height and spacing", () => {
    const store = useTerminalStore.getInitialState();
    expect(unsetFont("terminal").lineHeight).toBe(store.terminalLineHeight);
    expect(unsetFont("terminal").letterSpacing).toBe(store.terminalLetterSpacing);
    for (const [width, size] of [
      [1440, 14],
      [900, 13],
      [390, 14],
    ] as const) {
      vi.stubGlobal("window", { innerWidth: width });
      expect(getDefaultFontSize()).toBe(size);
      expect(unsetFont("terminal").size).toBe(size);
    }
  });

  it("shows Auto for code size and line height, since each view picks its own", () => {
    const code = unsetFont("code");
    expect(code.size).toBeNull();
    expect(code.lineHeight).toBeNull();
    // The editor and the file views draw different sizes while nothing sets one.
    const fileSize = cssFallback("--code-size");
    expect(fileSize).toBe("0.75rem");
    expect(MONACO_FONT_SIZE).not.toBe(Number.parseFloat(fileSize) * 16);
    // The editor picks its own line height at 0.
    const editor = monacoFontOptions({}, 1);
    expect(editor.fontSize).toBe(MONACO_FONT_SIZE);
    expect(editor.lineHeight).toBe(0);
    expect(code.letterSpacing).toBe(editor.letterSpacing);
    expect(cssFallback("--ui-font-code-tracking")).toBe(`${code.letterSpacing}`);
    // Auto starts the size slider at the editor's size.
    expect(AUTO_START.size).toBe(MONACO_FONT_SIZE);
    // And the line height slider where the Code line height row in Text starts.
    expect(AUTO_START.lineHeight).toBe(AUTO_LINE_HEIGHT);
    expect(AUTO_LINE_HEIGHT).toBe(1.5);
  });

  it("reads interface and reading values from globals.css", () => {
    expect(cssFallback("--ui-font-sans-weight")).toBe(String(unsetFont("sans").weight));
    expect(cssFallback("--ui-font-sans-tracking")).toBe(`${unsetFont("sans").letterSpacing}em`);
    expect(cssFallback("--ui-font-chrome-tracking")).toBe(`${unsetFont("chrome").letterSpacing}`);
    // The chrome weight has no fallback, so each element keeps its own.
    expect(GLOBALS_CSS).toContain("font-weight: var(--ui-font-chrome-weight);");
    expect(unsetFont("chrome").weight).toBeNull();
  });
});

describe("Typography panel", () => {
  it("shows code text as the editor and file views draw it while unset", () => {
    const markup = renderSurface("code");
    expect(markup).toContain("Inherit, Semibold 600");
    expect(sliderValue(markup, "Size, inherited")).toBe("Auto");
    expect(sliderValue(markup, "Line height, inherited")).toBe("Auto");
    expect(sliderValue(markup, "Letter spacing, inherited")).toBe("0.000em");
    expect(markup).toContain("Unset. Each view keeps its own size.");
    expect(markup).toContain("Auto lets each view pick.");
    // A first move starts where the thumb rests.
    const rests = [...markup.matchAll(/aria-valuetext="Auto"[^>]*value="([^"]+)"/g)];
    expect(rests.map((match) => Number(match[1]))).toEqual([
      AUTO_START.size,
      AUTO_START.lineHeight,
    ]);
  });

  it("shows terminal text as the terminal draws it while unset", () => {
    const markup = renderSurface("terminal");
    const size = getDefaultFontSize();
    expect(markup).toContain("Inherit, Semibold 600");
    expect(markup).toContain("Inherit, Bold 700");
    expect(sliderValue(markup, "Size, inherited")).toBe(`${size}px`);
    expect(sliderValue(markup, "Line height, inherited")).toBe("1.15");
    expect(sliderValue(markup, "Letter spacing, inherited")).toBe("0.000em");
    expect(markup).toContain("Unset. Each device keeps its own size.");
    // A first move starts from the shown value.
    expect(markup).toMatch(new RegExp(`aria-valuetext="${size}px"[^>]*value="${size}"`));
    expect(markup).toMatch(/aria-valuetext="1.15"[^>]*value="1.15"/);
  });

  it("says when File and diff text size scales code text on this device", () => {
    expect(renderSurface("code")).not.toContain("File and diff text size");
    useTerminalStore.setState({ codeZoom: 1.2 });
    expect(renderSurface("code")).toContain(
      "Unset. Each view keeps its own size. File and diff text size draws it at 120% on this device.",
    );
    // Terminal text has its own size setting.
    expect(renderSurface("terminal")).not.toContain("File and diff text size");
  });

  it("says each interface element keeps its own weight", () => {
    // The panel opens with Interface.
    const markup = renderToStaticMarkup(createElement(BuilderPanelTypography, panelProps()));
    expect(markup).toContain("Inherit, as each element sets it");
    expect(markup).not.toContain(">Size");
  });
});
