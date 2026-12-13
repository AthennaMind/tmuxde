import { useThemeMode } from "@/theme/useTheme";
import { useThemingStore } from "@/features/theming/themingStore";
import type { TerminalTheme } from "./terminalThemes";

/**
 * The palette xterm draws with in the scheme on screen.
 *
 * The theming store resolves `terminal.theme`: `tmuxde` is the app theme's
 * own palette, compiled from its `terminal` block or its tokens. Other
 * values are a named palette or a theme id. The object stays the same until
 * a color changes, so it works as an effect dependency.
 */
export function useTerminalPalette(): TerminalTheme {
  const { resolvedTheme } = useThemeMode();
  return useThemingStore((state) => state.terminal[resolvedTheme]);
}
