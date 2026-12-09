import { createElement } from "react";
import { prerender } from "react-dom/static";
import { describe, expect, it, vi } from "vitest";
import type { MobileTab } from "@/features/mobile/MobileNav";
import { SettingsPanel } from "./SettingsPanel";
import type { SettingsTabId, ThemeEditorTarget } from "./settingsViewStore";

/** What the panel reads from its stores. */
const view = vi.hoisted(() => ({
  mobileTab: "terminal" as MobileTab,
  tab: "theming" as SettingsTabId,
  themeEditor: { themeId: "nord" } as ThemeEditorTarget | null,
}));

// A server render reads the initial store state. The panel reads these
// values through the hooks instead.
vi.mock("@/features/workspace/uiStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/workspace/uiStore")>();
  const store = actual.useUiStore;
  const useUiStore = Object.assign(
    <T>(selector: (state: ReturnType<typeof store.getState>) => T): T =>
      selector({ ...store.getState(), mobileTab: view.mobileTab }),
    store,
  );
  return { ...actual, useUiStore };
});

vi.mock("./settingsViewStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./settingsViewStore")>();
  const store = actual.useSettingsViewStore;
  const useSettingsViewStore = Object.assign(
    <T>(selector: (state: ReturnType<typeof store.getState>) => T): T =>
      selector({ tab: view.tab, themeEditor: view.themeEditor }),
    store,
  );
  return { ...actual, useSettingsViewStore };
});

// Stand ins for the parts the panel loads on demand.
vi.mock("@/features/theming/ThemeEditorView", () => ({
  ThemeEditorView: ({ themeId, visible }: { themeId: string | null; visible: boolean }) =>
    createElement("p", null, `Editor ${themeId} ${visible ? "shown" : "hidden"}`),
}));
vi.mock("@/features/theming/ThemingSection", () => ({
  ThemingSection: ({ visible }: { visible: boolean }) =>
    createElement("p", null, `Theming ${visible ? "shown" : "hidden"}`),
}));
vi.mock("./GeneralSettings", () => ({
  GeneralSettings: () => createElement("p", null, "General"),
}));

/** The panel once its lazy parts have loaded. */
async function render(touch: boolean): Promise<string> {
  const { prelude } = await prerender(createElement(SettingsPanel, { touch }));
  return new Response(prelude).text();
}

describe("SettingsPanel", () => {
  it("mounts no theme editor while the phone hides its Settings page", async () => {
    view.tab = "theming";
    view.themeEditor = { themeId: "nord" };
    view.mobileTab = "terminal";
    const markup = await render(true);
    expect(markup).not.toContain("Editor");
    expect(markup).not.toContain("Theming");
  });

  it("mounts the theme editor while the phone shows its Settings page", async () => {
    view.tab = "theming";
    view.themeEditor = { themeId: "nord" };
    view.mobileTab = "settings";
    const markup = await render(true);
    expect(markup).toContain("Editor nord shown");
    // The phone shows the editor alone, without the tabs.
    expect(markup).not.toContain('role="tablist"');
  });

  it("mounts the theme editor in a main tab whatever the phone view", async () => {
    view.tab = "theming";
    view.themeEditor = { themeId: "nord" };
    view.mobileTab = "terminal";
    const markup = await render(false);
    expect(markup).toContain("Editor nord shown");
    expect(markup).toContain('role="tablist"');
  });

  it("keeps the hidden phone page's Theming tab mounted, with its cards hidden", async () => {
    view.tab = "theming";
    view.themeEditor = null;
    view.mobileTab = "terminal";
    const markup = await render(true);
    expect(markup).toContain("Theming hidden");
  });
});
