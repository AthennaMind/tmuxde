import { describe, expect, it } from "vitest";
import {
  contrastRatio,
  formatOklch,
  inGamut,
  mixOklch,
  parseColor,
  toHex,
  withLightness,
  type Oklch,
} from "./color";

function parse(text: string): Oklch {
  const color = parseColor(text);
  expect(color, text).not.toBeNull();
  return color!;
}

function hex(text: string, withAlpha = false): string {
  return toHex(parse(text), withAlpha);
}

function expectClose(actual: Oklch, expected: Partial<Oklch>, digits = 4) {
  for (const [key, value] of Object.entries(expected) as [keyof Oklch, number][]) {
    expect(actual[key], key).toBeCloseTo(value, digits);
  }
}

describe("parseColor", () => {
  it("reads hex with 3, 4, 6 and 8 digits", () => {
    expect(hex("#f00")).toBe("#ff0000");
    expect(hex("#F00A", true)).toBe("#ff0000aa");
    expect(hex("#12ab9C")).toBe("#12ab9c");
    expect(hex("#12ab9c80", true)).toBe("#12ab9c80");
    expect(parse("#12ab9c80").alpha).toBeCloseTo(128 / 255, 6);
    expect(parse("#fff").alpha).toBe(1);
  });

  it("matches known OKLCH values for the sRGB primaries", () => {
    expectClose(parse("#ff0000"), { l: 0.62796, c: 0.25768, h: 29.2339 }, 3);
    expectClose(parse("#00ff00"), { l: 0.86644, c: 0.29483, h: 142.4953 }, 3);
    expectClose(parse("#0000ff"), { l: 0.45201, c: 0.31321, h: 264.052 }, 3);
    expectClose(parse("#ffffff"), { l: 1, c: 0, h: 0 }, 5);
    expectClose(parse("#000000"), { l: 0, c: 0, h: 0 }, 5);
  });

  it("reads rgb() and rgba() in comma and space syntax", () => {
    expect(hex("rgb(255, 0, 0)")).toBe("#ff0000");
    expect(hex("rgb(255 0 0)")).toBe("#ff0000");
    expect(hex("rgba(255 0 0)")).toBe("#ff0000");
    expect(hex("rgb(100%, 20%, 0%)")).toBe("#ff3300");
    expect(hex("rgba(255, 0, 0, 0.5)", true)).toBe("#ff000080");
    expect(hex("rgb(255, 0, 0, 50%)", true)).toBe("#ff000080");
    expect(hex("rgb(255 0 0 / 0.25)", true)).toBe("#ff000040");
    expect(hex("rgb(255 0 0/25%)", true)).toBe("#ff000040");
    expect(hex("rgb(  12   34 56  )")).toBe("#0c2238");
  });

  it("clamps rgb channels and alpha like CSS", () => {
    expect(hex("rgb(300 -20 0)")).toBe("#ff0000");
    expect(parse("rgb(0 0 0 / 2)").alpha).toBe(1);
    expect(parse("rgb(0 0 0 / -1)").alpha).toBe(0);
  });

  it("reads hsl() and hsla() with numbers, percents and angles", () => {
    expect(hex("hsl(0, 100%, 50%)")).toBe("#ff0000");
    expect(hex("hsl(120 100% 20%)")).toBe("#006600");
    expect(hex("hsl(240deg 100% 50%)")).toBe("#0000ff");
    expect(hex("hsl(0.5turn 100% 50%)")).toBe("#00ffff");
    expect(hex("hsl(200grad 100% 50%)")).toBe("#00ffff");
    expect(hex("hsl(3.14159265rad 100% 50%)")).toBe("#00ffff");
    expect(hex("hsl(-120 100 50)")).toBe("#0000ff");
    expect(hex("hsla(0, 0%, 100%, 0.5)", true)).toBe("#ffffff80");
    expect(hex("hsla(0 0% 0% / 10%)", true)).toBe("#0000001a");
  });

  it("reads oklch() with numbers, percents and angles", () => {
    expect(parse("oklch(0.8627 0.1721 132.3)")).toEqual({
      l: 0.8627,
      c: 0.1721,
      h: 132.3,
      alpha: 1,
    });
    expectClose(parse("oklch(50% 50% 120)"), { l: 0.5, c: 0.2, h: 120, alpha: 1 });
    expectClose(parse("oklch(0.5 0.1 0.5turn / 40%)"), { h: 180, alpha: 0.4 });
    expectClose(parse("oklch(0.5 0.1 -30deg)"), { h: 330 });
    expectClose(parse("oklch(0.5 0.1 720)"), { h: 0 });
    expectClose(parse("oklch(0.5, 0.1, 120, 0.5)"), { l: 0.5, c: 0.1, h: 120, alpha: 0.5 });
    expectClose(parse("oklch(0.5 0.1 none)"), { h: 0 });
  });

  it("clamps oklch lightness and chroma", () => {
    expectClose(parse("oklch(1.5 -0.2 10)"), { l: 1, c: 0 });
    expectClose(parse("oklch(-10% 0.1 10)"), { l: 0 });
  });

  it("reads oklab() with numbers and percents", () => {
    // Hue of these rounded a and b inputs, not of exact sRGB red (29.2339).
    expectClose(parse("oklab(0.62796 0.22486 0.12585)"), { l: 0.62796, c: 0.25768, h: 29.2349 }, 3);
    expect(hex("oklab(0.62796 0.22486 0.12585)")).toBe("#ff0000");
    expectClose(parse("oklab(50% 40% 0)"), { l: 0.5, c: 0.16, h: 0 });
    expectClose(parse("oklab(0.5 0 -0.1 / 0.5)"), { c: 0.1, h: 270, alpha: 0.5 });
    expectClose(parse("oklab(0.5 0 0)"), { c: 0, h: 0 });
  });

  it("reads transparent and is case insensitive", () => {
    expect(parse("transparent")).toEqual({ l: 0, c: 0, h: 0, alpha: 0 });
    expect(parse("TRANSPARENT").alpha).toBe(0);
    expect(hex("RGB(255 0 0)")).toBe("#ff0000");
    expect(hex("OkLch(0.62796 0.25768 29.2339)")).toBe("#ff0000");
    expect(hex("  #ff0000\n")).toBe("#ff0000");
  });

  it("rejects named colors and keywords", () => {
    const keywords = ["red", "white", "black", "rebeccapurple", "currentcolor", "inherit", "none"];
    for (const text of keywords) expect(parseColor(text), text).toBeNull();
  });

  it("rejects malformed values", () => {
    const bad = [
      "",
      "#",
      "#ff",
      "#fffff",
      "#fffffff",
      "#fffffffff",
      "#ggg",
      "# fff",
      "rgb()",
      "rgb(255 0)",
      "rgb(255 0 0 0)",
      "rgb(255, 0 0)",
      "rgb(255 0 0, 0.5)",
      "rgb(255, 0, 0 / 0.5)",
      "rgb(255, 0, 0,)",
      "rgb(255,, 0, 0)",
      "rgb(255 0 0 /)",
      "rgb(255 0 0 / 0.5 / 1)",
      "rgb(255 0 0 / 0.5 1)",
      "rgb(1deg 0 0)",
      "rgb(255 0 0 / 1deg)",
      "rgb(1e999 0 0)",
      "rgb(NaN 0 0)",
      "rgb(Infinity 0 0)",
      "rgb(0x10 0 0)",
      "rgb(255 0 0",
      "rgb 255 0 0)",
      "hsl(120 50% 50% / 1turn)",
      "oklch(0.5 0.1 10%)",
      "oklch(0.5 0.1)",
      "oklab(0.5 0.1 1deg)",
      "lab(50 20 30)",
      "lch(50 20 30)",
      "hwb(120 0% 0%)",
      "color(srgb 1 0 0)",
      "device-cmyk(0 1 1 0)",
    ];
    for (const text of bad) expect(parseColor(text), text).toBeNull();
  });

  it("rejects injection attempts", () => {
    const hostile = [
      "url(https://example.com/x.png)",
      "URL(x)",
      "var(--brand)",
      "calc(1px)",
      "color-mix(in oklab, red, blue)",
      "expression(alert(1))",
      "rgb(calc(255) 0 0)",
      "rgb(var(--x) 0 0)",
      "rgb(0 0 0 / calc(1))",
      "rgb(0 0 0) url(x)",
      "rgb(0 0 0);background:url(x)",
      "rgb(0 0 0)}body{color:red",
      "rgb(0 0 0) !important",
      "rgb(0 0 0)/*x*/",
      "/**/rgb(0 0 0)",
      "#fff;",
      "#fff}",
      "#fff url(x)",
      "#fff</style><script>alert(1)</script>",
      "\\72 gb(0 0 0)",
      "rgb\\28 0 0 0)",
      "r\\gb(0 0 0)",
      'rgb(0 0 0)"',
      "rgb(0 0 0)\n}",
      "oklch(0.5 0.1 120) oklch(0.5 0.1 120)",
      "javascript:alert(1)",
      "<svg onload=alert(1)>",
    ];
    for (const text of hostile) expect(parseColor(text), text).toBeNull();
  });

  it("rejects strings over 128 chars, padding included", () => {
    expect(parseColor("#" + "f".repeat(200))).toBeNull();
    expect(parseColor(`rgb(${"0".repeat(130)} 0 0)`)).toBeNull();
    const padded = "#ff0000".padEnd(129, " ");
    expect(padded.length).toBe(129);
    expect(parseColor(padded)).toBeNull();
    expect(parseColor("#ff0000".padEnd(128, " "))).not.toBeNull();
  });

  it("rejects values that are not strings", () => {
    for (const value of [undefined, null, 0, 255, true, {}, [], ["#fff"]]) {
      expect(parseColor(value)).toBeNull();
    }
  });
});

describe("formatOklch", () => {
  it("writes token values back unchanged", () => {
    for (const text of [
      "oklch(0.8627 0.1721 132.3)",
      "oklch(0.1479 0.0027 145.44)",
      "oklch(0.26 0 0)",
      "oklch(1 0 0)",
      "oklch(0.5 0.14 132)",
      "oklch(0 0 0 / 0.4)",
    ]) {
      expect(formatOklch(parse(text))).toBe(text);
    }
  });

  it("rounds and normalizes", () => {
    expect(formatOklch(parse("#ff0000"))).toBe("oklch(0.62796 0.25768 29.23)");
    expect(formatOklch(parse("#808080"))).toBe("oklch(0.59987 0 0)");
    expect(formatOklch(parse("transparent"))).toBe("oklch(0 0 0 / 0)");
    expect(formatOklch({ l: 2, c: -1, h: 400, alpha: 3 })).toBe("oklch(1 0 0)");
    expect(formatOklch({ l: 0.5, c: 0.1, h: -90, alpha: 0.12345 })).toBe(
      "oklch(0.5 0.1 270 / 0.123)",
    );
    expect(formatOklch({ l: 0.5, c: 0.1, h: 359.999, alpha: 1 })).toBe("oklch(0.5 0.1 0)");
    expect(formatOklch({ l: Number.NaN, c: Infinity, h: Number.NaN, alpha: Number.NaN })).toBe(
      "oklch(0 0 0 / 0)",
    );
  });

  it("only ever writes the oklch grammar", () => {
    const grammar = /^oklch\(\d+(\.\d+)? \d+(\.\d+)? \d+(\.\d+)?( \/ \d+(\.\d+)?)?\)$/;
    for (const text of ["#123", "rgb(1 2 3 / 0.5)", "hsl(300 20% 80%)", "oklab(0.3 -0.1 0.2)"]) {
      expect(formatOklch(parse(text))).toMatch(grammar);
    }
  });

  it("survives a round trip through hex", () => {
    // A full cube check passed once with five decimals. This grid keeps the
    // suite fast and still hits the gamut edges, where rounding shows first.
    const steps = Array.from({ length: 52 }, (_, index) => index * 5);
    const failures: string[] = [];
    for (const r of steps) {
      for (const g of steps) {
        for (const b of steps) {
          const source = `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
          const color = parseColor(source);
          const text = color && formatOklch(color);
          const back = text ? parseColor(text) : null;
          if (!color || !back || toHex(color) !== source || toHex(back) !== source) {
            failures.push(`${source} ${text}`);
          }
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it("keeps every gray level and alpha byte through a round trip", () => {
    for (let value = 0; value < 256; value++) {
      const byte = value.toString(16).padStart(2, "0");
      const gray = `#${byte}${byte}${byte}${byte}`;
      expect(toHex(parse(formatOklch(parse(gray))), true), gray).toBe(gray);
    }
  });
});

describe("toHex", () => {
  it("clips colors outside sRGB to valid hex", () => {
    const wide = parse("oklch(0.7 0.4 30)");
    expect(inGamut(wide)).toBe(false);
    expect(toHex(wide)).toMatch(/^#[0-9a-f]{6}$/);
    expect(toHex(parse("oklch(1 0.4 140)"))).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("drops alpha unless asked", () => {
    const color = parse("rgb(1 2 3 / 0.5)");
    expect(toHex(color)).toBe("#010203");
    expect(toHex(color, true)).toBe("#01020380");
  });

  it("caps a huge chroma so hex, CSS and contrast agree", () => {
    for (const text of ["oklch(0.7 1e104 30)", "oklab(0.7 1e104 1e104)", "oklch(0.7 900% 30)"]) {
      const color = parse(text);
      expect(color.c, text).toBeLessThanOrEqual(0.5);
      expect(formatOklch(color), text).not.toMatch(/e\+/);
      // A saturated red or orange, as the browser paints it, not black.
      expect(toHex(color), text).not.toBe("#000000");
      expect(contrastRatio(color, parse("#000000")), text).toBeGreaterThan(3);
    }
    expect(toHex(parse("oklch(0.7 1e104 30)"))).toBe(toHex(parse("oklch(0.7 0.5 30)")));
  });

  it("never prints NaN", () => {
    expect(toHex({ l: Number.NaN, c: Number.NaN, h: Number.NaN, alpha: Number.NaN }, true)).toBe(
      "#00000000",
    );
  });
});

describe("inGamut", () => {
  it("accepts sRGB colors and rejects wide ones", () => {
    for (const text of ["#ff0000", "#00ff00", "#0000ff", "#ffffff", "#000000"]) {
      expect(inGamut(parse(text)), text).toBe(true);
    }
    expect(inGamut(parse("oklch(0.9 0.3 140)"))).toBe(false);
  });
});

describe("contrastRatio", () => {
  it("follows WCAG", () => {
    expect(contrastRatio(parse("#000"), parse("#fff"))).toBeCloseTo(21, 5);
    expect(contrastRatio(parse("#fff"), parse("#000"))).toBeCloseTo(21, 5);
    expect(contrastRatio(parse("#777"), parse("#777"))).toBeCloseTo(1, 6);
    expect(contrastRatio(parse("#767676"), parse("#fff"))).toBeCloseTo(4.54, 2);
    expect(contrastRatio(parse("#0000ff"), parse("#fff"))).toBeCloseTo(8.59, 2);
  });

  it("ignores alpha", () => {
    expect(contrastRatio(parse("#00000000"), parse("#fff"))).toBeCloseTo(21, 5);
  });
});

describe("mixOklch", () => {
  const a = parse("oklch(0.2 0.1 40)");
  const b = parse("oklch(0.8 0.2 100 / 0.5)");

  it("returns each end at 0 and 1", () => {
    expectClose(mixOklch(a, b, 0), a, 6);
    expectClose(mixOklch(a, b, 1), b, 6);
    expectClose(mixOklch(a, b, -1), a, 6);
    expectClose(mixOklch(a, b, 2), b, 6);
  });

  it("interpolates like color-mix in oklch", () => {
    const opaque = parse("oklch(0.8 0.2 100)");
    expectClose(mixOklch(a, opaque, 0.5), { l: 0.5, c: 0.15, h: 70, alpha: 1 });
  });

  it("takes the shorter hue arc", () => {
    expectClose(mixOklch(parse("oklch(0.5 0.1 350)"), parse("oklch(0.5 0.1 10)"), 0.5), { h: 0 });
    expectClose(mixOklch(parse("oklch(0.5 0.1 10)"), parse("oklch(0.5 0.1 350)"), 0.25), { h: 5 });
  });

  it("gives a gray the other color's hue", () => {
    expectClose(mixOklch(parse("oklch(0.4 0 0)"), parse("oklch(0.8 0.1 200)"), 0.5), {
      l: 0.6,
      c: 0.05,
      h: 200,
    });
    expectClose(mixOklch(parse("oklch(0.8 0.1 200)"), parse("#000"), 0.5), { h: 200 });
  });

  it("premultiplies alpha", () => {
    const mixed = mixOklch(parse("oklch(1 0.2 30 / 0)"), parse("oklch(0.2 0 0)"), 0.5);
    expectClose(mixed, { l: 0.2, c: 0, alpha: 0.5 });
  });
});

describe("withLightness", () => {
  it("replaces lightness only and clamps it", () => {
    const color = parse("oklch(0.5 0.1 120 / 0.5)");
    expect(withLightness(color, 0.7)).toEqual({ l: 0.7, c: 0.1, h: 120, alpha: 0.5 });
    expect(withLightness(color, 1.4).l).toBe(1);
    expect(withLightness(color, -0.2).l).toBe(0);
    expect(color.l).toBe(0.5);
  });
});
