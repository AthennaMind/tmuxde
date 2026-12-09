import { z } from "zod";
import {
  THEME_FONT_WEIGHTS,
  THEME_ID_PATTERN,
  THEME_LETTER_SPACING_MAX,
  THEME_LETTER_SPACING_MIN,
  THEME_LINE_HEIGHT_MAX,
  THEME_LINE_HEIGHT_MIN,
  THEME_TERMINAL_PALETTE_PATTERN,
  THEME_UI_SCALE_MAX,
  THEME_UI_SCALE_MIN,
  ThemeDensity,
} from "@/protocol";
import { DEFAULT_TERMINAL_THEME } from "@/features/terminal/terminalThemes";
import { DEFAULT_TERMINAL_FONT } from "@/features/terminal/terminalFont";
import {
  CODE_ZOOM_MAX,
  CODE_ZOOM_MIN,
  CURSOR_INACTIVE_STYLES,
  DEFAULT_MINIMUM_CONTRAST,
  DEFAULT_TERMINAL_METRICS,
  MINIMUM_CONTRAST_MAX,
  MINIMUM_CONTRAST_MIN,
  getDefaultFontSize,
} from "@/features/terminal/terminalStore";
import { parseFontFamily } from "@/features/theming/fontFamily";
import { DEFAULT_CODE_FONT } from "@/features/theming/typography";
import {
  DEFAULT_EDITOR_SETTINGS,
  EDITOR_CURSOR_BLINKING,
  EDITOR_CURSOR_STYLES,
  EDITOR_LINE_NUMBERS,
  EDITOR_TAB_SIZE_MAX,
  EDITOR_TAB_SIZE_MIN,
  EDITOR_WHITESPACE,
  defaultToolbarKeys,
} from "./settingsStore";

/**
 * Registry of the synced settings document.
 *
 * The server keeps `settings.json` as flat dotted keys, VS Code style, and
 * only values that differ from the defaults below. Every key carries its Zod
 * value schema, a default, a scope, a section and a label.
 *
 * User scope keys live in the server document and follow the user to every
 * browser. Device scope keys live in this browser only, see
 * `deviceSettings.ts`. When both hold a value, the device value wins. A
 * device key in the document is the default for devices without their own
 * value, as for the theme keys.
 *
 * A default of null means unset: each view keeps its own value, or the
 * theme's. Such a key never holds null in the document.
 */

export type SettingScope = "user" | "device";

export type SettingSection =
  | "Appearance"
  | "Text"
  | "Terminal"
  | "Editor"
  | "Sessions"
  | "Files"
  | "Changes"
  | "Touch"
  | "Pinned terminal keys";

interface SettingValue<T> {
  schema: z.ZodType<T, unknown>;
}

export interface SettingDefinition<
  T,
  S extends SettingScope = SettingScope,
> extends SettingValue<T> {
  /** A value, or a thunk for defaults that depend on the device. */
  default: NoInfer<T> | (() => NoInfer<T>);
  scope: S;
  section: SettingSection;
  label: string;
  description: string;
}

/** Same rule as the server. Lower camel case parts joined by dots. */
const KEY_PATTERN = /^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$/;
const MAX_KEYS = 512;

function booleanValue(): SettingValue<boolean> {
  return { schema: z.boolean() };
}

function integerValue(minimum: number, maximum: number): SettingValue<number> {
  return { schema: z.number().int().min(minimum).max(maximum) };
}

function numberValue(minimum: number, maximum: number): SettingValue<number> {
  return { schema: z.number().min(minimum).max(maximum) };
}

function stringValue(): SettingValue<string> {
  return { schema: z.string() };
}

function patternValue(pattern: RegExp): SettingValue<string> {
  return { schema: z.string().regex(pattern) };
}

/**
 * A CSS font list, read by `parseFontFamily` and kept in its quoted form.
 * `url()`, `local()` and other CSS do not parse, so only font names reach
 * CSS, xterm and Monaco.
 */
function fontFamilyValue(): SettingValue<string> {
  return {
    schema: z.string().transform((text, context) => {
      const parsed = parseFontFamily(text);
      if (parsed.ok) return parsed.value.css;
      context.addIssue({ code: "custom", message: parsed.reason });
      return z.NEVER;
    }),
  };
}

/** A value whose default is null, for unset. The document never holds null. */
function unsetByDefault<T>(value: SettingValue<T>): SettingValue<T | null> {
  return value as unknown as SettingValue<T | null>;
}

function oneOf<const T extends readonly (string | number)[]>(values: T): SettingValue<T[number]> {
  const allowed: readonly unknown[] = values;
  return {
    schema: z.custom<T[number]>((value) => allowed.includes(value), {
      message: `Expected one of ${values.map((value) => JSON.stringify(value)).join(", ")}`,
    }),
  };
}

const TOOLBAR_KEY_IDS = defaultToolbarKeys.map((key) => key.id);

/**
 * Visible toolbar key ids, in toolbar order. Unknown and repeated ids drop,
 * so a key removed in a later release cannot linger in the resolved value.
 */
function toolbarKeyIds(): SettingValue<string[]> {
  return {
    schema: z
      .array(z.string())
      .transform((ids) => TOOLBAR_KEY_IDS.filter((id) => ids.includes(id))),
  };
}

function setting<T, S extends SettingScope>(
  entry: SettingDefinition<T, S>,
): SettingDefinition<T, S> {
  return entry;
}

/** One `editor.*` behavior setting, kept for the user like the rest of the editor. */
function editor<T>(value: SettingValue<T>, fallback: T, label: string, description: string) {
  return setting({
    ...value,
    default: fallback,
    scope: "user",
    section: "Editor",
    label,
    description,
  });
}

function gesture(label: string, description: string) {
  return setting({
    ...booleanValue(),
    default: true,
    scope: "user",
    section: "Touch",
    label,
    description,
  });
}

export const SETTINGS = {
  "appearance.theme": setting({
    ...oneOf(["light", "dark", "system"] as const),
    default: "dark",
    scope: "device",
    section: "Appearance",
    label: "App theme",
    description:
      "Light, dark, or system to follow the device. Kept per device. The value in settings.json is the default for new devices.",
  }),
  "appearance.darkTheme": setting({
    ...patternValue(THEME_ID_PATTERN),
    default: "tmuxdeDark",
    scope: "device",
    section: "Appearance",
    label: "Dark theme",
    description:
      "Id of the color theme for the dark scheme. An unknown id falls back to tmuxdeDark. Kept per device.",
  }),
  "appearance.lightTheme": setting({
    ...patternValue(THEME_ID_PATTERN),
    default: "tmuxdeLight",
    scope: "device",
    section: "Appearance",
    label: "Light theme",
    description:
      "Id of the color theme for the light scheme. An unknown id falls back to tmuxdeLight. Kept per device.",
  }),
  "appearance.reduceMotion": setting({
    ...oneOf(["system", "on", "off"] as const),
    default: "system",
    scope: "device",
    section: "Appearance",
    label: "Reduce motion",
    description:
      "On turns animations off. System and off follow the device setting. Kept per device.",
  }),
  "appearance.uiScale": setting({
    ...numberValue(THEME_UI_SCALE_MIN, THEME_UI_SCALE_MAX),
    default: 1,
    scope: "device",
    section: "Appearance",
    label: "UI scale",
    description: `Size of interface text, ${THEME_UI_SCALE_MIN} to ${THEME_UI_SCALE_MAX}. Unset follows the theme. Kept per device.`,
  }),
  "appearance.density": setting({
    ...oneOf(ThemeDensity.options),
    default: "default",
    scope: "device",
    section: "Appearance",
    label: "Density",
    description:
      "Height of rows, buttons and bars: compact, default or comfortable. Compact applies with a mouse only. Unset follows the theme. Kept per device.",
  }),
  "appearance.fontFamily": setting({
    ...unsetByDefault(fontFamilyValue()),
    default: null,
    scope: "user",
    section: "Text",
    label: "Interface font",
    description:
      "CSS font family list for names, labels, buttons and help text. Unset follows the theme.",
  }),
  "terminal.theme": setting({
    ...patternValue(THEME_TERMINAL_PALETTE_PATTERN),
    default: DEFAULT_TERMINAL_THEME,
    scope: "device",
    section: "Appearance",
    label: "Terminal theme",
    description: `Terminal color scheme: a named palette or a theme id. "${DEFAULT_TERMINAL_THEME}" uses the app theme's palette. Kept per device.`,
  }),
  "terminal.fontSize": setting({
    ...integerValue(8, 24),
    default: () => getDefaultFontSize(),
    scope: "device",
    section: "Text",
    label: "Terminal font size",
    description: "Terminal font size in pixels, 8 to 24. Kept per device.",
  }),
  "terminal.fontFamily": setting({
    ...fontFamilyValue(),
    default: DEFAULT_TERMINAL_FONT,
    scope: "user",
    section: "Text",
    label: "Terminal font",
    description: "CSS font family list for terminal text. Unset follows the theme.",
  }),
  "terminal.fontWeight": setting({
    ...oneOf(THEME_FONT_WEIGHTS),
    default: 600,
    scope: "user",
    section: "Text",
    label: "Terminal font weight",
    description: "Weight of terminal text, 100 to 900 in steps of 100. Unset follows the theme.",
  }),
  "terminal.boldWeight": setting({
    ...oneOf(THEME_FONT_WEIGHTS),
    default: DEFAULT_TERMINAL_METRICS.boldWeight,
    scope: "user",
    section: "Text",
    label: "Terminal bold weight",
    description:
      "Weight of bold terminal output, 100 to 900 in steps of 100. Unset follows the theme.",
  }),
  "terminal.lineHeight": setting({
    ...numberValue(THEME_LINE_HEIGHT_MIN, THEME_LINE_HEIGHT_MAX),
    default: DEFAULT_TERMINAL_METRICS.lineHeight,
    scope: "user",
    section: "Text",
    label: "Terminal line height",
    description: `Terminal line height as a multiple of the font size, ${THEME_LINE_HEIGHT_MIN} to ${THEME_LINE_HEIGHT_MAX}. Unset follows the theme.`,
  }),
  "terminal.letterSpacing": setting({
    ...numberValue(THEME_LETTER_SPACING_MIN, THEME_LETTER_SPACING_MAX),
    default: DEFAULT_TERMINAL_METRICS.letterSpacing,
    scope: "user",
    section: "Text",
    label: "Terminal letter spacing",
    description: `Space between terminal characters in em, ${THEME_LETTER_SPACING_MIN} to ${THEME_LETTER_SPACING_MAX}. The terminal rounds it to whole pixels. Unset follows the theme.`,
  }),
  "terminal.cursorStyle": setting({
    ...oneOf(["block", "underline", "bar"] as const),
    default: "block",
    scope: "user",
    section: "Terminal",
    label: "Cursor",
    description: "Shape of the terminal cursor.",
  }),
  "terminal.cursorBlink": setting({
    ...booleanValue(),
    default: true,
    scope: "user",
    section: "Terminal",
    label: "Blink the cursor",
    description: "Blink the terminal cursor.",
  }),
  "terminal.cursorInactiveStyle": setting({
    ...oneOf(CURSOR_INACTIVE_STYLES),
    default: "outline",
    scope: "user",
    section: "Terminal",
    label: "Cursor when unfocused",
    description: "Shape of the terminal cursor while another part of the app has focus.",
  }),
  "terminal.minimumContrastRatio": setting({
    ...numberValue(MINIMUM_CONTRAST_MIN, MINIMUM_CONTRAST_MAX),
    default: DEFAULT_MINIMUM_CONTRAST,
    scope: "user",
    section: "Terminal",
    label: "Minimum contrast",
    description: `Contrast the terminal keeps between text and its background, ${MINIMUM_CONTRAST_MIN} to ${MINIMUM_CONTRAST_MAX}. 1 turns it off.`,
  }),
  "terminal.boldIsBright": setting({
    ...booleanValue(),
    default: true,
    scope: "user",
    section: "Terminal",
    label: "Bright colors for bold",
    description: "Bold text in the first eight colors uses their bright versions.",
  }),
  "terminal.copyOnSelect": setting({
    ...booleanValue(),
    default: true,
    scope: "user",
    section: "Terminal",
    label: "Copy on select",
    description: "Copy selected terminal text to the clipboard.",
  }),
  "terminal.scrollback": setting({
    ...integerValue(100, 100000),
    default: 5000,
    scope: "user",
    section: "Terminal",
    label: "Scrollback lines",
    description: "Lines of terminal history, 100 to 100000.",
  }),
  "terminal.gpuRendering": setting({
    ...booleanValue(),
    default: false,
    scope: "device",
    section: "Terminal",
    label: "GPU rendering",
    description: "Use the WebGL renderer on desktop. Kept per device.",
  }),
  "editor.fontFamily": setting({
    ...fontFamilyValue(),
    default: DEFAULT_CODE_FONT,
    scope: "user",
    section: "Text",
    label: "Code font",
    description: "CSS font family list for files, diffs and the editor. Unset follows the theme.",
  }),
  "editor.fontWeight": setting({
    ...oneOf(THEME_FONT_WEIGHTS),
    default: 600,
    scope: "user",
    section: "Text",
    label: "File and diff text weight",
    description:
      "Weight of text in files, diffs and the editor, 100 to 900 in steps of 100. Unset follows the theme.",
  }),
  "editor.lineHeight": setting({
    ...unsetByDefault(numberValue(THEME_LINE_HEIGHT_MIN, THEME_LINE_HEIGHT_MAX)),
    default: null,
    scope: "user",
    section: "Text",
    label: "Code line height",
    description: `Line height of files, diffs and the editor as a multiple of the font size, ${THEME_LINE_HEIGHT_MIN} to ${THEME_LINE_HEIGHT_MAX}. Unset follows the theme, else each view picks its own.`,
  }),
  "editor.letterSpacing": setting({
    ...numberValue(THEME_LETTER_SPACING_MIN, THEME_LETTER_SPACING_MAX),
    default: 0,
    scope: "user",
    section: "Text",
    label: "Code letter spacing",
    description: `Space between characters in files, diffs and the editor in em, ${THEME_LETTER_SPACING_MIN} to ${THEME_LETTER_SPACING_MAX}. Unset follows the theme.`,
  }),
  "editor.ligatures": setting({
    ...booleanValue(),
    default: true,
    scope: "user",
    section: "Text",
    label: "Code ligatures",
    description:
      "Join characters such as -> and != in fonts that draw ligatures. Unset follows the theme. The conflict view then keeps them off.",
  }),
  "editor.zoom": setting({
    ...numberValue(CODE_ZOOM_MIN, CODE_ZOOM_MAX),
    default: 1,
    scope: "device",
    section: "Text",
    label: "File and diff text size",
    description: `Scale of files, diffs and the editor, ${CODE_ZOOM_MIN} to ${CODE_ZOOM_MAX}. Kept per device.`,
  }),
  "editor.minimap": editor(
    booleanValue(),
    DEFAULT_EDITOR_SETTINGS.minimap,
    "Minimap",
    "Show a small map of the file beside the editor.",
  ),
  "editor.lineNumbers": editor(
    oneOf(EDITOR_LINE_NUMBERS),
    DEFAULT_EDITOR_SETTINGS.lineNumbers,
    "Line numbers",
    "On, off, or relative to the cursor line.",
  ),
  "editor.renderWhitespace": editor(
    oneOf(EDITOR_WHITESPACE),
    DEFAULT_EDITOR_SETTINGS.renderWhitespace,
    "Show whitespace",
    "Which spaces and tabs show as marks: none, boundary, selection, trailing or all.",
  ),
  "editor.cursorStyle": editor(
    oneOf(EDITOR_CURSOR_STYLES),
    DEFAULT_EDITOR_SETTINGS.cursorStyle,
    "Editor cursor",
    "Shape of the editor cursor.",
  ),
  "editor.cursorBlinking": editor(
    oneOf(EDITOR_CURSOR_BLINKING),
    DEFAULT_EDITOR_SETTINGS.cursorBlinking,
    "Cursor animation",
    "How the editor cursor blinks: blink, smooth, phase, expand or solid.",
  ),
  "editor.smoothScrolling": editor(
    booleanValue(),
    DEFAULT_EDITOR_SETTINGS.smoothScrolling,
    "Smooth scrolling",
    "Animate scrolling in the editor.",
  ),
  "editor.bracketPairColors": editor(
    booleanValue(),
    DEFAULT_EDITOR_SETTINGS.bracketPairColors,
    "Color bracket pairs",
    "Give each level of brackets its own color.",
  ),
  "editor.indentGuides": editor(
    booleanValue(),
    DEFAULT_EDITOR_SETTINGS.indentGuides,
    "Indent guides",
    "Draw a line at each indent level.",
  ),
  "editor.stickyScroll": editor(
    booleanValue(),
    DEFAULT_EDITOR_SETTINGS.stickyScroll,
    "Sticky scroll",
    "Keep the lines of the current scope at the top while you scroll.",
  ),
  "editor.tabSize": editor(
    integerValue(EDITOR_TAB_SIZE_MIN, EDITOR_TAB_SIZE_MAX),
    DEFAULT_EDITOR_SETTINGS.tabSize,
    "Tab size",
    `Columns a tab takes, ${EDITOR_TAB_SIZE_MIN} to ${EDITOR_TAB_SIZE_MAX}. Files indented with spaces keep the width they use.`,
  ),
  "panes.autoZoom": setting({
    ...booleanValue(),
    default: true,
    scope: "user",
    section: "Touch",
    label: "Zoom the active pane",
    description: "Zoom the active pane when a session opens or a pane splits.",
  }),
  "tabs.terminalsFirst": setting({
    ...booleanValue(),
    default: false,
    scope: "user",
    section: "Sessions",
    label: "Keep terminal tabs first",
    description: "Keep sessions before other tabs. New tabs open after the last terminal.",
  }),
  "panes.showIndexes": setting({
    ...booleanValue(),
    default: true,
    scope: "user",
    section: "Sessions",
    label: "Show pane indexes",
    description: "Show the tmux pane index in the corner of each pane.",
  }),
  "files.autoSave": setting({
    ...booleanValue(),
    default: false,
    scope: "user",
    section: "Files",
    label: "Autosave",
    description:
      "Save file edits after one second without typing. Pause on conflicts or connection loss.",
  }),
  "files.wrapLines": setting({
    ...booleanValue(),
    default: false,
    scope: "user",
    section: "Files",
    label: "Wrap long lines",
    description: "Soft wrap long lines in file editors and diff previews.",
  }),
  "files.markdownPreview": setting({
    ...booleanValue(),
    default: true,
    scope: "user",
    section: "Files",
    label: "Render Markdown",
    description: "Show Markdown files rendered. Off shows their source.",
  }),
  "changes.filterPatterns": setting({
    ...stringValue(),
    default: "",
    scope: "user",
    section: "Changes",
    label: "Commit file filter",
    description: "File patterns for the commit view, separated by commas.",
  }),
  "changes.filterMode": setting({
    ...oneOf(["hide", "only"] as const),
    default: "hide",
    scope: "user",
    section: "Changes",
    label: "Commit filter mode",
    description: "Hide files that match the patterns, or show only them.",
  }),
  "touch.haptics": setting({
    ...booleanValue(),
    default: true,
    scope: "user",
    section: "Touch",
    label: "Vibrate on key press",
    description: "Vibrate on toolbar key presses.",
  }),
  "touch.gesture.swipeToSwitchSessions": gesture(
    "Swipe to switch sessions",
    "Swipe sideways on the terminal to switch sessions.",
  ),
  "touch.gesture.swipeToSwitchPanes": gesture(
    "Swipe to switch panes",
    "Swipe sideways on the terminal to switch panes.",
  ),
  "touch.gesture.dragToScroll": gesture(
    "Drag to scroll history",
    "Drag one finger up or down to scroll tmux history.",
  ),
  "touch.gesture.pinchToZoom": gesture("Pinch to zoom", "Pinch to change the terminal font size."),
  "touch.gesture.longPressPaneMenu": gesture(
    "Long press a pane for options",
    "Press and hold a pane to open its options.",
  ),
  "touch.toolbarKeys": setting({
    ...toolbarKeyIds(),
    default: () => defaultToolbarKeys.filter((key) => key.visible).map((key) => key.id),
    scope: "user",
    section: "Pinned terminal keys",
    label: "Pinned terminal keys",
    description: "Ids of the keys shown in the terminal key toolbar.",
  }),
};

type Registry = typeof SETTINGS;

export type SettingKey = keyof Registry;

export type Settings = {
  [K in SettingKey]: Registry[K] extends SettingDefinition<infer T> ? T : never;
};

export type DeviceSettingKey = {
  [K in SettingKey]: Registry[K]["scope"] extends "device" ? K : never;
}[SettingKey];

/** Parsed settings document. Keys are dotted, values any JSON. */
export type SettingsDocument = Record<string, unknown>;

/** A change for `updateSettings`. An undefined value deletes the key. */
export type SettingsPatch = Record<string, unknown>;

export interface DocumentIssue {
  severity: "error" | "warning";
  message: string;
  /** Setting key, or entry path for array documents. */
  path?: string;
}

export const SETTINGS_KEYS = Object.keys(SETTINGS) as SettingKey[];

export function isSettingKey(key: string): key is SettingKey {
  return Object.hasOwn(SETTINGS, key);
}

export function isDeviceSettingKey(key: string): key is DeviceSettingKey {
  return isSettingKey(key) && SETTINGS[key].scope === "device";
}

function definition<K extends SettingKey>(key: K): SettingDefinition<Settings[K]> {
  return SETTINGS[key] as unknown as SettingDefinition<Settings[K]>;
}

export function settingDefault<K extends SettingKey>(key: K): Settings[K] {
  const fallback = definition(key).default;
  return typeof fallback === "function" ? (fallback as () => Settings[K])() : fallback;
}

/** Parse one value with the key's schema. Undefined when it does not fit. */
export function parseSettingValue<K extends SettingKey>(
  key: K,
  value: unknown,
): Settings[K] | undefined {
  if (value === undefined) return undefined;
  const result = definition(key).schema.safeParse(value);
  return result.success ? result.data : undefined;
}

/** Value equality for settings. Arrays compare by item, objects by JSON. */
export function sameSettingValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => sameSettingValue(item, b[index]));
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}

function own(source: Readonly<Record<string, unknown>> | null | undefined, key: string): unknown {
  return source && Object.hasOwn(source, key) ? source[key] : undefined;
}

/**
 * Typed settings from the document and this device's overrides.
 *
 * Device scope keys take the device value first, then the document, then the
 * default. User scope keys take the document, then the default. A value of
 * the wrong type counts as missing.
 */
export function resolveSettings(
  document: Readonly<SettingsDocument> | null | undefined,
  deviceOverrides: Readonly<Record<string, unknown>> = {},
): Settings {
  const resolved: Record<string, unknown> = {};
  for (const key of SETTINGS_KEYS) {
    const value = setValue(key, document, deviceOverrides);
    resolved[key] = value === undefined ? settingDefault(key) : value;
  }
  return resolved as Settings;
}

/** The valid value this device or the document holds for `key`, or undefined. */
function setValue(
  key: SettingKey,
  document: Readonly<SettingsDocument> | null | undefined,
  deviceOverrides: Readonly<Record<string, unknown>>,
): unknown {
  const sources =
    SETTINGS[key].scope === "device"
      ? [own(deviceOverrides, key), own(document, key)]
      : [own(document, key)];
  for (const source of sources) {
    const value = parseSettingValue(key, source);
    if (value !== undefined) return value;
  }
  return undefined;
}

/**
 * Keys the user set: a valid value on this device or in the document, even
 * one equal to the default. Explicit font settings win over a theme's fonts,
 * so the bridge needs to know which keys were set.
 */
export function explicitSettingKeys(
  document: Readonly<SettingsDocument> | null | undefined,
  deviceOverrides: Readonly<Record<string, unknown>> = {},
): Set<SettingKey> {
  return new Set(
    SETTINGS_KEYS.filter((key) => setValue(key, document, deviceOverrides) !== undefined),
  );
}

/** The overrides document for user scope keys. Defaults are left out. */
export function diffFromDefaults(settings: Partial<Settings>): SettingsDocument {
  const document: SettingsDocument = {};
  for (const key of SETTINGS_KEYS) {
    if (SETTINGS[key].scope !== "user" || !Object.hasOwn(settings, key)) continue;
    const value = settings[key];
    if (value === undefined || sameSettingValue(value, settingDefault(key))) continue;
    document[key] = value;
  }
  return document;
}

/**
 * Check a parsed settings document.
 *
 * The document comes back whole. Unknown keys are warnings and stay, so a
 * save never drops them. Wrong types are errors, and `resolveSettings`
 * ignores those keys. Anything other than an object yields an empty document.
 */
export function validateSettingsDocument(input: unknown): {
  document: SettingsDocument;
  issues: DocumentIssue[];
} {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return {
      document: {},
      issues: [{ severity: "error", message: "Settings must be a JSON object." }],
    };
  }
  const document = input as SettingsDocument;
  const issues: DocumentIssue[] = [];
  const keys = Object.keys(document);
  if (keys.length > MAX_KEYS) {
    issues.push({ severity: "error", message: `At most ${MAX_KEYS} settings are allowed.` });
  }
  for (const key of keys) {
    if (!KEY_PATTERN.test(key)) {
      issues.push({
        severity: "error",
        path: key,
        message: "Keys are dotted lower camel case, like terminal.fontSize.",
      });
      continue;
    }
    if (!isSettingKey(key)) {
      issues.push({ severity: "warning", path: key, message: "Unknown setting. It is kept." });
      continue;
    }
    const result = definition(key).schema.safeParse(document[key]);
    if (!result.success) {
      const message = result.error.issues[0]?.message ?? "Wrong type";
      issues.push({ severity: "error", path: key, message: `${message}. The default applies.` });
    } else if (SETTINGS[key].scope === "device") {
      issues.push({
        severity: "warning",
        path: key,
        message: "Device setting. It is the default for devices without their own value.",
      });
    }
  }
  return { document, issues };
}

/** Keys in the settings text. Null when it is not a JSON object. */
export function settingsCount(text: string): number | null {
  try {
    const data: unknown = JSON.parse(text);
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    return Object.keys(data).length;
  } catch {
    return null;
  }
}

/** Parse and check settings text. Broken JSON yields an empty document. */
export function parseSettingsText(text: string): {
  document: SettingsDocument;
  issues: DocumentIssue[];
  valid: boolean;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "parse error";
    return {
      document: {},
      issues: [{ severity: "error", message: `Invalid JSON: ${reason}` }],
      valid: false,
    };
  }
  const { document, issues } = validateSettingsDocument(parsed);
  return {
    document,
    issues,
    valid: !!parsed && typeof parsed === "object" && !Array.isArray(parsed),
  };
}
