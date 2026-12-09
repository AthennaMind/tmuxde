import { afterEach, describe, expect, it, vi } from "vitest";
import { applyCompiledTheme } from "@/theme/themeTokens";
import {
  resetUserDocumentsForTests,
  useUserDocumentsStore,
} from "@/features/settings/userDocumentsStore";
import { resetThemingForTests, setThemeSelection, useThemingStore } from "./themingStore";
import { startThemingSync } from "./themingSync";

vi.mock("@/theme/themeTokens", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/theme/themeTokens")>()),
  applyCompiledTheme: vi.fn(),
}));

const apply = vi.mocked(applyCompiledTheme);

const THEMES = {
  themes: [
    { id: "deepSea", name: "Deep Sea", scheme: "dark", colors: { brand: "#5ec8ff" } },
    { id: "tmuxdeLight", name: "Clash", scheme: "light" },
  ],
};

afterEach(() => {
  resetUserDocumentsForTests();
  resetThemingForTests();
  apply.mockClear();
});

describe("startThemingSync", () => {
  it("compiles the held themes document once and follows later ones", () => {
    useUserDocumentsStore.setState((state) => ({
      documents: {
        ...state.documents,
        themes: { text: JSON.stringify(THEMES), etag: '"t1"', status: "idle", lastError: null },
      },
    }));
    setThemeSelection({ darkTheme: "deepSea" });

    const stop = startThemingSync();
    expect(startThemingSync()).toBe(stop);
    expect(apply).toHaveBeenCalledTimes(1);
    const state = useThemingStore.getState();
    expect(state.themes.map((theme) => theme.id)).toEqual(["deepSea", "tmuxdeLight"]);
    expect(state.compiled.dark.themeId).toBe("deepSea");
    expect(state.compiled.css).toContain("--brand:");
    expect(state.issues.some((issue) => issue.themeId === "tmuxdeLight")).toBe(true);

    stop();
    setThemeSelection({ darkTheme: "tmuxdeDark" });
    expect(apply).toHaveBeenCalledTimes(1);
  });
});
