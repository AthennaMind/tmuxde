import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  FONT_CATALOG,
  SYMBOLS_FONT_FAMILY,
  fontByFamily,
  fontById,
  fontStack,
  type CatalogFeature,
  type CatalogFont,
  type FontSurface,
} from "./fontCatalog";

/**
 * The catalog, `app/fonts.css` and `public/fonts` must agree. These checks
 * read the real files, so a renamed file, a missing rule or a wrong size
 * fails here and not in a font picker.
 */

const UI = fileURLToPath(new URL("../..", import.meta.url));
const FONTS_DIR = path.join(UI, "public/fonts");
const FONTS_CSS = readFileSync(path.join(UI, "src/app/fonts.css"), "utf8");

interface FaceRule {
  family: string;
  file: string;
  weight: string;
  style: string;
}

function faceRules(css: string): FaceRule[] {
  const rules: FaceRule[] = [];
  for (const [, body] of css.matchAll(/@font-face\s*\{([^}]*)\}/g)) {
    const family = /font-family:\s*"([^"]+)";/.exec(body!)?.[1];
    const file = /src:\s*url\("\/fonts\/([^"]+)"\)\s*format\("woff2"\);/.exec(body!)?.[1];
    const weight = /font-weight:\s*([^;]+);/.exec(body!)?.[1];
    const style = /font-style:\s*([^;]+);/.exec(body!)?.[1];
    expect(family && file && weight && style, body).toBeTruthy();
    expect(body).toMatch(/font-display:\s*swap;/);
    rules.push({ family: family!, file: file!, weight: weight!, style: style! });
  }
  return rules;
}

const RULES = faceRules(FONTS_CSS);

function rulesOf(entry: CatalogFont): FaceRule[] {
  return RULES.filter((rule) => rule.family === entry.family);
}

describe("font catalog", () => {
  it("has unique camelCase ids and unique families", () => {
    const ids = FONT_CATALOG.map((entry) => entry.id);
    const families = FONT_CATALOG.map((entry) => entry.family.toLowerCase());
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(families).size).toBe(families.length);
    for (const id of ids) expect(id).toMatch(/^[a-z][a-zA-Z0-9]*$/);
  });

  it("names exactly the families fonts.css declares, besides the icon face", () => {
    const declared = new Set(RULES.map((rule) => rule.family));
    declared.delete(SYMBOLS_FONT_FAMILY);
    expect(new Set(FONT_CATALOG.map((entry) => entry.family))).toEqual(declared);
  });

  it("lists the files of each family's rules, and their sizes", () => {
    for (const entry of FONT_CATALOG) {
      const files = new Set(rulesOf(entry).map((rule) => rule.file));
      expect(new Set(entry.files), entry.id).toEqual(files);
      let bytes = 0;
      for (const file of entry.files) {
        const full = path.join(FONTS_DIR, file);
        const head = readFileSync(full).subarray(0, 4).toString("latin1");
        expect(head, file).toBe("wOF2");
        bytes += statSync(full).size;
      }
      expect(entry.bytes, entry.id).toBe(bytes);
    }
  });

  it("ships a license file for every family", () => {
    for (const entry of FONT_CATALOG) {
      const text = readFileSync(path.join(FONTS_DIR, entry.licenseFile), "utf8");
      if (entry.license === "OFL-1.1") expect(text, entry.id).toMatch(/Open Font License/i);
      else expect(text, entry.id).toMatch(/MIT License[\s\S]*Bitstream Vera/);
    }
  });

  it("leaves no font file in public/fonts without a rule", () => {
    const used = new Set(RULES.map((rule) => rule.file));
    const files = readdirSync(FONTS_DIR).filter((name) => name.endsWith(".woff2"));
    expect(files.filter((name) => !used.has(name))).toEqual([]);
  });

  it("matches weights and italics to the rules", () => {
    for (const entry of FONT_CATALOG) {
      const rules = rulesOf(entry);
      const { min, max } = entry.weight;
      expect(min).toBeGreaterThanOrEqual(100);
      expect(max).toBeLessThanOrEqual(900);
      expect(min).toBeLessThanOrEqual(max);
      expect(entry.weights.length).toBeGreaterThan(0);
      for (const weight of entry.weights) expect(weight % 100).toBe(0);
      if (entry.variable) {
        for (const rule of rules) expect(rule.weight, entry.id).toBe(`${min} ${max}`);
      } else {
        const declared = new Set(rules.map((rule) => Number(rule.weight)));
        expect(declared, entry.id).toEqual(new Set(entry.weights));
      }
      const slanted = rules.some((rule) => rule.style !== "normal");
      expect(slanted, entry.id).toBe(entry.italic);
    }
  });

  it("uses theme feature tags with short labels", () => {
    for (const entry of FONT_CATALOG) {
      const offered: readonly CatalogFeature[] = entry.features;
      const tags = offered.map((feature) => feature.tag);
      expect(new Set(tags).size, entry.id).toBe(tags.length);
      for (const feature of entry.features) {
        expect(feature.tag).toMatch(/^[a-z0-9]{4}$/);
        expect(feature.label.length).toBeGreaterThan(0);
        expect(feature.label.length).toBeLessThanOrEqual(40);
        expect(feature.label).not.toMatch(/[–—]/);
        if (feature.max !== undefined) expect(feature.max).toBeLessThanOrEqual(99);
      }
    }
  });

  it("finds entries by id and by family in any case", () => {
    expect(fontById("jetbrainsMono")?.family).toBe("JetBrains Mono");
    expect(fontByFamily("jetbrains mono")?.id).toBe("jetbrainsMono");
    expect(fontByFamily(" Inter ")?.kind).toBe("sans");
    expect(fontById("nope")).toBeUndefined();
    expect(fontByFamily("Comic Sans")).toBeUndefined();
  });

  it("keeps today's default faces", () => {
    expect(fontByFamily("Cascadia Code")?.weight).toEqual({ min: 200, max: 700 });
    expect(fontByFamily("IBM Plex Sans")?.weights).toEqual([400, 500, 600]);
    expect(fontByFamily("IBM Plex Mono")?.weights).toEqual([400, 500, 600]);
  });
});

describe("fontStack", () => {
  it("ends code and terminal lists with the icon face, then monospace", () => {
    expect(fontStack("JetBrains Mono", "code")).toBe(
      '"JetBrains Mono", "Symbols Nerd Font Mono", monospace',
    );
    expect(fontStack("Inter", "terminal")).toBe('"Inter", "Symbols Nerd Font Mono", monospace');
    expect(fontStack("Some Installed Font", "code")).toBe(
      '"Some Installed Font", "Symbols Nerd Font Mono", monospace',
    );
  });

  it("follows the kind of the family for chrome and sans", () => {
    expect(fontStack("Inter", "sans")).toBe('"Inter", ui-sans-serif, system-ui, sans-serif');
    expect(fontStack("Inter", "chrome")).toBe(
      '"Inter", "Symbols Nerd Font Mono", ui-sans-serif, system-ui, sans-serif',
    );
    expect(fontStack("Fira Code", "chrome")).toBe(
      '"Fira Code", "Symbols Nerd Font Mono", monospace',
    );
    expect(fontStack("Fira Code", "sans")).toBe('"Fira Code", monospace');
    expect(fontStack("Some Installed Font", "sans")).toBe(
      '"Some Installed Font", ui-sans-serif, system-ui, sans-serif',
    );
  });

  it("does not repeat the icon face", () => {
    expect(fontStack(SYMBOLS_FONT_FAMILY, "terminal")).toBe('"Symbols Nerd Font Mono", monospace');
  });

  it("builds a list for every catalog family", () => {
    for (const entry of FONT_CATALOG) {
      const surfaces: readonly FontSurface[] = ["chrome", "sans", "code", "terminal"];
      for (const surface of surfaces) {
        const stack = fontStack(entry.family, surface);
        expect(stack, `${entry.id} ${surface}`).not.toBeNull();
        expect(stack!.startsWith(`"${entry.family}"`)).toBe(true);
        expect(new TextEncoder().encode(stack!).length).toBeLessThanOrEqual(256);
      }
    }
  });

  it("refuses anything that is not one plain family name", () => {
    for (const bad of [
      "",
      "   ",
      "monospace",
      "Sans-Serif",
      '"Inter"',
      "Inter, monospace",
      "Inter; color: red",
      "url(x)",
      "a{b}",
      "x".repeat(65),
      "-dash",
    ]) {
      expect(fontStack(bad, "code"), bad).toBeNull();
    }
  });
});

describe("font loading", () => {
  it("is not preloaded by the page", () => {
    const html = readFileSync(path.join(UI, "index.html"), "utf8");
    expect(html).not.toMatch(/\/fonts\//);
    expect(html).not.toMatch(/rel=["']?preload[^>]*font/i);
  });

  it("is not cached by the service worker", () => {
    const worker = readFileSync(path.join(UI, "public/sw.js"), "utf8");
    expect(worker).not.toMatch(/\/fonts|woff/);
  });
});
