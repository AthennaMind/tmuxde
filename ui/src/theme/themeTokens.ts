import type { ResolvedTheme } from "./themeContext";

/**
 * The compiled theme as a tiny external store.
 *
 * The theming feature compiles the chosen themes into CSS text with a
 * `:root.dark` and a `:root.light` block, and hands it here. This module
 * owns `<style id="tmuxde-theme">`, keeps the phone status bar color in the
 * `theme-color` meta, and caches both in localStorage for the pre paint
 * script `public/theme-init.js`. Each change bumps a revision. Consumers
 * that need hex values or a rebuild, such as xterm and Monaco, subscribe.
 *
 * The scheme class on the root picks the block, so a scheme switch needs no
 * new CSS. `ThemeProvider` swaps the class and the meta in one step.
 */

/** Hex of `surface.base` per scheme, for the `theme-color` meta. */
export interface ThemeMeta {
  dark: string;
  light: string;
}

export interface CompiledThemeCss {
  /** CSS text with `:root.dark` and `:root.light` blocks. Empty for the tmuxde themes. */
  css: string;
  meta: ThemeMeta;
}

/** Read by `public/theme-init.js`. Keep the names. */
export const THEME_STYLE_ID = "tmuxde-theme";
export const THEME_CSS_CACHE_KEY = "tmuxde-theme-css";
/** Version of the cached payload `{ v, css, meta }`. */
export const THEME_CSS_CACHE_VERSION = 1;

/** Today's status bar colors. Kept for the tmuxde themes so the default look stays exact. */
export const DEFAULT_THEME_META: ThemeMeta = { dark: "#0a0b0a", light: "#fcfdfb" };

/** Longest CSS text accepted. Real themes stay far below. */
const MAX_CSS_LENGTH = 65536;

const HEX = /^#[0-9a-f]{6}$/;

/**
 * CSS the engine never writes. The text is our own output, so this is a
 * second line of defense: a cached or handed in text with any of these is
 * dropped whole.
 */
const UNSAFE_CSS = /url\(|@import|image-set\(|expression\(|javascript:|[<>\\]/i;

export function isSafeThemeCss(css: string): boolean {
  return css.length <= MAX_CSS_LENGTH && !UNSAFE_CSS.test(css);
}

function safeMeta(meta: Partial<ThemeMeta> | null | undefined): ThemeMeta {
  return {
    dark:
      typeof meta?.dark === "string" && HEX.test(meta.dark) ? meta.dark : DEFAULT_THEME_META.dark,
    light:
      typeof meta?.light === "string" && HEX.test(meta.light)
        ? meta.light
        : DEFAULT_THEME_META.light,
  };
}

let current: CompiledThemeCss | null = null;
let revision = 0;
let cached: string | null | undefined;
const listeners = new Set<() => void>();

function hasDocument(): boolean {
  return typeof document !== "undefined" && !!document.documentElement;
}

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function readCachedPayload(): CompiledThemeCss | null {
  try {
    const text = storage()?.getItem(THEME_CSS_CACHE_KEY);
    if (!text) return null;
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object") return null;
    const payload = value as { v?: unknown; css?: unknown; meta?: unknown };
    if (payload.v !== THEME_CSS_CACHE_VERSION || typeof payload.css !== "string") return null;
    if (!isSafeThemeCss(payload.css)) return null;
    return { css: payload.css, meta: safeMeta(payload.meta as Partial<ThemeMeta>) };
  } catch {
    return null;
  }
}

/** What the page shows now: the style element the pre paint script inserted, or nothing. */
function initial(): CompiledThemeCss {
  if (current) return current;
  const style = hasDocument() ? document.getElementById(THEME_STYLE_ID) : null;
  const payload = readCachedPayload();
  current = {
    css: style?.textContent ?? "",
    meta: payload ? payload.meta : DEFAULT_THEME_META,
  };
  return current;
}

function writeCache(next: CompiledThemeCss): void {
  const store = storage();
  if (!store) return;
  const empty =
    next.css === "" &&
    next.meta.dark === DEFAULT_THEME_META.dark &&
    next.meta.light === DEFAULT_THEME_META.light;
  const text = empty
    ? null
    : JSON.stringify({ v: THEME_CSS_CACHE_VERSION, css: next.css, meta: next.meta });
  if (cached === undefined) {
    try {
      cached = store.getItem(THEME_CSS_CACHE_KEY);
    } catch {
      cached = null;
    }
  }
  if (cached === text) return;
  try {
    if (text === null) store.removeItem(THEME_CSS_CACHE_KEY);
    else store.setItem(THEME_CSS_CACHE_KEY, text);
    cached = text;
  } catch {
    // Full or blocked storage. The theme still applies to this page.
  }
}

/**
 * Run `change` with transitions off while the new colors are computed and
 * for the next frame. Otherwise every themed element fades on its own
 * schedule.
 */
export function withoutTransitions(change: () => void): void {
  if (!hasDocument() || !document.head) {
    change();
    return;
  }
  const style = document.createElement("style");
  style.textContent = "*,*::before,*::after{transition:none!important}";
  document.head.appendChild(style);
  change();
  if (document.body && typeof window !== "undefined") {
    void window.getComputedStyle(document.body).transition;
  }
  const remove = () => style.remove();
  if (typeof requestAnimationFrame === "function") {
    const frame = requestAnimationFrame;
    frame(() => frame(remove));
  } else {
    setTimeout(remove, 0);
  }
}

function rootScheme(): ResolvedTheme {
  return document.documentElement.classList.contains("light") ? "light" : "dark";
}

/** Point the `theme-color` meta at the status bar color of `scheme`. */
export function syncThemeColor(scheme: ResolvedTheme): void {
  if (!hasDocument()) return;
  const color = initial().meta[scheme];
  let tag = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!tag) {
    if (!document.head) return;
    tag = document.createElement("meta");
    tag.name = "theme-color";
    document.head.appendChild(tag);
  }
  if (tag.getAttribute("content") !== color) tag.setAttribute("content", color);
}

function writeStyle(css: string): void {
  let style = document.getElementById(THEME_STYLE_ID);
  if (!css) {
    style?.remove();
    return;
  }
  if (!style) {
    if (!document.head) return;
    style = document.createElement("style");
    style.id = THEME_STYLE_ID;
    document.head.appendChild(style);
  }
  style.textContent = css;
}

/**
 * Apply compiled theme CSS and status bar colors. Text the engine would
 * never write is dropped. With `cache` false the pre paint cache keeps the
 * saved theme, as for a preview. Does nothing when nothing changed.
 */
export function applyCompiledTheme(
  next: CompiledThemeCss,
  options: { cache?: boolean } = {},
): void {
  const css = typeof next.css === "string" && isSafeThemeCss(next.css) ? next.css : "";
  const payload: CompiledThemeCss = { css, meta: safeMeta(next.meta) };
  if (options.cache !== false) writeCache(payload);
  const before = initial();
  if (
    before.css === payload.css &&
    before.meta.dark === payload.meta.dark &&
    before.meta.light === payload.meta.light
  ) {
    return;
  }
  current = payload;
  if (hasDocument()) {
    if (before.css !== payload.css) withoutTransitions(() => writeStyle(payload.css));
    syncThemeColor(rootScheme());
  }
  revision += 1;
  for (const listener of listeners) listener();
}

/** The CSS and status bar colors applied now. */
export function getCompiledThemeCss(): CompiledThemeCss {
  return initial();
}

/** Bumped by every apply that changed something. Starts at 0. */
export function getThemeRevision(): number {
  return revision;
}

export function subscribeThemeTokens(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetThemeTokensForTests(): void {
  current = null;
  revision = 0;
  cached = undefined;
  listeners.clear();
}
