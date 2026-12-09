import { createContext } from "react";

export type Theme = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

/** The mode and the scheme on screen, without the compiled theme's revision. */
export interface ThemeModeState {
  theme: Theme;
  resolvedTheme: ResolvedTheme;
  setTheme: (theme: Theme) => void;
}

export interface ThemeState extends ThemeModeState {
  /**
   * Bumped each time compiled theme CSS changes, see `theme/themeTokens.ts`.
   * It changes for edits to either scheme. Code that needs the scheme on
   * screen only reads `ThemeModeContext` and skips those renders.
   */
  revision: number;
}

// Outside a provider, as in server rendered tests, the app looks dark.
const DEFAULT_MODE: ThemeModeState = {
  theme: "dark",
  resolvedTheme: "dark",
  setTheme: () => {},
};

export const ThemeContext = createContext<ThemeState>({ ...DEFAULT_MODE, revision: 0 });

/** The same mode values as `ThemeContext`. Its value keeps while only the revision moves. */
export const ThemeModeContext = createContext<ThemeModeState>(DEFAULT_MODE);

type ThemeSetter = (theme: Theme) => void;

let themeSetter: ThemeSetter | null = null;

/**
 * Let the theme provider hand its setter to code outside React, such as
 * keybinding commands. Returns the cleanup, which only clears its own setter.
 */
export function registerThemeSetter(setter: ThemeSetter): () => void {
  themeSetter = setter;
  return () => {
    if (themeSetter === setter) themeSetter = null;
  };
}

/** Set the theme from a command. False while no provider has registered. */
export function setThemeFromCommand(theme: Theme): boolean {
  if (!themeSetter) return false;
  themeSetter(theme);
  return true;
}
