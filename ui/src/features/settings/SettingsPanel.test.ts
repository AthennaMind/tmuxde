import { createElement } from "react";
import { prerender } from "react-dom/static";
import { describe, expect, it, vi } from "vitest";
import type { MobileTab } from "@/features/mobile/MobileNav";
import { SettingsPanel } from "./SettingsPanel";
import type { SettingsTabId } from "./settingsViewStore";

/** What the panel reads from its stores. */
const view = vi.hoisted(() => ({
  mobileTab: "terminal" as MobileTab,
  tab: "theming" as SettingsTabId,
  builder: true,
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
      selector({ tab: view.tab, builder: view.builder, builderRequest: null }),
    store,
  );
  return { ...actual, useSettingsViewStore };
});

// Stand ins for the parts the panel loads on demand.
vi.mock("@/features/themeBuilder/ThemeBuilder", () => ({
  ThemeBuilder: ({ layout }: { layout: string }) => createElement("p", null, `Builder ${layout}`),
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
  it("mounts no theme builder while the phone hides its Settings page", async () => {
    view.builder = true;
    view.mobileTab = "terminal";
    const markup = await render(true);
    expect(markup).not.toContain("Builder");
    expect(markup).not.toContain("Theming");
  });

  it("shows the theme builder alone while the phone shows its Settings page", async () => {
    view.builder = true;
    view.mobileTab = "settings";
    const markup = await render(true);
    expect(markup).toContain("Builder phone");
    expect(markup).not.toContain('role="tablist"');
  });

  it("keeps the builder out of the desktop page, which opens it as a main tab", async () => {
    view.tab = "theming";
    view.builder = true;
    view.mobileTab = "terminal";
    const markup = await render(false);
    expect(markup).not.toContain("Builder");
    expect(markup).toContain('role="tablist"');
    expect(markup).toContain("Theming shown");
  });

  it("keeps the hidden phone page's Theming tab mounted, with its cards hidden", async () => {
    view.tab = "theming";
    view.builder = false;
    view.mobileTab = "terminal";
    const markup = await render(true);
    expect(markup).toContain("Theming hidden");
  });
});
