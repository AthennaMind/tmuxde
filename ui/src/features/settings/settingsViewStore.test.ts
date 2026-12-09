import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settingsSectionTab } from "./settingsReveal";
import {
  SETTINGS_TAB_KEY,
  closeThemeEditor,
  openThemeEditor,
  resetSettingsViewForTests,
  showSettingsTab,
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

beforeEach(() => {
  storage = memoryStorage();
  vi.stubGlobal("localStorage", storage);
  resetSettingsViewForTests();
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetSettingsViewForTests();
});

describe("settings view", () => {
  it("starts on General", () => {
    expect(useSettingsViewStore.getState()).toEqual({ tab: "general", themeEditor: null });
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

  it("opens the theme editor on the Theming tab and goes back", () => {
    openThemeEditor("deepSea");
    expect(useSettingsViewStore.getState()).toEqual({
      tab: "theming",
      themeEditor: { themeId: "deepSea" },
    });
    closeThemeEditor();
    expect(useSettingsViewStore.getState()).toEqual({ tab: "theming", themeEditor: null });
    openThemeEditor(null);
    expect(useSettingsViewStore.getState().themeEditor).toEqual({ themeId: null });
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
    expect(settingsSectionTab("theme-editor")).toBe("theming");
    expect(settingsSectionTab("nowhere")).toBeUndefined();
  });
});
