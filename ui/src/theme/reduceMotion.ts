/**
 * The reduce motion setting as a tiny store.
 *
 * `on` puts a class on the root element. `app/globals.css` gives that class
 * the same rule the `prefers-reduced-motion` media query gets. The setting
 * only adds to the media rule and never removes it, so `off` and `system`
 * both leave motion to the device setting.
 *
 * The value is cached in localStorage, so `public/theme-init.js` sets the
 * class before first paint.
 */

export type ReduceMotion = "system" | "on" | "off";

/** Read by `public/theme-init.js`. Keep the names. */
export const REDUCE_MOTION_CACHE_KEY = "tmuxde-reduce-motion";
export const REDUCE_MOTION_CLASS = "reduce-motion";

export function isReduceMotion(value: unknown): value is ReduceMotion {
  return value === "system" || value === "on" || value === "off";
}

let current: ReduceMotion | null = null;

function readCache(): ReduceMotion {
  try {
    const value =
      typeof localStorage === "undefined" ? null : localStorage.getItem(REDUCE_MOTION_CACHE_KEY);
    return isReduceMotion(value) ? value : "system";
  } catch {
    return "system";
  }
}

export function getReduceMotion(): ReduceMotion {
  if (current === null) current = readCache();
  return current;
}

/** Apply the setting to the root element and cache it for the next page load. */
export function setReduceMotion(value: ReduceMotion): void {
  const next = isReduceMotion(value) ? value : "system";
  current = next;
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.classList.toggle(REDUCE_MOTION_CLASS, next === "on");
  }
  try {
    if (typeof localStorage === "undefined") return;
    if (next === "system") localStorage.removeItem(REDUCE_MOTION_CACHE_KEY);
    else if (localStorage.getItem(REDUCE_MOTION_CACHE_KEY) !== next) {
      localStorage.setItem(REDUCE_MOTION_CACHE_KEY, next);
    }
  } catch {
    // Blocked storage. The class still applies to this page.
  }
}

export function resetReduceMotionForTests(): void {
  current = null;
}
