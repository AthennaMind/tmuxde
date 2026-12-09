import { describe, expect, it } from "vitest";
import type { ThemeEntry } from "@/protocol";
import { contrastRatio, formatOklch, parseColor, toHex } from "@/shared/color";
import { terminalThemes } from "@/features/terminal/terminalThemes";
import { DEFAULT_THEME_META } from "@/theme/themeTokens";
import tokensCss from "./testTokensCss";
import { BASE_TOKENS } from "./baseTokens";
import {
  CORNER_RADII,
  DEFAULT_FONT_STACKS,
  DENSITY_SIZES,
  LAYOUT_VARS,
  MAX_EXTENDS_DEPTH,
  compileThemes,
  createThemeLibrary,
  resolveTerminalPalette,
  type CompiledScheme,
  type ThemeIssue,
} from "./compileTheme";
import { THEME_TOKENS } from "./tokenRegistry";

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
      expect(vars[LAYOUT_VARS.radius]).toBe("0.625rem");
      expect(vars[LAYOUT_VARS.fontChrome]).toBe(DEFAULT_FONT_STACKS.code);
      expect(vars[LAYOUT_VARS.fontSans]).toBe(DEFAULT_FONT_STACKS.sans);
    }
  });

  it("compile the same through a user theme that changes nothing", () => {
    const copy = theme({ id: "copy", extends: "tmuxdeDark" });
    const result = compileThemes({ themes: [copy], darkTheme: "copy" });
    expect(result.css).toBe("");
    expect(result.issues).toEqual([]);
  });
});

describe("tokens.css and the engine", () => {
  it("read every layout variable with today's value as the fallback", () => {
    const defaults = DENSITY_SIZES.default;
    const corners = CORNER_RADII.default;
    // Whitespace as a formatter may lay it out, folded to single spaces.
    const compact = tokensCss.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")");
    for (const text of [
      `--spacing-row: var(${LAYOUT_VARS.row}, ${defaults.row})`,
      `--spacing-control: var(${LAYOUT_VARS.control}, ${defaults.control})`,
      `--spacing-bar: var(${LAYOUT_VARS.bar}, ${defaults.bar})`,
      `--radius-control: var(${LAYOUT_VARS.radiusControl}, ${corners.control})`,
      `--radius-panel: var(${LAYOUT_VARS.radiusPanel}, ${corners.panel})`,
      `--radius: ${corners.radius};`,
      `--text-ui-md: calc(0.8125rem * var(${LAYOUT_VARS.uiScale}, 1))`,
      `--font-sans: var(${LAYOUT_VARS.fontSans},`,
      `--font-mono: var(${LAYOUT_VARS.fontCode},`,
      "--spacing-touch: 2.75rem;",
    ]) {
      expect(compact, text).toContain(text);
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

describe("fonts", () => {
  it("quote families, write variables and keep weights", () => {
    const compiled = dark([
      theme({
        id: "typed",
        fonts: {
          code: "JetBrains Mono, monospace",
          sans: "'Inter', sans-serif",
          terminal: '"Fira Code", monospace',
          codeWeight: 500,
          terminalWeight: 600,
        },
      }),
    ]);
    expect(compiled.fonts).toEqual({
      code: '"JetBrains Mono", monospace',
      sans: '"Inter", sans-serif',
      terminal: '"Fira Code", monospace',
      codeWeight: 500,
      terminalWeight: 600,
    });
    expect(compiled.overrides[LAYOUT_VARS.fontCode]).toBe('"JetBrains Mono", monospace');
    expect(compiled.overrides[LAYOUT_VARS.fontSans]).toBe('"Inter", sans-serif');
    // The chrome follows the code face until set apart.
    expect(compiled.overrides[LAYOUT_VARS.fontChrome]).toBeUndefined();
    expect(compiled.vars[LAYOUT_VARS.fontChrome]).toBe('"JetBrains Mono", monospace');
  });

  it("refuse anything that is not a family list", () => {
    const compiled = dark([
      theme({
        id: "sneaky",
        fonts: { code: 'url("x.woff2")', chrome: "a;b", codeWeight: 450 as 400 },
      }),
    ]);
    expect(compiled.fonts).toEqual({});
    expect(compiled.overrides).toEqual({});
    expect(compiled.issues.map((issue) => issue.path).sort()).toEqual([
      "fonts.chrome",
      "fonts.code",
      "fonts.codeWeight",
    ]);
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

  it("write corners", () => {
    const compiled = dark([theme({ id: "boxy", layout: { corners: "square" } })]);
    expect(compiled.overrides).toEqual({
      "--radius": "0rem",
      "--ui-radius-control": "0rem",
      "--ui-radius-panel": "0rem",
    });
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
        layout: { uiScale: 3, density: "tiny" as "compact", corners: "blob" as "round" },
      }),
    ]);
    expect(compiled.layout).toEqual({ density: "default", corners: "default", uiScale: 1 });
    expect(compiled.issues).toHaveLength(3);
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
