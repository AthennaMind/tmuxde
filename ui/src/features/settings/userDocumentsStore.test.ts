import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getUserDocument, putUserDocument } from "@/features/connection/userDocumentsApi";
import { ThemesDocument, type ThemeEntry } from "@/protocol";
import {
  CONFLICT_MESSAGE,
  SETTINGS_SAVE_DELAY_MS,
  THEMES_CONFLICT_MESSAGE,
  THEMES_SAVE_DELAY_MS,
  USER_DOCUMENTS_CACHE_KEY,
  applySettingsPatch,
  clearUserDocumentsCache,
  conflictMessage,
  flushSettingsSave,
  flushThemesSave,
  readSettingsText,
  readThemesText,
  registerKeybindingsSink,
  registerSettingsSink,
  registerThemesSink,
  resetUserDocumentsForTests,
  updateThemesDocument,
  useUserDocumentsStore,
  type ThemesMutation,
} from "./userDocumentsStore";

vi.mock("@/features/connection/userDocumentsApi", () => ({
  getUserDocument: vi.fn(),
  putUserDocument: vi.fn(),
}));

const get = vi.mocked(getUserDocument);
const put = vi.mocked(putUserDocument);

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
let etagCounter = 0;

/** A fake hub: one text per document, a fresh etag per write. */
function serve(initial: { settings?: string; keybindings?: string; themes?: string } = {}) {
  const server = {
    settings: { text: initial.settings ?? "{}", etag: '"s0"' },
    keybindings: { text: initial.keybindings ?? "[]", etag: '"k0"' },
    themes: { text: initial.themes ?? "{}", etag: '"t0"' },
  };
  get.mockImplementation(async (name) => ({ kind: "ok", ...server[name] }));
  put.mockImplementation(async (name, text, etag) => {
    if (etag !== server[name].etag && etag !== "*") return { kind: "conflict" };
    etagCounter += 1;
    server[name] = { text, etag: `"w${etagCounter}"` };
    return { kind: "ok", text, etag: server[name].etag };
  });
  return server;
}

const settings = () => useUserDocumentsStore.getState().documents.settings;
const store = () => useUserDocumentsStore.getState();

beforeEach(() => {
  storage = memoryStorage();
  vi.stubGlobal("localStorage", storage);
  resetUserDocumentsForTests();
  get.mockReset();
  put.mockReset();
});

afterEach(() => {
  resetUserDocumentsForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("load", () => {
  it("stores text and etag, applies settings and caches both", async () => {
    serve({ settings: '{"files.wrapLines": true}' });
    const sink = vi.fn();
    registerSettingsSink(sink);
    expect(await store().load("settings")).toBe(true);
    expect(settings()).toMatchObject({
      text: '{"files.wrapLines": true}',
      etag: '"s0"',
      status: "ready",
    });
    expect(sink).toHaveBeenCalledWith({ "files.wrapLines": true });
    expect(JSON.parse(storage.getItem(USER_DOCUMENTS_CACHE_KEY)!)).toEqual({
      settings: { text: '{"files.wrapLines": true}', etag: '"s0"' },
    });
  });

  it("keeps current values when the text is broken", async () => {
    serve({ settings: "{" });
    const sink = vi.fn();
    registerSettingsSink(sink);
    await store().load("settings");
    expect(sink).not.toHaveBeenCalled();
    expect(settings()).toMatchObject({ text: "{", status: "ready" });
  });

  it("sends keybindings text to the keybindings sink", async () => {
    serve({ keybindings: '[{"key": "ctrl+k", "command": "palette.commands"}]' });
    const sink = vi.fn();
    registerKeybindingsSink(sink);
    await store().load("keybindings");
    expect(sink).toHaveBeenCalledWith('[{"key": "ctrl+k", "command": "palette.commands"}]');
  });

  it("marks an error and keeps the text when the hub is unreachable", async () => {
    get.mockResolvedValue({ kind: "network", message: "offline" });
    expect(await store().load("settings")).toBe(false);
    expect(settings()).toMatchObject({ status: "error", lastError: "offline", text: "{}" });
  });
});

describe("readSettingsText", () => {
  it("passes a document the hub accepts through the registry check", () => {
    const read = readSettingsText('{"files.wrapLines": true, "future.option": 1}');
    expect(read.valid).toBe(true);
    expect(read.document).toEqual({ "files.wrapLines": true, "future.option": 1 });
    expect(read.issues).toEqual([
      { severity: "warning", path: "future.option", message: "Unknown setting. It is kept." },
    ]);
  });

  it("applies the good keys of a file the hub schema refuses, one issue per key", () => {
    const read = readSettingsText('{"files.wrapLines": true, "Bad": 1}');
    expect(read.valid).toBe(true);
    expect(read.document["files.wrapLines"]).toBe(true);
    expect(read.issues.map((issue) => [issue.path, issue.severity])).toEqual([["Bad", "error"]]);
  });

  it("marks text that is not a JSON object as invalid", () => {
    expect(readSettingsText("{").valid).toBe(false);
    expect(readSettingsText("[]")).toMatchObject({ valid: false, document: {} });
    expect(readSettingsText("[]").issues).toHaveLength(1);
  });

  it("feeds the settings sink with the good keys of a refused file", async () => {
    serve({ settings: '{"files.wrapLines": true, "Bad": 1}' });
    const sink = vi.fn();
    registerSettingsSink(sink);
    await store().load("settings");
    expect(sink).toHaveBeenCalledWith({ "files.wrapLines": true, Bad: 1 });
  });
});

describe("cache", () => {
  it("hydrates both documents before the first fetch", () => {
    storage.setItem(
      USER_DOCUMENTS_CACHE_KEY,
      JSON.stringify({
        settings: { text: '{"panes.autoZoom": false}', etag: '"c1"' },
        keybindings: { text: "[]", etag: '"c2"' },
      }),
    );
    const settingsSink = vi.fn();
    const keybindingsSink = vi.fn();
    registerSettingsSink(settingsSink);
    registerKeybindingsSink(keybindingsSink);
    expect(store().hydrateFromCache()).toBe(true);
    expect(settings()).toMatchObject({ etag: '"c1"', status: "idle" });
    expect(settingsSink).toHaveBeenCalledWith({ "panes.autoZoom": false });
    expect(keybindingsSink).toHaveBeenCalledWith("[]");
  });

  it("delivers a cached document to a sink registered later", () => {
    storage.setItem(
      USER_DOCUMENTS_CACHE_KEY,
      JSON.stringify({ settings: { text: '{"touch.haptics": false}', etag: '"c1"' } }),
    );
    store().hydrateFromCache();
    const sink = vi.fn();
    registerSettingsSink(sink);
    expect(sink).toHaveBeenCalledWith({ "touch.haptics": false });
  });

  it("ignores a broken cache and clears it", () => {
    storage.setItem(USER_DOCUMENTS_CACHE_KEY, '{"settings": 3}');
    expect(store().hydrateFromCache()).toBe(false);
    clearUserDocumentsCache();
    expect(storage.getItem(USER_DOCUMENTS_CACHE_KEY)).toBeNull();
  });

  it("never replaces a server copy with the cache", async () => {
    serve({ settings: '{"touch.haptics": false}' });
    await store().load("settings");
    storage.setItem(
      USER_DOCUMENTS_CACHE_KEY,
      JSON.stringify({ settings: { text: "{}", etag: '"old"' } }),
    );
    expect(store().hydrateFromCache()).toBe(false);
    expect(settings().etag).toBe('"s0"');
  });
});

describe("updateSettings", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it("debounces patches into one save", async () => {
    const server = serve({ settings: '{"future.key": 1}' });
    await store().load("settings");
    store().updateSettings({ "terminal.cursorBlink": false });
    await vi.advanceTimersByTimeAsync(SETTINGS_SAVE_DELAY_MS - 1);
    store().updateSettings({ "files.wrapLines": true });
    await vi.advanceTimersByTimeAsync(SETTINGS_SAVE_DELAY_MS - 1);
    expect(put).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(put).toHaveBeenCalledTimes(1);
    expect(server.settings.text).toBe(
      '{\n  "future.key": 1,\n  "terminal.cursorBlink": false,\n  "files.wrapLines": true\n}\n',
    );
    expect(settings()).toMatchObject({ status: "ready", etag: server.settings.etag });
  });

  it("deletes keys patched to undefined", async () => {
    const server = serve({ settings: '{"files.wrapLines": true, "touch.haptics": false}' });
    await store().load("settings");
    store().updateSettings({ "files.wrapLines": undefined });
    await vi.advanceTimersByTimeAsync(SETTINGS_SAVE_DELAY_MS);
    expect(JSON.parse(server.settings.text)).toEqual({ "touch.haptics": false });
  });

  it("skips the save when nothing changes", async () => {
    serve({ settings: '{"files.wrapLines": true}' });
    await store().load("settings");
    store().updateSettings({ "files.wrapLines": true, "touch.haptics": undefined });
    await vi.advanceTimersByTimeAsync(SETTINGS_SAVE_DELAY_MS);
    expect(put).not.toHaveBeenCalled();
    expect(await flushSettingsSave()).toBe("unchanged");
  });

  it("loads first when no etag is known yet", async () => {
    const server = serve({ settings: '{"touch.haptics": false}' });
    store().updateSettings({ "files.wrapLines": true });
    await vi.advanceTimersByTimeAsync(SETTINGS_SAVE_DELAY_MS);
    expect(get).toHaveBeenCalledTimes(1);
    expect(JSON.parse(server.settings.text)).toEqual({
      "touch.haptics": false,
      "files.wrapLines": true,
    });
  });

  it("applies the saved document to the settings sink", async () => {
    serve();
    await store().load("settings");
    const sink = vi.fn();
    registerSettingsSink(sink);
    store().updateSettings({ "panes.showIndexes": false });
    await vi.advanceTimersByTimeAsync(SETTINGS_SAVE_DELAY_MS);
    expect(sink).toHaveBeenLastCalledWith({ "panes.showIndexes": false });
  });

  it("keeps an unsaved change on top of a reload during the pause", async () => {
    const server = serve();
    await store().load("settings");
    const sink = vi.fn();
    registerSettingsSink(sink);
    store().updateSettings({ "files.wrapLines": true });
    server.settings = { text: '{"touch.haptics": false}', etag: '"other"' };
    await store().noteChanged("settings", '"other"');
    expect(sink).toHaveBeenLastCalledWith({ "touch.haptics": false, "files.wrapLines": true });
    await vi.advanceTimersByTimeAsync(SETTINGS_SAVE_DELAY_MS);
    expect(JSON.parse(server.settings.text)).toEqual({
      "touch.haptics": false,
      "files.wrapLines": true,
    });
  });

  it("sends the pending patch before flush returns", async () => {
    const server = serve({ settings: '{"future.key": 1}' });
    await store().load("settings");
    store().updateSettings({ "terminal.cursorStyle": "bar" });
    const done = flushSettingsSave();
    // Already sent, so a sign-out that drops the token next cannot stop it.
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0]).toHaveLength(3);
    expect(await done).toBe("saved");
    expect(JSON.parse(server.settings.text)).toEqual({
      "future.key": 1,
      "terminal.cursorStyle": "bar",
    });
    // The pause ended with the flush. No second save follows.
    await vi.advanceTimersByTimeAsync(SETTINGS_SAVE_DELAY_MS);
    expect(put).toHaveBeenCalledTimes(1);
  });

  it("queues a flush behind a save in flight, then sends at once again", async () => {
    const server = serve();
    await store().load("settings");
    const hub = put.getMockImplementation()!;
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    put.mockImplementationOnce(async (...args) => {
      await gate;
      return hub(...args);
    });
    const first = store().save("settings", '{"files.wrapLines": true}\n');
    await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(1));

    store().updateSettings({ "touch.haptics": false });
    const flushed = flushSettingsSave();
    await Promise.resolve();
    expect(put).toHaveBeenCalledTimes(1);
    release();
    expect(await first).toBe("saved");
    expect(await flushed).toBe("saved");
    expect(put).toHaveBeenCalledTimes(2);
    expect(JSON.parse(server.settings.text)).toEqual({
      "files.wrapLines": true,
      "touch.haptics": false,
    });

    // Idle again, so the next flush sends before it returns.
    store().updateSettings({ "panes.autoZoom": false });
    void flushSettingsSave();
    expect(put).toHaveBeenCalledTimes(3);
  });

  it("refuses to patch text that is not an object", async () => {
    serve({ settings: "[1]" });
    await store().load("settings");
    store().updateSettings({ "files.wrapLines": true });
    await vi.advanceTimersByTimeAsync(SETTINGS_SAVE_DELAY_MS);
    expect(put).not.toHaveBeenCalled();
    expect(settings().status).toBe("error");
  });
});

describe("conflict", () => {
  it("reloads the server copy, which wins", async () => {
    const server = serve({ settings: '{"files.wrapLines": true}' });
    await store().load("settings");
    // Another browser saves in between.
    server.settings = { text: '{"touch.haptics": false}', etag: '"other"' };
    const sink = vi.fn();
    registerSettingsSink(sink);
    const mine = '{"files.wrapLines": false}';
    expect(await store().save("settings", mine)).toBe("conflict");
    expect(settings()).toMatchObject({
      status: "conflict",
      text: '{"touch.haptics": false}',
      etag: '"other"',
      lastError: CONFLICT_MESSAGE,
    });
    expect(sink).toHaveBeenLastCalledWith({ "touch.haptics": false });
  });

  it("overwrites with the refused text against the fresh etag", async () => {
    const server = serve();
    await store().load("settings");
    server.settings = { text: '{"touch.haptics": false}', etag: '"other"' };
    const mine = '{"files.wrapLines": false}';
    await store().save("settings", mine);
    expect(await store().save("settings", mine)).toBe("saved");
    expect(server.settings.text).toBe(mine);
    expect(settings()).toMatchObject({ status: "ready", lastError: null });
  });

  it("refuses text built from a copy that a reload replaced before the PUT", async () => {
    const server = serve();
    await store().load("settings");
    server.settings = { text: '{"touch.haptics": false}', etag: '"other"' };
    // The broadcast reload is queued first. The save was built from "{}".
    const noted = store().noteChanged("settings", '"other"');
    const mine = '{"files.wrapLines": true}';
    const saving = store().save("settings", mine);
    await noted;
    expect(await saving).toBe("conflict");
    expect(put).not.toHaveBeenCalled();
    expect(server.settings.text).toBe('{"touch.haptics": false}');
    expect(settings()).toMatchObject({
      status: "conflict",
      etag: '"other"',
      lastError: CONFLICT_MESSAGE,
    });
  });

  it("names the document in the conflict message", () => {
    expect(conflictMessage("settings")).toBe(CONFLICT_MESSAGE);
    expect(conflictMessage("keybindings")).toBe(CONFLICT_MESSAGE);
    expect(conflictMessage("themes")).toBe(THEMES_CONFLICT_MESSAGE);
  });

  it("dismisses the conflict", async () => {
    const server = serve();
    await store().load("settings");
    server.settings = { text: '{"touch.haptics": false}', etag: '"other"' };
    await store().save("settings", '{"files.wrapLines": false}');
    store().dismissConflict("settings");
    expect(settings()).toMatchObject({ status: "ready", lastError: null });
  });
});

describe("save", () => {
  it("does not send broken JSON", async () => {
    serve();
    await store().load("settings");
    expect(await store().save("settings", "{")).toBe("invalid");
    expect(put).not.toHaveBeenCalled();
    expect(settings().status).toBe("error");
  });

  it("shows the server's reason for an invalid document", async () => {
    serve();
    await store().load("keybindings");
    put.mockResolvedValueOnce({ kind: "invalid", message: "entry 0: unknown field" });
    expect(await store().save("keybindings", '[{"x": 1}]')).toBe("invalid");
    expect(store().documents.keybindings).toMatchObject({
      status: "error",
      lastError: "entry 0: unknown field",
      text: "[]",
    });
  });

  it("skips a save of the same text", async () => {
    serve({ keybindings: "[]" });
    await store().load("keybindings");
    expect(await store().save("keybindings", "[]")).toBe("unchanged");
    expect(put).not.toHaveBeenCalled();
  });
});

describe("sinks", () => {
  /** Errors thrown by queued microtasks, caught so the run does not fail. */
  function catchReports(): unknown[] {
    const reported: unknown[] = [];
    const queue = globalThis.queueMicrotask;
    vi.stubGlobal("queueMicrotask", (task: () => void) =>
      queue(() => {
        try {
          task();
        } catch (error) {
          reported.push(error);
        }
      }),
    );
    return reported;
  }

  it("records state and cache before a sink that throws, and reports it", async () => {
    const reported = catchReports();
    const server = serve({ settings: '{"files.wrapLines": true}' });
    registerSettingsSink(() => {
      throw new Error("settings sink broke");
    });
    expect(await store().load("settings")).toBe(true);
    expect(settings()).toMatchObject({ etag: '"s0"', status: "ready", lastError: null });

    expect(await store().save("settings", '{"touch.haptics": false}')).toBe("saved");
    expect(settings()).toMatchObject({
      text: '{"touch.haptics": false}',
      etag: server.settings.etag,
      status: "ready",
    });
    expect(JSON.parse(storage.getItem(USER_DOCUMENTS_CACHE_KEY)!)).toEqual({
      settings: { text: '{"touch.haptics": false}', etag: server.settings.etag },
    });
    await vi.waitFor(() => expect(reported).toHaveLength(2));
    expect(reported).toEqual([new Error("settings sink broke"), new Error("settings sink broke")]);
  });

  it("ends a themes save and a cache hydrate whose sink throws", async () => {
    const reported = catchReports();
    storage.setItem(
      USER_DOCUMENTS_CACHE_KEY,
      JSON.stringify({ themes: { text: "{}", etag: '"t0"' } }),
    );
    const server = serve();
    registerThemesSink(() => {
      throw new Error("themes sink broke");
    });
    expect(store().hydrateFromCache()).toBe(true);
    expect(themes()).toMatchObject({ text: "{}", etag: '"t0"' });

    void updateThemesDocument(putTheme(theme("mine")));
    expect(await flushThemesSave()).toBe("saved");
    expect(themes()).toMatchObject({ etag: server.themes.etag, status: "ready" });
    expect(JSON.parse(storage.getItem(USER_DOCUMENTS_CACHE_KEY)!).themes.etag).toBe(
      server.themes.etag,
    );
    await vi.waitFor(() => expect(reported).toHaveLength(2));
  });

  it("keeps a throwing sink from breaking its registration", async () => {
    const reported = catchReports();
    storage.setItem(
      USER_DOCUMENTS_CACHE_KEY,
      JSON.stringify({ keybindings: { text: "[]", etag: '"k0"' } }),
    );
    store().hydrateFromCache();
    expect(() =>
      registerKeybindingsSink(() => {
        throw new Error("keybindings sink broke");
      }),
    ).not.toThrow();
    await vi.waitFor(() => expect(reported).toHaveLength(1));
  });
});

describe("noteChanged", () => {
  it("reloads when the etag is new", async () => {
    const server = serve();
    await store().load("settings");
    server.settings = { text: '{"touch.haptics": false}', etag: '"other"' };
    await store().noteChanged("settings", '"other"');
    expect(settings().text).toBe('{"touch.haptics": false}');
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("ignores the broadcast of this browser's own save", async () => {
    serve();
    await store().load("settings");
    const own = `"w${etagCounter + 1}"`;
    const saving = store().save("settings", '{"touch.haptics": false}');
    // The broadcast can arrive before the PUT answer. It waits for the save.
    const noted = store().noteChanged("settings", own);
    await Promise.all([saving, noted]);
    expect(settings().etag).toBe(own);
    expect(get).toHaveBeenCalledTimes(1);
  });
});

describe("applySettingsPatch", () => {
  it("keeps key order and unknown keys", () => {
    expect(applySettingsPatch('{"b": 1, "a": 2}', { b: 3, c: 4 })).toEqual({
      text: '{\n  "b": 3,\n  "a": 2,\n  "c": 4\n}\n',
      changed: true,
    });
  });

  it("is null for text that is not an object", () => {
    expect(applySettingsPatch("[]", {})).toBeNull();
    expect(applySettingsPatch("{", {})).toBeNull();
  });
});

const themes = () => useUserDocumentsStore.getState().documents.themes;

const theme = (id: string, extra: Partial<ThemeEntry> = {}): ThemeEntry => ({
  id,
  name: id,
  scheme: "dark",
  ...extra,
});

/** A mutation that adds or replaces one theme. */
const putTheme =
  (entry: ThemeEntry): ThemesMutation =>
  (doc) => ({
    ...doc,
    themes: [...(doc.themes ?? []).filter((t) => t.id !== entry.id), entry],
  });

describe("readThemesText", () => {
  it("passes a document the hub takes through unchanged", () => {
    const doc = {
      themes: [theme("deepSea", { colors: { "surface.panel": "#111a2b" } })],
      devices: {
        "3f9a0c1d2e4b5a69": {
          name: "Pixel",
          mode: "dark",
          darkTheme: "deepSea",
          lightTheme: "tmuxdeLight",
          updatedAt: "2026-12-08T21:00:00Z",
        },
      },
    };
    expect(readThemesText(JSON.stringify(doc))).toEqual({ document: doc, issues: [], valid: true });
    expect(readThemesText("{}")).toEqual({ document: {}, issues: [], valid: true });
  });

  it("drops each invalid part with an issue and keeps the rest", () => {
    const text = JSON.stringify({
      extra: 1,
      themes: [
        theme("good"),
        { id: "Bad", name: "Bad", scheme: "dark" },
        theme("blocky", { colors: { "surface.panel": "url(x)" }, layout: { density: "default" } }),
        { ...theme("withField"), css: "body{}" },
        theme("good", { name: "Again" }),
        null,
      ],
      devices: {
        "3f9a0c1d2e4b5a69": {
          name: "Pixel",
          mode: "dark",
          darkTheme: "good",
          lightTheme: "tmuxdeLight",
          updatedAt: "2026-12-08T21:00:00Z",
        },
        NOTHEX: {},
        "0123456789abcdef": { name: "Mac", mode: "auto" },
      },
    });
    const read = readThemesText(text);
    expect(read.valid).toBe(true);
    expect(ThemesDocument.safeParse(read.document).success).toBe(true);
    expect(read.document.themes?.map((t) => t.id)).toEqual(["good", "blocky", "withField"]);
    expect(read.document.themes?.[1]).toEqual(theme("blocky", { layout: { density: "default" } }));
    expect(Object.keys(read.document.devices ?? {})).toEqual(["3f9a0c1d2e4b5a69"]);
    const paths = read.issues.map((issue) => issue.path);
    expect(paths).toEqual(
      expect.arrayContaining([
        "extra",
        "themes[1].id",
        "themes[2].colors.surface.panel",
        "themes[3].css",
        "themes[4].id",
        "themes[5]",
        "devices.NOTHEX",
      ]),
    );
    expect(paths.some((path) => path?.startsWith("devices.0123456789abcdef"))).toBe(true);
    expect(read.issues.every((issue) => issue.severity === "error")).toBe(true);
  });

  it("keeps the first 64 themes", () => {
    const list = Array.from({ length: 66 }, (_, i) => theme(`t${i}`));
    const read = readThemesText(JSON.stringify({ themes: list }));
    expect(read.document.themes).toHaveLength(64);
    expect(read.issues.map((issue) => issue.path)).toEqual(["themes[64]", "themes[65]"]);
  });

  it("never throws on hostile keys", () => {
    const text =
      '{"themes": [{"id": "a", "name": "A", "scheme": "dark", "__proto__": {"x": 1}, ' +
      '"constructor": 1}], "__proto__": 1}';
    const read = readThemesText(text);
    expect(read.document.themes).toEqual([theme("a", { name: "A" })]);
    expect(read.issues.map((issue) => issue.path)).toEqual(
      expect.arrayContaining(["__proto__", "themes[0].__proto__", "themes[0].constructor"]),
    );
    expect(Object.getPrototypeOf(read.document.themes?.[0])).toBe(Object.prototype);
  });

  it("reports a __proto__ key in colors, Monaco colors and devices, as the hub refuses it", () => {
    const text =
      '{"themes": [{"id": "a", "name": "A", "scheme": "dark", "colors": {"__proto__": "#fff"}}, ' +
      '{"id": "b", "name": "B", "scheme": "dark", "monaco": {"colors": {"__proto__": "#fff"}}}], ' +
      '"devices": {"__proto__": {"name": "Mac", "mode": "dark", "darkTheme": "a", ' +
      '"lightTheme": "tmuxdeLight", "updatedAt": "2026-12-08T21:00:00Z"}}}';
    const read = readThemesText(text);
    expect(read.document).toEqual({
      themes: [theme("a", { name: "A" }), theme("b", { name: "B" })],
      devices: {},
    });
    expect(read.issues.map((issue) => issue.path)).toEqual(
      expect.arrayContaining(["themes[0].colors.__proto__", "devices.__proto__"]),
    );
    expect(read.issues.some((issue) => issue.path?.startsWith("themes[1].monaco"))).toBe(true);
  });

  it("marks text that is not a JSON object as invalid", () => {
    expect(readThemesText("{")).toMatchObject({ valid: false, document: {} });
    expect(readThemesText("[]")).toMatchObject({ valid: false, document: {} });
    expect(readThemesText("null").issues).toHaveLength(1);
  });
});

describe("themes document", () => {
  it("loads, caches and hands the parsed document to the sink", async () => {
    const doc = { themes: [theme("deepSea")] };
    serve({ themes: JSON.stringify(doc) });
    const sink = vi.fn();
    registerThemesSink(sink);
    expect(await store().load("themes")).toBe(true);
    expect(themes()).toMatchObject({ etag: '"t0"', status: "ready" });
    expect(sink).toHaveBeenCalledWith(doc, []);
    expect(JSON.parse(storage.getItem(USER_DOCUMENTS_CACHE_KEY)!)).toEqual({
      themes: { text: JSON.stringify(doc), etag: '"t0"' },
    });
  });

  it("hands over the good parts of a file the hub would refuse", async () => {
    serve({ themes: JSON.stringify({ themes: [theme("ok"), theme("Bad")] }) });
    const sink = vi.fn();
    registerThemesSink(sink);
    await store().load("themes");
    expect(sink).toHaveBeenCalledWith({ themes: [theme("ok")] }, [
      expect.objectContaining({ severity: "error", path: "themes[1].id" }),
    ]);
  });

  it("keeps the current themes when the text is not an object", async () => {
    serve({ themes: "[" });
    const sink = vi.fn();
    registerThemesSink(sink);
    await store().load("themes");
    expect(sink).not.toHaveBeenCalled();
    expect(themes()).toMatchObject({ text: "[", status: "ready" });
  });

  it("hydrates the cached copy and delivers it to a sink registered later", () => {
    storage.setItem(
      USER_DOCUMENTS_CACHE_KEY,
      JSON.stringify({ themes: { text: '{"themes": []}', etag: '"c3"' } }),
    );
    expect(store().hydrateFromCache()).toBe(true);
    const sink = vi.fn();
    registerThemesSink(sink);
    expect(sink).toHaveBeenCalledWith({ themes: [] }, []);
  });

  it("resets with the empty document", async () => {
    const server = serve({ themes: JSON.stringify({ themes: [theme("a")] }) });
    await store().load("themes");
    expect(await store().save("themes", "{}")).toBe("saved");
    expect(server.themes.text).toBe("{}");
  });
});

describe("updateThemesDocument", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it("applies mutations in order after a pause and saves once", async () => {
    const server = serve({ themes: JSON.stringify({ themes: [theme("a")] }) });
    await store().load("themes");
    const sink = vi.fn();
    registerThemesSink(sink);
    const first = updateThemesDocument(putTheme(theme("b")));
    await vi.advanceTimersByTimeAsync(THEMES_SAVE_DELAY_MS - 1);
    const second = updateThemesDocument(putTheme(theme("a", { name: "A2" })));
    await vi.advanceTimersByTimeAsync(THEMES_SAVE_DELAY_MS - 1);
    expect(put).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await first).toBe("saved");
    expect(await second).toBe("saved");
    expect(put).toHaveBeenCalledTimes(1);
    const saved = { themes: [theme("b"), theme("a", { name: "A2" })] };
    expect(server.themes.text).toBe(`${JSON.stringify(saved, null, 2)}\n`);
    expect(sink).toHaveBeenLastCalledWith(saved, []);
    expect(themes()).toMatchObject({ status: "ready", etag: server.themes.etag });
  });

  it("hands the save to the hub before flush returns", async () => {
    serve();
    await store().load("themes");
    void updateThemesDocument(putTheme(theme("a")));
    const done = flushThemesSave();
    expect(put).toHaveBeenCalledTimes(1);
    expect(await done).toBe("saved");
    await vi.advanceTimersByTimeAsync(THEMES_SAVE_DELAY_MS);
    expect(put).toHaveBeenCalledTimes(1);
  });

  it("loads first when no etag is known yet", async () => {
    const server = serve({ themes: JSON.stringify({ themes: [theme("a")] }) });
    const saved = updateThemesDocument(putTheme(theme("b")));
    await vi.advanceTimersByTimeAsync(THEMES_SAVE_DELAY_MS);
    expect(await saved).toBe("saved");
    expect(get).toHaveBeenCalledTimes(1);
    expect(JSON.parse(server.themes.text)).toEqual({ themes: [theme("a"), theme("b")] });
  });

  it("reapplies the mutation once on a stale etag", async () => {
    const server = serve({ themes: JSON.stringify({ themes: [theme("a")] }) });
    await store().load("themes");
    // Another browser saves in between.
    server.themes = { text: JSON.stringify({ themes: [theme("other")] }), etag: '"other"' };
    const mutate = vi.fn(putTheme(theme("mine")));
    const saved = updateThemesDocument(mutate);
    await vi.advanceTimersByTimeAsync(THEMES_SAVE_DELAY_MS);
    expect(await saved).toBe("saved");
    expect(put).toHaveBeenCalledTimes(2);
    expect(mutate).toHaveBeenCalledTimes(2);
    expect(mutate.mock.calls[1]![0]).toEqual({ themes: [theme("other")] });
    expect(JSON.parse(server.themes.text)).toEqual({ themes: [theme("other"), theme("mine")] });
    expect(themes()).toMatchObject({ status: "ready", lastError: null });
  });

  it("lets the server copy win after a second stale etag", async () => {
    serve({ themes: "{}" });
    await store().load("themes");
    const sink = vi.fn();
    registerThemesSink(sink);
    sink.mockClear();
    put.mockResolvedValue({ kind: "conflict" });
    const saved = updateThemesDocument(putTheme(theme("mine")));
    await vi.advanceTimersByTimeAsync(THEMES_SAVE_DELAY_MS);
    expect(await saved).toBe("conflict");
    expect(put).toHaveBeenCalledTimes(2);
    expect(get).toHaveBeenCalledTimes(3);
    expect(themes()).toMatchObject({ status: "conflict", lastError: THEMES_CONFLICT_MESSAGE });
    // The retry still showed the change. The copy that won comes without it.
    expect(sink.mock.calls.map(([doc]) => doc)).toEqual([{ themes: [theme("mine")] }, {}]);
  });

  /** A mutation that adds one `x` to the name of theme `a` each time it applies. */
  const renameA: ThemesMutation = (doc) => ({
    ...doc,
    themes: (doc.themes ?? []).map((t) => (t.id === "a" ? { ...t, name: `${t.name}x` } : t)),
  });

  /** Names of theme `a` in every document the sink got. */
  const namesOfA = (sink: ReturnType<typeof vi.fn>) =>
    sink.mock.calls.map(([doc]) => (doc as ThemesDocument).themes?.find((t) => t.id === "a")?.name);

  it("never shows the server copy without the change during a stale retry", async () => {
    const server = serve({ themes: JSON.stringify({ themes: [theme("a")] }) });
    await store().load("themes");
    const sink = vi.fn();
    registerThemesSink(sink);
    sink.mockClear();
    // Another browser saves in between.
    server.themes = {
      text: JSON.stringify({ themes: [theme("a"), theme("other")] }),
      etag: '"other"',
    };
    const saved = updateThemesDocument(renameA);
    await vi.advanceTimersByTimeAsync(THEMES_SAVE_DELAY_MS);
    expect(await saved).toBe("saved");
    expect(put).toHaveBeenCalledTimes(2);
    // The reload and the saved text, each with the change applied once.
    expect(namesOfA(sink)).toEqual(["ax", "ax"]);
    expect(sink).toHaveBeenLastCalledWith(
      { themes: [theme("a", { name: "ax" }), theme("other")] },
      [],
    );
  });

  it("shows the change on the load before the first save", async () => {
    serve({ themes: JSON.stringify({ themes: [theme("a")] }) });
    const sink = vi.fn();
    registerThemesSink(sink);
    const saved = updateThemesDocument(renameA);
    await vi.advanceTimersByTimeAsync(THEMES_SAVE_DELAY_MS);
    expect(await saved).toBe("saved");
    expect(get).toHaveBeenCalledTimes(1);
    expect(namesOfA(sink)).toEqual(["ax", "ax"]);
  });

  it("shows the change on a reload queued before the save", async () => {
    const server = serve({ themes: JSON.stringify({ themes: [theme("a")] }) });
    await store().load("themes");
    const sink = vi.fn();
    registerThemesSink(sink);
    sink.mockClear();
    server.themes = {
      text: JSON.stringify({ themes: [theme("a"), theme("other")] }),
      etag: '"other"',
    };
    void updateThemesDocument(renameA);
    const noted = store().noteChanged("themes", '"other"');
    const saved = flushThemesSave();
    await noted;
    expect(await saved).toBe("saved");
    expect(put).toHaveBeenCalledTimes(1);
    expect(namesOfA(sink)).toEqual(["ax", "ax"]);
  });

  it("shows the stored copy again when the retry fails", async () => {
    const server = serve({ themes: JSON.stringify({ themes: [theme("a")] }) });
    await store().load("themes");
    const sink = vi.fn();
    registerThemesSink(sink);
    sink.mockClear();
    server.themes = { text: JSON.stringify({ themes: [theme("a")] }), etag: '"other"' };
    const hub = put.getMockImplementation()!;
    put.mockImplementationOnce(hub).mockResolvedValueOnce({ kind: "network", message: "offline" });
    const saved = updateThemesDocument(renameA);
    await vi.advanceTimersByTimeAsync(THEMES_SAVE_DELAY_MS);
    expect(await saved).toBe("error");
    expect(namesOfA(sink)).toEqual(["ax", "a"]);
    expect(themes()).toMatchObject({ status: "error", lastError: "offline" });
  });

  it("shows the stored copy again when a save fails after a reload during the pause", async () => {
    const server = serve({ themes: JSON.stringify({ themes: [theme("a")] }) });
    await store().load("themes");
    const sink = vi.fn();
    registerThemesSink(sink);
    sink.mockClear();
    const saved = updateThemesDocument(renameA);
    // Another browser saves while this change waits. The reload shows it.
    server.themes = {
      text: JSON.stringify({ themes: [theme("a"), theme("other")] }),
      etag: '"other"',
    };
    await store().noteChanged("themes", '"other"');
    expect(namesOfA(sink)).toEqual(["ax"]);
    put.mockResolvedValueOnce({ kind: "network", message: "offline" });
    await vi.advanceTimersByTimeAsync(THEMES_SAVE_DELAY_MS);
    expect(await saved).toBe("error");
    // The hub never got the change, so the sink stops showing it.
    expect(namesOfA(sink)).toEqual(["ax", "a"]);
    expect(sink).toHaveBeenLastCalledWith({ themes: [theme("a"), theme("other")] }, []);
  });

  it("keeps a waiting mutation on top of a reload during the pause", async () => {
    const server = serve();
    await store().load("themes");
    const sink = vi.fn();
    registerThemesSink(sink);
    const saved = updateThemesDocument(putTheme(theme("mine")));
    server.themes = { text: JSON.stringify({ themes: [theme("other")] }), etag: '"other"' };
    await store().noteChanged("themes", '"other"');
    expect(sink).toHaveBeenLastCalledWith({ themes: [theme("other"), theme("mine")] }, []);
    await vi.advanceTimersByTimeAsync(THEMES_SAVE_DELAY_MS);
    expect(await saved).toBe("saved");
    expect(put).toHaveBeenCalledTimes(1);
    expect(JSON.parse(server.themes.text)).toEqual({ themes: [theme("other"), theme("mine")] });
  });

  it("skips the save when the mutation changes nothing", async () => {
    serve({ themes: JSON.stringify({ themes: [theme("a")] }) });
    await store().load("themes");
    const saved = updateThemesDocument((doc) => doc);
    await vi.advanceTimersByTimeAsync(THEMES_SAVE_DELAY_MS);
    expect(await saved).toBe("unchanged");
    expect(put).not.toHaveBeenCalled();
  });

  it("refuses a mutation that breaks the schema or throws", async () => {
    serve();
    await store().load("themes");
    const tooMany = updateThemesDocument((doc) => ({
      ...doc,
      themes: Array.from({ length: 65 }, (_, i) => theme(`t${i}`)),
    }));
    await vi.advanceTimersByTimeAsync(THEMES_SAVE_DELAY_MS);
    expect(await tooMany).toBe("invalid");
    expect(themes().status).toBe("error");
    expect(themes().lastError).toMatch(/^Invalid themes/);

    const throws = updateThemesDocument(() => {
      throw new Error("boom");
    });
    await vi.advanceTimersByTimeAsync(THEMES_SAVE_DELAY_MS);
    expect(await throws).toBe("invalid");
    expect(themes().lastError).toBe("boom");
    expect(put).not.toHaveBeenCalled();
  });

  it("refuses to change text that is not an object", async () => {
    serve({ themes: "[]" });
    await store().load("themes");
    const saved = updateThemesDocument(putTheme(theme("a")));
    await vi.advanceTimersByTimeAsync(THEMES_SAVE_DELAY_MS);
    expect(await saved).toBe("invalid");
    expect(put).not.toHaveBeenCalled();
    expect(themes().status).toBe("error");
  });

  it("saves a repaired document without the parts the hub refuses, when asked", async () => {
    const server = serve({ themes: JSON.stringify({ themes: [theme("Bad"), theme("ok")] }) });
    await store().load("themes");
    const saved = updateThemesDocument(putTheme(theme("new")), { repair: true });
    await vi.advanceTimersByTimeAsync(THEMES_SAVE_DELAY_MS);
    expect(await saved).toBe("saved");
    expect(JSON.parse(server.themes.text)).toEqual({ themes: [theme("ok"), theme("new")] });
  });

  it("leaves a file with parts the hub refuses alone unless asked to repair", async () => {
    const text = JSON.stringify({ themes: [theme("Bad"), theme("ok")] });
    const server = serve({ themes: text });
    await store().load("themes");
    const sink = vi.fn();
    registerThemesSink(sink);
    sink.mockClear();
    const saved = updateThemesDocument(putTheme(theme("new")));
    await vi.advanceTimersByTimeAsync(THEMES_SAVE_DELAY_MS);
    expect(await saved).toBe("invalid");
    expect(put).not.toHaveBeenCalled();
    expect(server.themes.text).toBe(text);
    expect(themes()).toMatchObject({ status: "error" });
    expect(themes().lastError).toMatch(/parts the hub refuses/);
  });

  it("repairs when any change of one save asked for it", async () => {
    const server = serve({ themes: JSON.stringify({ themes: [theme("Bad"), theme("ok")] }) });
    await store().load("themes");
    const background = updateThemesDocument(putTheme(theme("quiet")));
    const confirmed = updateThemesDocument(putTheme(theme("new")), { repair: true });
    await vi.advanceTimersByTimeAsync(THEMES_SAVE_DELAY_MS);
    expect(await background).toBe("saved");
    expect(await confirmed).toBe("saved");
    expect(JSON.parse(server.themes.text)).toEqual({
      themes: [theme("ok"), theme("quiet"), theme("new")],
    });
    // The next save starts without repair again.
    server.themes = { text: JSON.stringify({ themes: [theme("Bad")] }), etag: '"bad"' };
    await store().noteChanged("themes", '"bad"');
    const later = updateThemesDocument(putTheme(theme("later")));
    await vi.advanceTimersByTimeAsync(THEMES_SAVE_DELAY_MS);
    expect(await later).toBe("invalid");
  });
});
