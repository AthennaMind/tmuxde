import { useEffect } from "react";
import { toast } from "@/shared/ui/kit";
import { USER_DOCUMENT_NAMES, type ConnectionState, type UserDocumentName } from "@/protocol";
import {
  ensureHubSocket,
  hubStatus,
  onHubMessage,
  onHubStatus,
} from "@/features/connection/hubSocket";
import { readSelfHostedToken } from "@/features/connection/storageKeys";
import { applyKeybindingsText } from "@/features/keybindings/keybindingsStore";
import { startThemingSync } from "@/features/theming/themingSync";
import { startSettingsBridge } from "./settingsBridge";
import {
  LEGACY_SETTINGS_KEY,
  LEGACY_TERMINAL_KEY,
  finishLegacyMigration,
  migrateLegacySettings,
} from "./settingsMigration";
import type { SettingsDocument } from "./settingsSchema";
import {
  conflictMessage,
  documentToastId,
  flushSettingsSave,
  flushThemesSave,
  registerKeybindingsSink,
  useUserDocumentsStore,
  type SaveOutcome,
  type UserDocumentState,
} from "./userDocumentsStore";

/**
 * Wiring between the hub's user documents and the app.
 *
 * At module init, before the first render, the cached documents hydrate, the
 * settings bridge starts, the keymap registers as the keybindings sink and
 * the theming sync compiles the cached themes. So the terminal is built with
 * the synced font and theme, and bindings work before the first fetch and
 * while offline. These links live as long as the page.
 *
 * `useUserDocumentsSync` runs while the terminal layout is mounted. It opens
 * the hub socket, which carries the documents with no machine online. It
 * loads every document, settings, keybindings and themes, each time that
 * socket connects, on mount when it is connected already, which also catches
 * broadcasts missed while offline.
 * `settings:changed` broadcasts on the hub socket reload a document. It runs
 * the legacy migration once and shows toasts for conflicts and failed saves.
 *
 * A settings or themes change waits out a short pause before it saves. The
 * pause ends early when the page hides and when the layout unmounts. Otherwise a reload
 * would lose the change and the server copy would later bring the old value
 * back. A WebSocket cannot outlive the page as a keepalive fetch could, so
 * the save on page hide is best effort: it goes out when the hub socket is
 * connected and the page lives long enough to seal and write one frame.
 */

/** Load the documents when the hub socket has just connected and a token is held. */
export function shouldLoadDocuments(
  previous: ConnectionState | null,
  next: ConnectionState,
  hasToken: boolean,
): boolean {
  return hasToken && next === "connected" && previous !== "connected";
}

/**
 * Read the legacy stores on this page load. A browser that never synced may
 * hold old choices. So does one whose last move did not finish.
 */
export function shouldPrepareMigration(firstSync: boolean, hasLegacyStores: boolean): boolean {
  return firstSync || hasLegacyStores;
}

/** True for text that holds no settings: blank, or a JSON object without keys. */
export function isEmptySettingsText(text: string): boolean {
  if (!text.trim()) return true;
  try {
    const value: unknown = JSON.parse(text);
    return (
      !!value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).length === 0
    );
  } catch {
    return false;
  }
}

export type MigrationStep = { kind: "save"; text: string } | { kind: "finish" };

/**
 * Legacy overrides go only into an empty server document. A document with
 * content holds choices made in some browser, and old local values must not
 * replace them. The device part was written at boot either way.
 */
export function migrationStep(
  serverText: string,
  overrides: SettingsDocument | null,
): MigrationStep {
  if (!overrides || Object.keys(overrides).length === 0 || !isEmptySettingsText(serverText)) {
    return { kind: "finish" };
  }
  return { kind: "save", text: `${JSON.stringify(overrides, null, 2)}\n` };
}

/**
 * Remove the legacy stores after the save landed, or after another browser
 * saved first. Any other failure keeps them for the next page load.
 */
export function shouldFinishMigration(outcome: SaveOutcome): boolean {
  return outcome === "saved" || outcome === "unchanged" || outcome === "conflict";
}

export type DocumentToast =
  | { kind: "conflict"; message: string }
  | { kind: "error"; title: string; message: string };

const DOCUMENT_LABELS: Record<UserDocumentName, string> = {
  settings: "settings",
  keybindings: "keyboard shortcuts",
  themes: "themes",
};

/**
 * The toast for one document's change of state, or null.
 *
 * A conflict always tells. An error tells unless a load failed. Then the
 * cache keeps serving and the connection banner already shows the cause.
 * A repeat of the same status stays quiet.
 */
export function documentToast(
  name: UserDocumentName,
  previous: UserDocumentState,
  next: UserDocumentState,
): DocumentToast | null {
  if (next.status === previous.status) return null;
  if (next.status === "conflict") return { kind: "conflict", message: conflictMessage(name) };
  if (next.status === "error" && previous.status !== "loading") {
    return {
      kind: "error",
      title: `Could not save ${DOCUMENT_LABELS[name]}`,
      message: next.lastError ?? "Save failed",
    };
  }
  return null;
}

function legacyStoresPresent(): boolean {
  try {
    if (typeof localStorage === "undefined") return false;
    return (
      localStorage.getItem(LEGACY_SETTINGS_KEY) !== null ||
      localStorage.getItem(LEGACY_TERMINAL_KEY) !== null
    );
  } catch {
    return false;
  }
}

/**
 * Legacy overrides read at boot, or null once handled.
 *
 * Read before any document applies. A load of the empty server document sets
 * the default theme, and the theme provider then overwrites the `theme` cache
 * the migration reads.
 */
let legacy: { overrides: SettingsDocument | null } | null = null;
let initialized = false;

/** Hydrate, migrate device values, start the bridge, the keymap sink and theming. Idempotent. */
export function initUserDocuments(): void {
  if (initialized) return;
  initialized = true;
  useUserDocumentsStore.getState().hydrateFromCache();
  const firstSync = useUserDocumentsStore.getState().documents.settings.etag === null;
  if (shouldPrepareMigration(firstSync, legacyStoresPresent())) {
    // Device values land in this browser's device settings now, so the bridge
    // below applies them before the first render.
    legacy = { overrides: migrateLegacySettings() };
  }
  startSettingsBridge();
  registerKeybindingsSink((text) => {
    applyKeybindingsText(text);
  });
  // After the bridge, so the first compile has this device's theme choice.
  startThemingSync();
}

async function migrateOnce(): Promise<void> {
  const pending = legacy;
  if (!pending) return;
  // One try per page load. A save is a mutation, and a failed one is not
  // replayed on the next connect.
  legacy = null;
  const store = useUserDocumentsStore.getState();
  const step = migrationStep(store.documents.settings.text, pending.overrides);
  if (step.kind === "finish") {
    finishLegacyMigration();
    return;
  }
  const outcome = await store.save("settings", step.text);
  // The server copy won. Nothing to retry, so the conflict ends here.
  if (outcome === "conflict") store.dismissConflict("settings");
  if (shouldFinishMigration(outcome)) finishLegacyMigration();
}

async function loadDocuments(): Promise<void> {
  const { load } = useUserDocumentsStore.getState();
  const [settingsLoaded] = await Promise.all([
    load("settings"),
    load("keybindings"),
    load("themes"),
  ]);
  if (settingsLoaded) await migrateOnce();
}

function showDocumentToast(name: UserDocumentName, note: DocumentToast): void {
  if (note.kind === "conflict") {
    toast.warning(note.message, { id: documentToastId(name, "conflict") });
  } else {
    toast.error(note.title, { id: documentToastId(name, "error"), description: note.message });
  }
}

/** Save waiting settings and themes changes before the page goes away. Best effort. */
function flushOnHide(): void {
  void flushSettingsSave();
  void flushThemesSave();
}

function flushWhenHidden(): void {
  if (document.visibilityState === "hidden") flushOnHide();
}

/** Body of `useUserDocumentsSync`. Returns its cleanup. */
export function startUserDocumentsSync(): () => void {
  initUserDocuments();
  ensureHubSocket();
  let previous: ConnectionState | null = null;
  const onStatus = (status: ConnectionState) => {
    const load = shouldLoadDocuments(previous, status, !!readSelfHostedToken());
    previous = status;
    if (load) void loadDocuments();
  };
  onStatus(hubStatus());
  const stopStatus = onHubStatus(onStatus);
  const stopMessages = onHubMessage((message) => {
    if (message.type !== "settings:changed") return;
    // The hub saved a user document, from this browser or another one.
    // The store reloads it unless the etag is already known.
    void useUserDocumentsStore.getState().noteChanged(message.name, message.etag);
  });
  const stopToasts = useUserDocumentsStore.subscribe((state, before) => {
    for (const name of USER_DOCUMENT_NAMES) {
      const note = documentToast(name, before.documents[name], state.documents[name]);
      if (note) showDocumentToast(name, note);
    }
  });
  const page = typeof window === "undefined" ? null : window;
  const view = typeof document === "undefined" ? null : document;
  page?.addEventListener("pagehide", flushOnHide);
  view?.addEventListener("visibilitychange", flushWhenHidden);
  return () => {
    page?.removeEventListener("pagehide", flushOnHide);
    view?.removeEventListener("visibilitychange", flushWhenHidden);
    stopStatus();
    stopMessages();
    stopToasts();
    void flushSettingsSave();
    void flushThemesSave();
  };
}

/** Load the user documents and save waiting changes while mounted. See the top of this file. */
export function useUserDocumentsSync(): void {
  useEffect(() => startUserDocumentsSync(), []);
}

initUserDocuments();
