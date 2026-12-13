import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addMetaTag,
  createTestDocument,
  createTestStorage,
  type TestDocument,
} from "./testDocument";
import {
  DEFAULT_THEME_META,
  THEME_CSS_CACHE_KEY,
  THEME_STYLE_ID,
  applyCompiledTheme,
  getCompiledThemeCss,
  getThemeRevision,
  isSafeThemeCss,
  resetThemeTokensForTests,
  subscribeThemeTokens,
  syncThemeColor,
} from "./themeTokens";

const CSS = ":root.dark{--surface-base:oklch(0.2 0.02 250)}";
const META = { dark: "#0b1220", light: "#fcfdfb" };

let doc: TestDocument;
let storage: Storage;

beforeEach(() => {
  doc = createTestDocument();
  doc.classes.add("dark");
  addMetaTag(doc, "theme-color", "#0a0b0a");
  storage = createTestStorage();
  vi.stubGlobal("document", doc);
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => {
    run();
    return 0;
  });
});

afterEach(() => {
  resetThemeTokensForTests();
  vi.unstubAllGlobals();
});

function style() {
  return doc.getElementById(THEME_STYLE_ID);
}

function metaContent() {
  return doc.querySelector('meta[name="theme-color"]')?.getAttribute("content");
}

describe("applyCompiledTheme", () => {
  it("writes the style element, the meta and the cache, and bumps the revision", () => {
    const listener = vi.fn();
    subscribeThemeTokens(listener);
    applyCompiledTheme({ css: CSS, meta: META });
    expect(style()?.textContent).toBe(CSS);
    expect(metaContent()).toBe("#0b1220");
    expect(JSON.parse(storage.getItem(THEME_CSS_CACHE_KEY)!)).toEqual({
      v: 1,
      css: CSS,
      meta: META,
    });
    expect(getThemeRevision()).toBe(1);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("does nothing when nothing changed", () => {
    applyCompiledTheme({ css: CSS, meta: META });
    applyCompiledTheme({ css: CSS, meta: { ...META } });
    expect(getThemeRevision()).toBe(1);
  });

  it("removes the style element and the cache for the default theme", () => {
    applyCompiledTheme({ css: CSS, meta: META });
    applyCompiledTheme({ css: "", meta: DEFAULT_THEME_META });
    expect(style()).toBeNull();
    expect(storage.getItem(THEME_CSS_CACHE_KEY)).toBeNull();
    expect(metaContent()).toBe("#0a0b0a");
    expect(getThemeRevision()).toBe(2);
  });

  it("leaves the cache alone for a preview", () => {
    applyCompiledTheme({ css: CSS, meta: META });
    applyCompiledTheme(
      { css: ":root.dark{--brand:oklch(0.7 0.1 30)}", meta: META },
      { cache: false },
    );
    expect(JSON.parse(storage.getItem(THEME_CSS_CACHE_KEY)!).css).toBe(CSS);
    expect(style()?.textContent).toContain("--brand");
  });

  it("adopts what the pre paint script inserted without a new revision", () => {
    const inserted = doc.createElement("style");
    inserted.id = THEME_STYLE_ID;
    inserted.textContent = CSS;
    doc.head.appendChild(inserted);
    storage.setItem(THEME_CSS_CACHE_KEY, JSON.stringify({ v: 1, css: CSS, meta: META }));
    expect(getCompiledThemeCss()).toEqual({ css: CSS, meta: META });
    applyCompiledTheme({ css: CSS, meta: META });
    expect(getThemeRevision()).toBe(0);
  });

  it("drops CSS the engine never writes and status bar colors that are not hex", () => {
    applyCompiledTheme({
      css: ":root.dark{--x:url(https://example.com/a.png)}",
      meta: { dark: "red;", light: "#FFFFFF" },
    });
    expect(style()).toBeNull();
    expect(getCompiledThemeCss().meta).toEqual(DEFAULT_THEME_META);
  });

  it("follows the light class for the meta", () => {
    doc.classes.delete("dark");
    doc.classes.add("light");
    applyCompiledTheme({ css: CSS, meta: { dark: "#0b1220", light: "#f0f0f0" } });
    expect(metaContent()).toBe("#f0f0f0");
    syncThemeColor("dark");
    expect(metaContent()).toBe("#0b1220");
  });

  it("works without a document or storage", () => {
    vi.stubGlobal("document", undefined);
    vi.stubGlobal("localStorage", undefined);
    applyCompiledTheme({ css: CSS, meta: META });
    expect(getThemeRevision()).toBe(1);
  });
});

describe("isSafeThemeCss", () => {
  it("accepts our own output", () => {
    expect(
      isSafeThemeCss(
        ':root.dark{--ui-font-code:"Fira Code", monospace;--shadow-float:0px 2px 4px 0px oklch(0 0 0 / 0.4)}\n' +
          "@media (pointer: coarse){:root.dark :is(input:not([type=checkbox]),select){font-size:max(1rem,1em)}}",
      ),
    ).toBe(true);
  });

  it.each([
    "a{b:url(x)}",
    "@import 'x';",
    "a{b:expression(alert(1))}",
    "</style><script>",
    "a{b:\\75rl(x)}",
    "a > b{}",
    "x".repeat(70000),
  ])("refuses %s", (css) => {
    expect(isSafeThemeCss(css)).toBe(false);
  });
});
