import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { THEME_ID_PATTERN, type ThemeEntry } from "@/protocol";
import { TMUXDE_DARK_ID, TMUXDE_LIGHT_ID } from "./builtinThemes";
import { savedThemeLibrary } from "./themeChoices";
import {
  THEME_DRAFT_KEY,
  adoptStoredDraft,
  changedElsewhere,
  cleanTheme,
  clearStoredDraft,
  customizeTheme,
  draftPreview,
  duplicateTheme,
  followSavedTheme,
  getStoredDraft,
  isDraftDirty,
  isOwnDraft,
  openDraft,
  parseStoredDraft,
  renameDraft,
  revertDraft,
  sameDraftTarget,
  sameTheme,
  storedDraftText,
  subscribeStoredDraft,
  takenThemeIds,
  themeIdFromName,
  uniqueThemeName,
  writeStoredDraft,
  type ThemeDraft,
} from "./themeDraft";

const deepSea: ThemeEntry = {
  id: "deepSea",
  name: "Deep Sea",
  scheme: "dark",
  extends: TMUXDE_DARK_ID,
  colors: { "surface.panel": "#111a2b" },
};

const nordCustom: ThemeEntry = { id: "nordCustom", name: "Nord custom", scheme: "dark" };

describe("theme ids from names", () => {
  const none = new Set<string>();

  it("joins words in camel case", () => {
    expect(themeIdFromName("Nord custom", none)).toBe("nordCustom");
    expect(themeIdFromName("tmuxde Dark custom", none)).toBe("tmuxdeDarkCustom");
    expect(themeIdFromName("  deep-sea  night!", none)).toBe("deepSeaNight");
  });

  it("drops accents and starts with a letter", () => {
    expect(themeIdFromName("Café Noir", none)).toBe("cafeNoir");
    expect(themeIdFromName("2024 look", none)).toBe("theme2024Look");
    expect(themeIdFromName("", none)).toBe("theme");
    expect(themeIdFromName("日本", none)).toBe("theme");
  });

  it("adds a number while the id is taken", () => {
    expect(themeIdFromName("Nord custom", new Set(["nordCustom"]))).toBe("nordCustom2");
    expect(themeIdFromName("Nord custom", new Set(["nordCustom", "nordCustom2"]))).toBe(
      "nordCustom3",
    );
  });

  it("always fits the id pattern", () => {
    const long = "word ".repeat(30);
    const id = themeIdFromName(long, none);
    expect(id).toMatch(THEME_ID_PATTERN);
    expect(id).toHaveLength(48);
    const next = themeIdFromName(long, new Set([id]));
    expect(next).toMatch(THEME_ID_PATTERN);
    expect(next).toHaveLength(48);
    expect(next.endsWith("2")).toBe(true);
  });

  it("treats built in themes and terminal palettes as taken", () => {
    const taken = takenThemeIds([deepSea]);
    for (const id of ["deepSea", TMUXDE_DARK_ID, "nord", "dracula", "tmuxde"]) {
      expect(taken.has(id), id).toBe(true);
    }
    expect(themeIdFromName("Dracula", taken)).toBe("dracula2");
  });

  it("numbers a name another theme has", () => {
    expect(uniqueThemeName("Nord custom", new Set())).toBe("Nord custom");
    expect(uniqueThemeName("Nord custom", new Set(["Nord custom"]))).toBe("Nord custom 2");
    const long = "x".repeat(70);
    const unique = uniqueThemeName(long, new Set([long.slice(0, 64)]));
    expect(unique).toHaveLength(64);
    expect(unique.endsWith(" 2")).toBe(true);
  });
});

describe("opening a draft", () => {
  it("makes a copy of a built in theme that extends it", () => {
    const themes: ThemeEntry[] = [];
    const draft = openDraft(savedThemeLibrary(themes), themes, "nord", "dark", TMUXDE_DARK_ID);
    expect(draft.savedId).toBeNull();
    expect(draft.theme).toEqual({
      id: "nordCustom",
      name: "Nord custom",
      scheme: "dark",
      extends: "nord",
    });
    expect(draft.origin).toBe(draft.theme);
  });

  it("numbers a second copy", () => {
    const themes = [nordCustom];
    const copy = customizeTheme(
      savedThemeLibrary(themes).get("nord")!,
      savedThemeLibrary(themes),
      themes,
    );
    expect(copy).toMatchObject({ id: "nordCustom2", name: "Nord custom 2", extends: "nord" });
  });

  it("opens a user theme as itself", () => {
    const themes = [deepSea];
    const draft = openDraft(savedThemeLibrary(themes), themes, "deepSea", "light", TMUXDE_LIGHT_ID);
    expect(draft.savedId).toBe("deepSea");
    expect(draft.theme).toEqual(deepSea);
  });

  it("opens the theme the scheme shows for null", () => {
    const themes = [deepSea];
    const library = savedThemeLibrary(themes);
    expect(openDraft(library, themes, null, "dark", "deepSea").savedId).toBe("deepSea");
    const light = openDraft(library, themes, null, "light", TMUXDE_LIGHT_ID);
    expect(light.theme).toMatchObject({ scheme: "light", extends: TMUXDE_LIGHT_ID });
    // A dark theme selected for light falls back to the light tmuxde theme.
    const wrong = openDraft(library, themes, null, "light", "deepSea");
    expect(wrong.theme.extends).toBe(TMUXDE_LIGHT_ID);
    // An unknown id opens what the scheme shows.
    expect(openDraft(library, themes, "gone", "dark", "deepSea").savedId).toBe("deepSea");
  });

  it("copies a theme under a new id and name", () => {
    const themes = [deepSea];
    const copy = duplicateTheme(deepSea, savedThemeLibrary(themes), themes, ["deepSeaCopy"]);
    expect(copy).toEqual({ ...deepSea, id: "deepSeaCopy2", name: "Deep Sea copy" });
    // A copy does not take the pair, which still points at the original.
    const paired = { ...deepSea, pair: "paper" };
    expect(duplicateTheme(paired, savedThemeLibrary([paired]), [paired]).pair).toBeUndefined();
  });
});

describe("renaming", () => {
  const draft: ThemeDraft = {
    theme: { id: "nordCustom", name: "Nord custom", scheme: "dark", extends: "nord" },
    savedId: null,
    origin: { id: "nordCustom", name: "Nord custom", scheme: "dark", extends: "nord" },
  };

  it("moves the id of a new theme with its name", () => {
    expect(renameDraft(draft, "Arctic", []).theme).toMatchObject({ id: "arctic", name: "Arctic" });
    expect(renameDraft(draft, "Deep Sea", [deepSea]).theme.id).toBe("deepSea2");
    // A blank name keeps the id while the user types.
    expect(renameDraft(draft, " ", []).theme).toMatchObject({ id: "nordCustom", name: " " });
  });

  it("keeps the id of a saved theme", () => {
    const saved = { ...draft, savedId: "nordCustom" };
    expect(renameDraft(saved, "Arctic", []).theme).toMatchObject({
      id: "nordCustom",
      name: "Arctic",
    });
  });
});

describe("clean entries and changes", () => {
  it("drops blank values and empty blocks and trims text", () => {
    const messy: ThemeEntry = {
      id: "messy",
      name: " Messy ",
      scheme: "dark",
      extends: "",
      seeds: { accent: "  ", background: " #000000 " },
      colors: { text: "#ffffff", "surface.base": "#000000", "custom.key": "" },
      terminal: { red: "" },
      monaco: { colors: { "editor.background": "" }, rules: [] },
      palette: { bg: " #000000 ", fg: " " },
      fonts: { code: { family: " ", weight: 500 }, sans: { family: "" }, chrome: {} },
      layout: {},
      shadows: { float: [] },
    };
    expect(cleanTheme(messy)).toEqual({
      id: "messy",
      name: "Messy",
      scheme: "dark",
      palette: { bg: "#000000" },
      seeds: { background: "#000000" },
      colors: { "surface.base": "#000000", text: "#ffffff" },
      fonts: { code: { weight: 500 } },
      shadows: { float: [] },
    });
    // Registry order for colors, so a save writes a tidy file.
    expect(Object.keys(cleanTheme(messy).colors!)).toEqual(["surface.base", "text"]);
  });

  it("keeps rules and drops their blank fields", () => {
    const theme: ThemeEntry = {
      id: "rules",
      name: "Rules",
      scheme: "dark",
      monaco: { rules: [{ token: " comment ", foreground: "", fontStyle: "italic" }] },
    };
    expect(cleanTheme(theme).monaco).toEqual({
      rules: [{ token: "comment", fontStyle: "italic" }],
    });
  });

  it("names a nameless preview", () => {
    expect(draftPreview({ id: "x", name: "  ", scheme: "dark" }).name).toBe("Untitled theme");
    expect(draftPreview(deepSea)).toEqual(deepSea);
  });

  it("tells changes apart from key order and blanks", () => {
    const reordered: ThemeEntry = {
      colors: { "surface.panel": "#111a2b", text: "" },
      extends: TMUXDE_DARK_ID,
      scheme: "dark",
      name: "Deep Sea",
      id: "deepSea",
    };
    expect(sameTheme(deepSea, reordered)).toBe(true);
    expect(sameTheme(deepSea, { ...deepSea, colors: { "surface.panel": "#000000" } })).toBe(false);
  });

  it("measures a saved draft against the saved theme and reverts to it", () => {
    const draft: ThemeDraft = {
      theme: { ...deepSea, name: "Deeper" },
      savedId: "deepSea",
      origin: deepSea,
    };
    expect(isDraftDirty(draft, [deepSea])).toBe(true);
    // Saved elsewhere with the same change, nothing is left to save.
    expect(isDraftDirty(draft, [{ ...deepSea, name: "Deeper" }])).toBe(false);
    expect(revertDraft(draft, [deepSea]).theme).toEqual(deepSea);
  });

  it("measures a new draft against how it opened", () => {
    const origin = {
      id: "nordCustom",
      name: "Nord custom",
      scheme: "dark",
      extends: "nord",
    } as const;
    const draft: ThemeDraft = { theme: { ...origin }, savedId: null, origin };
    expect(isDraftDirty(draft, [])).toBe(false);
    const changed = { ...draft, theme: { ...origin, seeds: { accent: "#ff0000" } } };
    expect(isDraftDirty(changed, [])).toBe(true);
    expect(revertDraft(changed, []).theme).toEqual(origin);
  });

  it("follows a version saved elsewhere while it has no changes of its own", () => {
    const newer = { ...deepSea, colors: { "surface.panel": "#000000" } };
    const open: ThemeDraft = { theme: deepSea, savedId: "deepSea", origin: deepSea };
    expect(followSavedTheme(open, [deepSea])).toBe(open);
    expect(isDraftDirty(open, [newer])).toBe(true);
    const followed = followSavedTheme(open, [newer]);
    expect(followed).toEqual({ theme: newer, savedId: "deepSea", origin: newer });
    expect(isDraftDirty(followed, [newer])).toBe(false);
    expect(changedElsewhere(open, [newer])).toBe(false);
    // Deleted elsewhere, or a new theme: nothing to follow.
    expect(followSavedTheme(open, [])).toBe(open);
    const fresh: ThemeDraft = { theme: nordCustom, savedId: null, origin: nordCustom };
    expect(followSavedTheme(fresh, [newer])).toBe(fresh);
  });

  it("takes a saved version equal to the draft as its origin", () => {
    const edited = { ...deepSea, name: "Deeper" };
    const draft: ThemeDraft = { theme: edited, savedId: "deepSea", origin: deepSea };
    expect(followSavedTheme(draft, [edited])).toEqual({ ...draft, origin: edited });
    expect(changedElsewhere(draft, [edited])).toBe(false);
  });

  it("keeps changes of its own over a version saved elsewhere and says so", () => {
    const newer = { ...deepSea, colors: { "surface.panel": "#000000" } };
    const draft: ThemeDraft = {
      theme: { ...deepSea, name: "Deeper" },
      savedId: "deepSea",
      origin: deepSea,
    };
    expect(followSavedTheme(draft, [newer])).toBe(draft);
    expect(changedElsewhere(draft, [newer])).toBe(true);
    expect(changedElsewhere(draft, [deepSea])).toBe(false);
    // Discard takes the newer version as theme and origin.
    const reverted = revertDraft(draft, [newer]);
    expect(reverted).toEqual({ theme: newer, savedId: "deepSea", origin: newer });
    expect(changedElsewhere(reverted, [newer])).toBe(false);
    // A new edit after the discard is no conflict.
    const edited = { ...reverted, theme: { ...newer, name: "Deeper" } };
    expect(changedElsewhere(edited, [newer])).toBe(false);
  });

  it("drops palette key edits once no change of its own is left", () => {
    const edits = [{ kind: "rename", from: "wave", to: "sea" }] as const;
    const draft: ThemeDraft = {
      theme: { ...deepSea, name: "Deeper" },
      savedId: "deepSea",
      origin: deepSea,
      paletteEdits: edits,
    };
    expect(revertDraft(draft, [deepSea]).paletteEdits).toBeUndefined();
    // Saved elsewhere as this draft is, so nothing is left to save.
    expect(followSavedTheme(draft, [draft.theme]).paletteEdits).toBeUndefined();
    // A version saved elsewhere does not touch a draft with changes.
    expect(followSavedTheme(draft, [{ ...deepSea, name: "Other" }]).paletteEdits).toBe(edits);
  });

  it("knows drafts of the same theme", () => {
    const copy = (parent: string): ThemeDraft => {
      const theme: ThemeEntry = { id: "a", name: "A", scheme: "dark", extends: parent };
      return { theme, savedId: null, origin: theme };
    };
    const saved: ThemeDraft = { theme: deepSea, savedId: "deepSea", origin: deepSea };
    expect(sameDraftTarget(copy("nord"), copy("nord"))).toBe(true);
    expect(sameDraftTarget(copy("nord"), copy(TMUXDE_DARK_ID))).toBe(false);
    expect(sameDraftTarget(saved, { ...saved, theme: { ...deepSea, name: "B" } })).toBe(true);
    expect(sameDraftTarget(saved, copy(TMUXDE_DARK_ID))).toBe(false);
  });
});

describe("stored drafts", () => {
  const draft: ThemeDraft = {
    theme: { ...deepSea, colors: { text: "#12" } },
    savedId: "deepSea",
    origin: deepSea,
  };

  it("reads back what it writes, bad values included", () => {
    const stored = parseStoredDraft(storedDraftText(draft, "2026-12-09T10:00:00.000Z", "page"));
    expect(stored).toEqual({ draft, updatedAt: "2026-12-09T10:00:00.000Z", page: "page" });
    expect(stored && isOwnDraft(stored)).toBe(false);
  });

  it("keeps palette key edits of a saved theme and drops a list with a bad entry", () => {
    const edits = [
      { kind: "rename", from: "wave", to: "sea" },
      { kind: "remove", key: "sea", to: "accent" },
      { kind: "remove", key: "bg", color: "#11223380" },
      { kind: "remove", key: "fg" },
    ] as const;
    const edited: ThemeDraft = { ...draft, paletteEdits: edits };
    expect(parseStoredDraft(storedDraftText(edited, "now", "page"))?.draft).toEqual(edited);
    const text = JSON.parse(storedDraftText(edited, "now", "page")) as Record<string, unknown>;
    const bad = [...edits, { kind: "rename", from: "Wave", to: "sea" }];
    expect(
      parseStoredDraft(JSON.stringify({ ...text, paletteEdits: bad }))?.draft.paletteEdits,
    ).toBeUndefined();
    const badColor = [{ kind: "remove", key: "bg", color: "red" }];
    expect(
      parseStoredDraft(JSON.stringify({ ...text, paletteEdits: badColor }))?.draft.paletteEdits,
    ).toBeUndefined();
    // A new theme has no themes based on it.
    expect(
      parseStoredDraft(JSON.stringify({ ...text, savedId: null }))?.draft.paletteEdits,
    ).toBeUndefined();
    expect(JSON.parse(storedDraftText(draft, "now", "page"))).not.toHaveProperty("paletteEdits");
  });

  it("refuses text that is not a draft", () => {
    expect(parseStoredDraft(null)).toBeNull();
    expect(parseStoredDraft("{")).toBeNull();
    expect(parseStoredDraft("[]")).toBeNull();
    const text = JSON.parse(storedDraftText(draft, "now", "page")) as Record<string, unknown>;
    expect(parseStoredDraft(JSON.stringify({ ...text, version: 2 }))).toBeNull();
    expect(parseStoredDraft(JSON.stringify({ ...text, savedId: "Bad id" }))).toBeNull();
    expect(
      parseStoredDraft(JSON.stringify({ ...text, theme: { ...deepSea, scheme: "dim" } })),
    ).toBeNull();
  });

  it("keeps only blocks in their own shape", () => {
    const text = JSON.parse(storedDraftText(draft, "now", "page")) as Record<string, unknown>;
    const odd = {
      ...text,
      theme: {
        id: "odd",
        name: "Odd",
        scheme: "light",
        colors: ["#fff"],
        terminal: { red: 5, blue: "#00f" },
        palette: { bg: "#000", fg: 1 },
        pair: "paper",
        fonts: {
          code: { family: "Mono", weight: 450, ligatures: "yes", features: ["ss01", 2] },
          terminal: "Mono",
          codeWeight: 500,
        },
        layout: { density: "huge", uiScale: 1.1, radius: 0.5, corners: "round" },
        shadows: { float: [{ x: 1, y: 2, blur: 3, spread: 0, color: "#000" }, { x: "1" }] },
        script: "alert(1)",
      },
    };
    expect(parseStoredDraft(JSON.stringify(odd))?.draft.theme).toEqual({
      id: "odd",
      name: "Odd",
      scheme: "light",
      pair: "paper",
      palette: { bg: "#000" },
      terminal: { blue: "#00f" },
      fonts: { code: { family: "Mono", weight: 450, features: ["ss01"] } },
      layout: { uiScale: 1.1, radius: 0.5 },
      shadows: { float: [{ x: 1, y: 2, blur: 3, spread: 0, color: "#000" }] },
    });
  });

  describe("in localStorage", () => {
    let map: Map<string, string>;

    beforeEach(() => {
      map = new Map();
      vi.stubGlobal("localStorage", {
        getItem: (key: string) => map.get(key) ?? null,
        setItem: (key: string, value: string) => void map.set(key, value),
        removeItem: (key: string) => void map.delete(key),
      });
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("writes this page's draft, tells listeners and clears it", () => {
      const listener = vi.fn();
      const stop = subscribeStoredDraft(listener);
      writeStoredDraft(draft);
      expect(listener).toHaveBeenCalledTimes(1);
      const stored = getStoredDraft();
      expect(stored?.draft).toEqual(draft);
      expect(stored && isOwnDraft(stored)).toBe(true);
      // The same object until the text changes, as useSyncExternalStore needs.
      expect(getStoredDraft()).toBe(stored);
      clearStoredDraft();
      expect(map.has(THEME_DRAFT_KEY)).toBe(false);
      expect(getStoredDraft()).toBeNull();
      expect(listener).toHaveBeenCalledTimes(2);
      stop();
    });

    it("takes over a draft from another page", () => {
      map.set(THEME_DRAFT_KEY, storedDraftText(draft, "then", "other"));
      const stored = getStoredDraft()!;
      expect(isOwnDraft(stored)).toBe(false);
      expect(adoptStoredDraft(stored)).toBe("deepSea");
      expect(isOwnDraft(getStoredDraft()!)).toBe(true);
      const copy: ThemeDraft = {
        theme: { id: "nordCustom", name: "Nord custom", scheme: "dark", extends: "nord" },
        savedId: null,
        origin: { id: "nordCustom", name: "Nord custom", scheme: "dark", extends: "nord" },
      };
      expect(adoptStoredDraft({ draft: copy, updatedAt: "", page: "other" })).toBe("nord");
    });
  });
});
