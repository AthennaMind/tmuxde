import { create } from "zustand";
import type { DeviceAppearance, ThemeEntry, ThemeScheme, ThemesDocument } from "@/protocol";
import type { DocumentIssue } from "@/features/settings/settingsSchema";
import { DEFAULT_TERMINAL_THEME, type TerminalTheme } from "@/features/terminal/terminalThemes";
import { applyCompiledTheme } from "@/theme/themeTokens";
import { DEFAULT_THEME_IDS } from "./builtinThemes";
import {
  compileThemes,
  createThemeLibrary,
  resolveTerminalPalette,
  type CompiledThemes,
  type ThemeIssue,
  type ThemeLibrary,
  type ThemeSettingOverrides,
} from "./compileTheme";

/**
 * Inputs and output of the theme engine.
 *
 * Inputs: user themes and device choices from `themes.json`, this device's
 * selection, the text and layout settings the user set, and a preview
 * draft. A change to the themes, the selection, the settings or the
 * preview recompiles and applies the result through
 * `theme/themeTokens.ts`. Device choices only update the list. A preview applies at most once per
 * animation frame, so dragging a color picker does not repaint every
 * terminal for every pointer move. It never reaches the pre paint cache, so
 * a reload shows the saved theme.
 *
 * Nothing applies before `startTheming`. `themingSync.ts` calls it at module
 * init of the settings sync, after the cached documents and this device's
 * settings are in, so the first apply already has every input.
 */

export interface ThemeSelection {
  /** Theme id for the dark scheme. */
  darkTheme: string;
  /** Theme id for the light scheme. */
  lightTheme: string;
  /** `terminal.theme`: `tmuxde`, a named palette or a theme id. */
  terminalTheme: string;
}

export const DEFAULT_THEME_SELECTION: Readonly<ThemeSelection> = {
  darkTheme: DEFAULT_THEME_IDS.dark,
  lightTheme: DEFAULT_THEME_IDS.light,
  terminalTheme: DEFAULT_TERMINAL_THEME,
};

export interface ThemingState {
  /** User themes from `themes.json`, invalid ones dropped. */
  themes: ThemeEntry[];
  /** Choices other devices published, by device id. */
  devices: Record<string, DeviceAppearance>;
  /** Parts of `themes.json` dropped on read. */
  documentIssues: DocumentIssue[];
  selection: ThemeSelection;
  /**
   * Text and layout settings the user set, which win over every theme.
   * The settings bridge keeps them. Empty while none is set.
   */
  settings: ThemeSettingOverrides;
  /** A draft shown in place of the theme of its scheme, or null. */
  preview: ThemeEntry | null;
  /** Built in and user themes by id, the preview included. */
  library: ThemeLibrary;
  /** What is applied now, the preview included. */
  compiled: CompiledThemes;
  /** The terminal palette per scheme for `selection.terminalTheme`. */
  terminal: Record<ThemeScheme, TerminalTheme>;
  /** Issues of the compile: unknown ids, bad values, loops. */
  issues: ThemeIssue[];
}

function build(
  themes: ThemeEntry[],
  selection: ThemeSelection,
  preview: ThemeEntry | null,
  settings: ThemeSettingOverrides = {},
): Pick<ThemingState, "library" | "compiled" | "terminal" | "issues"> {
  const library = createThemeLibrary(themes, preview);
  const compiled = compileThemes({
    themes,
    darkTheme: selection.darkTheme,
    lightTheme: selection.lightTheme,
    preview,
    library,
    settings,
  });
  const terminal = {
    dark: resolveTerminalPalette(selection.terminalTheme, "dark", compiled, library),
    light: resolveTerminalPalette(selection.terminalTheme, "light", compiled, library),
  };
  return { library, compiled, terminal, issues: compiled.issues };
}

function initialState(): ThemingState {
  const selection = { ...DEFAULT_THEME_SELECTION };
  return {
    themes: [],
    devices: {},
    documentIssues: [],
    selection,
    settings: {},
    preview: null,
    ...build([], selection, null),
  };
}

export const useThemingStore = create<ThemingState>()(() => initialState());

let started = false;
let frame: { cancel: () => void } | null = null;

function nextFrame(run: () => void): { cancel: () => void } {
  if (typeof requestAnimationFrame === "function") {
    const id = requestAnimationFrame(run);
    return { cancel: () => cancelAnimationFrame(id) };
  }
  const id = setTimeout(run, 0);
  return { cancel: () => clearTimeout(id) };
}

function sameValue(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

function keep<T>(previous: T, next: T): T {
  return sameValue(previous, next) ? previous : next;
}

/**
 * The new build with every part equal to the old one kept as the old
 * object, so xterm, Monaco and Mermaid rebuild only when what they read
 * changed.
 */
function reuseUnchanged(
  previous: ThemingState,
  next: ReturnType<typeof build>,
): ReturnType<typeof build> {
  const dark = keep(previous.compiled.dark, next.compiled.dark);
  const light = keep(previous.compiled.light, next.compiled.light);
  const compiled =
    dark === previous.compiled.dark &&
    light === previous.compiled.light &&
    previous.compiled.css === next.compiled.css &&
    sameValue(previous.compiled.meta, next.compiled.meta) &&
    sameValue(previous.compiled.issues, next.compiled.issues)
      ? previous.compiled
      : { ...next.compiled, dark, light };
  const terminalDark = keep(previous.terminal.dark, next.terminal.dark);
  const terminalLight = keep(previous.terminal.light, next.terminal.light);
  const terminal =
    terminalDark === previous.terminal.dark && terminalLight === previous.terminal.light
      ? previous.terminal
      : { dark: terminalDark, light: terminalLight };
  return {
    library: next.library,
    compiled,
    terminal,
    issues: keep(previous.issues, next.issues),
  };
}

/** Compile the current inputs, store the result and apply it. */
function recompile(): void {
  frame?.cancel();
  frame = null;
  const state = useThemingStore.getState();
  const next = reuseUnchanged(
    state,
    build(state.themes, state.selection, state.preview, state.settings),
  );
  useThemingStore.setState(next);
  applyCompiledTheme(
    { css: next.compiled.css, meta: next.compiled.meta },
    { cache: state.preview === null },
  );
}

function changed(): void {
  if (started) recompile();
}

/** Apply now and on every later change. Idempotent. */
export function startTheming(): void {
  if (started) return;
  started = true;
  recompile();
}

/** Stop applying. Inputs still update. */
export function stopTheming(): void {
  started = false;
  frame?.cancel();
  frame = null;
}

/**
 * The themes sink: a loaded, saved or cached `themes.json`. Parts equal to
 * what the store holds keep their objects. Only a change to the themes
 * recompiles. Device entries, which every browser publishes, do not feed
 * the compile.
 */
export function applyThemesDocument(document: ThemesDocument, issues: DocumentIssue[] = []): void {
  const state = useThemingStore.getState();
  const themes = keep(state.themes, document.themes ?? []);
  useThemingStore.setState({
    themes,
    devices: keep(state.devices, document.devices ?? {}),
    documentIssues: keep(state.documentIssues, issues),
  });
  if (themes !== state.themes) changed();
}

/** This device's choice. The settings bridge calls it with resolved settings. */
export function setThemeSelection(next: Partial<ThemeSelection>): void {
  const current = useThemingStore.getState().selection;
  const selection: ThemeSelection = {
    darkTheme: next.darkTheme ?? current.darkTheme,
    lightTheme: next.lightTheme ?? current.lightTheme,
    terminalTheme: next.terminalTheme ?? current.terminalTheme,
  };
  if (
    selection.darkTheme === current.darkTheme &&
    selection.lightTheme === current.lightTheme &&
    selection.terminalTheme === current.terminalTheme
  ) {
    return;
  }
  useThemingStore.setState({ selection });
  changed();
}

/**
 * The text and layout settings the user set. The settings bridge calls it
 * with every value it holds, so a key left out is no longer set. Only a
 * change recompiles.
 */
export function setThemeSettingOverrides(next: ThemeSettingOverrides): void {
  const current = useThemingStore.getState().settings;
  if (sameValue(current, next)) return;
  useThemingStore.setState({ settings: { ...next } });
  changed();
}

/**
 * Show a draft in place of the theme of its scheme, or null to restore the
 * saved one. Applies on the next animation frame. Restoring applies at once.
 */
export function setPreviewTheme(entry: ThemeEntry | null): void {
  if (useThemingStore.getState().preview === entry) return;
  useThemingStore.setState({ preview: entry });
  if (!started) return;
  if (entry === null) {
    recompile();
    return;
  }
  if (!frame) {
    frame = nextFrame(() => {
      frame = null;
      recompile();
    });
  }
}

/**
 * A `setPreviewTheme` for one owner, such as one open editor. Null clears
 * the preview only while it is still the entry this owner set. A preview
 * that another owner set stays, so a second editor or the palette picker
 * never loses its preview to this one.
 */
export function createPreviewOwner(): (entry: ThemeEntry | null) => void {
  let shown: ThemeEntry | null = null;
  return (entry) => {
    if (entry === null) {
      if (shown !== null && useThemingStore.getState().preview === shown) {
        setPreviewTheme(null);
      }
      shown = null;
      return;
    }
    shown = entry;
    setPreviewTheme(entry);
  };
}

export function resetThemingForTests(): void {
  stopTheming();
  useThemingStore.setState(initialState(), true);
}
