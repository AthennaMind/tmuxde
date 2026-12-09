import { parseColor, toHex } from "@/shared/color";
import { isDesktopShell, setDesktopAppearance, type DesktopAppearance } from "@/shared/desktop";
import { getThemeSetting, subscribeThemeSetting } from "@/theme/themeSetting";
import { getCompiledThemeCss, subscribeThemeTokens } from "@/theme/themeTokens";

/**
 * Tell the desktop app the theme on screen.
 *
 * The app paints its window background and sets the macOS appearance from
 * this, and its start page matches it on the next launch. Each applied
 * theme, mode change and system scheme change sends the mode, the scheme
 * and `surface.base` of that scheme. A message equal to the last one is
 * skipped. Sends keep at least `DESKTOP_APPEARANCE_INTERVAL_MS` apart with a
 * trailing send, so a color picker drag sends about five a second and the
 * last color always arrives.
 *
 * Browsers outside the app send nothing. Older apps drop the message, and
 * apps on older servers never get it, so both keep their default look.
 */

/** Least time between two messages. */
export const DESKTOP_APPEARANCE_INTERVAL_MS = 200;

const DARK_QUERY = "(prefers-color-scheme: dark)";

function systemQuery(): MediaQueryList | null {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(DARK_QUERY)
    : null;
}

/**
 * The appearance on screen now. The scheme follows the same rule as
 * `ThemeProvider`: system mode reads the query, and no answer reads as
 * dark. Null when the background does not parse, which the theme store
 * never allows.
 */
export function currentDesktopAppearance(
  query: MediaQueryList | null = systemQuery(),
): DesktopAppearance | null {
  const mode = getThemeSetting();
  const scheme = mode === "system" ? (query?.matches === false ? "light" : "dark") : mode;
  const color = parseColor(getCompiledThemeCss().meta[scheme]);
  if (!color) return null;
  return { mode, scheme, background: toHex({ ...color, alpha: 1 }) };
}

let stop: (() => void) | null = null;

/**
 * Send the appearance now and after every change, in the desktop app only.
 * Idempotent. Returns the stop function.
 */
export function startDesktopAppearance(): () => void {
  if (stop) return stop;
  if (!isDesktopShell()) return () => {};
  const query = systemQuery();
  let sent = "";
  let sentAt = Number.NEGATIVE_INFINITY;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const send = () => {
    timer = null;
    const next = currentDesktopAppearance(query);
    if (!next) return;
    const key = `${next.mode} ${next.scheme} ${next.background}`;
    if (key === sent || !setDesktopAppearance(next)) return;
    sent = key;
    sentAt = Date.now();
  };
  const schedule = () => {
    if (timer !== null) return;
    const wait = sentAt + DESKTOP_APPEARANCE_INTERVAL_MS - Date.now();
    if (wait <= 0) send();
    else timer = setTimeout(send, wait);
  };

  const unsubscribeTokens = subscribeThemeTokens(schedule);
  const unsubscribeMode = subscribeThemeSetting(schedule);
  query?.addEventListener("change", schedule);
  send();

  const done = () => {
    unsubscribeTokens();
    unsubscribeMode();
    query?.removeEventListener("change", schedule);
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (stop === done) stop = null;
  };
  stop = done;
  return done;
}
