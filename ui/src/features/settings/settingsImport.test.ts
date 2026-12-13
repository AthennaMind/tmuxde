import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { USER_DOCUMENT_MAX_BYTES } from "@/protocol";
import type { ThemeEntry } from "@/protocol";
import {
  checkUserDocument,
  detectDocumentName,
  importCandidate,
  importMessage,
  mergeThemes,
  readImportFile,
} from "./settingsImport";

// The hub's own fixtures. What the hub accepts must check as valid here,
// and what it refuses must not.
const fixture = (name: string): unknown =>
  JSON.parse(
    fs.readFileSync(new URL(`../../protocol/fixtures/http/${name}`, import.meta.url), "utf8"),
  );

const invalid = (name: string) => fixture(name) as { reason: string; document: unknown }[];

describe("checkUserDocument", () => {
  it("accepts the hub fixtures and counts their entries", () => {
    const settings = fixture("user-settings.json") as Record<string, unknown>;
    const keybindings = fixture("user-keybindings.json") as unknown[];
    const settingsCheck = checkUserDocument("settings", JSON.stringify(settings));
    expect(settingsCheck).toMatchObject({ valid: true, count: Object.keys(settings).length });
    const keybindingsCheck = checkUserDocument("keybindings", JSON.stringify(keybindings));
    expect(keybindingsCheck).toMatchObject({ valid: true, count: keybindings.length });
    // No entry the hub keeps is ignored here. Only unknown commands warn.
    expect(keybindingsCheck.issues.filter((issue) => issue.severity === "error")).toEqual([]);
  });

  it.each(invalid("user-settings.invalid.json").map((entry) => [entry.reason, entry] as const))(
    "refuses settings: %s",
    (_, entry) => {
      const check = checkUserDocument("settings", JSON.stringify(entry.document));
      expect(check.valid).toBe(false);
      expect(check.issues.some((issue) => issue.severity === "error")).toBe(true);
    },
  );

  it.each(invalid("user-keybindings.invalid.json").map((entry) => [entry.reason, entry] as const))(
    "refuses keybindings: %s",
    (_, entry) => {
      const check = checkUserDocument("keybindings", JSON.stringify(entry.document));
      expect(check.valid).toBe(false);
      expect(check.issues.some((issue) => issue.severity === "error")).toBe(true);
    },
  );

  it("accepts the themes fixture and counts its themes", () => {
    const themes = fixture("user-themes.json") as { themes: unknown[] };
    expect(checkUserDocument("themes", JSON.stringify(themes))).toEqual({
      valid: true,
      count: themes.themes.length,
      issues: [],
    });
  });

  it.each(invalid("user-themes.invalid.json").map((entry) => [entry.reason, entry] as const))(
    "refuses themes: %s",
    (_, entry) => {
      const text = JSON.stringify(entry.document);
      const check = checkUserDocument("themes", text);
      expect(check.valid).toBe(false);
      expect(check.issues.some((issue) => issue.severity === "error")).toBe(true);
      // The themes import refuses it too.
      expect(importCandidate("t.json", text, "themes").check.valid).toBe(false);
    },
  );

  it("reports broken JSON with the parser's reason", () => {
    const check = checkUserDocument("settings", '{"terminal.theme": ');
    expect(check).toMatchObject({ valid: false, count: 0 });
    expect(check.issues[0]?.message).toMatch(/^Not valid JSON/);
  });

  it("keeps a wrong value valid and says the default applies", () => {
    const check = checkUserDocument("settings", JSON.stringify({ "terminal.fontWeight": 450 }));
    expect(check.valid).toBe(true);
    expect(check.issues).toEqual([
      expect.objectContaining({ severity: "error", path: "terminal.fontWeight" }),
    ]);
    expect(check.issues[0]?.message).toMatch(/default applies/);
  });

  it("warns on unknown commands with the entry path", () => {
    const check = checkUserDocument(
      "keybindings",
      JSON.stringify([{ key: "ctrl+j", command: "future.command" }]),
    );
    expect(check.valid).toBe(true);
    expect(check.issues).toEqual([
      { severity: "warning", path: "[0].command", message: "Unknown command future.command" },
    ]);
  });

  it("takes what the hub takes and says why the hub refuses the rest", () => {
    // Any JSON args and two names for one modifier pass on both sides.
    const accepted = checkUserDocument(
      "keybindings",
      JSON.stringify([
        { key: "ctrl+k", command: "dictation.toggle", args: 3 },
        { key: "mod+ctrl+j", command: "views.close", args: null },
      ]),
    );
    expect(accepted).toEqual({ valid: true, count: 2, issues: [] });
    // The hub refuses this one, so the whole file is not saved.
    const refused = checkUserDocument(
      "keybindings",
      JSON.stringify([{ key: "ctrl+plus", command: "dictation.toggle" }]),
    );
    expect(refused.valid).toBe(false);
    expect(refused.issues[0]?.message).not.toMatch(/ignored/);
  });

  it("refuses text over the hub's body limit", () => {
    const text = JSON.stringify({ "x.y": "a".repeat(USER_DOCUMENT_MAX_BYTES) });
    const check = checkUserDocument("settings", text);
    expect(check.valid).toBe(false);
    expect(check.issues[0]?.message).toMatch(/256 KB/);
  });
});

describe("import", () => {
  it("tells the documents apart by shape", () => {
    expect(detectDocumentName("{}")).toBe("settings");
    expect(detectDocumentName("[]")).toBe("keybindings");
    expect(detectDocumentName("null")).toBeNull();
    expect(detectDocumentName("1")).toBeNull();
    expect(detectDocumentName("{")).toBeNull();
  });

  it.each([
    ['{"themes": []}', "themes"],
    ['{"devices": {}}', "themes"],
    ['{"id": "deepSea", "name": "Deep Sea", "scheme": "dark"}', "themes"],
    ['{"scheme": "dark"}', "themes"],
    ['[{"id": "deepSea", "name": "Deep Sea", "scheme": "dark"}]', "themes"],
    ['{"appearance.theme": "dark"}', "settings"],
    ['{"theme": "dark"}', "settings"],
    ['[{"key": "ctrl+b", "command": "sidebar.toggle"}]', "keybindings"],
    ['[{"id": "deepSea", "command": "sidebar.toggle"}]', "keybindings"],
    ['[{"id": "deepSea", "scheme": "dark"}, {"key": "ctrl+b"}]', "keybindings"],
  ])("detects %s as %s", (text, name) => {
    expect(detectDocumentName(text)).toBe(name);
  });

  it("builds a candidate with the file name and the check", () => {
    const text = JSON.stringify([{ key: "ctrl+shift+b", command: "sidebar.toggle" }]);
    expect(importCandidate("tmuxde-keybindings.json", text)).toEqual({
      fileName: "tmuxde-keybindings.json",
      name: "keybindings",
      text,
      check: { valid: true, count: 1, issues: [] },
    });
  });

  it("explains a file that is neither document", () => {
    const other = importCandidate("notes.json", '"text"');
    expect(other).toMatchObject({ name: null, check: { valid: false, count: 0 } });
    expect(other.check.issues[0]?.message).toMatch(
      /settings object, a keybindings array or themes/,
    );
    const broken = importCandidate("broken.json", "[{");
    expect(broken.check.issues[0]?.message).toMatch(/^Not valid JSON/);
  });

  it("does not read a file over the limit", async () => {
    let read = false;
    const big = await readImportFile({
      name: "big.json",
      size: USER_DOCUMENT_MAX_BYTES + 1,
      text: async () => {
        read = true;
        return "{}";
      },
    });
    expect(read).toBe(false);
    expect(big).toMatchObject({ name: null, check: { valid: false } });
    const small = await readImportFile({ name: "s.json", size: 2, text: async () => "{}" });
    expect(small).toMatchObject({ name: "settings", check: { valid: true, count: 0 } });
  });
});

describe("import limited to keybindings", () => {
  const KEYBINDINGS = JSON.stringify([{ key: "ctrl+shift+b", command: "sidebar.toggle" }]);

  it("refuses a settings file and says where it goes", () => {
    const candidate = importCandidate("tmuxde-settings.json", "{}", "keybindings");
    expect(candidate).toEqual({
      fileName: "tmuxde-settings.json",
      name: null,
      other: "settings",
      text: "{}",
      check: { valid: false, count: 0, issues: [] },
    });
    expect(importMessage(candidate, "keybindings")).toEqual({
      title: "Unable to import tmuxde-settings.json",
      description:
        "This is a settings file. Import it in Settings files below, or choose a keybindings file. Nothing was changed.",
    });
  });

  it("refuses a settings file read from disk", async () => {
    const candidate = await readImportFile(
      { name: "s.json", size: 2, text: async () => "{}" },
      "keybindings",
    );
    expect(candidate).toMatchObject({ name: null, other: "settings", check: { valid: false } });
  });

  it("asks for a keybindings file when the file is neither", () => {
    const other = importCandidate("notes.json", '"text"', "keybindings");
    expect(other.other).toBeUndefined();
    expect(other.check.issues).toEqual([
      { severity: "error", message: "Expected a keybindings array." },
    ]);
    expect(importMessage(other, "keybindings").description).toBe(
      "Choose a keybindings file exported from this page. Nothing was changed.",
    );
  });

  it("takes a keybindings file as without the limit", () => {
    const candidate = importCandidate("tmuxde-keybindings.json", KEYBINDINGS, "keybindings");
    expect(candidate).toEqual(importCandidate("tmuxde-keybindings.json", KEYBINDINGS));
    expect(importMessage(candidate, "keybindings")).toEqual({
      title: "Import keybindings?",
      description:
        "tmuxde-keybindings.json has 1 entry. It replaces your keybindings on every browser.",
    });
  });

  it("keeps the open import for either file", () => {
    const settings = importCandidate("tmuxde-settings.json", "{}");
    expect(settings).toMatchObject({ name: "settings", check: { valid: true } });
    expect(importMessage(settings).title).toBe("Import settings?");
    expect(importMessage(importCandidate("notes.json", "1")).description).toBe(
      "Choose a settings, keybindings or themes file exported from this page. Nothing was changed.",
    );
  });
});

const theme = (id: string, extra: Partial<ThemeEntry> = {}): ThemeEntry => ({
  id,
  name: id,
  scheme: "dark",
  ...extra,
});

describe("themes import", () => {
  const device = {
    name: "Pixel",
    mode: "dark",
    darkTheme: "deepSea",
    lightTheme: "tmuxdeLight",
    updatedAt: "2026-12-08T21:00:00Z",
  };

  it("takes a whole themes file and leaves its devices out", () => {
    const text = JSON.stringify({
      themes: [theme("deepSea"), theme("paper", { scheme: "light" })],
      devices: { "3f9a0c1d2e4b5a69": device },
    });
    const candidate = importCandidate("tmuxde-themes.json", text, undefined, ["deepSea", "nord"]);
    expect(candidate).toMatchObject({
      name: "themes",
      check: { valid: true, count: 2, issues: [] },
      themes: {
        themes: [theme("deepSea"), theme("paper", { scheme: "light" })],
        replaced: ["deepSea"],
        devices: true,
      },
    });
    expect(importMessage(candidate)).toEqual({
      title: "Import themes?",
      description:
        "tmuxde-themes.json has 2 themes. It replaces your theme deepSea, which has the same id. Themes sync to every browser. Device choices in the file are left out.",
    });
  });

  it("says a themes import drops the parts of the stored file the hub refuses", () => {
    const candidate = importCandidate("deep-sea.json", JSON.stringify(theme("deepSea")));
    expect(importMessage(candidate, "themes", 2).description).toBe(
      "deep-sea.json has 1 theme. Themes sync to every browser. Your themes file on the server has parts the hub refuses, listed below. The import writes the file without them.",
    );
    // Other documents replace their file whole, and an invalid file is never imported.
    const settings = importCandidate("s.json", JSON.stringify({ "terminal.fontSize": 14 }));
    expect(importMessage(settings, undefined, 2).description).not.toContain("hub refuses");
  });

  it("takes one theme object", () => {
    const candidate = importCandidate("deep-sea.json", JSON.stringify(theme("deepSea")));
    expect(candidate).toMatchObject({
      name: "themes",
      check: { valid: true, count: 1 },
      themes: { themes: [theme("deepSea")], replaced: [], devices: false },
    });
    expect(importMessage(candidate).description).toBe(
      "deep-sea.json has 1 theme. Themes sync to every browser.",
    );
  });

  it("takes a list of themes and names every replaced id", () => {
    const text = JSON.stringify([theme("a"), theme("b"), theme("c"), theme("d")]);
    const candidate = importCandidate("pack.json", text, "themes", ["a", "b", "c"]);
    expect(candidate.themes?.replaced).toEqual(["a", "b", "c"]);
    expect(importMessage(candidate, "themes").description).toBe(
      "pack.json has 4 themes. It replaces your themes a, b and c, which have the same ids. Themes sync to every browser.",
    );
  });

  it("reports the path of an invalid theme", () => {
    const bad = JSON.stringify({ ...theme("deepSea"), scheme: "dim" });
    const single = importCandidate("t.json", bad);
    expect(single.check).toMatchObject({ valid: false, count: 0 });
    expect(single.check.issues.map((issue) => issue.path)).toEqual(["scheme"]);
    const list = importCandidate("t.json", JSON.stringify([theme("a"), theme("a")]));
    expect(list.check.valid).toBe(false);
    expect(list.check.issues.map((issue) => issue.path)).toEqual(["[1].id"]);
    expect(importMessage(list).description).toBe(
      "Fix the problems below, then import the file again. Nothing was changed.",
    );
  });

  it("refuses a merge past 64 themes, but replacing does not count", () => {
    const existing = Array.from({ length: 63 }, (_, i) => `t${i}`);
    const two = JSON.stringify([theme("new1"), theme("new2")]);
    const over = importCandidate("t.json", two, "themes", existing);
    expect(over.check.valid).toBe(false);
    expect(over.check.issues[0]?.message).toMatch(/65\. At most 64/);
    const replacing = JSON.stringify([theme("t0"), theme("new1")]);
    expect(importCandidate("t.json", replacing, "themes", existing).check.valid).toBe(true);
  });

  it("refuses a file without themes", () => {
    const empty = importCandidate("t.json", "{}", "themes");
    expect(empty).toMatchObject({ name: "themes", check: { valid: false, count: 0 } });
    expect(empty.check.issues).toEqual([
      { severity: "error", message: "The file holds no themes." },
    ]);
    const devicesOnly = importCandidate(
      "t.json",
      JSON.stringify({ devices: { "3f9a0c1d2e4b5a69": device } }),
    );
    expect(devicesOnly).toMatchObject({ name: "themes", check: { valid: false } });
  });

  it("refuses other files where only themes are taken, and says where they go", () => {
    const settings = importCandidate("tmuxde-settings.json", '{"files.wrapLines": true}', "themes");
    expect(settings).toMatchObject({ name: null, other: "settings" });
    expect(importMessage(settings, "themes").description).toBe(
      "This is a settings file. Import it with Import a file below, or choose a themes file. Nothing was changed.",
    );
    const keybindings = importCandidate("k.json", "[]", "themes");
    expect(keybindings).toMatchObject({ name: null, other: "keybindings" });
    expect(importMessage(importCandidate("n.json", "1", "themes"), "themes").description).toBe(
      "Choose a themes file exported from this page. Nothing was changed.",
    );
  });

  it("sends a themes file picked for keybindings to Settings files", () => {
    const text = JSON.stringify([theme("deepSea")]);
    const candidate = importCandidate("t.json", text, "keybindings");
    expect(candidate).toMatchObject({ name: null, other: "themes" });
    expect(importMessage(candidate, "keybindings").description).toBe(
      "This is a themes file. Import it in Settings files below, or choose a keybindings file. Nothing was changed.",
    );
  });

  it("checks a picked file against the current theme ids", async () => {
    const candidate = await readImportFile(
      { name: "t.json", size: 64, text: async () => JSON.stringify([theme("a")]) },
      "themes",
      ["a"],
    );
    expect(candidate.themes?.replaced).toEqual(["a"]);
  });
});

describe("mergeThemes", () => {
  it("replaces themes in place by id, appends new ones and keeps devices", () => {
    const devices = {
      "3f9a0c1d2e4b5a69": {
        name: "Pixel",
        mode: "dark" as const,
        darkTheme: "b",
        lightTheme: "tmuxdeLight",
        updatedAt: "2026-12-08T21:00:00Z",
      },
    };
    const merged = mergeThemes({ themes: [theme("a"), theme("b"), theme("c")], devices }, [
      theme("b", { name: "B2" }),
      theme("d"),
    ]);
    expect(merged).toEqual({
      themes: [theme("a"), theme("b", { name: "B2" }), theme("c"), theme("d")],
      devices,
    });
    expect(mergeThemes({}, [theme("a")])).toEqual({ themes: [theme("a")] });
  });
});
