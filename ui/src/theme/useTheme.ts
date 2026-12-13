// Light, dark or system, from the nearest ThemeProvider.
import { useContext } from "react";
import {
  ThemeContext,
  ThemeModeContext,
  type ThemeModeState,
  type ThemeState,
} from "./themeContext";

/** Mode, scheme and the compiled theme's revision. Renders on every compile. */
export function useTheme(): ThemeState {
  return useContext(ThemeContext);
}

/**
 * Mode and scheme only. Renders when they change, not on every compile, so
 * code that reads compiled values from a store uses this.
 */
export function useThemeMode(): ThemeModeState {
  return useContext(ThemeModeContext);
}
