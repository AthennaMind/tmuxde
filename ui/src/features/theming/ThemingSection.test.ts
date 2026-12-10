import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ThemeEntry } from "@/protocol";
import { ThemeGallery } from "./ThemeGallery";
import { savedThemeLibrary } from "./themeChoices";
import { PairOfferNote, ThemingSection } from "./ThemingSection";

vi.mock("@/features/connection/userDocumentsApi", () => ({
  getUserDocument: vi.fn(),
  putUserDocument: vi.fn(),
}));

// A server render reads initial store state: no user themes and no
// devices, the dark scheme and the tmuxde themes.
function render(visible: boolean): string {
  return renderToStaticMarkup(createElement(ThemingSection, { visible, onEditTheme: () => {} }));
}

/** Visible labels of the buttons, in order. */
function buttons(markup: string): string[] {
  return [...markup.matchAll(/<button[^>]*>(?:<svg[\s\S]*?<\/svg>)?([^<]*)<\/button>/g)].map(
    (match) => match[1] ?? "",
  );
}

/** Value of the one checked radio. */
function checkedValue(markup: string): string | undefined {
  const checked = [...markup.matchAll(/<input [^>]*>/g)]
    .map((match) => match[0])
    .filter((input) => input.includes('checked=""'));
  expect(checked).toHaveLength(1);
  return /value="([^"]*)"/.exec(checked[0] ?? "")?.[1];
}

const deepSea: ThemeEntry = { id: "deepSea", name: "Deep Sea", scheme: "dark" };
const broken: ThemeEntry = {
  id: "broken",
  name: "Broken",
  scheme: "dark",
  colors: { text: "#000000", "surface.base": "#000000" },
};

describe("ThemingSection", () => {
  it("shows the mode, a gallery of the scheme on screen and the terminal themes", () => {
    const markup = render(true);
    expect(markup).toContain('data-settings-section="theming"');
    expect(markup).toContain(">Mode</span>");
    // Outside a provider the app is dark, so one row of dark themes.
    expect(markup).toContain(">Color theme</span>");
    expect(markup).not.toContain(">Light theme</span>");
    expect(markup).toContain(">tmuxde Dark</span>");
    // Customize on the chosen built in card.
    expect(buttons(markup)).toContain("Customize");
    expect(markup).toContain('aria-label="Customize tmuxde Dark"');
    expect(markup).toContain(">Terminal theme</span>");
    expect(markup).toContain(">Match app</span>");
    expect(markup).toContain("No other devices yet.");
    expect(markup).toContain(">Make default for new devices</button>");
    // The theme builder starts from here.
    expect(buttons(markup)).toContain("New theme");
  });

  it("keeps text, motion and files, and says where fonts come from", () => {
    const markup = render(true);
    for (const title of [
      "Appearance",
      "Devices",
      "Terminal text",
      "Code text",
      "Interface text",
      "Fonts on this device",
      "Motion",
      "Theme files",
    ]) {
      expect(markup).toContain(`>${title}</h2>`);
    }
    for (const label of [
      "Terminal font",
      "Code font",
      "Interface font",
      "Terminal bold weight",
      "Terminal line height",
      "Terminal letter spacing",
      "Code line height",
      "Code letter spacing",
      "UI scale",
      "Density",
    ]) {
      expect(markup).toContain(`>${label}</span>`);
    }
    expect(markup).toContain(">Code ligatures</label>");
    // Font rows use the shared picker, named by the row and following the theme.
    expect(markup.match(/text-text-muted">From theme</g)).toHaveLength(3);
    expect(markup).toContain(">Add fonts</button>");
    // Every row a theme fills says so with a marker, and none offers Use theme yet.
    expect(markup.match(/>From theme</g)).toHaveLength(3 + 14);
    expect(markup).not.toContain("Use theme");
    // Each of them is a reveal target.
    expect(markup).toContain('data-settings-section="appearance.uiScale"');
    expect(markup).toContain('data-settings-section="editor.lineHeight"');
    // The code line height is Auto until a theme or the user sets one.
    expect(markup).toContain(">Auto</output>");
    expect(markup).toContain(">Reduce motion</span>");
    expect(markup).toContain('aria-label="Import theme"');
    expect(markup).toContain(">Export themes</button>");
    expect(markup).toContain(">Terminal colors</span>");
    expect(buttons(markup)).toContain("Import terminal colors");
    // The dialog renders nothing until it opens.
    expect(markup).not.toContain("Also tint the app");
  });

  it("leaves out theme cards and devices while hidden", () => {
    const markup = render(false);
    expect(markup).toContain(">Mode</span>");
    expect(markup).not.toContain(">Match app</span>");
    expect(markup).not.toContain(">tmuxde Dark</span>");
    expect(markup).not.toContain(">Devices</h2>");
    expect(markup).toContain(">Terminal text</h2>");
    expect(markup).toContain(">UI scale</span>");
  });
});

describe("ThemeGallery", () => {
  function gallery(value: string): string {
    return renderToStaticMarkup(
      createElement(ThemeGallery, {
        library: savedThemeLibrary([deepSea, broken]),
        scheme: "dark",
        value,
        onChange: () => {},
        onEditTheme: () => {},
        name: "dark",
      }),
    );
  }

  it("marks user themes and offers Edit on each", () => {
    const markup = gallery("deepSea");
    expect(markup).toContain(">Deep Sea</span>");
    expect(markup.match(/>Yours</g)).toHaveLength(2);
    expect(buttons(markup).filter((label) => label === "Edit")).toHaveLength(2);
    // A user theme is chosen, so no built in card offers Customize.
    expect(buttons(markup)).not.toContain("Customize");
    expect(checkedValue(markup)).toBe("deepSea");
  });

  it("warns on a theme with failing contrast and draws cards in theme colors", () => {
    const markup = gallery("gone");
    expect(markup.match(/>Warnings</g)).toHaveLength(1);
    expect(markup).toContain("contrast warnings");
    // An unknown selection shows the tmuxde theme as chosen.
    expect(checkedValue(markup)).toBe("tmuxdeDark");
    expect(markup).toContain("--surface-base:oklch(");
  });
});

describe("PairOfferNote", () => {
  it("offers the pair for the other scheme, or not now", () => {
    const markup = renderToStaticMarkup(
      createElement(PairOfferNote, {
        theme: "Night",
        pair: "Day",
        scheme: "light",
        onAccept: () => {},
        onDismiss: () => {},
      }),
    );
    expect(markup).toContain("Night pairs with Day. Use Day as your light theme too");
    expect(buttons(markup)).toEqual(["Use Day", "Not now"]);
  });
});
