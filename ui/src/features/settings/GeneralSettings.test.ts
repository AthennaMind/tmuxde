import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { GeneralSettings } from "./GeneralSettings";

vi.mock("@/features/connection/userDocumentsApi", () => ({
  getUserDocument: vi.fn(),
  putUserDocument: vi.fn(),
}));

// A server render reads initial store state: every default.
function render(): string {
  return renderToStaticMarkup(createElement(GeneralSettings, { touch: false }));
}

describe("GeneralSettings", () => {
  it("has an Editor section with a row per editor setting", () => {
    const markup = render();
    expect(markup).toContain(">Editor</h2>");
    for (const label of [
      "Line numbers",
      "Show whitespace",
      "Editor cursor",
      "Cursor animation",
      "Tab size",
    ]) {
      expect(markup, label).toContain(`>${label}</span>`);
    }
    for (const label of [
      "Minimap",
      "Sticky scroll",
      "Color bracket pairs",
      "Indent guides",
      "Smooth scrolling",
    ]) {
      expect(markup, label).toContain(`>${label}</label>`);
    }
    for (const key of ["editor.minimap", "editor.lineNumbers", "editor.tabSize"]) {
      expect(markup).toContain(`data-settings-section="${key}"`);
    }
    // Today's tab size.
    expect(markup).toMatch(/<output[^>]*>2<\/output>/);
  });

  it("adds the unfocused cursor, minimum contrast and bold colors to Terminal", () => {
    const markup = render();
    expect(markup).toContain(">Cursor when unfocused</span>");
    expect(markup).toContain(">Minimum contrast</span>");
    expect(markup).toContain(">Bright colors for bold</label>");
    expect(markup).toContain('data-settings-section="terminal.minimumContrastRatio"');
  });
});
