import {
  THEME_NAME_MAX_LENGTH,
  type ThemeEntry,
  type ThemeMonacoRule,
  type ThemeScheme,
  type ThemesDocument,
} from "@/protocol";
import { isBuiltinThemeId } from "@/features/theming/builtinThemes";
import {
  MAX_EXTENDS_DEPTH,
  themePair,
  type CompiledScheme,
  type ThemeLibrary,
} from "@/features/theming/compileTheme";
import { deriveTwin, formatPalette } from "@/features/theming/paletteTools";
import { savedThemeLibrary } from "@/features/theming/themeChoices";
import {
  cleanTheme,
  duplicateTheme,
  isDraftDirty,
  openDraft,
  parseStoredDraft,
  renameDraft,
  revertDraft,
  storedDraftText,
  takenThemeIds,
  themeIdFromName,
  uniqueThemeName,
  type PaletteKeyEdit,
  type ThemeDraft,
} from "@/features/theming/themeDraft";
import { parentThemeId, removeTheme, upsertTheme } from "@/features/theming/themeEditing";
import { THEME_TOKENS } from "@/features/theming/tokenRegistry";
import type { BuilderTarget } from "./builderTypes";
import { applyPaletteKeyEdit, followPaletteKeyEdits } from "./paletteEditing";

/**
 * Builder sessions without React or storage: what a target opens, pairs,
 * renames, copies, the save and delete mutations and the stored form.
 *
 * A session holds at most one draft per scheme. Two drafts are a pair
 * while each names the other in `pair`. `linked` says so, and every edit
 * keeps the two ids in step while it holds.
 */

export type BuilderDrafts = Partial<Record<ThemeScheme, ThemeDraft>>;

export interface BuilderSession {
  drafts: BuilderDrafts;
  /** The scheme the controls and the preview show. Its draft exists. */
  active: ThemeScheme;
  /** Both drafts exist and name each other as pair. */
  linked: boolean;
}

export const SCHEMES: readonly ThemeScheme[] = ["dark", "light"];

export function otherScheme(scheme: ThemeScheme): ThemeScheme {
  return scheme === "dark" ? "light" : "dark";
}

/** The drafts of a session, dark first. */
export function draftList(drafts: BuilderDrafts): ThemeDraft[] {
  return SCHEMES.flatMap((scheme) => {
    const draft = drafts[scheme];
    return draft ? [draft] : [];
  });
}

/** An empty session, as before the builder opens anything. */
export function emptySession(active: ThemeScheme = "dark"): BuilderSession {
  return { drafts: {}, active, linked: false };
}

/** Ids of the session's drafts, for new ids that must not clash with them. */
function draftIds(drafts: BuilderDrafts): string[] {
  return draftList(drafts).map((draft) => draft.theme.id);
}

/** Names of every theme and draft, for new names that must not repeat one. */
function takenNames(themes: readonly ThemeEntry[], drafts: BuilderDrafts = {}): Set<string> {
  return new Set([
    ...savedThemeLibrary(themes).themes.map((theme) => theme.name),
    ...draftList(drafts).map((draft) => draft.theme.name),
  ]);
}

/** Ids a new theme may not take: saved and built in themes, palettes and the drafts. */
export function takenIds(themes: readonly ThemeEntry[], drafts: BuilderDrafts = {}): Set<string> {
  const ids = takenThemeIds(themes);
  for (const id of draftIds(drafts)) ids.add(id);
  return ids;
}

/** A new unsaved draft of `theme`. `origin` is what Discard returns to. */
function newDraft(theme: ThemeEntry, origin: ThemeEntry = theme): ThemeDraft {
  return { theme, savedId: null, origin };
}

/** A blank theme named "New theme", or "New theme 2" and so on, with nothing of its own. */
export function blankTheme(
  scheme: ThemeScheme,
  themes: readonly ThemeEntry[],
  drafts: BuilderDrafts = {},
): ThemeEntry {
  const name = uniqueThemeName("New theme", takenNames(themes, drafts));
  return { id: themeIdFromName(name, takenIds(themes, drafts)), name, scheme };
}

export interface OpenContext {
  /** Saved user themes. */
  themes: readonly ThemeEntry[];
  /** This device's theme per scheme. */
  selection: { darkTheme: string; lightTheme: string };
  /** The scheme on screen. */
  screen: ThemeScheme;
}

/**
 * The session a target opens. A saved user theme whose pair counts opens
 * with its pair, linked. A built in theme opens one unsaved copy.
 */
export function openSession(target: BuilderTarget, context: OpenContext): BuilderSession {
  if (target.kind === "new") {
    const scheme = target.scheme ?? context.screen;
    return {
      drafts: { [scheme]: newDraft(blankTheme(scheme, context.themes)) },
      active: scheme,
      linked: false,
    };
  }
  if (target.kind === "import") {
    const scheme = target.draft.theme.scheme;
    return { drafts: { [scheme]: target.draft }, active: scheme, linked: false };
  }
  const library = savedThemeLibrary(context.themes);
  const selected =
    context.screen === "dark" ? context.selection.darkTheme : context.selection.lightTheme;
  const draft = openDraft(library, context.themes, target.themeId, context.screen, selected);
  const scheme = draft.theme.scheme;
  const drafts: BuilderDrafts = { [scheme]: draft };
  if (draft.savedId === null) return { drafts, active: scheme, linked: false };
  const saved = library.get(draft.savedId);
  const pair = saved ? themePair(library, saved) : null;
  if (!pair || isBuiltinThemeId(pair.id)) return { drafts, active: scheme, linked: false };
  const theme = cleanTheme(pair);
  drafts[pair.scheme] = { theme, savedId: pair.id, origin: theme };
  return { drafts, active: scheme, linked: true };
}

/** True when two drafts edit the same theme: the same saved theme, or the same new copy. */
function sameDraft(a: ThemeDraft, b: ThemeDraft): boolean {
  if (a.savedId !== null || b.savedId !== null) return a.savedId === b.savedId;
  return a.origin.id === b.origin.id && a.origin.extends === b.origin.extends;
}

/**
 * The scheme of the session draft that a target opens again, or null when
 * the target opens something else. A new theme and an import never match.
 */
export function matchingScheme(
  session: BuilderSession,
  target: BuilderTarget,
  context: OpenContext,
): ThemeScheme | null {
  if (target.kind !== "theme") return null;
  const opened = openSession(target, context);
  const wanted = opened.drafts[opened.active];
  const have = session.drafts[opened.active];
  return wanted && have && sameDraft(have, wanted) ? opened.active : null;
}

/** True when both drafts exist and name each other. */
export function isLinked(drafts: BuilderDrafts): boolean {
  const { dark, light } = drafts;
  return (
    !!dark && !!light && dark.theme.pair === light.theme.id && light.theme.pair === dark.theme.id
  );
}

/** Both drafts pointed at each other. Drafts already right keep their objects. */
export function linkDrafts(drafts: BuilderDrafts): BuilderDrafts {
  const { dark, light } = drafts;
  if (!dark || !light || isLinked(drafts)) return drafts;
  return {
    dark: { ...dark, theme: { ...dark.theme, pair: light.theme.id } },
    light: { ...light, theme: { ...light.theme, pair: dark.theme.id } },
  };
}

function withoutPair(theme: ThemeEntry): ThemeEntry {
  if (theme.pair === undefined) return theme;
  const { pair: _pair, ...rest } = theme;
  return rest;
}

/**
 * Both drafts without `pair`. A draft never saved leaves, since nothing of
 * it needs a write. A saved one stays until Save writes it without the pair.
 */
export function unlinkDrafts(session: BuilderSession): BuilderSession {
  const drafts: BuilderDrafts = {};
  for (const scheme of SCHEMES) {
    const draft = session.drafts[scheme];
    if (!draft) continue;
    if (draft.savedId === null && scheme !== session.active) continue;
    drafts[scheme] = { ...draft, theme: withoutPair(draft.theme) };
  }
  return { drafts, active: session.active, linked: false };
}

/**
 * True when leaving would lose work: a draft with changes, or a pair with
 * a side that was never saved.
 */
export function hasUnsavedWork(session: BuilderSession, themes: readonly ThemeEntry[]): boolean {
  const list = draftList(session.drafts);
  return (
    list.some((draft) => isDraftDirty(draft, themes)) ||
    (list.length === 2 && list.some((draft) => draft.savedId === null))
  );
}

/** Rename the active draft. A new draft's id follows its name and never takes the other draft's id. */
export function renameActive(
  session: BuilderSession,
  name: string,
  themes: readonly ThemeEntry[],
): BuilderSession {
  const draft = session.drafts[session.active];
  if (!draft) return session;
  const other = session.drafts[otherScheme(session.active)];
  const renamed = renameDraft(draft, name, other ? [...themes, other.theme] : themes);
  const drafts = { ...session.drafts, [session.active]: renamed };
  return { ...session, drafts: session.linked ? linkDrafts(drafts) : drafts };
}

/**
 * Rename or delete a palette key on the draft of `scheme`, or on both. A
 * draft that owns the key changes. A saved one keeps the edit, so saved
 * themes based on it follow it on save, in the same write.
 */
export function editPaletteKey(
  session: BuilderSession,
  scheme: ThemeScheme | "both",
  edit: PaletteKeyEdit,
): BuilderSession {
  let drafts = session.drafts;
  for (const each of scheme === "both" ? SCHEMES : [scheme]) {
    const draft = drafts[each];
    if (!draft) continue;
    const theme = applyPaletteKeyEdit(draft.theme, edit);
    if (theme === draft.theme) continue;
    const next: ThemeDraft = { ...draft, theme };
    if (draft.savedId !== null) next.paletteEdits = [...(draft.paletteEdits ?? []), edit];
    drafts = { ...drafts, [each]: next };
  }
  if (drafts === session.drafts) return session;
  return { ...session, drafts: session.linked ? linkDrafts(drafts) : drafts };
}

/**
 * Saved themes as Save leaves them: themes based on a draft follow its
 * palette key edits. The same array when no draft has any.
 */
export function followDraftEdits(
  themes: readonly ThemeEntry[],
  drafts: BuilderDrafts,
): readonly ThemeEntry[] {
  let out = themes;
  for (const draft of draftList(drafts)) {
    if (draft.savedId === null || !draft.paletteEdits?.length) continue;
    out = followPaletteKeyEdits(out, draft.savedId, draft.paletteEdits);
  }
  return out;
}

/** The drafts back at their saved state, or at how they opened. */
export function revertSession(
  opened: BuilderSession,
  active: ThemeScheme,
  themes: readonly ThemeEntry[],
): BuilderSession {
  const drafts: BuilderDrafts = {};
  for (const draft of draftList(opened.drafts)) {
    drafts[draft.theme.scheme] = revertDraft(draft, themes);
  }
  const linked = opened.linked && isLinked(drafts);
  return { drafts, active: drafts[active] ? active : opened.active, linked };
}

/**
 * Unsaved copies of the session's drafts, named "<name> copy". A pair
 * stays a pair under the new ids.
 */
export function duplicateSession(
  session: BuilderSession,
  themes: readonly ThemeEntry[],
): BuilderSession {
  const library = savedThemeLibrary(themes);
  const drafts: BuilderDrafts = {};
  const taken = draftIds(session.drafts);
  for (const scheme of SCHEMES) {
    const draft = session.drafts[scheme];
    if (!draft) continue;
    const copy = duplicateTheme(draft.theme, library, themes, taken);
    taken.push(copy.id);
    drafts[scheme] = newDraft(copy);
  }
  return {
    drafts: session.linked ? linkDrafts(drafts) : drafts,
    active: session.active,
    linked: session.linked,
  };
}

/**
 * A session from a start point: one new draft of `theme`, in its scheme.
 * Its name is kept when free, else numbered. Discard goes back to a blank
 * theme of that scheme.
 */
export function startSession(theme: ThemeEntry, themes: readonly ThemeEntry[]): BuilderSession {
  const names = takenNames(themes);
  const name = uniqueThemeName(theme.name.trim() || "New theme", names);
  const id = themeIdFromName(name, takenIds(themes));
  const entry = withoutPair({ ...cleanTheme(theme), id, name });
  const origin: ThemeEntry = { id, name, scheme: entry.scheme };
  return {
    drafts: { [entry.scheme]: newDraft(entry, origin) },
    active: entry.scheme,
    linked: false,
  };
}

// Twins.

/** "Ocean Dark" becomes "Ocean Light". Other names get the scheme added. */
function twinName(name: string, to: ThemeScheme): string {
  const from = to === "light" ? /\bdark\b/i : /\blight\b/i;
  const word = to === "light" ? "Light" : "Dark";
  const swapped = from.test(name)
    ? name.replace(from, (match) =>
        match[0] === match[0]!.toLowerCase() ? word.toLowerCase() : word,
      )
    : `${name.trim() || "Untitled theme"} ${word}`;
  return swapped.slice(0, THEME_NAME_MAX_LENGTH);
}

/** Raw colors of a record flipped to the other scheme. References and other text stay. */
function flipText(
  record: Readonly<Record<string, string>> | undefined,
  scheme: ThemeScheme,
): Record<string, string> | undefined {
  if (!record || Object.keys(record).length === 0) return undefined;
  // `deriveTwin` flips any terminal record key by key.
  const flipped = deriveTwin({ scheme, palette: {}, terminal: record }).terminal ?? {};
  return { ...record, ...flipped };
}

function flipRules(rules: readonly ThemeMonacoRule[], scheme: ThemeScheme): ThemeMonacoRule[] {
  const colors: Record<string, string> = {};
  rules.forEach((rule, index) => {
    if (rule.foreground) colors[`${index}f`] = rule.foreground;
    if (rule.background) colors[`${index}b`] = rule.background;
  });
  const flipped = flipText(colors, scheme) ?? {};
  return rules.map((rule, index) => {
    const out: ThemeMonacoRule = { ...rule };
    if (rule.foreground) out.foreground = flipped[`${index}f`] ?? rule.foreground;
    if (rule.background) out.background = flipped[`${index}b`] ?? rule.background;
    return out;
  });
}

const COLOR_TOKENS = THEME_TOKENS.filter((token) => token.kind === "color").map(
  (token) => token.key,
);

type Looks = Pick<ThemeEntry, "fonts" | "layout" | "shadows" | "monaco">;

/**
 * Fonts, layout, shadows and Monaco blocks of `source` merged over its
 * `extends` chain, as the compile merges them: font fields and layout keys
 * one by one, a shadow or a Monaco color by name, a Monaco rule by token.
 * The child wins. Values stay as written, references included.
 */
function mergedLooks(source: ThemeEntry, library: ThemeLibrary): Looks {
  const chain: ThemeEntry[] = [source];
  const seen = new Set([source.id]);
  let at = source;
  while (typeof at.extends === "string" && chain.length <= MAX_EXTENDS_DEPTH) {
    const parent = library.get(at.extends);
    if (!parent || seen.has(parent.id)) break;
    chain.push(parent);
    seen.add(parent.id);
    at = parent;
  }
  const fonts: Record<string, Record<string, unknown>> = {};
  const layout: Record<string, unknown> = {};
  const shadows: NonNullable<ThemeEntry["shadows"]> = {};
  const monacoColors: Record<string, string> = {};
  const rules = new Map<string, ThemeMonacoRule>();
  for (const theme of chain.reverse()) {
    for (const [surface, font] of Object.entries(theme.fonts ?? {})) {
      if (font) fonts[surface] = { ...fonts[surface], ...structuredClone(font) };
    }
    Object.assign(layout, theme.layout);
    if (theme.shadows?.ambient) shadows.ambient = structuredClone(theme.shadows.ambient);
    if (theme.shadows?.float) shadows.float = structuredClone(theme.shadows.float);
    Object.assign(monacoColors, theme.monaco?.colors);
    for (const rule of theme.monaco?.rules ?? []) {
      rules.delete(rule.token);
      rules.set(rule.token, { ...rule });
    }
  }
  const looks: Looks = {};
  if (Object.keys(fonts).length > 0) looks.fonts = fonts as NonNullable<ThemeEntry["fonts"]>;
  if (Object.keys(layout).length > 0) looks.layout = layout as NonNullable<ThemeEntry["layout"]>;
  if (Object.keys(shadows).length > 0) looks.shadows = shadows;
  if (Object.keys(monacoColors).length > 0 || rules.size > 0) {
    looks.monaco = {
      ...(Object.keys(monacoColors).length > 0 ? { colors: monacoColors } : {}),
      ...(rules.size > 0 ? { rules: [...rules.values()] } : {}),
    };
  }
  return looks;
}

export interface TwinResult {
  theme: ThemeEntry;
  /** Contrast pairs that still fail after the fix. */
  unresolved: number;
}

/**
 * The same theme in the other scheme, named for it and paired with it.
 * Palette and raw colors flip through `deriveTwin`, which then fixes
 * contrast. When the parent has a pair, the twin extends that pair and
 * carries only what this theme sets itself. Otherwise it carries every
 * color the theme shows, flipped, and the fonts, layout, shadows and
 * Monaco blocks merged from its parents. Fonts, layout and shadows stay.
 */
export function twinTheme(
  source: ThemeEntry,
  compiled: CompiledScheme,
  context: { library: ThemeLibrary; themes: readonly ThemeEntry[]; drafts: BuilderDrafts },
): TwinResult {
  const from = source.scheme;
  const to = otherScheme(from);
  const parent = context.library.get(parentThemeId(source));
  const parentPair = parent ? themePair(context.library, parent) : null;

  let colors: Record<string, string> | undefined;
  let terminal: Record<string, string> | undefined;
  if (parentPair) {
    colors = source.colors;
    terminal = source.terminal as Record<string, string> | undefined;
  } else {
    // Everything the theme shows, with its own references kept.
    colors = {};
    for (const key of COLOR_TOKENS) {
      const hex = compiled.hex[key];
      if (hex) colors[key] = hex;
    }
    Object.assign(colors, source.colors);
    terminal = {};
    for (const [key, value] of Object.entries(compiled.terminal)) {
      if (key !== "name" && typeof value === "string") terminal[key] = value;
    }
    Object.assign(terminal, source.terminal);
  }

  const twin = deriveTwin({
    scheme: from,
    palette: compiled.palette,
    ...(colors && Object.keys(colors).length > 0 ? { colors } : {}),
    ...(terminal && Object.keys(terminal).length > 0 ? { terminal } : {}),
  });

  const name = uniqueThemeName(
    twinName(source.name, to),
    takenNames(context.themes, context.drafts),
  );
  const theme: ThemeEntry = {
    id: themeIdFromName(name, takenIds(context.themes, context.drafts)),
    name,
    scheme: to,
    pair: source.id,
  };
  if (parentPair) theme.extends = parentPair.id;
  // With a paired parent only the theme's own keys flip, else the whole merged palette.
  const paletteKeys = parentPair ? Object.keys(source.palette ?? {}) : Object.keys(twin.palette);
  const palette = formatPalette(
    Object.fromEntries(
      paletteKeys.flatMap((key) => (twin.palette[key] ? [[key, twin.palette[key]]] : [])),
    ),
  );
  if (Object.keys(palette).length > 0) theme.palette = palette;
  const seeds = flipText(source.seeds as Record<string, string> | undefined, from);
  if (seeds) theme.seeds = seeds;
  if (twin.colors && Object.keys(twin.colors).length > 0) theme.colors = twin.colors;
  if (twin.terminal && Object.keys(twin.terminal).length > 0) theme.terminal = twin.terminal;
  // Without a paired parent nothing is inherited, so the twin carries what
  // the source shows from its parents too.
  const looks: Looks = parentPair ? source : mergedLooks(source, context.library);
  if (looks.monaco) {
    const monacoColors = flipText(looks.monaco.colors, from);
    const rules = looks.monaco.rules ? flipRules(looks.monaco.rules, from) : undefined;
    theme.monaco = {
      ...(monacoColors ? { colors: monacoColors } : {}),
      ...(rules && rules.length > 0 ? { rules } : {}),
    };
  }
  if (looks.fonts) theme.fonts = structuredClone(looks.fonts);
  if (looks.layout) theme.layout = { ...looks.layout };
  if (looks.shadows) theme.shadows = structuredClone(looks.shadows);
  return { theme: cleanTheme(theme), unresolved: twin.unresolved.length };
}

/** The session with `twin` as the other scheme's new draft, both linked. */
export function withTwin(session: BuilderSession, twin: ThemeEntry): BuilderSession {
  const drafts = linkDrafts({ ...session.drafts, [twin.scheme]: newDraft(twin) });
  return { drafts, active: session.active, linked: true };
}

/**
 * Saved themes of the other scheme that a draft may pair with: those with
 * no pair that counts, or whose pair is the draft itself. Taking a theme
 * from its partner would leave that partner one sided.
 */
export function pairCandidates(
  themes: readonly ThemeEntry[],
  scheme: ThemeScheme,
  draftId: string,
): ThemeEntry[] {
  const library = savedThemeLibrary(themes);
  return themes.filter((entry) => {
    if (entry.scheme === scheme || isBuiltinThemeId(entry.id)) return false;
    const partner = themePair(library, entry);
    return !partner || partner.id === draftId;
  });
}

/** The session with a saved theme of the other scheme as its pair, both linked. */
export function withSavedPair(session: BuilderSession, pair: ThemeEntry): BuilderSession {
  const theme = cleanTheme(pair);
  const drafts = linkDrafts({
    ...session.drafts,
    [pair.scheme]: { theme, savedId: pair.id, origin: theme },
  });
  return { drafts, active: session.active, linked: true };
}

// Writes.

export interface SaveItem {
  entry: ThemeEntry;
  /** Id of the saved theme it replaces, or null for a new one. */
  savedId: string | null;
  /** The stored version the change builds on, see `upsertTheme`. */
  expected?: ThemeEntry;
  /** Palette key renames and deletes that saved themes based on it follow. */
  paletteEdits?: readonly PaletteKeyEdit[];
}

/**
 * One themes mutation that writes every item, so a pair lands in one
 * write. Saved themes based on an item follow its palette key edits in
 * the same write, as the document holds them then.
 */
export function saveMutation(
  items: readonly SaveItem[],
): (document: ThemesDocument) => ThemesDocument {
  return (document) =>
    items.reduce((current, item) => {
      const next = upsertTheme(current, item.entry, item.savedId, item.expected);
      if (item.savedId === null || !item.paletteEdits?.length) return next;
      const themes = followPaletteKeyEdits(next.themes ?? [], item.savedId, item.paletteEdits);
      return themes === next.themes ? next : { ...next, themes: [...themes] };
    }, document);
}

/**
 * One themes mutation that deletes `id`. Every theme that names it as pair
 * loses that `pair` in the same write, so no pair points at a deleted
 * theme, linked in the builder or not.
 */
export function removeMutation(id: string): (document: ThemesDocument) => ThemesDocument {
  return (document) => {
    const next = removeTheme(document, id);
    return {
      ...next,
      themes: (next.themes ?? []).map((theme) => (theme.pair === id ? withoutPair(theme) : theme)),
    };
  };
}

// Stored form.

/** localStorage key of the builder session. */
export const THEME_BUILDER_KEY = "tmuxde-theme-builder";

const SESSION_VERSION = 1;

export interface StoredSession extends BuilderSession {
  /** When it was written, as `Date.toISOString` gives it. */
  updatedAt: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** The stored text of a session. Each draft is stored in the form `themeDraft.ts` writes. */
export function storedSessionText(session: BuilderSession, updatedAt: string): string {
  const drafts: Record<string, string> = {};
  for (const scheme of SCHEMES) {
    const draft = session.drafts[scheme];
    if (draft) drafts[scheme] = storedDraftText(draft, updatedAt);
  }
  return JSON.stringify({
    version: SESSION_VERSION,
    active: session.active,
    linked: session.linked,
    drafts,
    updatedAt,
  });
}

/**
 * Read stored session text. Each draft is read by `parseStoredDraft`, and a
 * draft in the wrong slot is dropped. Null when no draft is left.
 */
export function parseStoredSession(text: string | null): StoredSession | null {
  if (!text) return null;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(data) || data.version !== SESSION_VERSION || !isRecord(data.drafts)) return null;
  const drafts: BuilderDrafts = {};
  for (const scheme of SCHEMES) {
    const raw = data.drafts[scheme];
    const stored = typeof raw === "string" ? parseStoredDraft(raw) : null;
    if (stored && stored.draft.theme.scheme === scheme) drafts[scheme] = stored.draft;
  }
  const list = draftList(drafts);
  if (list.length === 0) return null;
  const active =
    (data.active === "dark" || data.active === "light") && drafts[data.active]
      ? data.active
      : list[0]!.theme.scheme;
  return {
    drafts,
    active,
    linked: data.linked === true && isLinked(drafts),
    updatedAt:
      typeof data.updatedAt === "string" && data.updatedAt.length <= 40 ? data.updatedAt : "",
  };
}

/** A session of the single draft the old editor stored. */
export function sessionFromDraft(draft: ThemeDraft): BuilderSession {
  const scheme = draft.theme.scheme;
  return { drafts: { [scheme]: draft }, active: scheme, linked: false };
}
