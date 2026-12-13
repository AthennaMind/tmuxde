import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SettingsFilesList, SettingsFilesSection } from "./SettingsFilesSection";
import { settingsCount } from "./settingsSchema";

/** Visible labels of the buttons, in order. */
function buttons(markup: string): string[] {
  return [...markup.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((match) => match[1] ?? "");
}

const THEMES = JSON.stringify({ themes: [{ id: "deepSea", name: "Deep Sea", scheme: "dark" }] });

describe("SettingsFilesSection", () => {
  it("exports every file, imports themes or any file and resets settings", () => {
    const markup = renderToStaticMarkup(
      createElement(SettingsFilesList, { text: '{"files.wrapLines": true}' }),
    );
    expect(buttons(markup)).toEqual([
      "Export settings",
      "Reset settings",
      "Keyboard shortcuts",
      "Export keybindings",
      "Export themes",
      "Import",
      "Import",
    ]);
    expect(markup).not.toContain("Edit");
    expect(markup).toContain("Reset in <button");
    expect(markup).toContain(">Keyboard shortcuts</button>.");
    expect(markup).toContain('aria-label="Import themes"');
    expect(markup.match(/type="file"/g)).toHaveLength(2);
  });

  it("hides Reset while settings and themes hold no values", () => {
    const markup = renderToStaticMarkup(createElement(SettingsFilesSection));
    expect(markup).toContain(">Export settings</button>");
    expect(markup).toContain(">Export themes</button>");
    expect(markup).not.toContain(">Reset settings</button>");
    expect(markup).not.toContain(">Reset themes</button>");
  });

  it("offers Reset for a broken file", () => {
    const markup = renderToStaticMarkup(
      createElement(SettingsFilesList, { text: "{", themesText: "[" }),
    );
    expect(markup).toContain(">Reset settings</button>");
    expect(markup).toContain(">Reset themes</button>");
  });

  it("offers Reset themes while the file holds themes or devices", () => {
    const withThemes = renderToStaticMarkup(
      createElement(SettingsFilesList, { text: "{}", themesText: THEMES }),
    );
    expect(buttons(withThemes)).toEqual([
      "Export settings",
      "Keyboard shortcuts",
      "Export keybindings",
      "Export themes",
      "Import",
      "Reset themes",
      "Import",
    ]);
    const device = {
      name: "Pixel",
      mode: "dark",
      darkTheme: "tmuxdeDark",
      lightTheme: "tmuxdeLight",
      updatedAt: "2026-12-08T21:00:00Z",
    };
    const withDevices = renderToStaticMarkup(
      createElement(SettingsFilesList, {
        text: "{}",
        themesText: JSON.stringify({ devices: { "3f9a0c1d2e4b5a69": device } }),
      }),
    );
    expect(withDevices).toContain(">Reset themes</button>");
  });
});

describe("settingsCount", () => {
  it("counts keys of an object and rejects anything else", () => {
    expect(settingsCount("{}")).toBe(0);
    expect(settingsCount('{"a.b": 1, "c.d": 2}')).toBe(2);
    expect(settingsCount("[]")).toBeNull();
    expect(settingsCount("null")).toBeNull();
    expect(settingsCount("{")).toBeNull();
  });
});
