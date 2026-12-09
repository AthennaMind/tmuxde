import { describe, expect, it } from "vitest";
import { contrastRatio, parseColor } from "@/shared/color";
import { BUILTIN_THEMES } from "./builtinThemes";
import { compileScheme, createThemeLibrary, type CompiledScheme } from "./compileTheme";
import { CONTRAST_PAIRS, type ContrastPair } from "./tokenRegistry";

/**
 * Every built in theme, compiled in its own scheme, against every contrast
 * pair. The tmuxde pair compiles to `tokens.css`, which
 * `themeContrast.test.ts` checks as well. A theme that needed a nudge to
 * pass says so in a comment in `builtinThemes.ts`.
 */

const SURFACES = ["surface.base", "surface.raised", "surface.panel", "surface.sunken"];
const SIGNALS = ["done", "blocked", "stalled", "failed", "agent"];

/**
 * Pairs the app draws that `CONTRAST_PAIRS` leaves out. Active rows put
 * brand text on the brand tint. The primary button keeps its text on hover.
 * Hovered rows and the editor selection keep body text. Banners put body
 * text on each signal tint.
 */
const DRAWN_PAIRS: readonly ContrastPair[] = [
  { foreground: "brand", background: "brand.subtle", minimum: 4.5 },
  { foreground: "brand.contrast", background: "brand.hover", minimum: 4.5 },
  { foreground: "text", background: "surface.hover", minimum: 4.5 },
  ...SIGNALS.map((name) => ({
    foreground: "text",
    background: `signal.${name}.surface`,
    minimum: 4.5,
  })),
];

const library = createThemeLibrary();
const COMPILED = BUILTIN_THEMES.map(
  (theme) => [theme.id, compileScheme(library, theme.id, theme.scheme)] as const,
);

function ratio(compiled: CompiledScheme, foreground: string, background: string): number {
  return contrastRatio(compiled.colors[foreground]!, compiled.colors[background]!);
}

/** One line per pair under its floor. */
function failures(compiled: CompiledScheme, pairs: readonly ContrastPair[]): string[] {
  return pairs.flatMap(({ foreground, background, minimum }) => {
    const value = ratio(compiled, foreground, background);
    return value >= minimum
      ? []
      : [`${foreground} on ${background} is ${value.toFixed(2)}:1, needs ${minimum}:1`];
  });
}

describe.each(COMPILED)("%s", (id, compiled) => {
  it("compiles in its own scheme with no issues", () => {
    expect(compiled.themeId).toBe(id);
    expect(compiled.issues).toEqual([]);
  });

  it("passes every pair in CONTRAST_PAIRS", () => {
    expect(failures(compiled, CONTRAST_PAIRS)).toEqual([]);
  });

  it("passes the pairs the app draws beyond the registry", () => {
    expect(failures(compiled, DRAWN_PAIRS)).toEqual([]);
  });
});

describe("High Contrast Dark", () => {
  const compiled = COMPILED.find(([id]) => id === "highContrastDark")![1];

  it("draws pure black surfaces and white text", () => {
    for (const surface of SURFACES) expect(compiled.hex[surface], surface).toBe("#000000");
    expect(compiled.hex["text.strong"]).toBe("#ffffff");
    expect(compiled.hex.text).toBe("#ffffff");
  });

  it("draws lines and control borders at 3:1 or more on every surface", () => {
    for (const background of [...SURFACES, "surface.hover"]) {
      expect(ratio(compiled, "line.control", background), background).toBeGreaterThanOrEqual(3);
    }
    for (const background of SURFACES) {
      expect(ratio(compiled, "line", background), background).toBeGreaterThanOrEqual(3);
    }
  });

  it("draws a strong focus ring, on hovered rows too", () => {
    for (const background of SURFACES) {
      expect(ratio(compiled, "focus.ring", background), background).toBeGreaterThanOrEqual(7);
    }
    expect(ratio(compiled, "focus.ring", "surface.hover")).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps square corners and comfortable rows", () => {
    expect(compiled.layout).toEqual({
      density: "comfortable",
      uiScale: 1,
      radius: 0,
      borderWidth: 1,
      focusWidth: 2,
    });
  });

  it("gives the terminal colors that read on black, and black that reads on them", () => {
    const terminal = compiled.terminal;
    const hexRatio = (a: string | undefined, b: string | undefined) =>
      contrastRatio(parseColor(a)!, parseColor(b)!);
    expect(terminal.background).toBe("#000000");
    expect(hexRatio(terminal.cursorAccent, terminal.cursor)).toBeGreaterThanOrEqual(4.5);
    expect(
      hexRatio(terminal.selectionForeground, terminal.selectionBackground),
    ).toBeGreaterThanOrEqual(4.5);
    // Text colors. Black is the one meant for ink on fills, not for the page.
    const text = [
      "foreground",
      "cursor",
      "red",
      "green",
      "yellow",
      "blue",
      "magenta",
      "cyan",
      "white",
      "brightBlack",
      "brightRed",
      "brightGreen",
      "brightYellow",
      "brightBlue",
      "brightMagenta",
      "brightCyan",
      "brightWhite",
    ] as const;
    for (const key of text) {
      expect(hexRatio(terminal[key], terminal.background), key).toBeGreaterThanOrEqual(4.5);
      expect(hexRatio(terminal.black, terminal[key]), `black on ${key}`).toBeGreaterThanOrEqual(
        4.5,
      );
    }
  });
});
