import type { ThemeTerminalKey } from "@/protocol";
import type { DocumentIssue } from "@/features/settings/settingsSchema";
import { parseColorReference } from "@/features/theming/palette";
import { tokenByKey, type TokenGroupId } from "@/features/theming/tokenRegistry";
import type { BuilderPanelId } from "./builderTypes";

/**
 * What the builder's panels share, without React: which panel an issue
 * belongs to, how a role value reads, and the names of terminal colors.
 */

/** The panel that edits the field at an issue path. Paths without a home go to JSON. */
export function issuePanel(path: string | undefined): BuilderPanelId {
  const head = path?.split(/[.[]/)[0];
  switch (head) {
    case "palette":
      return "palette";
    case "seeds":
    case "colors":
      return "roles";
    case "terminal":
      return "terminal";
    case "fonts":
      return "typography";
    case "layout":
      return "layout";
    case "shadows":
      return "shadows";
    case "monaco":
    case "extends":
    case "pair":
      return "advanced";
    default:
      return "json";
  }
}

/** Issues per panel. Panels without issues are left out. */
export function issueCounts(
  issues: readonly DocumentIssue[],
): Partial<Record<BuilderPanelId, number>> {
  const counts: Partial<Record<BuilderPanelId, number>> = {};
  for (const issue of issues) {
    const panel = issuePanel(issue.path);
    counts[panel] = (counts[panel] ?? 0) + 1;
  }
  return counts;
}

/** The issues one panel shows. */
export function panelIssues(
  issues: readonly DocumentIssue[],
  panel: BuilderPanelId,
): DocumentIssue[] {
  return issues.filter((issue) => issuePanel(issue.path) === panel);
}

/** A role as the builder shows it. */
export type RoleValue =
  | { kind: "unset" }
  /** A palette reference. `alpha` is a percent, 100 when the text has none. */
  | { kind: "palette"; key: string; alpha: number }
  /** Any other text: a color, or text that does not parse yet. */
  | { kind: "custom"; text: string };

export function readRoleValue(text: string | undefined): RoleValue {
  const value = text?.trim() ?? "";
  if (value === "") return { kind: "unset" };
  const ref = parseColorReference(value);
  if (ref) return { kind: "palette", key: ref.key, alpha: ref.alpha ?? 100 };
  return { kind: "custom", text: value };
}

/** A role's short text for a row, such as `$accent`, `$line 62%` or `#1e2030`. */
export function roleLabel(value: RoleValue): string {
  switch (value.kind) {
    case "unset":
      return "Inherited";
    case "palette":
      return value.alpha < 100 ? `$${value.key} ${value.alpha}%` : `$${value.key}`;
    case "custom":
      return value.text;
  }
}

export const TERMINAL_LABELS: Readonly<Record<ThemeTerminalKey, string>> = {
  foreground: "Foreground",
  background: "Background",
  cursor: "Cursor",
  cursorAccent: "Cursor text",
  selectionBackground: "Selection",
  selectionForeground: "Selection text",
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

export const TERMINAL_GROUPS: readonly {
  id: "text" | "normal" | "bright";
  label: string;
  keys: readonly ThemeTerminalKey[];
}[] = [
  {
    id: "text",
    label: "Text, cursor and selection",
    keys: [
      "foreground",
      "background",
      "cursor",
      "cursorAccent",
      "selectionBackground",
      "selectionForeground",
    ],
  },
  {
    id: "normal",
    label: "Normal colors",
    keys: ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"],
  },
  {
    id: "bright",
    label: "Bright colors",
    keys: [
      "brightBlack",
      "brightRed",
      "brightGreen",
      "brightYellow",
      "brightBlue",
      "brightMagenta",
      "brightCyan",
      "brightWhite",
    ],
  },
];

/** Groups of the Roles panel: seeds, the token groups, then terminal colors. */
export type RoleGroupId = "seeds" | Exclude<TokenGroupId, "elevation"> | "terminal";

/**
 * The Roles group that holds a token key, for a reveal. Terminal colors
 * come as `terminal.red`, seeds as `seeds.accent`. Null for a key the
 * panel does not show.
 */
export function roleGroupOf(token: string): RoleGroupId | null {
  if (token.startsWith("terminal.")) {
    return Object.hasOwn(TERMINAL_LABELS, token.slice("terminal.".length)) ? "terminal" : null;
  }
  if (token.startsWith("seeds.")) return "seeds";
  const group = tokenByKey(token)?.group;
  return group && group !== "elevation" ? group : null;
}

/** Selector of the row of one token inside a panel, for a reveal. */
export function tokenTarget(panel: BuilderPanelId, token: string): string {
  return `[data-builder-panel="${panel}"] [data-builder-token="${CSS.escape(token)}"]`;
}
