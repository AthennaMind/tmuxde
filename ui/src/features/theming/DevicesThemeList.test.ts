import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { DeviceAppearance } from "@/protocol";
import { getDeviceIdentity } from "./deviceIdentity";
import { DevicesThemeList } from "./DevicesThemeList";
import { savedThemeLibrary } from "./themeChoices";

vi.mock("@/features/connection/userDocumentsApi", () => ({
  getUserDocument: vi.fn(),
  putUserDocument: vi.fn(),
}));

/** The devices the list reads. */
const shown = vi.hoisted(() => ({ devices: {} as Record<string, DeviceAppearance> }));

// A server render reads the initial store state, which has no devices. The
// list reads them through this hook instead.
vi.mock("./themingStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./themingStore")>();
  const store = actual.useThemingStore;
  const useThemingStore = Object.assign(
    <T>(selector: (state: ReturnType<typeof store.getState>) => T): T =>
      selector({ ...store.getState(), devices: shown.devices }),
    store,
  );
  return { ...actual, useThemingStore };
});

function device(name: string, updatedAt: string): DeviceAppearance {
  return {
    name,
    mode: "light",
    darkTheme: "tmuxdeDark",
    lightTheme: "tmuxdeLight",
    terminalTheme: "tmuxde",
    updatedAt,
  };
}

function render(): string {
  return renderToStaticMarkup(createElement(DevicesThemeList, { library: savedThemeLibrary([]) }));
}

describe("DevicesThemeList", () => {
  it("offers Remove on each other device and never on this one", () => {
    const { id, name } = getDeviceIdentity();
    shown.devices = {
      [id]: device(name, "2026-12-09T10:00:00.000Z"),
      aaaaaaaaaaaaaaaa: device("Old phone", "2026-12-01T10:00:00.000Z"),
      bbbbbbbbbbbbbbbb: device("Test browser", "2026-12-08T10:00:00.000Z"),
    };
    const markup = render();
    const removes = [...markup.matchAll(/aria-label="(Remove [^"]*)"/g)].map((match) => match[1]);
    expect(removes).toEqual([
      "Remove Test browser from this list",
      "Remove Old phone from this list",
    ]);
    expect(markup).not.toContain(`Remove ${name} from this list`);
    // The confirm renders nothing until a Remove opens it.
    expect(markup).not.toContain("Remove device");
  });

  it("says when other devices show up", () => {
    shown.devices = {};
    const markup = render();
    expect(markup).not.toContain('aria-label="Remove');
    expect(markup).toContain("Other devices show here once they pick their own theme or name.");
  });
});
