import { create } from "zustand";
import type { ThemeDraft } from "@/features/theming/themeDraft";

/**
 * Which part of Settings shows: the General or Theming tab, and the theme
 * editor inside Theming.
 *
 * The tab is kept in localStorage, so closing and reopening Settings on
 * this device returns to it. Desktop and the phone share it. The editor
 * target lives for the page only. The editor keeps its own draft.
 */

export const SETTINGS_TABS = ["general", "theming"] as const;
export type SettingsTabId = (typeof SETTINGS_TABS)[number];

/** localStorage key of the open tab. */
export const SETTINGS_TAB_KEY = "tmuxde-settings-tab";

/** The theme the editor opens. Null means the active theme of the scheme on screen. */
export interface ThemeEditorTarget {
  themeId: string | null;
  /**
   * A new theme to open as an unsaved draft, such as one made from imported
   * terminal colors. The editor takes it once, see `dropThemeEditorDraft`.
   */
  draft?: ThemeDraft;
}

interface SettingsViewState {
  tab: SettingsTabId;
  /** The editor sub view of the Theming tab, or null for the tab itself. */
  themeEditor: ThemeEditorTarget | null;
}

function isSettingsTab(value: unknown): value is SettingsTabId {
  return (SETTINGS_TABS as readonly unknown[]).includes(value);
}

function readTab(): SettingsTabId {
  try {
    const value =
      typeof localStorage === "undefined" ? null : localStorage.getItem(SETTINGS_TAB_KEY);
    return isSettingsTab(value) ? value : "general";
  } catch {
    return "general";
  }
}

function writeTab(tab: SettingsTabId): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (tab === "general") localStorage.removeItem(SETTINGS_TAB_KEY);
    else localStorage.setItem(SETTINGS_TAB_KEY, tab);
  } catch {
    // Blocked storage. The tab holds for this page.
  }
}

export const useSettingsViewStore = create<SettingsViewState>()(() => ({
  tab: readTab(),
  themeEditor: null,
}));

/** Show a Settings tab and remember it on this device. */
export function showSettingsTab(tab: SettingsTabId): void {
  if (!isSettingsTab(tab)) return;
  writeTab(tab);
  if (useSettingsViewStore.getState().tab !== tab) useSettingsViewStore.setState({ tab });
}

/**
 * Open the theme editor in the Theming tab. A built in theme opens as a
 * user copy that extends it. A user theme opens as itself. Null opens the
 * active theme of the scheme on screen.
 */
export function openThemeEditor(themeId: string | null, draft?: ThemeDraft): void {
  showSettingsTab("theming");
  useSettingsViewStore.setState({ themeEditor: draft ? { themeId, draft } : { themeId } });
}

/**
 * Forget the draft the editor opened with, once it has it. A later mount,
 * such as after a trip to General, then finds the draft the editor stored
 * for the page, with the changes made since.
 */
export function dropThemeEditorDraft(): void {
  const target = useSettingsViewStore.getState().themeEditor;
  if (target?.draft) useSettingsViewStore.setState({ themeEditor: { themeId: target.themeId } });
}

/** Back from the editor to the Theming tab. */
export function closeThemeEditor(): void {
  if (useSettingsViewStore.getState().themeEditor !== null) {
    useSettingsViewStore.setState({ themeEditor: null });
  }
}

export function resetSettingsViewForTests(): void {
  useSettingsViewStore.setState({ tab: readTab(), themeEditor: null }, true);
}
