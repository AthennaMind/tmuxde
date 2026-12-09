import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { PanelProps } from "./BuilderPanelFields";
import { BuilderPanelStart } from "./BuilderPanelStart";

vi.mock("@/features/connection/userDocumentsApi", () => ({
  getUserDocument: vi.fn(),
  putUserDocument: vi.fn(),
}));

describe("BuilderPanelStart", () => {
  it("names only the terminal color files the importer reads", () => {
    const props = { scheme: "dark", themes: [] } as unknown as PanelProps;
    const markup = renderToStaticMarkup(createElement(BuilderPanelStart, props));
    // `TerminalImportFormat` in `theming/terminalImport.ts`.
    expect(markup).toContain(
      "A Windows Terminal scheme or settings file, an iTerm2 .itermcolors file or a base16 YAML file.",
    );
    for (const other of ["Alacritty", "kitty", "Ghostty", "and others"]) {
      expect(markup).not.toContain(other);
    }
  });
});
