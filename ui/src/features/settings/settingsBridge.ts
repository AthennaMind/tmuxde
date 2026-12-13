import {
  clampCodeZoom,
  clampFontSize,
  clampLetterSpacing,
  clampLineHeight,
  clampMinimumContrast,
  useTerminalStore,
  type FontWeight,
} from "@/features/terminal/terminalStore";
import type { ThemeSettingOverrides } from "@/features/theming/compileTheme";
import {
  setThemeSelection,
  setThemeSettingOverrides,
  useThemingStore,
  type ThemeSelection,
} from "@/features/theming/themingStore";
import type { CompiledFonts } from "@/features/theming/typography";
import { startDeviceChoicePublishing } from "@/features/theming/themeDevices";
import {
  EDITOR_SETTING_FIELDS,
  defaultToolbarKeys,
  mergeToolbarKeys,
  useSettingsStore,
  type EditorSettings,
} from "./settingsStore";
import {
  explicitSettingKeys,
  isDeviceSettingKey,
  parseSettingValue,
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
 * `useSettingsStore`, the theming store selection and setting overrides,
 * the theme setting and reduce motion under an applying flag. Nothing
 * written during apply goes back, so clamping a font size on a small
 * screen never reaches the server.
 *
 * The subscriptions catch changes made through store actions. A key is
 * written only when its value changed in that update and differs from the
 * last resolved value. User scope keys go to the settings document through
 * `updateSettings`. Device scope keys go to `deviceSettings`. Applying a
 * document yields values that already match, so the loop ends there.
 *
 * Theme keys, `THEME_SETTING_KEYS`, apply only when the user set them, on
 * this device or in the document. Otherwise the active theme's value
 * applies, then the default. They take two routes:
 *
 * - Terminal font, size, weights, line height and spacing, and the file
 *   and diff weight, live in the terminal store. The theme value is
 *   written there and recorded as last resolved, so it never goes back as
 *   a user setting. It follows the scheme and every compile. Rows set them
 *   through the store's actions.
 * - Code font, line height, spacing and ligatures, the interface font, UI
 *   scale and density go into the theme compile as overrides, see
 *   `ThemeSettingOverrides`. They reach the CSS variables, so the cached
 *   pre paint CSS holds them, and Monaco reads them from the compiled code
 *   font. Only values the user set go there. Rows set them through
 *   `setCompiledSetting`.
 *
 * A pick is always stored, even one equal to this device's theme value:
 * the key is shared, and another device may use another theme. Only
 * `followThemeSetting` deletes it. `getThemeSettingSources` says which keys
 * the user set.
 *
 * Tabs: every tab of this browser shares its device settings. When another
 * tab writes them, the storage event applies them here too, so all tabs
 * show the same mode, themes, terminal palette, sizes, scale and motion.
 */

type TerminalState = ReturnType<typeof useTerminalStore.getState>;
type SettingsState = ReturnType<typeof useSettingsStore.getState>;
type Values = Partial<Record<SettingKey, unknown>>;

/** Theme keys the terminal store holds in effect. */
const STORE_THEME_KEYS = [
  "terminal.fontFamily",
  "terminal.fontSize",
  "terminal.fontWeight",
  "terminal.boldWeight",
  "terminal.lineHeight",
  "terminal.letterSpacing",
  "editor.fontWeight",
] as const;
type StoreThemeKey = (typeof STORE_THEME_KEYS)[number];

/** Theme keys the compile applies over the theme, and their override field. */
const COMPILED_FIELDS = {
  "editor.fontFamily": "codeFamily",
  "editor.lineHeight": "codeLineHeight",
  "editor.letterSpacing": "codeLetterSpacing",
  "editor.ligatures": "codeLigatures",
  "appearance.fontFamily": "interfaceFamily",
  "appearance.uiScale": "uiScale",
  "appearance.density": "density",
} as const satisfies Record<string, keyof ThemeSettingOverrides>;

/** Keys whose rows set them through `setCompiledSetting`. */
export const COMPILED_SETTING_KEYS = Object.keys(COMPILED_FIELDS) as CompiledSettingKey[];
export type CompiledSettingKey = keyof typeof COMPILED_FIELDS;

/** Settings a theme fills while the user leaves them unset. */
export const THEME_SETTING_KEYS = [
  ...STORE_THEME_KEYS,
  "editor.fontFamily",
  "editor.lineHeight",
  "editor.letterSpacing",
  "editor.ligatures",
  "appearance.fontFamily",
  "appearance.uiScale",
  "appearance.density",
] as const satisfies readonly SettingKey[];
export type ThemeSettingKey = (typeof THEME_SETTING_KEYS)[number];

const DARK_QUERY = "(prefers-color-scheme: dark)";

/** Where a theme key's value comes from: the active theme, or the user. */
export type ThemeSettingSource = "theme" | "custom";
export type ThemeSettingSources = Readonly<Record<ThemeSettingKey, ThemeSettingSource>>;

const THEME_SOURCES = Object.fromEntries(
  THEME_SETTING_KEYS.map((key) => [key, "theme"]),
) as ThemeSettingSources;

let applying = false;
let sources: ThemeSettingSources = THEME_SOURCES;
const sourceListeners = new Set<() => void>();
let lastResolved: Values = {};
/**
 * The settings and explicit keys of the last apply, kept up to date with
 * the picks since, for theme changes and compiled settings.
 */
let lastSettings: Settings | null = null;
let lastExplicit = new Set<SettingKey>();
let stops: (() => void)[] = [];

function terminalValues(state: TerminalState): Values {
  return {
    "terminal.fontSize": state.fontSize,
    "terminal.fontFamily": state.fontFamily,
    "terminal.fontWeight": state.terminalWeight,
    "terminal.boldWeight": state.terminalBoldWeight,
    "terminal.lineHeight": state.terminalLineHeight,
    "terminal.letterSpacing": state.terminalLetterSpacing,
    "terminal.cursorStyle": state.cursorStyle,
    "terminal.cursorBlink": state.cursorBlink,
    "terminal.cursorInactiveStyle": state.cursorInactiveStyle,
    "terminal.minimumContrastRatio": state.minimumContrastRatio,
    "terminal.boldIsBright": state.boldIsBright,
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
    ...editorValues(state.editor),
  };
}

function editorKey(field: keyof EditorSettings): SettingKey {
  return `editor.${field}` as SettingKey;
}

function editorValues(editor: EditorSettings): Values {
  return Object.fromEntries(
    EDITOR_SETTING_FIELDS.map((field) => [editorKey(field), editor[field]]),
  );
}

function selectionValues(selection: ThemeSelection): Values {
  return {
    "appearance.darkTheme": selection.darkTheme,
    "appearance.lightTheme": selection.lightTheme,
    "terminal.theme": selection.terminalTheme,
  };
}

/** Compiled keys as the theming store holds them: set values only, else the default. */
function compiledValues(overrides: ThemeSettingOverrides): Values {
  const values: Values = {};
  for (const key of COMPILED_SETTING_KEYS) {
    values[key] = overrides[COMPILED_FIELDS[key]] ?? settingDefault(key);
  }
  return values;
}

/** Current values of every key, read from the stores. */
export function settingsFromStores(): Settings {
  const theming = useThemingStore.getState();
  return {
    ...terminalValues(useTerminalStore.getState()),
    ...settingsValues(useSettingsStore.getState()),
    ...selectionValues(theming.selection),
    ...compiledValues(theming.settings),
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

/** The theme's value for a store key, or undefined when the theme sets none. */
function themeStoreValue(key: StoreThemeKey, fonts: CompiledFonts): unknown {
  switch (key) {
    case "terminal.fontFamily":
      return fonts.terminal.family;
    case "terminal.fontSize":
      // The setting holds whole px. A theme's 13.5 shows as 14.
      return fonts.terminal.size === undefined ? undefined : Math.round(fonts.terminal.size);
    case "terminal.fontWeight":
      return fonts.terminal.weight;
    case "terminal.boldWeight":
      return fonts.terminal.boldWeight;
    case "terminal.lineHeight":
      return fonts.terminal.lineHeight;
    case "terminal.letterSpacing":
      return fonts.terminal.letterSpacing;
    case "editor.fontWeight":
      return fonts.code.weight;
  }
}

/** What a store key applies without a value of its own: the theme's, else the default. */
function storeFallback(key: StoreThemeKey, fonts: CompiledFonts = themeFonts()): unknown {
  return themeStoreValue(key, fonts) ?? settingDefault(key);
}

function isThemeKey(key: SettingKey): key is ThemeSettingKey {
  return (THEME_SETTING_KEYS as readonly string[]).includes(key);
}

/** Tell the Settings rows when a theme key switches between theme and custom. */
function publishSources(next: ThemeSettingSources = sourcesOf(lastExplicit)): void {
  if (THEME_SETTING_KEYS.every((key) => next[key] === sources[key])) return;
  sources = next;
  for (const listener of sourceListeners) listener();
}

function sourcesOf(explicit: ReadonlySet<SettingKey>): ThemeSettingSources {
  const next: Record<string, ThemeSettingSource> = { ...THEME_SOURCES };
  for (const key of THEME_SETTING_KEYS) if (explicit.has(key)) next[key] = "custom";
  return next as ThemeSettingSources;
}

/**
 * Which theme keys the user set, and which follow the theme. The same
 * object comes back until one changes, so it works as a
 * `useSyncExternalStore` snapshot with `subscribeThemeSettingSources`.
 */
export function getThemeSettingSources(): ThemeSettingSources {
  return sources;
}

export function subscribeThemeSettingSources(listener: () => void): () => void {
  sourceListeners.add(listener);
  return () => {
    sourceListeners.delete(listener);
  };
}

/** Store key values in effect: the user's when set, else the theme's, else the default. */
function effectiveStoreValues(settings: Settings, explicit: ReadonlySet<SettingKey>): Values {
  const fonts = themeFonts();
  const values: Values = {};
  for (const key of STORE_THEME_KEYS) {
    values[key] = explicit.has(key) ? settings[key] : storeFallback(key, fonts);
  }
  return values;
}

/** The compile's overrides: compiled keys the user set, and nothing else. */
function overridesOf(settings: Settings, explicit: ReadonlySet<SettingKey>): ThemeSettingOverrides {
  const overrides: Record<string, unknown> = {};
  for (const key of COMPILED_SETTING_KEYS) {
    const value = settings[key];
    if (explicit.has(key) && value !== null && value !== undefined) {
      overrides[COMPILED_FIELDS[key]] = value;
    }
  }
  return overrides as ThemeSettingOverrides;
}

/** Last resolved values of compiled keys: the user's value, or undefined while unset. */
function compiledResolved(settings: Settings, explicit: ReadonlySet<SettingKey>): Values {
  const values: Values = {};
  for (const key of COMPILED_SETTING_KEYS) {
    values[key] = explicit.has(key) ? settings[key] : undefined;
  }
  return values;
}

function applyTerminal(settings: Settings, fonts: Values): void {
  const state = useTerminalStore.getState();
  const patch = changedFields<TerminalState>(state, {
    fontSize: clampFontSize(fonts["terminal.fontSize"] as number),
    fontFamily: fonts["terminal.fontFamily"] as string,
    terminalWeight: fonts["terminal.fontWeight"] as FontWeight,
    terminalBoldWeight: fonts["terminal.boldWeight"] as FontWeight,
    terminalLineHeight: clampLineHeight(fonts["terminal.lineHeight"] as number),
    terminalLetterSpacing: clampLetterSpacing(fonts["terminal.letterSpacing"] as number),
    cursorStyle: settings["terminal.cursorStyle"],
    cursorBlink: settings["terminal.cursorBlink"],
    cursorInactiveStyle: settings["terminal.cursorInactiveStyle"],
    minimumContrastRatio: clampMinimumContrast(settings["terminal.minimumContrastRatio"]),
    boldIsBright: settings["terminal.boldIsBright"],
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
    editor: Object.fromEntries(
      EDITOR_SETTING_FIELDS.map((field) => [field, settings[editorKey(field)]]),
    ) as unknown as EditorSettings,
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
 * those theme keys win over the theme. Without it, keys that differ from
 * their default count as set.
 */
export function applySettings(settings: Settings, explicit?: Iterable<SettingKey>): void {
  lastSettings = settings;
  lastExplicit = explicit ? new Set(explicit) : nonDefaultKeys(settings);
  applying = true;
  try {
    // First, so the values below read the theme this selection compiles to.
    setThemeSelection({
      darkTheme: settings["appearance.darkTheme"],
      lightTheme: settings["appearance.lightTheme"],
      terminalTheme: settings["terminal.theme"],
    });
    setThemeSettingOverrides(overridesOf(settings, lastExplicit));
    setThemeSetting(settings["appearance.theme"], "sync");
    const values = effectiveStoreValues(settings, lastExplicit);
    lastResolved = { ...settings, ...values, ...compiledResolved(settings, lastExplicit) };
    applyTerminal(settings, values);
    applySettingsStore(settings);
    setReduceMotion(settings["appearance.reduceMotion"]);
  } finally {
    applying = false;
  }
  publishSources();
}

/**
 * The theme, the scheme or a theme key changed. Keys the user did not set
 * follow the theme. Compiled keys the user set go into the compile.
 */
function applyThemeValues(): void {
  if (applying || !lastSettings) return;
  applying = true;
  try {
    setThemeSettingOverrides(overridesOf(lastSettings, lastExplicit));
    const values = effectiveStoreValues(lastSettings, lastExplicit);
    Object.assign(lastResolved, values, compiledResolved(lastSettings, lastExplicit));
    applyTerminal(lastSettings, values);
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
    // Later applies of the theme and of compiled keys start from this value.
    if (lastSettings) lastSettings = { ...lastSettings, [key]: value } as Settings;
    if (isDeviceSettingKey(key)) {
      writeDeviceSetting(key, value as Settings[DeviceSettingKey]);
      // A size or scale the user picks wins over the theme from now on.
      if (isThemeKey(key)) lastExplicit.add(key);
      continue;
    }
    userKeys += 1;
    if (isThemeKey(key)) {
      // A pick wins over every theme on every device, so it stays even when
      // it equals this device's theme value. Until the saved document comes
      // back, a theme change keeps it too.
      patch[key] = value;
      lastExplicit.add(key);
      continue;
    }
    // The document keeps overrides only. The default deletes the key.
    patch[key] = sameSettingValue(value, settingDefault(key)) ? undefined : value;
  }
  publishSources();
  if (userKeys > 0) useUserDocumentsStore.getState().updateSettings(patch);
}

/**
 * Pick a value for a compiled key: the code font, line height, spacing or
 * ligatures, the interface font, UI scale or density. It is stored like a
 * pick through a store action and wins over the theme from now on. The
 * compile applies it at once. A value that does not fit the key's schema
 * is ignored.
 */
export function setCompiledSetting<K extends CompiledSettingKey>(
  key: K,
  value: NonNullable<Settings[K]>,
): void {
  const parsed = parseSettingValue(key, value);
  if (parsed === undefined || parsed === null) return;
  writeBack({ [key]: lastResolved[key] }, { [key]: parsed });
  applyThemeValues();
}

/**
 * Drop the user's value for a theme key, so the theme's value applies, or
 * the default. The stores and the compile follow at once. A device key is
 * dropped from this device at once and from the document after the usual
 * pause, since the document's value is the default for new devices.
 */
export function followThemeSetting(key: ThemeSettingKey): void {
  lastExplicit.delete(key);
  if (isDeviceSettingKey(key)) writeDeviceSetting(key, undefined);
  publishSources();
  applyThemeValues();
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
      if (state.compiled !== previous.compiled) applyThemeValues();
    }),
    subscribeThemeSetting((origin) => {
      const previous = theme;
      theme = getThemeSetting();
      if (applying) return;
      applyThemeValues();
      // Another tab chose it and saved it. Adopt it, do not write it again.
      if (origin === "sync") {
        lastResolved["appearance.theme"] = theme;
        return;
      }
      writeBack({ "appearance.theme": previous }, { "appearance.theme": theme });
    }),
    watchSystemScheme(applyThemeValues),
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
  publishSources(THEME_SOURCES);
}

/*
 * Dev only. A hot update runs this module again as a new copy, while the
 * old copy keeps its store subscriptions. Its own `applying` flag never
 * sees the new copy apply a theme, so it wrote theme values back as picks.
 * Vite runs `dispose` only for the module that accepts the update, so the
 * old copy hands its stop over in `hot.data`. The new copy stops it, and
 * starts itself when the old one ran.
 */
if (import.meta.hot) {
  const data = import.meta.hot.data as { stopBridge?: () => boolean };
  const stopOld = data.stopBridge;
  data.stopBridge = () => {
    const running = stops.length > 0;
    stopSettingsBridge();
    return running;
  };
  if (stopOld?.()) startSettingsBridge();
}
