import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceAppearance, ThemesDocument } from "@/protocol";
import {
  flushThemesSave,
  resetUserDocumentsForTests,
  updateThemesDocument,
  useUserDocumentsStore,
} from "@/features/settings/userDocumentsStore";
import { getThemeSetting, resetThemeSettingForTests, setThemeSetting } from "@/theme/themeSetting";
import { getDeviceIdentity, renameDevice, resetDeviceIdentityForTests } from "./deviceIdentity";
import {
  DEVICE_PUBLISH_DELAY_MS,
  adoptDeviceChoice,
  currentDeviceChoice,
  defaultChoicePatch,
  deviceEntry,
  followsDefaults,
  makeDefaultForNewDevices,
  newDeviceChoice,
  removeDeviceEntry,
  sameDeviceEntry,
  startDeviceChoicePublishing,
  stopDeviceChoicePublishing,
  withDeviceEntry,
  withoutDeviceEntry,
} from "./themeDevices";
import {
  DEFAULT_THEME_SELECTION,
  applyThemesDocument,
  resetThemingForTests,
  setThemeSelection,
  useThemingStore,
} from "./themingStore";

vi.mock("@/features/connection/userDocumentsApi", () => ({
  getUserDocument: vi.fn(),
  putUserDocument: vi.fn(),
}));
vi.mock("@/features/settings/userDocumentsStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/settings/userDocumentsStore")>()),
  updateThemesDocument: vi.fn(() => Promise.resolve("saved")),
  flushThemesSave: vi.fn(() => Promise.resolve("unchanged")),
}));

const update = vi.mocked(updateThemesDocument);
const flush = vi.mocked(flushThemesSave);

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

function entry(overrides: Partial<DeviceAppearance> = {}): DeviceAppearance {
  return {
    name: "Desk",
    mode: "dark",
    darkTheme: "tmuxdeDark",
    lightTheme: "tmuxdeLight",
    terminalTheme: "tmuxde",
    updatedAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

/** The themes document as loaded from the hub in this page. A new etag is a reload. */
function themesReady(etag = '"t1"'): void {
  useUserDocumentsStore.setState((state) => ({
    documents: {
      ...state.documents,
      themes: { ...state.documents.themes, status: "ready", etag },
    },
  }));
}

/** The settings document as the hub holds it: the defaults for new devices. */
function settingsDocument(text: string): void {
  useUserDocumentsStore.setState((state) => ({
    documents: { ...state.documents, settings: { ...state.documents.settings, text } },
  }));
}

/** The mutation of the last `updateThemesDocument` call. */
function lastMutation(): (document: ThemesDocument) => ThemesDocument {
  return update.mock.calls.at(-1)![0];
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-08T21:00:00.000Z"));
  vi.stubGlobal("localStorage", memoryStorage());
  vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0" });
  resetDeviceIdentityForTests();
  resetThemeSettingForTests();
  resetThemingForTests();
  resetUserDocumentsForTests();
  update.mockClear();
  flush.mockClear();
});

afterEach(() => {
  stopDeviceChoicePublishing();
  resetThemingForTests();
  resetUserDocumentsForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("withDeviceEntry", () => {
  it("adds or replaces this device's entry", () => {
    const before: ThemesDocument = { themes: [], devices: { aaaaaaaaaaaaaaaa: entry() } };
    const next = withDeviceEntry(before, "bbbbbbbbbbbbbbbb", entry({ name: "Phone" }));
    expect(Object.keys(next.devices!)).toEqual(["aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb"]);
    expect(next.themes).toBe(before.themes);
    // Pure: the document it got is unchanged.
    expect(Object.keys(before.devices!)).toEqual(["aaaaaaaaaaaaaaaa"]);
  });

  it("returns the same document when the entry already matches", () => {
    const before: ThemesDocument = { devices: { aaaaaaaaaaaaaaaa: entry() } };
    const later = entry({ updatedAt: "2026-12-08T21:00:00.000Z" });
    expect(withDeviceEntry(before, "aaaaaaaaaaaaaaaa", later)).toBe(before);
  });

  it("drops the oldest other device beyond the limit", () => {
    const devices: Record<string, DeviceAppearance> = {
      aaaaaaaaaaaaaaaa: entry({ updatedAt: "2026-12-03T00:00:00.000Z" }),
      bbbbbbbbbbbbbbbb: entry({ updatedAt: "2026-11-01T00:00:00.000Z" }),
      cccccccccccccccc: entry({ updatedAt: "2026-12-05T00:00:00.000Z" }),
    };
    // This device's own old entry is never the one dropped.
    devices.dddddddddddddddd = entry({ updatedAt: "2020-01-01T00:00:00.000Z" });
    const next = withDeviceEntry(
      { devices },
      "dddddddddddddddd",
      entry({ mode: "light", updatedAt: "2026-12-08T21:00:00.000Z" }),
      3,
    );
    expect(Object.keys(next.devices!).sort()).toEqual([
      "aaaaaaaaaaaaaaaa",
      "cccccccccccccccc",
      "dddddddddddddddd",
    ]);
  });
});

describe("withoutDeviceEntry", () => {
  it("removes one entry and leaves the rest", () => {
    const before: ThemesDocument = {
      themes: [],
      devices: { aaaaaaaaaaaaaaaa: entry(), bbbbbbbbbbbbbbbb: entry({ name: "Phone" }) },
    };
    const next = withoutDeviceEntry(before, "aaaaaaaaaaaaaaaa");
    expect(next.devices).toEqual({ bbbbbbbbbbbbbbbb: entry({ name: "Phone" }) });
    expect(next.themes).toBe(before.themes);
    // Pure: the document it got is unchanged.
    expect(Object.keys(before.devices!)).toEqual(["aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb"]);
  });

  it("returns the same document when the entry is gone already", () => {
    const before: ThemesDocument = { devices: { aaaaaaaaaaaaaaaa: entry() } };
    expect(withoutDeviceEntry(before, "bbbbbbbbbbbbbbbb")).toBe(before);
    const empty: ThemesDocument = {};
    expect(withoutDeviceEntry(empty, "aaaaaaaaaaaaaaaa")).toBe(empty);
    // A key of Object.prototype is no entry.
    expect(withoutDeviceEntry(before, "toString")).toBe(before);
  });
});

describe("removeDeviceEntry", () => {
  it("deletes another device's entry right away", async () => {
    await expect(removeDeviceEntry("aaaaaaaaaaaaaaaa")).resolves.toBe("saved");
    expect(update).toHaveBeenCalledTimes(1);
    expect(flush).toHaveBeenCalledTimes(1);
    const next = lastMutation()({
      devices: { aaaaaaaaaaaaaaaa: entry(), bbbbbbbbbbbbbbbb: entry({ name: "Phone" }) },
    });
    expect(Object.keys(next.devices!)).toEqual(["bbbbbbbbbbbbbbbb"]);
  });

  it("never removes this device's own entry", async () => {
    await expect(removeDeviceEntry(getDeviceIdentity().id)).resolves.toBe("unchanged");
    expect(update).not.toHaveBeenCalled();
    expect(flush).not.toHaveBeenCalled();
  });
});

describe("defaults for new devices", () => {
  it("takes settings.json values over the built in defaults", () => {
    expect(newDeviceChoice("{}")).toEqual({ mode: "dark", ...DEFAULT_THEME_SELECTION });
    expect(
      newDeviceChoice(
        JSON.stringify({
          "appearance.theme": "light",
          "appearance.lightTheme": "solarizedLight",
          // Not a theme id: the built in default stays.
          "appearance.darkTheme": "Not An Id",
        }),
      ),
    ).toEqual({ ...DEFAULT_THEME_SELECTION, mode: "light", lightTheme: "solarizedLight" });
    expect(newDeviceChoice("not json")).toEqual({ mode: "dark", ...DEFAULT_THEME_SELECTION });
  });

  it("follows the defaults with the defaults for new devices and the default name", () => {
    const { name } = getDeviceIdentity();
    const defaults = { mode: "dark" as const, ...DEFAULT_THEME_SELECTION };
    expect(followsDefaults(defaults, name)).toBe(true);
    expect(followsDefaults({ ...defaults, mode: "system" }, name)).toBe(false);
    expect(followsDefaults({ ...defaults, terminalTheme: "nord" }, name)).toBe(false);
    expect(followsDefaults(defaults, "Studio")).toBe(false);

    settingsDocument('{"appearance.theme": "system"}');
    expect(followsDefaults(defaults, name)).toBe(false);
    expect(followsDefaults({ ...defaults, mode: "system" }, name)).toBe(true);
  });
});

describe("device entries", () => {
  it("builds an entry that passes the schema, or none", () => {
    const now = new Date("2026-12-08T21:00:00.000Z");
    const choice = {
      mode: "system" as const,
      darkTheme: "deepSea",
      lightTheme: "tmuxdeLight",
      terminalTheme: "nord",
    };
    expect(deviceEntry(choice, "Desk", now)).toEqual({
      name: "Desk",
      ...choice,
      updatedAt: "2026-12-08T21:00:00.000Z",
    });
    expect(deviceEntry({ ...choice, darkTheme: "Not An Id" }, "Desk", now)).toBeNull();
  });

  it("compares without the time and treats a missing palette as tmuxde", () => {
    const withoutPalette = entry();
    delete withoutPalette.terminalTheme;
    expect(sameDeviceEntry(withoutPalette, entry({ updatedAt: "2027-01-01T00:00:00Z" }))).toBe(
      true,
    );
    expect(sameDeviceEntry(entry(), entry({ terminalTheme: "nord" }))).toBe(false);
    expect(sameDeviceEntry(undefined, entry())).toBe(false);
  });
});

describe("publishing", () => {
  it("waits for a themes document loaded from the hub", () => {
    setThemeSetting("light");
    startDeviceChoicePublishing();
    vi.advanceTimersByTime(DEVICE_PUBLISH_DELAY_MS * 2);
    expect(update).not.toHaveBeenCalled();

    themesReady();
    vi.advanceTimersByTime(DEVICE_PUBLISH_DELAY_MS - 1);
    expect(update).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(update).toHaveBeenCalledTimes(1);
    const { id } = getDeviceIdentity();
    expect(lastMutation()({}).devices).toEqual({
      [id]: {
        name: "Firefox on Linux",
        mode: "light",
        darkTheme: "tmuxdeDark",
        lightTheme: "tmuxdeLight",
        terminalTheme: "tmuxde",
        // Fake timers move the clock: written when the pause ended.
        updatedAt: new Date().toISOString(),
      },
    });
  });

  it("writes nothing for a fresh device on the defaults", () => {
    themesReady();
    startDeviceChoicePublishing();
    vi.advanceTimersByTime(DEVICE_PUBLISH_DELAY_MS);
    // Another device writes, and the document reloads without this one.
    applyThemesDocument({ devices: { aaaaaaaaaaaaaaaa: entry() } });
    themesReady('"t2"');
    vi.advanceTimersByTime(DEVICE_PUBLISH_DELAY_MS * 3);
    expect(update).not.toHaveBeenCalled();
  });

  it("counts the defaults in settings.json as the defaults", () => {
    settingsDocument('{"appearance.theme": "light", "terminal.theme": "nord"}');
    setThemeSetting("light");
    setThemeSelection({ terminalTheme: "nord" });
    themesReady();
    startDeviceChoicePublishing();
    vi.advanceTimersByTime(DEVICE_PUBLISH_DELAY_MS);
    expect(update).not.toHaveBeenCalled();

    // Dark is the built in mode, but not what new devices get here.
    setThemeSetting("dark");
    vi.advanceTimersByTime(DEVICE_PUBLISH_DELAY_MS);
    expect(update).toHaveBeenCalledTimes(1);
    expect(lastMutation()({}).devices![getDeviceIdentity().id]).toMatchObject({
      mode: "dark",
      terminalTheme: "nord",
    });
  });

  it("writes once the choice leaves the defaults and keeps the entry on a return", () => {
    themesReady();
    startDeviceChoicePublishing();
    vi.advanceTimersByTime(DEVICE_PUBLISH_DELAY_MS);
    expect(update).not.toHaveBeenCalled();

    setThemeSelection({ terminalTheme: "nord" });
    vi.advanceTimersByTime(DEVICE_PUBLISH_DELAY_MS);
    expect(update).toHaveBeenCalledTimes(1);
    const { id, name } = getDeviceIdentity();
    expect(lastMutation()({}).devices![id]).toMatchObject({ name, terminalTheme: "nord" });

    // The save landed. Back to the defaults: the entry says so, it stays.
    applyThemesDocument({ devices: { [id]: entry({ name, terminalTheme: "nord" }) } });
    themesReady('"t2"');
    setThemeSelection({ terminalTheme: "tmuxde" });
    vi.advanceTimersByTime(DEVICE_PUBLISH_DELAY_MS);
    expect(update).toHaveBeenCalledTimes(2);
    expect(
      lastMutation()({ devices: { [id]: entry({ name, terminalTheme: "nord" }) } }).devices![id],
    ).toMatchObject({ name, mode: "dark", terminalTheme: "tmuxde" });
  });

  it("writes an entry for a renamed device on the defaults", () => {
    themesReady();
    startDeviceChoicePublishing();
    vi.advanceTimersByTime(DEVICE_PUBLISH_DELAY_MS);
    expect(update).not.toHaveBeenCalled();
    renameDevice("Studio");
    vi.advanceTimersByTime(DEVICE_PUBLISH_DELAY_MS);
    expect(update).toHaveBeenCalledTimes(1);
    expect(lastMutation()({}).devices![getDeviceIdentity().id]).toMatchObject({
      name: "Studio",
      mode: "dark",
      darkTheme: "tmuxdeDark",
    });
  });

  it("leaves an entry another tab wrote while this tab sat on the defaults", () => {
    themesReady();
    startDeviceChoicePublishing();
    vi.advanceTimersByTime(DEVICE_PUBLISH_DELAY_MS);

    // The other tab picked a palette and published it. This tab reloads
    // the document before it heard of the pick.
    const { id, name } = getDeviceIdentity();
    applyThemesDocument({ devices: { [id]: entry({ name, terminalTheme: "nord" }) } });
    themesReady('"t2"');
    vi.advanceTimersByTime(DEVICE_PUBLISH_DELAY_MS * 3);
    expect(update).not.toHaveBeenCalled();
  });

  it("publishes a changed choice once after the pause", () => {
    themesReady();
    const { id, name } = getDeviceIdentity();
    applyThemesDocument({ devices: { [id]: entry({ name }) } });
    startDeviceChoicePublishing();
    vi.advanceTimersByTime(DEVICE_PUBLISH_DELAY_MS);
    // The entry matches. Nothing to write.
    expect(update).not.toHaveBeenCalled();

    setThemeSetting("light");
    setThemeSelection({ lightTheme: "paper" });
    setThemeSelection({ terminalTheme: "nord" });
    vi.advanceTimersByTime(DEVICE_PUBLISH_DELAY_MS);
    expect(update).toHaveBeenCalledTimes(1);
    const next = lastMutation()({ devices: { [id]: entry({ name }) } });
    expect(next.devices![id]).toMatchObject({
      mode: "light",
      lightTheme: "paper",
      terminalTheme: "nord",
    });
  });

  it("publishes a rename", () => {
    themesReady();
    const { id, name } = getDeviceIdentity();
    applyThemesDocument({ devices: { [id]: entry({ name }) } });
    startDeviceChoicePublishing();
    renameDevice("Studio");
    vi.advanceTimersByTime(DEVICE_PUBLISH_DELAY_MS);
    expect(update).toHaveBeenCalledTimes(1);
    expect(lastMutation()({}).devices![id]!.name).toBe("Studio");
  });

  it("skips a choice the schema would refuse", () => {
    themesReady();
    setThemeSelection({ darkTheme: "Not An Id" });
    startDeviceChoicePublishing();
    vi.advanceTimersByTime(DEVICE_PUBLISH_DELAY_MS);
    expect(update).not.toHaveBeenCalled();
  });

  it("leaves an entry another tab of this browser wrote", () => {
    themesReady();
    const { id, name } = getDeviceIdentity();
    applyThemesDocument({ devices: { [id]: entry({ name }) } });
    startDeviceChoicePublishing();
    vi.advanceTimersByTime(DEVICE_PUBLISH_DELAY_MS);
    expect(update).not.toHaveBeenCalled();

    // The other tab picked a palette and published it. This tab reloads the
    // document before it heard of the pick. Writing its old choice back
    // would start a loop between the tabs.
    applyThemesDocument({ devices: { [id]: entry({ name, terminalTheme: "nord" }) } });
    themesReady('"t2"');
    vi.advanceTimersByTime(DEVICE_PUBLISH_DELAY_MS * 5);
    expect(update).not.toHaveBeenCalled();

    // The shared device settings bring the pick here too. Same entry, no write.
    setThemeSelection({ terminalTheme: "nord" });
    vi.advanceTimersByTime(DEVICE_PUBLISH_DELAY_MS);
    expect(update).not.toHaveBeenCalled();
  });

  it("writes the entry again when a reload lacks it", () => {
    themesReady();
    setThemeSelection({ terminalTheme: "nord" });
    const { id, name } = getDeviceIdentity();
    applyThemesDocument({ devices: { [id]: entry({ name, terminalTheme: "nord" }) } });
    startDeviceChoicePublishing();
    vi.advanceTimersByTime(DEVICE_PUBLISH_DELAY_MS);
    expect(update).not.toHaveBeenCalled();

    // Another device dropped this one past the limit, or removed it.
    applyThemesDocument({ devices: { aaaaaaaaaaaaaaaa: entry() } });
    vi.advanceTimersByTime(DEVICE_PUBLISH_DELAY_MS);
    expect(update).toHaveBeenCalledTimes(1);
    expect(lastMutation()({}).devices![id]).toMatchObject({ name, terminalTheme: "nord" });
  });

  it("stays off the list after a removal while on the defaults", () => {
    themesReady();
    const { id, name } = getDeviceIdentity();
    applyThemesDocument({ devices: { [id]: entry({ name }) } });
    startDeviceChoicePublishing();
    vi.advanceTimersByTime(DEVICE_PUBLISH_DELAY_MS);
    applyThemesDocument({ devices: { aaaaaaaaaaaaaaaa: entry() } });
    vi.advanceTimersByTime(DEVICE_PUBLISH_DELAY_MS * 3);
    expect(update).not.toHaveBeenCalled();
  });

  it("never writes a file with parts the hub refuses", () => {
    themesReady();
    applyThemesDocument({}, [{ severity: "error", message: "Bad name", path: "themes[0].name" }]);
    startDeviceChoicePublishing();
    setThemeSetting("light");
    vi.advanceTimersByTime(DEVICE_PUBLISH_DELAY_MS * 3);
    expect(update).not.toHaveBeenCalled();

    // Fixed on the server: the waiting choice goes out with the next load.
    applyThemesDocument({}, []);
    themesReady('"t2"');
    vi.advanceTimersByTime(DEVICE_PUBLISH_DELAY_MS);
    expect(update).toHaveBeenCalledTimes(1);
    expect(lastMutation()({}).devices![getDeviceIdentity().id]!.mode).toBe("light");
  });

  it("tries again with the next document after a save that did not land", async () => {
    update.mockResolvedValueOnce("error");
    themesReady();
    setThemeSetting("system");
    startDeviceChoicePublishing();
    await vi.advanceTimersByTimeAsync(DEVICE_PUBLISH_DELAY_MS);
    expect(update).toHaveBeenCalledTimes(1);
    themesReady('"t2"');
    await vi.advanceTimersByTimeAsync(DEVICE_PUBLISH_DELAY_MS);
    expect(update).toHaveBeenCalledTimes(2);
  });

  it("stops publishing after stop", () => {
    themesReady();
    startDeviceChoicePublishing();
    stopDeviceChoicePublishing();
    setThemeSetting("light");
    vi.advanceTimersByTime(DEVICE_PUBLISH_DELAY_MS * 2);
    expect(update).not.toHaveBeenCalled();
  });
});

describe("adopt and make default", () => {
  it("copies another device's choice into this device's stores", () => {
    const older = entry({ mode: "light" });
    delete older.terminalTheme;
    applyThemesDocument({
      devices: {
        aaaaaaaaaaaaaaaa: entry({ mode: "system", darkTheme: "deepSea", terminalTheme: "nord" }),
        bbbbbbbbbbbbbbbb: older,
      },
    });
    expect(adoptDeviceChoice("aaaaaaaaaaaaaaaa")).toBe(true);
    expect(currentDeviceChoice()).toEqual({
      mode: "system",
      darkTheme: "deepSea",
      lightTheme: "tmuxdeLight",
      terminalTheme: "nord",
    });
    expect(adoptDeviceChoice("bbbbbbbbbbbbbbbb")).toBe(true);
    expect(getThemeSetting()).toBe("light");
    expect(useThemingStore.getState().selection.terminalTheme).toBe("tmuxde");
    expect(adoptDeviceChoice("cccccccccccccccc")).toBe(false);
  });

  it("writes the current choice into settings.json, defaults as deletions", () => {
    expect(
      defaultChoicePatch({
        mode: "dark",
        darkTheme: "tmuxdeDark",
        lightTheme: "paper",
        terminalTheme: "nord",
      }),
    ).toEqual({
      "appearance.theme": undefined,
      "appearance.darkTheme": undefined,
      "appearance.lightTheme": "paper",
      "terminal.theme": "nord",
    });

    const updateSettings = vi.fn();
    useUserDocumentsStore.setState({ updateSettings });
    setThemeSetting("system");
    setThemeSelection({ darkTheme: "deepSea" });
    makeDefaultForNewDevices();
    expect(updateSettings).toHaveBeenCalledWith({
      "appearance.theme": "system",
      "appearance.darkTheme": "deepSea",
      "appearance.lightTheme": undefined,
      "terminal.theme": undefined,
    });
  });
});
