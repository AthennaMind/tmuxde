import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThemeEntry } from "@/protocol";
import { applySettings } from "@/features/settings/settingsBridge";
import {
  explicitSettingKeys,
  resolveSettings,
  type SettingsDocument,
} from "@/features/settings/settingsSchema";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { withFont } from "@/features/theming/themeEditing";
import { formatColorReference } from "@/features/theming/palette";
import {
  applyThemesDocument,
  resetThemingForTests,
  useThemingStore,
} from "@/features/theming/themingStore";
import { BuilderScene } from "./BuilderScene";
import { builderTheme } from "./builderTheme";
import type { BuilderLayout, CompareMode, InspectedElement } from "./builderTypes";
import { SCENE_PARTS, remapToken, type ScenePartId } from "./sceneTokens";
import { COALESCE_MS, resetThemeBuilderForTests, useThemeBuilderStore } from "./themeBuilderStore";
import { unsetFont } from "./typographyDefaults";

vi.mock("@/features/connection/userDocumentsApi", () => ({
  getUserDocument: vi.fn(),
  putUserDocument: vi.fn(),
}));

/*
 * A server render reads a store's first state. These hooks read the state
 * as the test set it, so the scene renders the session it opened.
 */
vi.mock("@/features/theming/themingStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/theming/themingStore")>();
  const api = actual.useThemingStore;
  type State = ReturnType<typeof api.getState>;
  const hook = (selector: (state: State) => unknown) => selector(api.getState());
  return { ...actual, useThemingStore: Object.assign(hook, api) };
});

vi.mock("@/features/terminal/terminalStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/terminal/terminalStore")>();
  const api = actual.useTerminalStore;
  type State = ReturnType<typeof api.getState>;
  const hook = (selector: (state: State) => unknown) => selector(api.getState());
  return { ...actual, useTerminalStore: Object.assign(hook, api) };
});

vi.mock("./themeBuilderStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./themeBuilderStore")>();
  const api = actual.useThemeBuilderStore;
  type State = ReturnType<typeof api.getState>;
  const hook = (selector: (state: State) => unknown) => selector(api.getState());
  return { ...actual, useThemeBuilderStore: Object.assign(hook, api) };
});

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => void map.delete(key),
    setItem: (key: string, value: string) => void map.set(key, value),
  };
}

const ocean: ThemeEntry = {
  id: "ocean",
  name: "Ocean",
  scheme: "dark",
  palette: { bg: "#0b1320", text: "#d8e2f0", accent: "#4fa3ff" },
  colors: { "surface.base": "$bg", text: "$text", brand: "$accent/80" },
};

const store = () => useThemeBuilderStore.getState();

function inspectedPart(part: ScenePartId): InspectedElement {
  return { label: SCENE_PARTS[part].label, tokens: [...SCENE_PARTS[part].tokens] };
}

function render({
  layout = "desktop",
  compare = "off",
  inspecting = false,
  inspected = null,
}: {
  layout?: BuilderLayout;
  compare?: CompareMode;
  inspecting?: boolean;
  inspected?: InspectedElement | null;
} = {}): string {
  const state = store();
  const view = builderTheme(state.drafts, state.active, useThemingStore.getState().themes)!;
  return renderToStaticMarkup(
    createElement(BuilderScene, {
      compiled: view.compiled,
      base: view.base,
      compare,
      inspecting,
      inspected,
      onInspect: () => {},
      layout,
      className: "h-full",
    }),
  );
}

function count(markup: string, text: string): number {
  return markup.split(text).length - 1;
}

/** A property in the inline style of the first scene root. */
function rootStyle(markup: string, name: string): string | undefined {
  const style = /<div(?=[^>]*data-scene-root)[^>]*style="([^"]*)"/.exec(markup)?.[1] ?? "";
  return new RegExp(`(?:^|;)${name}:([^;]*)`).exec(style)?.[1];
}

/** The inline style of the scene's terminal. */
function terminalStyle(markup: string): string {
  return /<div(?=[^>]*data-scene-part="terminal")[^>]*style="([^"]*)"/.exec(markup)?.[1] ?? "";
}

/** Text settings as the user set them, applied as a loaded document does. */
function userSettings(document: SettingsDocument): void {
  applySettings(resolveSettings(document), explicitSettingKeys(document));
}

beforeEach(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  resetThemingForTests();
  resetThemeBuilderForTests();
});

afterEach(() => {
  resetThemeBuilderForTests();
  applySettings(resolveSettings({}), []);
  useTerminalStore.setState(useTerminalStore.getInitialState());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("compare", () => {
  it("draws one scene, labeled as the draft, when off", () => {
    store().open({ kind: "new" });
    const markup = render();
    expect(count(markup, "data-scene-root")).toBe(1);
    expect(markup).toContain('aria-label="Preview of New theme, Draft"');
    expect(markup).not.toContain("Showing");
  });

  it("puts the theme as it opened beside a draft that was never saved", () => {
    store().open({ kind: "new" });
    const markup = render({ compare: "split" });
    expect(count(markup, "data-scene-root")).toBe(2);
    expect(markup).toContain(">As opened</div>");
    expect(markup).toContain(">Draft</span>");
    expect(markup).toContain('aria-label="Preview of New theme, As opened"');
    expect(markup).toContain('aria-label="Preview of New theme, Draft"');
    // The base side comes first, as before and after.
    expect(markup.indexOf("As opened")).toBeLessThan(markup.indexOf(">Draft<"));
  });

  it("names the saved version Saved", () => {
    applyThemesDocument({ themes: [ocean] });
    store().open({ kind: "theme", themeId: "ocean" });
    const markup = render({ compare: "split" });
    expect(markup).toContain(">Saved</div>");
    expect(markup).toContain('aria-label="Preview of Ocean, Saved"');
    expect(markup).toContain('aria-label="Preview of Ocean, Draft"');
  });

  it("toggles between the draft and the saved version with one button", () => {
    applyThemesDocument({ themes: [ocean] });
    store().open({ kind: "theme", themeId: "ocean" });
    const markup = render({ compare: "toggle" });
    expect(count(markup, "data-scene-root")).toBe(1);
    expect(markup).toContain('Showing <span class="font-medium text-text">Draft</span>');
    expect(markup).toMatch(/aria-pressed="false"[^>]*>Show saved<\/button>/);
  });
});

describe("inspect", () => {
  it("shows a hint in the desktop inspector until a part is picked", () => {
    store().open({ kind: "new" });
    const markup = render({ inspecting: true });
    expect(markup).toContain('aria-label="Inspector"');
    expect(markup).toContain("Click a part of the preview");
    expect(markup).toContain('aria-label="Leave inspect mode"');
    expect(markup).toContain('role="button"');
  });

  it("lists the picked part's tokens with value, inheritance and remap", () => {
    applyThemesDocument({ themes: [ocean] });
    store().open({ kind: "theme", themeId: "ocean" });
    const markup = render({ inspecting: true, inspected: inspectedPart("buttonPrimary") });
    expect(markup).toContain('aria-label="Colors of Primary button"');
    expect(markup).toContain(">Brand</p>");
    expect(markup).toContain(">Brand contrast</p>");
    // Brand reads from the palette. Brand contrast is inherited.
    expect(markup).toContain(">$accent/80</code>");
    expect(markup).toContain(">Inherited</span>");
    expect(markup).toContain('aria-label="Palette color of Brand"');
    expect(markup).toContain('aria-label="Go to Brand in Roles"');
    expect(markup).toMatch(/data-scene-part="buttonPrimary"[^>]*data-inspect="picked"/);
  });

  it("names each palette tile in full and fits fewer tiles in a narrow column", () => {
    const palette = { ...ocean.palette, lineStrong: "#334455" };
    applyThemesDocument({ themes: [{ ...ocean, palette }] });
    store().open({ kind: "theme", themeId: "ocean" });
    const markup = render({ inspecting: true, inspected: inspectedPart("buttonPrimary") });
    // A tile cuts a long key. Its tooltip shows the whole key.
    expect(markup).toContain('aria-label="$lineStrong" title="$lineStrong"');
    // Three tiles a line in the desktop inspector, four from 18rem as in Roles rows.
    expect(markup).toContain('class="@container space-y-3"');
    expect(markup).toContain("grid grid-cols-3 gap-1.5 @2xs:grid-cols-4");
  });

  it("sends terminal colors to the Terminal panel", () => {
    store().open({ kind: "new" });
    const markup = render({ inspecting: true, inspected: inspectedPart("ansi.red") });
    expect(markup).toContain(">Red, terminal</p>");
    expect(markup).toContain('aria-label="Go to Red, terminal in Terminal"');
  });

  it("lists the parts near a tap, so a small part is easy to pick", () => {
    store().open({ kind: "new" });
    const nearby = ["Menu", "Menu separator", "Danger menu item"];
    store().inspect({ ...inspectedPart("menu"), nearby });
    expect(store().inspected?.nearby).toEqual(nearby);
    const markup = render({ inspecting: true, inspected: store().inspected });
    expect(markup).toContain('aria-label="Parts near your tap"');
    expect(markup).toMatch(/aria-pressed="true"[^>]*>Menu<\/button>/);
    expect(markup).toMatch(/aria-pressed="false"[^>]*>Menu separator<\/button>/);
    // A click or a key picks one part, with no list.
    const one = render({ inspecting: true, inspected: inspectedPart("menu") });
    expect(one).not.toContain("Parts near your tap");
  });

  it("keeps the phone scene full width and opens no column", () => {
    store().open({ kind: "new" });
    const markup = render({ layout: "phone", inspecting: true });
    expect(markup).toContain("Tap a part to see its colors.");
    expect(markup).not.toContain('aria-label="Inspector"');
  });

  it("writes a remap into the active draft as one undo step", () => {
    vi.useFakeTimers();
    store().open({ kind: "new" });
    const scheme = store().active;
    const remap = (alpha: number) =>
      store().edit(
        scheme,
        (theme) => remapToken(theme, "surface.panel", formatColorReference("accent", alpha)),
        "inspect:surface.panel",
      );
    remap(40);
    vi.advanceTimersByTime(COALESCE_MS - 100);
    remap(45);
    expect(store().drafts[scheme]?.theme.colors?.["surface.panel"]).toBe("$accent/45");
    expect(store().past).toHaveLength(1);
    store().edit(
      scheme,
      (theme) => remapToken(theme, "terminal.red", formatColorReference("red")),
      "inspect:terminal.red",
    );
    expect(store().drafts[scheme]?.theme.terminal?.red).toBe("$red");
    expect(store().past).toHaveLength(2);
  });
});

describe("text on this device", () => {
  const setCodeWeight = (weight: 300 | 800) =>
    store().edit(store().active, (theme) => withFont(theme, "code", "weight", weight));

  it("draws the draft's code weight, not the app's, while no setting wins", () => {
    store().open({ kind: "new" });
    // The app's weight sits on the document root, and the scene must not inherit it.
    useTerminalStore.setState({ codeWeight: 500 });
    expect(rootStyle(render(), "--code-weight")).toBe(String(unsetFont("code").weight));
    setCodeWeight(300);
    expect(rootStyle(render(), "--code-weight")).toBe("300");
    setCodeWeight(800);
    expect(rootStyle(render(), "--code-weight")).toBe("800");
  });

  it("draws the user's own File and diff text weight over the draft's", () => {
    userSettings({ "editor.fontWeight": 500 });
    store().open({ kind: "new" });
    setCodeWeight(800);
    expect(rootStyle(render(), "--code-weight")).toBe("500");
    // Both sides of a compare are drawn on this device.
    const split = render({ compare: "split" });
    expect(count(split, "--code-weight:500")).toBe(2);
  });

  it("draws the user's own terminal and code values over the draft's", () => {
    userSettings({
      "terminal.fontSize": 16,
      "terminal.fontWeight": 500,
      "terminal.boldWeight": 800,
      "terminal.lineHeight": 1.4,
      "terminal.letterSpacing": 0.02,
      "editor.lineHeight": 1.8,
      "editor.letterSpacing": 0.01,
      "editor.ligatures": false,
    });
    store().open({ kind: "new" });
    store().edit(store().active, (theme) => withFont(theme, "terminal", "weight", 300));
    const markup = render();
    expect(rootStyle(markup, "--ui-font-terminal-size")).toBe("16px");
    expect(rootStyle(markup, "--ui-font-terminal-weight")).toBe("500");
    expect(rootStyle(markup, "--ui-font-terminal-bold-weight")).toBe("800");
    expect(rootStyle(markup, "--ui-font-terminal-leading")).toBe("1.4");
    expect(rootStyle(markup, "--ui-font-terminal-tracking")).toBe("0.02em");
    expect(rootStyle(markup, "--ui-font-code-leading")).toBe("1.8");
    expect(rootStyle(markup, "--ui-font-code-tracking")).toBe("0.01em");
    expect(rootStyle(markup, "--ui-font-code-ligatures")).toBe("none");
  });

  it("keeps the draft's terminal values while no setting wins", () => {
    store().open({ kind: "new" });
    store().edit(store().active, (theme) => withFont(theme, "terminal", "weight", 300));
    const markup = render();
    expect(rootStyle(markup, "--ui-font-terminal-weight")).toBe("300");
    expect(rootStyle(markup, "--ui-font-terminal-size")).toBe("initial");
  });

  it("falls back to what this device's terminal draws while nothing sets a value", () => {
    store().open({ kind: "new" });
    for (const width of [1440, 900, 390]) {
      vi.stubGlobal("window", { innerWidth: width });
      const unset = unsetFont("terminal");
      const style = terminalStyle(render());
      expect(style).toContain(`font-size:var(--ui-font-terminal-size, ${unset.size}px)`);
      expect(style).toContain(`font-weight:var(--ui-font-terminal-weight, ${unset.weight})`);
      expect(style).toContain(`line-height:var(--ui-font-terminal-leading, ${unset.lineHeight})`);
      expect(style).toContain(
        `letter-spacing:var(--ui-font-terminal-tracking, ${unset.letterSpacing}em)`,
      );
      expect(render()).toContain(
        `font-weight:var(--ui-font-terminal-bold-weight, ${unset.boldWeight})`,
      );
    }
    // The terminal's own sizes at those widths: 13px between 769 and 1024px.
    vi.stubGlobal("window", { innerWidth: 900 });
    expect(terminalStyle(render())).toContain("var(--ui-font-terminal-size, 13px)");
  });
});
