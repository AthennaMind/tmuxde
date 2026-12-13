import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  REVEALED_ATTRIBUTE,
  REVEAL_ROW_KEYS,
  settingSearchEntries,
} from "@/features/settings/settingsReveal";
import { SETTINGS } from "@/features/settings/settingsSchema";
import {
  resetSettingsViewForTests,
  useSettingsViewStore,
} from "@/features/settings/settingsViewStore";
import { matchPalette } from "./paletteMatch";
import { SETTINGS_KEYWORDS, THEMING_SETTINGS_KEYWORDS, settingItems } from "./settingItems";

const ran = vi.hoisted(() => [] as string[]);
vi.mock("@/features/keybindings/commands", () => ({
  runCommand: (id: string) => ran.push(id),
}));

/** Frames run by hand, so a test steps through them. */
let frames: (() => void)[] = [];

function runFrames(count: number): void {
  for (let step = 0; step < count; step += 1) {
    const due = frames;
    frames = [];
    for (const frame of due) frame();
  }
}

beforeEach(() => {
  ran.length = 0;
  frames = [];
  vi.stubGlobal("localStorage", undefined);
  vi.stubGlobal("requestAnimationFrame", (frame: () => void) => frames.push(frame));
  vi.stubGlobal("performance", { now: () => 0 });
  resetSettingsViewForTests();
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetSettingsViewForTests();
});

/** The best item for a query, as the palette ranks a group. */
function best(query: string) {
  const scored = settingItems(() => {}).flatMap((item) => {
    const match = matchPalette(query, item.label, item.keywords);
    return match ? [{ item, score: match.score }] : [];
  });
  scored.sort((a, b) => b.score - a.score);
  return scored[0]?.item;
}

describe("settingItems", () => {
  it("lists every row a reveal can land on, by its own name and section", () => {
    const items = settingItems(() => {});
    expect(items.map((item) => item.id)).toEqual(REVEAL_ROW_KEYS.map((key) => `setting:${key}`));
    for (const [index, entry] of settingSearchEntries().entries()) {
      expect(items[index]).toMatchObject({ label: entry.label, detail: entry.section });
    }
  });

  it("finds a row by its name, its description or its key", () => {
    expect(best("minimap")?.id).toBe("setting:editor.minimap");
    expect(best("cursor when unfocused")?.id).toBe("setting:terminal.cursorInactiveStyle");
    expect(best("editor.tabSize")?.id).toBe("setting:editor.tabSize");
    const description = SETTINGS["terminal.boldIsBright"].description.split(/\s+/);
    expect(description.length).toBeGreaterThan(2);
    const item = settingItems(() => {}).find(
      (entry) => entry.id === "setting:terminal.boldIsBright",
    );
    expect(
      matchPalette(description.slice(0, 3).join(" "), item!.label, item!.keywords),
    ).not.toBeNull();
  });

  it("does not match letters spread over a description", () => {
    const matching = (query: string) =>
      settingItems(() => {})
        .filter((item) => matchPalette(query, item.label, item.keywords))
        .map((item) => item.id);
    expect(matching("open settings")).toEqual([]);
    expect(matching("minimap")).toEqual(["setting:editor.minimap"]);
    expect(matching("bracket pair")).toEqual(["setting:editor.bracketPairColors"]);
    expect(matching("contrast")).toEqual(["setting:terminal.minimumContrastRatio"]);
  });

  it("lets a query with open find the Settings and Theming settings commands", () => {
    const settings = (query: string) => matchPalette(query, "Settings", SETTINGS_KEYWORDS);
    const theming = (query: string) =>
      matchPalette(query, "Theming settings", THEMING_SETTINGS_KEYWORDS);
    expect(settings("open settings")).not.toBeNull();
    expect(theming("open theming settings")).not.toBeNull();
    // Plain Settings ranks first for "open settings", and only Theming
    // settings answers "open theming settings".
    expect(settings("open settings")!.score).toBeGreaterThan(theming("open settings")!.score);
    expect(settings("open theming settings")).toBeNull();
  });

  it("opens Settings on the row's tab, reveals the row and leaves focus to it", () => {
    useSettingsViewStore.setState({ tab: "theming", builder: true });
    const row = {
      parentElement: null,
      getClientRects: () => [{}],
      getBoundingClientRect: () => ({ top: 0 }),
      focus: vi.fn(),
      setAttribute: vi.fn(),
      removeAttribute: vi.fn(),
    };
    const asked: string[] = [];
    vi.stubGlobal("document", {
      querySelectorAll: (selector: string) => {
        asked.push(selector);
        return [row];
      },
    });
    const finish = vi.fn();
    const item = settingItems(finish).find((entry) => entry.id === "setting:editor.minimap");
    item!.run();
    expect(ran).toEqual(["settings.open"]);
    expect(useSettingsViewStore.getState()).toMatchObject({ tab: "general", builder: false });
    expect(finish).toHaveBeenCalledWith("page");
    runFrames(2);
    expect(asked).toEqual(['[data-settings-section="editor.minimap"]']);
    expect(row.focus).toHaveBeenCalledWith({ preventScroll: true });
    // A tap shows no focus ring, so the row is marked for a moment too.
    expect(row.setAttribute).toHaveBeenCalledWith(REVEALED_ATTRIBUTE, "");
  });
});
