import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { paletteSummary } from "./terminalImport";
import { TerminalImportDialog } from "./TerminalImportDialog";

describe("TerminalImportDialog", () => {
  it("renders nothing while closed", () => {
    const markup = renderToStaticMarkup(
      createElement(TerminalImportDialog, {
        open: false,
        onOpenChange: () => {},
        title: "Import terminal colors",
        description: "From a file.",
        confirmLabel: "Use these colors",
        onImport: () => {},
      }),
    );
    expect(markup).toBe("");
  });

  it("sums up a palette and says where the rest come from", () => {
    expect(
      paletteSummary({
        name: "Paper",
        scheme: "light",
        terminal: { background: "#fdf6e3", foreground: "#333333" },
        warnings: [],
      }),
    ).toBe("Paper. Light colors, 2 of 22 set. The rest come from the theme.");
  });
});
