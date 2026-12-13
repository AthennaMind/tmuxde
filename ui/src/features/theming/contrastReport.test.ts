import { describe, expect, it } from "vitest";
import type { ThemeEntry } from "@/protocol";
import { contrastRatio, parseColor } from "@/shared/color";
import { TMUXDE_DARK_ID, TMUXDE_LIGHT_ID } from "./builtinThemes";
import { compileScheme, createThemeLibrary } from "./compileTheme";
import { contrastReport, formatRatio, pairRatio } from "./contrastReport";
import { CONTRAST_PAIRS } from "./tokenRegistry";

function compiled(theme: ThemeEntry) {
  return compileScheme(createThemeLibrary([], theme), theme.id, theme.scheme);
}

describe("contrast report", () => {
  it("passes every pair for the tmuxde themes", () => {
    for (const id of [TMUXDE_DARK_ID, TMUXDE_LIGHT_ID]) {
      const scheme = id === TMUXDE_DARK_ID ? "dark" : "light";
      const report = contrastReport(compileScheme(createThemeLibrary(), id, scheme).colors);
      expect(report.failing, id).toBe(0);
      expect(report.rows).toHaveLength(CONTRAST_PAIRS.length);
      // Passing rows keep registry order.
      expect(report.rows.map((row) => [row.foreground, row.background])).toEqual(
        CONTRAST_PAIRS.map((pair) => [pair.foreground, pair.background]),
      );
    }
  });

  it("lists failing pairs first, the worst at the top, with labels", () => {
    const dim: ThemeEntry = {
      id: "dim",
      name: "Dim",
      scheme: "dark",
      colors: { "text.muted": "#5a5a5a", text: "#202020" },
    };
    const report = contrastReport(compiled(dim).colors);
    expect(report.failing).toBeGreaterThan(0);
    const failing = report.rows.slice(0, report.failing);
    expect(failing.every((row) => !row.pass)).toBe(true);
    expect(report.rows.slice(report.failing).every((row) => row.pass)).toBe(true);
    const reach = failing.map((row) => row.ratio / row.minimum);
    expect(reach).toEqual([...reach].sort((a, b) => a - b));
    // Body text, nearly black on black, is the worst.
    expect(failing[0]).toMatchObject({ foreground: "text", foregroundLabel: "Text" });
    const muted = failing.find((row) => row.foreground === "text.muted");
    expect(muted?.backgroundLabel).toMatch(/Base|Raised|Panel|Sunken/);
  });

  it("skips pairs whose colors are missing", () => {
    const black = parseColor("#000000")!;
    const white = parseColor("#ffffff")!;
    const report = contrastReport({ text: white, "surface.base": black }, [
      { foreground: "text", background: "surface.base", minimum: 4.5 },
      { foreground: "brand", background: "surface.base", minimum: 4.5 },
    ]);
    expect(report.rows).toHaveLength(1);
    expect(report.rows[0]?.pass).toBe(true);
    expect(report.rows[0]?.ratio).toBeCloseTo(21, 4);
    expect(formatRatio(report.rows[0]!.ratio)).toBe("21.00:1");
  });
});

describe("translucent colors", () => {
  const page = parseColor("#101010")!;
  const white = parseColor("#ffffff")!;

  it("measures a faint foreground as it shows over its background", () => {
    const faint = { ...white, alpha: 0.2 };
    const pairs = [{ foreground: "text.faint", background: "surface.base", minimum: 3 }];
    const report = contrastReport({ "text.faint": faint, "surface.base": page }, pairs);
    // Alpha alone would read 18:1. Painted at 20% over the page it is far less.
    expect(report.rows[0]!.ratio).toBeLessThan(3);
    expect(report.rows[0]!.pass).toBe(false);
    expect(report.failing).toBe(1);
  });

  it("puts a translucent background over the page first", () => {
    const tint = { ...parseColor("#ff0000")!, alpha: 0.1 };
    const colors = { text: white, "surface.base": page, "signal.failed.surface": tint };
    const shown = pairRatio(colors, "text", "signal.failed.surface")!;
    const opaqueTint = pairRatio(
      { ...colors, "signal.failed.surface": { ...tint, alpha: 1 } },
      "text",
      "signal.failed.surface",
    )!;
    // A light tint over a dark page stays dark, so white reads far better than on solid red.
    expect(shown).toBeGreaterThan(opaqueTint);
    expect(shown).toBeGreaterThan(12);
  });

  it("measures opaque colors as before", () => {
    const colors = { text: white, "surface.base": page };
    expect(pairRatio(colors, "text", "surface.base")).toBeCloseTo(contrastRatio(white, page), 6);
  });
});

describe("ratios", () => {
  it("rounds down, so a pair under its floor never reads as passing", () => {
    expect(formatRatio(4.499)).toBe("4.49:1");
    expect(formatRatio(4.5)).toBe("4.50:1");
    expect(formatRatio(21)).toBe("21.00:1");
    expect(formatRatio(1)).toBe("1.00:1");
  });

  it("measures one pair of a compiled theme", () => {
    const colors = compileScheme(createThemeLibrary(), TMUXDE_DARK_ID, "dark").colors;
    expect(pairRatio(colors, "text", "surface.base")).toBeGreaterThan(4.5);
    expect(pairRatio(colors, "missing", "surface.base")).toBeNull();
  });
});
