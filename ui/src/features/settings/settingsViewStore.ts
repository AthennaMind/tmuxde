import { create } from "zustand";
import type { ThemeDraft } from "@/features/theming/themeDraft";
import type { BuilderTarget } from "@/features/themeBuilder/builderTypes";
import { useMainTabsStore } from "@/features/workspace/mainTabsStore";
import { useUiStore } from "@/features/workspace/uiStore";
import { isMobileViewport } from "@/shared/mobileQuery";

/**
 * Which part of Settings shows: the General or Theming tab, and on a phone
 * the theme builder in place of the page.
 *
 * The tab is kept in localStorage, so closing and reopening Settings on
 * this device returns to it. Desktop and the phone share it.
 *
 * Every entry point opens the theme builder through `openThemeBuilder`.
 * Desktop shows it as a main tab, the phone as a full height view in
 * Settings. The target waits here until the builder store takes it, so
 * this file never loads the builder.
 */

export const SETTINGS_TABS = ["general", "theming"] as const;
export type SettingsTabId = (typeof SETTINGS_TABS)[number];

/** localStorage key of the open tab. */
export const SETTINGS_TAB_KEY = "tmuxde-settings-tab";

/** A target for the builder store to open. Null resumes what is open. */
export interface BuilderRequest {
  target: BuilderTarget | null;
  /** Grows with every request. */
  seq: number;
}

interface SettingsViewState {
  tab: SettingsTabId;
  /** The phone shows the theme builder in place of the Settings page. */
  builder: boolean;
  /** The next target of the builder, until the builder store takes it. */
  builderRequest: BuilderRequest | null;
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
  builder: false,
  builderRequest: null,
}));

/** Show a Settings tab and remember it on this device. */
export function showSettingsTab(tab: SettingsTabId): void {
  if (!isSettingsTab(tab)) return;
  writeTab(tab);
  if (useSettingsViewStore.getState().tab !== tab) useSettingsViewStore.setState({ tab });
}

let requests = 0;

/**
 * Open the theme builder on `target`, or on what it holds for null. A
 * desktop opens its main tab. A phone opens Settings, Theming and the
 * builder view over it.
 */
export function openThemeBuilder(target: BuilderTarget | null = null): void {
  if (isMobileViewport()) {
    showSettingsTab("theming");
    useSettingsViewStore.setState({ builder: true });
    useUiStore.getState().setMobileTab("settings");
  } else {
    useMainTabsStore.getState().openThemeBuilder();
  }
  // After the view, so a loaded builder store labels the new tab.
  requests += 1;
  useSettingsViewStore.setState({ builderRequest: { target, seq: requests } });
}

/** The waiting builder target, removed so it opens once. */
export function takeBuilderRequest(): BuilderRequest | null {
  const request = useSettingsViewStore.getState().builderRequest;
  if (request) useSettingsViewStore.setState({ builderRequest: null });
  return request;
}

/** Back from the phone's builder view to the Theming tab. The builder keeps its drafts. */
export function closeThemeBuilderView(): void {
  if (useSettingsViewStore.getState().builder) useSettingsViewStore.setState({ builder: false });
}

/**
 * Open the theme builder on a theme. A built in theme opens as a user copy
 * that extends it. A user theme opens as itself. Null opens the active
 * theme of the scheme on screen. A draft opens as a new unsaved theme, such
 * as one from imported terminal colors.
 */
export function openThemeEditor(themeId: string | null, draft?: ThemeDraft): void {
  openThemeBuilder(draft ? { kind: "import", draft } : { kind: "theme", themeId });
}

export function resetSettingsViewForTests(): void {
  useSettingsViewStore.setState({ tab: readTab(), builder: false, builderRequest: null }, true);
}
