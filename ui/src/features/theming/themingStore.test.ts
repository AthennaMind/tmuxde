import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThemeEntry } from "@/protocol";
import { terminalThemes } from "@/features/terminal/terminalThemes";
import { applyCompiledTheme } from "@/theme/themeTokens";
import {
  DEFAULT_THEME_SELECTION,
  applyThemesDocument,
  createPreviewOwner,
  resetThemingForTests,
  setPreviewTheme,
  setThemeSelection,
  startTheming,
  useThemingStore,
} from "./themingStore";

vi.mock("@/theme/themeTokens", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/theme/themeTokens")>()),
  applyCompiledTheme: vi.fn(),
}));

const apply = vi.mocked(applyCompiledTheme);

const deepSea: ThemeEntry = {
  id: "deepSea",
  name: "Deep Sea",
  scheme: "dark",
  colors: { "surface.base": "#0b1220" },
  terminal: { red: "#ff6b6b" },
};

beforeEach(() => {
  vi.useFakeTimers();
  apply.mockClear();
});

afterEach(() => {
  resetThemingForTests();
  vi.useRealTimers();
});

function lastApply() {
  return apply.mock.calls.at(-1);
}

describe("theming store", () => {
  it("applies nothing before start, then the tmuxde themes once", () => {
    applyThemesDocument({ themes: [deepSea] });
    setThemeSelection({ terminalTheme: "nord" });
    expect(apply).not.toHaveBeenCalled();
    expect(useThemingStore.getState().themes).toEqual([deepSea]);

    startTheming();
    startTheming();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(lastApply()).toEqual([
      { css: "", meta: { dark: "#0a0b0a", light: "#fcfdfb" } },
      { cache: true },
    ]);
    expect(useThemingStore.getState().terminal.dark).toBe(terminalThemes.nord);
  });

  it("recompiles on a new document or selection", () => {
    startTheming();
    applyThemesDocument({ themes: [deepSea], devices: {} }, [
      { severity: "error", message: "dropped", path: "themes[1]" },
    ]);
    expect(useThemingStore.getState().documentIssues).toHaveLength(1);
    setThemeSelection({ darkTheme: "deepSea" });
    const state = useThemingStore.getState();
    expect(state.selection).toEqual({ ...DEFAULT_THEME_SELECTION, darkTheme: "deepSea" });
    expect(state.compiled.dark.themeId).toBe("deepSea");
    expect(state.terminal.dark.red).toBe("#ff6b6b");
    expect(state.terminal.dark.background).toBe("#0b1220");
    expect(lastApply()![0].css).toContain(":root.dark{--surface-base:");
    expect(lastApply()![0].meta.dark).toBe("#0b1220");
    expect(lastApply()![1]).toEqual({ cache: true });
  });

  it("skips a selection that did not change", () => {
    startTheming();
    apply.mockClear();
    setThemeSelection({ ...DEFAULT_THEME_SELECTION });
    expect(apply).not.toHaveBeenCalled();
  });

  it("reports an unknown selection and keeps tmuxde", () => {
    startTheming();
    setThemeSelection({ darkTheme: "gone" });
    const state = useThemingStore.getState();
    expect(state.compiled.dark.themeId).toBe("tmuxdeDark");
    expect(state.issues.map((issue) => issue.path)).toEqual(["darkTheme"]);
  });

  it("applies a preview once per frame and keeps it out of the cache", () => {
    startTheming();
    apply.mockClear();
    setPreviewTheme({ ...deepSea, colors: { brand: "#ff0000" } });
    setPreviewTheme({ ...deepSea, colors: { brand: "#00ff00" } });
    setPreviewTheme({ ...deepSea, colors: { brand: "#0000ff" } });
    expect(apply).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(apply).toHaveBeenCalledTimes(1);
    expect(lastApply()![1]).toEqual({ cache: false });
    expect(useThemingStore.getState().compiled.dark.hex.brand).toBe("#0000ff");

    setPreviewTheme(null);
    expect(apply).toHaveBeenCalledTimes(2);
    expect(lastApply()).toEqual([
      { css: "", meta: { dark: "#0a0b0a", light: "#fcfdfb" } },
      { cache: true },
    ]);
    expect(useThemingStore.getState().compiled.dark.themeId).toBe("tmuxdeDark");
  });

  it("lets each preview owner clear only the preview it set", () => {
    const shown = createPreviewOwner();
    const hidden = createPreviewOwner();
    const draft = { ...deepSea, colors: { brand: "#ff0000" } };

    // A hidden editor beside a visible one: the visible one shows its
    // draft, then the hidden one restores, as it does while hidden.
    shown(draft);
    hidden(null);
    expect(useThemingStore.getState().preview).toBe(draft);

    // A preview set by someone else, such as the palette picker, stays too.
    const picked = { ...deepSea, colors: { brand: "#00ff00" } };
    setPreviewTheme(picked);
    shown(null);
    expect(useThemingStore.getState().preview).toBe(picked);

    shown(draft);
    shown(null);
    expect(useThemingStore.getState().preview).toBeNull();
  });

  it("folds a pending preview into a change that applies at once", () => {
    startTheming();
    apply.mockClear();
    setPreviewTheme({ ...deepSea, colors: { brand: "#ff0000" } });
    applyThemesDocument({ themes: [deepSea] });
    expect(apply).toHaveBeenCalledTimes(1);
    expect(useThemingStore.getState().compiled.dark.hex.brand).toBe("#ff0000");
    vi.runAllTimers();
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it("does not compile for device entries or an equal document", () => {
    startTheming();
    applyThemesDocument({ themes: [deepSea] });
    const before = useThemingStore.getState();
    apply.mockClear();
    const devices = {
      aaaaaaaaaaaaaaaa: {
        name: "Phone",
        mode: "light" as const,
        darkTheme: "tmuxdeDark",
        lightTheme: "tmuxdeLight",
        updatedAt: "2026-12-08T21:00:00Z",
      },
    };
    // Another browser published its choice, then a copy of the same file came.
    applyThemesDocument({ themes: [{ ...deepSea }], devices });
    applyThemesDocument({ themes: [{ ...deepSea }], devices: { ...devices } });
    const after = useThemingStore.getState();
    expect(apply).not.toHaveBeenCalled();
    expect(after.library).toBe(before.library);
    expect(after.compiled).toBe(before.compiled);
    expect(after.themes).toBe(before.themes);
    expect(after.devices).toEqual(devices);

    applyThemesDocument({ themes: [{ ...deepSea, name: "Deeper" }], devices });
    expect(apply).toHaveBeenCalledTimes(1);
    expect(useThemingStore.getState().devices).toBe(after.devices);
  });

  it("keeps compiled objects that did not change", () => {
    startTheming();
    const before = useThemingStore.getState();
    // Another device published its choice. Nothing this browser draws changed.
    applyThemesDocument({
      devices: {
        aaaaaaaaaaaaaaaa: {
          name: "Phone",
          mode: "light",
          darkTheme: "tmuxdeDark",
          lightTheme: "tmuxdeLight",
          updatedAt: "2026-12-08T21:00:00Z",
        },
      },
    });
    const after = useThemingStore.getState();
    expect(after.compiled).toBe(before.compiled);
    expect(after.terminal).toBe(before.terminal);

    applyThemesDocument({ themes: [deepSea] });
    setThemeSelection({ darkTheme: "deepSea" });
    const themed = useThemingStore.getState();
    expect(themed.compiled.dark).not.toBe(before.compiled.dark);
    expect(themed.compiled.light).toBe(before.compiled.light);
    expect(themed.terminal.dark).not.toBe(before.terminal.dark);
    expect(themed.terminal.light).toBe(before.terminal.light);
  });
});
