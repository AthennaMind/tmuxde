import {
  DeviceAppearance,
  THEME_DEVICES_MAX,
  type ThemeMode,
  type ThemesDocument,
} from "@/protocol";
import {
  parseSettingsText,
  resolveSettings,
  settingDefault,
  sameSettingValue,
  type SettingsPatch,
} from "@/features/settings/settingsSchema";
import {
  flushThemesSave,
  updateThemesDocument,
  useUserDocumentsStore,
  type SaveOutcome,
} from "@/features/settings/userDocumentsStore";
import { getThemeSetting, setThemeSetting, subscribeThemeSetting } from "@/theme/themeSetting";
import { DEFAULT_TERMINAL_THEME } from "@/features/terminal/terminalThemes";
import { getDeviceIdentity, isDefaultDeviceName, subscribeDeviceIdentity } from "./deviceIdentity";
import { sameDeviceChoice } from "./themeChoices";
import { setThemeSelection, useThemingStore } from "./themingStore";

/**
 * This device's appearance in `themes.json` `devices`, and the ways to
 * reuse another choice or clean up the list.
 *
 * Publishing: when the mode, the dark or light theme or the terminal palette
 * of this device changes, its entry is written after a short pause. Only a
 * themes document loaded from the hub in this page counts, so a cached copy
 * never triggers a write.
 *
 * A device without an entry writes one only when it has something to tell:
 * a choice other than the one new devices get, or a name of its own. A
 * fresh browser on the defaults writes nothing. Once an entry exists, it
 * stays current, a return to the defaults included.
 *
 * The first such document gets this device's entry once, when it needs
 * one. After that, a reload writes only when it lacks a needed entry. An entry another tab of this
 * browser wrote is left alone: the tabs share the id and the device
 * settings, so they hold the same choice and never write over each other.
 * A file with parts the hub refuses is never written from here. The
 * documents store reapplies the change once on a stale etag. With more than
 * 32 entries, the oldest `updatedAt` other than this device goes.
 *
 * `adoptDeviceChoice` copies another device's entry into this device's
 * settings through the stores. The settings bridge writes them to this
 * browser's device settings. `makeDefaultForNewDevices` writes the current
 * choice into `settings.json`, the default for devices without their own.
 * `removeDeviceEntry` deletes another device's entry, such as a browser
 * that is gone.
 */

/** Pause before a changed choice is written. Quick flips go out as one write. */
export const DEVICE_PUBLISH_DELAY_MS = 1000;

/** What a device chose: the fields of a `devices` entry without name and time. */
export interface DeviceChoice {
  mode: ThemeMode;
  darkTheme: string;
  lightTheme: string;
  terminalTheme: string;
}

/** This device's choice now, from the theme setting and the theming selection. */
export function currentDeviceChoice(): DeviceChoice {
  const { selection } = useThemingStore.getState();
  return {
    mode: getThemeSetting(),
    darkTheme: selection.darkTheme,
    lightTheme: selection.lightTheme,
    terminalTheme: selection.terminalTheme,
  };
}

/**
 * The choice a device gets when it never chose: the values in
 * `settings.json`, else the built in defaults, `DEFAULT_THEME_SELECTION`
 * and the default mode.
 */
export function newDeviceChoice(
  settingsText: string = useUserDocumentsStore.getState().documents.settings.text,
): DeviceChoice {
  const settings = resolveSettings(parseSettingsText(settingsText).document);
  return {
    mode: settings["appearance.theme"],
    darkTheme: settings["appearance.darkTheme"],
    lightTheme: settings["appearance.lightTheme"],
    terminalTheme: settings["terminal.theme"],
  };
}

/**
 * True when this device has nothing to tell other devices: the choice new
 * devices get, under the name this browser gets without a rename.
 */
export function followsDefaults(choice: DeviceChoice, name: string): boolean {
  return sameDeviceChoice(choice, newDeviceChoice()) && isDefaultDeviceName(name);
}

/** The entry for a choice, or null when it would not pass the themes schema. */
export function deviceEntry(
  choice: DeviceChoice,
  name: string,
  now: Date = new Date(),
): DeviceAppearance | null {
  const parsed = DeviceAppearance.safeParse({ name, ...choice, updatedAt: now.toISOString() });
  return parsed.success ? parsed.data : null;
}

/** True when the entry shows this name and choice. `updatedAt` does not count. */
export function sameDeviceEntry(
  entry: DeviceAppearance | undefined,
  next: Pick<DeviceAppearance, "name" | "mode" | "darkTheme" | "lightTheme" | "terminalTheme">,
): boolean {
  return (
    !!entry &&
    entry.name === next.name &&
    entry.mode === next.mode &&
    entry.darkTheme === next.darkTheme &&
    entry.lightTheme === next.lightTheme &&
    (entry.terminalTheme ?? DEFAULT_TERMINAL_THEME) ===
      (next.terminalTheme ?? DEFAULT_TERMINAL_THEME)
  );
}

/**
 * The document with `entry` under `id`. Beyond `max` entries the oldest
 * `updatedAt` of another device is dropped. Pure. An entry that already
 * matches returns the document as it was, so the save finds no change.
 */
export function withDeviceEntry(
  document: ThemesDocument,
  id: string,
  entry: DeviceAppearance,
  max: number = THEME_DEVICES_MAX,
): ThemesDocument {
  if (sameDeviceEntry(document.devices?.[id], entry)) return document;
  const devices: Record<string, DeviceAppearance> = { ...document.devices, [id]: entry };
  const others = Object.keys(devices).filter((key) => key !== id);
  // Oldest first. A date that does not parse counts as oldest.
  const time = (key: string) => Date.parse(devices[key]!.updatedAt) || 0;
  others.sort((a, b) => time(a) - time(b));
  while (Object.keys(devices).length > max && others.length > 0) {
    delete devices[others.shift()!];
  }
  return { ...document, devices };
}

/**
 * The document without the entry under `id`. Pure. A document without
 * that entry comes back as it was, so the save finds no change.
 */
export function withoutDeviceEntry(document: ThemesDocument, id: string): ThemesDocument {
  if (!document.devices || !Object.hasOwn(document.devices, id)) return document;
  const devices = { ...document.devices };
  delete devices[id];
  return { ...document, devices };
}

let stops: (() => void)[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
/**
 * This device's choice changed, or the page started, since the entry was
 * last written or found matching. Only then may a differing entry be
 * replaced.
 */
let pending = true;

/** The themes document came from the hub in this page and no save is running. */
function documentReady(): boolean {
  const themes = useUserDocumentsStore.getState().documents.themes;
  return themes.status === "ready" && themes.etag !== null;
}

function hasOwnEntry(devices: Record<string, DeviceAppearance>): boolean {
  return Object.hasOwn(devices, getDeviceIdentity().id);
}

/**
 * Write this device's entry when it differs from the one in the document.
 * A missing entry is written unless this device follows the defaults. A
 * differing one only after a change here, so a write from another tab of
 * this browser stays.
 */
export function publishDeviceChoice(): void {
  if (!documentReady()) return;
  const { devices, documentIssues } = useThemingStore.getState();
  // Saving would drop the parts the hub refuses. Wait for a fixed file.
  if (documentIssues.length > 0) return;
  const { id, name } = getDeviceIdentity();
  const stored = Object.hasOwn(devices, id) ? devices[id] : undefined;
  if (stored && !pending) return;
  const choice = currentDeviceChoice();
  if (!stored && followsDefaults(choice, name)) {
    // No entry says the same as an entry with the defaults. It matches.
    pending = false;
    return;
  }
  const entry = deviceEntry(choice, name);
  if (!entry) return;
  pending = false;
  if (sameDeviceEntry(stored, entry)) return;
  void updateThemesDocument((document) => withDeviceEntry(document, id, entry)).then((outcome) => {
    // Not written: try again with the next document or change.
    if (outcome !== "saved" && outcome !== "unchanged") pending = true;
  });
}

function schedule(): void {
  if (timer !== null) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    publishDeviceChoice();
  }, DEVICE_PUBLISH_DELAY_MS);
}

/** This device's choice or name changed. */
function choiceChanged(): void {
  pending = true;
  schedule();
}

/**
 * Publish this device's choice from now on. Idempotent. Returns the stop
 * function. The settings bridge starts it.
 */
export function startDeviceChoicePublishing(): () => void {
  if (stops.length > 0) return stopDeviceChoicePublishing;
  pending = true;
  stops = [
    subscribeThemeSetting(choiceChanged),
    subscribeDeviceIdentity(choiceChanged),
    useThemingStore.subscribe((state, previous) => {
      if (state.selection !== previous.selection) choiceChanged();
      // Another device dropped this one past the limit, or a hand edit did.
      else if (state.devices !== previous.devices && !hasOwnEntry(state.devices)) schedule();
    }),
    useUserDocumentsStore.subscribe((state, previous) => {
      const { themes } = state.documents;
      if (themes.status === "ready" && themes !== previous.documents.themes && pending) {
        schedule();
      }
    }),
  ];
  schedule();
  return stopDeviceChoicePublishing;
}

export function stopDeviceChoicePublishing(): void {
  for (const stop of stops) stop();
  stops = [];
  if (timer !== null) clearTimeout(timer);
  timer = null;
}

/**
 * Use another device's choice on this device. Mode, themes and terminal
 * palette land in the stores, and the settings bridge keeps them as this
 * device's settings. False when that device has no entry.
 */
export function adoptDeviceChoice(deviceId: string): boolean {
  const entry = useThemingStore.getState().devices[deviceId];
  if (!entry) return false;
  setThemeSelection({
    darkTheme: entry.darkTheme,
    lightTheme: entry.lightTheme,
    terminalTheme: entry.terminalTheme ?? DEFAULT_TERMINAL_THEME,
  });
  setThemeSetting(entry.mode);
  return true;
}

/** The `settings.json` patch that makes a choice the default. Defaults delete their key. */
export function defaultChoicePatch(choice: DeviceChoice): SettingsPatch {
  const values = {
    "appearance.theme": choice.mode,
    "appearance.darkTheme": choice.darkTheme,
    "appearance.lightTheme": choice.lightTheme,
    "terminal.theme": choice.terminalTheme,
  } as const;
  const patch: SettingsPatch = {};
  for (const [key, value] of Object.entries(values) as [keyof typeof values, string][]) {
    patch[key] = sameSettingValue(value, settingDefault(key)) ? undefined : value;
  }
  return patch;
}

/**
 * Write this device's choice into `settings.json`, so devices without
 * their own choice use it. This device keeps its own values.
 */
export function makeDefaultForNewDevices(): void {
  useUserDocumentsStore.getState().updateSettings(defaultChoicePatch(currentDeviceChoice()));
}

/**
 * Delete another device's entry from `themes.json`, such as a browser that
 * is gone. That device writes a new one if it later picks its own choice.
 * This device's own entry is never removed here: it would come back with
 * the next publish. Resolves with the outcome of the save.
 */
export function removeDeviceEntry(deviceId: string): Promise<SaveOutcome> {
  if (deviceId === getDeviceIdentity().id) return Promise.resolve("unchanged");
  const saved = updateThemesDocument((document) => withoutDeviceEntry(document, deviceId));
  void flushThemesSave();
  return saved;
}
