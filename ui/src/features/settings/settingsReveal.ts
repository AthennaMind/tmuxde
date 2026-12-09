import { scrollWithin } from "@/shared/scrollWithin";
import { SETTINGS, type SettingKey, type SettingSection } from "./settingsSchema";
import { closeThemeBuilderView, showSettingsTab, type SettingsTabId } from "./settingsViewStore";

/**
 * Scroll to a settings section or a setting's row from elsewhere, such as
 * the shortcuts dialog or a search.
 *
 * Sections and rows carry a data attribute rather than an id: a phone can
 * hold two settings pages at once, one of them hidden. A row's target is
 * its setting key. Each target belongs to a Settings tab, and only the open
 * tab is mounted, so the reveal switches to that tab first. On a phone it
 * also leaves the theme builder view, which covers the page. The builder
 * keeps its drafts.
 */

export const SECTION_ATTRIBUTE = "data-settings-section";

export const KEYBOARD_SHORTCUTS_SECTION = "keyboard-shortcuts";
/** The top of the Theming tab. */
export const THEMING_SECTION = "theming";

/** Every section a reveal can target, with its tab. Add new targets here. */
const SECTION_TABS: Readonly<Record<string, SettingsTabId>> = {
  [KEYBOARD_SHORTCUTS_SECTION]: "general",
  [THEMING_SECTION]: "theming",
};

/** The tab that shows each settings section. */
const TAB_OF_SECTION: Readonly<Record<SettingSection, SettingsTabId>> = {
  Appearance: "theming",
  Text: "theming",
  Terminal: "general",
  Editor: "general",
  Sessions: "general",
  Files: "general",
  Changes: "general",
  Touch: "general",
  "Pinned terminal keys": "general",
};

/**
 * Settings whose row a reveal can land on. Each row passes its key to
 * `SettingsRow` as `reveal`. Add a key here when its row does.
 */
export const REVEAL_ROW_KEYS = [
  "appearance.uiScale",
  "appearance.density",
  "terminal.fontFamily",
  "terminal.fontSize",
  "terminal.fontWeight",
  "terminal.boldWeight",
  "terminal.lineHeight",
  "terminal.letterSpacing",
  "editor.fontFamily",
  "editor.zoom",
  "editor.fontWeight",
  "editor.lineHeight",
  "editor.letterSpacing",
  "editor.ligatures",
  "appearance.fontFamily",
  "editor.minimap",
  "editor.lineNumbers",
  "editor.renderWhitespace",
  "editor.cursorStyle",
  "editor.cursorBlinking",
  "editor.smoothScrolling",
  "editor.bracketPairColors",
  "editor.indentGuides",
  "editor.stickyScroll",
  "editor.tabSize",
  "terminal.cursorInactiveStyle",
  "terminal.minimumContrastRatio",
  "terminal.boldIsBright",
] as const satisfies readonly SettingKey[];

/** A setting whose row a reveal can land on. */
export type RevealRowKey = (typeof REVEAL_ROW_KEYS)[number];

const ROW_KEYS = new Set<string>(REVEAL_ROW_KEYS);

/** The tab that holds a section or a row, or undefined for a target not listed. */
export function settingsSectionTab(section: string): SettingsTabId | undefined {
  if (Object.hasOwn(SECTION_TABS, section)) return SECTION_TABS[section];
  if (ROW_KEYS.has(section)) return TAB_OF_SECTION[SETTINGS[section as SettingKey].section];
  return undefined;
}

/** One setting a search can list. Running it reveals the row. */
export interface SettingSearchEntry {
  key: RevealRowKey;
  /** The row's name, as Settings shows it. */
  label: string;
  description: string;
  section: SettingSection;
  tab: SettingsTabId;
}

/** Every row a reveal can land on, with the words a search matches. */
export function settingSearchEntries(): SettingSearchEntry[] {
  return REVEAL_ROW_KEYS.map((key) => {
    const { label, description, section } = SETTINGS[key];
    return { key, label, description, section, tab: TAB_OF_SECTION[section] };
  });
}

/** Show the row of one setting: its tab, then the row, focused. */
export function revealSetting(key: RevealRowKey): void {
  revealSettingsSection(key);
}

/**
 * How long a reveal waits for its section. A tab loads its code the first
 * time it shows, so the section can take a moment to appear.
 */
const REVEAL_WAIT_MS = 3000;

/** Counts reveals. Only the newest one still looks for its section. */
let pending = 0;

/**
 * Set on a target for a moment once a reveal lands on it. A tap or click
 * focuses the row with no focus ring, so a row draws a short tint while it
 * holds this mark. A keyboard reveal keeps its focus ring too.
 */
export const REVEALED_ATTRIBUTE = "data-revealed";

/** How long a target keeps the mark. */
export const REVEALED_MS = 1500;

/** Clears the newest mark early, when another reveal lands. */
let unmark: (() => void) | null = null;

function markRevealed(target: HTMLElement): void {
  unmark?.();
  target.setAttribute(REVEALED_ATTRIBUTE, "");
  const clear = () => {
    clearTimeout(timer);
    target.removeAttribute(REVEALED_ATTRIBUTE);
    if (unmark === clear) unmark = null;
  };
  const timer = setTimeout(clear, REVEALED_MS);
  unmark = clear;
}

/**
 * Shows the section's tab, waits for the settings page to render the
 * section, then scrolls, focuses and marks it. It looks once a frame,
 * from the second frame on, and gives up after a few seconds.
 */
export function revealSettingsSection(section: string): void {
  const tab = settingsSectionTab(section);
  if (tab) showSettingsTab(tab);
  closeThemeBuilderView();
  const reveal = ++pending;
  const deadline = performance.now() + REVEAL_WAIT_MS;
  const look = () => {
    if (reveal !== pending) return;
    const targets = document.querySelectorAll<HTMLElement>(`[${SECTION_ATTRIBUTE}="${section}"]`);
    const target = [...targets].find((element) => element.getClientRects().length > 0);
    if (!target) {
      if (performance.now() < deadline) requestAnimationFrame(look);
      return;
    }
    // Only the page's own scroller moves. On a phone the page sits in a
    // host that clips, which scrollIntoView would move too.
    scrollWithin(target, "start");
    target.focus({ preventScroll: true });
    markRevealed(target);
  };
  requestAnimationFrame(() => requestAnimationFrame(look));
}
