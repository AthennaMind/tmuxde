import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "@/shared/ui/kit";
import { getUserDocument, putUserDocument } from "@/features/connection/userDocumentsApi";
import type { ConnectionState, ServerMessage } from "@/protocol";
import { useKeybindingsStore } from "@/features/keybindings/keybindingsStore";
import {
  documentToast,
  isEmptySettingsText,
  migrationStep,
  shouldFinishMigration,
  shouldLoadDocuments,
  shouldPrepareMigration,
  startUserDocumentsSync,
} from "./settingsSync";
import { useSettingsStore } from "./settingsStore";
import { getThemeSetting } from "@/theme/themeSetting";
import {
  CONFLICT_MESSAGE,
  THEMES_CONFLICT_MESSAGE,
  USER_DOCUMENTS_CACHE_KEY,
  documentToastId,
  flushThemesSave,
  updateThemesDocument,
  useUserDocumentsStore,
  type UserDocumentState,
} from "./userDocumentsStore";
import { themesFailureToast } from "@/features/theming/themeEditing";
import { LEGACY_MIGRATED_KEY, LEGACY_SETTINGS_KEY } from "./settingsMigration";

/** Keybindings text cached by an earlier page load. */
const KEYBINDINGS = JSON.stringify([
  { key: "ctrl+shift+b", command: "sidebar.toggle" },
  { key: "ctrl+j", command: "future.command" },
  { key: "ctrl + k", command: "palette.files" },
]);

/*
 * Storage as an upgraded browser leaves it, in place before the module
 * under test loads: cached keybindings, no cached settings, a legacy store
 * blob and a light theme. Hoisted code cannot read module constants, so the
 * keybindings text is spelled out again.
 */
const storage = vi.hoisted(() => {
  const map = new Map<string, string>();
  const memory: Storage = {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    removeItem: (k: string) => void map.delete(k),
    setItem: (k: string, v: string) => void map.set(k, v),
  };
  memory.setItem(
    "tmuxde-user-documents",
    JSON.stringify({
      keybindings: {
        text: JSON.stringify([
          { key: "ctrl+shift+b", command: "sidebar.toggle" },
          { key: "ctrl+j", command: "future.command" },
          { key: "ctrl + k", command: "palette.files" },
        ]),
        etag: '"k1"',
      },
    }),
  );
  memory.setItem("ccremote-settings", JSON.stringify({ state: { wrapLines: true }, version: 0 }));
  memory.setItem("theme", "light");
  vi.stubGlobal("localStorage", memory);
  return memory;
});

vi.mock("@/features/connection/userDocumentsApi", () => ({
  getUserDocument: vi.fn(),
  putUserDocument: vi.fn(),
}));

// The bridge publishes this device's theme choice into `themes.json`. Its
// own tests cover that. Here it would add theme saves to the counts.
vi.mock("@/features/theming/themeDevices", () => ({
  startDeviceChoicePublishing: () => () => {},
}));

/** A stand in for the hub socket: its status and its messages. */
const hub = vi.hoisted(() => ({
  status: "disconnected" as ConnectionState,
  statusHandlers: new Set<(status: ConnectionState) => void>(),
  messageHandlers: new Set<(message: ServerMessage) => void>(),
}));

vi.mock("@/features/connection/hubSocket", () => ({
  ensureHubSocket: vi.fn(() => ({})),
  hubStatus: () => hub.status,
  onHubStatus: (handler: (status: ConnectionState) => void) => {
    hub.statusHandlers.add(handler);
    return () => hub.statusHandlers.delete(handler);
  },
  onHubMessage: (handler: (message: ServerMessage) => void) => {
    hub.messageHandlers.add(handler);
    return () => hub.messageHandlers.delete(handler);
  },
}));

function setHubStatus(status: ConnectionState): void {
  hub.status = status;
  for (const handler of hub.statusHandlers) handler(status);
}

function hubMessage(message: ServerMessage): void {
  for (const handler of hub.messageHandlers) handler(message);
}

vi.mock("@/features/connection/storageKeys", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/connection/storageKeys")>()),
  readSelfHostedToken: () => "token",
}));

vi.mock("@/shared/ui/kit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/ui/kit")>()),
  toast: { warning: vi.fn(), error: vi.fn() },
}));

const get = vi.mocked(getUserDocument);
const put = vi.mocked(putUserDocument);

function state(partial: Partial<UserDocumentState>): UserDocumentState {
  return {
    text: "{}",
    etag: '"e"',
    status: "ready",
    lastError: null,
    ...partial,
  };
}

/** Let queued loads and saves settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("shouldLoadDocuments", () => {
  it("loads when the socket turns connected with a token", () => {
    expect(shouldLoadDocuments(null, "connected", true)).toBe(true);
    expect(shouldLoadDocuments("authenticating", "connected", true)).toBe(true);
    expect(shouldLoadDocuments("reconnecting", "connected", true)).toBe(true);
  });

  it("skips repeats, other states and a missing token", () => {
    expect(shouldLoadDocuments("connected", "connected", true)).toBe(false);
    expect(shouldLoadDocuments("connecting", "authenticating", true)).toBe(false);
    expect(shouldLoadDocuments("connected", "disconnected", true)).toBe(false);
    expect(shouldLoadDocuments(null, "connected", false)).toBe(false);
  });
});

describe("migration decisions", () => {
  it("reads legacy stores on a first sync or while they remain", () => {
    expect(shouldPrepareMigration(true, false)).toBe(true);
    expect(shouldPrepareMigration(false, true)).toBe(true);
    expect(shouldPrepareMigration(false, false)).toBe(false);
  });

  it("treats blank text and an object without keys as empty", () => {
    expect(isEmptySettingsText("{}")).toBe(true);
    expect(isEmptySettingsText(" {\n}\n")).toBe(true);
    expect(isEmptySettingsText("")).toBe(true);
    expect(isEmptySettingsText('{"files.wrapLines": true}')).toBe(false);
    expect(isEmptySettingsText("[]")).toBe(false);
    expect(isEmptySettingsText("{")).toBe(false);
  });

  it("saves overrides only into an empty server document", () => {
    expect(migrationStep("{}", { "files.wrapLines": true })).toEqual({
      kind: "save",
      text: '{\n  "files.wrapLines": true\n}\n',
    });
    expect(migrationStep('{"panes.autoZoom": false}', { "files.wrapLines": true })).toEqual({
      kind: "finish",
    });
    expect(migrationStep("{}", null)).toEqual({ kind: "finish" });
    expect(migrationStep("{}", {})).toEqual({ kind: "finish" });
  });

  it("removes the legacy stores unless the save failed", () => {
    expect(shouldFinishMigration("saved")).toBe(true);
    expect(shouldFinishMigration("unchanged")).toBe(true);
    expect(shouldFinishMigration("conflict")).toBe(true);
    expect(shouldFinishMigration("error")).toBe(false);
    expect(shouldFinishMigration("invalid")).toBe(false);
  });
});

describe("documentToast", () => {
  it("tells about a conflict once", () => {
    expect(
      documentToast("settings", state({ status: "ready" }), state({ status: "conflict" })),
    ).toEqual({ kind: "conflict", message: CONFLICT_MESSAGE });
    expect(
      documentToast("settings", state({ status: "conflict" }), state({ status: "conflict" })),
    ).toBeNull();
  });

  it("names the themes document in its conflict", () => {
    expect(
      documentToast("themes", state({ status: "saving" }), state({ status: "conflict" })),
    ).toEqual({ kind: "conflict", message: THEMES_CONFLICT_MESSAGE });
  });

  it("tells about a failed save with the server message", () => {
    expect(
      documentToast(
        "keybindings",
        state({ status: "saving" }),
        state({ status: "error", lastError: "Invalid document" }),
      ),
    ).toEqual({
      kind: "error",
      title: "Could not save keyboard shortcuts",
      message: "Invalid document",
    });
    expect(
      documentToast(
        "settings",
        state({ status: "ready" }),
        state({ status: "error", lastError: "Settings file is not a JSON object" }),
      ),
    ).toMatchObject({ kind: "error", title: "Could not save settings" });
    expect(
      documentToast(
        "themes",
        state({ status: "saving" }),
        state({ status: "error", lastError: "Document too large" }),
      ),
    ).toEqual({ kind: "error", title: "Could not save themes", message: "Document too large" });
  });

  it("stays quiet for a failed load and for other changes", () => {
    expect(
      documentToast(
        "settings",
        state({ status: "loading" }),
        state({ status: "error", lastError: "offline" }),
      ),
    ).toBeNull();
    expect(
      documentToast("settings", state({ status: "error" }), state({ status: "error" })),
    ).toBeNull();
    expect(
      documentToast("settings", state({ status: "saving" }), state({ status: "ready" })),
    ).toBeNull();
  });
});

/*
 * The tests below share the module's boot state and run in order. Boot read
 * the legacy blob and hydrated the cached keybindings.
 */
describe("boot", () => {
  it("applies cached keybindings through the keymap sink", () => {
    const keybindings = useKeybindingsStore.getState();
    expect(keybindings.userEntries).toEqual([
      { key: "ctrl+shift+b", command: "sidebar.toggle" },
      { key: "ctrl+j", command: "future.command" },
    ]);
    expect(keybindings.issues.map((issue) => [issue.index, issue.severity])).toEqual([
      [1, "warning"],
      [2, "error"],
    ]);
    const document = useUserDocumentsStore.getState().documents.keybindings;
    expect(document).toMatchObject({ text: KEYBINDINGS, etag: '"k1"' });
    // Nothing applied the empty settings document yet, so the theme stays.
    expect(getThemeSetting()).toBe("light");
  });

  it("loads all documents when the hub socket connects, and moves legacy values once", async () => {
    const server = {
      settings: { text: "{}", etag: '"s0"' },
      keybindings: { text: "[]", etag: '"k2"' },
      themes: { text: "{}", etag: '"t2"' },
    };
    get.mockImplementation(async (name) => ({ kind: "ok", ...server[name] }));
    put.mockImplementation(async (name, text) => {
      server[name] = { text, etag: '"s1"' };
      return { kind: "ok", text, etag: '"s1"' };
    });

    // The hub socket serves the documents with no machine online. Nothing
    // loads before it connects.
    setHubStatus("connecting");
    const stop = startUserDocumentsSync();
    await settle();
    expect(get).not.toHaveBeenCalled();
    setHubStatus("connected");
    await vi.waitFor(() => expect(storage.getItem(LEGACY_SETTINGS_KEY)).toBeNull());

    expect(get.mock.calls.map(([name]) => name).sort()).toEqual([
      "keybindings",
      "settings",
      "themes",
    ]);
    expect(put).toHaveBeenCalledTimes(1);
    expect(storage.getItem(LEGACY_MIGRATED_KEY)).toBe("1");
    const [name, text, etag] = put.mock.calls[0]!;
    expect([name, etag]).toEqual(["settings", '"s0"']);
    // The theme is a device setting now. It stayed on this browser.
    expect(JSON.parse(text)).toEqual({ "files.wrapLines": true });
    expect(useSettingsStore.getState().wrapLines).toBe(true);
    expect(getThemeSetting()).toBe("light");
    expect(storage.getItem("theme")).toBe("light");
    expect(useKeybindingsStore.getState().userEntries).toEqual([]);
    const cache = JSON.parse(storage.getItem(USER_DOCUMENTS_CACHE_KEY)!);
    expect(cache.settings.etag).toBe('"s1"');

    // A reconnect loads again, to catch broadcasts missed meanwhile. The
    // migration does not run twice.
    setHubStatus("reconnecting");
    setHubStatus("connected");
    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(6));
    await settle();
    expect(put).toHaveBeenCalledTimes(1);
    stop();

    // Unmounted, a connect loads nothing.
    setHubStatus("disconnected");
    setHubStatus("connected");
    await settle();
    expect(get).toHaveBeenCalledTimes(6);
  });

  it("loads at mount when the hub socket is connected, and applies broadcasts", async () => {
    const server = {
      settings: { text: "{}", etag: '"b0"' },
      keybindings: { text: "[]", etag: '"bk0"' },
      themes: { text: "{}", etag: '"bt0"' },
    };
    get.mockImplementation(async (name) => ({ kind: "ok", ...server[name] }));
    setHubStatus("connected");
    const stop = startUserDocumentsSync();
    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(3));
    await settle();

    // A known etag reloads nothing. A new one reloads that document.
    hubMessage({ type: "settings:changed", name: "settings", etag: '"b0"' });
    await settle();
    expect(get).toHaveBeenCalledTimes(3);
    server.settings = { text: '{"files.wrapLines": false}', etag: '"b1"' };
    hubMessage({ type: "settings:changed", name: "settings", etag: '"b1"' });
    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(4));
    expect(get.mock.calls[3]![0]).toBe("settings");
    await settle();
    expect(useUserDocumentsStore.getState().documents.settings.etag).toBe('"b1"');

    // A themes broadcast reloads the themes document.
    server.themes = { text: '{"themes": []}', etag: '"bt1"' };
    hubMessage({ type: "settings:changed", name: "themes", etag: '"bt1"' });
    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(5));
    expect(get.mock.calls[4]![0]).toBe("themes");
    await settle();
    expect(useUserDocumentsStore.getState().documents.themes).toMatchObject({
      text: '{"themes": []}',
      etag: '"bt1"',
    });
    stop();

    // Unmounted, a broadcast changes nothing.
    hubMessage({ type: "settings:changed", name: "settings", etag: '"b2"' });
    await settle();
    expect(get).toHaveBeenCalledTimes(5);
  });

  it("shows toasts for a conflict and for a refused save while mounted", async () => {
    const server = {
      settings: { text: '{"files.wrapLines": true}', etag: '"s2"' },
      keybindings: { text: "[]", etag: '"k2"' },
      themes: { text: "{}", etag: '"t2"' },
    };
    get.mockImplementation(async (name) => ({ kind: "ok", ...server[name] }));
    setHubStatus("connected");
    const stop = startUserDocumentsSync();
    await settle();

    put.mockResolvedValueOnce({ kind: "conflict" });
    expect(
      await useUserDocumentsStore.getState().save("settings", '{"panes.autoZoom": false}'),
    ).toBe("conflict");
    expect(toast.warning).toHaveBeenCalledWith(CONFLICT_MESSAGE, {
      id: documentToastId("settings", "conflict"),
    });

    put.mockResolvedValueOnce({ kind: "invalid", message: "Invalid document" });
    expect(await useUserDocumentsStore.getState().save("settings", '{"panes.autoZoom": 1}')).toBe(
      "invalid",
    );
    expect(toast.error).toHaveBeenCalledWith("Could not save settings", {
      id: documentToastId("settings", "error"),
      description: "Invalid document",
    });

    // A theme save that loses twice. The editor tells it in its own words
    // under the id of this toast, so its toast replaces this one.
    const theme = { id: "deepSea", name: "Deep Sea", scheme: "dark" } as const;
    put.mockResolvedValueOnce({ kind: "conflict" }).mockResolvedValueOnce({ kind: "conflict" });
    const saved = updateThemesDocument((doc) => ({ ...doc, themes: [theme] }));
    void flushThemesSave();
    expect(await saved).toBe("conflict");
    expect(toast.warning).toHaveBeenLastCalledWith(THEMES_CONFLICT_MESSAGE, {
      id: themesFailureToast("conflict", null).id,
    });

    // A theme save the hub refuses, the same way.
    put.mockResolvedValueOnce({ kind: "invalid", message: "Document too large" });
    const refused = updateThemesDocument((doc) => ({ ...doc, themes: [theme] }));
    void flushThemesSave();
    expect(await refused).toBe("invalid");
    expect(toast.error).toHaveBeenLastCalledWith("Could not save themes", {
      id: themesFailureToast("invalid", "Document too large").id,
      description: "Document too large",
    });
    stop();
  });

  it("loads on a hub reconnect and saves a waiting change on hide", async () => {
    const server = {
      settings: { text: "{}", etag: '"s3"' },
      keybindings: { text: "[]", etag: '"k3"' },
      themes: { text: "{}", etag: '"t3"' },
    };
    get.mockImplementation(async (name) => ({ kind: "ok", ...server[name] }));
    put.mockImplementation(async (name, text) => {
      server[name] = { text, etag: `"p${put.mock.calls.length}"` };
      return { kind: "ok", text, etag: server[name].etag };
    });
    const page = new EventTarget();
    const view = Object.assign(new EventTarget(), { visibilityState: "visible" });
    vi.stubGlobal("window", page);
    vi.stubGlobal("document", view);
    try {
      setHubStatus("disconnected");
      const stop = startUserDocumentsSync();
      setHubStatus("connected");
      await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(3));
      setHubStatus("reconnecting");
      setHubStatus("connected");
      await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(6));
      await settle();

      const { updateSettings } = useUserDocumentsStore.getState();
      updateSettings({ "terminal.cursorStyle": "bar" });
      page.dispatchEvent(new Event("pagehide"));
      // Handed to the hub socket at once, before the page goes.
      expect(put).toHaveBeenCalledTimes(1);
      await settle();

      updateSettings({ "terminal.cursorStyle": "underline" });
      view.dispatchEvent(new Event("visibilitychange"));
      expect(put).toHaveBeenCalledTimes(1);
      view.visibilityState = "hidden";
      view.dispatchEvent(new Event("visibilitychange"));
      expect(put).toHaveBeenCalledTimes(2);
      await settle();

      // A waiting themes change goes out on hide as well.
      const theme = { id: "deepSea", name: "Deep Sea", scheme: "dark" } as const;
      const themesSaved = updateThemesDocument((doc) => ({ ...doc, themes: [theme] }));
      page.dispatchEvent(new Event("pagehide"));
      expect(put).toHaveBeenCalledTimes(3);
      expect(put.mock.calls[2]![0]).toBe("themes");
      expect(JSON.parse(put.mock.calls[2]![1])).toEqual({ themes: [theme] });
      expect(await themesSaved).toBe("saved");

      // The unmount saves what is still waiting, then the page events stop.
      updateSettings({ "terminal.cursorStyle": "block" });
      stop();
      expect(put).toHaveBeenCalledTimes(4);
      expect(JSON.parse(put.mock.calls[3]![1])).toEqual({ "terminal.cursorStyle": "block" });
      await settle();
      setHubStatus("reconnecting");
      setHubStatus("connected");
      await settle();
      expect(get).toHaveBeenCalledTimes(6);
    } finally {
      vi.stubGlobal("window", undefined);
      vi.stubGlobal("document", undefined);
    }
  });
});
