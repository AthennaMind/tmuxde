import { describe, expect, it } from "vitest";
import type { ThemeEntry } from "@/protocol";
import { compileScheme, createThemeLibrary } from "@/features/theming/compileTheme";
import { contrastReport } from "@/features/theming/contrastReport";
import { CONTRAST_PAIRS } from "@/features/theming/tokenRegistry";
import { fixThemeContrast } from "./contrastFixing";
import { issueCounts, issuePanel, readRoleValue, roleGroupOf, roleLabel } from "./panelModel";

function compile(theme: ThemeEntry) {
  return compileScheme(createThemeLibrary([], theme), theme.id, theme.scheme);
}

describe("contrast fixes", () => {
  it("moves the palette entry a referring token uses", () => {
    const theme: ThemeEntry = {
      id: "dim",
      name: "Dim",
      scheme: "dark",
      palette: { muted: "#3a3a3a" },
      colors: { "text.muted": "$muted", "text.subtle": "$muted" },
    };
    const compiled = compile(theme);
    const failing = contrastReport(compiled.colors).rows.filter((row) => !row.pass);
    expect(failing.some((row) => row.foreground === "text.muted")).toBe(true);
    const fixed = fixThemeContrast(theme, compiled, CONTRAST_PAIRS);
    expect(fixed.moved).toContain("palette.muted");
    // References stay, the entry moved.
    expect(fixed.theme.colors).toEqual(theme.colors);
    expect(fixed.theme.palette!.muted).not.toBe("#3a3a3a");
    const after = contrastReport(compile(fixed.theme).colors);
    expect(after.rows.filter((row) => row.foreground === "text.muted" && !row.pass)).toEqual([]);
  });

  it("moves a pair that fails only through alpha, as the report shows it", () => {
    const theme: ThemeEntry = {
      id: "faint",
      name: "Faint",
      scheme: "dark",
      palette: { bg: "#101010", faint: "#a0a0a0" },
      colors: { "surface.base": "$bg", "text.muted": "$faint/50" },
    };
    const compiled = compile(theme);
    const pair = CONTRAST_PAIRS.find(
      (entry) => entry.foreground === "text.muted" && entry.background === "surface.base",
    )!;
    expect(contrastReport(compiled.colors, [pair]).failing).toBe(1);
    const fixed = fixThemeContrast(theme, compiled, [pair]);
    expect(fixed.moved).toEqual(["palette.faint"]);
    expect(fixed.unresolved).toEqual([]);
    expect(fixed.theme.colors!["text.muted"]).toBe("$faint/50");
    expect(contrastReport(compile(fixed.theme).colors, [pair]).failing).toBe(0);
  });

  it("moves a token's own color, and gives an unset token one", () => {
    const theme: ThemeEntry = {
      id: "raw",
      name: "Raw",
      scheme: "dark",
      colors: { "signal.failed": "#401010" },
    };
    const compiled = compile(theme);
    const pair = CONTRAST_PAIRS.find(
      (entry) => entry.foreground === "signal.failed" && entry.background === "surface.base",
    )!;
    const fixed = fixThemeContrast(theme, compiled, [pair]);
    expect(fixed.moved).toEqual(["colors.signal.failed"]);
    expect(fixed.theme.colors!["signal.failed"]).toMatch(/^#[0-9a-f]{6}$/);
    expect(fixed.unresolved).toEqual([]);

    const unset: ThemeEntry = {
      id: "unset",
      name: "Unset",
      scheme: "dark",
      seeds: { foreground: "#303030" },
    };
    const dim = compile(unset);
    const textPair = CONTRAST_PAIRS.find(
      (entry) => entry.foreground === "text" && entry.background === "surface.base",
    )!;
    const given = fixThemeContrast(unset, dim, [textPair]);
    expect(given.moved).toEqual(["colors.text"]);
    expect(given.theme.colors!.text).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("changes nothing when every pair passes", () => {
    const theme: ThemeEntry = { id: "ok", name: "Ok", scheme: "dark" };
    const fixed = fixThemeContrast(theme, compile(theme), CONTRAST_PAIRS);
    expect(fixed.theme).toBe(theme);
    expect(fixed.moved).toEqual([]);
  });
});

describe("panel model", () => {
  it("sends each issue to the panel that edits its field", () => {
    expect(issuePanel("palette.bg")).toBe("palette");
    expect(issuePanel("colors.text")).toBe("roles");
    expect(issuePanel("seeds.accent")).toBe("roles");
    expect(issuePanel("terminal.red")).toBe("terminal");
    expect(issuePanel("fonts.code.family")).toBe("typography");
    expect(issuePanel("layout.radius")).toBe("layout");
    expect(issuePanel("shadows.float[0].color")).toBe("shadows");
    expect(issuePanel("monaco.rules[0].token")).toBe("advanced");
    expect(issuePanel("extends")).toBe("advanced");
    expect(issuePanel("name")).toBe("json");
    expect(issuePanel(undefined)).toBe("json");
    expect(
      issueCounts([
        { severity: "error", path: "colors.text", message: "x" },
        { severity: "warning", path: "colors.brand", message: "y" },
        { severity: "error", message: "z" },
      ]),
    ).toEqual({ roles: 2, json: 1 });
  });

  it("reads role values", () => {
    expect(readRoleValue(undefined)).toEqual({ kind: "unset" });
    expect(readRoleValue(" $line/62 ")).toEqual({ kind: "palette", key: "line", alpha: 62 });
    expect(readRoleValue("$accent")).toEqual({ kind: "palette", key: "accent", alpha: 100 });
    expect(readRoleValue("#123456")).toEqual({ kind: "custom", text: "#123456" });
    expect(roleLabel(readRoleValue("$line/62"))).toBe("$line 62%");
    expect(roleLabel(readRoleValue(""))).toBe("Inherited");
  });

  it("finds the Roles group of a revealed token", () => {
    expect(roleGroupOf("surface.panel")).toBe("surfaces");
    expect(roleGroupOf("terminal.red")).toBe("terminal");
    expect(roleGroupOf("terminal.nope")).toBeNull();
    expect(roleGroupOf("seeds.accent")).toBe("seeds");
    expect(roleGroupOf("shadow.float")).toBeNull();
  });
});
