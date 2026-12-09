import { describe, expect, it } from "vitest";
import type { ThemeEntry } from "@/protocol";
import { fontByFamily } from "@/shared/fontCatalog";
import {
  FEATURE_LIMIT,
  capFeatures,
  featureValue,
  fontGroups,
  leadFamily,
  pickFamily,
  setFamilyText,
  setFeature,
  weightChoices,
} from "./fontPicking";

const base: ThemeEntry = { id: "t", name: "T", scheme: "dark" };

describe("features", () => {
  it("caps a list at 16, one per tag, in our form", () => {
    const tags = Array.from(
      { length: 20 },
      (_, index) => `ss${String(index + 1).padStart(2, "0")}`,
    );
    expect(capFeatures(tags)).toHaveLength(FEATURE_LIMIT);
    expect(capFeatures(["zero", "cv02=3", "zero=0", "bad tag"])).toEqual(["cv02=3", "zero=0"]);
  });

  it("stops at 16 when a picker turns on one more", () => {
    // Fira Code lists more than 16 features.
    const fira = fontByFamily("Fira Code")!;
    expect(fira.features.length).toBeGreaterThan(FEATURE_LIMIT);
    let list: string[] = [];
    for (const feature of fira.features.slice(0, FEATURE_LIMIT)) {
      list = setFeature(list, feature.tag, 1)!;
    }
    expect(list).toHaveLength(FEATURE_LIMIT);
    expect(setFeature(list, fira.features[FEATURE_LIMIT]!.tag, 1)).toBeNull();
    // A tag already on can still change value, and turning one off frees a place.
    expect(setFeature(list, list[0]!, 3)).toHaveLength(FEATURE_LIMIT);
    const fewer = setFeature(list, list[0]!, 0)!;
    expect(fewer).toHaveLength(FEATURE_LIMIT - 1);
    expect(setFeature(fewer, fira.features[FEATURE_LIMIT]!.tag, 1)).toHaveLength(FEATURE_LIMIT);
  });

  it("sets values and reads them back", () => {
    const list = setFeature(["zero"], "cv01", 2)!;
    expect(list).toEqual(["zero", "cv01=2"]);
    expect(featureValue(list, "cv01")).toBe(2);
    expect(featureValue(list, "zero")).toBe(1);
    expect(featureValue(list, "ss01")).toBe(0);
    expect(setFeature(list, "cv01", 1)).toEqual(["zero", "cv01"]);
    expect(setFeature(list, "BAD!", 1)).toBeNull();
  });
});

describe("families", () => {
  it("writes the family and an empty feature list, so another face's defaults never leak", () => {
    const next = pickFamily(base, "code", "Iosevka")!;
    expect(next.fonts?.code?.family).toBe('"Iosevka", "Symbols Nerd Font Mono", monospace');
    expect(next.fonts?.code?.features).toEqual([]);
    const tagged = pickFamily(next, "code", "JetBrains Mono", ["zero", "cv01"])!;
    expect(tagged.fonts?.code?.features).toEqual(["zero", "cv01"]);
    // The terminal has no features field.
    expect(pickFamily(base, "terminal", "Hack")!.fonts?.terminal).toEqual({
      family: '"Hack", "Symbols Nerd Font Mono", monospace',
    });
    expect(pickFamily(base, "code", "url(x)")).toBeNull();
  });

  it("adds an empty feature list to a typed list only when none is set", () => {
    const typed = setFamilyText(base, "sans", "Inter, sans-serif");
    expect(typed.fonts?.sans).toEqual({ family: "Inter, sans-serif", features: [] });
    const kept = setFamilyText(
      { ...base, fonts: { sans: { features: ["ss01"] } } },
      "sans",
      "Inter",
    );
    expect(kept.fonts?.sans?.features).toEqual(["ss01"]);
    expect(setFamilyText(typed, "sans", "").fonts?.sans).toEqual({ features: [] });
  });

  it("reads the lead family of a list", () => {
    expect(leadFamily('"Fira Code", monospace')).toBe("Fira Code");
    expect(leadFamily("monospace")).toBeNull();
    expect(leadFamily("url(x)")).toBeNull();
    expect(leadFamily(undefined)).toBeNull();
  });

  it("lists mono faces only for code and sans first for reading text", () => {
    expect(fontGroups("code").map((group) => group.kind)).toEqual(["mono"]);
    expect(fontGroups("sans").map((group) => group.kind)).toEqual(["sans", "mono"]);
    const found = fontGroups("chrome", "plex");
    expect(found.flatMap((group) => group.fonts.map((font) => font.family))).toEqual(
      expect.arrayContaining(["IBM Plex Mono", "IBM Plex Sans"]),
    );
  });

  it("marks the weights a family draws itself", () => {
    const departure = weightChoices("Departure Mono");
    expect(departure.filter((choice) => choice.native).map((choice) => choice.value)).toEqual([
      400,
    ]);
    expect(weightChoices(null).every((choice) => choice.native)).toBe(true);
  });
});
