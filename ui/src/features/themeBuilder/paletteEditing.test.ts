import { describe, expect, it } from "vitest";
import { THEME_PALETTE_MAX, type ThemeEntry } from "@/protocol";
import { maxChroma, parseColor, toHex } from "@/shared/color";
import {
  applyPaletteKeyEdit,
  childNames,
  childPaletteUses,
  childUsesOf,
  colorTextLike,
  deleteUsersText,
  followPaletteKeyEdits,
  followersText,
  harmonySlots,
  normalizeColorText,
  mapThemeColors,
  moveChannel,
  newPaletteKey,
  orderedPaletteKeys,
  paletteKeyProblem,
  paletteUses,
  removalEdit,
  removePaletteKey,
  renameClashText,
  renameClashes,
  renameClashesOf,
  renamePaletteKey,
} from "./paletteEditing";

const theme: ThemeEntry = {
  id: "sea",
  name: "Sea",
  scheme: "dark",
  palette: { bg: "#101418", wave: "#3a7bd5", accent: "#e0a030", wavelet: "#2050a0" },
  seeds: { background: "$bg", accent: "$wave" },
  colors: { brand: "$wave", "line.subtle": "$wave/40", text: "#eeeeee", "focus.ring": "$wavelet" },
  terminal: { blue: "$wave/80", red: "#cc0000" },
  monaco: {
    colors: { "editor.background": "$wave" },
    rules: [
      { token: "comment", foreground: "$wave/50" },
      { token: "string", foreground: "#00ff00", background: "$bg" },
    ],
  },
  shadows: {
    float: [{ x: 0, y: 8, blur: 24, spread: -8, color: "$wave/30" }],
    ambient: [{ x: 0, y: 1, blur: 2, spread: 0, color: "#00000033" }],
  },
};

describe("palette references", () => {
  it("finds every use of a key and nothing else", () => {
    expect(paletteUses(theme, "wave").sort()).toEqual(
      [
        "colors.brand",
        "colors.line.subtle",
        "monaco.colors.editor.background",
        "monaco.rules[0].foreground",
        "seeds.accent",
        "shadows.float[0].color",
        "terminal.blue",
      ].sort(),
    );
    // `$wavelet` is another key, not a use of `$wave`.
    expect(paletteUses(theme, "wavelet")).toEqual(["colors.focus.ring"]);
    expect(paletteUses(theme, "missing")).toEqual([]);
  });

  it("renames a key in place and rewrites every reference with its alpha", () => {
    const next = renamePaletteKey(theme, "wave", "ocean");
    expect(Object.keys(next.palette!)).toEqual(["bg", "ocean", "accent", "wavelet"]);
    expect(next.palette!.ocean).toBe("#3a7bd5");
    expect(next.seeds).toEqual({ background: "$bg", accent: "$ocean" });
    expect(next.colors).toEqual({
      brand: "$ocean",
      "line.subtle": "$ocean/40",
      text: "#eeeeee",
      "focus.ring": "$wavelet",
    });
    expect(next.terminal).toEqual({ blue: "$ocean/80", red: "#cc0000" });
    expect(next.monaco?.colors).toEqual({ "editor.background": "$ocean" });
    expect(next.monaco?.rules?.[0]?.foreground).toBe("$ocean/50");
    expect(next.monaco?.rules?.[1]).toEqual(theme.monaco!.rules![1]);
    expect(next.shadows?.float?.[0]?.color).toBe("$ocean/30");
    expect(next.shadows?.ambient).toBe(theme.shadows!.ambient);
    expect(paletteUses(next, "wave")).toEqual([]);
    // The source stays as it was.
    expect(theme.colors!.brand).toBe("$wave");
  });

  it("leaves the theme alone for a key it does not own or a taken name", () => {
    expect(renamePaletteKey(theme, "missing", "other")).toBe(theme);
    expect(renamePaletteKey(theme, "wave", "bg")).toBe(theme);
    expect(renamePaletteKey(theme, "wave", "wave")).toBe(theme);
  });

  it("deletes a key and points its uses at another key", () => {
    const next = removePaletteKey(theme, "wave", { kind: "remap", key: "accent" });
    expect(next.palette).not.toHaveProperty("wave");
    expect(next.colors!["line.subtle"]).toBe("$accent/40");
    expect(next.terminal!.blue).toBe("$accent/80");
    expect(paletteUses(next, "wave")).toEqual([]);
  });

  it("deletes a key and writes the colors its uses showed", () => {
    const wave = parseColor("#3a7bd5")!;
    const next = removePaletteKey(theme, "wave", { kind: "inline", color: wave });
    expect(next.colors!.brand).toBe("#3a7bd5");
    expect(next.colors!["line.subtle"]).toBe(toHex({ ...wave, alpha: 0.4 }, true));
    expect(next.shadows!.float![0]!.color).toBe(toHex({ ...wave, alpha: 0.3 }, true));
  });

  it("can keep the uses, which then show the inherited value", () => {
    const next = removePaletteKey(theme, "wave");
    expect(next.palette).not.toHaveProperty("wave");
    expect(next.colors!.brand).toBe("$wave");
  });

  it("returns the same theme when no color changes", () => {
    expect(mapThemeColors(theme, (value) => value)).toBe(theme);
  });
});

describe("palette keys", () => {
  it("orders standard keys first, then the theme's own order", () => {
    expect(orderedPaletteKeys({ wave: 1, text: 1, bg: 1, accent: 1, zed: 1 })).toEqual([
      "bg",
      "text",
      "accent",
      "wave",
      "zed",
    ]);
  });

  it("checks new keys", () => {
    expect(paletteKeyProblem("", {})).toMatch(/Type a name/);
    expect(paletteKeyProblem("Bad", {})).toMatch(/small letter/);
    expect(paletteKeyProblem("wave", { wave: "#000" })).toMatch(/already/);
    expect(paletteKeyProblem("wave", { wave: "#000" }, "wave")).toBeNull();
    const full = Object.fromEntries(
      Array.from({ length: THEME_PALETTE_MAX }, (_, index) => [`c${index}`, "#000"]),
    );
    expect(paletteKeyProblem("more", full)).toMatch(/at most 32/);
    expect(newPaletteKey({ color1: "#000", color2: "#000" })).toBe("color3");
  });

  it("writes colors in the form the value had", () => {
    const color = parseColor("#3a7bd5")!;
    expect(colorTextLike(color, "#000000")).toBe("#3a7bd5");
    expect(colorTextLike(color, undefined)).toBe("#3a7bd5");
    expect(colorTextLike(color, "oklch(0.5 0.1 200)")).toMatch(/^oklch\(/);
    expect(colorTextLike({ ...color, alpha: 0.5 }, "")).toBe("#3a7bd580");
  });
});

describe("slider intent", () => {
  it("keeps the asked chroma, so it comes back when lightness returns", () => {
    const start = { l: 0.6, c: 0.2, h: 250, alpha: 1 };
    const bright = moveChannel(start, "l", 0.97);
    // sRGB holds little chroma that light, so the color loses it.
    expect(bright.color.c).toBeLessThanOrEqual(maxChroma(0.97, 250) + 1e-6);
    expect(bright.color.c).toBeLessThan(0.2);
    expect(bright.intent.c).toBe(0.2);
    const back = moveChannel(bright.intent, "l", 0.6);
    expect(back.color.c).toBeCloseTo(Math.min(0.2, maxChroma(0.6, 250)), 3);
  });

  it("clamps values into the slider range and wraps hue", () => {
    const start = { l: 0.6, c: 0.1, h: 250, alpha: 1 };
    expect(moveChannel(start, "alpha", 2).intent.alpha).toBe(1);
    expect(moveChannel(start, "h", 370).color.h).toBeCloseTo(10, 6);
    expect(moveChannel(start, "c", -1).color.c).toBe(0);
  });
});

describe("child themes", () => {
  it("counts saved themes based on this one that use its key", () => {
    const base: ThemeEntry = {
      id: "base",
      name: "Base",
      scheme: "dark",
      palette: { brand2: "#ff8800" },
    };
    const kid: ThemeEntry = {
      id: "kid",
      name: "Kid",
      scheme: "dark",
      extends: "base",
      colors: { brand: "$brand2", "focus.ring": "$brand2/50" },
    };
    const grandkid: ThemeEntry = {
      id: "grandkid",
      name: "Grandkid",
      scheme: "dark",
      extends: "kid",
      terminal: { yellow: "$brand2" },
    };
    // Sets the key itself, so its references are its own.
    const own: ThemeEntry = {
      id: "own",
      name: "Own",
      scheme: "dark",
      extends: "base",
      palette: { brand2: "#00ff00" },
      colors: { brand: "$brand2" },
    };
    const below: ThemeEntry = {
      id: "below",
      name: "Below",
      scheme: "dark",
      extends: "own",
      colors: { brand: "$brand2" },
    };
    const other: ThemeEntry = {
      id: "other",
      name: "Other",
      scheme: "dark",
      colors: { brand: "$brand2" },
    };
    const themes = [base, kid, grandkid, own, below, other];
    expect(childPaletteUses(themes, "base", "brand2")).toEqual([
      { id: "kid", name: "Kid", uses: 2 },
      { id: "grandkid", name: "Grandkid", uses: 1 },
    ]);
    expect(childPaletteUses(themes, "base", "accent")).toEqual([]);
    // A loop ends the walk.
    const loop: ThemeEntry = { id: "loop", name: "Loop", scheme: "dark", extends: "loop" };
    expect(childPaletteUses([base, loop], "base", "brand2")).toEqual([]);
  });

  const base: ThemeEntry = {
    id: "base",
    name: "Base",
    scheme: "dark",
    palette: { brand2: "#ff8800", line: "#333333" },
  };
  const kid: ThemeEntry = {
    id: "kid",
    name: "Kid",
    scheme: "dark",
    extends: "base",
    colors: { brand: "$brand2/50" },
    shadows: { float: [{ x: 0, y: 8, blur: 24, spread: 0, color: "$brand2" }] },
  };
  const grandkid: ThemeEntry = {
    id: "grandkid",
    name: "Grandkid",
    scheme: "dark",
    extends: "kid",
    palette: { sea: "#0000ff" },
    terminal: { yellow: "$brand2" },
  };
  const own: ThemeEntry = {
    id: "own",
    name: "Own",
    scheme: "dark",
    extends: "base",
    palette: { brand2: "#00ff00" },
    colors: { brand: "$brand2" },
  };
  const family = [base, kid, grandkid, own];

  it("lets themes based on this one follow a rename at any depth", () => {
    const after = followPaletteKeyEdits(family, "base", [
      { kind: "rename", from: "brand2", to: "wave" },
      { kind: "rename", from: "wave", to: "tide" },
    ]);
    expect(after[0]).toBe(base);
    expect(after[1]!.colors).toEqual({ brand: "$tide/50" });
    expect(after[1]!.shadows?.float?.[0]?.color).toBe("$tide");
    expect(after[2]!.terminal).toEqual({ yellow: "$tide" });
    expect(after[3]).toBe(own);
    expect(followPaletteKeyEdits(family, "base", [])).toBe(family);
    expect(followPaletteKeyEdits(family, "base", [{ kind: "rename", from: "x", to: "y" }])).toBe(
      family,
    );
  });

  it("lets them follow a delete as the theme's own values do", () => {
    const remap = followPaletteKeyEdits(family, "base", [
      removalEdit("brand2", { kind: "remap", key: "line" }),
    ]);
    expect(remap[1]!.colors).toEqual({ brand: "$line/50" });
    expect(remap[2]!.terminal).toEqual({ yellow: "$line" });
    const color = parseColor("#ff8800")!;
    const inline = followPaletteKeyEdits(family, "base", [
      removalEdit("brand2", { kind: "inline", color }),
    ]);
    const owner = removePaletteKey({ ...base, colors: { brand: "$brand2/50" } }, "brand2", {
      kind: "inline",
      color,
    });
    expect(inline[1]!.colors).toEqual(owner.colors);
    expect(inline[2]!.terminal).toEqual({ yellow: "#ff8800" });
    // Keep leaves every use as it was.
    expect(followPaletteKeyEdits(family, "base", [removalEdit("brand2", { kind: "keep" })])).toBe(
      family,
    );
  });

  it("applies an edit to the owner as rename and delete do", () => {
    const rename = { kind: "rename", from: "wave", to: "sea" } as const;
    expect(applyPaletteKeyEdit(theme, rename)).toEqual(renamePaletteKey(theme, "wave", "sea"));
    const removal = { kind: "remap", key: "accent" } as const;
    expect(applyPaletteKeyEdit(theme, removalEdit("wave", removal))).toEqual(
      removePaletteKey(theme, "wave", removal),
    );
    expect(removalEdit("wave", { kind: "inline", color: parseColor("#3a7bd580")! })).toEqual({
      kind: "remove",
      key: "wave",
      color: "#3a7bd580",
    });
  });

  it("finds children a rename would point at a color of their own", () => {
    expect(renameClashes(family, "base", "brand2", "sea")).toEqual([
      { id: "grandkid", name: "Grandkid", uses: 1 },
    ]);
    expect(renameClashes(family, "base", "brand2", "wave")).toEqual([]);
    expect(renameClashesOf(family, ["base", null, "base"], "brand2", "sea")).toHaveLength(1);
    expect(childUsesOf(family, ["base", null], "brand2").map((use) => use.id)).toEqual([
      "kid",
      "grandkid",
    ]);
  });

  it("names the themes that change", () => {
    const use = (name: string) => ({ id: name.toLowerCase(), name, uses: 1 });
    expect(childNames([use("Kid")])).toBe("Kid");
    expect(childNames([use("Kid"), use("Teen")])).toBe("Kid and Teen");
    expect(childNames([use("Kid"), use("Teen"), use("Baby")])).toBe("Kid, Teen and Baby");
    expect(childNames([use("A"), use("B"), use("C"), use("D")])).toBe("A, B and 2 more");
    expect(followersText([use("Kid")])).toBe(
      "Kid is based on this theme and uses it too. A rename or a delete changes that theme too when you save.",
    );
    expect(renameClashText([], "sea")).toBeNull();
    expect(renameClashText([use("Kid")], "sea")).toBe("Kid already has a $sea. Pick another name.");
    // Grandkid gets $sea from Kid, so "its own" would be wrong.
    expect(renameClashText([use("Kid"), use("Grandkid")], "sea")).toBe(
      "Kid and Grandkid already have a $sea. Pick another name.",
    );
    expect(deleteUsersText(2, [], "wave")).toBe("2 values use $wave.");
    expect(deleteUsersText(0, [use("Kid"), use("Teen")], "wave")).toBe(
      "Nothing in this theme uses $wave. Kid and Teen use it too and follow your choice when you save.",
    );
  });
});

describe("palette tools", () => {
  it("puts harmony colors in the accent and the nearest free hue slots", () => {
    const at = (h: number) => ({ l: 0.7, c: 0.12, h, alpha: 1 });
    const palette = {
      accent: at(140),
      red: at(25),
      green: at(140),
      blue: at(255),
      purple: at(300),
    };
    const slots = harmonySlots(palette, [at(250), at(20), at(250), at(280)]);
    expect(slots.accent!.h).toBe(250);
    expect(slots.red!.h).toBe(20);
    expect(slots.blue!.h).toBe(250);
    // Blue is taken by then, so the next nearest free slot gets the last color.
    expect(slots.purple!.h).toBe(280);
    expect(slots).not.toHaveProperty("green");
    expect(slots).not.toHaveProperty("orange");
  });

  it("leaves out a harmony color with no free slot near its hue", () => {
    const at = (h: number, l = 0.7) => ({ l, c: 0.12, h, alpha: 1 });
    const palette = { accent: at(148), green: at(132), cyan: at(205), yellow: at(76) };
    // Shades of one hue: only the green slot is near, so cyan and yellow keep their hues.
    const slots = harmonySlots(palette, [at(148), at(148, 0.6), at(148, 0.5), at(148, 0.8)]);
    expect(Object.keys(slots).sort()).toEqual(["accent", "green"]);
  });

  it("normalizes typed colors and references", () => {
    expect(normalizeColorText("#ABC")).toBe("#aabbcc");
    expect(normalizeColorText(" $accent/40 ")).toBe("$accent/40");
    expect(normalizeColorText("$accent/100")).toBe("$accent");
    expect(normalizeColorText("oklch(0.5 0.1 200)")).toMatch(/^oklch\(/);
    expect(normalizeColorText("rgb(255 0 0)")).toBe("#ff0000");
    expect(normalizeColorText("var(--x)")).toBeNull();
    expect(normalizeColorText("$Bad")).toBeNull();
  });
});
