import { describe, expect, it } from "vitest";
import type { MachineInfo } from "@/protocol/machines";
import { fallbackMachine, fallbackTab, localHidden } from "./localFallback";
import { type MainTab, OVERVIEW_TAB, SETTINGS_TAB, TERMINAL_TAB } from "./mainTabsStore";

function machine(id: string, online = true): MachineInfo {
  return {
    id,
    name: id,
    online,
    hostname: id,
    platform: "linux",
    defaultPath: "/",
    version: "dev",
    features: [],
  };
}

describe("hidden local machine", () => {
  it("is hidden only once the list loaded without it", () => {
    // Before the list loads nothing is known, so local stays the default.
    expect(localHidden([], false)).toBe(false);
    expect(localHidden([machine("alpha")], false)).toBe(false);
    expect(localHidden([machine("local"), machine("alpha")], true)).toBe(false);
    expect(localHidden([machine("alpha")], true)).toBe(true);
    expect(localHidden([], true)).toBe(true);
  });

  it("moves to the first online machine, or nowhere while none is online", () => {
    expect(fallbackMachine([machine("alpha", false), machine("beta"), machine("gamma")])).toBe(
      "beta",
    );
    expect(fallbackMachine([machine("alpha", false)])).toBeNull();
    expect(fallbackMachine([])).toBeNull();
  });

  it("keeps settings and the overview open and leaves tabs of the hidden machine", () => {
    const tabs: MainTab[] = [
      { kind: "settings", id: SETTINGS_TAB },
      { kind: "overview", id: OVERVIEW_TAB },
      { kind: "file", id: "file:/etc/hosts", paneId: "%1", path: "/etc/hosts" },
    ];
    expect(fallbackTab(tabs, SETTINGS_TAB)).toBe(SETTINGS_TAB);
    expect(fallbackTab(tabs, OVERVIEW_TAB)).toBe(OVERVIEW_TAB);
    expect(fallbackTab(tabs, "file:/etc/hosts")).toBe(TERMINAL_TAB);
    expect(fallbackTab(tabs, TERMINAL_TAB)).toBe(TERMINAL_TAB);
  });
});
