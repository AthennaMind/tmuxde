import type { ThemeScheme } from "@/protocol";
import type { ThemeDraft } from "@/features/theming/themeDraft";

/**
 * Types the theme builder shares with its entry points. No code runs here,
 * so Settings, commands and the tab strip can name a target without loading
 * the builder.
 */

/** What the builder opens. */
export type BuilderTarget =
  /** A blank theme. Scheme and start point are chosen in the Start panel. */
  | { kind: "new"; scheme?: ThemeScheme }
  /**
   * A saved theme. A built in theme opens a user copy that extends it. A
   * user theme opens itself, with its pair when the pair counts. Null opens
   * the active theme of the scheme on screen.
   */
  | { kind: "theme"; themeId: string | null }
  /** A new theme made elsewhere, such as from imported terminal colors. */
  | { kind: "import"; draft: ThemeDraft };

/** How the preview shows the saved version beside the draft. */
export type CompareMode = "off" | "split" | "toggle";

/** Desktop: control column beside the preview. Phone: stacked, preview on top. */
export type BuilderLayout = "desktop" | "phone";

/**
 * An element of the preview scene the user picked in inspect mode.
 * `tokens` are the keys from its `data-theme-tokens`, such as
 * `surface.panel` or `terminal.red`.
 */
export interface InspectedElement {
  label: string;
  tokens: string[];
  /**
   * Labels of the parts within reach of the tap that picked it, nearest
   * first, this one included. Only a tap on a coarse pointer sets it.
   */
  nearby?: string[];
}

export const BUILDER_PANELS = [
  "start",
  "palette",
  "roles",
  "contrast",
  "typography",
  "layout",
  "shadows",
  "terminal",
  "advanced",
  "json",
] as const;

export type BuilderPanelId = (typeof BUILDER_PANELS)[number];

/** A request to scroll a panel, and maybe one token in it, into view. */
export interface BuilderReveal {
  panel: BuilderPanelId;
  /** A token key the panel should scroll to and focus. */
  token?: string;
  /** Grows with every request, so the same token can be revealed twice. */
  seq: number;
}
