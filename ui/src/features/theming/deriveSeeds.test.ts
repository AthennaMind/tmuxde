import { describe, expect, it } from "vitest";
import type { ThemeScheme } from "@/protocol";
import {
  contrastRatio,
  deltaEOk,
  fitGamut,
  formatOklch,
  inGamut,
  parseColor,
  type Oklch,
} from "@/shared/color";
import { BASE_TOKENS } from "./baseTokens";
import { BRAND_TARGET, deriveSeeds, reachContrast } from "./deriveSeeds";

/** Distance a derived token may sit from its tokens.css value. 0.02 is about one visible step. */
const TOLERANCE = 0.02;

function base(scheme: ThemeScheme, key: string): Oklch {
  const color = BASE_TOKENS[scheme][key]?.color;
  expect(color, `${key} in ${scheme}`).toBeTruthy();
  return color!;
}

function parse(text: string): Oklch {
  const color = parseColor(text);
  expect(color, text).not.toBeNull();
  return color!;
}

const READING = ["surface.base", "surface.raised", "surface.panel", "surface.sunken"];

describe.each(["dark", "light"] as const)("tmuxde seeds in the %s scheme", (scheme) => {
  const lookup = (key: string) => base(scheme, key);
  const derived = deriveSeeds(
    {
      background: lookup("surface.base"),
      foreground: lookup("text"),
      accent: lookup("brand.fill"),
    },
    lookup,
    scheme,
  );

  it("derive surfaces, lines, text and brand", () => {
    for (const key of [
      "surface.base",
      "surface.raised",
      "surface.panel",
      "surface.sunken",
      "surface.inverse",
      "surface.hover",
      "line.subtle",
      "line",
      "line.strong",
      "text.strong",
      "text",
      "text.muted",
      "text.subtle",
      "text.faint",
      "text.inverse",
      "brand",
      "brand.hover",
      "brand.contrast",
      "brand.subtle",
      "brand.fill",
    ]) {
      expect(derived.has(key), key).toBe(true);
    }
  });

  it("land close to tokens.css", () => {
    const far = [...derived].flatMap(([key, color]) => {
      const distance = deltaEOk(color, lookup(key));
      return distance <= TOLERANCE
        ? []
        : [
            `${key}: ${formatOklch(color)} is ${distance.toFixed(4)} from ${formatOklch(lookup(key))}`,
          ];
    });
    expect(far).toEqual([]);
  });

  it("keep the accent as brand.fill and the brand readable", () => {
    expect(derived.get("brand.fill")).toEqual(lookup("brand.fill"));
    const brand = derived.get("brand")!;
    for (const surface of READING) {
      expect(contrastRatio(brand, derived.get(surface)!), surface).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("stay inside sRGB", () => {
    for (const [key, color] of derived) expect(inGamut(color), key).toBe(true);
  });

  it("leave signals alone", () => {
    for (const key of derived.keys()) expect(key.startsWith("signal."), key).toBe(false);
  });
});

describe("deriveSeeds", () => {
  const dark = (key: string) => base("dark", key);

  it("derives nothing without seeds", () => {
    expect(deriveSeeds({}, dark, "dark").size).toBe(0);
  });

  it("derives only the brand group from an accent", () => {
    const derived = deriveSeeds({ accent: parse("#5ec8ff") }, dark, "dark");
    expect([...derived.keys()].sort()).toEqual(
      ["brand", "brand.contrast", "brand.fill", "brand.hover", "brand.subtle"].sort(),
    );
    expect(formatOklch(derived.get("brand.fill")!)).toBe(formatOklch(parse("#5ec8ff")));
  });

  it("pushes a light accent dark enough to read on a light background", () => {
    const light = (key: string) => base("light", key);
    const derived = deriveSeeds({ accent: parse("#ffe066") }, light, "light");
    const brand = derived.get("brand")!;
    for (const surface of READING) {
      expect(contrastRatio(brand, light(surface)), surface).toBeGreaterThanOrEqual(4.5);
    }
    expect(brand.l).toBeLessThan(parse("#ffe066").l);
    expect(formatOklch(derived.get("brand.fill")!)).toBe(formatOklch(parse("#ffe066")));
  });

  it("derives readable secondary text from a low contrast foreground", () => {
    const derived = deriveSeeds(
      { background: parse("#0b1220"), foreground: parse("#8a93a3") },
      dark,
      "dark",
    );
    const surfaces = READING.map((key) => derived.get(key)!);
    const weakest = (key: string) =>
      Math.min(...surfaces.map((surface) => contrastRatio(derived.get(key)!, surface)));
    expect(weakest("text.muted")).toBeGreaterThanOrEqual(4.5);
    expect(weakest("text.subtle")).toBeGreaterThanOrEqual(3);
    expect(weakest("text.faint")).toBeGreaterThanOrEqual(3);
  });

  it("picks dark text on a bright brand and light text on a dark one", () => {
    const bright = deriveSeeds({ accent: parse("#a6e96b") }, dark, "dark");
    expect(bright.get("brand.contrast")!.l).toBeLessThan(0.5);
    const light = (key: string) => base("light", key);
    const deep = deriveSeeds({ accent: parse("#1d4ed8") }, light, "light");
    expect(deep.get("brand.contrast")!.l).toBeGreaterThan(0.5);
  });

  it("reads the direction from the seeds when the background contradicts the scheme", () => {
    // A dark theme slot with a Solarized Light background and dark text.
    const derived = deriveSeeds(
      { background: parse("#fdf6e3"), foreground: parse("#586e75"), accent: parse("#268bd2") },
      dark,
      "dark",
    );
    const surfaces = READING.map((key) => derived.get(key)!);
    const weakest = (key: string) =>
      Math.min(...surfaces.map((surface) => contrastRatio(derived.get(key)!, surface)));
    expect(weakest("text.muted")).toBeGreaterThanOrEqual(4.5);
    expect(weakest("text.subtle")).toBeGreaterThanOrEqual(3);
    expect(weakest("text.faint")).toBeGreaterThanOrEqual(3);
    expect(weakest("brand")).toBeGreaterThanOrEqual(BRAND_TARGET);
    // Darker than the paper, not pushed to white.
    const paper = derived.get("surface.base")!.l;
    for (const key of ["text.muted", "text.subtle", "text.faint", "brand"]) {
      expect(derived.get(key)!.l, key).toBeLessThan(paper - 0.25);
    }
  });

  it("uses seeds without their transparency", () => {
    const derived = deriveSeeds({ background: parse("#0b122080") }, dark, "dark");
    expect(derived.get("surface.base")!.alpha).toBe(1);
  });
});

describe("reachContrast", () => {
  const white = parse("#ffffff");

  it("keeps a color that passes", () => {
    const color = parse("#1f2937");
    expect(reachContrast(color, [white], 4.5, 0)).toBe(color);
  });

  it("stops at the end when no lightness passes", () => {
    const gray = parse("#777777");
    const result = reachContrast(gray, [gray], 30, 0);
    expect(result.l).toBeCloseTo(0, 6);
  });

  it("never moves toward an end that reads worse", () => {
    // Toward white on a white surface nothing passes, and white reads worst.
    const gray = parse("#999999");
    expect(reachContrast(gray, [white], 7, 1)).toBe(gray);
  });

  it("lands just past the target", () => {
    const result = reachContrast(parse("#a6e96b"), [white], BRAND_TARGET, 0);
    const ratio = contrastRatio(result, white);
    expect(ratio).toBeGreaterThanOrEqual(BRAND_TARGET);
    expect(ratio).toBeLessThan(BRAND_TARGET + 0.05);
  });
});

describe("fitGamut", () => {
  it("lowers chroma until the color fits sRGB", () => {
    const wild = { l: 0.6, c: 0.4, h: 140, alpha: 1 };
    expect(inGamut(wild)).toBe(false);
    const fitted = fitGamut(wild);
    expect(inGamut(fitted)).toBe(true);
    expect(fitted.l).toBe(0.6);
    expect(fitted.h).toBe(140);
    expect(fitted.c).toBeGreaterThan(0.1);
  });

  it("returns a color in gamut unchanged", () => {
    const color = parse("#336699");
    expect(fitGamut(color)).toEqual(color);
  });
});

describe("deltaEOk", () => {
  it("is zero for the same color and grows with distance", () => {
    expect(deltaEOk(parse("#336699"), parse("#336699"))).toBe(0);
    expect(deltaEOk(parse("#000000"), parse("#ffffff"))).toBeCloseTo(1, 3);
  });
});
