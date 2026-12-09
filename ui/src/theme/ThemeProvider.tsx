// Own theme provider. It replaces next-themes and keeps the parts this app
// used: a light or dark class on the root element, color-scheme, system
// tracking, tab sync and no transitions on change.
//
// The theme is the `appearance.theme` setting, held in
// theme/themeSetting.ts. It is device scope: each browser keeps its own,
// and the value in the settings document is the default for a browser
// without one. The localStorage key "theme" stays as its cache: index.html
// applies it before first paint, and other tabs see changes to it through
// the storage event.
//
// The scheme class also picks the compiled theme block from
// theme/themeTokens.ts, so one class swap changes the whole variable set.
// The `theme-color` meta follows in the same step. ThemeContext also
// exposes the compiled theme's revision. ThemeModeContext holds the same
// mode values without it, for readers that only need the scheme.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  ThemeContext,
  ThemeModeContext,
  registerThemeSetter,
  type ResolvedTheme,
  type Theme,
} from "./themeContext";
import {
  THEME_CACHE_KEY,
  getThemeSetting,
  isTheme,
  setThemeSetting,
  subscribeThemeSetting,
} from "./themeSetting";
import {
  getThemeRevision,
  subscribeThemeTokens,
  syncThemeColor,
  withoutTransitions,
} from "./themeTokens";

const DARK_QUERY = "(prefers-color-scheme: dark)";

let darkQuery: MediaQueryList | null | undefined;

function systemQuery(): MediaQueryList | null {
  if (darkQuery === undefined) {
    darkQuery =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia(DARK_QUERY)
        : null;
  }
  return darkQuery;
}

function subscribeSystem(onChange: () => void) {
  const query = systemQuery();
  query?.addEventListener("change", onChange);
  return () => query?.removeEventListener("change", onChange);
}

function systemTheme(): ResolvedTheme {
  return systemQuery()?.matches === false ? "light" : "dark";
}

function serverTheme(): ResolvedTheme {
  return "dark";
}

function serverRevision(): number {
  return 0;
}

function applyTheme(resolved: ResolvedTheme) {
  const root = document.documentElement;
  const other = resolved === "dark" ? "light" : "dark";
  if (
    root.classList.contains(resolved) &&
    !root.classList.contains(other) &&
    root.style.colorScheme === resolved
  ) {
    syncThemeColor(resolved);
    return;
  }
  // The class picks the variable set, so colors and the status bar change
  // together, with transitions off.
  withoutTransitions(() => {
    root.classList.remove(other);
    root.classList.add(resolved);
    root.style.colorScheme = resolved;
    syncThemeColor(resolved);
  });
}

export function ThemeProvider({
  children,
  defaultTheme = "dark",
}: {
  children: ReactNode;
  defaultTheme?: Theme;
}) {
  const theme = useSyncExternalStore(subscribeThemeSetting, getThemeSetting, () => defaultTheme);
  const system = useSyncExternalStore(subscribeSystem, systemTheme, serverTheme);
  const revision = useSyncExternalStore(subscribeThemeTokens, getThemeRevision, serverRevision);
  const resolvedTheme = theme === "system" ? system : theme;

  const setTheme = useCallback((next: Theme) => setThemeSetting(next), []);

  // Theme commands run outside React and reach the setting through this.
  useEffect(() => registerThemeSetter(setTheme), [setTheme]);

  // Cache for the pre paint script and for other tabs.
  useEffect(() => {
    try {
      if (localStorage.getItem(THEME_CACHE_KEY) !== theme) {
        localStorage.setItem(THEME_CACHE_KEY, theme);
      }
    } catch {
      // Storage can be blocked. The theme still applies to this tab.
    }
  }, [theme]);

  // Another tab of this browser changed the theme. A removed key means the
  // default. That tab already stored the change in this browser's device
  // settings, so it lands here as a sync, not a new choice.
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== THEME_CACHE_KEY) return;
      setThemeSetting(isTheme(event.newValue) ? event.newValue : defaultTheme, "sync");
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [defaultTheme]);

  useLayoutEffect(() => applyTheme(resolvedTheme), [resolvedTheme]);

  const mode = useMemo(
    () => ({ theme, resolvedTheme, setTheme }),
    [theme, resolvedTheme, setTheme],
  );
  const value = useMemo(() => ({ ...mode, revision }), [mode, revision]);
  return (
    <ThemeModeContext.Provider value={mode}>
      <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
    </ThemeModeContext.Provider>
  );
}
