import { describe, expect, it } from "vitest";
import type { ThemeScheme } from "@/protocol";
import {
  blendOver,
  contrastRatio,
  deltaEOk,
  fitGamut,
  formatOklch,
  inGamut,
  parseColor,
  toHex,
  type Oklch,
} from "@/shared/color";
import { BASE_TOKENS } from "./baseTokens";
import {
  DEFAULT_LOCKED_TOKENS,
  HARMONY_KINDS,
  colorText,
  deriveTwin,
  extractPalette,
  fixContrast,
  fixPaletteContrast,
  fixPairs,
  formatPalette,
  harmonies,
  neutralRamp,
  paletteDistance,
  paletteFromSeeds,
  parsePalette,
} from "./paletteTools";
import { THEME_PALETTE_KEYS } from "./palette";
import { HUE_SLOTS, NEUTRAL_KEYS, autoMap, resolveTokenColors, type NeutralKey } from "./roleMap";
import { CONTRAST_PAIRS, type ContrastPair } from "./tokenRegistry";

function parse(text: string): Oklch {
  const color = parseColor(text);
  expect(color, text).not.toBeNull();
  return color!;
}

function base(scheme: ThemeScheme, key: string): Oklch {
  const color = BASE_TOKENS[scheme][key]?.color;
  expect(color, `${key} in ${scheme}`).toBeTruthy();
  return color!;
}

/** Palette neutrals and the tmuxde tokens they stand for. */
const NEUTRAL_TOKENS: Record<NeutralKey, string> = {
  bg: "surface.base",
  bgAlt: "surface.sunken",
  surface: "surface.panel",
  raised: "surface.raised",
  line: "line",
  lineStrong: "line.strong",
  text: "text",
  textMuted: "text.muted",
  textFaint: "text.faint",
};

/** Hue slots that are tmuxde signals. */
const SIGNAL_SLOTS = {
  red: "signal.failed",
  yellow: "signal.blocked",
  green: "signal.done",
  cyan: "signal.stalled",
  purple: "signal.agent",
} as const;

function tmuxdeSeeds(scheme: ThemeScheme) {
  return [
    base(scheme, "surface.base"),
    base(scheme, "text"),
    base(scheme, "brand.fill"),
    scheme,
  ] as const;
}

/** One line per pair under its floor. */
function failures(colors: Record<string, Oklch>, pairs = CONTRAST_PAIRS): string[] {
  return pairs.flatMap(({ foreground, background, minimum }) => {
    const ratio = contrastRatio(colors[foreground]!, colors[background]!);
    return ratio >= minimum
      ? []
      : [`${foreground} on ${background} is ${ratio.toFixed(2)}:1, needs ${minimum}:1`];
  });
}

/** A small seeded generator for repeatable random inputs. */
function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

describe("parsePalette and formatPalette", () => {
  it("keeps valid entries and lists the rest", () => {
    const { palette, invalid } = parsePalette({
      bg: "#0a0b0a",
      accent: "oklch(0.8627 0.1721 132.3)",
      Bad: "#fff",
      "1st": "#fff",
      text: "url(x)",
      line: 12,
    });
    expect(Object.keys(palette)).toEqual(["bg", "accent"]);
    expect(invalid.sort()).toEqual(["1st", "Bad", "line", "text"]);
  });

  it("keeps at most 32 entries", () => {
    const record = Object.fromEntries(
      Array.from({ length: 40 }, (_, index) => [`c${index}`, "#123456"]),
    );
    const { palette, invalid } = parsePalette(record);
    expect(Object.keys(palette)).toHaveLength(32);
    expect(invalid).toHaveLength(8);
  });

  it("reads nothing from values that are not objects", () => {
    for (const value of [null, undefined, "x", 1, ["#fff"]]) {
      expect(parsePalette(value)).toEqual({ palette: {}, invalid: [] });
    }
  });

  it("writes hex by default and oklch on request", () => {
    const palette = { bg: parse("#0a0b0a"), tint: parse("#a6e96b80") };
    expect(formatPalette(palette)).toEqual({ bg: "#0a0b0a", tint: "#a6e96b80" });
    expect(formatPalette(palette, "oklch").bg).toBe(formatOklch(palette.bg));
    expect(colorText(palette.tint, "oklch")).toMatch(/^oklch\(.+ \/ 0\.502\)$/);
  });
});

describe("fixContrast", () => {
  const dark = parse("oklch(0.15 0.003 145)");
  const light = parse("oklch(0.99 0.003 145)");

  it("returns a passing color as the same object", () => {
    const text = parse("oklch(0.93 0.01 90)");
    expect(fixContrast(text, dark, 4.5)).toBe(text);
  });

  it("moves lightness only, and only as far as needed", () => {
    const red = parse("oklch(0.45 0.15 25)");
    const fixed = fixContrast(red, dark, 4.5);
    expect(contrastRatio(fixed, dark)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(fixed, dark)).toBeLessThan(4.7);
    expect(fixed.h).toBe(red.h);
    expect(fixed.c).toBeLessThanOrEqual(red.c);
    expect(fixed.l).toBeGreaterThan(red.l);
    expect(inGamut(fixed)).toBe(true);
  });

  it("darkens on a light background", () => {
    const yellow = parse("oklch(0.85 0.15 90)");
    const fixed = fixContrast(yellow, light, 4.5);
    expect(fixed.l).toBeLessThan(yellow.l);
    expect(contrastRatio(fixed, light)).toBeGreaterThanOrEqual(4.5);
  });

  it("takes the shorter way on a middle background", () => {
    const middle = parse("oklch(0.6 0 0)");
    const fixed = fixContrast(parse("oklch(0.55 0 0)"), middle, 3);
    expect(fixed.l).toBeLessThan(0.55);
    expect(contrastRatio(fixed, middle)).toBeGreaterThanOrEqual(3);
  });

  it("is never worse when the floor is out of reach", () => {
    const gray = parse("oklch(0.6 0 0)");
    const fixed = fixContrast(parse("oklch(0.3 0 0)"), gray, 21);
    expect(contrastRatio(fixed, gray)).toBeGreaterThan(
      contrastRatio(parse("oklch(0.3 0 0)"), gray),
    );
    const black = parse("#000");
    const already = fixContrast(parse("#fff"), black, 25);
    expect(toHex(already)).toBe("#ffffff");
  });

  it("keeps alpha", () => {
    expect(fixContrast(parse("rgb(80 80 80 / 0.5)"), dark, 4.5).alpha).toBeCloseTo(0.5, 2);
  });
});

describe("fixPairs", () => {
  const pairs: ContrastPair[] = [
    { foreground: "text", background: "surface.base", minimum: 4.5 },
    { foreground: "text", background: "surface.panel", minimum: 4.5 },
    { foreground: "surface.base", background: "signal.done", minimum: 4.5 },
  ];

  it("leaves a passing set alone", () => {
    const colors = {
      "surface.base": base("dark", "surface.base"),
      "surface.panel": base("dark", "surface.panel"),
      text: base("dark", "text"),
      "signal.done": base("dark", "signal.done"),
    };
    const result = fixPairs(colors, pairs);
    expect(result.changes).toEqual([]);
    expect(result.unresolved).toEqual([]);
    expect(result.colors).toEqual(colors);
  });

  it("moves foregrounds, or the background when the foreground is locked", () => {
    const colors = {
      "surface.base": parse("oklch(0.15 0 0)"),
      "surface.panel": parse("oklch(0.2 0 0)"),
      text: parse("oklch(0.45 0 0)"),
      "signal.done": parse("oklch(0.4 0.12 140)"),
    };
    const result = fixPairs(colors, pairs);
    expect(result.unresolved).toEqual([]);
    expect(result.changes.map((change) => change.key).sort()).toEqual(["signal.done", "text"]);
    expect(result.colors["surface.base"]).toBe(colors["surface.base"]);
    expect(failures(result.colors, pairs)).toEqual([]);
    const done = result.changes.find((change) => change.key === "signal.done")!;
    expect(done.before).toBe(colors["signal.done"]);
    expect(done.after.h).toBe(140);
  });

  it("reports pairs whose sides are both locked", () => {
    const colors = {
      "surface.base": parse("oklch(0.15 0 0)"),
      "surface.panel": parse("oklch(0.2 0 0)"),
    };
    const pair = { foreground: "surface.panel", background: "surface.base", minimum: 3 };
    const result = fixPairs(colors, [pair]);
    expect(result.unresolved).toEqual([pair]);
    expect(result.changes).toEqual([]);
    const free = fixPairs(colors, [pair], { locked: [] });
    expect(free.unresolved).toEqual([]);
    expect(free.changes.map((change) => change.key)).toEqual(["surface.panel"]);
  });

  it("skips pairs with a missing key", () => {
    const result = fixPairs({ text: parse("#777") }, pairs);
    expect(result).toEqual({ colors: { text: parse("#777") }, changes: [], unresolved: [] });
  });

  it("locks the reading surfaces by default", () => {
    expect([...DEFAULT_LOCKED_TOKENS].sort()).toEqual(
      ["surface.base", "surface.panel", "surface.raised", "surface.sunken"].sort(),
    );
  });
});

describe("fixPaletteContrast", () => {
  const palette = paletteFromSeeds(...tmuxdeSeeds("dark"));

  it("moves a palette entry, so every token on it moves", () => {
    const dim = { ...palette, red: parse("oklch(0.4 0.15 22)") };
    const result = fixPaletteContrast({ palette: dim, scheme: "dark" });
    expect(result.unresolved).toEqual([]);
    expect(result.changes.map((change) => change.key)).toEqual(["palette.red"]);
    expect(result.palette.red!.h).toBe(22);
    expect(result.colors["signal.failed"]).toBe("$red");
    expect(failures(resolveTokenColors(result.palette, result.colors, "dark"))).toEqual([]);
  });

  it("moves a raw color and writes it back as hex", () => {
    const colors = { ...autoMap(palette, "dark").colors, "syntax.keyword": "#3a2a55" };
    const result = fixPaletteContrast({ palette, scheme: "dark", colors });
    expect(result.changes.map((change) => change.key)).toEqual(["colors.syntax.keyword"]);
    expect(result.colors["syntax.keyword"]).toMatch(/^#[0-9a-f]{6}$/);
    expect(result.colors["syntax.keyword"]).not.toBe("#3a2a55");
    expect(failures(resolveTokenColors(result.palette, result.colors, "dark"))).toEqual([]);
  });

  it("measures a reference with alpha as it shows over the page", () => {
    const pairs: ContrastPair[] = [
      { foreground: "text.muted", background: "surface.base", minimum: 4.5 },
    ];
    const input = {
      palette: { bg: parse("#101010"), faint: parse("#a0a0a0") },
      scheme: "dark" as const,
      colors: { "surface.base": "$bg", "text.muted": "$faint/50" },
      pairs,
    };
    // Opaque, faint reads at about 7:1. At half alpha it does not.
    expect(contrastRatio(input.palette.faint, input.palette.bg)).toBeGreaterThan(4.5);
    const result = fixPaletteContrast(input);
    expect(result.unresolved).toEqual([]);
    expect(result.changes.map((change) => change.key)).toEqual(["palette.faint"]);
    const faint = result.palette.faint!;
    const shown = blendOver({ ...faint, alpha: 0.5 }, input.palette.bg);
    expect(contrastRatio({ ...shown, alpha: 1 }, input.palette.bg)).toBeGreaterThanOrEqual(4.5);
    expect(result.colors["text.muted"]).toBe("$faint/50");
  });

  it("leaves the surfaces where they are", () => {
    const harsh = { ...palette, text: parse("oklch(0.3 0 0)") };
    const result = fixPaletteContrast({ palette: harsh, scheme: "dark" });
    for (const key of ["bg", "bgAlt", "surface", "raised"]) {
      expect(result.palette[key], key).toBe(harsh[key as keyof typeof harsh]);
    }
    expect(result.palette.text!.l).toBeGreaterThan(0.3);
  });
});

describe("neutralRamp", () => {
  describe.each(["dark", "light"] as const)("from the tmuxde %s seeds", (scheme) => {
    const ramp = neutralRamp(base(scheme, "surface.base"), base(scheme, "text"), scheme);

    it("lands on the tmuxde neutrals", () => {
      const far = NEUTRAL_KEYS.flatMap((key) => {
        const token = NEUTRAL_TOKENS[key];
        const distance = deltaEOk(ramp[key], base(scheme, token));
        return distance <= 0.015 ? [] : [`${key}: ${distance.toFixed(4)} from ${token}`];
      });
      expect(far).toEqual([]);
    });

    it("stays opaque and inside sRGB", () => {
      for (const key of NEUTRAL_KEYS) {
        expect(inGamut(ramp[key]), key).toBe(true);
        expect(ramp[key].alpha, key).toBe(1);
      }
    });
  });

  it("keeps the foreground and lifts secondary text to its floors", () => {
    const background = parse("#303030");
    const foreground = parse("#a0a0a0");
    const ramp = neutralRamp(background, foreground, "dark");
    expect(ramp.text).toEqual(foreground);
    for (const surface of [ramp.bg, ramp.bgAlt, ramp.surface, ramp.raised]) {
      expect(contrastRatio(ramp.textMuted, surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(ramp.textFaint, surface)).toBeGreaterThanOrEqual(3);
    }
  });

  it("orders surfaces like tmuxde in each scheme", () => {
    const dark = neutralRamp(parse("#101820"), parse("#e0e6ee"), "dark");
    expect(dark.surface.l).toBeGreaterThan(dark.raised.l);
    expect(dark.raised.l).toBeGreaterThan(dark.bg.l);
    expect(dark.bg.l).toBeGreaterThan(dark.bgAlt.l);
    const light = neutralRamp(parse("#f6f4ef"), parse("#3b3a36"), "light");
    expect(light.raised.l).toBeGreaterThan(light.bg.l);
    expect(light.bg.l).toBeGreaterThan(light.surface.l);
    expect(light.surface.l).toBeGreaterThan(light.bgAlt.l);
  });
});

describe("paletteFromSeeds", () => {
  describe.each(["dark", "light"] as const)("from the tmuxde %s seeds", (scheme) => {
    const palette = paletteFromSeeds(...tmuxdeSeeds(scheme));

    it("has every palette key, opaque and inside sRGB", () => {
      expect(Object.keys(palette).sort()).toEqual([...THEME_PALETTE_KEYS].sort());
      for (const [key, color] of Object.entries(palette)) {
        expect(inGamut(color), key).toBe(true);
        expect(color.alpha, key).toBe(1);
      }
    });

    it("makes the accent the tmuxde brand", () => {
      expect(deltaEOk(palette.accent, base(scheme, "brand"))).toBeLessThan(0.005);
    });

    it("makes the hue slots the tmuxde signals", () => {
      for (const [slot, token] of Object.entries(SIGNAL_SLOTS)) {
        expect(
          deltaEOk(palette[slot as keyof typeof palette], base(scheme, token)),
          slot,
        ).toBeLessThan(0.005);
      }
    });

    it("reads at 4.5:1 for every hue slot on every surface", () => {
      for (const slot of [...HUE_SLOTS, "accent" as const]) {
        for (const surface of [palette.bg, palette.bgAlt, palette.surface, palette.raised]) {
          expect(contrastRatio(palette[slot], surface), slot).toBeGreaterThanOrEqual(4.5);
        }
      }
    });
  });

  it("takes hue and chroma of given slots, at the scheme's lightness", () => {
    const [background, foreground, accent] = tmuxdeSeeds("dark");
    const given = parse("oklch(0.3 0.12 180)");
    const palette = paletteFromSeeds(background, foreground, accent, "dark", { cyan: given });
    expect(palette.cyan.h).toBeCloseTo(180, 6);
    expect(palette.cyan.l).toBeGreaterThan(0.6);
  });

  it("follows a quiet accent with quieter slots", () => {
    const [background, foreground] = tmuxdeSeeds("dark");
    const quiet = paletteFromSeeds(background, foreground, parse("oklch(0.75 0.04 250)"), "dark");
    const loud = paletteFromSeeds(background, foreground, parse("oklch(0.75 0.2 250)"), "dark");
    expect(quiet.red.c).toBeLessThan(loud.red.c);
  });

  it("passes every contrast pair under the default role map for any seeds", () => {
    const random = lcg(7);
    const failing: string[] = [];
    for (let round = 0; round < 80; round += 1) {
      const scheme: ThemeScheme = random() < 0.5 ? "dark" : "light";
      const dark = scheme === "dark";
      const background = fitGamut({
        l: dark ? 0.04 + random() * 0.32 : 0.84 + random() * 0.16,
        c: random() * 0.06,
        h: random() * 360,
        alpha: 1,
      });
      const foreground = fitGamut({
        l: dark ? 0.45 + random() * 0.55 : random() * 0.6,
        c: random() * 0.05,
        h: random() * 360,
        alpha: 1,
      });
      const accent = fitGamut({ l: random(), c: random() * 0.3, h: random() * 360, alpha: 1 });
      const palette = paletteFromSeeds(background, foreground, accent, scheme);
      const colors = resolveTokenColors(palette, autoMap(palette, scheme).colors, scheme);
      for (const line of failures(colors)) failing.push(`${formatOklch(background)}: ${line}`);
    }
    expect(failing).toEqual([]);
  });
});

describe("harmonies", () => {
  const counts = {
    complementary: 2,
    analogous: 3,
    triadic: 3,
    splitComplementary: 3,
    tetradic: 4,
    monochrome: 4,
  } as const;
  const offsets = {
    complementary: [0, 180],
    analogous: [0, 330, 30],
    triadic: [0, 120, 240],
    splitComplementary: [0, 150, 210],
    tetradic: [0, 60, 180, 240],
    monochrome: [0, 0, 0, 0],
  } as const;

  describe.each([
    ["dark", parse("oklch(0.1479 0.0027 145.44)")],
    ["light", parse("oklch(0.99 0.0035 140)")],
  ] as const)("on a %s background", (_, background) => {
    it.each(HARMONY_KINDS)("%s gives readable accents at the right hues", (kind) => {
      const colors = harmonies(40, kind, background);
      expect(colors).toHaveLength(counts[kind]);
      colors.forEach((color, index) => {
        expect(inGamut(color), `${kind} ${index}`).toBe(true);
        expect(contrastRatio(color, background), `${kind} ${index}`).toBeGreaterThanOrEqual(4.5);
        expect(color.h, `${kind} ${index}`).toBeCloseTo((40 + offsets[kind][index]!) % 360, 6);
      });
    });
  });

  it("starts at the hue itself with the asked chroma where it fits", () => {
    const [first] = harmonies(250, "triadic", parse("#0a0b0a"), { chroma: 0.1, lightness: 0.75 });
    expect(first).toEqual({ l: 0.75, c: 0.1, h: 250, alpha: 1 });
  });

  it("gives distinct lightness steps for monochrome", () => {
    const colors = harmonies(300, "monochrome", parse("#0a0b0a"));
    const levels = new Set(colors.map((color) => color.l.toFixed(3)));
    expect(levels.size).toBe(4);
  });

  it("honors a higher floor and wraps hues", () => {
    const background = parse("#202020");
    for (const color of harmonies(-30, "splitComplementary", background, { minimum: 7 })) {
      expect(contrastRatio(color, background)).toBeGreaterThanOrEqual(7);
      expect(color.h).toBeGreaterThanOrEqual(0);
      expect(color.h).toBeLessThan(360);
    }
  });
});

/** RGBA pixels from a function of x and y. */
function image(width: number, height: number, paint: (x: number, y: number) => number[]) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a = 255] = paint(x, y);
      pixels.set([r!, g!, b!, a], (y * width + x) * 4);
    }
  }
  return pixels;
}

describe("extractPalette", () => {
  // A dark editor screenshot: page, a light text band, a red and a blue
  // stripe and a few green marks.
  const screenshot = image(256, 256, (x, y) => {
    if (y < 40) return [232, 230, 224];
    if (x < 28) return [220, 64, 64];
    if (x >= 228) return [64, 120, 232];
    if (y > 240 && x > 100 && x < 140) return [90, 200, 110];
    return [16, 20, 26];
  });

  it("guesses background, text, accent and slots", () => {
    const result = extractPalette(screenshot, 256, 256)!;
    expect(result.scheme).toBe("dark");
    expect(result.background.l).toBeGreaterThanOrEqual(0.1);
    expect(result.background.l).toBeLessThanOrEqual(0.26);
    expect(deltaEOk(result.background, parse("rgb(16 20 26)"))).toBeLessThan(0.06);
    expect(contrastRatio(result.foreground, result.background)).toBeGreaterThanOrEqual(9);
    expect(["red", "blue"].map((slot) => result.slots[slot as "red"])).toContain(result.accent);
    expect(Object.keys(result.slots).sort()).toEqual(["blue", "green", "red"]);
    expect(deltaEOk(result.slots.red!, parse("rgb(220 64 64)"))).toBeLessThan(0.03);
    expect(deltaEOk(result.slots.blue!, parse("rgb(64 120 232)"))).toBeLessThan(0.03);
  });

  it("sorts role colors first and weights add up to one", () => {
    const result = extractPalette(screenshot, 256, 256)!;
    expect(result.colors[0]!.role).toBe("background");
    expect(result.colors[1]!.role).toBe("foreground");
    expect(result.colors[2]!.role).toBe("accent");
    expect(result.colors.length).toBeLessThanOrEqual(10);
    const total = result.colors.reduce((sum, color) => sum + color.weight, 0);
    expect(total).toBeCloseTo(1, 6);
    for (const color of result.colors) expect(inGamut(color.color)).toBe(true);
  });

  it("gives the same result every time", () => {
    expect(extractPalette(screenshot, 256, 256)).toEqual(extractPalette(screenshot, 256, 256));
  });

  it("reads a light image as light and honors an asked scheme", () => {
    const paper = image(64, 64, (x) => (x < 52 ? [248, 246, 240] : [40, 40, 44]));
    const light = extractPalette(paper, 64, 64)!;
    expect(light.scheme).toBe("light");
    expect(light.background.l).toBeGreaterThanOrEqual(0.93);
    const forced = extractPalette(paper, 64, 64, 10, { scheme: "dark" })!;
    expect(forced.scheme).toBe("dark");
    expect(forced.background.l).toBeLessThanOrEqual(0.26);
  });

  it("handles a single color and skips transparent pixels", () => {
    const flat = image(32, 32, (x) => (x < 16 ? [30, 30, 30] : [255, 0, 0, 0]));
    const result = extractPalette(flat, 32, 32)!;
    expect(result.colors).toHaveLength(1);
    expect(result.slots).toEqual({});
    expect(inGamut(result.accent)).toBe(true);
  });

  it("refuses bad sizes and empty images", () => {
    const pixels = new Uint8ClampedArray(16);
    expect(extractPalette(pixels, 0, 4)).toBeNull();
    expect(extractPalette(pixels, 2.5, 1)).toBeNull();
    expect(extractPalette(pixels, 4, 4)).toBeNull();
    expect(extractPalette(new Uint8ClampedArray(16), 2, 2)).toBeNull();
    expect(extractPalette([] as unknown as Uint8ClampedArray, 1, 1)).toBeNull();
  });

  it("clusters a noisy 256 by 256 image quickly", () => {
    const random = lcg(3);
    const noise = image(256, 256, () => [random() * 256, random() * 256, random() * 256]);
    const start = performance.now();
    const result = extractPalette(noise, 256, 256, 12);
    const elapsed = performance.now() - start;
    expect(result).not.toBeNull();
    expect(result!.colors.length).toBeGreaterThanOrEqual(8);
    expect(result!.colors.length).toBeLessThanOrEqual(12);
    // About 30 ms on a laptop. The bound is loose for slow CI runners.
    expect(elapsed).toBeLessThan(1000);
  });
});

describe("deriveTwin", () => {
  const palette = paletteFromSeeds(...tmuxdeSeeds("dark"));
  const mapped = autoMap(palette, "dark");

  it("flips tmuxde Dark onto the tmuxde Light neutrals", () => {
    const twin = deriveTwin({ scheme: "dark", palette });
    expect(twin.scheme).toBe("light");
    const far = NEUTRAL_KEYS.flatMap((key) => {
      const distance = deltaEOk(twin.palette[key]!, base("light", NEUTRAL_TOKENS[key]));
      return distance <= 0.015 ? [] : [`${key}: ${distance.toFixed(4)}`];
    });
    expect(far).toEqual([]);
    expect(twin.colors).toBeUndefined();
    expect(twin.terminal).toBeUndefined();
  });

  it("keeps hues and moves accents to the readable side", () => {
    const twin = deriveTwin({ scheme: "dark", palette });
    for (const key of ["accent", ...HUE_SLOTS]) {
      expect(twin.palette[key]!.h, key).toBeCloseTo(palette[key as "accent"].h, 6);
      expect(twin.palette[key]!.l, key).toBeLessThan(0.65);
    }
  });

  it("passes every contrast pair with the roles it carries", () => {
    const twin = deriveTwin({ scheme: "dark", palette, ...mapped });
    expect(twin.unresolved).toEqual([]);
    expect(failures(resolveTokenColors(twin.palette, twin.colors, "light"))).toEqual([]);
  });

  it("swaps default roles for the other scheme's and keeps the rest", () => {
    const twin = deriveTwin({
      scheme: "dark",
      palette,
      colors: { ...mapped.colors, "syntax.number": "$orange" },
      terminal: mapped.terminal,
    });
    expect(twin.colors).toEqual({
      ...autoMap(twin.palette, "light").colors,
      "syntax.number": "$orange",
    });
    expect(twin.terminal).toEqual(autoMap(twin.palette, "light").terminal);
  });

  it("flips raw colors and drops values that are neither", () => {
    const twin = deriveTwin({
      scheme: "dark",
      palette,
      colors: { "surface.hover": "#2a2a2a", "syntax.keyword": "#c792ea", text: "url(x)" },
      terminal: { red: "#ff6b6b", blue: 12 },
    });
    expect(parse(twin.colors!["surface.hover"]!).l).toBeGreaterThan(0.8);
    expect(parse(twin.colors!["syntax.keyword"]!).l).toBeLessThan(0.65);
    expect(Math.abs(parse(twin.colors!["syntax.keyword"]!).h - parse("#c792ea").h)).toBeLessThan(2);
    expect(parse(twin.terminal!.red!).l).toBeLessThan(0.65);
    expect(twin.dropped.sort()).toEqual(["colors.text", "terminal.blue"]);
    expect(twin.colors).not.toHaveProperty("text");
  });

  it("comes back close to the start after two flips", () => {
    const light = deriveTwin({ scheme: "dark", palette });
    const back = deriveTwin({ scheme: "light", palette: light.palette });
    expect(back.scheme).toBe("dark");
    const neutrals = Object.fromEntries(NEUTRAL_KEYS.map((key) => [key, back.palette[key]!]));
    expect(paletteDistance(neutrals, palette)).toBeLessThan(0.015);
    for (const key of HUE_SLOTS) {
      expect(Math.abs(back.palette[key]!.l - palette[key].l), key).toBeLessThan(0.06);
    }
  });

  it("makes a light theme dark", () => {
    const light = paletteFromSeeds(...tmuxdeSeeds("light"));
    const twin = deriveTwin({ scheme: "light", palette: light, ...autoMap(light, "light") });
    expect(twin.scheme).toBe("dark");
    expect(twin.palette.bg!.l).toBeLessThan(0.2);
    expect(twin.unresolved).toEqual([]);
    expect(failures(resolveTokenColors(twin.palette, twin.colors, "dark"))).toEqual([]);
  });
});

describe("paletteDistance", () => {
  it("is the largest step over shared keys", () => {
    const a = { bg: parse("#000"), text: parse("#fff") };
    const b = { bg: parse("#000"), text: parse("#000"), extra: parse("#f00") };
    expect(paletteDistance(a, b)).toBeCloseTo(1, 4);
    expect(paletteDistance(a, {})).toBe(0);
  });
});
