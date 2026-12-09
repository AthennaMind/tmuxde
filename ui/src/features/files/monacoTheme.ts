import { useEffect } from "react";
import * as monaco from "monaco-editor";
import { toHex } from "@/shared/color";
import { useThemeMode } from "@/theme/useTheme";
import type { ResolvedTheme } from "@/theme/themeContext";
import type { CompiledScheme } from "@/features/theming/compileTheme";
import { useThemingStore } from "@/features/theming/themingStore";
import { tokenByKey } from "@/features/theming/tokenRegistry";

const THEME = "tmuxde";

/** Same face as terminal and repository views, until a theme sets `fonts.code`. */
const CODE_FONT = '"Cascadia Code", "IBM Plex Mono", monospace';

/**
 * Syntax roles that get a Monaco rule only when the active theme sets them.
 * Without one, those tokens keep the colors of Monaco's base theme, as
 * before themes existed.
 */
const OPTIONAL_ROLES: readonly (readonly [role: string, token: string])[] = [
  ["syntax.function", "function"],
  ["syntax.constant", "constant"],
  ["syntax.tag", "tag"],
  ["syntax.attribute", "attribute.name"],
  ["syntax.operator", "operator"],
];

/** True when the compiled theme sets this token itself, not through `tokens.css`. */
function themeSets(compiled: CompiledScheme, key: string): boolean {
  const cssVar = tokenByKey(key)?.cssVar;
  return !!cssVar && Object.hasOwn(compiled.overrides, cssVar);
}

/**
 * Monaco theme data for a compiled theme. Pure, so tests can run it.
 *
 * Colors come from the engine's resolved tokens as `#rrggbb`, the same
 * values the tokens paint. The theme's own `monaco` block applies last:
 * its colors replace ours and its rules come after ours.
 */
export function monacoThemeData(
  compiled: CompiledScheme,
  scheme: ResolvedTheme = compiled.scheme,
): monaco.editor.IStandaloneThemeData {
  const color = (key: string): string => {
    const value = compiled.colors[key];
    return value ? toHex(value) : "#000000";
  };
  const background = color("surface.base");
  const foreground = color("text");
  const muted = color("text.muted");
  const border = color("line");
  const accent = color("surface.hover");
  const brand = color("brand");
  const panel = color("surface.panel");
  const added = color("diff.addedText");
  const removed = color("diff.removedText");

  const rules: monaco.editor.ITokenThemeRule[] = [
    { token: "", foreground },
    { token: "comment", foreground: color("syntax.comment") },
    { token: "keyword", foreground: color("syntax.keyword") },
    { token: "string", foreground: color("syntax.value") },
    { token: "number", foreground: color("syntax.number") },
    { token: "type", foreground: color("syntax.type") },
    { token: "delimiter", foreground: color("syntax.punctuation") },
  ];
  for (const [role, token] of OPTIONAL_ROLES) {
    if (themeSets(compiled, role)) rules.push({ token, foreground: color(role) });
  }
  for (const rule of compiled.monaco.rules) {
    rules.push({
      token: rule.token,
      ...(rule.foreground ? { foreground: rule.foreground } : {}),
      ...(rule.background ? { background: rule.background } : {}),
      ...(rule.fontStyle !== undefined ? { fontStyle: rule.fontStyle } : {}),
    });
  }

  return {
    base: scheme === "dark" ? "vs-dark" : "vs",
    inherit: true,
    rules,
    colors: {
      "editor.background": background,
      "editor.foreground": foreground,
      "editorGutter.background": background,
      "editorLineNumber.foreground": muted,
      "editorLineNumber.activeForeground": foreground,
      "editorCursor.foreground": brand,
      "editor.lineHighlightBackground": color("surface.raised"),
      "editor.lineHighlightBorder": color("surface.raised"),
      "editor.selectionBackground": accent,
      "editor.inactiveSelectionBackground": `${accent}99`,
      "editor.selectionHighlightBackground": `${brand}22`,
      "editor.findMatchBackground": `${brand}44`,
      "editor.findMatchHighlightBackground": `${brand}22`,
      "editorWhitespace.foreground": border,
      "editorIndentGuide.background1": border,
      "editorIndentGuide.activeBackground1": muted,
      "editorWidget.background": panel,
      "editorWidget.foreground": foreground,
      "editorWidget.border": border,
      "editorHoverWidget.background": panel,
      "editorHoverWidget.foreground": foreground,
      "editorHoverWidget.border": border,
      "editorSuggestWidget.background": panel,
      "editorSuggestWidget.foreground": foreground,
      "editorSuggestWidget.border": border,
      "editorSuggestWidget.selectedBackground": accent,
      "editorOverviewRuler.background": background,
      "diffEditor.insertedTextBackground": `${added}22`,
      "diffEditor.removedTextBackground": `${removed}22`,
      "diffEditor.insertedLineBackground": `${added}11`,
      "diffEditor.removedLineBackground": `${removed}11`,
      "diffEditor.diagonalFill": border,
      "scrollbarSlider.background": `${muted}33`,
      "scrollbarSlider.hoverBackground": `${muted}55`,
      "scrollbarSlider.activeBackground": `${muted}77`,
      focusBorder: color("focus.ring"),
      ...compiled.monaco.colors,
    },
  };
}

function rootScheme(): ResolvedTheme {
  return typeof document !== "undefined" && document.documentElement.classList.contains("light")
    ? "light"
    : "dark";
}

/**
 * Define and select the app's Monaco theme from the compiled theme of
 * `scheme`. Without one, the scheme class on the root decides. Anything
 * else counts as none, since an editor's `beforeMount` passes the Monaco
 * namespace here.
 */
export function applyMonacoTheme(scheme?: unknown): string {
  const resolved: ResolvedTheme = scheme === "light" || scheme === "dark" ? scheme : rootScheme();
  monaco.editor.defineTheme(
    THEME,
    monacoThemeData(useThemingStore.getState().compiled[resolved], resolved),
  );
  monaco.editor.setTheme(THEME);
  return THEME;
}

/**
 * Keep the Monaco theme in step with the app. It rebuilds when the scheme
 * or its compiled theme changes. The theming store keeps the compiled
 * object while its values stay, so other compiles cost nothing here.
 */
export function useMonacoTheme(): string {
  const { resolvedTheme } = useThemeMode();
  const compiled = useThemingStore((state) => state.compiled[resolvedTheme]);
  useEffect(() => {
    applyMonacoTheme(resolvedTheme);
  }, [resolvedTheme, compiled]);
  return THEME;
}

/** The code font family list: the active theme's `fonts.code`, else today's face. */
export function useCodeFont(): string {
  const { resolvedTheme } = useThemeMode();
  return useThemingStore((state) => state.compiled[resolvedTheme].fonts.code) ?? CODE_FONT;
}
