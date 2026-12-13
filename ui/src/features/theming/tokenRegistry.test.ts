import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseColor, type Oklch } from "@/shared/color";
import { CONTRAST_PAIRS, THEME_TOKENS, TOKEN_GROUPS, tokenByKey } from "./tokenRegistry";

const CSS = readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../theme/tokens.css"),
  "utf8",
);

/** Custom properties in `tokens.css` that themes do not set. */
const NOT_THEMABLE = new Set(["--radius"]);

/** Public key grammar from the `themes.json` contract. */
const KEY = /^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)*$/;

/** Declarations of one block, selected by its opening selector, comments removed. */
function declarations(selector: string): Map<string, string> {
  const start = CSS.indexOf(selector);
  if (start < 0) throw new Error(`${selector} block not found in tokens.css`);
  const open = CSS.indexOf("{", start);
  const close = CSS.indexOf("\n}", open);
  const body = CSS.slice(open + 1, close).replace(/\/\*[\s\S]*?\*\//g, "");
  const out = new Map<string, string>();
  for (const m of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) out.set(m[1]!, m[2]!.trim());
  return out;
}

/** A value as the browser computes it: `var()` follows its target in the same block. */
function resolveColor(block: Map<string, string>, value: string, depth = 0): Oklch | null {
  const alias = /^var\(\s*(--[\w-]+)\s*\)$/.exec(value);
  if (!alias) return parseColor(value);
  const target = block.get(alias[1]!);
  return target === undefined || depth > 8 ? null : resolveColor(block, target, depth + 1);
}

const SCHEMES: [string, Map<string, string>][] = [
  ["light", declarations(":root {")],
  ["dark", declarations(".dark {")],
];

describe("THEME_TOKENS", () => {
  it("has unique keys and CSS variables in the public key grammar", () => {
    const keys = THEME_TOKENS.map((token) => token.key);
    const vars = THEME_TOKENS.map((token) => token.cssVar);
    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(vars).size).toBe(vars.length);
    for (const token of THEME_TOKENS) {
      expect(token.key, token.key).toMatch(KEY);
      expect(token.cssVar, token.key).toMatch(/^--[a-z][a-z0-9-]*$/);
      expect(token.label.length, token.key).toBeGreaterThan(0);
      expect(token.description.length, token.key).toBeGreaterThan(0);
    }
  });

  it("puts every token in a known group and leaves no group empty", () => {
    const groups = new Set(TOKEN_GROUPS.map((group) => group.id));
    expect(groups.size).toBe(TOKEN_GROUPS.length);
    for (const token of THEME_TOKENS) expect(groups.has(token.group), token.key).toBe(true);
    for (const group of TOKEN_GROUPS) {
      expect(
        THEME_TOKENS.some((token) => token.group === group.id),
        `${group.id} has no tokens`,
      ).toBe(true);
    }
  });

  it.each(SCHEMES)("declares every token in the %s block of tokens.css", (_, block) => {
    for (const token of THEME_TOKENS) {
      expect(block.has(token.cssVar), `${token.cssVar} missing`).toBe(true);
    }
  });

  it.each(SCHEMES)("lists every variable of the %s block", (_, block) => {
    const listed = new Set(THEME_TOKENS.map((token) => token.cssVar));
    for (const name of block.keys()) {
      if (NOT_THEMABLE.has(name)) continue;
      expect(listed.has(name), `${name} is in tokens.css but not in the registry`).toBe(true);
    }
  });

  it.each(SCHEMES)("resolves every color token to a color in the %s block", (_, block) => {
    // Monaco and xterm read computed values through parseColor, so every
    // default has to be a color it can read.
    for (const token of THEME_TOKENS) {
      const colour = resolveColor(block, block.get(token.cssVar) ?? "");
      if (token.kind === "color") {
        expect(colour, `${token.cssVar} is not a readable color`).not.toBeNull();
      } else {
        expect(colour, `${token.cssVar} is a color but listed as ${token.kind}`).toBeNull();
      }
    }
  });

  it("maps every color token to a Tailwind utility", () => {
    const start = CSS.indexOf("@theme inline {");
    const layer = CSS.slice(start, CSS.indexOf("\n}", start));
    for (const token of THEME_TOKENS.filter((entry) => entry.kind === "color")) {
      const utility = `--color-${token.cssVar.slice(2)}: var(${token.cssVar});`;
      expect(layer, `${token.cssVar} has no utility`).toContain(utility);
    }
  });
});

describe("tokenByKey", () => {
  it("finds tokens by public key", () => {
    expect(tokenByKey("surface.panel")?.cssVar).toBe("--surface-panel");
    expect(tokenByKey("line.control")?.cssVar).toBe("--line-control");
    expect(tokenByKey("syntax.keyword")?.cssVar).toBe("--term-keyword");
    expect(tokenByKey("graph.lane1")?.cssVar).toBe("--graph-lane-1");
    expect(tokenByKey("signal.failed.surface")?.cssVar).toBe("--signal-failed-surface");
    expect(tokenByKey("shadow.float")?.kind).toBe("shadow");
  });

  it("returns undefined for anything else", () => {
    for (const key of ["", "surface", "--surface-panel", "surface-panel", "constructor"]) {
      expect(tokenByKey(key), key).toBeUndefined();
    }
  });
});

describe("CONTRAST_PAIRS", () => {
  it("names color tokens and sane floors", () => {
    for (const pair of CONTRAST_PAIRS) {
      const name = `${pair.foreground} on ${pair.background}`;
      expect(tokenByKey(pair.foreground)?.kind, name).toBe("color");
      expect(tokenByKey(pair.background)?.kind, name).toBe("color");
      expect(pair.minimum, name).toBeGreaterThan(1);
      expect(pair.minimum, name).toBeLessThanOrEqual(21);
    }
  });

  it("lists each pair once", () => {
    const names = CONTRAST_PAIRS.map((pair) => `${pair.foreground} on ${pair.background}`);
    expect(new Set(names).size).toBe(names.length);
  });

  it("covers the new interaction, diff and graph tokens", () => {
    const foregrounds = new Set(CONTRAST_PAIRS.map((pair) => pair.foreground));
    for (const key of [
      "focus.ring",
      "selection.foreground",
      "syntax.function",
      "syntax.punctuation",
      "syntax.added",
      "graph.lane1",
      "graph.lane6",
    ]) {
      expect(foregrounds.has(key), key).toBe(true);
    }
    const backgrounds = new Set(CONTRAST_PAIRS.map((pair) => pair.background));
    for (const key of ["selection.background", "diff.addedLine", "diff.removedLine"]) {
      expect(backgrounds.has(key), key).toBe(true);
    }
  });
});
