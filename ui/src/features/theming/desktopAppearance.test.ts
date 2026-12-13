import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestStorage } from "@/theme/testDocument";
import { resetThemeSettingForTests, setThemeSetting } from "@/theme/themeSetting";
import {
  DEFAULT_THEME_META,
  applyCompiledTheme,
  resetThemeTokensForTests,
} from "@/theme/themeTokens";
import {
  DESKTOP_APPEARANCE_INTERVAL_MS,
  currentDesktopAppearance,
  startDesktopAppearance,
} from "./desktopAppearance";

const DESKTOP_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) TmuxDE-Desktop/0.0.16 Download/sealed";
const BROWSER_AGENT = "Mozilla/5.0 (Macintosh) Safari/605.1.15";

/** A `(prefers-color-scheme: dark)` query whose answer a test can flip. */
function createQuery(dark: boolean) {
  const listeners = new Set<() => void>();
  const query = {
    matches: dark,
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
    set(next: boolean) {
      query.matches = next;
      for (const listener of listeners) listener();
    },
    listeners,
  };
  return query;
}

let postMessage: ReturnType<typeof vi.fn>;
let query: ReturnType<typeof createQuery>;
let stop: (() => void) | null = null;

function stubPage(agent: string) {
  vi.stubGlobal("navigator", { userAgent: agent });
  vi.stubGlobal("window", {
    webkit: { messageHandlers: { external: { postMessage } } },
    matchMedia: () => query,
  });
}

function sent(): unknown[] {
  return postMessage.mock.calls.map(([text]) => JSON.parse(String(text).slice("tmuxde:".length)));
}

function appearance(mode: string, scheme: string, background: string) {
  return { type: "appearance", mode, scheme, background };
}

function applyMeta(dark: string, light: string) {
  applyCompiledTheme({ css: "", meta: { dark, light } });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("localStorage", createTestStorage());
  postMessage = vi.fn();
  query = createQuery(true);
});

afterEach(() => {
  stop?.();
  stop = null;
  resetThemeTokensForTests();
  resetThemeSettingForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("currentDesktopAppearance", () => {
  it("reports the mode, its scheme and the base of that scheme", () => {
    stubPage(DESKTOP_AGENT);
    expect(currentDesktopAppearance(null)).toEqual({
      mode: "dark",
      scheme: "dark",
      background: DEFAULT_THEME_META.dark,
    });
    setThemeSetting("light");
    expect(currentDesktopAppearance(null)).toEqual({
      mode: "light",
      scheme: "light",
      background: DEFAULT_THEME_META.light,
    });
  });

  it("follows the system query in system mode and reads no answer as dark", () => {
    stubPage(DESKTOP_AGENT);
    setThemeSetting("system");
    applyMeta("#0b1220", "#fdf6e3");
    expect(currentDesktopAppearance(createQuery(false) as unknown as MediaQueryList)).toEqual({
      mode: "system",
      scheme: "light",
      background: "#fdf6e3",
    });
    expect(currentDesktopAppearance(null)?.scheme).toBe("dark");
  });
});

describe("startDesktopAppearance", () => {
  it("sends nothing in a browser", () => {
    stubPage(BROWSER_AGENT);
    stop = startDesktopAppearance();
    setThemeSetting("light");
    applyMeta("#0b1220", "#fdf6e3");
    vi.advanceTimersByTime(1000);
    expect(postMessage).not.toHaveBeenCalled();
    expect(query.listeners.size).toBe(0);
  });

  it("sends at start and after a mode or theme change, and skips repeats", () => {
    stubPage(DESKTOP_AGENT);
    stop = startDesktopAppearance();
    expect(startDesktopAppearance()).toBe(stop);
    expect(sent()).toEqual([appearance("dark", "dark", DEFAULT_THEME_META.dark)]);

    // A change to the other scheme leaves the message as it was.
    applyMeta(DEFAULT_THEME_META.dark, "#fdf6e3");
    vi.advanceTimersByTime(1000);
    expect(sent()).toHaveLength(1);

    setThemeSetting("light");
    expect(sent()).toHaveLength(2);
    expect(sent()[1]).toEqual(appearance("light", "light", "#fdf6e3"));

    vi.advanceTimersByTime(DESKTOP_APPEARANCE_INTERVAL_MS);
    applyMeta(DEFAULT_THEME_META.dark, "#fafafa");
    expect(sent()[2]).toEqual(appearance("light", "light", "#fafafa"));
  });

  it("follows the system scheme in system mode", () => {
    stubPage(DESKTOP_AGENT);
    setThemeSetting("system");
    applyMeta("#0b1220", "#fdf6e3");
    stop = startDesktopAppearance();
    expect(sent()).toEqual([appearance("system", "dark", "#0b1220")]);
    vi.advanceTimersByTime(DESKTOP_APPEARANCE_INTERVAL_MS);
    query.set(false);
    expect(sent()[1]).toEqual(appearance("system", "light", "#fdf6e3"));
  });

  it("throttles a drag to one send per interval with a trailing send", () => {
    stubPage(DESKTOP_AGENT);
    stop = startDesktopAppearance();
    postMessage.mockClear();

    // About 60 steps a second for one second.
    for (let step = 1; step <= 60; step += 1) {
      vi.advanceTimersByTime(16);
      applyMeta(`#0b12${step.toString(16).padStart(2, "0")}`, DEFAULT_THEME_META.light);
    }
    vi.advanceTimersByTime(DESKTOP_APPEARANCE_INTERVAL_MS);
    const messages = sent() as { background: string }[];
    expect(messages.length).toBeGreaterThanOrEqual(4);
    expect(messages.length).toBeLessThanOrEqual(6);
    expect(messages.at(-1)?.background).toBe("#0b123c");
  });

  it("skips a trailing send that returns to the last message", () => {
    stubPage(DESKTOP_AGENT);
    stop = startDesktopAppearance();
    applyMeta("#0b1220", DEFAULT_THEME_META.light);
    applyMeta(DEFAULT_THEME_META.dark, DEFAULT_THEME_META.light);
    vi.advanceTimersByTime(1000);
    expect(sent()).toEqual([appearance("dark", "dark", DEFAULT_THEME_META.dark)]);
  });

  it("stops sending after stop", () => {
    stubPage(DESKTOP_AGENT);
    stop = startDesktopAppearance();
    applyMeta("#0b1220", DEFAULT_THEME_META.light);
    stop();
    stop = null;
    vi.advanceTimersByTime(1000);
    setThemeSetting("light");
    query.set(false);
    expect(sent()).toHaveLength(1);
    expect(query.listeners.size).toBe(0);
  });
});
