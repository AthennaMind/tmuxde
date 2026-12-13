import { describe, expect, it } from "vitest";
import { FONT_CATALOG, fontStack, type CatalogFeature } from "@/shared/fontCatalog";
import {
  FONT_SURFACES,
  FONT_SURFACE_FIELDS,
  fontCssVars,
  fontFeatureSettings,
  fontVars,
  monacoFontLigatures,
  normalizeFontFeatures,
  parseFontFeature,
  terminalLetterSpacing,
  type FontFeature,
  type FontSurface,
} from "./typography";

describe("names shared with the font catalog", () => {
  it("reads every feature a catalog font offers as a feature a theme sets", () => {
    for (const font of FONT_CATALOG) {
      for (const offered of font.features as readonly CatalogFeature[]) {
        const on: FontFeature | null = parseFontFeature(offered.tag);
        expect(on, `${font.id} ${offered.tag}`).toEqual({ tag: offered.tag, value: 1 });
        if (offered.max !== undefined) {
          expect(parseFontFeature(`${offered.tag}=${offered.max}`)).toEqual({
            tag: offered.tag,
            value: offered.max,
          });
        }
      }
    }
  });

  it("builds a catalog stack for every theme surface", () => {
    const surfaces: readonly FontSurface[] = FONT_SURFACES;
    for (const surface of surfaces) expect(fontStack("Inter", surface)).toContain('"Inter"');
  });
});

describe("font features", () => {
  it.each([
    ["ss01", { tag: "ss01", value: 1 }],
    ["cv02=3", { tag: "cv02", value: 3 }],
    ["zero=0", { tag: "zero", value: 0 }],
    ["cv11=99", { tag: "cv11", value: 99 }],
  ])("read %j", (text, feature) => {
    expect(parseFontFeature(text)).toEqual(feature);
  });

  it.each(['"ss01"', "SS01", "ss1", "cv02=100", "cv02=03", "ss01 1", "ss01;", 7])(
    "refuse %j",
    (text) => {
      expect(parseFontFeature(text)).toBeNull();
    },
  );

  it("keep one entry per tag, the last one winning", () => {
    const features = ["ss01", "cv02=3", "ss01=0", "cv02=1"].map((text) => parseFontFeature(text)!);
    expect(normalizeFontFeatures(features)).toEqual(["ss01=0", "cv02"]);
  });

  it("write font-feature-settings from our own tags only", () => {
    expect(fontFeatureSettings(["ss01", "cv02=3", "zero=0"])).toBe('"ss01", "cv02" 3, "zero" 0');
    expect(fontFeatureSettings(["ss01;}", "ss02"])).toBe('"ss02"');
    expect(fontFeatureSettings(undefined)).toBe("");
  });
});

describe("font variables", () => {
  it("name one variable per field and surface", () => {
    expect(fontVars("code")).toEqual({
      family: "--ui-font-code",
      weight: "--ui-font-code-weight",
      boldWeight: "--ui-font-code-bold-weight",
      size: "--ui-font-code-size",
      lineHeight: "--ui-font-code-leading",
      letterSpacing: "--ui-font-code-tracking",
      features: "--ui-font-code-features",
      ligatures: "--ui-font-code-ligatures",
    });
  });

  it("write only the fields a font sets", () => {
    expect(fontCssVars("chrome", {})).toEqual({});
    expect(fontCssVars("sans", { weight: 300, letterSpacing: -0.01, ligatures: false })).toEqual({
      "--ui-font-sans-weight": "300",
      "--ui-font-sans-tracking": "-0.01em",
      "--ui-font-sans-ligatures": "none",
    });
    expect(fontCssVars("code", { size: 13.5, lineHeight: 1.6, features: [] })).toEqual({
      "--ui-font-code-size": "13.5px",
      "--ui-font-code-leading": "1.6",
      "--ui-font-code-features": "normal",
    });
  });

  it("list the fields of each surface as themes.json does", () => {
    expect(FONT_SURFACES).toEqual(["chrome", "sans", "code", "terminal"]);
    expect(FONT_SURFACE_FIELDS.terminal).not.toContain("features");
    expect(FONT_SURFACE_FIELDS.chrome).not.toContain("size");
  });
});

describe("consumers", () => {
  it("give Monaco a boolean without features, and the feature text with them", () => {
    expect(monacoFontLigatures({})).toBe(true);
    expect(monacoFontLigatures({}, false)).toBe(false);
    expect(monacoFontLigatures({ ligatures: false })).toBe(false);
    expect(monacoFontLigatures({ features: ["ss01"] })).toBe('"ss01"');
    expect(monacoFontLigatures({ features: ["ss01"], ligatures: false })).toBe(
      '"ss01", "liga" 0, "calt" 0',
    );
  });

  it("give xterm whole px of spacing", () => {
    expect(terminalLetterSpacing(0, 14)).toBe(0);
    expect(terminalLetterSpacing(0.1, 14)).toBe(1);
    expect(terminalLetterSpacing(-0.02, 14)).toBe(0);
    expect(terminalLetterSpacing(-0.05, 20)).toBe(-1);
  });
});
