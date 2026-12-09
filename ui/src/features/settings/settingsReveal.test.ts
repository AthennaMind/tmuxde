import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  KEYBOARD_SHORTCUTS_SECTION,
  REVEALED_ATTRIBUTE,
  REVEALED_MS,
  REVEAL_ROW_KEYS,
  THEMING_SECTION,
  revealSetting,
  revealSettingsSection,
  settingSearchEntries,
  settingsSectionTab,
} from "./settingsReveal";
import { SETTINGS, SETTINGS_KEYS } from "./settingsSchema";
import { resetSettingsViewForTests, useSettingsViewStore } from "./settingsViewStore";

/** Frames run by hand, so a test steps through them. */
let frames: (() => void)[] = [];
let now = 0;

function runFrames(count: number): void {
  for (let step = 0; step < count; step += 1) {
    const due = frames;
    frames = [];
    now += 16;
    for (const frame of due) frame();
  }
}

/** A box with a computed overflow and a top edge, for scrollWithin. */
function box(overflowY: string, top: number, parentElement: unknown = null) {
  return {
    overflowY,
    scrollMarginTop: "0px",
    scrollTop: 0,
    clientHeight: 600,
    parentElement,
    scrollIntoView: vi.fn(),
    scrollTo: vi.fn(),
    getBoundingClientRect: () => ({ top }),
  };
}

/**
 * The phone's layout: a host that clips, the page that scrolls, then the
 * section with the scroll margin a row has.
 */
let host = box("hidden", 0);
let page = box("auto", 0, host);

function section(visible = true) {
  const attributes = new Set<string>();
  return {
    ...box("visible", 900, page),
    scrollMarginTop: "24px",
    offsetHeight: 40,
    getClientRects: () => (visible ? [{}] : []),
    focus: vi.fn(),
    attributes,
    setAttribute: (name: string) => void attributes.add(name),
    removeAttribute: (name: string) => void attributes.delete(name),
  };
}

let found: ReturnType<typeof section>[] = [];

beforeEach(() => {
  frames = [];
  now = 0;
  found = [];
  host = box("hidden", 0);
  page = box("auto", 0, host);
  vi.stubGlobal("localStorage", undefined);
  vi.stubGlobal("getComputedStyle", (element: ReturnType<typeof box>) => element);
  vi.stubGlobal("requestAnimationFrame", (frame: () => void) => frames.push(frame));
  vi.stubGlobal("performance", { now: () => now });
  vi.stubGlobal("document", { querySelectorAll: () => found });
  // A reveal's mark clears on a timer.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  resetSettingsViewForTests();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  resetSettingsViewForTests();
});

describe("revealSettingsSection", () => {
  it("switches to the section's tab and waits for the section to load", () => {
    useSettingsViewStore.setState({ tab: "theming" });
    revealSettingsSection(KEYBOARD_SHORTCUTS_SECTION);
    expect(useSettingsViewStore.getState().tab).toBe("general");
    runFrames(10);
    // A hidden copy, such as the phone's page behind another view, is skipped.
    const hidden = section(false);
    const shown = section();
    found = [hidden, shown];
    runFrames(1);
    // The page scrolls the section to its top, less its scroll margin.
    expect(page.scrollTo).toHaveBeenCalledWith({ top: 876, behavior: "auto" });
    expect(shown.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(hidden.focus).not.toHaveBeenCalled();
    expect(frames).toEqual([]);
  });

  it("scrolls only the page, never the phone's host that clips", () => {
    revealSettingsSection(KEYBOARD_SHORTCUTS_SECTION);
    const target = section();
    found = [target];
    runFrames(2);
    expect(page.scrollTo).toHaveBeenCalledTimes(1);
    expect(host.scrollTo).not.toHaveBeenCalled();
    expect(host.scrollIntoView).not.toHaveBeenCalled();
    expect(target.scrollIntoView).not.toHaveBeenCalled();
  });

  it("leaves the phone's builder view, which covers the page", () => {
    useSettingsViewStore.setState({ builder: true });
    revealSettingsSection(THEMING_SECTION);
    expect(useSettingsViewStore.getState()).toMatchObject({ tab: "theming", builder: false });
  });

  it("gives up after a few seconds", () => {
    revealSettingsSection(KEYBOARD_SHORTCUTS_SECTION);
    runFrames(400);
    expect(frames).toEqual([]);
    const late = section();
    found = [late];
    runFrames(1);
    expect(late.focus).not.toHaveBeenCalled();
  });

  it("marks the target for a moment, so a tap shows where it landed", () => {
    revealSetting("editor.tabSize");
    const first = section();
    found = [first];
    runFrames(2);
    expect(first.attributes.has(REVEALED_ATTRIBUTE)).toBe(true);
    vi.advanceTimersByTime(REVEALED_MS - 1);
    expect(first.attributes.has(REVEALED_ATTRIBUTE)).toBe(true);
    // A newer reveal takes the mark at once.
    revealSetting("editor.minimap");
    const second = section();
    found = [second];
    runFrames(2);
    expect(first.attributes.has(REVEALED_ATTRIBUTE)).toBe(false);
    expect(second.attributes.has(REVEALED_ATTRIBUTE)).toBe(true);
    vi.advanceTimersByTime(REVEALED_MS);
    expect(second.attributes.has(REVEALED_ATTRIBUTE)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("lets a newer reveal replace one still waiting", () => {
    revealSettingsSection(KEYBOARD_SHORTCUTS_SECTION);
    runFrames(3);
    revealSettingsSection(KEYBOARD_SHORTCUTS_SECTION);
    const target = section();
    found = [target];
    runFrames(3);
    expect(target.focus).toHaveBeenCalledTimes(1);
  });
});

/** Keys the customization work added, each with a row. */
const NEW_ROWS = [
  "editor.fontFamily",
  "editor.lineHeight",
  "editor.letterSpacing",
  "editor.ligatures",
  "editor.fontWeight",
  "editor.minimap",
  "editor.lineNumbers",
  "editor.renderWhitespace",
  "editor.cursorStyle",
  "editor.cursorBlinking",
  "editor.smoothScrolling",
  "editor.bracketPairColors",
  "editor.indentGuides",
  "editor.stickyScroll",
  "editor.tabSize",
  "terminal.fontWeight",
  "terminal.boldWeight",
  "terminal.lineHeight",
  "terminal.letterSpacing",
  "terminal.minimumContrastRatio",
  "terminal.cursorInactiveStyle",
  "terminal.boldIsBright",
  "appearance.fontFamily",
  "appearance.uiScale",
  "appearance.density",
];

describe("setting rows", () => {
  it("list a reveal and search entry for every new row", () => {
    const keys = settingSearchEntries().map((entry) => entry.key);
    for (const key of NEW_ROWS) expect(keys, key).toContain(key);
    expect(new Set(REVEAL_ROW_KEYS).size).toBe(REVEAL_ROW_KEYS.length);
    for (const key of REVEAL_ROW_KEYS) expect(SETTINGS_KEYS).toContain(key);
  });

  it("put each row on the tab of its section", () => {
    const tabs = Object.fromEntries(settingSearchEntries().map((entry) => [entry.key, entry.tab]));
    expect(tabs["editor.minimap"]).toBe("general");
    expect(tabs["terminal.boldIsBright"]).toBe("general");
    expect(tabs["terminal.boldWeight"]).toBe("theming");
    expect(tabs["editor.fontFamily"]).toBe("theming");
    expect(tabs["appearance.uiScale"]).toBe("theming");
    for (const key of REVEAL_ROW_KEYS) expect(settingsSectionTab(key), key).toBe(tabs[key]);
    expect(settingsSectionTab(THEMING_SECTION)).toBe("theming");
    expect(settingsSectionTab("editor.unknown")).toBeUndefined();
  });

  it("search by the row's own name and description", () => {
    for (const entry of settingSearchEntries()) {
      expect(entry.label).toBe(SETTINGS[entry.key].label);
      expect(entry.description).toBe(SETTINGS[entry.key].description);
      expect(entry.section).toBe(SETTINGS[entry.key].section);
    }
  });

  it("reveal a row by its key, on its tab", () => {
    useSettingsViewStore.setState({ tab: "theming" });
    const asked: string[] = [];
    vi.stubGlobal("document", {
      querySelectorAll: (selector: string) => {
        asked.push(selector);
        return found;
      },
    });
    revealSetting("editor.tabSize");
    expect(useSettingsViewStore.getState().tab).toBe("general");
    const row = section();
    found = [row];
    runFrames(2);
    expect(asked[0]).toBe('[data-settings-section="editor.tabSize"]');
    expect(row.focus).toHaveBeenCalledWith({ preventScroll: true });
  });
});
