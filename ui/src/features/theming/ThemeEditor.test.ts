import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ThemeEntry } from "@/protocol";
import { IssueList } from "@/shared/ui/kit";
import { compileScheme, createThemeLibrary } from "./compileTheme";
import { compiledTheme, savedThemeLibrary } from "./themeChoices";
import { draftPreview } from "./themeDraft";
import { draftIssues, hasErrors, parentThemeId } from "./themeEditing";
import { MonacoSection } from "./ThemeEditorAdvanced";
import { TokensSection } from "./ThemeEditorColors";
import type { EditorSectionProps } from "./ThemeEditorFields";
import { ShadowsSection } from "./ThemeEditorLayout";
import { RepairList } from "./ThemeEditor";
import { ThemeEditorView } from "./ThemeEditorView";
import { readTerminalColors, terminalImportDraft } from "./terminalImport";

vi.mock("@/features/connection/userDocumentsApi", () => ({
  getUserDocument: vi.fn(),
  putUserDocument: vi.fn(),
}));

// A server render reads initial store state: the dark scheme, the tmuxde
// themes and no stored draft, since Node has no localStorage. User themes
// reach the sections below through their props.
function render(themeId: string | null, visible = true): string {
  return renderToStaticMarkup(
    createElement(ThemeEditorView, { themeId, visible, onClose: () => {} }),
  );
}

const deepSea: ThemeEntry = {
  id: "deepSea",
  name: "Deep Sea",
  scheme: "dark",
  extends: "nord",
  colors: { text: "#12" },
  monaco: { rules: [{ token: "comment", fontStyle: "italic" }] },
  shadows: { float: [{ x: 0, y: 8, blur: 24, spread: -8, color: "#00000066" }] },
};

/** What the editor hands each section for a new draft of `theme`. */
function sectionProps(theme: ThemeEntry): EditorSectionProps {
  const shown = draftPreview(theme);
  const library = createThemeLibrary([], shown);
  const compiled = compileScheme(library, shown.id, shown.scheme);
  const parent = compiledTheme(savedThemeLibrary([]), parentThemeId(shown), shown.scheme);
  const issues = draftIssues(theme, compiled, { savedId: null, themes: [], library });
  return { theme, edit: () => {}, shown, compiled, parent, themes: [], issues };
}

describe("ThemeEditor", () => {
  it("opens a copy of a built in theme with every section", () => {
    const markup = render("nord");
    expect(markup).toContain('data-settings-section="theme-editor"');
    expect(markup).toContain(">Nord custom</h2>");
    expect(markup).toContain("Not saved yet.");
    expect(markup).toContain("Id nordCustom. It follows the name until you save.");
    expect(markup).toContain(">Dark</span>");
    for (const title of [
      "Theme",
      "Quick colors",
      "Contrast",
      "Tokens",
      "Terminal",
      "Fonts",
      "Layout",
      "Shadows",
      "Advanced",
      "JSON",
    ]) {
      expect(markup, title).toContain(`>${title}</h2>`);
    }
    // A fresh copy saves as is, and has nothing to discard.
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>Discard<\/button>/);
    expect(markup).not.toMatch(/<button[^>]*disabled=""[^>]*>Save<\/button>/);
    expect(markup).toContain('aria-label="More theme actions"');
    // Nord passes every pair, and the problems list stays away.
    expect(markup).toContain("pairs reach their floor");
    expect(markup).not.toContain(">Problems</h2>");
    // Terminal colors from a file of another app.
    expect(markup).toMatch(/<button[^>]*>(<svg[\s\S]*?<\/svg>)?Import colors<\/button>/);
    // Groups start closed, so no token field renders yet.
    expect(markup).toContain(">Surfaces</span>");
    expect(markup).not.toContain("surface.panel picker");
  });

  it("opens a draft handed in, such as one from imported terminal colors", () => {
    const read = readTerminalColors(
      JSON.stringify({
        name: "Paper",
        background: "#1d1f21",
        foreground: "#c5c8c6",
        red: "#cc6666",
      }),
    );
    if (!read.ok) throw new Error(read.error);
    const draft = terminalImportDraft(read.palettes[0]!, {
      tint: true,
      themes: [],
      library: savedThemeLibrary([]),
    });
    const markup = renderToStaticMarkup(
      createElement(ThemeEditorView, {
        themeId: "tmuxdeDark",
        draft,
        visible: true,
        onClose: () => {},
      }),
    );
    expect(markup).toContain(">Paper</h2>");
    expect(markup).toContain("Not saved yet.");
    // It opens as a change from a plain copy, so Discard and Save both work.
    expect(markup).not.toMatch(/<button[^>]*disabled=""[^>]*>Discard<\/button>/);
    expect(markup).not.toMatch(/<button[^>]*disabled=""[^>]*>Save<\/button>/);
    // Text colors and normal colors carry what the file set.
    expect(markup).toContain(">2 set</span>");
    expect(markup).toContain(">1 set</span>");
  });

  it("opens the theme on screen for null", () => {
    expect(render(null)).toContain(">tmuxde Dark custom</h2>");
  });

  it("draws a user theme's colors, problems, Monaco rules and shadow layers", () => {
    const props = sectionProps(deepSea);
    expect(hasErrors(props.issues)).toBe(true);
    const tokens = renderToStaticMarkup(
      createElement(TokensSection, {
        ...props,
        open: new Set(["text"] as const),
        onOpenChange: () => {},
        fieldPrefix: "p",
      }),
    );
    // Only the open group renders fields, each with what applies while unset.
    expect(tokens).toContain('id="ptoken-text"');
    expect(tokens).toContain('value="#12"');
    expect(tokens).not.toContain('id="ptoken-surface.base"');
    expect(tokens).toMatch(/id="ptoken-text.muted"[^>]*placeholder="#[0-9a-f]{6}"/);
    expect(tokens).toContain(">1 set</span>");

    const issues = renderToStaticMarkup(createElement(IssueList, { issues: props.issues }));
    expect(issues).toContain(">colors.text</code>");
    expect(issues).toContain("Error:");

    const monaco = renderToStaticMarkup(createElement(MonacoSection, props));
    expect(monaco).toContain('value="comment"');
    expect(monaco).toContain(">Add rule</button>");

    const shadows = renderToStaticMarkup(createElement(ShadowsSection, props));
    expect(shadows).toContain(">Blur</label>");
    expect(shadows).toContain('value="-8"');
    expect(shadows).toContain('aria-label="Remove Float shadow, layer 1"');
  });

  it("names the broken parts after the action that drops them", () => {
    const issues = [
      { severity: "error" as const, message: "Unknown field glow", path: "themes[0]" },
    ];
    const deleting = renderToStaticMarkup(
      createElement(RepairList, { issues, action: "Deleting" }),
    );
    expect(deleting).toContain("Deleting writes the file without them.");
    expect(deleting).toContain('aria-label="Parts the delete drops"');
    expect(deleting).not.toContain("the save");
    const saving = renderToStaticMarkup(createElement(RepairList, { issues, action: "Saving" }));
    expect(saving).toContain("Saving writes the file without them.");
    expect(saving).toContain('aria-label="Parts the save drops"');
  });

  it("keeps only the bar while the page is hidden", () => {
    const markup = render("nord", false);
    expect(markup).toContain(">Nord custom</h2>");
    expect(markup).toContain(">Save</button>");
    expect(markup).not.toContain(">Quick colors</h2>");
    expect(markup).not.toContain(">Tokens</h2>");
  });
});
