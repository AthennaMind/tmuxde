import {
  DEFAULT_TERMINAL_METRICS,
  clampCodeZoom,
  clampFontSize,
  useTerminalStore,
  type FontWeight,
} from "@/features/terminal/terminalStore";
import {
  setThemeSelection,
  useThemingStore,
  type ThemeSelection,
} from "@/features/theming/themingStore";
import type { CompiledFonts } from "@/features/theming/typography";
import { startDeviceChoicePublishing } from "@/features/theming/themeDevices";
import { defaultToolbarKeys, mergeToolbarKeys, useSettingsStore } from "./settingsStore";
import {
  explicitSettingKeys,
  isDeviceSettingKey,
  resolveSettings,
  sameSettingValue,
  settingDefault,
  type DeviceSettingKey,
  type SettingKey,
  type Settings,
  type SettingsDocument,
  type SettingsPatch,
} from "./settingsSchema";
import { DEVICE_SETTINGS_KEY, readDeviceSettings, writeDeviceSetting } from "./deviceSettings";
import { getThemeSetting, setThemeSetting, subscribeThemeSetting } from "@/theme/themeSetting";
import { setReduceMotion } from "@/theme/reduceMotion";
import {
  redeliverSettings,
  registerSettingsSink,
  useUserDocumentsStore,
} from "./userDocumentsStore";

/**
 * Two way link between resolved settings and the stores the app reads.
 *
 * `applySettings` writes resolved values into `useTerminalStore`,
 * `useSettingsStore`, the theming store selection, the theme setting and
 * reduce motion under an applying flag. Nothing written during apply goes
 * back, so clamping a font size on a small screen never reaches the server.
 *
 * The subscriptions catch changes made through store actions. A key is
 * written only when its value changed in that update and differs from the
 * last resolved value. User scope keys go to the settings document through
 * `updateSettings`. Device scope keys go to `deviceSettings`. Applying a
 * document yields values that already match, so the loop ends there.
 *
 * Fonts: `terminal.fontFamily`, `terminal.fontSize`, `terminal.fontWeight`
 * and `editor.fontWeight` apply only when the user set them, on this device
 * or in the document. Otherwise the active theme's font applies, then the
 * default. Terminal bold weight, line height and letter spacing come from
 * the theme alone, until settings for them exist. The theme
 * value is written into the terminal store and recorded as last resolved,
 * so it never goes back as a user setting. It follows the scheme and every
 * compile. A pick is always stored, even one equal to this device's theme
 * font: the key is shared, and another device may use another theme. Only
 * `followThemeFont` deletes it.
 *
 * Tabs: every tab of this browser shares its device settings. When another
 * tab writes them, the storage event applies them here too, so all tabs
 * show the same mode, themes, terminal palette, sizes and motion.
 */

type TerminalState = ReturnType<typeof useTerminalStore.getState>;
type SettingsState = ReturnType<typeof useSettingsStore.getState>;
type Values = Partial<Record<SettingKey, unknown>>;

/** Settings a theme's fonts can fill when the user did not set them. */
export const THEME_FONT_SETTING_KEYS = [
  "terminal.fontFamily",
  "terminal.fontSize",
  "terminal.fontWeight",
  "editor.fontWeight",
] as const;
export type ThemeFontSettingKey = (typeof THEME_FONT_SETTING_KEYS)[number];
type FontKey = ThemeFontSettingKey;
const FONT_KEYS = THEME_FONT_SETTING_KEYS;

const DARK_QUERY = "(prefers-color-scheme: dark)";

/** Where a font setting's value comes from: the active theme, or the user. */
export type ThemeFontSource = "theme" | "custom";
export type ThemeFontSources = Readonly<Record<ThemeFontSettingKey, ThemeFontSource>>;

const THEME_SOURCES: ThemeFontSources = {
  "terminal.fontFamily": "theme",
  "terminal.fontSize": "theme",
  "terminal.fontWeight": "theme",
  "editor.fontWeight": "theme",
};

let applying = false;
let fontSources: ThemeFontSources = THEME_SOURCES;
const fontSourceListeners = new Set<() => void>();
let lastResolved: Values = {};
/** The settings and explicit keys of the last apply, for font changes from the theme. */
let lastSettings: Settings | null = null;
let lastExplicit = new Set<SettingKey>();
let stops: (() => void)[] = [];

function terminalValues(state: TerminalState): Values {
  return {
    "terminal.fontSize": state.fontSize,
    "terminal.fontFamily": state.fontFamily,
    "terminal.fontWeight": state.terminalWeight,
    "terminal.cursorStyle": state.cursorStyle,
    "terminal.cursorBlink": state.cursorBlink,
    "terminal.copyOnSelect": state.copyOnSelect,
    "terminal.scrollback": state.scrollback,
    "terminal.gpuRendering": state.gpuRendering,
    "editor.fontWeight": state.codeWeight,
    "editor.zoom": state.codeZoom,
  };
}

function settingsValues(state: SettingsState): Values {
  return {
    "panes.autoZoom": state.autoZoom,
    "panes.showIndexes": state.showPaneIndexes,
    "tabs.terminalsFirst": state.keepTerminalTabsFirst,
    "files.wrapLines": state.wrapLines,
    "files.autoSave": state.autoSave,
    "files.markdownPreview": state.markdownPreview,
    "changes.filterPatterns": state.commitFilterPatterns,
    "changes.filterMode": state.commitFilterMode,
    "touch.haptics": state.hapticEnabled,
    "touch.gesture.swipeToSwitchSessions": state.gestures.swipeToSwitchSessions,
    "touch.gesture.swipeToSwitchPanes": state.gestures.swipeToSwitchPanes,
    "touch.gesture.dragToScroll": state.gestures.dragToScroll,
    "touch.gesture.pinchToZoom": state.gestures.pinchToZoom,
    "touch.gesture.longPressPaneMenu": state.gestures.longPressPaneMenu,
    "touch.toolbarKeys": state.toolbarKeys.filter((key) => key.visible).map((key) => key.id),
    "appearance.reduceMotion": state.reduceMotion,
  };
}

function selectionValues(selection: ThemeSelection): Values {
  return {
    "appearance.darkTheme": selection.darkTheme,
    "appearance.lightTheme": selection.lightTheme,
    "terminal.theme": selection.terminalTheme,
  };
}

/** Current values of every key, read from the stores. */
export function settingsFromStores(): Settings {
  return {
    ...terminalValues(useTerminalStore.getState()),
    ...settingsValues(useSettingsStore.getState()),
    ...selectionValues(useThemingStore.getState().selection),
    "appearance.theme": getThemeSetting(),
  } as Settings;
}

/** Only the fields that differ, so an unchanged apply does not render. */
function changedFields<T extends object>(state: T, next: Partial<T>): Partial<T> {
  const patch: Partial<T> = {};
  for (const field of Object.keys(next) as (keyof T)[]) {
    if (!sameSettingValue(state[field], next[field])) patch[field] = next[field];
  }
  return patch;
}

/** The scheme on screen: the mode, and the device for system. */
function resolvedScheme(): "dark" | "light" {
  const mode = getThemeSetting();
  if (mode !== "system") return mode;
  const query =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia(DARK_QUERY)
      : null;
  return query?.matches === false ? "light" : "dark";
}

function themeFonts(): CompiledFonts {
  return useThemingStore.getState().compiled[resolvedScheme()].fonts;
}

/** The theme's value for a font key, or undefined when the theme sets none. */
function themeFontValue(key: FontKey, fonts: CompiledFonts): unknown {
  switch (key) {
    case "terminal.fontFamily":
      return fonts.terminal.family;
    case "terminal.fontSize":
      // The setting holds whole px. A theme's 13.5 shows as 14.
      return fonts.terminal.size === undefined ? undefined : Math.round(fonts.terminal.size);
    case "terminal.fontWeight":
      return fonts.terminal.weight;
    case "editor.fontWeight":
      return fonts.code.weight;
  }
}

/** What a font key applies without a value of its own: the theme's font, else the default. */
function fontFallback(key: FontKey, fonts: CompiledFonts = themeFonts()): unknown {
  return themeFontValue(key, fonts) ?? settingDefault(key);
}

function isFontKey(key: SettingKey): key is FontKey {
  return (FONT_KEYS as readonly string[]).includes(key);
}

/** Tell the Settings rows when a font setting switches between theme and custom. */
function publishFontSources(next: ThemeFontSources = sourcesOf(lastExplicit)): void {
  if (FONT_KEYS.every((key) => next[key] === fontSources[key])) return;
  fontSources = next;
  for (const listener of fontSourceListeners) listener();
}

function sourcesOf(explicit: ReadonlySet<SettingKey>): ThemeFontSources {
  const sources = { ...THEME_SOURCES };
  for (const key of FONT_KEYS) if (explicit.has(key)) sources[key] = "custom";
  return sources;
}

/**
 * Which font settings the user set, and which follow the theme. The same
 * object comes back until one changes, so it works as a
 * `useSyncExternalStore` snapshot with `subscribeThemeFontSources`.
 */
export function getThemeFontSources(): ThemeFontSources {
  return fontSources;
}

export function subscribeThemeFontSources(listener: () => void): () => void {
  fontSourceListeners.add(listener);
  return () => {
    fontSourceListeners.delete(listener);
  };
}

/** Font values in effect: the user's when set, else the theme's, else the default. */
function effectiveFonts(settings: Settings, explicit: ReadonlySet<SettingKey>): Values {
  const fonts = themeFonts();
  const values: Values = {};
  for (const key of FONT_KEYS) {
    values[key] = explicit.has(key) ? settings[key] : fontFallback(key, fonts);
  }
  return values;
}

function applyTerminal(settings: Settings, fonts: Values): void {
  const state = useTerminalStore.getState();
  const terminal = themeFonts().terminal;
  const patch = changedFields<TerminalState>(state, {
    fontSize: clampFontSize(fonts["terminal.fontSize"] as number),
    fontFamily: fonts["terminal.fontFamily"] as string,
    terminalWeight: fonts["terminal.fontWeight"] as FontWeight,
    terminalBoldWeight: terminal.boldWeight ?? DEFAULT_TERMINAL_METRICS.boldWeight,
    terminalLineHeight: terminal.lineHeight ?? DEFAULT_TERMINAL_METRICS.lineHeight,
    terminalLetterSpacing: terminal.letterSpacing ?? DEFAULT_TERMINAL_METRICS.letterSpacing,
    cursorStyle: settings["terminal.cursorStyle"],
    cursorBlink: settings["terminal.cursorBlink"],
    copyOnSelect: settings["terminal.copyOnSelect"],
    scrollback: settings["terminal.scrollback"],
    gpuRendering: settings["terminal.gpuRendering"],
    codeWeight: fonts["editor.fontWeight"] as FontWeight,
    codeZoom: clampCodeZoom(settings["editor.zoom"]),
  });
  if (Object.keys(patch).length > 0) useTerminalStore.setState(patch);
}

function applySettingsStore(settings: Settings): void {
  const state = useSettingsStore.getState();
  const gestures = {
    swipeToSwitchSessions: settings["touch.gesture.swipeToSwitchSessions"],
    swipeToSwitchPanes: settings["touch.gesture.swipeToSwitchPanes"],
    dragToScroll: settings["touch.gesture.dragToScroll"],
    pinchToZoom: settings["touch.gesture.pinchToZoom"],
    longPressPaneMenu: settings["touch.gesture.longPressPaneMenu"],
  };
  const visible = new Set(settings["touch.toolbarKeys"]);
  const patch = changedFields<SettingsState>(state, {
    autoZoom: settings["panes.autoZoom"],
    showPaneIndexes: settings["panes.showIndexes"],
    keepTerminalTabsFirst: settings["tabs.terminalsFirst"],
    wrapLines: settings["files.wrapLines"],
    autoSave: settings["files.autoSave"],
    markdownPreview: settings["files.markdownPreview"],
    commitFilterPatterns: settings["changes.filterPatterns"],
    commitFilterMode: settings["changes.filterMode"],
    hapticEnabled: settings["touch.haptics"],
    reduceMotion: settings["appearance.reduceMotion"],
    gestures,
  });
  const shown = state.toolbarKeys.filter((key) => key.visible).map((key) => key.id);
  if (!sameSettingValue(shown, settings["touch.toolbarKeys"])) {
    patch.toolbarKeys = mergeToolbarKeys(
      defaultToolbarKeys.map(({ id }) => ({ id, visible: visible.has(id) })),
    );
  }
  if (Object.keys(patch).length > 0) useSettingsStore.setState(patch);
}

/** Keys that differ from their default, for callers that do not know where values came from. */
function nonDefaultKeys(settings: Settings): Set<SettingKey> {
  return new Set(
    (Object.keys(settings) as SettingKey[]).filter(
      (key) => !sameSettingValue(settings[key], settingDefault(key)),
    ),
  );
}

/**
 * Write resolved settings into the stores. Never writes back.
 *
 * `explicit` lists the keys the user set, from `explicitSettingKeys`. Only
 * those font keys win over the theme. Without it, keys that differ from
 * their default count as set.
 */
export function applySettings(settings: Settings, explicit?: Iterable<SettingKey>): void {
  lastSettings = settings;
  lastExplicit = explicit ? new Set(explicit) : nonDefaultKeys(settings);
  applying = true;
  try {
    // First, so the fonts below read the theme this selection compiles to.
    setThemeSelection({
      darkTheme: settings["appearance.darkTheme"],
      lightTheme: settings["appearance.lightTheme"],
      terminalTheme: settings["terminal.theme"],
    });
    setThemeSetting(settings["appearance.theme"], "sync");
    const fonts = effectiveFonts(settings, lastExplicit);
    lastResolved = { ...settings, ...fonts };
    applyTerminal(settings, fonts);
    applySettingsStore(settings);
    setReduceMotion(settings["appearance.reduceMotion"]);
  } finally {
    applying = false;
  }
  publishFontSources();
}

/** The theme or the scheme changed. Fonts the user did not set follow the theme. */
function applyThemeFonts(): void {
  if (applying || !lastSettings) return;
  const fonts = effectiveFonts(lastSettings, lastExplicit);
  applying = true;
  try {
    Object.assign(lastResolved, fonts);
    applyTerminal(lastSettings, fonts);
  } finally {
    applying = false;
  }
}

/** Write the keys that changed from `previous` to `next` back to their home. */
function writeBack(previous: Values, next: Values): void {
  if (applying) return;
  const patch: SettingsPatch = {};
  let userKeys = 0;
  for (const key of Object.keys(next) as SettingKey[]) {
    const value = next[key];
    if (sameSettingValue(previous[key], value)) continue;
    if (Object.hasOwn(lastResolved, key) && sameSettingValue(lastResolved[key], value)) continue;
    lastResolved[key] = value;
    if (isDeviceSettingKey(key)) {
      writeDeviceSetting(key, value as Settings[DeviceSettingKey]);
      // A font size the user picks wins over the theme from now on.
      if (isFontKey(key)) {
        lastExplicit.add(key);
        if (lastSettings) lastSettings = { ...lastSettings, [key]: value } as Settings;
      }
      continue;
    }
    userKeys += 1;
    if (isFontKey(key)) {
      // A pick wins over every theme on every device, so it stays even when
      // it equals this device's theme font. Until the saved document comes
      // back, a theme change keeps it too.
      patch[key] = value;
      lastExplicit.add(key);
      if (lastSettings) lastSettings = { ...lastSettings, [key]: value } as Settings;
      continue;
    }
    // The document keeps overrides only. The default deletes the key.
    patch[key] = sameSettingValue(value, settingDefault(key)) ? undefined : value;
  }
  publishFontSources();
  if (userKeys > 0) useUserDocumentsStore.getState().updateSettings(patch);
}

/**
 * Drop the user's value for a font setting, so the theme's font applies,
 * or the default. The stores follow at once. A device key is dropped from
 * this device at once and from the document after the usual pause, since
 * the document's value is the default for new devices.
 */
export function followThemeFont(key: ThemeFontSettingKey): void {
  lastExplicit.delete(key);
  if (isDeviceSettingKey(key)) writeDeviceSetting(key, undefined);
  publishFontSources();
  applyThemeFonts();
  useUserDocumentsStore.getState().updateSettings({ [key]: undefined });
}

function watchSystemScheme(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const query = window.matchMedia(DARK_QUERY);
  if (typeof query?.addEventListener !== "function") return () => {};
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function applyDocument(document: SettingsDocument): void {
  const device = readDeviceSettings();
  applySettings(resolveSettings(document, device), explicitSettingKeys(document, device));
}

/**
 * Another tab changed this browser's device settings. Apply them with the
 * held document, or over the current values while none is held. Nothing
 * goes back: that tab already stored them.
 */
function applyDeviceSettingsFromOtherTab(): void {
  if (redeliverSettings()) return;
  const device = readDeviceSettings();
  applySettings(
    { ...settingsFromStores(), ...device },
    new Set<SettingKey>([...lastExplicit, ...(Object.keys(device) as SettingKey[])]),
  );
}

function watchDeviceSettings(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") {
    return () => {};
  }
  const listener = (event: StorageEvent) => {
    // A null key means another tab cleared all of storage.
    if (event.key === DEVICE_SETTINGS_KEY || event.key === null) onChange();
  };
  window.addEventListener("storage", listener);
  return () => window.removeEventListener("storage", listener);
}

/**
 * Start the link. Idempotent. Returns `stopSettingsBridge`.
 *
 * Applies this device's values first. Then registers as the documents
 * store's settings sink, so every loaded, saved or cached document applies
 * here, starting with the one already held. Follows device settings other
 * tabs write. Also starts publishing this device's appearance to
 * `themes.json`.
 */
export function startSettingsBridge(): () => void {
  if (stops.length > 0) return stopSettingsBridge;
  // This device's own values apply even before any document is held.
  const device = readDeviceSettings();
  applySettings({ ...settingsFromStores(), ...device }, Object.keys(device) as SettingKey[]);
  let theme = getThemeSetting();
  stops = [
    useTerminalStore.subscribe((state, previous) =>
      writeBack(terminalValues(previous), terminalValues(state)),
    ),
    useSettingsStore.subscribe((state, previous) =>
      writeBack(settingsValues(previous), settingsValues(state)),
    ),
    useThemingStore.subscribe((state, previous) => {
      if (state.selection !== previous.selection) {
        writeBack(selectionValues(previous.selection), selectionValues(state.selection));
      }
      if (state.compiled !== previous.compiled) applyThemeFonts();
    }),
    subscribeThemeSetting((origin) => {
      const previous = theme;
      theme = getThemeSetting();
      if (applying) return;
      applyThemeFonts();
      // Another tab chose it and saved it. Adopt it, do not write it again.
      if (origin === "sync") {
        lastResolved["appearance.theme"] = theme;
        return;
      }
      writeBack({ "appearance.theme": previous }, { "appearance.theme": theme });
    }),
    watchSystemScheme(applyThemeFonts),
    watchDeviceSettings(applyDeviceSettingsFromOtherTab),
    registerSettingsSink(applyDocument),
    startDeviceChoicePublishing(),
  ];
  return stopSettingsBridge;
}

export function stopSettingsBridge(): void {
  for (const stop of stops) stop();
  stops = [];
  lastResolved = {};
  lastSettings = null;
  lastExplicit = new Set();
  applying = false;
  publishFontSources(THEME_SOURCES);
}
