import { create } from "zustand";
import type { ThemeFontWeight } from "@/protocol";
import { DEFAULT_TERMINAL_THEME } from "./terminalThemes";
import { DEFAULT_TERMINAL_FONT } from "./terminalFont";

export function getDefaultFontSize(): number {
  if (typeof window === "undefined") return 14;
  const width = window.innerWidth;
  if (width <= 480) return 14;
  if (width <= 768) return 14;
  if (width <= 1024) return 13;
  return 14;
}

/** Clamp font size to a range that produces readable terminal on the current viewport */
export function clampFontSize(size: number): number {
  if (typeof window === "undefined") return Math.max(8, Math.min(24, size));
  const width = window.innerWidth;
  // On mobile, cap font size so terminal has at least ~20 cols visible
  // Approx: cols ≈ (width - scrollbar) / (fontSize * 0.6)
  // For 20 cols: maxFont ≈ width / (20 * 0.6) ≈ width / 12
  const maxForViewport = Math.floor(width / 12);
  const max = Math.min(24, Math.max(14, maxForViewport));
  return Math.max(8, Math.min(max, size));
}

export const CODE_ZOOM_MIN = 0.7;
export const CODE_ZOOM_MAX = 2;
export const CODE_ZOOM_STEP = 0.1;

export function clampCodeZoom(zoom: number): number {
  const clamped = Math.min(CODE_ZOOM_MAX, Math.max(CODE_ZOOM_MIN, zoom));
  // Tenths, so repeated steps do not drift to 1.0999999.
  return Math.round(clamped * 10) / 10;
}

/** Weights the variable code face carries. Bold text uses 700. */
export const CODE_WEIGHTS = [400, 500, 600, 700] as const;
export type CodeWeight = (typeof CODE_WEIGHTS)[number];

/** A weight in effect. A theme can set any of 100 to 900. */
export type FontWeight = ThemeFontWeight;

/** Terminal text metrics a theme sets. No setting overrides them yet. */
export const DEFAULT_TERMINAL_METRICS = {
  boldWeight: 700,
  lineHeight: 1.15,
  letterSpacing: 0,
} as const;

interface TerminalStore {
  fontSize: number;
  fontFamily: string;
  /** Text weight in the terminal. */
  terminalWeight: FontWeight;
  /** Weight of bold terminal output. */
  terminalBoldWeight: FontWeight;
  /** Terminal line height, a multiple of the font size. */
  terminalLineHeight: number;
  /** Terminal letter spacing in em. xterm takes whole px, see `terminalLetterSpacing`. */
  terminalLetterSpacing: number;
  /** Text weight in file and diff views and the editor. */
  codeWeight: FontWeight;
  /**
   * Scale of file, diff and editor text. Separate from `fontSize`: the
   * terminal font sets the pty size, so zooming a file must not resize tmux.
   */
  codeZoom: number;
  cursorStyle: "block" | "underline" | "bar";
  cursorBlink: boolean;
  copyOnSelect: boolean;
  scrollback: number;
  /**
   * Use xterm's WebGL renderer on desktop. Faster with heavy output, but text
   * comes from a glyph atlas and looks softer than the DOM renderer's, and it
   * mis-scales cells on some HiDPI screens. See TerminalView.tsx. Off by
   * default.
   */
  gpuRendering: boolean;
  setFontSize: (size: number) => void;
  setFontFamily: (family: string) => void;
  setTerminalWeight: (weight: FontWeight) => void;
  setCodeWeight: (weight: FontWeight) => void;
  setCodeZoom: (zoom: number) => void;
  setCursorStyle: (style: "block" | "underline" | "bar") => void;
  setCursorBlink: (blink: boolean) => void;
  setCopyOnSelect: (enabled: boolean) => void;
  setScrollback: (lines: number) => void;
  setGpuRendering: (on: boolean) => void;
}

/**
 * A legacy blob. `themeName` held `terminal.theme`, which now lives in the
 * theming store selection.
 */
type LegacyTerminalState = Partial<TerminalStore> & { themeName?: string };

/**
 * Upgrade a legacy `ccremote-terminal` blob to version 3.
 *
 * The store no longer persists. `settingsMigration.ts` reads the old blob
 * once and moves it into the settings document, through this function.
 *
 * Version 1 turned GPU rendering off by default. Stored state from before
 * saved the old default `true`, which was never a choice.
 *
 * Version 2 made the tmuxde theme the default. Dracula was the old default and
 * was saved for everyone, so it moves too.
 *
 * Version 3 gave the terminal its own weight. It starts at the shared weight
 * people already chose, so nothing changes until they change it.
 */
export function migrateTerminalStore(persisted: unknown, version: number): LegacyTerminalState {
  const state = { ...(persisted as LegacyTerminalState) };
  if (version < 1) state.gpuRendering = false;
  if (version < 2 && state.themeName === "dracula") {
    state.themeName = DEFAULT_TERMINAL_THEME;
  }
  if (version < 3 && state.codeWeight !== undefined) {
    state.terminalWeight = state.codeWeight;
  }
  return state;
}

/**
 * Terminal and code text settings.
 *
 * Not persisted here. `settingsBridge.ts` applies the synced settings
 * document and this device's own values into this store, and writes changes
 * made through the actions back. The setters keep their clamping.
 *
 * Font family, size and weights hold the values in effect: the user's
 * setting when set, else the active theme's font, else the default. Bold
 * weight, line height and letter spacing come from the theme alone. The
 * terminal palette choice lives in the theming store selection.
 */
export const useTerminalStore = create<TerminalStore>()((set) => ({
  fontSize: getDefaultFontSize(),
  fontFamily: DEFAULT_TERMINAL_FONT,
  // Heavy, with room left for bold. At 700, bold output would look like
  // everything else.
  terminalWeight: 600,
  terminalBoldWeight: DEFAULT_TERMINAL_METRICS.boldWeight,
  terminalLineHeight: DEFAULT_TERMINAL_METRICS.lineHeight,
  terminalLetterSpacing: DEFAULT_TERMINAL_METRICS.letterSpacing,
  codeWeight: 600,
  codeZoom: 1,
  cursorStyle: "block",
  cursorBlink: true,
  copyOnSelect: true,
  scrollback: 5000,
  gpuRendering: false,
  setFontSize: (fontSize) => set({ fontSize: clampFontSize(fontSize) }),
  setFontFamily: (fontFamily) => set({ fontFamily }),
  setTerminalWeight: (terminalWeight) => set({ terminalWeight }),
  setCodeWeight: (codeWeight) => set({ codeWeight }),
  setCodeZoom: (codeZoom) => set({ codeZoom: clampCodeZoom(codeZoom) }),
  setCursorStyle: (cursorStyle) => set({ cursorStyle }),
  setCursorBlink: (cursorBlink) => set({ cursorBlink }),
  setCopyOnSelect: (copyOnSelect) => set({ copyOnSelect }),
  setScrollback: (scrollback) => set({ scrollback }),
  setGpuRendering: (gpuRendering) => set({ gpuRendering }),
}));
