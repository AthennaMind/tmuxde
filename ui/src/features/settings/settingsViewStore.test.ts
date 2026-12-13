import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settingsSectionTab } from "./settingsReveal";
import {
  THEME_BUILDER_TAB,
  TERMINAL_TAB,
  useMainTabsStore,
} from "@/features/workspace/mainTabsStore";
import { useUiStore } from "@/features/workspace/uiStore";
import {
  SETTINGS_TAB_KEY,
  closeThemeBuilderView,
  openThemeBuilder,
  openThemeEditor,
  resetSettingsViewForTests,
  showSettingsTab,
  takeBuilderRequest,
  useSettingsViewStore,
} from "./settingsViewStore";

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    removeItem: (k: string) => void map.delete(k),
    setItem: (k: string, v: string) => void map.set(k, v),
  };
}

let storage: Storage;

/** A window whose media queries match a phone or a desktop. */
function viewport(phone: boolean): void {
  vi.stubGlobal("window", {
    ...globalThis.window,
    matchMedia: (query: string) => ({ matches: phone, media: query }),
  });
}

beforeEach(() => {
  storage = memoryStorage();
  vi.stubGlobal("localStorage", storage);
  resetSettingsViewForTests();
  useMainTabsStore.setState({ tabs: [], order: [], active: TERMINAL_TAB });
  useUiStore.setState({ mobileTab: "terminal" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetSettingsViewForTests();
});

describe("settings view", () => {
  it("starts on General", () => {
    expect(useSettingsViewStore.getState()).toEqual({
      tab: "general",
      builder: false,
      builderRequest: null,
    });
  });

  it("keeps the tab on this device", () => {
    showSettingsTab("theming");
    expect(useSettingsViewStore.getState().tab).toBe("theming");
    expect(storage.getItem(SETTINGS_TAB_KEY)).toBe("theming");
    // A new page, as after closing and opening Settings again.
    resetSettingsViewForTests();
    expect(useSettingsViewStore.getState().tab).toBe("theming");
    showSettingsTab("general");
    expect(storage.getItem(SETTINGS_TAB_KEY)).toBeNull();
  });

  it("ignores a stored tab it does not know", () => {
    storage.setItem(SETTINGS_TAB_KEY, "colors");
    resetSettingsViewForTests();
    expect(useSettingsViewStore.getState().tab).toBe("general");
  });

  it("opens the theme builder as a main tab on desktop", () => {
    viewport(false);
    openThemeBuilder({ kind: "theme", themeId: "deepSea" });
    expect(useMainTabsStore.getState().active).toBe(THEME_BUILDER_TAB);
    expect(useSettingsViewStore.getState().builder).toBe(false);
    expect(takeBuilderRequest()?.target).toEqual({ kind: "theme", themeId: "deepSea" });
    // Taken once.
    expect(takeBuilderRequest()).toBeNull();
  });

  it("opens the theme builder over Settings on a phone and goes back", () => {
    viewport(true);
    openThemeBuilder({ kind: "new" });
    expect(useSettingsViewStore.getState()).toMatchObject({ tab: "theming", builder: true });
    expect(useUiStore.getState().mobileTab).toBe("settings");
    expect(useMainTabsStore.getState().tabs).toEqual([]);
    closeThemeBuilderView();
    expect(useSettingsViewStore.getState()).toMatchObject({ tab: "theming", builder: false });
  });

  it("opens the builder for the old editor's targets", () => {
    viewport(false);
    openThemeEditor(null);
    expect(takeBuilderRequest()?.target).toEqual({ kind: "theme", themeId: null });
    const theme = { id: "imported", name: "Imported", scheme: "dark" as const };
    const draft = { theme, savedId: null, origin: theme };
    openThemeEditor("tmuxdeDark", draft);
    expect(takeBuilderRequest()?.target).toEqual({ kind: "import", draft });
    // Null resumes what the builder holds.
    openThemeBuilder();
    expect(takeBuilderRequest()?.target).toBeNull();
  });

  it("works without storage", () => {
    vi.stubGlobal("localStorage", undefined);
    resetSettingsViewForTests();
    showSettingsTab("theming");
    expect(useSettingsViewStore.getState().tab).toBe("theming");
  });
});

describe("settingsSectionTab", () => {
  it("knows the tab of every reveal target", () => {
    expect(settingsSectionTab("keyboard-shortcuts")).toBe("general");
    expect(settingsSectionTab("theming")).toBe("theming");
    expect(settingsSectionTab("theme-editor")).toBeUndefined();
    expect(settingsSectionTab("nowhere")).toBeUndefined();
  });
});
