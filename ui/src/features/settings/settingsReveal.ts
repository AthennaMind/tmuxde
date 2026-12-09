import { showSettingsTab, type SettingsTabId } from "./settingsViewStore";

/**
 * Scroll to a settings section from elsewhere, such as the shortcuts dialog.
 *
 * Sections carry a data attribute rather than an id: a phone can hold two
 * settings pages at once, one of them hidden. Each section belongs to a
 * Settings tab, and only the open tab is mounted, so the reveal switches to
 * that tab first.
 */

const SECTION_ATTRIBUTE = "data-settings-section";

export const KEYBOARD_SHORTCUTS_SECTION = "keyboard-shortcuts";
/** The top of the Theming tab. */
export const THEMING_SECTION = "theming";
/** The theme editor sub view in the Theming tab. */
export const THEME_EDITOR_SECTION = "theme-editor";

/** Every section a reveal can target, with its tab. Add new targets here. */
const SECTION_TABS: Readonly<Record<string, SettingsTabId>> = {
  [KEYBOARD_SHORTCUTS_SECTION]: "general",
  [THEMING_SECTION]: "theming",
  [THEME_EDITOR_SECTION]: "theming",
};

/** The tab that holds a section, or undefined for a section not listed. */
export function settingsSectionTab(section: string): SettingsTabId | undefined {
  return Object.hasOwn(SECTION_TABS, section) ? SECTION_TABS[section] : undefined;
}

/**
 * How long a reveal waits for its section. A tab loads its code the first
 * time it shows, so the section can take a moment to appear.
 */
const REVEAL_WAIT_MS = 3000;

/** Counts reveals. Only the newest one still looks for its section. */
let pending = 0;

/**
 * Shows the section's tab, waits for the settings page to render the
 * section, then scrolls and focuses. It looks once a frame, from the
 * second frame on, and gives up after a few seconds.
 */
export function revealSettingsSection(section: string): void {
  const tab = settingsSectionTab(section);
  if (tab) showSettingsTab(tab);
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
    target.scrollIntoView({ block: "start" });
    target.focus({ preventScroll: true });
  };
  requestAnimationFrame(() => requestAnimationFrame(look));
}
