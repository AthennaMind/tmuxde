import { describe, expect, it } from "vitest";
import { THEME_PALETTE_KEY_PATTERN } from "@/protocol";
import { parseColor, type Oklch } from "@/shared/color";
import {
  THEME_PALETTE_KEYS,
  formatColorReference,
  isColorReference,
  parseColorReference,
  resolveThemeColor,
} from "./palette";

const palette = new Map<string, Oklch>([
  ["bg", parseColor("#0b1220")!],
  ["shade", parseColor("#00000080")!],
]);

describe("palette keys", () => {
  it("are unique and match the key pattern", () => {
    expect(new Set(THEME_PALETTE_KEYS).size).toBe(THEME_PALETTE_KEYS.length);
    for (const key of THEME_PALETTE_KEYS)
      expect(THEME_PALETTE_KEY_PATTERN.test(key), key).toBe(true);
  });
});

describe("color references", () => {
  it.each([
    ["$bg", { key: "bg" }],
    ["$bg/40", { key: "bg", alpha: 40 }],
    ["$bg/0", { key: "bg", alpha: 0 }],
    ["$bg/100", { key: "bg", alpha: 100 }],
    ["$bg/05", { key: "bg", alpha: 5 }],
    [" $lineStrong ", { key: "lineStrong" }],
  ])("read %j", (text, reference) => {
    expect(parseColorReference(text)).toEqual(reference);
    expect(isColorReference(text)).toBe(true);
  });

  it.each([
    "$",
    "$Bg",
    "$1bg",
    "$bg/101",
    "$bg/1000",
    "$bg/",
    "$bg/4.5",
    "$bg-alt",
    "$bg;",
    "bg",
    "#000",
  ])("refuse %j", (text) => {
    expect(parseColorReference(text)).toBeNull();
  });

  it("write references back", () => {
    expect(formatColorReference("accent")).toBe("$accent");
    expect(formatColorReference("accent", 40)).toBe("$accent/40");
    expect(formatColorReference("accent", 100)).toBe("$accent");
    expect(formatColorReference("accent", 12.6)).toBe("$accent/13");
  });
});

describe("resolveThemeColor", () => {
  it("passes plain colors through the parser", () => {
    expect(resolveThemeColor("#ff0000", palette)).toEqual({
      ok: true,
      color: parseColor("#ff0000"),
    });
    expect(resolveThemeColor("red", palette)).toEqual({ ok: false, reason: 'Not a color: "red"' });
  });

  it("reads the palette and scales its alpha", () => {
    expect(resolveThemeColor("$bg", palette)).toMatchObject({ ok: true, color: palette.get("bg") });
    const half = resolveThemeColor("$shade/50", palette);
    expect(half.ok && half.color.alpha).toBeCloseTo(0.251, 3);
  });

  it("names an unknown key and a malformed reference", () => {
    expect(resolveThemeColor("$fg", palette)).toEqual({
      ok: false,
      reason: "Unknown palette color $fg",
    });
    const bad = resolveThemeColor("$bg/250", palette);
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.reason).toContain("Not a palette reference");
  });
});
