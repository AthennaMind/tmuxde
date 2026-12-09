import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { THEME_TERMINAL_KEYS, type ThemeEntry } from "@/protocol";
import { TMUXDE_DARK_ID, TMUXDE_LIGHT_ID } from "@/features/theming/builtinThemes";
import { compileScheme, createThemeLibrary } from "@/features/theming/compileTheme";
import { THEME_TOKENS } from "@/features/theming/tokenRegistry";
import { formatOklch, parseColor } from "@/shared/color";
import { SceneView, type SceneViewProps } from "./BuilderSceneView";
import type { BuilderLayout } from "./builderTypes";
import {
  SCENE_PARTS,
  SCENE_PART_IDS,
  SCENE_SKIPPED_TOKENS,
  TERMINAL_PREFIX,
  colorInput,
  colorSource,
  compareLabels,
  isScenePart,
  paletteKeys,
  paletteReference,
  partByLabel,
  partsUsing,
  remapToken,
  terminalToken,
  tokenLabel,
  tokenTarget,
  type ScenePartId,
} from "./sceneTokens";

const THEME_KEYS = new Set(THEME_TOKENS.map((token) => token.key));
const TERMINAL_KEYS = THEME_TERMINAL_KEYS.map(terminalToken);
const KNOWN = new Set([...THEME_KEYS, ...TERMINAL_KEYS]);

const dark = compileScheme(createThemeLibrary(), TMUXDE_DARK_ID, "dark");
const light = compileScheme(createThemeLibrary(), TMUXDE_LIGHT_ID, "light");

function render(layout: BuilderLayout, props: Partial<SceneViewProps> = {}): string {
  return renderToStaticMarkup(
    createElement(SceneView, {
      compiled: dark,
      layout,
      side: "Draft",
      inspecting: false,
      focusable: true,
      picked: null,
      token: null,
      onPick: () => {},
      ...props,
    }),
  );
}

/** Values of one attribute across the markup. */
function attributes(markup: string, name: string): string[] {
  return [...markup.matchAll(new RegExp(`${name}="([^"]*)"`, "g"))].map((match) => match[1]!);
}

/** Every token key the markup names in `data-theme-tokens`. */
function renderedTokens(markup: string): Set<string> {
  return new Set(attributes(markup, "data-theme-tokens").flatMap((value) => value.split(" ")));
}

const theme: ThemeEntry = { id: "night", name: "Night", scheme: "dark" };

describe("scene parts", () => {
  it("name only tokens that exist", () => {
    for (const id of SCENE_PART_IDS) {
      const part = SCENE_PARTS[id];
      expect(part.tokens.length, id).toBeGreaterThan(0);
      for (const key of part.tokens) expect(KNOWN.has(key), `${id}: ${key}`).toBe(true);
    }
  });

  it("have unique labels, so a picked label finds its part", () => {
    const labels = SCENE_PART_IDS.map((id) => SCENE_PARTS[id].label);
    expect(new Set(labels).size).toBe(labels.length);
    for (const id of SCENE_PART_IDS) expect(partByLabel(SCENE_PARTS[id].label)).toBe(id);
  });

  it("cover every theme token but the skipped ones, and every terminal color", () => {
    const used = new Set(SCENE_PART_IDS.flatMap((id) => SCENE_PARTS[id].tokens));
    for (const key of SCENE_SKIPPED_TOKENS) {
      expect(THEME_KEYS.has(key), key).toBe(true);
      expect(used.has(key), key).toBe(false);
    }
    const missing = [...THEME_KEYS].filter(
      (key) => !used.has(key) && !SCENE_SKIPPED_TOKENS.includes(key),
    );
    expect(missing).toEqual([]);
    expect(TERMINAL_KEYS.filter((key) => !used.has(key))).toEqual([]);
  });

  it("accept only real part ids", () => {
    expect(isScenePart("page")).toBe(true);
    expect(isScenePart("ansi.brightRed")).toBe(true);
    expect(isScenePart("constructor")).toBe(false);
    expect(isScenePart("ansi.orange")).toBe(false);
  });

  it("find every part that paints a token", () => {
    expect(partsUsing("graph.lane3")).toEqual(["lane3"]);
    expect(partsUsing(terminalToken("red"))).toEqual(["ansi.red"]);
    expect(partsUsing("brand")).toEqual(
      expect.arrayContaining(["buttonPrimary", "cursor", "link", "switchOn"]),
    );
  });
});

describe("the rendered scene", () => {
  it("draws every part on a desktop and every token on both layouts", () => {
    const desktop = render("desktop");
    const parts = new Set(attributes(desktop, "data-scene-part"));
    expect(SCENE_PART_IDS.filter((id) => !parts.has(id))).toEqual([]);

    for (const layout of ["desktop", "phone"] as const) {
      const tokens = renderedTokens(render(layout));
      const missing = [...KNOWN].filter(
        (key) => !tokens.has(key) && !SCENE_SKIPPED_TOKENS.includes(key),
      );
      expect(missing, layout).toEqual([]);
    }
  });

  it("writes each part's tokens from the one list", () => {
    const markup = render("desktop");
    const pairs = [...markup.matchAll(/data-scene-part="([^"]+)" data-theme-tokens="([^"]*)"/g)];
    expect(pairs.length).toBeGreaterThan(SCENE_PART_IDS.length);
    for (const [, id, tokens] of pairs) {
      expect(tokens).toBe(SCENE_PARTS[id as ScenePartId].tokens.join(" "));
    }
  });

  it("sets the compiled variables on a scoped root, in the theme's scheme", () => {
    const markup = render("desktop", { compiled: light, side: "Saved" });
    expect(markup).toContain('aria-label="Preview of tmuxde Light, Saved"');
    expect(markup).toContain("--surface-base:");
    expect(markup).toContain("color-scheme:light");
    expect(markup).toContain(`background-color:${light.terminal.background}`);
  });

  it("is a picture with no tab stops but its root outside inspect mode", () => {
    const markup = render("desktop");
    expect(markup).toContain('role="img"');
    expect(markup).not.toContain('role="button"');
    expect(attributes(markup, "tabindex")).toEqual(["0"]);
    expect(markup).not.toContain("data-inspect");
  });

  it("makes parts buttons in inspect mode and marks the pick and other uses", () => {
    const markup = render("desktop", {
      inspecting: true,
      picked: "buttonPrimary",
      token: "brand",
    });
    expect(markup).toMatch(
      /data-scene-part="buttonPrimary"[^>]*data-inspect="picked" role="button" tabindex="-1" aria-label="Primary button" aria-pressed="true"/,
    );
    // The scene is one tab stop, its root. Arrow keys reach the other parts.
    const stops = [...markup.matchAll(/<[^>]*role="button"[^>]*>/g)]
      .map((m) => m[0])
      .filter((tag) => tag.includes('tabindex="0"'));
    expect(stops).toHaveLength(1);
    expect(stops[0]).toContain('data-scene-root=""');
    expect(markup).toMatch(/data-scene-part="link"[^>]*data-inspect="shared"/);
    expect(markup).toMatch(/data-scene-part="cursor"[^>]*data-inspect="shared"/);
    // Parts the token does not paint get no outline.
    expect(markup).not.toMatch(/data-scene-part="comment"[^>]*data-inspect=/);
    // A repeated element takes no focus of its own.
    const keywords = [...markup.matchAll(/data-scene-part="keyword"[^>]*>/g)].map((m) => m[0]);
    expect(keywords.length).toBeGreaterThan(1);
    expect(keywords.filter((tag) => tag.includes('role="button"'))).toHaveLength(1);
  });

  it("outlines but never focuses parts of the base side", () => {
    const markup = render("desktop", { inspecting: true, focusable: false, picked: "tab" });
    expect(markup).toMatch(/data-scene-part="tab"[^>]*data-inspect="picked"/);
    expect(markup).not.toContain('role="button"');
  });
});

describe("remapping a token", () => {
  it("writes a palette reference with its alpha", () => {
    const next = remapToken(theme, "surface.panel", paletteReference("accent", 40));
    expect(next.colors).toEqual({ "surface.panel": "$accent/40" });
    expect(remapToken(next, "surface.panel", paletteReference("accent")).colors).toEqual({
      "surface.panel": "$accent",
    });
    expect(remapToken(next, "surface.panel", paletteReference("bg", 100)).colors).toEqual({
      "surface.panel": "$bg",
    });
  });

  it("writes terminal colors into the terminal block", () => {
    const next = remapToken(theme, terminalToken("brightRed"), paletteReference("red", 80));
    expect(next.terminal).toEqual({ brightRed: "$red/80" });
    expect(next.colors).toBeUndefined();
  });

  it("unsets with empty text and drops an empty block", () => {
    const set = remapToken(theme, "brand", "#ff8800");
    expect(set.colors).toEqual({ brand: "#ff8800" });
    expect(remapToken(set, "brand", "")).toEqual(theme);
  });

  it("leaves shadows and unknown keys alone", () => {
    expect(remapToken(theme, "shadow.float", "$bg")).toBe(theme);
    expect(remapToken(theme, "surface.nope", "$bg")).toBe(theme);
    expect(remapToken(theme, `${TERMINAL_PREFIX}nope`, "$bg")).toBe(theme);
  });
});

describe("token targets", () => {
  it("send colors to Roles, terminal colors to Terminal and shadows to Shadows", () => {
    expect(tokenTarget("surface.panel")).toEqual({
      kind: "color",
      key: "surface.panel",
      panel: "roles",
    });
    expect(tokenTarget("terminal.red")).toEqual({
      kind: "terminal",
      key: "red",
      panel: "terminal",
    });
    expect(tokenTarget("shadow.float")).toEqual({ kind: "shadow", key: "float", panel: "shadows" });
    expect(tokenTarget("terminal.nope")).toBeNull();
    expect(tokenTarget("nope")).toBeNull();
  });

  it("name tokens for people", () => {
    expect(tokenLabel("surface.panel")).toBe("Panel");
    expect(tokenLabel("terminal.brightRed")).toBe("Bright red, terminal");
  });
});

describe("color text", () => {
  it("normalizes what a field may write, and refuses text that is no color yet", () => {
    expect(colorInput("")).toBe("");
    expect(colorInput("  ")).toBe("");
    expect(colorInput("#FF8800")).toBe("#ff8800");
    expect(colorInput("#ff880080")).toBe("#ff880080");
    expect(colorInput(" $accent/40 ")).toBe("$accent/40");
    expect(colorInput("$accent/100")).toBe("$accent");
    expect(colorInput("$accent/250")).toBeNull();
    expect(colorInput("$")).toBeNull();
    expect(colorInput("#ff8")).toBe("#ffff88");
    expect(colorInput("rgb(255 0 0)")).toBe(formatOklch(parseColor("rgb(255 0 0)")!));
    expect(colorInput("nope")).toBeNull();
    expect(colorInput("#ff88")).not.toBeNull();
    expect(colorInput("#ff88z")).toBeNull();
  });

  it("tells unset, reference, raw and broken values apart", () => {
    expect(colorSource("")).toEqual({ kind: "unset" });
    expect(colorSource("$accent/40")).toEqual({
      kind: "reference",
      reference: { key: "accent", alpha: 40 },
      text: "$accent/40",
    });
    expect(colorSource("#123456")).toEqual({ kind: "raw", text: "#123456" });
    expect(colorSource("$bad key")).toEqual({ kind: "invalid", text: "$bad key" });
    expect(colorSource("nope")).toEqual({ kind: "invalid", text: "nope" });
  });

  it("lists palette keys in the standard order, then the theme's own", () => {
    expect(paletteKeys({ zeta: 1, accent: 1, bg: 1, alpha: 1, text: 1 })).toEqual([
      "bg",
      "text",
      "accent",
      "alpha",
      "zeta",
    ]);
  });
});

describe("compare labels", () => {
  it("call the base Saved when there is a saved version", () => {
    expect(compareLabels(true)).toEqual({ draft: "Draft", base: "Saved" });
  });

  it("call the base As opened for a theme not saved yet", () => {
    expect(compareLabels(false)).toEqual({ draft: "Draft", base: "As opened" });
  });
});
