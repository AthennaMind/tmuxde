import { describe, expect, it } from "vitest";
import { formatOklch } from "@/shared/color";
import tokensCss from "./testTokensCss";
import { BASE_TOKENS, parseBaseTokens, readBlock } from "./baseTokens";
import { THEME_TOKENS } from "./tokenRegistry";

describe("BASE_TOKENS", () => {
  it("is tokens.css read by parseBaseTokens", () => {
    expect(BASE_TOKENS).toEqual(parseBaseTokens(tokensCss));
  });

  it.each(["dark", "light"] as const)("holds every registry token in the %s scheme", (scheme) => {
    for (const token of THEME_TOKENS) {
      const value = BASE_TOKENS[scheme][token.key];
      expect(value, `${token.key} in ${scheme}`).toBeDefined();
      if (token.kind === "color") {
        expect(value!.color, token.key).not.toBeNull();
        expect(value!.value).toBe(formatOklch(value!.color!));
      } else {
        expect(value!.color, token.key).toBeNull();
        expect(value!.value).toBe(value!.declared);
      }
    }
  });

  it("reads the light block from :root and the dark block from .dark", () => {
    expect(BASE_TOKENS.light["surface.base"]!.declared).toBe("oklch(0.99 0.0035 140)");
    expect(BASE_TOKENS.dark["surface.base"]!.declared).toBe("oklch(0.1479 0.0027 145.44)");
  });

  it("follows var() aliases inside one block", () => {
    for (const scheme of ["dark", "light"] as const) {
      const prompt = BASE_TOKENS[scheme]["syntax.prompt"]!;
      expect(prompt.alias).toBe("brand");
      expect(prompt.color).toEqual(BASE_TOKENS[scheme].brand!.color);
      // Two hops: diff.addedText -> syntax.added -> a literal.
      const added = BASE_TOKENS[scheme]["diff.addedText"]!;
      expect(added.alias).toBe("syntax.added");
      expect(added.value).toBe(BASE_TOKENS[scheme]["syntax.added"]!.value);
    }
  });
});

describe("parseBaseTokens", () => {
  const css = `
    /* :root { --brand: red; } in a comment does not count */
    :root {
      --surface-base: #ffffff;
      --brand: oklch(0.5 0.14 132); /* readable green */
      --term-prompt: var(--brand);
      --focus-ring: var(--term-prompt);
      --selection-background: var(--nowhere);
      --shadow-float: 0 2px 4px oklch(0 0 0 / 0.06);
    }
    .dark {
      --surface-base: #000;
    }
  `;
  const parsed = parseBaseTokens(css);

  it("reads literals, aliases and shadows", () => {
    expect(parsed.light["surface.base"]!.value).toBe("oklch(1 0 0)");
    expect(parsed.light.brand!.value).toBe("oklch(0.5 0.14 132)");
    expect(parsed.light["focus.ring"]!.alias).toBe("syntax.prompt");
    expect(parsed.light["focus.ring"]!.value).toBe("oklch(0.5 0.14 132)");
    expect(parsed.light["shadow.float"]!.value).toBe("0 2px 4px oklch(0 0 0 / 0.06)");
  });

  it("leaves out tokens a block lacks and keeps an unresolved alias unreadable", () => {
    expect(parsed.dark.brand).toBeUndefined();
    expect(parsed.light["selection.background"]!.color).toBeNull();
    expect(parsed.light["selection.background"]!.alias).toBeUndefined();
  });

  it("reads nothing from text without the blocks", () => {
    expect(parseBaseTokens("")).toEqual({ light: {}, dark: {} });
    expect(readBlock("", ":root {").size).toBe(0);
  });
});
