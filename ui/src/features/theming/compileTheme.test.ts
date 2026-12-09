import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ThemeEntry } from "@/protocol";
import { contrastRatio, formatOklch, parseColor, toHex } from "@/shared/color";
import { terminalThemes } from "@/features/terminal/terminalThemes";
import { DEFAULT_THEME_META } from "@/theme/themeTokens";
import tokensCss from "./testTokensCss";
import { BASE_TOKENS } from "./baseTokens";
import {
  DEFAULT_FONT_STACKS,
  DEFAULT_LAYOUT,
  DENSITY_SIZES,
  LAYOUT_VARS,
  MAX_EXTENDS_DEPTH,
  compileThemes,
  createThemeLibrary,
  resolveTerminalPalette,
  themePair,
  type CompiledScheme,
  type ThemeIssue,
} from "./compileTheme";
import { THEME_TOKENS } from "./tokenRegistry";
import { fontVars } from "./typography";

function theme(entry: Partial<ThemeEntry> & { id: string }): ThemeEntry {
  return { name: entry.id, scheme: "dark", ...entry } as ThemeEntry;
}

function oklch(text: string): string {
  return formatOklch(parseColor(text)!);
}

function issueAt(issues: ThemeIssue[], themeId: string | undefined, path: string) {
  return issues.find((issue) => issue.themeId === themeId && issue.path === path);
}

function dark(themes: ThemeEntry[], id = themes[0]?.id ?? "tmuxdeDark"): CompiledScheme {
  return compileThemes({ themes, darkTheme: id }).dark;
}

describe("the tmuxde themes", () => {
  const compiled = compileThemes();

  it("compile to no overrides, no CSS and today's status bar colors", () => {
    expect(compiled.dark.overrides).toEqual({});
    expect(compiled.light.overrides).toEqual({});
    expect(compiled.dark.fineOverrides).toEqual({});
    expect(compiled.light.fineOverrides).toEqual({});
    expect(compiled.css).toBe("");
    expect(compiled.meta).toEqual(DEFAULT_THEME_META);
    expect(compiled.issues).toEqual([]);
  });

  it("use the tmuxde terminal palettes exactly", () => {
    expect(compiled.dark.terminal).toEqual(terminalThemes.tmuxdeDark);
    expect(compiled.light.terminal).toEqual(terminalThemes.tmuxdeLight);
  });

  it("resolve every variable to its tokens.css value", () => {
    for (const scheme of ["dark", "light"] as const) {
      const { vars, hex } = compiled[scheme];
      for (const token of THEME_TOKENS) {
        const base = BASE_TOKENS[scheme][token.key]!;
        expect(vars[token.cssVar], `${scheme} ${token.cssVar}`).toBe(base.value);
        if (token.kind === "color") {
          expect(vars[`--color-${token.cssVar.slice(2)}`]).toBe(base.value);
          expect(hex[token.key]).toBe(toHex(base.color!));
        }
      }
      expect(vars[LAYOUT_VARS.uiScale]).toBe("1");
      expect(vars[LAYOUT_VARS.row]).toBe("1.75rem");
      expect(vars[LAYOUT_VARS.radiusScale]).toBe("1");
      expect(vars[LAYOUT_VARS.borderWidth]).toBe("1px");
      expect(vars[LAYOUT_VARS.focusWidth]).toBe("2px");
      expect(vars[fontVars("chrome").family]).toBe(DEFAULT_FONT_STACKS.code);
      expect(vars[fontVars("sans").family]).toBe(DEFAULT_FONT_STACKS.sans);
      expect(vars[fontVars("code").weight]).toBe("initial");
      expect(vars[fontVars("sans").features]).toBe("initial");
    }
  });

  it("compile the same through a user theme that changes nothing", () => {
    const copy = theme({ id: "copy", extends: "tmuxdeDark" });
    const result = compileThemes({ themes: [copy], darkTheme: "copy" });
    expect(result.css).toBe("");
    expect(result.issues).toEqual([]);
  });

  it("compile the same in System mode with both selected, and pair with each other", () => {
    const result = compileThemes({ darkTheme: "tmuxdeDark", lightTheme: "tmuxdeLight" });
    expect(result.css).toBe("");
    expect(result.dark.pair).toBe("tmuxdeLight");
    expect(result.light.pair).toBe("tmuxdeDark");
    expect(result.dark.layout).toEqual(DEFAULT_LAYOUT);
    expect(result.dark.fonts).toEqual({ chrome: {}, sans: {}, code: {}, terminal: {} });
  });

  it("compile the same through a palette whose values equal tokens.css", () => {
    const base = BASE_TOKENS.dark;
    const copy = theme({
      id: "named",
      extends: "tmuxdeDark",
      palette: { bg: base["surface.base"]!.declared, accent: base.brand!.declared },
      colors: { "surface.base": "$bg", brand: "$accent" },
    });
    const result = compileThemes({ themes: [copy], darkTheme: "named" });
    expect(result.css).toBe("");
    expect(result.issues).toEqual([]);
  });
});

describe("tokens.css and the engine", () => {
  it("read every layout variable with today's value as the fallback", () => {
    const defaults = DENSITY_SIZES.default;
    // Whitespace as a formatter may lay it out, folded to single spaces.
    const compact = tokensCss.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")");
    for (const text of [
      `--spacing-row: var(${LAYOUT_VARS.row}, ${defaults.row})`,
      `--spacing-control: var(${LAYOUT_VARS.control}, ${defaults.control})`,
      `--spacing-bar: var(${LAYOUT_VARS.bar}, ${defaults.bar})`,
      `--radius-control: calc(0.375rem * var(${LAYOUT_VARS.radiusScale}, 1))`,
      `--radius-panel: calc(0.5rem * var(${LAYOUT_VARS.radiusScale}, 1))`,
      `--radius-sm: calc(var(--radius) * 0.5 * var(${LAYOUT_VARS.radiusScale}, 1))`,
      "--radius: 0.625rem;",
      `--default-border-width: var(${LAYOUT_VARS.borderWidth}, 1px)`,
      `--outline-width-focus: var(${LAYOUT_VARS.focusWidth}, 2px)`,
      `--ring-width-focus: var(${LAYOUT_VARS.focusWidth}, 2px)`,
      // Half the focus width, so the default keeps the old 1px rings.
      `--ring-width-focus-thin: max(1px, calc(var(${LAYOUT_VARS.focusWidth}, 2px) / 2))`,
      `--text-ui-md: calc(0.8125rem * var(${LAYOUT_VARS.uiScale}, 1))`,
      `--font-sans: var(${fontVars("sans").family},`,
      `--font-mono: var(${fontVars("code").family},`,
      "--spacing-touch: 2.75rem;",
    ]) {
      expect(compact, text).toContain(text);
    }
  });
});

describe("globals.css and the engine", () => {
  const globals = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8")
    .replace(/\s+/g, " ")
    .replace(/\( /g, "(")
    .replace(/ \)/g, ")");

  it("read every font variable with today's value as the fallback, or none", () => {
    for (const text of [
      "font-weight: var(--ui-font-sans-weight, 400)",
      'font-feature-settings: var(--ui-font-sans-features, "cv02", "cv03", "cv04", "ss01")',
      "font-variant-ligatures: var(--ui-font-sans-ligatures, normal)",
      "letter-spacing: var(--ui-font-sans-tracking, -0.003em)",
      "font-variant-ligatures: var(--ui-font-chrome-ligatures, none)",
      "letter-spacing: var(--ui-font-chrome-tracking, 0)",
      "font-weight: var(--ui-font-chrome-weight);",
      "font-feature-settings: var(--ui-font-chrome-features);",
      'font-feature-settings: var(--ui-font-code-features, "zero", "ss01")',
      "font-variant-ligatures: var(--ui-font-code-ligatures);",
      "font-size: calc(var(--ui-font-code-size, var(--code-size, 0.75rem)) * var(--code-zoom, 1))",
      "line-height: var(--ui-font-code-leading, var(--code-leading, 1.667))",
      "font-weight: var(--code-weight, var(--ui-font-code-weight, 400))",
      "letter-spacing: var(--ui-font-code-tracking, 0)",
      "outline: var(--ui-focus-width, 2px) solid var(--color-focus-ring)",
    ]) {
      expect(globals, text).toContain(text);
    }
  });

  it("name only variables the engine writes", () => {
    const written = new Set<string>(Object.values(LAYOUT_VARS));
    for (const surface of ["chrome", "sans", "code", "terminal"] as const) {
      for (const name of Object.values(fontVars(surface))) written.add(name);
    }
    const rules = globals.replace(/\/\*.*?\*\//g, "");
    for (const [name] of rules.matchAll(/--ui-[a-z-]+/g)) {
      expect(written.has(name), name).toBe(true);
    }
  });
});

describe("colors", () => {
  it("override only the tokens a theme sets, in our own form", () => {
    const compiled = dark([theme({ id: "deepSea", colors: { "surface.panel": "#111a2b" } })]);
    expect(compiled.overrides).toEqual({ "--surface-panel": oklch("#111a2b") });
    expect(compiled.vars["--surface-panel"]).toBe(oklch("#111a2b"));
    expect(compiled.vars["--color-surface-panel"]).toBe(oklch("#111a2b"));
    expect(compiled.hex["surface.panel"]).toBe("#111a2b");
  });

  it("let var() tokens follow their target without an override", () => {
    const compiled = dark([theme({ id: "blue", colors: { brand: "#5ec8ff" } })]);
    expect(Object.keys(compiled.overrides)).toEqual(["--brand"]);
    expect(compiled.vars["--term-prompt"]).toBe(oklch("#5ec8ff"));
    expect(compiled.vars["--focus-ring"]).toBe(oklch("#5ec8ff"));
    expect(compiled.terminal.cursor).toBe("#5ec8ff");
  });

  it("write nothing for a value equal to tokens.css", () => {
    const compiled = dark([
      theme({ id: "same", colors: { brand: BASE_TOKENS.dark.brand!.declared } }),
    ]);
    expect(compiled.overrides).toEqual({});
  });

  it("override a var() token a theme sets", () => {
    const compiled = dark([theme({ id: "prompt", colors: { "syntax.prompt": "#ff00ff" } })]);
    expect(compiled.overrides).toEqual({ "--term-prompt": oklch("#ff00ff") });
  });

  it("keep transparency", () => {
    const compiled = dark([theme({ id: "glass", colors: { "surface.hover": "#ffffff1a" } })]);
    expect(compiled.overrides["--surface-hover"]).toMatch(/ \/ 0\.102\)$/);
    expect(compiled.hex["surface.hover"]).toBe("#ffffff1a");
  });

  it("fall back per token on a bad value and report it", () => {
    const compiled = dark([
      theme({ id: "broken", colors: { "surface.panel": "chartreuse", text: "#eee" } }),
    ]);
    expect(compiled.vars["--surface-panel"]).toBe(BASE_TOKENS.dark["surface.panel"]!.value);
    expect(compiled.overrides).toEqual({ "--text": oklch("#eee") });
    expect(issueAt(compiled.issues, "broken", "colors.surface.panel")?.severity).toBe("error");
  });

  it("warn on unknown keys and refuse shadows as colors", () => {
    const compiled = dark([
      theme({ id: "odd", colors: { "surface.nope": "#000", "shadow.float": "#000" } }),
    ]);
    expect(compiled.overrides).toEqual({});
    expect(issueAt(compiled.issues, "odd", "colors.surface.nope")?.severity).toBe("warning");
    expect(issueAt(compiled.issues, "odd", "colors.shadow.float")?.severity).toBe("error");
  });

  it.each([
    "red;}body{display:none",
    "url(https://example.com/x.png)",
    "expression(alert(1))",
    "var(--brand)",
    "#fff;background:url(x)",
    "rgb(1,2,3)/**/",
    "\\66 f0",
    "x".repeat(500),
  ])("never writes %s into CSS", (value) => {
    const result = compileThemes({
      themes: [theme({ id: "hostile", colors: { "surface.base": value, brand: value } })],
      darkTheme: "hostile",
    });
    expect(result.css).toBe("");
    expect(result.issues.filter((issue) => issue.themeId === "hostile")).toHaveLength(2);
  });
});

describe("seeds", () => {
  const deepSea = theme({
    id: "deepSea",
    seeds: { background: "#0b1220", foreground: "#d6deeb", accent: "#5ec8ff" },
    colors: { "surface.panel": "#111a2b" },
  });

  it("derive the palette and let the theme's own colors win", () => {
    const compiled = dark([deepSea]);
    expect(compiled.vars["--surface-base"]).toBe(oklch("#0b1220"));
    expect(compiled.vars["--text"]).toBe(oklch("#d6deeb"));
    expect(compiled.vars["--brand-fill"]).toBe(oklch("#5ec8ff"));
    expect(compiled.vars["--surface-panel"]).toBe(oklch("#111a2b"));
    expect(contrastRatio(compiled.colors.brand!, compiled.colors["surface.base"]!)).toBeGreaterThan(
      4.5,
    );
    expect(compiled.terminal.background).toBe("#0b1220");
    expect(compiled.terminal.foreground).toBe("#d6deeb");
  });

  it("set the status bar color from the derived base", () => {
    const result = compileThemes({ themes: [deepSea], darkTheme: "deepSea" });
    expect(result.meta).toEqual({ dark: "#0b1220", light: DEFAULT_THEME_META.light });
    expect(result.css.startsWith(":root.dark{")).toBe(true);
    expect(result.css).toContain(`--surface-base:${oklch("#0b1220")}`);
  });

  it("warn when the background contradicts the scheme, and still read", () => {
    const paper = theme({
      id: "paper",
      seeds: { background: "#fdf6e3", foreground: "#586e75", accent: "#268bd2" },
    });
    const compiled = dark([paper]);
    expect(issueAt(compiled.issues, "paper", "seeds.background")?.severity).toBe("warning");
    expect(contrastRatio(compiled.colors.brand!, compiled.colors["surface.base"]!)).toBeGreaterThan(
      4.5,
    );
    expect(
      contrastRatio(compiled.colors["text.muted"]!, compiled.colors["surface.base"]!),
    ).toBeGreaterThan(4.5);
    // A background that fits the scheme gives no warning.
    expect(issueAt(dark([deepSea]).issues, "deepSea", "seeds.background")).toBeUndefined();
  });

  it("report a bad seed and derive from the rest", () => {
    const compiled = dark([
      theme({ id: "half", seeds: { background: "nope", accent: "#5ec8ff" } }),
    ]);
    expect(issueAt(compiled.issues, "half", "seeds.background")).toBeDefined();
    expect(compiled.overrides["--surface-base"]).toBeUndefined();
    expect(compiled.overrides["--brand-fill"]).toBe(oklch("#5ec8ff"));
  });
});

describe("extends", () => {
  it("applies the parent, then the child", () => {
    const parent = theme({ id: "parent", colors: { brand: "#5ec8ff", text: "#dddddd" } });
    const child = theme({ id: "child", extends: "parent", colors: { text: "#eeeeee" } });
    const compiled = dark([parent, child], "child");
    expect(compiled.vars["--brand"]).toBe(oklch("#5ec8ff"));
    expect(compiled.vars["--text"]).toBe(oklch("#eeeeee"));
    expect(compiled.issues).toEqual([]);
  });

  it(`follows at most ${MAX_EXTENDS_DEPTH} links`, () => {
    const themes = ["t0", "t1", "t2", "t3", "t4", "t5"].map((id, index) =>
      theme({ id, colors: { [`graph.lane${index + 1}`]: "#123456" }, extends: `t${index + 1}` }),
    );
    const compiled = dark(themes, "t0");
    expect(issueAt(compiled.issues, "t4", "extends")?.message).toMatch(/at most 4/);
    expect(compiled.overrides["--graph-lane-5"]).toBe(oklch("#123456"));
    expect(compiled.overrides["--graph-lane-6"]).toBeUndefined();
  });

  it("cuts a loop", () => {
    const a = theme({ id: "loopA", extends: "loopB", colors: { brand: "#ff0000" } });
    const b = theme({ id: "loopB", extends: "loopA", colors: { text: "#eeeeee" } });
    const compiled = dark([a, b], "loopA");
    expect(issueAt(compiled.issues, "loopB", "extends")?.message).toMatch(/loop/);
    expect(compiled.vars["--brand"]).toBe(oklch("#ff0000"));
    expect(compiled.vars["--text"]).toBe(oklch("#eeeeee"));
  });

  it("reports an unknown parent and uses tokens.css", () => {
    const compiled = dark([theme({ id: "orphan", extends: "missing" })], "orphan");
    expect(issueAt(compiled.issues, "orphan", "extends")?.severity).toBe("error");
    expect(compiled.overrides).toEqual({});
  });

  it("lets a child of tmuxde derive its terminal from its own colors", () => {
    const child = theme({
      id: "night",
      extends: "tmuxdeDark",
      colors: { "surface.base": "#000000" },
    });
    const compiled = dark([child], "night");
    expect(compiled.terminal.background).toBe("#000000");
    // Unchanged roles stay within one step of rounding of the tmuxde palette.
    const red = parseInt(compiled.terminal.red.slice(1, 3), 16);
    expect(Math.abs(red - parseInt(terminalThemes.tmuxdeDark!.red.slice(1, 3), 16))).toBeLessThan(
      2,
    );
  });

  it("inherits other terminal blocks key by key", () => {
    const parent = theme({ id: "parent", terminal: { red: "#ff0000", green: "#00ff00" } });
    const child = theme({ id: "child", extends: "parent", terminal: { red: "#aa0000" } });
    const compiled = dark([parent, child], "child");
    expect(compiled.terminal.red).toBe("#aa0000");
    expect(compiled.terminal.green).toBe("#00ff00");
    expect(compiled.terminal.name).toBe("child");
  });
});

describe("the library and the selection", () => {
  it("ignores a user theme with a built in id", () => {
    const result = compileThemes({
      themes: [theme({ id: "tmuxdeDark", colors: { brand: "#ff0000" } })],
    });
    expect(result.css).toBe("");
    expect(issueAt(result.issues, "tmuxdeDark", "id")?.severity).toBe("error");
  });

  it("falls back to tmuxde for an unknown id or the wrong scheme", () => {
    const light = theme({ id: "paper", scheme: "light", colors: { brand: "#336699" } });
    const result = compileThemes({ themes: [light], darkTheme: "paper", lightTheme: "missing" });
    expect(result.dark.themeId).toBe("tmuxdeDark");
    expect(result.light.themeId).toBe("tmuxdeLight");
    expect(issueAt(result.issues, undefined, "darkTheme")?.message).toMatch(/light theme/);
    expect(issueAt(result.issues, undefined, "lightTheme")?.message).toMatch(/not available/);
  });

  it("shows a preview in place of the theme of its scheme", () => {
    const saved = theme({ id: "deepSea", colors: { brand: "#5ec8ff" } });
    const draft = { ...saved, colors: { brand: "#ff79c6" } };
    const result = compileThemes({ themes: [saved], darkTheme: "tmuxdeDark", preview: draft });
    expect(result.dark.themeId).toBe("deepSea");
    expect(result.dark.vars["--brand"]).toBe(oklch("#ff79c6"));
    expect(result.light.themeId).toBe("tmuxdeLight");
  });

  it("previews a built in theme", () => {
    const light = createThemeLibrary().get("tmuxdeLight")!;
    const result = compileThemes({ preview: light });
    expect(result.light.themeId).toBe("tmuxdeLight");
    expect(result.issues).toEqual([]);
  });

  it("never lets a preview turn a built in id into the other scheme", () => {
    const flipped = theme({ id: "tmuxdeDark", scheme: "light", colors: { brand: "#ff0000" } });
    const library = createThemeLibrary([], flipped);
    expect(library.get("tmuxdeDark")!.scheme).toBe("dark");
    expect(issueAt([...library.issues], "tmuxdeDark", "scheme")?.severity).toBe("error");
    const result = compileThemes({ preview: flipped });
    expect(result.dark.themeId).toBe("tmuxdeDark");
    expect(result.dark.overrides).toEqual({});
    expect(result.light.themeId).toBe("tmuxdeLight");
    expect(result.css).toBe("");
  });

  it("ignores an invalid preview", () => {
    const result = compileThemes({ preview: { id: "Bad Id" } as unknown as ThemeEntry });
    expect(result.dark.themeId).toBe("tmuxdeDark");
    expect(issueAt(result.issues, undefined, "preview")).toBeDefined();
  });

  it("lists each issue once", () => {
    // Both schemes compile the shared parent, so its issue comes up twice.
    const shared = theme({ id: "shared", colors: { brand: "nope" } });
    const night = theme({ id: "night", extends: "shared" });
    const day = theme({ id: "day", scheme: "light", extends: "shared" });
    const result = compileThemes({
      themes: [shared, night, day],
      darkTheme: "night",
      lightTheme: "day",
    });
    expect(result.dark.issues.some((issue) => issue.path === "colors.brand")).toBe(true);
    expect(result.light.issues.some((issue) => issue.path === "colors.brand")).toBe(true);
    expect(result.issues.filter((issue) => issue.path === "colors.brand")).toHaveLength(1);
    expect(issueAt(result.issues, "day", "extends")?.severity).toBe("warning");
  });
});

describe("palette references", () => {
  it("resolve $key and $key/NN in every color block", () => {
    const compiled = dark([
      theme({
        id: "named",
        palette: { bg: "#0b1220", accent: "#5ec8ff", shade: "#00000080" },
        seeds: { accent: "$accent" },
        colors: { "surface.panel": "$bg", "brand.subtle": "$accent/20" },
        terminal: { background: "$bg", red: "$accent" },
        monaco: {
          colors: { "editor.lineHighlightBackground": "$accent/10" },
          rules: [{ token: "comment", foreground: "$accent", background: "$bg" }],
        },
        shadows: { float: [{ x: 0, y: 4, blur: 8, spread: 0, color: "$shade/50" }] },
      }),
    ]);
    expect(compiled.issues).toEqual([]);
    expect(compiled.hex["surface.panel"]).toBe("#0b1220");
    expect(compiled.hex["brand.subtle"]).toBe("#5ec8ff33");
    expect(compiled.terminal.background).toBe("#0b1220");
    expect(compiled.terminal.red).toBe("#5ec8ff");
    expect(compiled.monaco.colors["editor.lineHighlightBackground"]).toBe("#5ec8ff1a");
    expect(compiled.monaco.rules.at(-1)).toEqual({
      token: "comment",
      foreground: "#5ec8ff",
      background: "#0b1220",
    });
    // Half of the palette color's own half alpha.
    expect(compiled.vars["--shadow-float"]).toBe("0px 4px 8px 0px oklch(0 0 0 / 0.251)");
    expect(compiled.palette.bg).toEqual(parseColor("#0b1220"));
  });

  it("merge the palette over the chain, the child winning, for parent references too", () => {
    const parent = theme({
      id: "parent",
      palette: { accent: "#ff0000" },
      colors: { brand: "$accent" },
    });
    const child = theme({ id: "child", extends: "parent", palette: { accent: "#00ff00" } });
    expect(dark([parent, child], "parent").hex.brand).toBe("#ff0000");
    expect(dark([parent, child], "child").hex.brand).toBe("#00ff00");
  });

  it("keep the inherited value for an unknown key, with an issue", () => {
    const compiled = dark([
      theme({ id: "missing", colors: { brand: "$nope", "surface.panel": "$bad/101" } }),
    ]);
    expect(compiled.overrides).toEqual({});
    expect(compiled.hex.brand).toBe(toHex(BASE_TOKENS.dark.brand!.color!));
    expect(issueAt(compiled.issues, "missing", "colors.brand")?.message).toBe(
      "Unknown palette color $nope. The inherited value is used.",
    );
    expect(issueAt(compiled.issues, "missing", "colors.surface.panel")?.severity).toBe("error");
  });

  it("keep the inherited palette value when one does not parse", () => {
    const parent = theme({ id: "parent", palette: { accent: "#ff0000" } });
    const child = theme({
      id: "child",
      extends: "parent",
      palette: { accent: "red", other: "$accent", "Bad-key": "#000" },
      colors: { brand: "$accent" },
    });
    const compiled = dark([parent, child], "child");
    expect(compiled.hex.brand).toBe("#ff0000");
    expect(compiled.palette).toEqual({ accent: parseColor("#ff0000") });
    expect(
      compiled.issues
        .filter((issue) => issue.themeId === "child")
        .map((issue) => issue.path)
        .sort(),
    ).toEqual(["palette.Bad-key", "palette.accent", "palette.other"]);
  });

  it("never pass reference text to CSS", () => {
    const compiled = dark([
      theme({ id: "odd", palette: { x: "url(a)" }, colors: { brand: "$x;", text: "$x" } }),
    ]);
    expect(compiled.overrides).toEqual({});
    expect(Object.values(compiled.vars).join(" ")).not.toContain("$");
  });
});

describe("pairs", () => {
  const night = (extra: Partial<ThemeEntry> = {}) => theme({ id: "night", pair: "day", ...extra });
  const day = (extra: Partial<ThemeEntry> = {}) =>
    theme({ id: "day", scheme: "light", pair: "night", ...extra });

  it("count when both name each other with opposite schemes", () => {
    const result = compileThemes({
      themes: [night(), day()],
      darkTheme: "night",
      lightTheme: "day",
    });
    expect(result.dark.pair).toBe("day");
    expect(result.light.pair).toBe("night");
    expect(result.issues.filter((issue) => issue.path === "pair")).toEqual([]);
    expect(themePair(createThemeLibrary([night(), day()]), night())?.id).toBe("day");
  });

  it.each([
    ["one sided", [night(), day({ pair: undefined })], "does not pair back"],
    ["same scheme", [night(), day({ scheme: "dark" })], "is a dark theme too"],
    ["missing", [night({ pair: "dusk" })], "is not a theme"],
    ["itself", [night({ pair: "night" })], "cannot pair with itself"],
  ])("warn when %s", (_name, themes, text) => {
    const compiled = dark(themes as ThemeEntry[], "night");
    expect(compiled.pair).toBeUndefined();
    const issue = issueAt(compiled.issues, "night", "pair");
    expect(issue?.severity).toBe("warning");
    expect(issue?.message).toContain(text);
  });
});

describe("fonts", () => {
  it("quote families, keep every field and write a variable for each", () => {
    const compiled = dark([
      theme({
        id: "typed",
        fonts: {
          chrome: { weight: 500, letterSpacing: 0.02, ligatures: true, features: ["ss01"] },
          sans: { family: "'Inter', sans-serif", weight: 300, features: ["cv11", "ss03=0"] },
          code: {
            family: "JetBrains Mono, monospace",
            weight: 500,
            size: 13.5,
            lineHeight: 1.6,
            letterSpacing: -0.01,
            ligatures: false,
            features: ["zero", "cv02=3", "zero=0"],
          },
          terminal: {
            family: '"Fira Code", monospace',
            weight: 400,
            boldWeight: 800,
            size: 15,
            lineHeight: 1.2,
            letterSpacing: 0.05,
          },
        },
      }),
    ]);
    expect(compiled.issues).toEqual([]);
    expect(compiled.fonts).toEqual({
      chrome: { weight: 500, letterSpacing: 0.02, ligatures: true, features: ["ss01"] },
      sans: { family: '"Inter", sans-serif', weight: 300, features: ["cv11", "ss03=0"] },
      code: {
        family: '"JetBrains Mono", monospace',
        weight: 500,
        size: 13.5,
        lineHeight: 1.6,
        letterSpacing: -0.01,
        ligatures: false,
        features: ["cv02=3", "zero=0"],
      },
      terminal: {
        family: '"Fira Code", monospace',
        weight: 400,
        boldWeight: 800,
        size: 15,
        lineHeight: 1.2,
        letterSpacing: 0.05,
      },
    });
    expect(compiled.overrides).toEqual({
      "--ui-font-chrome-weight": "500",
      "--ui-font-chrome-tracking": "0.02em",
      "--ui-font-chrome-ligatures": "normal",
      "--ui-font-chrome-features": '"ss01"',
      "--ui-font-sans": '"Inter", sans-serif',
      "--ui-font-sans-weight": "300",
      "--ui-font-sans-features": '"cv11", "ss03" 0',
      "--ui-font-code": '"JetBrains Mono", monospace',
      "--ui-font-code-weight": "500",
      "--ui-font-code-size": "13.5px",
      "--ui-font-code-leading": "1.6",
      "--ui-font-code-tracking": "-0.01em",
      "--ui-font-code-ligatures": "none",
      "--ui-font-code-features": '"cv02" 3, "zero" 0',
      "--ui-font-terminal": '"Fira Code", monospace',
      "--ui-font-terminal-weight": "400",
      "--ui-font-terminal-bold-weight": "800",
      "--ui-font-terminal-size": "15px",
      "--ui-font-terminal-leading": "1.2",
      "--ui-font-terminal-tracking": "0.05em",
    });
    // The chrome follows the code face until set apart.
    expect(compiled.vars[fontVars("chrome").family]).toBe('"JetBrains Mono", monospace');
    expect(compiled.vars[fontVars("sans").size]).toBe("initial");
  });

  it("merge field by field along the chain", () => {
    const parent = theme({ id: "parent", fonts: { code: { weight: 500, size: 14 } } });
    const child = theme({ id: "child", extends: "parent", fonts: { code: { size: 12 } } });
    expect(dark([parent, child], "child").fonts.code).toEqual({ weight: 500, size: 12 });
  });

  it("clear inherited features with an empty list, and keep them for only bad tags", () => {
    const parent = theme({ id: "parent", fonts: { code: { features: ["ss01"] } } });
    const clear = theme({ id: "clear", extends: "parent", fonts: { code: { features: [] } } });
    const bad = theme({ id: "bad", extends: "parent", fonts: { code: { features: ["SS02"] } } });
    const cleared = dark([parent, clear, bad], "clear");
    expect(cleared.fonts.code.features).toEqual([]);
    expect(cleared.overrides["--ui-font-code-features"]).toBe("normal");
    const kept = dark([parent, clear, bad], "bad");
    expect(kept.fonts.code.features).toEqual(["ss01"]);
    expect(issueAt(kept.issues, "bad", "fonts.code.features[0]")?.severity).toBe("error");
  });

  it("refuse anything that is not a family list, a weight or a range", () => {
    const compiled = dark([
      theme({
        id: "sneaky",
        fonts: {
          code: {
            family: 'url("x.woff2")',
            weight: 450 as 400,
            size: 40,
            lineHeight: 0.5,
            features: ["SS01", "ss01;", "ss02"],
          },
          chrome: { family: "a;b", ligatures: "yes" as unknown as boolean, size: 12 } as never,
          terminal: { letterSpacing: 1, features: ["ss01"] } as never,
        },
      }),
    ]);
    expect(compiled.fonts).toEqual({
      chrome: {},
      sans: {},
      code: { features: ["ss02"] },
      terminal: {},
    });
    expect(compiled.overrides).toEqual({ "--ui-font-code-features": '"ss02"' });
    expect(compiled.issues.map((issue) => issue.path).sort()).toEqual([
      "fonts.chrome.family",
      "fonts.chrome.ligatures",
      "fonts.chrome.size",
      "fonts.code.family",
      "fonts.code.features[0]",
      "fonts.code.features[1]",
      "fonts.code.lineHeight",
      "fonts.code.size",
      "fonts.code.weight",
      "fonts.terminal.features",
      "fonts.terminal.letterSpacing",
    ]);
  });

  it("explain the old flat shape", () => {
    const compiled = dark([
      theme({
        id: "old",
        fonts: { code: '"Cascadia Code", monospace', codeWeight: 500 } as never,
      }),
    ]);
    expect(compiled.overrides).toEqual({});
    expect(issueAt(compiled.issues, "old", "fonts.code")?.message).toContain("is an object now");
    expect(issueAt(compiled.issues, "old", "fonts.codeWeight")?.message).toBe(
      "codeWeight is now code.weight. It is ignored.",
    );
  });
});

describe("layout and shadows", () => {
  it("write comfortable density everywhere and compact under a fine pointer only", () => {
    const comfortable = dark([theme({ id: "roomy", layout: { density: "comfortable" } })]);
    expect(comfortable.overrides[LAYOUT_VARS.row]).toBe("2rem");
    const compact = compileThemes({
      themes: [theme({ id: "tight", layout: { density: "compact" } })],
      darkTheme: "tight",
    });
    expect(compact.dark.overrides).toEqual({});
    expect(compact.dark.fineOverrides[LAYOUT_VARS.row]).toBe("1.5rem");
    expect(compact.css).toBe(
      "@media (pointer: fine){:root.dark{--ui-row:1.5rem;--ui-control:1.75rem;--ui-bar:2.5rem}}",
    );
  });

  it("write radius, border and focus widths", () => {
    const compiled = dark([
      theme({ id: "boxy", layout: { radius: 0, borderWidth: 2, focusWidth: 3 } }),
    ]);
    expect(compiled.overrides).toEqual({
      "--ui-radius-scale": "0",
      "--ui-border-width": "2px",
      "--ui-focus-width": "3px",
    });
    expect(compiled.layout).toEqual({
      ...DEFAULT_LAYOUT,
      radius: 0,
      borderWidth: 2,
      focusWidth: 3,
    });
  });

  it("write nothing for today's values", () => {
    const compiled = dark([
      theme({
        id: "same",
        layout: { density: "default", uiScale: 1, radius: 1, borderWidth: 1, focusWidth: 2 },
      }),
    ]);
    expect(compiled.overrides).toEqual({});
  });

  it("scale the type ramp and keep inputs at 16px on a coarse pointer", () => {
    const result = compileThemes({
      themes: [theme({ id: "small", layout: { uiScale: 0.9 } })],
      darkTheme: "small",
    });
    expect(result.dark.overrides).toEqual({ "--ui-scale": "0.9" });
    expect(result.css).toContain(":root.dark{--ui-scale:0.9}");
    expect(result.css).toMatch(
      /@media \(pointer: coarse\)\{:root\.dark :is\(input.*font-size:max\(1rem,1em\)\}\}/,
    );
  });

  it("report layout values out of range", () => {
    const compiled = dark([
      theme({
        id: "huge",
        layout: {
          uiScale: 3,
          density: "tiny" as "compact",
          radius: 3,
          borderWidth: 3 as 1,
          focusWidth: 1.5,
          corners: "round",
        } as never,
      }),
    ]);
    expect(compiled.layout).toEqual(DEFAULT_LAYOUT);
    expect(compiled.issues).toHaveLength(6);
    expect(issueAt(compiled.issues, "huge", "layout.corners")?.severity).toBe("warning");
  });

  it("compile shadows from layers", () => {
    const compiled = dark([
      theme({
        id: "lifted",
        shadows: {
          float: [
            { x: 0, y: 24, blur: 60, spread: -24, color: "#00000080" },
            { x: 0, y: 2, blur: 4, spread: 0, color: "#000000" },
          ],
          ambient: [],
        },
      }),
    ]);
    expect(compiled.overrides["--shadow-float"]).toBe(
      "0px 24px 60px -24px oklch(0 0 0 / 0.502), 0px 2px 4px 0px oklch(0 0 0)",
    );
    expect(compiled.overrides["--shadow-ambient"]).toBe("none");
  });

  it("drop a shadow with a bad layer", () => {
    const compiled = dark([
      theme({
        id: "bad",
        shadows: { float: [{ x: 0.5, y: 0, blur: 0, spread: 0, color: "#000" }] },
      }),
    ]);
    expect(compiled.overrides).toEqual({});
    expect(issueAt(compiled.issues, "bad", "shadows.float")).toBeDefined();
  });
});

describe("setting overrides", () => {
  const roomy = theme({
    id: "roomy",
    fonts: {
      chrome: { features: ["ss02"] },
      code: { family: '"Fira Code", monospace', features: ["ss03"], lineHeight: 1.4 },
      sans: { family: '"Inter", sans-serif', features: ["cv11"] },
    },
    layout: { uiScale: 1.1, density: "comfortable" },
  });

  it("write nothing without settings", () => {
    expect(compileThemes({}).css).toBe("");
    expect(compileThemes({ settings: {} }).css).toBe("");
  });

  it("put UI scale and density in the CSS, over the theme's", () => {
    const result = compileThemes({
      themes: [roomy],
      darkTheme: "roomy",
      settings: { uiScale: 0.9, density: "compact" },
    });
    expect(result.dark.layout).toMatchObject({ uiScale: 0.9, density: "compact" });
    expect(result.dark.overrides[LAYOUT_VARS.uiScale]).toBe("0.9");
    // Compact rows apply under a fine pointer only, as from a theme.
    expect(result.dark.overrides[LAYOUT_VARS.row]).toBeUndefined();
    expect(result.dark.fineOverrides[LAYOUT_VARS.row]).toBe("1.5rem");
    // Both schemes, so the pre paint CSS holds them whatever shows.
    expect(result.light.overrides[LAYOUT_VARS.uiScale]).toBe("0.9");
    expect(result.css).toContain(":root.light{--ui-scale:0.9}");
    expect(result.css).toContain(
      "@media (pointer: fine){:root.dark{--ui-row:1.5rem;--ui-control:1.75rem;--ui-bar:2.5rem}}",
    );
    expect(result.css).toMatch(/@media \(pointer: coarse\)\{:root\.light :is\(input/);
  });

  it("set today's layout over a theme's, without CSS of its own", () => {
    const result = compileThemes({
      themes: [roomy],
      darkTheme: "roomy",
      settings: { uiScale: 1, density: "default" },
    });
    expect(result.dark.layout).toMatchObject({ uiScale: 1, density: "default" });
    expect(result.dark.overrides[LAYOUT_VARS.uiScale]).toBeUndefined();
    expect(result.dark.overrides[LAYOUT_VARS.row]).toBeUndefined();
  });

  it("put code settings over the theme's code font", () => {
    const compiled = compileThemes({
      themes: [roomy],
      darkTheme: "roomy",
      settings: { codeLineHeight: 1.75, codeLetterSpacing: 0.04, codeLigatures: false },
    }).dark;
    expect(compiled.fonts.code).toEqual({
      family: '"Fira Code", monospace',
      features: ["ss03"],
      lineHeight: 1.75,
      letterSpacing: 0.04,
      ligatures: false,
    });
    expect(compiled.overrides).toMatchObject({
      "--ui-font-code-leading": "1.75",
      "--ui-font-code-tracking": "0.04em",
      "--ui-font-code-ligatures": "none",
    });
  });

  it("drop features chosen for the face a code font replaces", () => {
    const other = compileThemes({
      themes: [roomy],
      darkTheme: "roomy",
      settings: { codeFamily: "'JetBrains Mono', monospace" },
    }).dark;
    expect(other.fonts.code.family).toBe('"JetBrains Mono", monospace');
    expect(other.fonts.code.features).toEqual([]);
    expect(other.overrides["--ui-font-code-features"]).toBe("normal");
    // The chrome follows the code face here, so its features go too.
    expect(other.fonts.chrome.features).toEqual([]);
    const same = compileThemes({
      themes: [roomy],
      darkTheme: "roomy",
      settings: { codeFamily: '"Fira Code"' },
    }).dark;
    expect(same.fonts.code.features).toEqual(["ss03"]);
    expect(same.fonts.chrome.features).toEqual(["ss02"]);
    // Over the tmuxde theme, Cascadia Code keeps today's features.
    const cascadia = compileThemes({ settings: { codeFamily: '"Cascadia Code", monospace' } });
    expect(cascadia.dark.fonts.code.features).toBeUndefined();
    expect(cascadia.dark.overrides["--ui-font-code"]).toBe('"Cascadia Code", monospace');
  });

  it("set the interface font on chrome and sans", () => {
    const compiled = compileThemes({
      themes: [roomy],
      darkTheme: "roomy",
      settings: { interfaceFamily: "Manrope, sans-serif" },
    }).dark;
    expect(compiled.fonts.chrome).toEqual({ family: '"Manrope", sans-serif', features: [] });
    expect(compiled.fonts.sans).toEqual({ family: '"Manrope", sans-serif', features: [] });
    expect(compiled.overrides).toMatchObject({
      "--ui-font-chrome": '"Manrope", sans-serif',
      "--ui-font-sans": '"Manrope", sans-serif',
      "--ui-font-chrome-features": "normal",
      "--ui-font-sans-features": "normal",
    });
    // The code face stays the theme's.
    expect(compiled.fonts.code.family).toBe('"Fira Code", monospace');
  });

  it("ignore values that do not parse or are out of range", () => {
    const compiled = compileThemes({
      themes: [roomy],
      darkTheme: "roomy",
      settings: {
        codeFamily: "url(evil.woff2)",
        interfaceFamily: "x; color: red",
        codeLineHeight: 5,
        codeLetterSpacing: Number.NaN,
        uiScale: 9,
        density: "tiny" as "compact",
        codeLigatures: "yes" as unknown as boolean,
      },
    });
    const plain = compileThemes({ themes: [roomy], darkTheme: "roomy" });
    expect(compiled.css).toBe(plain.css);
    expect(compiled.dark.fonts).toEqual(plain.dark.fonts);
    expect(compiled.dark.layout).toEqual(plain.dark.layout);
  });
});

describe("monaco", () => {
  it("normalizes colors to hex and merges rules by token", () => {
    const parent = theme({
      id: "parent",
      monaco: {
        colors: { "editor.lineHighlightBackground": "oklch(0.2 0.02 250)" },
        rules: [
          { token: "comment", foreground: "#637777", fontStyle: "italic" },
          { token: "keyword", foreground: "#c792ea" },
        ],
      },
    });
    const child = theme({
      id: "child",
      extends: "parent",
      monaco: {
        colors: { "editor.selectionBackground": "#ffffff33" },
        rules: [{ token: "comment", foreground: "rgb(255 0 0)" }],
      },
    });
    const compiled = dark([parent, child], "child");
    expect(compiled.monaco.colors).toEqual({
      "editor.lineHighlightBackground": toHex(parseColor("oklch(0.2 0.02 250)")!),
      "editor.selectionBackground": "#ffffff33",
    });
    expect(compiled.monaco.rules).toEqual([
      { token: "keyword", foreground: "#c792ea" },
      { token: "comment", foreground: "#ff0000" },
    ]);
  });

  it("drops invalid rules and colors", () => {
    const compiled = dark([
      theme({
        id: "messy",
        monaco: {
          colors: { "bad key!": "#000", "editor.background": "nope" },
          rules: [
            { token: "a b", foreground: "#000" },
            { token: "string", fontStyle: "blink" },
          ],
        },
      }),
    ]);
    expect(compiled.monaco).toEqual({ colors: {}, rules: [{ token: "string" }] });
    expect(compiled.issues).toHaveLength(4);
  });
});

describe("resolveTerminalPalette", () => {
  const user = theme({ id: "neon", terminal: { red: "#ff0055" } });
  const library = createThemeLibrary([user]);
  const compiled = compileThemes({ themes: [user] });

  it("maps tmuxde to the app theme of the scheme", () => {
    expect(resolveTerminalPalette("tmuxde", "dark", compiled, library)).toBe(
      compiled.dark.terminal,
    );
    expect(resolveTerminalPalette("tmuxde", "light", compiled, library)).toBe(
      compiled.light.terminal,
    );
  });

  it("prefers named palettes, then theme ids", () => {
    expect(resolveTerminalPalette("dracula", "light", compiled, library)).toBe(
      terminalThemes.dracula,
    );
    // A picked palette stays in either scheme, a tmuxde one too.
    expect(resolveTerminalPalette("nord", "light", compiled, library)).toBe(terminalThemes.nord);
    expect(resolveTerminalPalette("tmuxdeDark", "light", compiled, library)).toBe(
      terminalThemes.tmuxdeDark,
    );
    expect(resolveTerminalPalette("neon", "light", compiled, library).red).toBe("#ff0055");
  });

  it("falls back to the app theme for anything else", () => {
    for (const name of ["missing", "removed-theme", "constructor", "__proto__"]) {
      expect(resolveTerminalPalette(name, "dark", compiled, library), name).toBe(
        compiled.dark.terminal,
      );
      expect(resolveTerminalPalette(name, "light", compiled, library), name).toBe(
        compiled.light.terminal,
      );
    }
  });
});
