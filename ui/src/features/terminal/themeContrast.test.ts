import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CONTRAST_PAIRS, tokenByKey } from "@/features/theming/tokenRegistry";
import { contrastRatio, inGamut, parseColor, toHex, type Oklch } from "@/shared/color";
import { terminalThemes, type TerminalTheme } from "./terminalThemes";

/**
 * Every foreground/background pair in the design system, checked against WCAG.
 *
 * ## Why this is a unit test and not a screenshot
 *
 * The tokens are the source of truth, and a contrast failure is a property of
 * two numbers — not of a rendered page. Parsing the CSS and doing the maths
 * catches a bad value the moment somebody edits it, in the fast suite, with a
 * message naming the exact pair. A visual check would catch the same thing
 * later, more slowly, and only on the pages that happen to use it.
 *
 * ## The hazard this exists for
 *
 * The site's brand is `oklch(0.8627 0.1721 132.3)` — L = 0.86. On a white
 * surface that is **1.39:1** as text or a border. The site never hits it
 * because the site is dark-only; the app has a theme toggle, so the port had
 * to define `--brand` twice. This test is what stops someone "simplifying"
 * that back to one value.
 *
 * ## Why the pairs are written out
 *
 * The app once also had a shadcn alias layer (`--background`, `--primary`,
 * `--accent`, `--destructive` and their `-foreground` partners) that pointed
 * at these tokens. One literal in it, the destructive text colour, sat at
 * 2.72:1 in dark mode for as long as the reader skipped that block. The layer
 * is gone. Feature code reads the semantic tokens, and every fill that takes
 * text of its own is listed by name in `FILLED` below.
 *
 * ## Where the pairs and the maths live
 *
 * The colour maths is `shared/color.ts`, shared with themes, xterm and
 * Monaco. The pairs below are the floor. `tokenRegistry.ts` lists them, plus
 * pairs for newer tokens, as `CONTRAST_PAIRS`, which the theme editor's
 * contrast report reads. The last tests here check both lists.
 *
 * ## What is known-failing and not asserted
 *
 * - `--line` on the surfaces: 1.41:1 light, 1.31:1 dark, against the 3:1
 *   floor WCAG 1.4.11 sets for a control boundary. Control borders read
 *   `--line-control`, which a theme can raise to 3:1 without a darker
 *   `--line` for every divider in the app. The default keeps today's
 *   `--line-strong`, so it is not asserted either.
 * - The named xterm palettes in `terminalThemes.ts`. They are reproductions
 *   (Dracula, Solarized, …); "correct" there means faithful to the original,
 *   and several originals fail. Changing them would make the themes wrong in
 *   a different way. The two tmuxde palettes are ours and are checked at the
 *   end.
 */

const CSS = readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../theme/tokens.css"),
  "utf8",
);

/** The text of one declaration block, selected by its opening selector. */
function block(selector: string): string {
  const start = CSS.indexOf(selector);
  expect(start, `${selector} block not found`).toBeGreaterThan(-1);
  const open = CSS.indexOf("{", start);
  const close = CSS.indexOf("\n}", open);
  return CSS.slice(open, close).replace(/\/\*[\s\S]*?\*\//g, "");
}

/**
 * Read one scheme's colour tokens.
 *
 * A token defined as `var(...)`, such as `--term-prompt`, takes the value of
 * the token it points at in the same block, as the browser resolves it.
 * Values that are not colours, such as shadows, are left out.
 */
function scheme(selector: string): Record<string, Oklch> {
  const raw = new Map<string, string>();
  for (const m of block(selector).matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
    raw.set(m[1]!, m[2]!.trim());
  }
  const resolve = (value: string, depth = 0): Oklch | null => {
    const alias = /^var\(\s*(--[\w-]+)\s*\)$/.exec(value);
    if (!alias) return parseColor(value);
    const target = raw.get(alias[1]!);
    return target === undefined || depth > 8 ? null : resolve(target, depth + 1);
  };
  const out: Record<string, Oklch> = {};
  for (const [name, value] of raw) {
    const colour = resolve(value);
    if (colour) out[name] = colour;
  }
  return out;
}

/**
 * Layer 2, the `@theme inline` block: utility name -> the token it reads.
 * Every utility colour has to land on a token both schemes declare.
 */
function utilityRefs(): Record<string, string> {
  const refs: Record<string, string> = {};
  for (const m of block("@theme inline {").matchAll(
    /(--color-[\w-]+):\s*var\(\s*(--[\w-]+)\s*\)/g,
  )) {
    refs[m[1]!] = m[2]!;
  }
  return refs;
}

/** The CSS variable behind a registry key. */
function cssVarOf(key: string): string {
  const token = tokenByKey(key);
  expect(token, `${key} is not in the token registry`).toBeDefined();
  return token!.cssVar;
}

/** Names of every custom property one scheme block declares, literal or not. */
function declared(selector: string): Set<string> {
  return new Set([...block(selector).matchAll(/(--[\w-]+):/g)].map((m) => m[1]!));
}

const SURFACES = [
  "--surface-base",
  "--surface-raised",
  "--surface-panel",
  "--surface-sunken",
] as const;

/**
 * Body text and anything load-bearing needs 4.5:1. `--text-subtle` and
 * `--text-faint` are, by name and by use, secondary and decorative — timestamps,
 * placeholder hints, disabled labels — so they are held to the 3:1 large-text
 * and non-text floor rather than being either over-promised or unchecked.
 */
const AA_NORMAL = 4.5;
const AA_LARGE = 3;

const FOREGROUNDS: [string, number][] = [
  ["--text-strong", AA_NORMAL],
  ["--text", AA_NORMAL],
  ["--text-muted", AA_NORMAL],
  ["--text-subtle", AA_LARGE],
  ["--text-faint", AA_LARGE],
  ["--brand", AA_NORMAL],
  ["--brand-hover", AA_NORMAL],
  ["--signal-done", AA_NORMAL],
  ["--signal-blocked", AA_NORMAL],
  ["--signal-stalled", AA_NORMAL],
  ["--signal-failed", AA_NORMAL],
  ["--signal-agent", AA_NORMAL],
];

/**
 * Fills that carry text of their own: the text token, then the fill. The
 * brand button, the inverse surface, the failed fill and the solid signal
 * dots and chips that take near black text.
 */
const FILLED: [string, string][] = [
  ["--brand-contrast", "--brand"],
  ["--text-inverse", "--surface-inverse"],
  ["--text-strong", "--surface-hover"],
  ["--text-inverse", "--signal-failed"],
  ["--surface-base", "--signal-done"],
  ["--surface-base", "--signal-blocked"],
  ["--surface-base", "--signal-stalled"],
];

const SIGNALS = [
  "--signal-done",
  "--signal-blocked",
  "--signal-stalled",
  "--signal-failed",
  "--signal-agent",
] as const;

describe.each([
  ["light", ":root {"],
  ["dark", ".dark {"],
])("the %s scheme", (name, selector) => {
  const tokens = scheme(selector);

  it("declares every token the other scheme does", () => {
    const other = scheme(name === "light" ? ".dark {" : ":root {");
    // Symmetric difference must be empty. A token defined in one scheme only
    // inherits the other's value, which is how a dark-only colour ends up on a
    // white page.
    expect(Object.keys(tokens).sort()).toEqual(Object.keys(other).sort());
  });

  it.each(SURFACES)("is readable on %s", (surface) => {
    const bg = tokens[surface];
    expect(bg, `${surface} missing from the ${name} scheme`).toBeDefined();

    for (const [fg, need] of FOREGROUNDS) {
      const colour = tokens[fg];
      expect(colour, `${fg} missing from the ${name} scheme`).toBeDefined();
      const ratio = contrastRatio(colour!, bg!);
      expect(
        ratio,
        `${fg} on ${surface} is ${ratio.toFixed(2)}:1, needs ${need}:1`,
      ).toBeGreaterThanOrEqual(need);
    }
  });

  it("puts readable text on every filled brand and signal surface", () => {
    for (const [fg, bg] of FILLED) {
      const ratio = contrastRatio(tokens[fg]!, tokens[bg]!);
      expect(ratio, `${fg} on ${bg} is ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(AA_NORMAL);
    }
  });

  it("puts readable signal text on its own tinted surface", () => {
    // Banners, badges and the kit's danger button draw a signal colour on
    // its `-surface` tint.
    for (const signal of SIGNALS) {
      const ratio = contrastRatio(tokens[signal]!, tokens[`${signal}-surface`]!);
      expect(
        ratio,
        `${signal} on ${signal}-surface is ${ratio.toFixed(2)}:1`,
      ).toBeGreaterThanOrEqual(AA_NORMAL);
    }
  });

  it("shows the hover and focus fill on every surface, menus included", () => {
    // The hover fill once matched the menu panel itself. Keyboard focus in
    // every menu measured 1.00:1 and vanished.
    const fill = tokens["--surface-hover"]!;
    const menu = contrastRatio(fill, tokens["--surface-panel"]!);
    expect(
      menu,
      `--surface-hover on --surface-panel is ${menu.toFixed(2)}:1`,
    ).toBeGreaterThanOrEqual(1.2);
    for (const surface of SURFACES) {
      const ratio = contrastRatio(fill, tokens[surface]!);
      expect(
        ratio,
        `--surface-hover on ${surface} is ${ratio.toFixed(2)}:1`,
      ).toBeGreaterThanOrEqual(1.1);
    }
  });

  it("stays inside the sRGB gamut", () => {
    // An out-of-gamut oklch value is silently clipped by the browser, which
    // changes both the hue and the contrast — so a ratio computed from the
    // written numbers would be a ratio nobody ever sees.
    for (const [token, colour] of Object.entries(tokens)) {
      expect(inGamut(colour), `${token} clips outside sRGB`).toBe(true);
    }
  });

  it("passes every pair in the token registry", () => {
    // The theme editor's report reads the same list, so what passes here is
    // what a user sees as passing.
    const failures = CONTRAST_PAIRS.flatMap(({ foreground, background, minimum }) => {
      const fg = tokens[cssVarOf(foreground)];
      const bg = tokens[cssVarOf(background)];
      if (!fg || !bg) return [`${foreground} on ${background}: token missing`];
      const ratio = contrastRatio(fg, bg);
      return ratio >= minimum
        ? []
        : [`${foreground} on ${background} is ${ratio.toFixed(2)}:1, needs ${minimum}:1`];
    });
    expect(failures).toEqual([]);
  });
});

describe("the token registry", () => {
  it("lists every pair this file asserts, at the same floor", () => {
    // The pairs above are the floor. Dropping one from the registry would
    // hide it from the theme editor's report.
    const listed = new Map(
      CONTRAST_PAIRS.map((pair) => [
        `${cssVarOf(pair.foreground)} on ${cssVarOf(pair.background)}`,
        pair.minimum,
      ]),
    );
    const floor: [string, string, number][] = [
      ...SURFACES.flatMap((surface) =>
        FOREGROUNDS.map(([fg, need]): [string, string, number] => [fg, surface, need]),
      ),
      ...FILLED.map(([fg, bg]): [string, string, number] => [fg, bg, AA_NORMAL]),
      ...SIGNALS.map((signal): [string, string, number] => [
        signal,
        `${signal}-surface`,
        AA_NORMAL,
      ]),
      ["--surface-hover", "--surface-panel", 1.2],
      ...SURFACES.map((surface): [string, string, number] => ["--surface-hover", surface, 1.1]),
    ];
    for (const [fg, bg, need] of floor) {
      const minimum = listed.get(`${fg} on ${bg}`);
      expect(minimum, `${fg} on ${bg} is not in CONTRAST_PAIRS`).toBeDefined();
      expect(minimum!, `${fg} on ${bg}`).toBeGreaterThanOrEqual(need);
    }
  });
});

describe("the utility layer", () => {
  it("maps every colour utility onto a token both schemes declare", () => {
    // A utility that reads a token only one scheme declares inherits the
    // other scheme's value, or nothing at all.
    const light = declared(":root {");
    const dark = declared(".dark {");
    for (const [utility, token] of Object.entries(utilityRefs())) {
      expect(light.has(token) && dark.has(token), `${utility} -> ${token}`).toBe(true);
    }
  });

  it("brings back no shadcn alias", () => {
    // The alias layer pointed old names at these tokens, and one literal in
    // it went unchecked. Features read the semantic names instead.
    for (const name of ["--background", "--foreground", "--primary", "--accent", "--destructive"]) {
      expect(CSS, `${name} is declared again`).not.toMatch(new RegExp(`${name}:`));
    }
  });
});

describe("the brand hazard specifically", () => {
  it("does not use the site's bright green as light-mode text", () => {
    const light = scheme(":root {");
    const dark = scheme(".dark {");

    // The site's value, verbatim. If light mode ever adopts it for --brand,
    // this fails with the number that makes the problem obvious.
    expect(dark["--brand"]!.l).toBeCloseTo(0.8627, 3);
    expect(light["--brand"]!.l).toBeLessThan(0.6);

    const asText = contrastRatio(dark["--brand"]!, light["--surface-raised"]!);
    expect(asText).toBeLessThan(2); // documents *why* the two differ
  });

  it("keeps the bright green available for fills in both schemes", () => {
    const light = scheme(":root {");
    const dark = scheme(".dark {");
    expect(light["--brand-fill"]!.l).toBeCloseTo(0.8627, 3);
    expect(dark["--brand-fill"]!.l).toBeCloseTo(0.8627, 3);

    // And that a fill is usable: dark text on it, in both schemes.
    const fill = contrastRatio(light["--surface-inverse"]!, light["--brand-fill"]!);
    expect(fill).toBeGreaterThanOrEqual(AA_NORMAL);
  });
});

/** sRGB channel bytes, the way the browser paints an oklch token. */
function toBytes(c: Oklch): number[] {
  return hexBytes(toHex(c));
}

function hexBytes(hex: string): number[] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

function hexContrast(fg: string, bg: string): number {
  return contrastRatio(parseColor(fg)!, parseColor(bg)!);
}

type Ansi = Exclude<keyof TerminalTheme, "name" | "selectionForeground">;

/** Theme keys that are the same app token in both schemes. */
const SHARED_TOKENS: [Ansi, string][] = [
  ["background", "--surface-base"],
  ["foreground", "--text"],
  ["cursor", "--brand"],
  ["cursorAccent", "--brand-contrast"],
  ["selectionBackground", "--brand"],
  ["red", "--signal-failed"],
  ["green", "--signal-done"],
  ["yellow", "--signal-blocked"],
  ["magenta", "--signal-agent"],
  ["cyan", "--signal-stalled"],
  ["brightBlack", "--text-subtle"],
];

const PALETTES = [
  {
    name: "dark",
    key: "tmuxdeDark",
    selector: ".dark {",
    tokens: [
      ["black", "--line"],
      ["white", "--text"],
      ["brightGreen", "--brand-hover"],
      ["brightWhite", "--text-strong"],
    ] as [Ansi, string][],
    // Nearest the background. A surface, not text.
    surfaces: ["black"] as Ansi[],
    // tmux writes black text on green for its status line and on yellow for
    // copy mode.
    ink: "black" as Ansi,
  },
  {
    name: "light",
    key: "tmuxdeLight",
    selector: ":root {",
    tokens: [
      ["black", "--text"],
      ["white", "--line-subtle"],
      ["brightWhite", "--surface-raised"],
    ] as [Ansi, string][],
    surfaces: ["white", "brightWhite"] as Ansi[],
    // Badges written for dark terminals put white text on colour.
    ink: "white" as Ansi,
  },
];

const ANSI: Ansi[] = [
  "foreground",
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
];

describe.each(PALETTES)("the tmuxde $name terminal palette", (palette) => {
  const theme = terminalThemes[palette.key]!;
  const tokens = scheme(palette.selector);

  it.each([...SHARED_TOKENS, ...palette.tokens])("paints %s as %s", (key, token) => {
    const want = toBytes(tokens[token]!);
    const got = hexBytes(theme[key]);
    // One step of rounding either way, so float error is not a failure.
    got.forEach((byte, i) =>
      expect(Math.abs(byte - want[i]!), `${key} ${theme[key]} vs ${token}`).toBeLessThanOrEqual(1),
    );
  });

  const text = ANSI.filter((key) => !palette.surfaces.includes(key));

  // At 4.5:1 xterm's `minimumContrastRatio` never has to shift a colour, so
  // what is drawn is what was chosen.
  it.each(text)("is readable as %s text on the background", (key) => {
    const ratio = hexContrast(theme[key], theme.background);
    expect(ratio, `${key} is ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(AA_NORMAL);
  });

  it.each(text.filter((key) => key !== "brightBlack"))(
    `puts readable ${palette.ink} text on %s`,
    (key) => {
      const ratio = hexContrast(theme[palette.ink], theme[key]);
      expect(ratio, `${palette.ink} on ${key} is ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(
        AA_NORMAL,
      );
    },
  );

  it("keeps selected text and the cursor readable", () => {
    expect(theme.selectionForeground).toBe(theme.cursorAccent);
    expect(
      hexContrast(theme.selectionForeground!, theme.selectionBackground),
    ).toBeGreaterThanOrEqual(AA_NORMAL);
    expect(hexContrast(theme.cursorAccent, theme.cursor)).toBeGreaterThanOrEqual(AA_NORMAL);
  });
});
