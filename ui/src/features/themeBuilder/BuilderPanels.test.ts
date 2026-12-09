import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ThemeEntry } from "@/protocol";
import { parseColor } from "@/shared/color";
import { compileScheme, createThemeLibrary } from "@/features/theming/compileTheme";
import { compiledTheme, savedThemeLibrary } from "@/features/theming/themeChoices";
import { draftPreview } from "@/features/theming/themeDraft";
import { draftIssues, parentThemeId } from "@/features/theming/themeEditing";
import { contrastReport } from "@/features/theming/contrastReport";
import { BuilderPanelAdvanced } from "./BuilderPanelAdvanced";
import { BuilderPanelContrast } from "./BuilderPanelContrast";
import type { PanelProps } from "./BuilderPanelFields";
import { BuilderPanelJson } from "./BuilderPanelJson";
import { BuilderPanelLayout } from "./BuilderPanelLayout";
import { BuilderPanelPalette } from "./BuilderPanelPalette";
import { BuilderPanelRoles } from "./BuilderPanelRoles";
import { BuilderPanels } from "./BuilderPanels";
import { BuilderPanelShadows } from "./BuilderPanelShadows";
import { BuilderPanelStart } from "./BuilderPanelStart";
import { BuilderPanelTerminal } from "./BuilderPanelTerminal";
import { BuilderPanelTypography } from "./BuilderPanelTypography";
import { blankStart } from "./startPoints";
import { useThemeBuilderStore } from "./themeBuilderStore";

vi.mock("@/features/connection/userDocumentsApi", () => ({
  getUserDocument: vi.fn(),
  putUserDocument: vi.fn(),
}));

/* A server render reads a store's first state. This hook reads the state as the test set it. */
vi.mock("./themeBuilderStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./themeBuilderStore")>();
  const api = actual.useThemeBuilderStore;
  type State = ReturnType<typeof api.getState>;
  const hook = (selector: (state: State) => unknown) => selector(api.getState());
  return { ...actual, useThemeBuilderStore: Object.assign(hook, api) };
});

const palette = blankStart(
  {
    background: parseColor("#14161c")!,
    foreground: parseColor("#e6e6ea")!,
    accent: parseColor("#7aa2f7")!,
  },
  "dark",
);

function panelProps(theme: ThemeEntry, savedId: string | null = null): PanelProps {
  const shown = draftPreview(theme);
  const library = createThemeLibrary([], shown);
  const compiled = compileScheme(library, shown.id, shown.scheme);
  return {
    layout: "desktop",
    scheme: theme.scheme,
    draft: { theme, savedId, origin: theme },
    theme,
    shown,
    compiled,
    parent: compiledTheme(savedThemeLibrary([]), parentThemeId(shown), shown.scheme),
    issues: draftIssues(theme, compiled, { savedId, themes: [], library }),
    themes: [],
    edit: () => {},
  };
}

/**
 * The whole column. A server render reads the store's initial state, where
 * only the Palette panel is open.
 */
function render(theme: ThemeEntry, savedId: string | null = null): string {
  const { edit: _edit, theme: _theme, ...props } = panelProps(theme, savedId);
  return renderToStaticMarkup(createElement(BuilderPanels, props));
}

function renderPanel(panel: (props: PanelProps) => ReactElement | null, theme = palette): string {
  return renderToStaticMarkup(createElement(panel, panelProps(theme)));
}

describe("BuilderPanels", () => {
  it("lists every panel, Start first for a new theme, with Palette open", () => {
    const markup = render(palette);
    const titles = [
      ...markup.matchAll(/<h3[^>]*><button[^>]*>[\s\S]*?<span[^>]*>([^<]+)<\/span>/g),
    ].map((match) => match[1]);
    expect(titles).toEqual([
      "Start",
      "Palette",
      "Roles",
      "Contrast",
      "Typography",
      "Layout",
      "Shadows",
      "Terminal",
      "Advanced",
      "JSON",
    ]);
    expect(markup).toContain('aria-label="$bg"');
    expect(markup).toContain('aria-label="$accent"');
    expect(markup).toContain("Rebuild neutrals");
    // Closed panels render nothing inside.
    expect(markup).not.toContain(">Auto map all</button>");
    expect(markup).not.toContain('aria-label="Theme JSON"');
  });

  it("counts issues in the header of the panel that edits them", () => {
    const broken: ThemeEntry = {
      id: "broken",
      name: "Broken",
      scheme: "dark",
      colors: { text: "#12" },
      layout: { radius: 1.5 },
    };
    const markup = render(broken);
    expect(markup).toMatch(/>Roles<\/span><span[^>]*>1<span class="sr-only"> issue<\/span>/);
    expect(markup).not.toMatch(/>Layout<\/span><span[^>]*>\d/);
    expect(renderPanel(BuilderPanelRoles, broken)).toContain(">colors.text</code>");
  });

  it("moves Start to the end for a saved theme", () => {
    const markup = render({ ...palette, id: "kept", name: "Kept" }, "kept");
    expect(markup.indexOf(">Start a new theme</span>")).toBeGreaterThan(
      markup.indexOf(">JSON</span>"),
    );
  });
});

describe("panels", () => {
  it("offers every start point, each with a twin", () => {
    const markup = renderPanel(BuilderPanelStart);
    for (const text of [
      "Also make the light or dark twin",
      "Start dark theme",
      "Start from tmuxde Dark",
      "Import terminal colors",
      "Pick an image",
    ]) {
      expect(markup).toContain(text);
    }
    expect(markup).toContain('type="file"');
  });

  it("names each palette tile in full as a tooltip, since a tile cuts long keys", () => {
    const markup = renderPanel(BuilderPanelPalette);
    expect(markup).toContain('aria-label="Palette colors"');
    expect(markup).toContain('aria-label="$lineStrong" title="$lineStrong"');
    expect(markup).toContain('aria-label="$textMuted" title="$textMuted"');
  });

  it("maps roles to the palette by group", () => {
    const markup = renderPanel(BuilderPanelRoles);
    expect(markup).toContain(">Auto map all</button>");
    for (const group of ["Seeds", "Surfaces", "Text", "Syntax", "Terminal"]) {
      expect(markup).toContain(`>${group}</span>`);
    }
  });

  it("reports contrast with fixes", () => {
    const dim: ThemeEntry = { ...palette, colors: { ...palette.colors, "text.muted": "#303030" } };
    const props = panelProps(dim);
    const report = contrastReport(props.compiled.colors);
    const markup = renderToStaticMarkup(createElement(BuilderPanelContrast, { ...props, report }));
    expect(report.failing).toBeGreaterThan(0);
    expect(markup).toContain(">Fix all</button>");
    expect(markup).toMatch(/aria-label="Fix Muted text on [^"]+"/);
    expect(markup).toContain("Go to");
  });

  it("says type and layout change both themes of a linked pair", () => {
    const note = "Changes here apply to both the dark and the light theme.";
    expect(renderPanel(BuilderPanelTypography)).not.toContain(note);
    useThemeBuilderStore.setState({ linked: true });
    try {
      expect(renderPanel(BuilderPanelTypography)).toContain(note);
      expect(renderPanel(BuilderPanelLayout)).toContain(note);
      expect(renderPanel(BuilderPanelShadows)).not.toContain(note);
    } finally {
      useThemeBuilderStore.setState({ linked: false });
    }
  });

  it("draws typography, layout, shadows, terminal, advanced and JSON", () => {
    expect(renderPanel(BuilderPanelTypography)).toContain(">Interface font</span>");
    const layout = renderPanel(BuilderPanelLayout);
    expect(layout).toContain('aria-label="Corner presets"');
    expect(layout).toContain('type="range"');
    expect(renderPanel(BuilderPanelShadows)).toContain(
      'aria-label="Add a layer to Ambient shadow"',
    );
    const terminal = renderPanel(BuilderPanelTerminal);
    expect(terminal).toContain(">Import colors</button>");
    expect(terminal).toContain(">Red</span>");
    expect(renderPanel(BuilderPanelAdvanced)).toContain(">Based on</span>");
    expect(renderPanel(BuilderPanelJson)).toContain('aria-label="Theme JSON"');
  });
});
