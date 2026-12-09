import {
  THEME_TERMINAL_KEYS,
  type ThemeDensity,
  type ThemeEntry,
  type ThemeFontWeight,
  type ThemeFonts,
  type ThemeLayout,
  type ThemeScheme,
  type ThemeTerminal,
} from "@/protocol";
import { terminalThemes, type TerminalTheme } from "@/features/terminal/terminalThemes";

/**
 * Themes that ship with the app. Same shape as user themes in `themes.json`,
 * so the editor, export and duplicate treat them alike.
 *
 * tmuxde Dark and tmuxde Light are `theme/tokens.css` itself. They list no
 * colors and compile to no overrides. Their terminal blocks are the tmuxde
 * palettes of `terminalThemes.ts`, which mirror the tokens.
 *
 * The other built ins set every color token outright. They use no seeds and
 * no parent, so each compiles to exactly the values written here. Each one
 * follows its original palette. Where an original color misses a pair in
 * `CONTRAST_PAIRS`, the theme keeps its hue and moves only its lightness
 * until the pair passes. A comment names every such nudge.
 * `builtinThemes.contrast.test.ts` checks every pair. No built in sets
 * `monaco`. The editor theme follows the tokens.
 */

export const TMUXDE_DARK_ID = "tmuxdeDark";
export const TMUXDE_LIGHT_ID = "tmuxdeLight";

/** The theme each scheme falls back to. */
export const DEFAULT_THEME_IDS: Readonly<Record<ThemeScheme, string>> = {
  dark: TMUXDE_DARK_ID,
  light: TMUXDE_LIGHT_ID,
};

/** A palette without its display name, as a theme's `terminal` block. */
function terminalBlock(palette: TerminalTheme): ThemeTerminal {
  const block: ThemeTerminal = {};
  for (const key of THEME_TERMINAL_KEYS) {
    const value = palette[key];
    if (value !== undefined) block[key] = value;
  }
  return block;
}

/** Font lists that name only the faces `app/globals.css` bundles. */
const CASCADIA = '"Cascadia Code", "IBM Plex Mono", monospace';
const PLEX_MONO = '"IBM Plex Mono", "Cascadia Code", monospace';
const PLEX_SANS = '"IBM Plex Sans", sans-serif';

/**
 * A fonts block. The code face is also the chrome face. The terminal stays
 * on Cascadia Code, whose one variable file serves every weight. Code and
 * terminal take the same weight.
 */
function fonts(code: string, weight: ThemeFontWeight): ThemeFonts {
  return {
    chrome: { family: code },
    sans: { family: PLEX_SANS },
    code: { family: code, weight },
    terminal: { family: CASCADIA, weight },
  };
}

/** A layout block with today's density and UI scale and the given radius. */
function layout(radius: number, density: ThemeDensity = "default"): ThemeLayout {
  return { density, uiScale: 1, radius };
}

/** The tmuxde pair. Each names the other, so System mode can show them together. */
const tmuxdeDark: ThemeEntry = {
  id: TMUXDE_DARK_ID,
  name: "tmuxde Dark",
  scheme: "dark",
  pair: TMUXDE_LIGHT_ID,
  terminal: terminalBlock(terminalThemes.tmuxdeDark!),
};

const tmuxdeLight: ThemeEntry = {
  id: TMUXDE_LIGHT_ID,
  name: "tmuxde Light",
  scheme: "light",
  pair: TMUXDE_DARK_ID,
  terminal: terminalBlock(terminalThemes.tmuxdeLight!),
};

/**
 * Pure black surfaces, white text and bright marks. Structure comes from
 * lines, not fills: default lines read at 3.9:1 and control borders at
 * 10:1. The brand keeps the tmuxde green. The focus ring is orange, apart
 * from the brand and from text, at 11:1 on black.
 */
const highContrastDark: ThemeEntry = {
  id: "highContrastDark",
  name: "High Contrast Dark",
  scheme: "dark",
  colors: {
    "surface.base": "#000000",
    "surface.raised": "#000000",
    "surface.panel": "#000000",
    "surface.sunken": "#000000",
    "surface.inverse": "#ffffff",
    "surface.hover": "#2e2e2e",

    "line.subtle": "#3d3d3d",
    line: "#6b6b6b",
    "line.strong": "#9e9e9e",
    "line.control": "#b3b3b3",

    "text.strong": "#ffffff",
    text: "#ffffff",
    "text.muted": "#e0e0e0",
    "text.subtle": "#c7c7c7",
    "text.faint": "#a6a6a6",
    "text.inverse": "#000000",

    brand: "#a6e96b",
    "brand.hover": "#c3f59a",
    "brand.contrast": "#000000",
    "brand.subtle": "#1d3310",
    "brand.fill": "#a6e96b",

    "signal.done": "#a6e96b",
    "signal.blocked": "#ffd23f",
    "signal.stalled": "#5cdcff",
    "signal.failed": "#ff7a7a",
    "signal.agent": "#d0a8ff",
    // Each signal at 16% over black.
    "signal.done.surface": "#1b2511",
    "signal.blocked.surface": "#29220a",
    "signal.stalled.surface": "#0f2329",
    "signal.failed.surface": "#291414",
    "signal.agent.surface": "#211b29",

    "focus.ring": "#ffb224",
    "selection.background": "#a6e96b",
    "selection.foreground": "#000000",
    "scrollbar.thumb": "#8a8a8a",
    "scrollbar.thumbHover": "#c7c7c7",

    "syntax.prompt": "#a6e96b",
    "syntax.path": "#5cdcff",
    "syntax.value": "#b5f27f",
    "syntax.comment": "#b3b3b3",
    "syntax.keyword": "#d0a8ff",
    "syntax.flag": "#5cdcff",
    "syntax.added": "#8cf28c",
    "syntax.removed": "#ff8a8a",
    "syntax.function": "#ffe066",
    "syntax.type": "#5ef1c8",
    "syntax.number": "#ffb070",
    "syntax.constant": "#ffb070",
    "syntax.tag": "#ff8fb8",
    "syntax.attribute": "#9cdcfe",
    "syntax.operator": "#e6e6e6",
    "syntax.punctuation": "#d9d9d9",

    "diff.addedLine": "#0d2e10",
    "diff.removedLine": "#3a0e0e",
    "diff.addedText": "#3fd13f",
    "diff.removedText": "#ff4d4d",

    "graph.lane1": "#a6e96b",
    "graph.lane2": "#d0a8ff",
    "graph.lane3": "#5cdcff",
    "graph.lane4": "#ffd23f",
    "graph.lane5": "#ff7a7a",
    "graph.lane6": "#ffb070",
  },
  terminal: terminalBlock(terminalThemes.highContrastDark!),
  fonts: fonts(CASCADIA, 600),
  layout: layout(0, "comfortable"),
};

/**
 * Tokyo Night, night variant, with the names of folke's port. Sidebars,
 * menus and fields sit darker than the editor, as in the original.
 */
const TOKYO = {
  bg: "#1a1b26",
  bgDark: "#16161e",
  /** Field background of the original editor theme. */
  bgInput: "#14141b",
  /** The Moon variant's dark background, one step above the editor. */
  bgRaised: "#1e2030",
  bgHighlight: "#292e42",
  bgVisual: "#283457",
  /** Storm's dark background. */
  bgStorm: "#1f2335",
  selection: "#33467c",
  fgGutter: "#3b4261",
  terminalBlack: "#414868",
  dark3: "#545c7e",
  dark5: "#737aa2",
  fgDark: "#a9b1d6",
  fg: "#c0caf5",
  blue: "#7aa2f7",
  cyan: "#7dcfff",
  blue1: "#2ac3de",
  blue5: "#89ddff",
  /** A punctuation blue of the original editor theme. */
  bracket: "#9abdf5",
  magenta: "#bb9af7",
  orange: "#ff9e64",
  yellow: "#e0af68",
  green: "#9ece6a",
  green1: "#73daca",
  green2: "#41a6b5",
  red: "#f7768e",
  red1: "#db4b4b",
  /** Diff rows of folke's port: green2 and red1 at 25% over bg. */
  diffAdd: "#20303b",
  diffDelete: "#37222c",
} as const;

const tokyoNight: ThemeEntry = {
  id: "tokyoNight",
  name: "Tokyo Night",
  scheme: "dark",
  colors: {
    "surface.base": TOKYO.bg,
    "surface.raised": TOKYO.bgRaised,
    "surface.panel": TOKYO.bgDark,
    "surface.sunken": TOKYO.bgInput,
    "surface.inverse": TOKYO.fg,
    "surface.hover": TOKYO.bgHighlight,

    "line.subtle": TOKYO.bgStorm,
    line: TOKYO.bgHighlight,
    "line.strong": TOKYO.fgGutter,
    "line.control": TOKYO.terminalBlack,

    "text.strong": TOKYO.fg,
    text: TOKYO.fgDark,
    // Nudge: dark5 lifted from 3.9:1 to 4.5:1 on the raised surface.
    "text.muted": "#8087b0",
    "text.subtle": TOKYO.dark5,
    // Nudge: comment #565f89 lifted from 2.6:1 to 3:1 on the raised surface.
    "text.faint": "#616a95",
    "text.inverse": TOKYO.bg,

    brand: TOKYO.blue,
    // Blue one step lighter.
    "brand.hover": "#89b2ff",
    "brand.contrast": TOKYO.bgDark,
    "brand.subtle": TOKYO.bgVisual,
    "brand.fill": TOKYO.blue,

    "signal.done": TOKYO.green,
    "signal.blocked": TOKYO.yellow,
    "signal.stalled": TOKYO.cyan,
    "signal.failed": TOKYO.red,
    "signal.agent": TOKYO.magenta,
    // Each signal at 15% over bg.
    "signal.done.surface": "#2e3630",
    "signal.blocked.surface": "#383130",
    "signal.stalled.surface": "#293647",
    "signal.failed.surface": "#3b2936",
    "signal.agent.surface": "#322e45",

    "focus.ring": TOKYO.blue,
    "selection.background": TOKYO.selection,
    "selection.foreground": TOKYO.fg,
    "scrollbar.thumb": TOKYO.fgGutter,
    "scrollbar.thumbHover": TOKYO.dark3,

    "syntax.prompt": TOKYO.blue,
    "syntax.path": TOKYO.cyan,
    "syntax.value": TOKYO.green,
    // Nudge: comment #565f89 lifted from 2.8:1 to 3:1 on bg.
    "syntax.comment": "#5d6690",
    "syntax.keyword": TOKYO.magenta,
    "syntax.flag": TOKYO.yellow,
    "syntax.added": TOKYO.green,
    "syntax.removed": TOKYO.red,
    "syntax.function": TOKYO.blue,
    "syntax.type": TOKYO.blue1,
    "syntax.number": TOKYO.orange,
    "syntax.constant": TOKYO.orange,
    "syntax.tag": TOKYO.red,
    "syntax.attribute": TOKYO.green1,
    "syntax.operator": TOKYO.blue5,
    "syntax.punctuation": TOKYO.bracket,

    "diff.addedLine": TOKYO.diffAdd,
    "diff.removedLine": TOKYO.diffDelete,
    "diff.addedText": TOKYO.green2,
    "diff.removedText": TOKYO.red1,

    "graph.lane1": TOKYO.blue,
    "graph.lane2": TOKYO.magenta,
    "graph.lane3": TOKYO.cyan,
    "graph.lane4": TOKYO.green,
    "graph.lane5": TOKYO.orange,
    "graph.lane6": TOKYO.red,
  },
  terminal: terminalBlock(terminalThemes.tokyoNight!),
  fonts: fonts(CASCADIA, 500),
  layout: layout(1),
};

/**
 * Catppuccin Mocha, placed as its style guide says: base behind views,
 * mantle for panels and menus, crust for fields and code, surface0 for
 * cards, surface1 for hover, overlay2 for comments and braces, mauve as the
 * accent. Every original color passes, so nothing is nudged.
 */
const MOCHA = {
  pink: "#f5c2e7",
  mauve: "#cba6f7",
  red: "#f38ba8",
  maroon: "#eba0ac",
  peach: "#fab387",
  yellow: "#f9e2af",
  green: "#a6e3a1",
  teal: "#94e2d5",
  sky: "#89dceb",
  blue: "#89b4fa",
  lavender: "#b4befe",
  text: "#cdd6f4",
  subtext0: "#a6adc8",
  overlay2: "#9399b2",
  overlay1: "#7f849c",
  overlay0: "#6c7086",
  surface2: "#585b70",
  surface1: "#45475a",
  surface0: "#313244",
  base: "#1e1e2e",
  mantle: "#181825",
  crust: "#11111b",
} as const;

const catppuccinMocha: ThemeEntry = {
  id: "catppuccinMocha",
  name: "Catppuccin Mocha",
  scheme: "dark",
  colors: {
    "surface.base": MOCHA.base,
    "surface.raised": MOCHA.surface0,
    "surface.panel": MOCHA.mantle,
    "surface.sunken": MOCHA.crust,
    "surface.inverse": MOCHA.text,
    "surface.hover": MOCHA.surface1,

    "line.subtle": MOCHA.surface0,
    line: MOCHA.surface1,
    "line.strong": MOCHA.surface2,
    "line.control": MOCHA.overlay0,

    // Text 30% toward white, one step above body text for headings.
    "text.strong": "#dce2f7",
    text: MOCHA.text,
    "text.muted": MOCHA.subtext0,
    "text.subtle": MOCHA.overlay2,
    "text.faint": MOCHA.overlay1,
    "text.inverse": MOCHA.base,

    brand: MOCHA.mauve,
    // Mauve one step lighter.
    "brand.hover": "#d8b3ff",
    "brand.contrast": MOCHA.crust,
    // Mauve at 18% over base.
    "brand.subtle": "#3d3652",
    "brand.fill": MOCHA.mauve,

    "signal.done": MOCHA.green,
    "signal.blocked": MOCHA.yellow,
    "signal.stalled": MOCHA.sky,
    "signal.failed": MOCHA.red,
    "signal.agent": MOCHA.lavender,
    // Each signal at 15% over base.
    "signal.done.surface": "#323c3f",
    "signal.blocked.surface": "#3f3b41",
    "signal.stalled.surface": "#2e3a4a",
    "signal.failed.surface": "#3e2e40",
    "signal.agent.surface": "#34364d",

    "focus.ring": MOCHA.mauve,
    // Overlay 2 at 30% over base, as the style guide sets the selection.
    "selection.background": "#414356",
    "selection.foreground": MOCHA.text,
    "scrollbar.thumb": MOCHA.surface2,
    "scrollbar.thumbHover": MOCHA.overlay0,

    "syntax.prompt": MOCHA.mauve,
    "syntax.path": MOCHA.blue,
    "syntax.value": MOCHA.green,
    "syntax.comment": MOCHA.overlay2,
    "syntax.keyword": MOCHA.mauve,
    "syntax.flag": MOCHA.maroon,
    "syntax.added": MOCHA.green,
    "syntax.removed": MOCHA.red,
    "syntax.function": MOCHA.blue,
    "syntax.type": MOCHA.yellow,
    "syntax.number": MOCHA.peach,
    "syntax.constant": MOCHA.peach,
    "syntax.tag": MOCHA.blue,
    "syntax.attribute": MOCHA.teal,
    "syntax.operator": MOCHA.sky,
    "syntax.punctuation": MOCHA.overlay2,

    // The done and failed surfaces.
    "diff.addedLine": "#323c3f",
    "diff.removedLine": "#3e2e40",
    "diff.addedText": MOCHA.green,
    "diff.removedText": MOCHA.red,

    "graph.lane1": MOCHA.mauve,
    "graph.lane2": MOCHA.blue,
    "graph.lane3": MOCHA.green,
    "graph.lane4": MOCHA.peach,
    "graph.lane5": MOCHA.pink,
    "graph.lane6": MOCHA.teal,
  },
  terminal: terminalBlock(terminalThemes.catppuccin!),
  fonts: fonts(CASCADIA, 500),
  // The old round corners: 0.875rem base, 0.5rem controls and 0.75rem
  // panels. 1.4 gives 0.875rem, 0.525rem and 0.7rem, the nearest one scale.
  layout: layout(1.4),
};

/**
 * Nord: Polar Night surfaces, Snow Storm text, Frost accents and Aurora
 * signals. Fields and code sit a step below nord0, cards and menus a step
 * above it. Aurora red and purple are dim on Polar Night, so the signals
 * that read as text are nudged. Lanes, diff highlights and keywords keep
 * the originals where they pass.
 */
const NORD = {
  nord0: "#2e3440",
  nord1: "#3b4252",
  nord2: "#434c5e",
  nord3: "#4c566a",
  nord4: "#d8dee9",
  nord6: "#eceff4",
  nord7: "#8fbcbb",
  nord8: "#88c0d0",
  nord9: "#81a1c1",
  nord11: "#bf616a",
  nord12: "#d08770",
  nord13: "#ebcb8b",
  nord14: "#a3be8c",
  nord15: "#b48ead",
  /** The brighter comment color of Nord's editor themes. */
  comment: "#616e88",
  /** nord0 one step darker. */
  sunken: "#292e39",
  /** Steps from nord0 toward nord1. */
  raised: "#313744",
  panel: "#343a47",
  divider: "#353b49",
} as const;

/** Nudge: nord11 lifted from 2.8:1 to 4.5:1 on the panel. */
const NORD_RED = "#eb8991";

const nord: ThemeEntry = {
  id: "nord",
  name: "Nord",
  scheme: "dark",
  colors: {
    "surface.base": NORD.nord0,
    "surface.raised": NORD.raised,
    "surface.panel": NORD.panel,
    "surface.sunken": NORD.sunken,
    "surface.inverse": NORD.nord6,
    "surface.hover": NORD.nord2,

    "line.subtle": NORD.divider,
    line: NORD.nord1,
    "line.strong": NORD.nord2,
    "line.control": NORD.nord3,

    "text.strong": NORD.nord6,
    text: NORD.nord4,
    // nord4 25% toward nord0.
    "text.muted": "#aeb4bf",
    // Nudge: the comment color lifted from 2.2:1 to 4:1 on the panel, above faint.
    "text.subtle": "#8c9ab5",
    // Nudge: nord3 lifted from 1.5:1 to 3:1 on the panel.
    "text.faint": "#7a859a",
    "text.inverse": NORD.nord0,

    brand: NORD.nord8,
    // nord8 one step lighter.
    "brand.hover": "#95cddd",
    "brand.contrast": NORD.nord0,
    // nord8 at 12% over nord0.
    "brand.subtle": "#394551",
    "brand.fill": NORD.nord8,

    "signal.done": NORD.nord14,
    "signal.blocked": NORD.nord13,
    // Nudge: nord9 lifted from 4.2:1 to 4.5:1 on the panel.
    "signal.stalled": "#88a8c8",
    "signal.failed": NORD_RED,
    // Nudge: nord15 lifted from 4.0:1 to 4.5:1 on the panel.
    "signal.agent": "#c099b8",
    // Each signal at 10% over the sunken surface, so its text reads on it.
    "signal.done.surface": "#353c41",
    "signal.blocked.surface": "#3c3e41",
    "signal.stalled.surface": "#323a47",
    "signal.failed.surface": "#3c3742",
    "signal.agent.surface": "#383946",

    "focus.ring": NORD.nord8,
    "selection.background": NORD.nord3,
    "selection.foreground": NORD.nord6,
    "scrollbar.thumb": NORD.nord3,
    "scrollbar.thumbHover": NORD.comment,

    "syntax.prompt": NORD.nord8,
    "syntax.path": NORD.nord8,
    "syntax.value": NORD.nord14,
    // Nudge: the comment color lifted from 2.4:1 to 3:1 on nord0.
    "syntax.comment": "#717e99",
    "syntax.keyword": NORD.nord9,
    "syntax.flag": NORD.nord7,
    "syntax.added": NORD.nord14,
    "syntax.removed": NORD_RED,
    "syntax.function": NORD.nord8,
    "syntax.type": NORD.nord7,
    // Nudge: nord15 lifted from 4.4:1 to 4.5:1 on nord0.
    "syntax.number": "#b892b1",
    "syntax.constant": NORD.nord9,
    "syntax.tag": NORD.nord9,
    "syntax.attribute": NORD.nord7,
    "syntax.operator": NORD.nord9,
    "syntax.punctuation": NORD.nord6,

    // The done and failed surfaces.
    "diff.addedLine": "#353c41",
    "diff.removedLine": "#3c3742",
    "diff.addedText": NORD.nord14,
    "diff.removedText": NORD.nord11,

    "graph.lane1": NORD.nord8,
    "graph.lane2": NORD.nord15,
    "graph.lane3": NORD.nord14,
    "graph.lane4": NORD.nord13,
    "graph.lane5": NORD.nord12,
    "graph.lane6": NORD.nord11,
  },
  terminal: terminalBlock(terminalThemes.nord!),
  fonts: fonts(CASCADIA, 500),
  layout: layout(1),
};

/**
 * Solarized Light: base3 paper, base2 highlights, base02 ink. Solarized
 * keeps text and accents soft, and most fall under 4.5:1 on base3. Each
 * accent gets one darker ink, its hue kept and its lightness lowered until
 * it reads at 4.5:1 on base2. Brand, signals and syntax use the inks. The
 * original accents stay where they pass: brand fill, diff highlights and
 * graph lanes.
 */
const SOLARIZED = {
  base02: "#073642",
  base00: "#657b83",
  base1: "#93a1a1",
  base2: "#eee8d5",
  base3: "#fdf6e3",
  blue: "#268bd2",
  magenta: "#d33682",
  red: "#dc322f",
  green: "#859900",
  /** base3 40% toward white, one step above the page. */
  raised: "#fefaee",
  /** Halfway from base3 to base2. */
  sunken: "#f6efdc",
  /** base2 darkened in steps. */
  hover: "#d9d2bc",
  divider: "#e6dfcb",
  line: "#ddd6c1",
  lineStrong: "#cdc5b0",
  /** The warm yellow that Solarized Light editor themes give selected rows. */
  selection: "#dfca88",
} as const;

/** Nudges: each accent darkened to 4.5:1 on base2. Originals read 2.6 to 3.8:1. */
const SOLARIZED_INK = {
  blue: "#006baf",
  cyan: "#00746d",
  green: "#5d6e00",
  yellow: "#895f00",
  orange: "#ba3b00",
  magenta: "#c12073",
  violet: "#5b5fb0",
  red: "#cb1b1f",
} as const;

const solarizedLight: ThemeEntry = {
  id: "solarizedLight",
  name: "Solarized Light",
  scheme: "light",
  colors: {
    "surface.base": SOLARIZED.base3,
    "surface.raised": SOLARIZED.raised,
    "surface.panel": SOLARIZED.base2,
    "surface.sunken": SOLARIZED.sunken,
    "surface.inverse": SOLARIZED.base02,
    "surface.hover": SOLARIZED.hover,

    "line.subtle": SOLARIZED.divider,
    line: SOLARIZED.line,
    "line.strong": SOLARIZED.lineStrong,
    "line.control": SOLARIZED.base1,

    "text.strong": SOLARIZED.base02,
    // Nudge: body text is base00, 3.6:1 on base2. Here base01 a step darker.
    text: "#475d64",
    // Nudge: base01 darkened from 4.4:1 to 4.5:1 on base2.
    "text.muted": "#546a71",
    "text.subtle": SOLARIZED.base00,
    // Nudge: base1 darkened from 2.2:1 to 3:1 on base2.
    "text.faint": "#798686",
    "text.inverse": SOLARIZED.base3,

    brand: SOLARIZED_INK.blue,
    // The blue ink one step darker.
    "brand.hover": "#00599c",
    "brand.contrast": SOLARIZED.base3,
    // Blue at 12% over base3.
    "brand.subtle": "#e3e9e1",
    "brand.fill": SOLARIZED.blue,

    "signal.done": SOLARIZED_INK.green,
    "signal.blocked": SOLARIZED_INK.yellow,
    "signal.stalled": SOLARIZED_INK.cyan,
    "signal.failed": SOLARIZED_INK.red,
    "signal.agent": SOLARIZED_INK.violet,
    // Each original accent at 9% over base3.
    "signal.done.surface": "#f2eecf",
    "signal.blocked.surface": "#f7eccf",
    "signal.stalled.surface": "#eaeedc",
    "signal.failed.surface": "#fae4d3",
    "signal.agent.surface": "#f0eae0",

    "focus.ring": SOLARIZED_INK.blue,
    "selection.background": SOLARIZED.selection,
    "selection.foreground": SOLARIZED.base02,
    "scrollbar.thumb": SOLARIZED.lineStrong,
    "scrollbar.thumbHover": SOLARIZED.base1,

    "syntax.prompt": SOLARIZED_INK.blue,
    "syntax.path": SOLARIZED_INK.blue,
    "syntax.value": SOLARIZED_INK.cyan,
    // Nudge: base1 darkened from 2.5:1 to 3:1 on base3.
    "syntax.comment": "#7d8b8b",
    "syntax.keyword": SOLARIZED_INK.green,
    "syntax.flag": SOLARIZED_INK.orange,
    "syntax.added": SOLARIZED_INK.green,
    "syntax.removed": SOLARIZED_INK.red,
    "syntax.function": SOLARIZED_INK.blue,
    "syntax.type": SOLARIZED_INK.yellow,
    "syntax.number": SOLARIZED_INK.magenta,
    "syntax.constant": SOLARIZED_INK.violet,
    "syntax.tag": SOLARIZED_INK.blue,
    "syntax.attribute": SOLARIZED_INK.yellow,
    "syntax.operator": SOLARIZED_INK.green,
    // The muted text color.
    "syntax.punctuation": "#546a71",

    // The done and failed surfaces.
    "diff.addedLine": "#f2eecf",
    "diff.removedLine": "#fae4d3",
    "diff.addedText": SOLARIZED.green,
    "diff.removedText": SOLARIZED.red,

    "graph.lane1": SOLARIZED.blue,
    "graph.lane2": SOLARIZED.magenta,
    // Nudges: cyan, yellow and green darkened from just under 3:1 to 3:1 on base3.
    "graph.lane3": "#1c9990",
    "graph.lane4": "#af8300",
    "graph.lane5": SOLARIZED.red,
    "graph.lane6": "#7f9300",
  },
  terminal: terminalBlock(terminalThemes.solarizedLight!),
  fonts: fonts(PLEX_MONO, 500),
  layout: layout(1),
};

/**
 * Every built in theme, the tmuxde pair first. Each must pass every pair in
 * `CONTRAST_PAIRS`.
 */
export const BUILTIN_THEMES: readonly ThemeEntry[] = [
  tmuxdeDark,
  tmuxdeLight,
  highContrastDark,
  tokyoNight,
  catppuccinMocha,
  nord,
  solarizedLight,
];

const BY_ID = new Map(BUILTIN_THEMES.map((theme) => [theme.id, theme]));

export function isBuiltinThemeId(id: string): boolean {
  return BY_ID.has(id);
}

/** The built in theme with this id, or undefined. */
export function builtinTheme(id: string): ThemeEntry | undefined {
  return BY_ID.get(id);
}

/**
 * True for the tmuxde pair. Their terminal blocks equal the palette derived
 * from `tokens.css`, so a theme that extends one gets a palette that follows
 * its own colors instead of the pinned tmuxde values.
 */
export function isTmuxdeThemeId(id: string): boolean {
  return id === TMUXDE_DARK_ID || id === TMUXDE_LIGHT_ID;
}
