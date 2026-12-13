import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { THEME_FONT_WEIGHTS } from "@/protocol";
import { leadFontFamily, weightChoices } from "./fontWeights";
import { REVEAL_ROW_KEYS } from "./settingsReveal";

describe("weightChoices", () => {
  it("offers the weights a bundled family draws", () => {
    expect(weightChoices('"Cascadia Code", "IBM Plex Mono", monospace', 600)).toEqual([
      200, 300, 400, 500, 600, 700,
    ]);
    expect(weightChoices('"Departure Mono", monospace', 400)).toEqual([400]);
  });

  it("keeps the weight in effect among the choices", () => {
    expect(weightChoices('"Departure Mono", monospace', 600)).toEqual([400, 600]);
    expect(weightChoices('"Cascadia Code"', 900)).toEqual([200, 300, 400, 500, 600, 700, 900]);
  });

  it("offers all nine for an installed or unknown family", () => {
    expect(weightChoices('"Menlo", monospace', 400)).toEqual([...THEME_FONT_WEIGHTS]);
    expect(weightChoices("monospace", 400)).toEqual([...THEME_FONT_WEIGHTS]);
    expect(weightChoices("url(x)", 400)).toEqual([...THEME_FONT_WEIGHTS]);
  });

  it("offers the weights an uploaded family covers", () => {
    const uploads = [
      { family: "My Mono", weight: { min: 400, max: 400 } },
      { family: "My Mono", weight: { min: 700, max: 700 } },
      { family: "Wide Sans", weight: { min: 100, max: 900 } },
    ];
    expect(weightChoices('"My Mono", monospace', 400, uploads)).toEqual([400, 700]);
    expect(weightChoices('"my mono"', 500, uploads)).toEqual([400, 500, 700]);
    expect(weightChoices('"Wide Sans"', 400, uploads)).toEqual([...THEME_FONT_WEIGHTS]);
    // Another family keeps the catalog rule.
    expect(weightChoices('"Departure Mono"', 400, uploads)).toEqual([400]);
  });

  it("reads the lead family past the icon face", () => {
    expect(leadFontFamily('"Symbols Nerd Font Mono", "Fira Code", monospace')).toBe("Fira Code");
    expect(leadFontFamily("'inter', sans-serif")).toBe("inter");
    expect(leadFontFamily("monospace")).toBeNull();
    expect(leadFontFamily("")).toBeNull();
  });
});

describe("rows a reveal can land on", () => {
  it("are listed for every key a row names", () => {
    const files = ["TextSection.tsx", "GeneralSettings.tsx", "../theming/ThemingSection.tsx"];
    const named = new Set<string>();
    for (const file of files) {
      const source = readFileSync(new URL(file, import.meta.url), "utf8");
      for (const match of source.matchAll(/(?:reveal|settingKey)="([a-z][\w.]+)"/g)) {
        named.add(match[1]!);
      }
    }
    expect(named.size).toBeGreaterThan(15);
    for (const key of named) expect(REVEAL_ROW_KEYS as readonly string[], key).toContain(key);
  });
});
