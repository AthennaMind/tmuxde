/**
 * Every themable token, once.
 *
 * The public key (`surface.panel`) is the stable name themes use in
 * `themes.json`. The CSS variable (`--surface-panel`) is internal and may be
 * renamed, so only this file maps one to the other. `tokenRegistry.test.ts`
 * checks this list and `theme/tokens.css` stay in sync both ways.
 */

export type TokenKind = "color" | "shadow";

export type TokenGroupId =
  | "surfaces"
  | "lines"
  | "text"
  | "brand"
  | "signals"
  | "interaction"
  | "syntax"
  | "diff"
  | "graph"
  | "elevation";

export interface TokenGroup {
  id: TokenGroupId;
  label: string;
  description: string;
}

export interface ThemeToken {
  /** Public name in theme files, such as `surface.panel`. */
  key: string;
  /** CSS custom property in `tokens.css`, such as `--surface-panel`. */
  cssVar: string;
  group: TokenGroupId;
  label: string;
  description: string;
  kind: TokenKind;
}

/** A foreground drawn on a background, with its WCAG floor. Keys, not CSS names. */
export interface ContrastPair {
  foreground: string;
  background: string;
  minimum: number;
}

/** Editor order. */
export const TOKEN_GROUPS: readonly TokenGroup[] = [
  { id: "surfaces", label: "Surfaces", description: "Backgrounds of the page, panels and fields." },
  { id: "lines", label: "Lines", description: "Borders and dividers." },
  { id: "text", label: "Text", description: "Text from headings down to hints." },
  { id: "brand", label: "Brand", description: "The accent color and text on it." },
  { id: "signals", label: "Signals", description: "State colors and their tinted surfaces." },
  {
    id: "interaction",
    label: "Interaction",
    description: "Focus ring, text selection and scrollbars.",
  },
  {
    id: "syntax",
    label: "Syntax",
    description: "Code, diff and file icon colors. New roles follow an older role until set.",
  },
  { id: "diff", label: "Diff", description: "Added and removed lines in diffs." },
  { id: "graph", label: "Graph", description: "Lane colors of the commit graph." },
  { id: "elevation", label: "Elevation", description: "Shadows under cards and overlays." },
];

function color(
  group: TokenGroupId,
  key: string,
  cssVar: string,
  label: string,
  description: string,
): ThemeToken {
  return { key, cssVar, group, label, description, kind: "color" };
}

const SIGNALS = [
  ["done", "Done", "Success, finished work and added counts."],
  ["blocked", "Blocked", "Waiting and warning states."],
  ["stalled", "Stalled", "Idle and informational states."],
  ["failed", "Failed", "Errors and destructive actions."],
  ["agent", "Agent", "Agent activity."],
] as const;

export const THEME_TOKENS: readonly ThemeToken[] = [
  color("surfaces", "surface.base", "--surface-base", "Base", "Page background behind every view."),
  color("surfaces", "surface.raised", "--surface-raised", "Raised", "Cards and secondary buttons."),
  color("surfaces", "surface.panel", "--surface-panel", "Panel", "Menus, panels and hunk headers."),
  color("surfaces", "surface.sunken", "--surface-sunken", "Sunken", "Fields, code and gutters."),
  color(
    "surfaces",
    "surface.inverse",
    "--surface-inverse",
    "Inverse",
    "A fill that flips the scheme.",
  ),
  color(
    "surfaces",
    "surface.hover",
    "--surface-hover",
    "Hover",
    "Fill of a hovered, focused or selected row.",
  ),

  color("lines", "line.subtle", "--line-subtle", "Subtle line", "Faint dividers inside a panel."),
  color("lines", "line", "--line", "Line", "Default borders and dividers."),
  color("lines", "line.strong", "--line-strong", "Strong line", "Borders of panels and overlays."),
  color(
    "lines",
    "line.control",
    "--line-control",
    "Control border",
    "Border of fields, selects and secondary buttons. Raise it to reach 3:1.",
  ),

  color("text", "text.strong", "--text-strong", "Strong text", "Headings and emphasis."),
  color("text", "text", "--text", "Text", "Body text."),
  color("text", "text.muted", "--text-muted", "Muted text", "Secondary labels and icons."),
  color("text", "text.subtle", "--text-subtle", "Subtle text", "Hints and timestamps. Needs 3:1."),
  color(
    "text",
    "text.faint",
    "--text-faint",
    "Faint text",
    "Placeholders and disabled labels. Needs 3:1.",
  ),
  color(
    "text",
    "text.inverse",
    "--text-inverse",
    "Inverse text",
    "Text on inverse and failed fills.",
  ),

  color(
    "brand",
    "brand",
    "--brand",
    "Brand",
    "Links, active marks and the primary button. Needs 4.5:1 as text.",
  ),
  color("brand", "brand.hover", "--brand-hover", "Brand hover", "Primary button on hover."),
  color("brand", "brand.contrast", "--brand-contrast", "Brand contrast", "Text on a brand fill."),
  color(
    "brand",
    "brand.subtle",
    "--brand-subtle",
    "Brand subtle",
    "Quiet brand tint behind items.",
  ),
  color(
    "brand",
    "brand.fill",
    "--brand-fill",
    "Brand fill",
    "Bright brand used only as a background.",
  ),

  ...SIGNALS.map(([name, label, description]) =>
    color("signals", `signal.${name}`, `--signal-${name}`, label, description),
  ),
  ...SIGNALS.map(([name, label]) =>
    color(
      "signals",
      `signal.${name}.surface`,
      `--signal-${name}-surface`,
      `${label} surface`,
      `Tint behind ${label.toLowerCase()} text in banners and badges.`,
    ),
  ),

  color("interaction", "focus.ring", "--focus-ring", "Focus ring", "Keyboard focus outline."),
  color(
    "interaction",
    "selection.background",
    "--selection-background",
    "Selection",
    "Background of selected text.",
  ),
  color(
    "interaction",
    "selection.foreground",
    "--selection-foreground",
    "Selection text",
    "Color of selected text.",
  ),
  color("interaction", "scrollbar.thumb", "--scrollbar-thumb", "Scrollbar", "Scrollbar thumb."),
  color(
    "interaction",
    "scrollbar.thumbHover",
    "--scrollbar-thumb-hover",
    "Scrollbar hover",
    "Scrollbar thumb under the pointer.",
  ),

  color("syntax", "syntax.prompt", "--term-prompt", "Prompt", "Shell prompt marks."),
  color("syntax", "syntax.path", "--term-path", "Path", "Paths, names, entities and headings."),
  color("syntax", "syntax.value", "--term-value", "Value", "Strings and literal values."),
  color("syntax", "syntax.comment", "--term-comment", "Comment", "Comments. Needs 3:1."),
  color("syntax", "syntax.keyword", "--term-keyword", "Keyword", "Keywords and storage words."),
  color("syntax", "syntax.flag", "--term-flag", "Flag", "Command line flags."),
  color("syntax", "syntax.added", "--term-added", "Added", "Added lines, markers and counts."),
  color(
    "syntax",
    "syntax.removed",
    "--term-removed",
    "Removed",
    "Removed lines, markers and counts.",
  ),
  color(
    "syntax",
    "syntax.function",
    "--term-function",
    "Function",
    "Function names. Follows path until set.",
  ),
  color(
    "syntax",
    "syntax.type",
    "--term-type",
    "Type",
    "Types and classes. Follows path until set.",
  ),
  color("syntax", "syntax.number", "--term-number", "Number", "Numbers. Follows value until set."),
  color(
    "syntax",
    "syntax.constant",
    "--term-constant",
    "Constant",
    "Language constants and escapes. Follows value until set.",
  ),
  color(
    "syntax",
    "syntax.tag",
    "--term-tag",
    "Tag",
    "Markup tags and components. Follows path until set.",
  ),
  color(
    "syntax",
    "syntax.attribute",
    "--term-attribute",
    "Attribute",
    "Attributes and property names. Follows path until set.",
  ),
  color(
    "syntax",
    "syntax.operator",
    "--term-operator",
    "Operator",
    "Operators. Follows keyword until set.",
  ),
  color(
    "syntax",
    "syntax.punctuation",
    "--term-punctuation",
    "Punctuation",
    "Delimiters in the editor. Follows text until set.",
  ),

  color(
    "diff",
    "diff.addedLine",
    "--diff-added-line",
    "Added line",
    "Background of an added line in diff lists.",
  ),
  color(
    "diff",
    "diff.removedLine",
    "--diff-removed-line",
    "Removed line",
    "Background of a removed line in diff lists.",
  ),
  color(
    "diff",
    "diff.addedText",
    "--diff-added-text",
    "Added highlight",
    "Inserted text in the editor diff. Drawn translucent, fainter on whole lines.",
  ),
  color(
    "diff",
    "diff.removedText",
    "--diff-removed-text",
    "Removed highlight",
    "Removed text in the editor diff. Drawn translucent, fainter on whole lines.",
  ),

  ...[1, 2, 3, 4, 5, 6].map((lane) =>
    color("graph", `graph.lane${lane}`, `--graph-lane-${lane}`, `Lane ${lane}`, "A graph lane."),
  ),

  {
    key: "shadow.ambient",
    cssVar: "--shadow-ambient",
    group: "elevation",
    label: "Ambient shadow",
    description: "Soft shadow under cards.",
    kind: "shadow",
  },
  {
    key: "shadow.float",
    cssVar: "--shadow-float",
    group: "elevation",
    label: "Float shadow",
    description: "Deep shadow under menus and dialogs.",
    kind: "shadow",
  },
];

const BY_KEY = new Map(THEME_TOKENS.map((token) => [token.key, token]));
const BY_CSS_VAR = new Map(THEME_TOKENS.map((token) => [token.cssVar, token]));

/** The token with this public key, or undefined. */
export function tokenByKey(key: string): ThemeToken | undefined {
  return BY_KEY.get(key);
}

/** The token behind this CSS variable, such as `--surface-panel`, or undefined. */
export function tokenByCssVar(cssVar: string): ThemeToken | undefined {
  return BY_CSS_VAR.get(cssVar);
}

/** WCAG AA for body text. */
const AA_NORMAL = 4.5;
/** WCAG AA for large text and non-text marks such as rings and lines. */
const AA_LARGE = 3;

/** Surfaces that carry text everywhere in the app. */
const READING_SURFACES = ["surface.base", "surface.raised", "surface.panel", "surface.sunken"];

/** Text and marks that must read on every reading surface. */
const ON_SURFACES: [string, number][] = [
  ["text.strong", AA_NORMAL],
  ["text", AA_NORMAL],
  ["text.muted", AA_NORMAL],
  // Secondary and decorative by name and use, so held to the 3:1 floor.
  ["text.subtle", AA_LARGE],
  ["text.faint", AA_LARGE],
  ["brand", AA_NORMAL],
  ["brand.hover", AA_NORMAL],
  ...SIGNALS.map(([name]): [string, number] => [`signal.${name}`, AA_NORMAL]),
  // A non-text mark, so 3:1.
  ["focus.ring", AA_LARGE],
];

/** Fills that carry text of their own: the text token, then the fill. */
const FILLED: [string, string][] = [
  ["brand.contrast", "brand"],
  ["text.inverse", "surface.inverse"],
  ["text.strong", "surface.hover"],
  ["text.inverse", "signal.failed"],
  ["surface.base", "signal.done"],
  ["surface.base", "signal.blocked"],
  ["surface.base", "signal.stalled"],
  ["selection.foreground", "selection.background"],
  ["syntax.added", "diff.addedLine"],
  ["syntax.removed", "diff.removedLine"],
];

/** Code is read on the base surface in the editor and on sunken in viewers. */
const CODE_SURFACES = ["surface.base", "surface.sunken"];

/**
 * Every pair a theme should pass. `themeContrast.test.ts` asserts them for
 * the tmuxde tokens in both schemes. The editor's contrast report reads the
 * same list.
 */
export const CONTRAST_PAIRS: readonly ContrastPair[] = [
  ...READING_SURFACES.flatMap((background) =>
    ON_SURFACES.map(([foreground, minimum]) => ({ foreground, background, minimum })),
  ),
  ...FILLED.map(([foreground, background]) => ({ foreground, background, minimum: AA_NORMAL })),
  // Banners, badges and the kit's danger button draw a signal on its tint.
  ...SIGNALS.map(([name]) => ({
    foreground: `signal.${name}`,
    background: `signal.${name}.surface`,
    minimum: AA_NORMAL,
  })),
  // The hover fill has to show on menus too, or keyboard focus vanishes there.
  { foreground: "surface.hover", background: "surface.panel", minimum: 1.2 },
  ...READING_SURFACES.filter((surface) => surface !== "surface.panel").map((background) => ({
    foreground: "surface.hover",
    background,
    minimum: 1.1,
  })),
  ...CODE_SURFACES.flatMap((background) =>
    THEME_TOKENS.filter((token) => token.group === "syntax").map((token) => ({
      foreground: token.key,
      background,
      minimum: token.key === "syntax.comment" ? AA_LARGE : AA_NORMAL,
    })),
  ),
  ...THEME_TOKENS.filter((token) => token.group === "graph").map((token) => ({
    foreground: token.key,
    background: "surface.base",
    minimum: AA_LARGE,
  })),
];
