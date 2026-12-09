import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { addMetaTag, createTestDocument, createTestStorage } from "./testDocument";
import { REDUCE_MOTION_CACHE_KEY, REDUCE_MOTION_CLASS } from "./reduceMotion";
import { THEME_CACHE_KEY } from "./themeSetting";
import { DEFAULT_THEME_META, THEME_CSS_CACHE_KEY, THEME_STYLE_ID } from "./themeTokens";

/** `public/theme-init.js`, the pre paint script index.html loads. */
const SCRIPT = readFileSync(new URL("../../public/theme-init.js", import.meta.url), "utf8");

const CSS =
  ":root.dark{--surface-base:oklch(0.2 0.02 250)}\n:root.light{--brand:oklch(0.5 0.2 30)}";

function run(entries: Record<string, string>, prefersDark = true, userAgent = "Mozilla/5.0") {
  const document = createTestDocument();
  addMetaTag(document, "theme-color", "#0a0b0a");
  const storage = createTestStorage(entries);
  const matchMedia = () => ({ matches: prefersDark });
  // The script reads these four globals. Parameters stand in for them.
  new Function("localStorage", "matchMedia", "document", "navigator", SCRIPT)(
    storage,
    matchMedia,
    document,
    { userAgent },
  );
  const meta = document.querySelector('meta[name="theme-color"]')?.getAttribute("content");
  return { document, meta, style: document.getElementById(THEME_STYLE_ID) };
}

describe("theme-init.js", () => {
  it("keeps the key names the app writes", () => {
    for (const key of [THEME_CACHE_KEY, THEME_CSS_CACHE_KEY, REDUCE_MOTION_CACHE_KEY]) {
      expect(SCRIPT, key).toContain(`"${key}"`);
    }
    expect(SCRIPT).toContain(`"${THEME_STYLE_ID}"`);
    expect(SCRIPT).toContain(`"${REDUCE_MOTION_CLASS}"`);
    expect(SCRIPT).toContain(DEFAULT_THEME_META.dark);
    expect(SCRIPT).toContain(DEFAULT_THEME_META.light);
  });

  it("applies the default dark look with no cache", () => {
    const { document, meta, style } = run({});
    expect(document.classes.has("dark")).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(style).toBeNull();
    expect(meta).toBe(DEFAULT_THEME_META.dark);
    expect(document.classes.has(REDUCE_MOTION_CLASS)).toBe(false);
  });

  it("resolves system mode and sets the light status bar", () => {
    const { document, meta } = run({ [THEME_CACHE_KEY]: "system" }, false);
    expect(document.classes.has("light")).toBe(true);
    expect(meta).toBe(DEFAULT_THEME_META.light);
  });

  it("inserts the cached theme and its status bar color", () => {
    const cache = JSON.stringify({ v: 1, css: CSS, meta: { dark: "#0b1220", light: "#f5f0e6" } });
    const dark = run({ [THEME_CSS_CACHE_KEY]: cache });
    expect(dark.style?.textContent).toBe(CSS);
    expect(dark.meta).toBe("#0b1220");
    const light = run({ [THEME_CSS_CACHE_KEY]: cache, [THEME_CACHE_KEY]: "light" });
    expect(light.meta).toBe("#f5f0e6");
  });

  it.each([
    ["an old version", JSON.stringify({ v: 2, css: CSS, meta: {} })],
    ["broken JSON", "{"],
    ["unsafe CSS", JSON.stringify({ v: 1, css: "a{b:url(x)}", meta: {} })],
    ["markup", JSON.stringify({ v: 1, css: "</style><script>", meta: {} })],
  ])("ignores %s", (_, cache) => {
    const { style, meta } = run({ [THEME_CSS_CACHE_KEY]: cache });
    expect(style).toBeNull();
    expect(meta).toBe(DEFAULT_THEME_META.dark);
  });

  it("ignores a status bar color that is not hex", () => {
    const cache = JSON.stringify({ v: 1, css: "", meta: { dark: "red", light: "#ffffff" } });
    expect(run({ [THEME_CSS_CACHE_KEY]: cache }).meta).toBe(DEFAULT_THEME_META.dark);
  });

  it("applies reduce motion from its cache", () => {
    expect(run({ [REDUCE_MOTION_CACHE_KEY]: "on" }).document.classes.has(REDUCE_MOTION_CLASS)).toBe(
      true,
    );
    expect(
      run({ [REDUCE_MOTION_CACHE_KEY]: "off" }).document.classes.has(REDUCE_MOTION_CLASS),
    ).toBe(false);
  });

  it("marks the desktop overlay title bar", () => {
    const { document } = run({}, true, "Mozilla/5.0 TmuxDE-Desktop/1.0 TitleBar/overlay");
    expect(document.documentElement.getAttribute("data-desktop-titlebar")).toBe("overlay");
  });
});
