import { useEffect } from "react";
import * as monaco from "monaco-editor";
import { toHex } from "@/shared/color";
import { useThemeMode } from "@/theme/useTheme";
import type { ResolvedTheme } from "@/theme/themeContext";
import type { CompiledScheme } from "@/features/theming/compileTheme";
import { useThemingStore } from "@/features/theming/themingStore";
import { tokenByKey } from "@/features/theming/tokenRegistry";
import {
  DEFAULT_CODE_FONT,
  monacoFontLigatures,
  roundTo,
  type CompiledFont,
} from "@/features/theming/typography";
import type { EditorSettings } from "@/features/settings/settingsStore";

const THEME = "tmuxde";

/** Monaco's size at zoom 1 while the theme sets no code size, in px. */
export const MONACO_FONT_SIZE = 14;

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

/**
 * The code font family list: the Code font setting, else the active
 * theme's `fonts.code.family`, else today's face. The compile puts the
 * setting in, see `ThemeSettingOverrides`.
 */
export function useCodeFont(): string {
  const { resolvedTheme } = useThemeMode();
  return (
    useThemingStore((state) => state.compiled[resolvedTheme].fonts.code.family) ?? DEFAULT_CODE_FONT
  );
}

/**
 * The code font in effect: the theme's, with the Code line height, letter
 * spacing and ligatures settings over it. The object changes only with a
 * compile.
 */
export function useCodeTypography(): CompiledFont {
  const { resolvedTheme } = useThemeMode();
  return useThemingStore((state) => state.compiled[resolvedTheme].fonts.code);
}

export interface MonacoFontOptions {
  fontSize: number;
  /** A multiple of the size. 0 lets Monaco pick, as before themes. */
  lineHeight: number;
  /** In px. */
  letterSpacing: number;
  fontLigatures: boolean | string;
}

/**
 * Monaco's size, line height, spacing and ligatures from the theme's code
 * font and the File and diff text size setting. A size the caller fixes
 * wins. Without a theme value each option keeps today's value, and
 * ligatures keep the caller's own default.
 */
export function monacoFontOptions(
  font: Pick<CompiledFont, "size" | "lineHeight" | "letterSpacing" | "ligatures" | "features">,
  zoom: number,
  { fixedSize, ligatures = true }: { fixedSize?: number; ligatures?: boolean } = {},
): MonacoFontOptions {
  const fontSize = fixedSize ?? Math.round((font.size ?? MONACO_FONT_SIZE) * zoom);
  return {
    fontSize,
    lineHeight: font.lineHeight ?? 0,
    letterSpacing: font.letterSpacing === undefined ? 0 : roundTo(font.letterSpacing * fontSize, 2),
    fontLigatures: monacoFontLigatures(font, ligatures),
  };
}

/** Editor options from the `editor.*` settings, for Monaco's options. */
export type MonacoEditorOptions = Required<
  Pick<
    monaco.editor.IEditorOptions,
    | "minimap"
    | "lineNumbers"
    | "renderWhitespace"
    | "cursorStyle"
    | "cursorBlinking"
    | "smoothScrolling"
    | "bracketPairColorization"
    | "guides"
    | "stickyScroll"
  >
> &
  Required<Pick<monaco.editor.IGlobalEditorOptions, "tabSize">>;

/**
 * Monaco options for the file editor from the `editor.*` settings. Every
 * value comes from the settings schema, so it is one Monaco takes. The
 * defaults give the options the editor had before these settings.
 */
export function monacoEditorOptions(editor: EditorSettings): MonacoEditorOptions {
  return {
    minimap: { enabled: editor.minimap },
    lineNumbers: editor.lineNumbers,
    renderWhitespace: editor.renderWhitespace,
    cursorStyle: editor.cursorStyle,
    cursorBlinking: editor.cursorBlinking,
    smoothScrolling: editor.smoothScrolling,
    bracketPairColorization: { enabled: editor.bracketPairColors },
    guides: { indentation: editor.indentGuides },
    stickyScroll: { enabled: editor.stickyScroll },
    tabSize: editor.tabSize,
  };
}

/**
 * Options Monaco keeps on each text model, not on the editor. Standalone
 * Monaco never passes the editor's `bracketPairColorization` on to a
 * model, so the setting reaches the model here. Apply them to every model
 * an editor shows.
 */
export function monacoModelOptions(
  editor: Pick<EditorSettings, "bracketPairColors">,
): Required<Pick<monaco.editor.ITextModelUpdateOptions, "bracketColorizationOptions">> {
  return {
    bracketColorizationOptions: {
      enabled: editor.bracketPairColors,
      independentColorPoolPerBracketType: false,
    },
  };
}

/**
 * The same options for the side by side conflict diff. Two panes leave no
 * room for a minimap, so it stays off. Tab size is a model option there,
 * see `FileConflict.tsx`.
 */
export function monacoDiffOptions(editor: EditorSettings): Omit<MonacoEditorOptions, "tabSize"> {
  const { tabSize: _tabSize, ...options } = monacoEditorOptions(editor);
  return { ...options, minimap: { enabled: false } };
}
