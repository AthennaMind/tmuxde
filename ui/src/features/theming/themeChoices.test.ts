import { describe, expect, it } from "vitest";
import type { DeviceAppearance, ThemeEntry } from "@/protocol";
import { terminalThemes } from "@/features/terminal/terminalThemes";
import { BUILTIN_THEMES, TMUXDE_DARK_ID, TMUXDE_LIGHT_ID } from "./builtinThemes";
import {
  compiledTheme,
  contrastFailures,
  deviceChoiceSummary,
  otherDevices,
  sameDeviceChoice,
  savedThemeLibrary,
  shownThemeId,
  terminalPaletteOptions,
  themeWarnings,
  themesOfScheme,
  updatedLabel,
  warningsText,
  pairOffer,
} from "./themeChoices";
import { contrastReport } from "./contrastReport";

const deepSea: ThemeEntry = {
  id: "deepSea",
  name: "Deep Sea",
  scheme: "dark",
  extends: TMUXDE_DARK_ID,
  colors: { "surface.panel": "#111a2b" },
  terminal: { background: "#0b1220", foreground: "#d6deeb" },
};

const paper: ThemeEntry = { id: "paper", name: "Paper", scheme: "light" };

// Text the color of its background fails every text pair.
const unreadable: ThemeEntry = {
  id: "unreadable",
  name: "Unreadable",
  scheme: "dark",
  colors: { text: "#000000", "surface.base": "#000000", "colors.bad": "nope" },
};

describe("theme library and compiles", () => {
  it("keeps one library per themes array and one compile per theme", () => {
    const themes = [deepSea, paper];
    const library = savedThemeLibrary(themes);
    expect(savedThemeLibrary(themes)).toBe(library);
    expect(savedThemeLibrary([deepSea, paper])).not.toBe(library);
    const compiled = compiledTheme(library, "deepSea", "dark");
    expect(compiledTheme(library, "deepSea", "dark")).toBe(compiled);
    expect(compiled.vars["--surface-panel"]).toMatch(/^oklch\(/);
  });

  it("lists built ins first, then user themes, by scheme", () => {
    const library = savedThemeLibrary([deepSea, paper]);
    const dark = themesOfScheme(library, "dark").map((theme) => theme.id);
    const builtinDark = BUILTIN_THEMES.filter((theme) => theme.scheme === "dark").map(
      (theme) => theme.id,
    );
    expect(dark).toEqual([...builtinDark, "deepSea"]);
    expect(themesOfScheme(library, "light").at(-1)?.id).toBe("paper");
  });

  it("shows the tmuxde theme for an unknown or wrong scheme selection", () => {
    const library = savedThemeLibrary([deepSea, paper]);
    expect(shownThemeId(library, "dark", "deepSea")).toBe("deepSea");
    expect(shownThemeId(library, "dark", "gone")).toBe(TMUXDE_DARK_ID);
    expect(shownThemeId(library, "light", "deepSea")).toBe(TMUXDE_LIGHT_ID);
  });
});

describe("theme warnings", () => {
  it("finds nothing in the built in themes", () => {
    const library = savedThemeLibrary([]);
    for (const theme of BUILTIN_THEMES) {
      expect(themeWarnings(library, theme), theme.id).toEqual({ issues: 0, contrast: 0 });
    }
    // The tmuxde pair is tokens.css, which themeContrast.test.ts checks pair by pair.
    for (const id of [TMUXDE_DARK_ID, TMUXDE_LIGHT_ID]) {
      const theme = BUILTIN_THEMES.find((entry) => entry.id === id)!;
      expect(contrastFailures(compiledTheme(library, id, theme.scheme)), id).toBe(0);
    }
  });

  it("measures translucent colors as they show, as the Contrast panel does", () => {
    const faint: ThemeEntry = {
      id: "faint",
      name: "Faint",
      scheme: "dark",
      extends: TMUXDE_DARK_ID,
      colors: { text: "#ffffff1a" },
    };
    const compiled = compiledTheme(savedThemeLibrary([faint]), "faint", "dark");
    expect(contrastFailures(compiled)).toBeGreaterThan(0);
    expect(contrastFailures(compiled)).toBe(contrastReport(compiled.colors).failing);
  });

  it("counts issues and failing contrast pairs of a user theme", () => {
    const library = savedThemeLibrary([unreadable]);
    const warnings = themeWarnings(library, unreadable);
    expect(warnings.issues).toBeGreaterThan(0);
    expect(warnings.contrast).toBeGreaterThan(0);
    expect(warningsText({ issues: 1, contrast: 2 })).toBe("1 issue, 2 contrast warnings");
    expect(warningsText({ issues: 0, contrast: 0 })).toBe("");
  });
});

describe("terminal palette options", () => {
  it("lists Match app, the named palettes, then themes with a terminal block", () => {
    const library = savedThemeLibrary([deepSea, paper]);
    const app = terminalThemes.tmuxdeDark!;
    const options = terminalPaletteOptions(library, app);
    expect(options[0]).toMatchObject({ key: "tmuxde", name: "Match app", palette: app });
    const keys = options.map((option) => option.key);
    expect(keys.slice(1, 1 + Object.keys(terminalThemes).length)).toEqual(
      Object.keys(terminalThemes),
    );
    // Paper has no terminal block. The tmuxde pair repeats its named palettes.
    expect(keys).not.toContain("paper");
    expect(keys.filter((key) => key === TMUXDE_DARK_ID)).toHaveLength(1);
    const own = options.find((option) => option.key === "deepSea");
    expect(own).toMatchObject({ name: "Deep Sea", user: true });
    expect(own?.palette.background).toBe("#0b1220");
  });
});

describe("devices", () => {
  const entry = (over: Partial<DeviceAppearance>): DeviceAppearance => ({
    name: "Phone",
    mode: "dark",
    darkTheme: TMUXDE_DARK_ID,
    lightTheme: TMUXDE_LIGHT_ID,
    updatedAt: "2026-12-08T21:00:00Z",
    ...over,
  });

  it("summarizes a choice with theme names", () => {
    const library = savedThemeLibrary([deepSea, paper]);
    expect(deviceChoiceSummary(entry({ darkTheme: "deepSea" }), library)).toBe("Dark, Deep Sea");
    expect(deviceChoiceSummary(entry({ mode: "system", lightTheme: "paper" }), library)).toBe(
      "System, tmuxde Dark and Paper",
    );
    expect(deviceChoiceSummary(entry({ mode: "light", terminalTheme: "dracula" }), library)).toBe(
      "Light, tmuxde Light. Terminal colors Dracula",
    );
    expect(deviceChoiceSummary(entry({ darkTheme: "gone" }), library)).toBe("Dark, gone");
  });

  it("compares choices with tmuxde as the default terminal palette", () => {
    expect(sameDeviceChoice(entry({}), entry({ terminalTheme: "tmuxde" }))).toBe(true);
    expect(sameDeviceChoice(entry({}), entry({ mode: "system" }))).toBe(false);
  });

  it("lists other devices newest first", () => {
    const devices = {
      aaaaaaaaaaaaaaaa: entry({ name: "Old", updatedAt: "2026-12-01T00:00:00Z" }),
      bbbbbbbbbbbbbbbb: entry({ name: "Me" }),
      cccccccccccccccc: entry({ name: "New", updatedAt: "2026-12-09T00:00:00Z" }),
    };
    expect(otherDevices(devices, "bbbbbbbbbbbbbbbb").map(([, device]) => device.name)).toEqual([
      "New",
      "Old",
    ]);
  });

  it("says when a device last changed", () => {
    const now = Date.parse("2026-12-09T12:00:00Z");
    expect(updatedLabel("2026-12-09T11:59:40Z", now)).toBe("Updated just now");
    expect(updatedLabel("2026-12-09T11:59:00Z", now)).toBe("Updated 1 minute ago");
    expect(updatedLabel("2026-12-09T09:00:00Z", now)).toBe("Updated 3 hours ago");
    expect(updatedLabel("2026-12-07T12:00:00Z", now)).toBe("Updated 2 days ago");
    expect(updatedLabel("2026-11-01T12:00:00Z", now)).toMatch(/^Updated \S/);
    expect(updatedLabel("never", now)).toBe("Update time unknown");
  });
});

describe("pairOffer", () => {
  const night: ThemeEntry = { id: "night", name: "Night", scheme: "dark", pair: "day" };
  const day: ThemeEntry = { id: "day", name: "Day", scheme: "light", pair: "night" };
  const library = savedThemeLibrary([night, day]);

  it("offers the pair for the other scheme", () => {
    const selection = { darkTheme: TMUXDE_DARK_ID, lightTheme: "solarizedLight" };
    expect(pairOffer(library, "night", selection)).toEqual({ scheme: "light", themeId: "day" });
    expect(pairOffer(library, TMUXDE_DARK_ID, selection)).toEqual({
      scheme: "light",
      themeId: TMUXDE_LIGHT_ID,
    });
  });

  it("offers nothing when the pair shows already or does not count", () => {
    expect(pairOffer(library, "night", { darkTheme: "night", lightTheme: "day" })).toBeNull();
    // tmuxde Light shows for an unknown light choice.
    expect(
      pairOffer(library, TMUXDE_DARK_ID, { darkTheme: TMUXDE_DARK_ID, lightTheme: "gone" }),
    ).toBeNull();
    const oneSided = savedThemeLibrary([night, { ...day, pair: undefined }]);
    const selection = { darkTheme: "night", lightTheme: TMUXDE_LIGHT_ID };
    expect(pairOffer(oneSided, "night", selection)).toBeNull();
    expect(pairOffer(library, "nord", selection)).toBeNull();
  });
});
