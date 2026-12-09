import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { ThemeEntry } from "@/protocol";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import {
  applyThemesDocument,
  resetThemingForTests,
  setThemeSelection,
  startTheming,
  useThemingStore,
} from "@/features/theming/themingStore";
import {
  applySettings,
  followThemeFont,
  getThemeFontSources,
  settingsFromStores,
  startSettingsBridge,
  stopSettingsBridge,
  subscribeThemeFontSources,
} from "./settingsBridge";
import { defaultToolbarKeys, useSettingsStore } from "./settingsStore";
import { explicitSettingKeys, resolveSettings, type SettingsPatch } from "./settingsSchema";
import {
  DEVICE_SETTINGS_KEY,
  readDeviceSettings,
  resetDeviceSettingsForTests,
} from "./deviceSettings";
import { getThemeSetting, resetThemeSettingForTests, setThemeSetting } from "@/theme/themeSetting";
import { REDUCE_MOTION_CACHE_KEY, resetReduceMotionForTests } from "@/theme/reduceMotion";
import { resetUserDocumentsForTests, useUserDocumentsStore } from "./userDocumentsStore";

vi.mock("@/features/connection/userDocumentsApi", () => ({
  getUserDocument: vi.fn(),
  putUserDocument: vi.fn(),
}));
vi.mock("@/theme/themeTokens", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/theme/themeTokens")>()),
  applyCompiledTheme: vi.fn(),
}));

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

const terminalDefaults = useTerminalStore.getState();
const settingsDefaults = useSettingsStore.getState();
let updateSettings: Mock<(patch: SettingsPatch) => void>;

beforeEach(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  resetDeviceSettingsForTests();
  resetThemeSettingForTests();
  resetReduceMotionForTests();
  resetThemingForTests();
  resetUserDocumentsForTests();
  useTerminalStore.setState(terminalDefaults, true);
  useSettingsStore.setState(settingsDefaults, true);
  updateSettings = vi.fn();
  useUserDocumentsStore.setState({ updateSettings });
  startSettingsBridge();
});

afterEach(() => {
  stopSettingsBridge();
  resetThemingForTests();
  resetUserDocumentsForTests();
  vi.unstubAllGlobals();
});

describe("settings bridge", () => {
  it("applies a document into the stores and the theme", () => {
    applySettings(
      resolveSettings({
        "appearance.theme": "light",
        "terminal.cursorStyle": "bar",
        "editor.fontWeight": 400,
        "touch.gesture.pinchToZoom": false,
        "touch.toolbarKeys": ["tab", "at"],
      }),
    );
    expect(getThemeSetting()).toBe("light");
    expect(useTerminalStore.getState().cursorStyle).toBe("bar");
    expect(useTerminalStore.getState().codeWeight).toBe(400);
    expect(useSettingsStore.getState().gestures.pinchToZoom).toBe(false);
    const visible = useSettingsStore.getState().toolbarKeys.filter((key) => key.visible);
    expect(visible.map((key) => key.id)).toEqual(["tab", "at"]);
    // Sequences still come from the defaults.
    expect(useSettingsStore.getState().toolbarKeys.map((key) => key.key)).toEqual(
      defaultToolbarKeys.map((key) => key.key),
    );
  });

  it("syncs terminal grouping and clears the preference when disabled", () => {
    applySettings(resolveSettings({ "tabs.terminalsFirst": true }));
    expect(useSettingsStore.getState().keepTerminalTabsFirst).toBe(true);
    expect(settingsFromStores()["tabs.terminalsFirst"]).toBe(true);
    expect(updateSettings).not.toHaveBeenCalled();
    useSettingsStore.getState().setKeepTerminalTabsFirst(false);
    expect(updateSettings).toHaveBeenLastCalledWith({ "tabs.terminalsFirst": undefined });
    useSettingsStore.getState().setKeepTerminalTabsFirst(true);
    expect(updateSettings).toHaveBeenLastCalledWith({ "tabs.terminalsFirst": true });
  });

  it("never writes back while applying", () => {
    applySettings(
      resolveSettings({
        "appearance.theme": "system",
        "terminal.scrollback": 9000,
        "files.wrapLines": true,
      }),
    );
    applySettings(resolveSettings({}));
    expect(updateSettings).not.toHaveBeenCalled();
    expect(readDeviceSettings()).toEqual({});
  });

  it("does not render when the applied values already match", () => {
    const listener = vi.fn();
    const stop = useTerminalStore.subscribe(listener);
    applySettings(settingsFromStores());
    stop();
    expect(listener).not.toHaveBeenCalled();
  });

  it("writes one key for one store action", () => {
    applySettings(resolveSettings({ "terminal.scrollback": 9000 }));
    useTerminalStore.getState().setCursorBlink(false);
    expect(updateSettings).toHaveBeenCalledTimes(1);
    expect(updateSettings).toHaveBeenCalledWith({ "terminal.cursorBlink": false });
  });

  it("deletes the key when a value goes back to its default", () => {
    applySettings(resolveSettings({ "files.wrapLines": true }));
    useSettingsStore.getState().setWrapLines(false);
    expect(updateSettings).toHaveBeenCalledWith({ "files.wrapLines": undefined });
  });

  it("skips a store write that matches the last resolved value", () => {
    vi.stubGlobal("window", { innerWidth: 200 });
    applySettings(resolveSettings({}, { "terminal.fontSize": 22 }));
    expect(useTerminalStore.getState().fontSize).toBe(16);
    // The window grows and the user zooms back to the value this device holds.
    vi.stubGlobal("window", { innerWidth: 2000 });
    useTerminalStore.getState().setFontSize(22);
    expect(useTerminalStore.getState().fontSize).toBe(22);
    expect(readDeviceSettings()).toEqual({});
    useTerminalStore.getState().setFontSize(20);
    expect(readDeviceSettings()).toEqual({ "terminal.fontSize": 20 });
  });

  it("writes gestures and toolbar keys as their own keys", () => {
    useSettingsStore.getState().setGesture("dragToScroll", false);
    expect(updateSettings).toHaveBeenLastCalledWith({ "touch.gesture.dragToScroll": false });
    useSettingsStore.getState().toggleToolbarKey("at");
    const [patch] = updateSettings.mock.calls.at(-1)!;
    expect(Object.keys(patch)).toEqual(["touch.toolbarKeys"]);
    expect(patch["touch.toolbarKeys"]).toContain("at");
  });

  it("routes device keys to this browser, not the document", () => {
    useTerminalStore.getState().setCodeZoom(1.3);
    useTerminalStore.getState().setGpuRendering(true);
    expect(updateSettings).not.toHaveBeenCalled();
    expect(readDeviceSettings()).toEqual({ "editor.zoom": 1.3, "terminal.gpuRendering": true });
  });

  it("does not write a font size clamped during apply", () => {
    vi.stubGlobal("window", { innerWidth: 200 });
    applySettings(resolveSettings({}, { "terminal.fontSize": 24 }));
    // 200px wide caps the font at 16.
    expect(useTerminalStore.getState().fontSize).toBe(16);
    useTerminalStore.getState().setCursorBlink(false);
    expect(readDeviceSettings()).toEqual({});
    expect(updateSettings).toHaveBeenCalledWith({ "terminal.cursorBlink": false });
  });

  it("keeps a theme picked in this tab on this device", () => {
    setThemeSetting("light");
    expect(readDeviceSettings()).toEqual({ "appearance.theme": "light" });
    // The default is a choice too. It must win over the document's value.
    setThemeSetting("dark");
    expect(readDeviceSettings()).toEqual({ "appearance.theme": "dark" });
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it("adopts a theme synced from another tab without writing", () => {
    setThemeSetting("light", "sync");
    expect(updateSettings).not.toHaveBeenCalled();
    // Picking it again here is no change.
    setThemeSetting("dark", "sync");
    setThemeSetting("dark");
    expect(updateSettings).not.toHaveBeenCalled();
    expect(readDeviceSettings()).toEqual({});
  });

  it("applies documents the store delivers to its sink", () => {
    useUserDocumentsStore.setState((state) => ({
      documents: {
        ...state.documents,
        settings: { ...state.documents.settings, text: '{"panes.autoZoom": false}', etag: '"a"' },
      },
    }));
    stopSettingsBridge();
    startSettingsBridge();
    expect(useSettingsStore.getState().autoZoom).toBe(false);
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it("applies this device's values on start, before any document", () => {
    stopSettingsBridge();
    localStorage.setItem(
      "tmuxde-device-settings",
      JSON.stringify({ "editor.zoom": 1.5, "terminal.gpuRendering": true }),
    );
    startSettingsBridge();
    expect(useTerminalStore.getState().codeZoom).toBe(1.5);
    expect(useTerminalStore.getState().gpuRendering).toBe(true);
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it("stops writing after stop", () => {
    stopSettingsBridge();
    useTerminalStore.getState().setCursorBlink(false);
    expect(updateSettings).not.toHaveBeenCalled();
  });
});

const wide: ThemeEntry = {
  id: "wide",
  name: "Wide",
  scheme: "dark",
  fonts: {
    terminal: { family: '"Fira Code", monospace', weight: 500 },
    code: { weight: 400 },
  },
};

const paper: ThemeEntry = {
  id: "paper",
  name: "Paper",
  scheme: "light",
  fonts: { code: { weight: 700 } },
};

const roomy: ThemeEntry = {
  id: "roomy",
  name: "Roomy",
  scheme: "dark",
  fonts: {
    terminal: { size: 16, weight: 300, boldWeight: 800, lineHeight: 1.4, letterSpacing: 0.05 },
  },
};

/** Compile and apply themes, as the theming sync does at boot. */
function withThemes(...themes: ThemeEntry[]): void {
  applyThemesDocument({ themes });
  startTheming();
}

describe("settings bridge, theme choice", () => {
  it("applies the theme selection and reduce motion without writing", () => {
    applySettings(
      resolveSettings(
        { "appearance.lightTheme": "paper" },
        {
          "appearance.darkTheme": "wide",
          "terminal.theme": "nord",
          "appearance.reduceMotion": "on",
        },
      ),
    );
    expect(useThemingStore.getState().selection).toEqual({
      darkTheme: "wide",
      lightTheme: "paper",
      terminalTheme: "nord",
    });
    expect(useSettingsStore.getState().reduceMotion).toBe("on");
    expect(localStorage.getItem(REDUCE_MOTION_CACHE_KEY)).toBe("on");
    expect(settingsFromStores()["appearance.darkTheme"]).toBe("wide");
    expect(updateSettings).not.toHaveBeenCalled();
    expect(readDeviceSettings()).toEqual({});
  });

  it("keeps a selection made through the theming store on this device", () => {
    setThemeSelection({ darkTheme: "wide" });
    setThemeSelection({ terminalTheme: "dracula" });
    expect(readDeviceSettings()).toEqual({
      "appearance.darkTheme": "wide",
      "terminal.theme": "dracula",
    });
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it("keeps reduce motion on this device and applies it", () => {
    useSettingsStore.getState().setReduceMotion("on");
    expect(readDeviceSettings()).toEqual({ "appearance.reduceMotion": "on" });
    expect(localStorage.getItem(REDUCE_MOTION_CACHE_KEY)).toBe("on");
    useSettingsStore.getState().setReduceMotion("system");
    expect(readDeviceSettings()).toEqual({ "appearance.reduceMotion": "system" });
    expect(localStorage.getItem(REDUCE_MOTION_CACHE_KEY)).toBeNull();
    expect(updateSettings).not.toHaveBeenCalled();
  });
});

describe("settings bridge, theme fonts", () => {
  it("uses the theme's fonts where the user set none, and never writes them", () => {
    withThemes(wide);
    const document = { "appearance.darkTheme": "wide" };
    applySettings(resolveSettings(document), explicitSettingKeys(document));
    const fonts = useThemingStore.getState().compiled.dark.fonts;
    expect(fonts.terminal.family).toBeTruthy();
    expect(useTerminalStore.getState()).toMatchObject({
      fontFamily: fonts.terminal.family,
      terminalWeight: 500,
      codeWeight: 400,
    });
    // An unrelated change writes only its own key.
    useTerminalStore.getState().setCursorBlink(false);
    expect(updateSettings).toHaveBeenCalledTimes(1);
    expect(updateSettings).toHaveBeenCalledWith({ "terminal.cursorBlink": false });
    expect(readDeviceSettings()).toEqual({});
  });

  it("lets explicit settings win, even at the default value", () => {
    withThemes(wide);
    const document = {
      "appearance.darkTheme": "wide",
      "terminal.fontWeight": 600,
      "terminal.fontFamily": "Menlo",
    };
    applySettings(resolveSettings(document), explicitSettingKeys(document));
    expect(useTerminalStore.getState()).toMatchObject({
      fontFamily: "Menlo",
      terminalWeight: 600,
      codeWeight: 400,
    });
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it("stores every pick, even one equal to this device's theme font", () => {
    withThemes(wide);
    const document = { "appearance.darkTheme": "wide" };
    applySettings(resolveSettings(document), explicitSettingKeys(document));
    useTerminalStore.getState().setTerminalWeight(700);
    expect(updateSettings).toHaveBeenLastCalledWith({ "terminal.fontWeight": 700 });
    // The theme here weighs 500. Another device may use a theme with another
    // weight, and the key is shared, so the pick must stay.
    useTerminalStore.getState().setTerminalWeight(500);
    expect(updateSettings).toHaveBeenLastCalledWith({ "terminal.fontWeight": 500 });
    useTerminalStore.getState().setTerminalWeight(600);
    expect(updateSettings).toHaveBeenLastCalledWith({ "terminal.fontWeight": 600 });
    // A theme change keeps the pick.
    setThemeSelection({ darkTheme: "tmuxdeDark" });
    setThemeSelection({ darkTheme: "wide" });
    expect(useTerminalStore.getState().terminalWeight).toBe(600);
    expect(updateSettings).toHaveBeenCalledTimes(3);
  });

  it("follows a theme change for fonts the user did not set", () => {
    withThemes(wide);
    const document = { "appearance.darkTheme": "wide" };
    applySettings(resolveSettings(document), explicitSettingKeys(document));
    useTerminalStore.getState().setCodeWeight(500);
    expect(updateSettings).toHaveBeenLastCalledWith({ "editor.fontWeight": 500 });
    updateSettings.mockClear();

    setThemeSelection({ darkTheme: "tmuxdeDark" });
    // Back to today's defaults, except the pick still waiting for its save.
    expect(useTerminalStore.getState()).toMatchObject({
      fontFamily: terminalDefaults.fontFamily,
      terminalWeight: 600,
      codeWeight: 500,
    });
    expect(updateSettings).not.toHaveBeenCalled();
    expect(readDeviceSettings()).toEqual({ "appearance.darkTheme": "tmuxdeDark" });
  });

  it("follows the scheme to the other theme's fonts", () => {
    withThemes(wide, paper);
    const document = { "appearance.darkTheme": "wide", "appearance.lightTheme": "paper" };
    applySettings(resolveSettings(document), explicitSettingKeys(document));
    expect(useTerminalStore.getState().codeWeight).toBe(400);
    setThemeSetting("light");
    expect(useTerminalStore.getState().codeWeight).toBe(700);
    expect(useTerminalStore.getState().terminalWeight).toBe(600);
    expect(updateSettings).not.toHaveBeenCalled();
    expect(readDeviceSettings()).toEqual({ "appearance.theme": "light" });
  });

  it("goes back to the theme's font on request", () => {
    withThemes(wide);
    const document = { "appearance.darkTheme": "wide", "terminal.fontWeight": 700 };
    applySettings(resolveSettings(document), explicitSettingKeys(document));
    expect(useTerminalStore.getState().terminalWeight).toBe(700);
    followThemeFont("terminal.fontWeight");
    expect(useTerminalStore.getState().terminalWeight).toBe(500);
    expect(updateSettings).toHaveBeenCalledTimes(1);
    expect(updateSettings).toHaveBeenCalledWith({ "terminal.fontWeight": undefined });
  });

  it("tells the Settings rows which fonts follow the theme", () => {
    const listener = vi.fn();
    const stop = subscribeThemeFontSources(listener);
    const document = { "terminal.fontWeight": 700 };
    applySettings(resolveSettings(document), explicitSettingKeys(document));
    expect(getThemeFontSources()).toEqual({
      "terminal.fontFamily": "theme",
      "terminal.fontSize": "theme",
      "terminal.fontWeight": "custom",
      "editor.fontWeight": "theme",
    });
    expect(listener).toHaveBeenCalledTimes(1);
    // The same object while nothing changes.
    const sources = getThemeFontSources();
    applySettings(resolveSettings(document), explicitSettingKeys(document));
    expect(getThemeFontSources()).toBe(sources);
    expect(listener).toHaveBeenCalledTimes(1);
    // A pick makes it custom. Following the theme makes it theme again.
    useTerminalStore.getState().setCodeWeight(500);
    expect(getThemeFontSources()["editor.fontWeight"]).toBe("custom");
    followThemeFont("terminal.fontWeight");
    expect(getThemeFontSources()["terminal.fontWeight"]).toBe("theme");
    expect(listener).toHaveBeenCalledTimes(3);
    stop();
  });

  it("applies the theme's terminal size, bold weight, line height and spacing", () => {
    withThemes(roomy);
    const document = { "appearance.darkTheme": "roomy" };
    applySettings(resolveSettings(document), explicitSettingKeys(document));
    expect(useTerminalStore.getState()).toMatchObject({
      fontSize: 16,
      terminalWeight: 300,
      terminalBoldWeight: 800,
      terminalLineHeight: 1.4,
      terminalLetterSpacing: 0.05,
    });
    setThemeSelection({ darkTheme: "tmuxdeDark" });
    expect(useTerminalStore.getState()).toMatchObject({
      terminalWeight: 600,
      terminalBoldWeight: 700,
      terminalLineHeight: 1.15,
      terminalLetterSpacing: 0,
    });
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it("lets a terminal size set on this device win, and drops it on request", () => {
    withThemes(roomy);
    const device = { "appearance.darkTheme": "roomy", "terminal.fontSize": 13 };
    applySettings(resolveSettings({}, device), explicitSettingKeys({}, device));
    expect(useTerminalStore.getState().fontSize).toBe(13);
    expect(getThemeFontSources()["terminal.fontSize"]).toBe("custom");
    followThemeFont("terminal.fontSize");
    expect(useTerminalStore.getState().fontSize).toBe(16);
    expect(getThemeFontSources()["terminal.fontSize"]).toBe("theme");
  });

  it("makes a size picked here custom", () => {
    withThemes(roomy);
    const document = { "appearance.darkTheme": "roomy" };
    applySettings(resolveSettings(document), explicitSettingKeys(document));
    useTerminalStore.getState().setFontSize(12);
    expect(readDeviceSettings()).toEqual({ "terminal.fontSize": 12 });
    expect(getThemeFontSources()["terminal.fontSize"]).toBe("custom");
    setThemeSelection({ darkTheme: "tmuxdeDark" });
    expect(useTerminalStore.getState().fontSize).toBe(12);
  });

  it("applies theme fonts from a document the store delivers", () => {
    withThemes(wide);
    stopSettingsBridge();
    useUserDocumentsStore.setState((state) => ({
      documents: {
        ...state.documents,
        settings: {
          ...state.documents.settings,
          text: '{"appearance.darkTheme": "wide", "editor.fontWeight": 600}',
          etag: '"a"',
        },
      },
    }));
    startSettingsBridge();
    expect(useTerminalStore.getState()).toMatchObject({ terminalWeight: 500, codeWeight: 600 });
    expect(updateSettings).not.toHaveBeenCalled();
  });
});

describe("settings bridge, other tabs", () => {
  /** A window whose storage events the test sends, as another tab would cause. */
  function otherTab() {
    const listeners = new Set<(event: StorageEvent) => void>();
    vi.stubGlobal("window", {
      addEventListener: (type: string, listener: (event: StorageEvent) => void) => {
        if (type === "storage") listeners.add(listener);
      },
      removeEventListener: (type: string, listener: (event: StorageEvent) => void) => {
        if (type === "storage") listeners.delete(listener);
      },
    });
    return {
      /** The other tab stores these device settings. */
      store(values: Record<string, unknown>) {
        localStorage.setItem(DEVICE_SETTINGS_KEY, JSON.stringify(values));
        for (const listener of listeners) listener({ key: DEVICE_SETTINGS_KEY } as StorageEvent);
      },
      /** A change to a key this bridge does not own. */
      other(key: string) {
        for (const listener of listeners) listener({ key } as StorageEvent);
      },
      listening: () => listeners.size,
    };
  }

  beforeEach(() => {
    stopSettingsBridge();
  });

  it("follows the theme choice, palette and motion another tab stored", () => {
    const tab = otherTab();
    startSettingsBridge();
    const values = {
      "appearance.theme": "light",
      "appearance.darkTheme": "wide",
      "appearance.lightTheme": "paper",
      "terminal.theme": "nord",
      "appearance.reduceMotion": "on",
    };
    tab.store(values);
    expect(useThemingStore.getState().selection).toEqual({
      darkTheme: "wide",
      lightTheme: "paper",
      terminalTheme: "nord",
    });
    expect(getThemeSetting()).toBe("light");
    expect(useSettingsStore.getState().reduceMotion).toBe("on");
    expect(localStorage.getItem(REDUCE_MOTION_CACHE_KEY)).toBe("on");
    // The other tab stored them. Nothing goes back from here.
    expect(updateSettings).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem(DEVICE_SETTINGS_KEY)!)).toEqual(values);

    // A later pick here is this tab's own and is stored as usual.
    setThemeSelection({ terminalTheme: "dracula" });
    expect(readDeviceSettings()["terminal.theme"]).toBe("dracula");
  });

  it("applies them over the held document, with its values as defaults", () => {
    useUserDocumentsStore.setState((state) => ({
      documents: {
        ...state.documents,
        settings: {
          ...state.documents.settings,
          text: '{"panes.autoZoom": false, "terminal.theme": "dracula"}',
          etag: '"a"',
        },
      },
    }));
    const tab = otherTab();
    startSettingsBridge();
    expect(useThemingStore.getState().selection.terminalTheme).toBe("dracula");

    tab.store({ "appearance.darkTheme": "wide" });
    expect(useSettingsStore.getState().autoZoom).toBe(false);
    expect(useThemingStore.getState().selection).toMatchObject({
      darkTheme: "wide",
      terminalTheme: "dracula",
    });

    // The other tab went back to the document's choice.
    tab.store({});
    expect(useThemingStore.getState().selection.darkTheme).toBe("tmuxdeDark");
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it("ignores other keys and stops listening after stop", () => {
    const tab = otherTab();
    startSettingsBridge();
    localStorage.setItem(DEVICE_SETTINGS_KEY, JSON.stringify({ "terminal.theme": "nord" }));
    tab.other("theme");
    expect(useThemingStore.getState().selection.terminalTheme).toBe("tmuxde");
    expect(tab.listening()).toBe(1);
    stopSettingsBridge();
    expect(tab.listening()).toBe(0);
  });
});
