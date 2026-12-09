import type { ThemeEntry, ThemeScheme } from "@/protocol";
import type { DocumentIssue } from "@/features/settings/settingsSchema";
import {
  compileScheme,
  createThemeLibrary,
  type CompiledScheme,
  type ThemeLibrary,
} from "@/features/theming/compileTheme";
import { compiledTheme, savedThemeLibrary } from "@/features/theming/themeChoices";
import {
  changedElsewhere,
  draftPreview,
  isDraftDirty,
  savedVersion,
  type ThemeDraft,
} from "@/features/theming/themeDraft";
import { draftIssues, hasErrors, parentThemeId } from "@/features/theming/themeEditing";
import { draftList, otherScheme, type BuilderDrafts } from "./builderSession";

/**
 * Compiles of the builder's drafts, without React. Results are kept per
 * draft object and themes array, which only change on an edit or a save,
 * so the frame, the scene and the panels share one compile per edit.
 */

const previews = new WeakMap<ThemeEntry, ThemeEntry>();

/** The entry a draft previews and saves as, the same object while the draft is. */
export function previewOf(theme: ThemeEntry): ThemeEntry {
  let entry = previews.get(theme);
  if (!entry) {
    entry = draftPreview(theme);
    previews.set(theme, entry);
  }
  return entry;
}

let lastLibrary: {
  themes: readonly ThemeEntry[];
  dark: ThemeEntry | undefined;
  light: ThemeEntry | undefined;
  library: ThemeLibrary;
} | null = null;

/**
 * Saved themes with the drafts in place of their saved versions, and new
 * drafts at the end. Both drafts are in it, so each sees the other as its
 * pair.
 */
export function builderLibrary(themes: readonly ThemeEntry[], drafts: BuilderDrafts): ThemeLibrary {
  const dark = drafts.dark && previewOf(drafts.dark.theme);
  const light = drafts.light && previewOf(drafts.light.theme);
  if (
    lastLibrary &&
    lastLibrary.themes === themes &&
    lastLibrary.dark === dark &&
    lastLibrary.light === light
  ) {
    return lastLibrary.library;
  }
  const replaced = new Map<string, ThemeEntry>();
  const added: ThemeEntry[] = [];
  for (const draft of draftList(drafts)) {
    const entry = previewOf(draft.theme);
    if (draft.savedId !== null && themes.some((theme) => theme.id === draft.savedId)) {
      replaced.set(draft.savedId, entry);
    } else {
      added.push(entry);
    }
  }
  const library = createThemeLibrary([
    ...themes.map((theme) => replaced.get(theme.id) ?? theme),
    ...added,
  ]);
  lastLibrary = { themes, dark, light, library };
  return library;
}

const baselines = new WeakMap<
  ThemeEntry,
  { themes: readonly ThemeEntry[]; compiled: CompiledScheme }
>();

/** The version Compare shows: the saved theme, else the theme as it opened. */
export function baselineCompile(draft: ThemeDraft, themes: readonly ThemeEntry[]): CompiledScheme {
  const saved = savedVersion(draft, themes);
  if (saved) return compiledTheme(savedThemeLibrary(themes), saved.id, saved.scheme);
  const cached = baselines.get(draft.origin);
  if (cached && cached.themes === themes) return cached.compiled;
  const origin = previewOf(draft.origin);
  const compiled = compileScheme(createThemeLibrary(themes, origin), origin.id, origin.scheme);
  baselines.set(draft.origin, { themes, compiled });
  return compiled;
}

export interface BuilderTheme {
  scheme: ThemeScheme;
  draft: ThemeDraft;
  /** The draft as it previews and saves: clean and named. */
  shown: ThemeEntry;
  /** Saved themes with both drafts in place. */
  library: ThemeLibrary;
  /** The draft compiled. The scene draws from its vars. */
  compiled: CompiledScheme;
  /** The parent the draft extends, compiled, for values it leaves unset. */
  parent: CompiledScheme;
  /** The saved version, or the theme as it opened, compiled for Compare. */
  base: CompiledScheme;
  /** Hub rules, ids, the theme limit and compile issues. Errors block Save. */
  issues: DocumentIssue[];
  errors: boolean;
  /** Changes not saved yet. */
  dirty: boolean;
  /** The saved theme changed elsewhere since the draft opened, and the draft has changes. */
  conflicted: boolean;
}

const results = new WeakMap<
  ThemeDraft,
  { themes: readonly ThemeEntry[]; library: ThemeLibrary; result: BuilderTheme }
>();

/** Everything the builder shows of one scheme's draft. Null when the session has none. */
export function builderTheme(
  drafts: BuilderDrafts,
  scheme: ThemeScheme,
  themes: readonly ThemeEntry[],
): BuilderTheme | null {
  const draft = drafts[scheme];
  if (!draft) return null;
  const library = builderLibrary(themes, drafts);
  const cached = results.get(draft);
  if (cached && cached.themes === themes && cached.library === library) return cached.result;
  const shown = previewOf(draft.theme);
  const compiled = compileScheme(library, shown.id, shown.scheme);
  const issues = draftIssues(draft.theme, compiled, { savedId: draft.savedId, themes, library });
  const other = drafts[otherScheme(scheme)];
  if (other && other.theme.id === shown.id) {
    issues.unshift({
      severity: "error",
      path: "id",
      message: "The dark and light themes need different ids. Rename one of them.",
    });
  }
  const result: BuilderTheme = {
    scheme,
    draft,
    shown,
    library,
    compiled,
    parent: compiledTheme(savedThemeLibrary(themes), parentThemeId(shown), shown.scheme),
    base: baselineCompile(draft, themes),
    issues,
    errors: hasErrors(issues),
    dirty: isDraftDirty(draft, themes),
    conflicted: changedElsewhere(draft, themes),
  };
  results.set(draft, { themes, library, result });
  return result;
}
