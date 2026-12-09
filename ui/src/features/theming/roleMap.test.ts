import { describe, expect, it } from "vitest";
import {
  THEME_PALETTE_KEY_PATTERN,
  THEME_TERMINAL_KEYS,
  type ThemeEntry,
  type ThemeScheme,
} from "@/protocol";
import {
  blendOver,
  contrastRatio,
  deltaEOk,
  formatOklch,
  parseColor,
  type Oklch,
} from "@/shared/color";
import { BASE_TOKENS } from "./baseTokens";
import { compileScheme, createThemeLibrary, type CompiledScheme } from "./compileTheme";
import { THEME_PALETTE_KEYS, parseColorReference } from "./palette";
import { formatPalette, paletteFromSeeds } from "./paletteTools";
import {
  DEFAULT_ROLE_MAPS,
  HUE_SLOTS,
  NEUTRAL_KEYS,
  autoMap,
  formatPaletteRef,
  paletteScheme,
  resolvePaletteRef,
  resolveRoleValue,
  resolveTokenColors,
  type Palette,
} from "./roleMap";
import { CONTRAST_PAIRS, THEME_TOKENS } from "./tokenRegistry";

function parse(text: string): Oklch {
  const color = parseColor(text);
  expect(color, text).not.toBeNull();
  return color!;
}

const COLOR_KEYS = THEME_TOKENS.filter((token) => token.kind === "color").map((token) => token.key);

describe("palette keys", () => {
  it("are neutrals, the accent and the hue slots, each matching the key pattern", () => {
    expect([...THEME_PALETTE_KEYS]).toEqual([...NEUTRAL_KEYS, "accent", ...HUE_SLOTS]);
    for (const key of THEME_PALETTE_KEYS)
      expect(THEME_PALETTE_KEY_PATTERN.test(key), key).toBe(true);
  });
});

describe("palette references", () => {
  it("read $key and $key/NN", () => {
    expect(parseColorReference("$bg")).toEqual({ key: "bg" });
    expect(parseColorReference("$bgAlt/50")).toEqual({ key: "bgAlt", alpha: 50 });
    expect(parseColorReference("$a/0")).toEqual({ key: "a", alpha: 0 });
    expect(parseColorReference("$a/100")).toEqual({ key: "a", alpha: 100 });
    expect(parseColorReference(`$a${"b".repeat(31)}`)).toEqual({ key: `a${"b".repeat(31)}` });
    expect(parseColorReference(" $bg/40 ")).toEqual({ key: "bg", alpha: 40 });
  });

  it("refuse anything else", () => {
    const bad = [
      "bg",
      "$",
      "$Bg",
      "$1a",
      "$bg/101",
      "$bg/5.5",
      "$bg/",
      "$bg/-1",
      "$bg/1000",
      "$ bg",
      "$bg /40",
      "$bg/50%",
      "$b-g",
      "$__proto__",
      `$a${"b".repeat(32)}`,
      "#fff",
    ];
    for (const text of bad) expect(parseColorReference(text), text).toBeNull();
    for (const value of [undefined, null, 1, {}, ["$bg"]])
      expect(parseColorReference(value)).toBeNull();
  });

  it("write back in short form", () => {
    expect(formatPaletteRef({ key: "bg" })).toBe("$bg");
    expect(formatPaletteRef({ key: "bg", alpha: 100 })).toBe("$bg");
    expect(formatPaletteRef({ key: "bg", alpha: 40 })).toBe("$bg/40");
    expect(formatPaletteRef({ key: "bg", alpha: 40.4 })).toBe("$bg/40");
    expect(formatPaletteRef({ key: "bg", alpha: -5 })).toBe("$bg/0");
    expect(formatPaletteRef({ key: "bg", alpha: Number.NaN })).toBe("$bg/0");
    for (const text of ["$bg", "$line/62", "$a/0"]) {
      expect(formatPaletteRef(parseColorReference(text)!)).toBe(text);
    }
  });

  it("resolve against the palette, scaling alpha", () => {
    const palette: Palette = { line: parse("#40404080"), bg: parse("#000") };
    expect(resolvePaletteRef(palette, { key: "bg" })).toBe(palette.bg);
    expect(resolvePaletteRef(palette, { key: "line", alpha: 50 })!.alpha).toBeCloseTo(0.25, 2);
    expect(resolvePaletteRef(palette, { key: "missing" })).toBeNull();
    expect(resolvePaletteRef(palette, { key: "toString" })).toBeNull();
  });

  it("resolve role values: references or raw colors", () => {
    const palette: Palette = { accent: parse("#a6e96b") };
    expect(resolveRoleValue(palette, "$accent")).toBe(palette.accent);
    expect(formatOklch(resolveRoleValue(palette, "#ff0000")!)).toBe(formatOklch(parse("#ff0000")));
    expect(resolveRoleValue(palette, "$missing")).toBeNull();
    expect(resolveRoleValue(palette, "var(--brand)")).toBeNull();
  });
});

describe("DEFAULT_ROLE_MAPS", () => {
  describe.each(["dark", "light"] as const)("%s", (scheme) => {
    const map = DEFAULT_ROLE_MAPS[scheme];

    it("maps every color token and nothing else", () => {
      expect(Object.keys(map.colors).sort()).toEqual([...COLOR_KEYS].sort());
    });

    it("maps every terminal key", () => {
      expect(Object.keys(map.terminal).sort()).toEqual([...THEME_TERMINAL_KEYS].sort());
    });

    it("points only at standard palette keys", () => {
      const keys = new Set<string>(THEME_PALETTE_KEYS);
      for (const ref of [...Object.values(map.colors), ...Object.values(map.terminal)]) {
        expect(keys.has(ref.key), ref.key).toBe(true);
      }
    });

    it("keeps contrast pairs opaque, since contrast math ignores alpha", () => {
      const inPairs = new Set(CONTRAST_PAIRS.flatMap((pair) => [pair.foreground, pair.background]));
      for (const [token, ref] of Object.entries(map.colors)) {
        if (inPairs.has(token)) expect(ref.alpha, token).toBeUndefined();
      }
    });
  });
});

describe("autoMap", () => {
  const full = paletteFromSeeds(
    BASE_TOKENS.dark["surface.base"]!.color!,
    BASE_TOKENS.dark.text!.color!,
    BASE_TOKENS.dark["brand.fill"]!.color!,
    "dark",
  );

  it("writes every role as a reference into a full palette", () => {
    const mapped = autoMap(full, "dark");
    expect(Object.keys(mapped.colors).sort()).toEqual([...COLOR_KEYS].sort());
    expect(Object.keys(mapped.terminal).sort()).toEqual([...THEME_TERMINAL_KEYS].sort());
    for (const value of [...Object.values(mapped.colors), ...Object.values(mapped.terminal)]) {
      expect(parseColorReference(value), value).not.toBeNull();
    }
    expect(mapped.colors["line.subtle"]).toBe("$line/62");
    expect(mapped.colors["surface.panel"]).toBe("$surface");
  });

  it("falls back to the nearest key a palette has", () => {
    const { textFaint: _faint, orange: _orange, line: _line, ...partial } = full;
    const mapped = autoMap(partial, "dark");
    expect(mapped.colors["text.faint"]).toBe("$textMuted");
    expect(mapped.colors["line.subtle"]).toBe("$lineStrong/62");
    expect(mapped.terminal.black).toBe("$lineStrong");
    const small = autoMap({ bg: full.bg, text: full.text, accent: full.accent }, "dark");
    expect(small.colors["signal.failed"]).toBe("$accent");
    expect(small.colors["surface.panel"]).toBe("$bg");
    expect(small.colors["text.muted"]).toBe("$text");
  });

  it("leaves out roles nothing can fill", () => {
    expect(autoMap({}, "dark")).toEqual({ colors: {}, terminal: {} });
    const mapped = autoMap({ accent: full.accent }, "dark");
    expect(mapped.colors).not.toHaveProperty("surface.base");
    expect(mapped.colors.brand).toBe("$accent");
  });

  it("reads the scheme from the background when not given", () => {
    expect(paletteScheme({ bg: parse("#0a0b0a") })).toBe("dark");
    expect(paletteScheme({ bg: parse("#fbfcfa") })).toBe("light");
    expect(paletteScheme({})).toBe("dark");
    expect(autoMap({ bg: parse("#fbfcfa"), line: parse("#ddd") }).colors["brand.subtle"]).toBe(
      "$bg",
    );
  });
});

describe("resolveTokenColors", () => {
  const palette: Palette = { accent: parse("#5ec8ff"), bg: parse("#0b1220") };

  it("follows tokens.css aliases to a token with a role", () => {
    const colors = resolveTokenColors(palette, { brand: "$accent" }, "dark");
    expect(colors["focus.ring"]).toBe(palette.accent);
    expect(colors["syntax.prompt"]).toBe(palette.accent);
    expect(colors["selection.background"]).toBe(palette.accent);
  });

  it("uses base colors for tokens without a usable role", () => {
    const colors = resolveTokenColors(palette, { text: "$missing", line: "nope" }, "dark");
    expect(colors.text).toEqual(BASE_TOKENS.dark.text!.color);
    expect(colors.line).toEqual(BASE_TOKENS.dark.line!.color);
    expect(Object.keys(colors).sort()).toEqual([...COLOR_KEYS].sort());
  });
});

/**
 * The palette written into a theme, references replaced by their colors.
 * Compile resolves references itself once the schema change lands; until
 * then the test resolves them here, so it checks the colors compile makes.
 */
function compileAuto(scheme: ThemeScheme): CompiledScheme {
  const tokens = BASE_TOKENS[scheme];
  const palette = paletteFromSeeds(
    tokens["surface.base"]!.color!,
    tokens.text!.color!,
    tokens["brand.fill"]!.color!,
    scheme,
  );
  const mapped = autoMap(palette, scheme);
  const concrete = (record: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(record).map(([key, value]) => [
        key,
        formatOklch(resolveRoleValue(palette, value)!),
      ]),
    );
  const entry: ThemeEntry = {
    id: "autoMapped",
    name: "Auto mapped",
    scheme,
    colors: concrete(mapped.colors),
    terminal: concrete(mapped.terminal),
  };
  return compileScheme(createThemeLibrary([entry]), entry.id, scheme);
}

/** Largest step a token may take from tmuxde Dark, and the mean over every token. */
const DARK_MAX = 0.05;
const DARK_MEAN = 0.01;

describe.each(["dark", "light"] as const)("autoMap of the tmuxde %s seeds, compiled", (scheme) => {
  const compiled = compileAuto(scheme);

  it("compiles without issues", () => {
    expect(compiled.themeId).toBe("autoMapped");
    expect(compiled.issues).toEqual([]);
  });

  it("passes every contrast pair", () => {
    const failing = CONTRAST_PAIRS.flatMap(({ foreground, background, minimum }) => {
      const ratio = contrastRatio(compiled.colors[foreground]!, compiled.colors[background]!);
      return ratio >= minimum ? [] : [`${foreground} on ${background}: ${ratio.toFixed(2)}`];
    });
    expect(failing).toEqual([]);
  });

  it("keeps the subtle line translucent and nothing else", () => {
    const translucent = COLOR_KEYS.filter((key) => compiled.colors[key]!.alpha < 1);
    expect(translucent).toEqual(["line.subtle"]);
  });
});

describe("autoMap of the tmuxde dark seeds against tmuxde Dark", () => {
  const compiled = compileAuto("dark");
  const page = compiled.colors["surface.base"]!;
  // A translucent token is compared as painted on the page.
  const distances = COLOR_KEYS.map((key) => {
    const color = compiled.colors[key]!;
    const painted = color.alpha < 1 ? blendOver(color, page) : color;
    return [key, deltaEOk(painted, BASE_TOKENS.dark[key]!.color!)] as const;
  });

  it("keeps every token within a small step", () => {
    const far = distances.filter(([, distance]) => distance > DARK_MAX);
    expect(far.map(([key, distance]) => `${key} ${distance.toFixed(4)}`)).toEqual([]);
  });

  it("stays very close on average", () => {
    const mean = distances.reduce((sum, [, distance]) => sum + distance, 0) / distances.length;
    expect(mean).toBeLessThan(DARK_MEAN);
  });

  it("paints surfaces, text, brand, signals and syntax as tmuxde does", () => {
    const exact = [
      "surface.base",
      "surface.raised",
      "surface.panel",
      "surface.sunken",
      "line",
      "line.strong",
      "text",
      "text.muted",
      "text.faint",
      "brand",
      "signal.done",
      "signal.failed",
      "signal.agent",
      "syntax.keyword",
      "syntax.comment",
      "graph.lane3",
    ];
    for (const key of exact) {
      const distance = distances.find(([name]) => name === key)![1];
      expect(distance, key).toBeLessThan(0.011);
    }
  });

  it("keeps the terminal near the tmuxde Dark palette for shared roles", () => {
    const base = compileScheme(createThemeLibrary(), "tmuxdeDark", "dark").terminal;
    for (const key of ["foreground", "background", "cursor", "red", "green", "cyan"] as const) {
      expect(deltaEOk(parse(compiled.terminal[key]), parse(base[key])), key).toBeLessThan(0.011);
    }
  });
});

describe("autoMap references compiled as they are", () => {
  it.each(["dark", "light"] as const)("give the %s colors the test resolves itself", (scheme) => {
    const tokens = BASE_TOKENS[scheme];
    const palette = paletteFromSeeds(
      tokens["surface.base"]!.color!,
      tokens.text!.color!,
      tokens["brand.fill"]!.color!,
      scheme,
    );
    const entry: ThemeEntry = {
      id: "autoReferenced",
      name: "Auto referenced",
      scheme,
      palette: formatPalette(palette, "oklch"),
      ...autoMap(palette, scheme),
    };
    const compiled = compileScheme(createThemeLibrary([entry]), entry.id, scheme);
    const resolved = compileAuto(scheme);
    expect(compiled.issues).toEqual([]);
    for (const key of COLOR_KEYS) {
      expect(deltaEOk(compiled.colors[key]!, resolved.colors[key]!), key).toBeLessThan(0.001);
      expect(compiled.colors[key]!.alpha, key).toBeCloseTo(resolved.colors[key]!.alpha, 2);
    }
    expect({ ...compiled.terminal, name: "" }).toEqual({ ...resolved.terminal, name: "" });
  });
});
