import { THEME_TERMINAL_KEYS, type ThemeEntry, type ThemeTerminalKey } from "@/protocol";
import {
  THEME_PALETTE_KEYS,
  formatColorReference,
  parseColorReference,
  type ColorReference,
} from "@/features/theming/palette";
import { withColor } from "@/features/theming/themeEditing";
import { tokenByKey } from "@/features/theming/tokenRegistry";
import { formatOklch, parseColor, toHex } from "@/shared/color";
import type { BuilderPanelId } from "./builderTypes";

/**
 * The parts of the builder's preview scene and the tokens that paint them.
 *
 * Every element of the scene that paints with a token belongs to a part
 * here. The scene writes the part's tokens into `data-theme-tokens` and its
 * label into `data-theme-label`, so inspect mode reads them back from the
 * element under a click. This file is the one list: the scene never writes
 * token keys of its own.
 *
 * Theme tokens use their public keys, such as `surface.panel`. Terminal
 * colors use `terminal.<key>`, such as `terminal.red`.
 * `sceneTokens.test.ts` checks that every key exists, and that the scene
 * shows every theme token but those in `SCENE_SKIPPED_TOKENS`.
 */

/** Prefix of terminal color keys in the scene. */
export const TERMINAL_PREFIX = "terminal.";

/** The scene key of a terminal color, such as `terminal.red`. */
export function terminalToken(key: ThemeTerminalKey): string {
  return `${TERMINAL_PREFIX}${key}`;
}

export interface ScenePart {
  /** A short name, unique in the scene. Inspect mode shows it. */
  label: string;
  /** Token keys that paint the part, the most telling first. */
  tokens: readonly string[];
}

const STATIC_PARTS = {
  page: { label: "Page", tokens: ["surface.base", "text"] },

  rail: { label: "Rail", tokens: ["surface.sunken", "line", "text.muted"] },
  railActive: { label: "Active rail button", tokens: ["surface.hover", "text.strong", "brand"] },
  railCount: { label: "Rail count", tokens: ["brand", "brand.contrast"] },

  sidebar: { label: "Sidebar", tokens: ["surface.base", "line"] },
  sidebarHeader: { label: "Sidebar header", tokens: ["text.muted", "line.subtle"] },
  row: { label: "Row", tokens: ["text"] },
  rowMuted: { label: "Muted row", tokens: ["text.muted"] },
  rowSelected: { label: "Selected row", tokens: ["surface.hover", "text.strong"] },
  rowHovered: { label: "Hovered row", tokens: ["surface.hover", "text"] },
  rowDetail: { label: "Row detail", tokens: ["text.subtle"] },
  folderIcon: { label: "Folder icon", tokens: ["syntax.path"] },

  tabStrip: { label: "Tab strip", tokens: ["surface.base", "line"] },
  tab: { label: "Tab", tokens: ["text.muted"] },
  tabActive: { label: "Active tab", tokens: ["surface.base", "line", "text"] },

  editor: { label: "Editor", tokens: ["surface.base", "text"] },
  lineNumbers: { label: "Line numbers", tokens: ["text.muted"] },
  lineNumberCurrent: { label: "Current line number", tokens: ["text"] },
  currentLine: { label: "Current line", tokens: ["surface.raised"] },
  cursor: { label: "Cursor", tokens: ["brand"] },
  editorSelection: { label: "Editor selection", tokens: ["surface.hover"] },
  indentGuide: { label: "Indent guide", tokens: ["line"] },
  keyword: { label: "Keyword", tokens: ["syntax.keyword"] },
  function: { label: "Function name", tokens: ["syntax.function"] },
  type: { label: "Type", tokens: ["syntax.type"] },
  string: { label: "String", tokens: ["syntax.value"] },
  number: { label: "Number", tokens: ["syntax.number"] },
  constant: { label: "Constant", tokens: ["syntax.constant"] },
  tag: { label: "Tag", tokens: ["syntax.tag"] },
  attribute: { label: "Attribute", tokens: ["syntax.attribute"] },
  operator: { label: "Operator", tokens: ["syntax.operator"] },
  punctuation: { label: "Punctuation", tokens: ["syntax.punctuation"] },
  comment: { label: "Comment", tokens: ["syntax.comment"] },

  terminal: {
    label: "Terminal",
    tokens: [terminalToken("background"), terminalToken("foreground")],
  },
  terminalCursor: {
    label: "Terminal cursor",
    tokens: [terminalToken("cursor"), terminalToken("cursorAccent")],
  },
  terminalSelection: {
    label: "Terminal selection",
    tokens: [terminalToken("selectionBackground"), terminalToken("selectionForeground")],
  },

  commandLine: { label: "Command line", tokens: ["surface.sunken", "line.control", "text"] },
  prompt: { label: "Prompt", tokens: ["syntax.prompt"] },
  flag: { label: "Flag", tokens: ["syntax.flag"] },
  path: { label: "Path", tokens: ["syntax.path"] },

  diff: { label: "Diff", tokens: ["surface.base", "text", "line"] },
  hunk: { label: "Hunk header", tokens: ["surface.panel", "syntax.path"] },
  diffGutter: { label: "Diff gutter", tokens: ["surface.sunken", "text.muted", "line"] },
  addedLine: { label: "Added line", tokens: ["diff.addedLine", "syntax.added"] },
  removedLine: { label: "Removed line", tokens: ["diff.removedLine", "syntax.removed"] },
  addedText: { label: "Added text", tokens: ["diff.addedText"] },
  removedText: { label: "Removed text", tokens: ["diff.removedText"] },

  graph: { label: "Graph", tokens: ["surface.base", "text"] },
  lane1: { label: "Lane 1", tokens: ["graph.lane1"] },
  lane2: { label: "Lane 2", tokens: ["graph.lane2"] },
  lane3: { label: "Lane 3", tokens: ["graph.lane3"] },
  lane4: { label: "Lane 4", tokens: ["graph.lane4"] },
  lane5: { label: "Lane 5", tokens: ["graph.lane5"] },
  lane6: { label: "Lane 6", tokens: ["graph.lane6"] },
  commitDetail: { label: "Commit detail", tokens: ["text.subtle"] },
  branch: { label: "Branch label", tokens: ["brand.subtle", "brand"] },

  card: { label: "Card", tokens: ["surface.raised", "line", "line.subtle"] },
  cardTitle: { label: "Card title", tokens: ["text.strong"] },
  settingName: { label: "Setting name", tokens: ["text"] },
  settingHint: { label: "Setting hint", tokens: ["text.muted"] },

  buttonPrimary: { label: "Primary button", tokens: ["brand", "brand.contrast"] },
  buttonPrimaryHover: {
    label: "Primary button, hovered",
    tokens: ["brand.hover", "brand.contrast"],
  },
  buttonSecondary: {
    label: "Secondary button",
    tokens: ["surface.raised", "line.control", "text"],
  },
  buttonGhost: { label: "Ghost button", tokens: ["text.muted"] },
  buttonDanger: { label: "Danger button", tokens: ["signal.failed.surface", "signal.failed"] },
  buttonDisabled: {
    label: "Disabled button",
    tokens: ["surface.raised", "line.control", "text"],
  },
  focused: {
    label: "Focused button",
    tokens: ["focus.ring", "surface.raised", "line.control", "text"],
  },

  input: { label: "Text field", tokens: ["surface.sunken", "line.control", "text"] },
  placeholder: { label: "Placeholder", tokens: ["surface.sunken", "line.control", "text.faint"] },
  select: { label: "Select", tokens: ["surface.sunken", "line.control", "text", "text.muted"] },
  switchOn: { label: "Switch, on", tokens: ["brand", "surface.base", "shadow.ambient"] },
  switchOff: { label: "Switch, off", tokens: ["line.strong", "text.muted", "shadow.ambient"] },
  checkboxOn: { label: "Checkbox, checked", tokens: ["brand", "brand.contrast"] },
  checkboxOff: { label: "Checkbox", tokens: ["line.control", "surface.sunken"] },

  badge: { label: "Badge", tokens: ["surface.hover", "text"] },
  badgeOutline: { label: "Outline badge", tokens: ["line.strong", "text.muted"] },
  badgeWarning: { label: "Warning badge", tokens: ["signal.blocked.surface", "signal.blocked"] },
  progress: { label: "Progress bar", tokens: ["brand.fill", "surface.sunken"] },
  tooltip: { label: "Tooltip", tokens: ["surface.inverse", "text.inverse"] },

  textStrong: { label: "Strong text", tokens: ["text.strong"] },
  textBody: { label: "Body text", tokens: ["text"] },
  textMuted: { label: "Muted text", tokens: ["text.muted"] },
  textSubtle: { label: "Subtle text", tokens: ["text.subtle"] },
  textFaint: { label: "Faint text", tokens: ["text.faint"] },
  link: { label: "Link", tokens: ["brand"] },
  selection: {
    label: "Selected text",
    tokens: ["selection.background", "selection.foreground"],
  },

  calloutDone: { label: "Done callout", tokens: ["signal.done.surface", "signal.done", "text"] },
  calloutBlocked: {
    label: "Blocked callout",
    tokens: ["signal.blocked.surface", "signal.blocked", "text"],
  },
  calloutStalled: {
    label: "Stalled callout",
    tokens: ["signal.stalled.surface", "signal.stalled", "text"],
  },
  calloutFailed: {
    label: "Failed callout",
    tokens: ["signal.failed.surface", "signal.failed", "text"],
  },
  calloutAgent: {
    label: "Agent callout",
    tokens: ["signal.agent.surface", "signal.agent", "text"],
  },

  backdrop: { label: "Page under the dialog", tokens: ["surface.base", "text.muted"] },
  dialog: { label: "Dialog", tokens: ["surface.base", "line.strong", "shadow.float"] },
  dialogTitle: { label: "Dialog title", tokens: ["text.strong", "line"] },
  dialogText: { label: "Dialog text", tokens: ["text.muted"] },
  menu: { label: "Menu", tokens: ["surface.base", "line.strong", "text"] },
  menuHighlight: { label: "Highlighted menu item", tokens: ["surface.hover", "text.strong"] },
  menuShortcut: { label: "Menu shortcut", tokens: ["text.muted"] },
  menuSeparator: { label: "Menu separator", tokens: ["line"] },
  menuDanger: { label: "Danger menu item", tokens: ["signal.failed"] },
  toast: { label: "Toast", tokens: ["surface.base", "line.strong", "text.strong", "text.muted"] },
  toastIcon: { label: "Toast icon", tokens: ["signal.done"] },
  scroller: { label: "Scrolling list", tokens: ["surface.base", "line", "text"] },
  scrollbar: { label: "Scrollbar", tokens: ["scrollbar.thumb"] },
  scrollbarHover: { label: "Scrollbar, hovered", tokens: ["scrollbar.thumbHover"] },
} as const satisfies Record<string, ScenePart>;

/** The 16 ANSI colors, in the order terminals list them. */
export const ANSI_KEYS = [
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
] as const satisfies readonly ThemeTerminalKey[];

export type AnsiKey = (typeof ANSI_KEYS)[number];

/** Names of terminal colors, such as `Bright red` for `brightRed`. */
export const TERMINAL_LABELS: Readonly<Record<ThemeTerminalKey, string>> = {
  foreground: "Text",
  background: "Background",
  cursor: "Cursor",
  cursorAccent: "Text under the cursor",
  selectionBackground: "Selection",
  selectionForeground: "Selected text",
  black: "Black",
  red: "Red",
  green: "Green",
  yellow: "Yellow",
  blue: "Blue",
  magenta: "Magenta",
  cyan: "Cyan",
  white: "White",
  brightBlack: "Bright black",
  brightRed: "Bright red",
  brightGreen: "Bright green",
  brightYellow: "Bright yellow",
  brightBlue: "Bright blue",
  brightMagenta: "Bright magenta",
  brightCyan: "Bright cyan",
  brightWhite: "Bright white",
};

export type ScenePartId = keyof typeof STATIC_PARTS | `ansi.${AnsiKey}`;

/** The part of one ANSI color, such as `ansi.red`. */
export function ansiPart(key: AnsiKey): `ansi.${AnsiKey}` {
  return `ansi.${key}`;
}

const ANSI_PARTS = {} as Record<`ansi.${AnsiKey}`, ScenePart>;
for (const key of ANSI_KEYS) {
  ANSI_PARTS[ansiPart(key)] = {
    label: `Terminal ${TERMINAL_LABELS[key].toLowerCase()}`,
    tokens: [terminalToken(key)],
  };
}

/** Every part of the scene by id. */
export const SCENE_PARTS: Readonly<Record<ScenePartId, ScenePart>> = {
  ...STATIC_PARTS,
  ...ANSI_PARTS,
};

export const SCENE_PART_IDS = Object.keys(SCENE_PARTS) as ScenePartId[];

/**
 * Theme tokens the scene does not show, with the reason. Empty today: the
 * scene shows every token. A token added to the registry fails the test
 * until a part shows it or it is listed here.
 */
export const SCENE_SKIPPED_TOKENS: readonly string[] = [];

/** True for the id of a part, as `data-scene-part` holds it. */
export function isScenePart(id: string): id is ScenePartId {
  return Object.hasOwn(SCENE_PARTS, id);
}

const PART_BY_LABEL = new Map(SCENE_PART_IDS.map((id) => [SCENE_PARTS[id].label, id]));

/** The part with this label, as inspect mode stores it. */
export function partByLabel(label: string): ScenePartId | undefined {
  return PART_BY_LABEL.get(label);
}

/** Every part a token paints, in scene order. */
export function partsUsing(token: string): ScenePartId[] {
  return SCENE_PART_IDS.filter((id) => SCENE_PARTS[id].tokens.includes(token));
}

/** The attributes that name a part's tokens on its element. */
export function partAttributes(id: ScenePartId): {
  "data-scene-part": ScenePartId;
  "data-theme-tokens": string;
  "data-theme-label": string;
} {
  const part = SCENE_PARTS[id];
  return {
    "data-scene-part": id,
    "data-theme-tokens": part.tokens.join(" "),
    "data-theme-label": part.label,
  };
}

// The inspector.

/** Where the value of a scene token lives in a theme, and the panel that edits it. */
export type TokenTarget =
  | { kind: "color"; key: string; panel: BuilderPanelId }
  | { kind: "terminal"; key: ThemeTerminalKey; panel: BuilderPanelId }
  | { kind: "shadow"; key: "ambient" | "float"; panel: BuilderPanelId };

const TERMINAL_KEYS = new Set<string>(THEME_TERMINAL_KEYS);

/** The target of a scene token key. Null for a key the theme has no field for. */
export function tokenTarget(key: string): TokenTarget | null {
  if (key.startsWith(TERMINAL_PREFIX)) {
    const terminal = key.slice(TERMINAL_PREFIX.length);
    return TERMINAL_KEYS.has(terminal)
      ? { kind: "terminal", key: terminal as ThemeTerminalKey, panel: "terminal" }
      : null;
  }
  const token = tokenByKey(key);
  if (!token) return null;
  if (token.kind === "shadow") {
    return { kind: "shadow", key: key === "shadow.float" ? "float" : "ambient", panel: "shadows" };
  }
  return { kind: "color", key, panel: "roles" };
}

/** A token's name for people, such as `Panel` or `Red, terminal`. */
export function tokenLabel(key: string): string {
  const target = tokenTarget(key);
  if (target?.kind === "terminal") return `${TERMINAL_LABELS[target.key]}, terminal`;
  return tokenByKey(key)?.label ?? key;
}

/** The theme's own text for a color target, trimmed. Empty while unset. */
export function ownColorText(theme: ThemeEntry, target: TokenTarget): string {
  if (target.kind === "shadow") return "";
  const block = target.kind === "color" ? theme.colors : theme.terminal;
  const value: unknown = (block as Record<string, unknown> | undefined)?.[target.key];
  return typeof value === "string" ? value.trim() : "";
}

/**
 * The theme with one scene token set to `value`, or unset by empty text.
 * The value must come from `colorInput` or `paletteReference`. Shadows
 * change in the Shadows panel, so they come back as they were.
 */
export function remapToken(theme: ThemeEntry, key: string, value: string): ThemeEntry {
  const target = tokenTarget(key);
  if (!target || target.kind === "shadow") return theme;
  return withColor(theme, target.kind === "color" ? "colors" : "terminal", target.key, value);
}

/** The reference text for a palette key and a percent alpha: `$accent` or `$accent/40`. */
export function paletteReference(key: string, alpha = 100): string {
  return formatColorReference(key, alpha);
}

/** What a token's own text is: unset, a palette reference or a raw color. */
export type ColorSource =
  | { kind: "unset" }
  | { kind: "reference"; reference: ColorReference; text: string }
  | { kind: "raw"; text: string }
  | { kind: "invalid"; text: string };

export function colorSource(text: string): ColorSource {
  const trimmed = text.trim();
  if (trimmed === "") return { kind: "unset" };
  if (trimmed.startsWith("$")) {
    const reference = parseColorReference(trimmed);
    return reference
      ? {
          kind: "reference",
          reference,
          text: formatColorReference(reference.key, reference.alpha),
        }
      : { kind: "invalid", text: trimmed };
  }
  return parseColor(trimmed) ? { kind: "raw", text: trimmed } : { kind: "invalid", text: trimmed };
}

/**
 * Typed text as the theme stores it, or null while it is not a color yet.
 * Empty text unsets. A reference is written in our form. Hex stays hex, in
 * lower case with alpha only when translucent. Any other form becomes
 * `oklch()`, so only parsed values reach the draft.
 */
export function colorInput(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === "") return "";
  if (trimmed.startsWith("$")) {
    const reference = parseColorReference(trimmed);
    return reference ? formatColorReference(reference.key, reference.alpha) : null;
  }
  const color = parseColor(trimmed);
  if (!color) return null;
  return trimmed.startsWith("#") ? toHex(color, color.alpha < 1) : formatOklch(color);
}

const KNOWN_PALETTE_KEYS = new Set<string>(THEME_PALETTE_KEYS);

/** Keys of a compiled palette: the standard keys in their order, then the theme's own by name. */
export function paletteKeys(palette: Readonly<Record<string, unknown>>): string[] {
  const keys = Object.keys(palette);
  const own = new Set(keys);
  return [
    ...THEME_PALETTE_KEYS.filter((key) => own.has(key)),
    ...keys.filter((key) => !KNOWN_PALETTE_KEYS.has(key)).sort(),
  ];
}

// Compare.

export interface CompareLabels {
  /** The draft as edited. */
  draft: string;
  /** The version compare shows beside it. */
  base: string;
}

/**
 * Names of the two sides of a compare. The base is the saved theme when
 * there is one, else the theme as it opened.
 */
export function compareLabels(saved: boolean): CompareLabels {
  return { draft: "Draft", base: saved ? "Saved" : "As opened" };
}
