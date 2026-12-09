import { describe, expect, it } from "vitest";
import type { ThemeEntry } from "@/protocol";
import { TMUXDE_DARK_ID, TMUXDE_LIGHT_ID } from "@/features/theming/builtinThemes";
import { savedThemeLibrary } from "@/features/theming/themeChoices";
import { cleanTheme, storedDraftText, type ThemeDraft } from "@/features/theming/themeDraft";
import {
  duplicateSession,
  editPaletteKey,
  followDraftEdits,
  hasUnsavedWork,
  isLinked,
  linkDrafts,
  matchingScheme,
  openSession,
  parseStoredSession,
  removeMutation,
  renameActive,
  revertSession,
  saveMutation,
  startSession,
  storedSessionText,
  twinTheme,
  unlinkDrafts,
  withTwin,
  type BuilderSession,
  type OpenContext,
} from "./builderSession";
import { builderTheme } from "./builderTheme";

const ocean: ThemeEntry = {
  id: "ocean",
  name: "Ocean Dark",
  scheme: "dark",
  palette: { bg: "#0b1320", text: "#d8e2f0", accent: "#4fa3ff" },
  colors: { "surface.base": "$bg", text: "$text", brand: "$accent" },
  layout: { radius: 1.4 },
};

const pairDark: ThemeEntry = {
  id: "duskDark",
  name: "Dusk Dark",
  scheme: "dark",
  pair: "duskLight",
};
const pairLight: ThemeEntry = {
  id: "duskLight",
  name: "Dusk Light",
  scheme: "light",
  pair: "duskDark",
};

function context(themes: readonly ThemeEntry[], screen: "dark" | "light" = "dark"): OpenContext {
  return {
    themes,
    selection: { darkTheme: TMUXDE_DARK_ID, lightTheme: TMUXDE_LIGHT_ID },
    screen,
  };
}

function saved(theme: ThemeEntry): ThemeDraft {
  const clean = cleanTheme(theme);
  return { theme: clean, savedId: theme.id, origin: clean };
}

describe("openSession", () => {
  it("opens a blank theme in the scheme asked for, or the one on screen", () => {
    const session = openSession({ kind: "new" }, context([], "light"));
    expect(session.active).toBe("light");
    expect(session.drafts.light?.theme).toEqual({
      id: "newTheme",
      name: "New theme",
      scheme: "light",
    });
    expect(session.drafts.light?.savedId).toBeNull();
    expect(openSession({ kind: "new", scheme: "dark" }, context([])).active).toBe("dark");
  });

  it("opens a built in theme as an unsaved copy that extends it", () => {
    const session = openSession({ kind: "theme", themeId: "nord" }, context([]));
    expect(session.drafts.dark?.theme).toMatchObject({ id: "nordCustom", extends: "nord" });
    expect(session.drafts.dark?.savedId).toBeNull();
    expect(session.linked).toBe(false);
  });

  it("opens a saved theme with its pair, linked", () => {
    const session = openSession(
      { kind: "theme", themeId: "duskLight" },
      context([pairDark, pairLight]),
    );
    expect(session.active).toBe("light");
    expect(session.drafts.dark?.savedId).toBe("duskDark");
    expect(session.drafts.light?.savedId).toBe("duskLight");
    expect(session.linked).toBe(true);
  });

  it("knows a target it holds already", () => {
    const themes = [pairDark, pairLight];
    const session = openSession({ kind: "theme", themeId: "duskDark" }, context(themes));
    expect(matchingScheme(session, { kind: "theme", themeId: "duskDark" }, context(themes))).toBe(
      "dark",
    );
    expect(matchingScheme(session, { kind: "theme", themeId: "nord" }, context(themes))).toBeNull();
    expect(matchingScheme(session, { kind: "new" }, context(themes))).toBeNull();
  });
});

describe("pairs", () => {
  it("makes a twin from the palette, in the other scheme, named for it", () => {
    const session: BuilderSession = {
      drafts: { dark: saved(ocean) },
      active: "dark",
      linked: false,
    };
    const view = builderTheme(session.drafts, "dark", [ocean])!;
    const { theme } = twinTheme(view.shown, view.compiled, {
      library: view.library,
      themes: [ocean],
      drafts: session.drafts,
    });
    expect(theme).toMatchObject({ id: "oceanLight", name: "Ocean Light", scheme: "light" });
    expect(theme.pair).toBe("ocean");
    // The parent, tmuxde Dark, has a pair, so the twin extends it.
    expect(theme.extends).toBe(TMUXDE_LIGHT_ID);
    expect(Object.keys(theme.palette ?? {})).toEqual(["bg", "text", "accent"]);
    expect(theme.colors?.["surface.base"]).toBe("$bg");
    expect(theme.layout).toEqual({ radius: 1.4 });
    // Light now: a light background and dark text.
    expect(theme.palette?.bg).not.toBe(ocean.palette?.bg);
  });

  it("carries every color for a parent without a pair", () => {
    const nordCopy: ThemeEntry = {
      id: "nordCopy",
      name: "Nord copy",
      scheme: "dark",
      extends: "nord",
    };
    const drafts = { dark: saved(nordCopy) };
    const view = builderTheme(drafts, "dark", [nordCopy])!;
    const { theme } = twinTheme(view.shown, view.compiled, {
      library: view.library,
      themes: [nordCopy],
      drafts,
    });
    expect(theme.extends).toBeUndefined();
    expect(theme.name).toBe("Nord copy Light");
    expect(Object.keys(theme.colors ?? {}).length).toBeGreaterThan(40);
    expect(Object.keys(theme.terminal ?? {}).length).toBeGreaterThan(10);
  });

  it("carries the fonts and layout a parent without a pair sets", () => {
    const mochaCopy: ThemeEntry = {
      id: "mochaCopy",
      name: "Mocha copy",
      scheme: "dark",
      extends: "catppuccinMocha",
      fonts: { code: { size: 15 } },
      layout: { density: "comfortable" },
    };
    const drafts = { dark: saved(mochaCopy) };
    const view = builderTheme(drafts, "dark", [mochaCopy])!;
    const { theme } = twinTheme(view.shown, view.compiled, {
      library: view.library,
      themes: [mochaCopy],
      drafts,
    });
    expect(theme.extends).toBeUndefined();
    // Catppuccin's corners and faces, with the copy's own values on top.
    expect(theme.layout).toEqual({ density: "comfortable", uiScale: 1, radius: 1.4 });
    expect(theme.fonts?.code).toMatchObject({ weight: 500, size: 15 });
    expect(theme.fonts?.code?.family).toContain("Cascadia Code");
    expect(theme.fonts?.terminal).toMatchObject({ weight: 500 });
    const twin = builderTheme({ light: saved(theme) }, "light", [theme])!;
    expect(twin.compiled.layout.radius).toBe(1.4);
    expect(twin.compiled.fonts.code.weight).toBe(500);
  });

  it("links both ways and unlinks", () => {
    const twin: ThemeEntry = { id: "oceanLight", name: "Ocean Light", scheme: "light" };
    const start: BuilderSession = { drafts: { dark: saved(ocean) }, active: "dark", linked: false };
    const linked = withTwin(start, twin);
    expect(linked.linked).toBe(true);
    expect(linked.drafts.dark?.theme.pair).toBe("oceanLight");
    expect(linked.drafts.light?.theme.pair).toBe("ocean");
    expect(isLinked(linked.drafts)).toBe(true);
    // Linked drafts keep their objects.
    expect(linkDrafts(linked.drafts)).toBe(linked.drafts);

    // The twin was never saved, so it leaves with the link.
    const unlinked = unlinkDrafts(linked);
    expect(unlinked.linked).toBe(false);
    expect(unlinked.drafts.light).toBeUndefined();
    expect(unlinked.drafts.dark?.theme.pair).toBeUndefined();
  });

  it("keeps a renamed new twin's id apart and its partner pointing at it", () => {
    const twin: ThemeEntry = { id: "oceanLight", name: "Ocean Light", scheme: "light" };
    const linked = {
      ...withTwin({ drafts: { dark: saved(ocean) }, active: "dark", linked: false }, twin),
      active: "light" as const,
    };
    const renamed = renameActive(linked, "Ocean", [ocean]);
    // "ocean" is taken by the saved theme.
    expect(renamed.drafts.light?.theme.id).toBe("ocean2");
    expect(renamed.drafts.dark?.theme.pair).toBe("ocean2");
    expect(isLinked(renamed.drafts)).toBe(true);
  });

  it("counts a pair with a side never saved as unsaved work", () => {
    const twin: ThemeEntry = {
      id: "oceanLight",
      name: "Ocean Light",
      scheme: "light",
      pair: "ocean",
    };
    const session: BuilderSession = {
      drafts: {
        dark: saved({ ...ocean, pair: "oceanLight" }),
        light: { theme: twin, savedId: null, origin: twin },
      },
      active: "dark",
      linked: true,
    };
    expect(hasUnsavedWork(session, [{ ...ocean, pair: "oceanLight" }])).toBe(true);
    expect(
      hasUnsavedWork({ drafts: { dark: saved(ocean) }, active: "dark", linked: false }, [ocean]),
    ).toBe(false);
  });
});

describe("writes", () => {
  it("saves both sides of a pair in one mutation", () => {
    const dark = { ...ocean, pair: "oceanLight" };
    const light: ThemeEntry = {
      id: "oceanLight",
      name: "Ocean Light",
      scheme: "light",
      pair: "ocean",
    };
    const mutate = saveMutation([
      { entry: dark, savedId: "ocean", expected: ocean },
      { entry: light, savedId: null },
    ]);
    expect(mutate({ themes: [ocean] }).themes).toEqual([dark, light]);
    // A version saved elsewhere stops the whole write.
    expect(() => mutate({ themes: [{ ...ocean, name: "Changed" }] })).toThrow(/another browser/);
  });

  it("rewrites saved themes based on the saved one in the same write", () => {
    const base: ThemeEntry = {
      id: "base",
      name: "Base",
      scheme: "dark",
      palette: { brand2: "#3366ff" },
    };
    const kid: ThemeEntry = {
      id: "kid",
      name: "Kid",
      scheme: "dark",
      extends: "base",
      colors: { brand: "$brand2/40" },
    };
    const grand: ThemeEntry = {
      id: "grand",
      name: "Grand",
      scheme: "dark",
      extends: "kid",
      terminal: { blue: "$brand2" },
    };
    const own: ThemeEntry = {
      id: "own",
      name: "Own",
      scheme: "dark",
      extends: "base",
      palette: { brand2: "#00ff00" },
      colors: { brand: "$brand2" },
    };
    const renamed: ThemeEntry = { ...base, palette: { brand: "#3366ff" } };
    const mutate = saveMutation([
      {
        entry: renamed,
        savedId: "base",
        expected: base,
        paletteEdits: [{ kind: "rename", from: "brand2", to: "brand" }],
      },
    ]);
    const themes = mutate({ themes: [base, kid, grand, own] }).themes!;
    expect(themes[0]).toEqual(renamed);
    expect(themes[1]!.colors).toEqual({ brand: "$brand/40" });
    expect(themes[2]!.terminal).toEqual({ blue: "$brand" });
    // A theme that owns the key keeps its uses.
    expect(themes[3]).toBe(own);
    // The children follow as the document holds them at write time.
    const later = mutate({ themes: [base, { ...kid, colors: { text: "$brand2" } }] }).themes!;
    expect(later[1]!.colors).toEqual({ text: "$brand" });
  });

  it("deletes a theme and drops every pair that names it in the same write", () => {
    const next = removeMutation("duskDark")({ themes: [pairDark, pairLight] });
    expect(next.themes).toEqual([{ id: "duskLight", name: "Dusk Light", scheme: "light" }]);
    // A one sided pair goes too, as after Unpair in the builder.
    const stray: ThemeEntry = { id: "stray", name: "Stray", scheme: "light", pair: "duskDark" };
    const after = removeMutation("duskDark")({ themes: [pairDark, stray] });
    expect(after.themes).toEqual([{ id: "stray", name: "Stray", scheme: "light" }]);
  });
});

describe("session changes", () => {
  it("copies a pair as a new pair", () => {
    const session = openSession(
      { kind: "theme", themeId: "duskDark" },
      context([pairDark, pairLight]),
    );
    const copy = duplicateSession(session, [pairDark, pairLight]);
    expect(copy.drafts.dark?.theme).toMatchObject({ id: "duskDarkCopy", pair: "duskLightCopy" });
    expect(copy.drafts.light?.theme).toMatchObject({ id: "duskLightCopy", pair: "duskDarkCopy" });
    expect(copy.drafts.dark?.savedId).toBeNull();
    expect(copy.linked).toBe(true);
  });

  it("renames a palette key on both sides of a pair and keeps the edit on saved sides", () => {
    const dark: ThemeEntry = { ...pairDark, palette: { wave: "#3a7bd5" } };
    const light: ThemeEntry = { ...pairLight, palette: { wave: "#2050a0" } };
    const session = openSession({ kind: "theme", themeId: "duskDark" }, context([dark, light]));
    const edit = { kind: "rename", from: "wave", to: "sea" } as const;
    const next = editPaletteKey(session, "both", edit);
    expect(next.drafts.dark?.theme.palette).toEqual({ sea: "#3a7bd5" });
    expect(next.drafts.light?.theme.palette).toEqual({ sea: "#2050a0" });
    expect(next.drafts.dark?.paletteEdits).toEqual([edit]);
    expect(next.drafts.light?.paletteEdits).toEqual([edit]);
    expect(next.linked).toBe(true);
    // Nothing owns the key any more, so a second rename changes nothing.
    expect(editPaletteKey(next, "dark", edit)).toBe(next);
    // A new theme has no themes based on it, so it keeps no edit.
    const fresh = startSession({ ...dark, id: "x", name: "Sea" }, []);
    expect(editPaletteKey(fresh, "dark", edit).drafts.dark?.paletteEdits).toBeUndefined();
  });

  it("shows saved themes as Save leaves them, edits of each draft applied", () => {
    const base: ThemeEntry = { ...ocean, palette: { wave: "#3a7bd5" } };
    const kid: ThemeEntry = {
      id: "kid",
      name: "Kid",
      scheme: "dark",
      extends: "ocean",
      colors: { brand: "$wave" },
    };
    const draft: ThemeDraft = {
      ...saved(base),
      paletteEdits: [
        { kind: "rename", from: "wave", to: "sea" },
        { kind: "rename", from: "sea", to: "tide" },
      ],
    };
    const themes = [base, kid];
    expect(followDraftEdits(themes, { dark: draft })[1]!.colors).toEqual({ brand: "$tide" });
    expect(followDraftEdits(themes, { dark: saved(base) })).toBe(themes);
  });

  it("starts from a start point and reverts to the opened session", () => {
    const opened = openSession({ kind: "new" }, context([]));
    const started = startSession({ ...ocean, id: "x", name: "Sea" }, []);
    expect(started.drafts.dark?.theme).toMatchObject({
      id: "sea",
      name: "Sea",
      palette: ocean.palette,
    });
    expect(hasUnsavedWork(started, [])).toBe(true);
    const back = revertSession(opened, "dark", []);
    expect(back.drafts.dark?.theme).toEqual(opened.drafts.dark?.theme);
  });
});

describe("stored session", () => {
  it("reads back what it writes", () => {
    const session = openSession(
      { kind: "theme", themeId: "duskLight" },
      context([pairDark, pairLight]),
    );
    const parsed = parseStoredSession(storedSessionText(session, "2026-12-09T10:00:00.000Z"));
    expect(parsed).toEqual({ ...session, updatedAt: "2026-12-09T10:00:00.000Z" });
    // Palette key edits come back too, so Save after a reload still changes the children.
    const edited = editPaletteKey(
      openSession({ kind: "theme", themeId: "ocean" }, context([ocean])),
      "dark",
      { kind: "remove", key: "accent", to: "text" },
    );
    expect(parseStoredSession(storedSessionText(edited, ""))?.drafts.dark?.paletteEdits).toEqual([
      { kind: "remove", key: "accent", to: "text" },
    ]);
  });

  it("drops what does not parse and drafts in the wrong slot", () => {
    expect(parseStoredSession(null)).toBeNull();
    expect(parseStoredSession("{")).toBeNull();
    expect(parseStoredSession(JSON.stringify({ version: 9, drafts: {} }))).toBeNull();
    const dark = storedDraftText(saved(ocean), "");
    expect(parseStoredSession(JSON.stringify({ version: 1, drafts: { light: dark } }))).toBeNull();
    const parsed = parseStoredSession(
      JSON.stringify({ version: 1, active: "light", linked: true, drafts: { dark, light: "x" } }),
    );
    expect(parsed?.active).toBe("dark");
    expect(parsed?.linked).toBe(false);
  });

  it("names a library without the drafts' saved versions twice", () => {
    const session = openSession(
      { kind: "theme", themeId: "duskDark" },
      context([pairDark, pairLight]),
    );
    const view = builderTheme(session.drafts, "dark", [pairDark, pairLight])!;
    expect(view.library.themes.filter((theme) => theme.id === "duskDark")).toHaveLength(1);
    expect(view.compiled.pair).toBe("duskLight");
    expect(view.issues).toEqual([]);
    expect(savedThemeLibrary([pairDark, pairLight]).get("duskDark")).toBe(pairDark);
  });
});
