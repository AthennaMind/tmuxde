import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThemeEntry, ThemesDocument } from "@/protocol";
import { openThemeBuilder, resetSettingsViewForTests } from "@/features/settings/settingsViewStore";
import { TMUXDE_DARK_ID, TMUXDE_LIGHT_ID } from "@/features/theming/builtinThemes";
import { THEME_DRAFT_KEY, cleanTheme, storedDraftText } from "@/features/theming/themeDraft";
import { withFont, withLayout } from "@/features/theming/themeEditing";
import {
  applyThemesDocument,
  resetThemingForTests,
  setPreviewTheme,
  useThemingStore,
} from "@/features/theming/themingStore";
import {
  THEME_BUILDER_TAB,
  TERMINAL_TAB,
  useMainTabsStore,
} from "@/features/workspace/mainTabsStore";
import { THEME_BUILDER_KEY } from "./builderSession";
import { appPreview, createBuilderPreview } from "./builderPreview";
import {
  COALESCE_MS,
  HISTORY_LIMIT,
  adoptStoredSession,
  resetThemeBuilderForTests,
  useThemeBuilderStore,
  writeNow,
} from "./themeBuilderStore";

const documents = vi.hoisted(() => ({
  writes: [] as ((document: ThemesDocument) => ThemesDocument)[],
  options: [] as unknown[],
  outcome: "saved" as "saved" | "error",
}));

vi.mock("@/features/connection/userDocumentsApi", () => ({
  getUserDocument: vi.fn(),
  putUserDocument: vi.fn(),
}));

const downloads = vi.hoisted(() => ({ files: [] as { name: string; text: string }[] }));

vi.mock("@/shared/downloadText", () => ({
  downloadText: (name: string, text: string) => {
    downloads.files.push({ name, text });
  },
}));

vi.mock("@/features/settings/userDocumentsStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/settings/userDocumentsStore")>();
  return {
    ...actual,
    updateThemesDocument: (
      mutate: (document: ThemesDocument) => ThemesDocument,
      options: unknown,
    ) => {
      documents.writes.push(mutate);
      documents.options.push(options);
      return Promise.resolve(documents.outcome);
    },
    flushThemesSave: () => Promise.resolve("unchanged"),
  };
});

vi.mock("@/shared/ui/kit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/shared/ui/kit")>();
  const toast = Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  });
  return { ...actual, toast };
});

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    removeItem: (k: string) => void map.delete(k),
    setItem: (k: string, v: string) => void map.set(k, v),
  };
}

const ocean: ThemeEntry = {
  id: "ocean",
  name: "Ocean",
  scheme: "dark",
  palette: { bg: "#0b1320", text: "#d8e2f0", accent: "#4fa3ff" },
  colors: { "surface.base": "$bg", text: "$text", brand: "$accent" },
};

let storage: Storage;
const store = () => useThemeBuilderStore.getState();
const draft = (scheme: "dark" | "light" = store().active) => store().drafts[scheme];
const setAccent = (value: string) => (theme: ThemeEntry) => ({
  ...theme,
  seeds: { ...theme.seeds, accent: value },
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-09T10:00:00Z"));
  storage = memoryStorage();
  vi.stubGlobal("localStorage", storage);
  resetThemingForTests();
  resetSettingsViewForTests();
  useMainTabsStore.setState({ tabs: [], order: [], active: TERMINAL_TAB });
  documents.writes = [];
  downloads.files = [];
  documents.options = [];
  documents.outcome = "saved";
  resetThemeBuilderForTests();
});

afterEach(() => {
  resetThemeBuilderForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("history", () => {
  it("joins edits with one key inside the window into one step", () => {
    store().open({ kind: "new" });
    store().edit("dark", setAccent("#101010"), "accent");
    vi.advanceTimersByTime(COALESCE_MS - 50);
    store().edit("dark", setAccent("#202020"), "accent");
    vi.advanceTimersByTime(COALESCE_MS - 50);
    store().edit("dark", setAccent("#303030"), "accent");
    expect(store().past).toHaveLength(1);
    // Past the window, the same key starts a new step.
    vi.advanceTimersByTime(COALESCE_MS + 1);
    store().edit("dark", setAccent("#404040"), "accent");
    expect(store().past).toHaveLength(2);
    // Another key, or none, is always a new step.
    store().edit("dark", setAccent("#505050"), "other");
    store().edit("dark", setAccent("#606060"));
    store().edit("dark", setAccent("#707070"));
    expect(store().past).toHaveLength(5);
  });

  it("undoes a whole drag at once and redoes it", () => {
    store().open({ kind: "new" });
    const blank = draft()!.theme;
    for (const value of ["#111111", "#222222", "#333333"]) {
      store().edit("dark", setAccent(value), "accent");
      vi.advanceTimersByTime(16);
    }
    store().undo();
    expect(draft()!.theme).toEqual(blank);
    expect(store().future).toHaveLength(1);
    store().redo();
    expect(draft()!.theme.seeds?.accent).toBe("#333333");
    expect(store().future).toHaveLength(0);
  });

  it("drops redo on a new edit and keeps at most 100 steps", () => {
    store().open({ kind: "new" });
    store().edit("dark", setAccent("#111111"));
    store().undo();
    store().edit("dark", setAccent("#222222"));
    expect(store().future).toEqual([]);
    for (let index = 0; index < HISTORY_LIMIT + 10; index += 1) {
      store().edit("dark", setAccent(`#${String(index).padStart(6, "0")}`));
    }
    expect(store().past).toHaveLength(HISTORY_LIMIT);
  });

  it("ignores an edit that changes nothing and never moves a draft to the other scheme", () => {
    store().open({ kind: "new" });
    store().edit("dark", (theme) => theme);
    expect(store().past).toHaveLength(0);
    store().edit("dark", (theme) => ({ ...theme, scheme: "light" }));
    expect(draft("dark")!.theme.scheme).toBe("dark");
    expect(draft("light")).toBeUndefined();
  });
});

describe("open", () => {
  it("keeps a target it holds and asks before it drops unsaved work", () => {
    applyThemesDocument({ themes: [ocean] });
    expect(store().open({ kind: "theme", themeId: "ocean" })).toBe("opened");
    expect(store().open({ kind: "theme", themeId: "ocean" })).toBe("kept");
    store().edit("dark", setAccent("#123456"));
    expect(store().open({ kind: "theme", themeId: "nord" })).toBe("pending");
    expect(draft()!.savedId).toBe("ocean");
    store().cancelPending();
    expect(store().pending).toBeNull();
    store().open({ kind: "theme", themeId: "nord" });
    store().confirmPending();
    expect(draft()!.theme.extends).toBe("nord");
    expect(store().past).toEqual([]);
  });

  it("opens what Settings and the commands ask for", () => {
    openThemeBuilder({ kind: "new" });
    expect(draft()!.theme.name).toBe("New theme");
    expect(store().openPanels).toEqual(["start"]);
    expect(useMainTabsStore.getState().active).toBe(THEME_BUILDER_TAB);
    expect(useMainTabsStore.getState().tabs).toEqual([
      { kind: "themeBuilder", id: THEME_BUILDER_TAB, name: "New theme" },
    ]);
    store().rename("Sea");
    expect(draft()!.theme.id).toBe("sea");
    expect(useMainTabsStore.getState().tabs[0]).toMatchObject({ name: "Sea", unsaved: true });
  });
});

describe("pairs", () => {
  it("makes a linked pair and keeps the ids in step", () => {
    applyThemesDocument({ themes: [ocean] });
    store().open({ kind: "theme", themeId: "ocean" });
    expect(store().makePair()).toEqual({ scheme: "light", unresolved: expect.any(Number) });
    expect(store().linked).toBe(true);
    expect(draft("light")!.theme).toMatchObject({
      id: "oceanLight",
      scheme: "light",
      pair: "ocean",
    });
    expect(draft("dark")!.theme.pair).toBe("oceanLight");

    // A new side follows its name, and the saved side follows it.
    store().setActiveScheme("light");
    store().rename("Ocean Day");
    expect(draft("light")!.theme.id).toBe("oceanDay");
    expect(draft("dark")!.theme.pair).toBe("oceanDay");

    // The new side leaves with the link unless it shows.
    store().setActiveScheme("dark");
    store().unlinkPair();
    expect(store().linked).toBe(false);
    expect(draft("light")).toBeUndefined();
    expect(draft("dark")!.theme.pair).toBeUndefined();
    store().undo();
    expect(store().linked).toBe(true);
    expect(draft("light")!.theme.id).toBe("oceanDay");
  });

  it("pairs with a saved theme of the other scheme", () => {
    const day: ThemeEntry = { id: "day", name: "Day", scheme: "light" };
    applyThemesDocument({ themes: [ocean, day] });
    store().open({ kind: "theme", themeId: "ocean" });
    expect(store().makePair({ with: "ocean" })).toBeNull();
    expect(store().makePair({ with: TMUXDE_LIGHT_ID })).toBeNull();
    store().makePair({ with: "day" });
    expect(draft("light")!.savedId).toBe("day");
    expect(draft("light")!.theme.pair).toBe("ocean");
  });

  it("never takes a saved theme from its partner", () => {
    const dusk: ThemeEntry = { id: "dusk", name: "Dusk", scheme: "dark", pair: "dawn" };
    const dawn: ThemeEntry = { id: "dawn", name: "Dawn", scheme: "light", pair: "dusk" };
    applyThemesDocument({ themes: [ocean, dusk, dawn] });
    store().open({ kind: "theme", themeId: "ocean" });
    expect(store().makePair({ with: "dawn" })).toBeNull();
    expect(draft("light")).toBeUndefined();
  });

  it("drops the pair of a stored partner on delete after Unpair", async () => {
    const dusk: ThemeEntry = { id: "dusk", name: "Dusk", scheme: "dark", pair: "dawn" };
    const dawn: ThemeEntry = { id: "dawn", name: "Dawn", scheme: "light", pair: "dusk" };
    applyThemesDocument({ themes: [dusk, dawn] });
    store().open({ kind: "theme", themeId: "dusk" });
    expect(store().linked).toBe(true);
    store().unlinkPair();
    await expect(store().remove()).resolves.toBe("deleted");
    const written = documents.writes[0]!({ themes: [dusk, dawn] }).themes!;
    expect(written).toEqual([{ id: "dawn", name: "Dawn", scheme: "light" }]);
  });
});

describe("pair wide edits", () => {
  const codeSize = (size: number) => (theme: ThemeEntry) => withFont(theme, "code", "size", size);

  it("applies type and layout to both sides of a linked pair, each edit one step", () => {
    applyThemesDocument({ themes: [ocean] });
    store().open({ kind: "theme", themeId: "ocean" });
    store().makePair();
    const steps = store().past.length;
    store().editShared(codeSize(14), "font:code:size");
    vi.advanceTimersByTime(COALESCE_MS - 100);
    store().editShared(codeSize(15), "font:code:size");
    expect(draft("dark")!.theme.fonts?.code?.size).toBe(15);
    expect(draft("light")!.theme.fonts?.code?.size).toBe(15);
    expect(store().past).toHaveLength(steps + 1);

    store().setActiveScheme("light");
    store().editShared((theme) => withLayout(theme, "radius", 0));
    expect(draft("dark")!.theme.layout?.radius).toBe(0);
    expect(draft("light")!.theme.layout?.radius).toBe(0);
    expect(store().past).toHaveLength(steps + 2);
    store().undo();
    expect(draft("dark")!.theme.layout?.radius).toBeUndefined();
    expect(draft("light")!.theme.layout?.radius).toBeUndefined();
    // Colors stay per scheme.
    store().edit("light", setAccent("#224488"));
    expect(draft("dark")!.theme.seeds?.accent).toBeUndefined();
  });

  it("changes only the active draft without a linked pair", () => {
    applyThemesDocument({ themes: [ocean] });
    store().open({ kind: "theme", themeId: "ocean" });
    store().makePair();
    store().unlinkPair();
    store().editShared(codeSize(16));
    expect(draft("dark")!.theme.fonts?.code?.size).toBe(16);
    expect(draft("light")).toBeUndefined();
  });

  it("exports a linked pair in one file and one theme alone", () => {
    applyThemesDocument({ themes: [ocean] });
    store().open({ kind: "theme", themeId: "ocean" });
    store().exportTheme();
    expect(downloads.files.at(-1)?.name).toBe("tmuxde-theme-ocean.json");
    expect(JSON.parse(downloads.files.at(-1)!.text)).toEqual(cleanTheme(ocean));

    store().makePair();
    store().setActiveScheme("light");
    store().exportTheme();
    const file = downloads.files.at(-1)!;
    expect(file.name).toBe("tmuxde-theme-ocean-oceanLight.json");
    const list = JSON.parse(file.text) as ThemeEntry[];
    expect(list.map((theme) => [theme.id, theme.pair])).toEqual([
      ["ocean", "oceanLight"],
      ["oceanLight", "ocean"],
    ]);
  });
});

describe("palette keys across child themes", () => {
  const base: ThemeEntry = {
    id: "base",
    name: "Base",
    scheme: "dark",
    palette: { bg: "#0b1320", brand2: "#3366ff", line: "#333333" },
    colors: { brand: "$brand2" },
  };
  const kid: ThemeEntry = {
    id: "kid",
    name: "Kid",
    scheme: "dark",
    extends: "base",
    colors: { "focus.ring": "$brand2/50" },
  };
  const grand: ThemeEntry = {
    id: "grand",
    name: "Grand",
    scheme: "dark",
    extends: "kid",
    terminal: { blue: "$brand2" },
  };

  it("renames a key here and in saved themes based on it, in the save's one write", async () => {
    applyThemesDocument({ themes: [base, kid, grand] });
    store().open({ kind: "theme", themeId: "base" });
    store().editPaletteKey("dark", { kind: "rename", from: "brand2", to: "brand" });
    expect(draft()!.theme.colors).toEqual({ brand: "$brand" });
    expect(draft()!.paletteEdits).toHaveLength(1);
    store().undo();
    expect(draft()!.paletteEdits).toBeUndefined();
    store().redo();

    await expect(store().save()).resolves.toBe("saved");
    expect(documents.writes).toHaveLength(1);
    const written = documents.writes[0]!({ themes: [base, kid, grand] }).themes!;
    expect(written[0]!.palette).toEqual({ bg: "#0b1320", brand: "#3366ff", line: "#333333" });
    expect(written[1]!.colors).toEqual({ "focus.ring": "$brand/50" });
    expect(written[2]!.terminal).toEqual({ blue: "$brand" });
    // Saved: the edit is done.
    expect(draft()!.paletteEdits).toBeUndefined();
  });

  it("deletes a key and points the children's uses as chosen", async () => {
    applyThemesDocument({ themes: [base, kid, grand] });
    store().open({ kind: "theme", themeId: "base" });
    store().editPaletteKey("dark", { kind: "remove", key: "brand2", to: "line" });
    expect(draft()!.theme.palette).toEqual({ bg: "#0b1320", line: "#333333" });
    expect(draft()!.theme.colors).toEqual({ brand: "$line" });
    await expect(store().save()).resolves.toBe("saved");
    const written = documents.writes[0]!({ themes: [base, kid, grand] }).themes!;
    expect(written[1]!.colors).toEqual({ "focus.ring": "$line/50" });
    expect(written[2]!.terminal).toEqual({ blue: "$line" });
  });

  it("drops the edits on discard, so the children stay", () => {
    applyThemesDocument({ themes: [base, kid] });
    store().open({ kind: "theme", themeId: "base" });
    store().editPaletteKey("dark", { kind: "rename", from: "brand2", to: "brand" });
    store().discard();
    expect(draft()!.theme).toEqual(cleanTheme(base));
    expect(draft()!.paletteEdits).toBeUndefined();
  });
});

describe("save", () => {
  it("writes a pair in one write and uses it on this device", async () => {
    applyThemesDocument({ themes: [ocean] });
    store().open({ kind: "theme", themeId: "ocean" });
    store().makePair();
    store().edit("dark", setAccent("#4488ff"));

    await expect(store().save()).resolves.toBe("saved");
    expect(documents.writes).toHaveLength(1);
    const written = documents.writes[0]!({ themes: [ocean] }).themes!;
    expect(written.map((theme) => [theme.id, theme.pair])).toEqual([
      ["ocean", "oceanLight"],
      ["oceanLight", "ocean"],
    ]);
    expect(written[0]!.seeds?.accent).toBe("#4488ff");
    expect(useThemingStore.getState().selection).toMatchObject({
      darkTheme: "ocean",
      lightTheme: "oceanLight",
    });
    // Saved: both drafts know their saved ids, and history starts over.
    expect(draft("light")!.savedId).toBe("oceanLight");
    expect(store().past).toEqual([]);
  });

  it("asks before it replaces a version saved elsewhere or drops broken parts", async () => {
    applyThemesDocument({ themes: [ocean] });
    store().open({ kind: "theme", themeId: "ocean" });
    store().edit("dark", setAccent("#4488ff"));
    applyThemesDocument({ themes: [{ ...ocean, name: "Ocean elsewhere" }] });
    await expect(store().save()).resolves.toBe("confirmOverwrite");
    expect(documents.writes).toHaveLength(0);

    applyThemesDocument({ themes: [ocean] }, [{ severity: "error", message: "Bad part." }]);
    await expect(store().save()).resolves.toBe("confirmRepair");
    await expect(store().save({ repair: true })).resolves.toBe("saved");
    expect(documents.options).toEqual([{ repair: true }]);
  });

  it("takes the version saved elsewhere on discard, so the next edit is no conflict", async () => {
    applyThemesDocument({ themes: [ocean] });
    store().open({ kind: "theme", themeId: "ocean" });
    store().edit("dark", setAccent("#4488ff"));
    const newer = { ...ocean, name: "Ocean elsewhere" };
    applyThemesDocument({ themes: [newer] });
    store().discard();
    expect(draft()!.theme).toEqual(cleanTheme(newer));
    expect(draft()!.origin).toEqual(cleanTheme(newer));
    store().edit("dark", setAccent("#112233"));
    await expect(store().save()).resolves.toBe("saved");
    const written = documents.writes[0]!({ themes: [newer] }).themes!;
    expect(written[0]).toMatchObject({ name: "Ocean elsewhere", seeds: { accent: "#112233" } });
  });

  it("refuses a draft with errors and reports a failed write", async () => {
    store().open({ kind: "new" });
    store().rename("");
    await expect(store().save()).resolves.toBe("invalid");
    store().rename("Fine");
    documents.outcome = "error";
    await expect(store().save()).resolves.toBe("failed");
    expect(draft()!.savedId).toBeNull();
  });
});

describe("preview on the app", () => {
  const selection = { darkTheme: TMUXDE_DARK_ID, lightTheme: TMUXDE_LIGHT_ID };

  it("shows the active draft only while its scheme is on screen and the toggle is on", () => {
    applyThemesDocument({ themes: [ocean] });
    store().open({ kind: "theme", themeId: "ocean" });
    const session = { drafts: store().drafts, active: store().active, linked: store().linked };
    const input = {
      session,
      previewOnApp: true,
      screen: "dark" as const,
      themes: [ocean],
      selection,
    };
    const entry = appPreview(input);
    expect(entry?.id).toBe("ocean");
    // The same object while the draft is the same, so the app does not repaint.
    expect(appPreview(input)).toBe(entry);
    expect(appPreview({ ...input, screen: "light" })).toBeNull();
    expect(appPreview({ ...input, previewOnApp: false })).toBeNull();
    // The saved theme in use, unchanged, shows without a preview.
    expect(appPreview({ ...input, selection: { ...selection, darkTheme: "ocean" } })).toBeNull();
  });

  it("applies at most once a frame, restores at once and leaves other previews alone", () => {
    const frames: (() => void)[] = [];
    const show = createBuilderPreview((run) => {
      frames.push(run);
      return () => frames.splice(frames.indexOf(run), 1);
    });
    const first = cleanTheme({ ...ocean, name: "One" });
    const second = cleanTheme({ ...ocean, name: "Two" });
    show(first);
    show(second);
    expect(frames).toHaveLength(1);
    expect(useThemingStore.getState().preview).toBeNull();
    frames.shift()!();
    expect(useThemingStore.getState().preview).toBe(second);

    show(null);
    expect(useThemingStore.getState().preview).toBeNull();

    // A preview another owner set stays.
    const other = cleanTheme({ ...ocean, id: "other", name: "Other" });
    show(first);
    frames.shift()!();
    setPreviewTheme(other);
    show(null);
    expect(useThemingStore.getState().preview).toBe(other);
  });
});

describe("stored session", () => {
  it("brings unsaved work back after a reload", () => {
    applyThemesDocument({ themes: [ocean] });
    store().open({ kind: "theme", themeId: "ocean" });
    store().makePair();
    store().edit("dark", setAccent("#4488ff"));
    vi.advanceTimersByTime(1000);
    expect(storage.getItem(THEME_BUILDER_KEY)).not.toBeNull();
    const before = store().drafts;

    resetThemeBuilderForTests();
    expect(store().drafts).toEqual(before);
    expect(store().linked).toBe(true);
    expect(store().past).toEqual([]);
  });

  it("takes over a draft the old editor left, once", () => {
    const theme = { id: "imported", name: "Imported", scheme: "light" as const };
    storage.setItem(
      THEME_DRAFT_KEY,
      storedDraftText(
        { theme: { ...theme, seeds: { accent: "#ff0000" } }, savedId: null, origin: theme },
        "",
      ),
    );
    resetThemeBuilderForTests();
    expect(store().active).toBe("light");
    expect(draft("light")!.theme.seeds).toEqual({ accent: "#ff0000" });
    expect(storage.getItem(THEME_DRAFT_KEY)).toBeNull();
    expect(storage.getItem(THEME_BUILDER_KEY)).not.toBeNull();
  });

  it("takes a session another tab stored only while it has no unsaved work", () => {
    applyThemesDocument({ themes: [ocean] });
    // The other tab's unsaved work on Ocean, as it stores it.
    store().open({ kind: "theme", themeId: "ocean" });
    store().edit("dark", setAccent("#4488ff"));
    writeNow();
    const other = storage.getItem(THEME_BUILDER_KEY);
    store().closeSession();

    // This tab holds nothing unsaved, so it takes the other tab's session.
    expect(adoptStoredSession(other)).toBe(true);
    expect(draft()!.theme.seeds?.accent).toBe("#4488ff");
    expect(store().past).toEqual([]);
    // Taken, not written back.
    vi.advanceTimersByTime(1000);
    expect(storage.getItem(THEME_BUILDER_KEY)).toBeNull();
    // Opening another theme now asks first.
    expect(store().open({ kind: "new" })).toBe("pending");

    // With unsaved work of its own, a tab keeps it.
    store().cancelPending();
    store().edit("dark", setAccent("#000000"));
    expect(adoptStoredSession(other)).toBe(false);
    expect(draft()!.theme.seeds?.accent).toBe("#000000");
  });

  it("forgets the session when it closes", () => {
    store().open({ kind: "new" });
    writeNow();
    expect(storage.getItem(THEME_BUILDER_KEY)).not.toBeNull();
    store().closeSession();
    expect(store().drafts).toEqual({});
    expect(storage.getItem(THEME_BUILDER_KEY)).toBeNull();
  });
});
