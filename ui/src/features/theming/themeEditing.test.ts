import { describe, expect, it } from "vitest";
import { THEMES_MAX, ThemesDocument, type ThemeEntry } from "@/protocol";
import { importCandidate } from "@/features/settings/settingsImport";
import { documentToastId } from "@/features/settings/userDocumentsStore";
import { TMUXDE_DARK_ID, TMUXDE_LIGHT_ID } from "./builtinThemes";
import { compileScheme, createThemeLibrary } from "./compileTheme";
import { savedThemeLibrary } from "./themeChoices";
import { cleanTheme } from "./themeDraft";
import {
  baseThemeOptions,
  childThemes,
  compileWithout,
  draftIssues,
  hasErrors,
  issueAt,
  monacoColorIdProblem,
  parentThemeId,
  readThemeJson,
  removeTheme,
  selectionAfterDelete,
  themeFileName,
  themeFileText,
  themeJson,
  themesFailureToast,
  upsertTheme,
  withColor,
  withFont,
  withPair,
  withLayout,
  withMonacoColors,
  withMonacoRules,
  withShadow,
} from "./themeEditing";

const deepSea: ThemeEntry = {
  id: "deepSea",
  name: "Deep Sea",
  scheme: "dark",
  extends: TMUXDE_DARK_ID,
  colors: { "surface.panel": "#111a2b" },
};
const reef: ThemeEntry = { id: "reef", name: "Reef", scheme: "dark", extends: "deepSea" };
const paper: ThemeEntry = { id: "paper", name: "Paper", scheme: "light" };

function check(theme: ThemeEntry, themes: readonly ThemeEntry[], savedId: string | null) {
  const library = createThemeLibrary(themes, theme);
  const compiled = compileScheme(library, theme.id, theme.scheme);
  return draftIssues(theme, compiled, { savedId, themes, library });
}

describe("edits", () => {
  it("sets and unsets one color and leaves the old theme alone", () => {
    const next = withColor(deepSea, "colors", "text", "#ffffff");
    expect(next.colors).toEqual({ "surface.panel": "#111a2b", text: "#ffffff" });
    expect(deepSea.colors).toEqual({ "surface.panel": "#111a2b" });
    const back = withColor(next, "colors", "surface.panel", "");
    expect(back.colors).toEqual({ text: "#ffffff" });
    expect("colors" in withColor(back, "colors", "text", "")).toBe(false);
    expect(withColor(paper, "seeds", "accent", "#5ec8ff").seeds).toEqual({ accent: "#5ec8ff" });
    expect(withColor(paper, "terminal", "red", "#ff0000").terminal).toEqual({ red: "#ff0000" });
    expect(withColor(paper, "palette", "bg", "#000000").palette).toEqual({ bg: "#000000" });
  });

  it("sets and unsets the pair", () => {
    expect(withPair(paper, "deepSea").pair).toBe("deepSea");
    expect("pair" in withPair(withPair(paper, "deepSea"), undefined)).toBe(false);
  });

  it("sets fonts, layout and shadows and drops empty blocks", () => {
    const fonts = withFont(withFont(paper, "code", "family", "Mono"), "code", "weight", 500);
    expect(fonts.fonts).toEqual({ code: { family: "Mono", weight: 500 } });
    const both = withFont(fonts, "terminal", "features", undefined);
    expect(both.fonts).toEqual({ code: { family: "Mono", weight: 500 } });
    const cleared = withFont(withFont(fonts, "code", "family", ""), "code", "weight", undefined);
    expect("fonts" in cleared).toBe(false);

    const layout = withLayout(withLayout(paper, "uiScale", 1.1), "radius", 0);
    expect(layout.layout).toEqual({ uiScale: 1.1, radius: 0 });
    const unset = withLayout(withLayout(layout, "uiScale", undefined), "radius", undefined);
    expect("layout" in unset).toBe(false);

    const none = withShadow(paper, "float", []);
    expect(none.shadows).toEqual({ float: [] });
    expect("shadows" in withShadow(none, "float", undefined)).toBe(false);
  });

  it("sets Monaco colors and rules", () => {
    const colors = withMonacoColors(paper, { "editor.background": "" });
    expect(colors.monaco).toEqual({ colors: { "editor.background": "" } });
    const rules = withMonacoRules(colors, [{ token: "comment" }]);
    expect(rules.monaco).toEqual({
      colors: { "editor.background": "" },
      rules: [{ token: "comment" }],
    });
    expect("monaco" in withMonacoRules(withMonacoColors(rules, {}), [])).toBe(false);
  });

  it("checks a new Monaco color id", () => {
    expect(monacoColorIdProblem("", {})).toMatch(/Type a color id/);
    expect(monacoColorIdProblem("editor background", {})).toMatch(/Not a Monaco color id/);
    expect(monacoColorIdProblem("editor.background", { "editor.background": "" })).toMatch(
      /already/,
    );
    expect(monacoColorIdProblem("editor.background", {})).toBeNull();
  });
});

describe("base theme", () => {
  it("offers themes of the scheme without loops", () => {
    const library = savedThemeLibrary([deepSea, reef, paper]);
    const ids = baseThemeOptions(library, deepSea).map((option) => option.value);
    expect(ids).toContain(TMUXDE_DARK_ID);
    expect(ids).toContain("nord");
    // Itself, and reef, which extends it, would make a loop.
    expect(ids).not.toContain("deepSea");
    expect(ids).not.toContain("reef");
    // Light themes are of the other scheme.
    expect(ids).not.toContain("paper");
    expect(ids).not.toContain(TMUXDE_LIGHT_ID);
  });

  it("keeps an unknown parent so the select can show it", () => {
    const library = savedThemeLibrary([]);
    const options = baseThemeOptions(library, { ...reef, extends: "gone" });
    expect(options.at(-1)).toEqual({ value: "gone", label: "gone, missing" });
  });

  it("compiles on its parent or the tmuxde theme", () => {
    expect(parentThemeId(reef)).toBe("deepSea");
    expect(parentThemeId(paper)).toBe(TMUXDE_LIGHT_ID);
  });

  it("compiles without a block to show inherited values", () => {
    const seeded: ThemeEntry = {
      ...deepSea,
      seeds: { accent: "#ff0000" },
      colors: { "brand.fill": "#00ff00" },
    };
    const own = compileScheme(createThemeLibrary([], seeded), seeded.id, "dark");
    expect(own.hex["brand.fill"]).toBe("#00ff00");
    // Without its colors, the seed decides.
    const inherited = compileWithout([], seeded, ["colors"]);
    expect(inherited.hex["brand.fill"]).toBe("#ff0000");
  });
});

describe("draft checks", () => {
  it("finds nothing in a good theme", () => {
    expect(check(deepSea, [], null)).toEqual([]);
  });

  it("reports a bad color at its path", () => {
    const issues = check(withColor(deepSea, "colors", "text", "#12"), [], null);
    expect(hasErrors(issues)).toBe(true);
    expect(issueAt(issues, "colors.text")).toMatch(/Not a color/);
  });

  it("reports what the hub refuses once per field", () => {
    const issues = check({ ...deepSea, name: " ", colors: { text: "red;" } }, [], null);
    expect(issueAt(issues, "name")).toBeDefined();
    expect(issues.filter((issue) => issue.path === "colors.text")).toHaveLength(1);
    expect(issueAt(issues, "colors.text")).toMatch(/May not contain/);
  });

  it("refuses an id another theme has, for a new theme only", () => {
    expect(issueAt(check(deepSea, [deepSea], null), "id")).toMatch(/Another theme/);
    expect(check(deepSea, [deepSea], "deepSea")).toEqual([]);
  });

  it("refuses a new theme past the limit", () => {
    const many = Array.from({ length: THEMES_MAX }, (_, index) => ({
      id: `t${index}`,
      name: `T${index}`,
      scheme: "dark" as const,
    }));
    expect(hasErrors(check(deepSea, many, null))).toBe(true);
    expect(hasErrors(check({ ...many[0]!, name: "Renamed" }, many, "t0"))).toBe(false);
  });

  it("warns, not errs, about a parent's problems", () => {
    const broken: ThemeEntry = {
      id: "broken",
      name: "Broken",
      scheme: "dark",
      colors: { text: "nope" },
    };
    const child: ThemeEntry = { id: "child", name: "Child", scheme: "dark", extends: "broken" };
    const issues = check(child, [broken], null);
    expect(hasErrors(issues)).toBe(false);
    expect(issues[0]?.message).toMatch(/^In Broken: Not a color/);
  });

  it("errs on a missing parent", () => {
    const issues = check({ ...reef, extends: "gone" }, [], null);
    expect(hasErrors(issues)).toBe(true);
    expect(issueAt(issues, "extends")).toMatch(/not a theme/);
  });
});

describe("JSON", () => {
  const context = { currentId: "deepSea", savedId: "deepSea", themes: [deepSea] };

  it("prints the clean theme", () => {
    const text = themeJson({ ...deepSea, seeds: { accent: "" } });
    expect(JSON.parse(text)).toEqual(deepSea);
    expect(text.endsWith("\n")).toBe(true);
  });

  it("applies one valid theme, cleaned", () => {
    const text = JSON.stringify({ ...deepSea, name: "Deeper", terminal: { red: "" } });
    const result = readThemeJson(text, context);
    expect(result.issues).toEqual([]);
    expect(result.theme).toEqual({ ...deepSea, name: "Deeper" });
  });

  it("refuses text that is not one theme", () => {
    expect(readThemeJson("{", context).issues[0]?.message).toMatch(/^Not valid JSON/);
    expect(readThemeJson("[]", context).issues[0]?.message).toBe("A theme is one JSON object.");
    const strict = readThemeJson(JSON.stringify({ ...deepSea, extra: true }), context);
    expect(strict.theme).toBeNull();
    expect(strict.issues[0]?.severity).toBe("error");
    const color = readThemeJson(JSON.stringify({ ...deepSea, colors: { text: "a}b" } }), context);
    expect(color.theme).toBeNull();
    expect(color.issues[0]?.path).toBe("colors.text");
  });

  it("keeps the id of a saved theme", () => {
    const result = readThemeJson(JSON.stringify({ ...deepSea, id: "other" }), context);
    expect(result.theme).toBeNull();
    expect(result.issues[0]?.path).toBe("id");
  });

  it("lets a new theme take a free id only", () => {
    const fresh = { currentId: "nordCustom", savedId: null, themes: [deepSea] };
    const free = readThemeJson(JSON.stringify({ ...deepSea, id: "arctic" }), fresh);
    expect(free.theme?.id).toBe("arctic");
    for (const id of ["deepSea", "nord", "dracula"]) {
      const taken = readThemeJson(JSON.stringify({ ...deepSea, id }), fresh);
      expect(taken.theme, id).toBeNull();
    }
  });

  it("names the file after the id", () => {
    expect(themeFileName(deepSea)).toBe("tmuxde-theme-deepSea.json");
    expect(themeFileName([deepSea])).toBe("tmuxde-theme-deepSea.json");
  });

  it("exports one theme as one object and a pair as a list that Import themes reads back", () => {
    const dusk: ThemeEntry = { ...deepSea, id: "dusk", name: "Dusk", pair: "dawn" };
    const dawn: ThemeEntry = {
      id: "dawn",
      name: "Dawn",
      scheme: "light",
      pair: "dusk",
      seeds: { accent: "" },
    };
    expect(themeFileText([deepSea])).toBe(themeJson(deepSea));
    const one = importCandidate("one.json", themeFileText([deepSea]), "themes", ["deepSea"]);
    expect(one.check.valid).toBe(true);
    expect(one.themes).toEqual({ themes: [deepSea], replaced: ["deepSea"], devices: false });

    expect(themeFileName([dusk, dawn])).toBe("tmuxde-theme-dusk-dawn.json");
    const text = themeFileText([dusk, dawn]);
    expect(JSON.parse(text)).toEqual([dusk, cleanTheme(dawn)]);
    expect(text.endsWith("\n")).toBe(true);
    const both = importCandidate("pair.json", text, "themes", []);
    expect(both.check).toEqual({ valid: true, count: 2, issues: [] });
    expect(both.themes?.themes).toEqual([dusk, cleanTheme(dawn)]);
  });
});

describe("saves", () => {
  const document: ThemesDocument = { themes: [deepSea, paper], devices: {} };

  it("replaces a theme in place or adds it at the end", () => {
    const renamed = { ...deepSea, name: "Deeper" };
    expect(upsertTheme(document, renamed, "deepSea").themes).toEqual([renamed, paper]);
    expect(upsertTheme(document, reef, null).themes).toEqual([deepSea, paper, reef]);
    expect(upsertTheme({}, reef, null)).toEqual({ themes: [reef] });
    expect(ThemesDocument.safeParse(upsertTheme(document, reef, null)).success).toBe(true);
  });

  it("refuses a new theme whose id another browser took meanwhile", () => {
    const mine = { ...deepSea, name: "My deep sea" };
    expect(() => upsertTheme(document, mine, null)).toThrow("Another theme now has the id deepSea");
  });

  it("refuses to replace a version saved elsewhere", () => {
    const renamed = { ...deepSea, name: "Deeper" };
    // The stored theme is the one the draft opened from, key order aside.
    const opened = { colors: deepSea.colors, ...deepSea };
    expect(upsertTheme(document, renamed, "deepSea", opened).themes).toEqual([renamed, paper]);
    const newer = { ...deepSea, colors: { "surface.panel": "#000000" } };
    expect(() => upsertTheme({ themes: [newer, paper] }, renamed, "deepSea", deepSea)).toThrow(
      "Deeper changed in another browser",
    );
    // A theme deleted meanwhile comes back.
    expect(upsertTheme({ themes: [paper] }, renamed, "deepSea", deepSea).themes).toEqual([
      paper,
      renamed,
    ]);
  });

  it("removes a theme and keeps devices", () => {
    expect(removeTheme(document, "deepSea")).toEqual({ themes: [paper], devices: {} });
    expect(childThemes([deepSea, reef], "deepSea")).toEqual([reef]);
  });

  it("moves this device off a deleted theme", () => {
    const library = savedThemeLibrary([deepSea, reef]);
    const selection = { darkTheme: "reef", lightTheme: TMUXDE_LIGHT_ID, terminalTheme: "reef" };
    expect(selectionAfterDelete(selection, reef, library)).toEqual({
      darkTheme: "deepSea",
      terminalTheme: "tmuxde",
    });
    // A parent of the other scheme is no use. The tmuxde theme takes over.
    expect(
      selectionAfterDelete(
        { ...selection, darkTheme: "deepSea" },
        { ...deepSea, extends: TMUXDE_LIGHT_ID },
        library,
      ),
    ).toEqual({ darkTheme: TMUXDE_DARK_ID });
    expect(
      selectionAfterDelete(
        { ...selection, darkTheme: "nord", terminalTheme: "tmuxde" },
        reef,
        library,
      ),
    ).toBeNull();
  });
});

describe("themesFailureToast", () => {
  it("tells the failure under the id of the sync toast for it", () => {
    expect(themesFailureToast("conflict", "Themes changed in another browser")).toEqual({
      title: "Themes changed in another browser. Your change is not saved. Try again.",
      id: documentToastId("themes", "conflict"),
    });
    const changed = "Deep Sea changed in another browser. Your change is not saved.";
    expect(themesFailureToast("invalid", changed)).toEqual({
      title: changed,
      id: documentToastId("themes", "error"),
    });
    expect(themesFailureToast("error", null)).toEqual({
      title: "Couldn't save the themes file.",
      id: documentToastId("themes", "error"),
    });
    // Each document has its own error toast, and themes is not settings.
    expect(documentToastId("themes", "invalid")).not.toBe(documentToastId("settings", "invalid"));
  });
});
