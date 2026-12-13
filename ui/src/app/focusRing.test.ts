import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Focus indicators read the `focus-ring` token, not `brand`, so a theme can
 * set the ring apart from the brand color. This scan keeps brand focus
 * utilities out of every source file, the kit included, and brand
 * variables out of CSS rules for focus states. Brand fills, borders and
 * selected states stay brand.
 */

const SRC = fileURLToPath(new URL("..", import.meta.url));
const SOURCE = /\.(ts|tsx|css)$/;

/** A brand variable, such as `var(--brand)` or `var(--color-brand-hover)`. */
const BRAND_VAR = /var\(\s*--(?:color-)?brand\b/;

/** A color utility in any brand color, with an optional opacity. */
const BRAND_UTILITY = /^!?[a-z][a-z-]*-brand(-[a-z]+)?(\/\S+)?!?$/;

/**
 * An outline or ring width in pixels, such as `outline-2`, `ring-1` or
 * `ring-[3px]`. Focus marks take `outline-focus`, `ring-focus` or
 * `ring-focus-thin` instead, which follow the theme's focus width.
 */
const FIXED_WIDTH = /^!?(?:outline|ring|inset-ring)-(?:\d+|\[(?:length:)?[\d.]+(?:px|r?em)\])!?$/;

/**
 * Fixed widths under a focus variant that are no focus mark. The builder
 * scene draws a band in the base color inside the outline, so the mark
 * still shows on a fill as bright as the ring. The outline itself follows
 * the draft's focus width.
 */
const NOT_A_FOCUS_WIDTH = new Set([
  // Built from parts, so this file never matches its own scan.
  `${path.join("features", "themeBuilder", "BuilderScenePart.tsx")}: focus-visible:ring-${4}`,
]);

/** The variants and the utility of a class. A colon in brackets belongs to a variant. */
function splitClass(name: string): { variants: string; utility: string } {
  let depth = 0;
  let last = -1;
  for (let index = 0; index < name.length; index += 1) {
    const char = name[index];
    if (char === "[") depth += 1;
    else if (char === "]") depth -= 1;
    else if (char === ":" && depth === 0) last = index;
  }
  return { variants: name.slice(0, last + 1), utility: name.slice(last + 1) };
}

/** Classes in `text` that paint a focus state in a brand color. */
function brandFocusClasses(text: string): string[] {
  const found: string[] = [];
  for (const raw of text.split(/[\s"'`]+/)) {
    const name = raw.replace(/[;,)]+$/, "");
    const { variants, utility } = splitClass(name);
    if (variants.includes("focus") && BRAND_UTILITY.test(utility)) found.push(name);
  }
  return found;
}

/** Classes in `text` that draw a focus state at a fixed width. */
function fixedFocusWidths(text: string): string[] {
  const found: string[] = [];
  for (const raw of text.split(/[\s"'`]+/)) {
    const name = raw.replace(/[;,)]+$/, "");
    const { variants, utility } = splitClass(name);
    if (variants.includes("focus") && FIXED_WIDTH.test(utility)) found.push(name);
  }
  return found;
}

/**
 * Declarations in CSS that paint a focus state in a brand color: a brand
 * variable or a brand utility under a selector with `:focus`, nesting
 * included. Comments are dropped first.
 */
function brandFocusRules(css: string): string[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const found: string[] = [];
  const selectors: string[] = [];
  let chunk = "";
  for (const char of text) {
    if (char === "{") {
      selectors.push(chunk.trim());
      chunk = "";
      continue;
    }
    if (char !== ";" && char !== "}") {
      chunk += char;
      continue;
    }
    const declaration = chunk.trim();
    chunk = "";
    if (
      declaration &&
      selectors.some((selector) => selector.includes(":focus")) &&
      (BRAND_VAR.test(declaration) ||
        declaration.split(/\s+/).some((name) => BRAND_UTILITY.test(name)))
    ) {
      found.push(`${selectors.join(" ")} { ${declaration} }`);
    }
    if (char === "}") selectors.pop();
  }
  return found;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return SOURCE.test(entry.name) ? [full] : [];
  });
}

describe("focus indicators", () => {
  // Built from parts, so this file never matches its own scan.
  const brand = "brand";
  const width = "2";

  it.each([
    `focus-visible:ring-${brand}`,
    `focus-visible:outline-${brand}`,
    `focus-within:ring-${brand}`,
    `group-focus-visible:border-${brand}`,
    `group-focus-visible:bg-${brand}`,
    `has-[:focus-visible]:outline-${brand}`,
    `has-[[data-tree-row]:focus-visible]:ring-${brand}`,
    `focus:ring-${brand}/50`,
    `focus-visible:ring-${brand}-hover`,
  ])("finds %s", (name) => {
    expect(brandFocusClasses(`className="flex ${name} px-2"`)).toEqual([name]);
  });

  it.each([
    "focus-visible:ring-focus-ring",
    "focus-visible:outline-focus-ring",
    `has-[:checked]:ring-${brand}`,
    `hover:bg-${brand}/60`,
    `data-active:ring-${brand}`,
    `bg-${brand} text-${brand}-contrast`,
    `--focus-ring: var(--${brand});`,
  ])("leaves %s alone", (name) => {
    expect(brandFocusClasses(name)).toEqual([]);
  });

  it.each([
    `:focus-visible { outline: 2px solid var(--color-${brand}); }`,
    `.row:focus-within { border-color: var(--${brand}-hover) }`,
    `@layer base { button { &:focus { box-shadow: 0 0 0 2px var( --${brand}); } } }`,
    `a:focus { @apply ring-${brand}; }`,
  ])("finds the CSS rule %s", (css) => {
    expect(brandFocusRules(css)).toHaveLength(1);
  });

  it.each([
    `:focus-visible { outline: 2px solid var(--color-focus-ring); }`,
    `:root { --focus-ring: var(--${brand}); }`,
    `.selected { background: var(--color-${brand}); }`,
    `/* :focus { color: var(--${brand}) } */ a { color: red }`,
  ])("leaves the CSS rule %s alone", (css) => {
    expect(brandFocusRules(css)).toEqual([]);
  });

  it("use the focus-ring token everywhere, the kit included", () => {
    const files = sourceFiles(SRC).map((file) => path.relative(SRC, file));
    expect(files).toContain(path.join("app", "EntryHeader.tsx"));
    expect(files).toContain(path.join("shared", "ui", "kit", "Button.tsx"));
    expect(files).toContain(path.join("app", "globals.css"));
    const offenders = files.flatMap((file) => {
      const text = readFileSync(path.join(SRC, file), "utf8");
      const rules = file.endsWith(".css") ? brandFocusRules(text) : [];
      return [...brandFocusClasses(text), ...rules].map((name) => `${file}: ${name}`);
    });
    expect(offenders).toEqual([]);
  });

  it.each([
    `focus-visible:outline-${width}`,
    `focus-visible:ring-${width}`,
    `focus-within:ring-${width}`,
    `focus:ring-${width}`,
    `has-[[data-tree-row]:focus-visible]:ring-${width}`,
    `has-focus-visible:outline-${width}`,
    `group-focus-visible:inset-ring-${width}`,
    `focus-visible:ring-[${width}px]`,
  ])("finds the fixed width %s", (name) => {
    expect(fixedFocusWidths(`className="flex ${name} px-2"`)).toEqual([name]);
  });

  it.each([
    "focus-visible:outline-focus",
    "focus-visible:ring-focus",
    "focus-within:ring-focus-thin",
    "focus-visible:-outline-offset-2",
    "focus-visible:outline-offset-4",
    "focus-visible:ring-offset-2",
    "focus-visible:outline-none",
    "focus-visible:outline-[Highlight]",
    "data-active:ring-1",
    "outline-2",
  ])("leaves the width %s alone", (name) => {
    expect(fixedFocusWidths(name)).toEqual([]);
  });

  it("draw every focus mark at the theme's focus width", () => {
    const files = sourceFiles(SRC)
      .map((file) => path.relative(SRC, file))
      .filter((file) => !file.endsWith(".css"));
    const offenders = files.flatMap((file) => {
      const text = readFileSync(path.join(SRC, file), "utf8");
      return fixedFocusWidths(text)
        .map((name) => `${file}: ${name}`)
        .filter((line) => !NOT_A_FOCUS_WIDTH.has(line));
    });
    expect(offenders).toEqual([]);
  });
});
