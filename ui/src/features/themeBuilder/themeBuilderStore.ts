import { create } from "zustand";
import type { ThemeEntry, ThemeScheme } from "@/protocol";
import { takeBuilderRequest, useSettingsViewStore } from "@/features/settings/settingsViewStore";
import {
  flushThemesSave,
  updateThemesDocument,
  useUserDocumentsStore,
  type SaveOutcome,
} from "@/features/settings/userDocumentsStore";
import { savedThemeLibrary } from "@/features/theming/themeChoices";
import {
  cleanTheme,
  clearStoredDraft,
  followSavedTheme,
  getStoredDraft,
  savedVersion,
  type PaletteKeyEdit,
} from "@/features/theming/themeDraft";
import {
  selectionAfterDelete,
  themeFileName,
  themeFileText,
  themeJson,
  themesFailureToast,
} from "@/features/theming/themeEditing";
import { setThemeSelection, useThemingStore } from "@/features/theming/themingStore";
import { useMainTabsStore } from "@/features/workspace/mainTabsStore";
import { copyText } from "@/shared/clipboard";
import { downloadText } from "@/shared/downloadText";
import { toast } from "@/shared/ui/kit";
import { getThemeSetting } from "@/theme/themeSetting";
import {
  SCHEMES,
  THEME_BUILDER_KEY,
  draftList,
  duplicateSession,
  editPaletteKey,
  emptySession,
  hasUnsavedWork,
  linkDrafts,
  matchingScheme,
  openSession,
  otherScheme,
  pairCandidates,
  parseStoredSession,
  removeMutation,
  renameActive,
  revertSession,
  saveMutation,
  sessionFromDraft,
  startSession,
  storedSessionText,
  twinTheme,
  unlinkDrafts,
  withSavedPair,
  withTwin,
  type BuilderDrafts,
  type BuilderSession,
  type OpenContext,
  type SaveItem,
} from "./builderSession";
import { builderTheme } from "./builderTheme";
import type {
  BuilderPanelId,
  BuilderReveal,
  BuilderTarget,
  CompareMode,
  InspectedElement,
} from "./builderTypes";

/**
 * The theme builder's state: the drafts of one session, its history and
 * the builder's view options. One builder exists, so one store holds it.
 * The desktop tab and the phone view both read it, and it lives on while
 * neither shows.
 *
 * A session holds a draft per scheme, at most two. Two drafts that name
 * each other are a linked pair: edits keep their ids in step and Save
 * writes both in one `themes.json` write. Typography and layout edits go
 * to both sides of a linked pair, see `editShared`. Colors, the palette
 * and shadows stay per scheme.
 *
 * Every change to the drafts is one history step. Edits that share a
 * coalesce key within 400 ms make one step, so a slider drag undoes at
 * once. History keeps 100 steps and starts over on open and on save.
 *
 * The session is kept in localStorage, key `tmuxde-theme-builder`, so a
 * reload brings it back. It holds drafts in the form `themeDraft.ts`
 * stores. A draft the old editor left is taken over once. A session
 * another tab stores is taken while this tab has no unsaved work, see
 * `adoptStoredSession`.
 */

export const HISTORY_LIMIT = 100;
export const COALESCE_MS = 400;
/** Pause before the session is written to storage. */
const WRITE_DELAY_MS = 250;

export type OpenResult = "opened" | "kept" | "pending";

/**
 * What a save did. `confirmOverwrite` and `confirmRepair` ask the user
 * first. Call `save` again with `overwrite` or `repair` once they agree.
 */
export type SaveResult =
  | "saved"
  | "invalid"
  | "confirmOverwrite"
  | "confirmRepair"
  | "failed"
  | "busy"
  | "empty";

/** `closed` means no draft is left and the builder view should close. */
export type RemoveResult = "deleted" | "closed" | "failed" | "busy";

export interface MakePairResult {
  /** Scheme of the new side. */
  scheme: ThemeScheme;
  /** Contrast pairs the twin still fails. */
  unresolved: number;
}

export interface ThemeBuilderState extends BuilderSession {
  /** The session as it opened or was last saved. Discard returns to it. */
  opened: BuilderSession;
  past: BuilderSession[];
  future: BuilderSession[];
  compare: CompareMode;
  /** Clicks and taps on the scene pick an element instead of acting. */
  inspecting: boolean;
  inspected: InspectedElement | null;
  openPanels: BuilderPanelId[];
  reveal: BuilderReveal | null;
  /** The draft shows on the whole app while its scheme is on screen. */
  previewOnApp: boolean;
  /** Phone: the preview strip shows above the controls. */
  phonePreview: boolean;
  /** A target that waits for the user to drop unsaved work. */
  pending: BuilderTarget | null;
  busy: "save" | "delete" | null;

  /** Open a target. Undefined resumes the session, or opens the active theme without one. */
  open: (target?: BuilderTarget) => OpenResult;
  confirmPending: () => void;
  cancelPending: () => void;
  /** Replace the session with a start point: one new draft of `theme`, maybe with its twin. */
  start: (theme: ThemeEntry, options?: { twin?: boolean }) => MakePairResult | null;
  /**
   * Change one draft, or both. The scheme of a draft never changes here.
   * Edits with the same `coalesceKey` within 400 ms are one history step.
   */
  edit: (
    scheme: ThemeScheme | "both",
    change: (theme: ThemeEntry) => ThemeEntry,
    coalesceKey?: string,
  ) => void;
  /**
   * Change typography or layout: both drafts of a linked pair, else the
   * active one. One history step, coalesced as `edit` does.
   */
  editShared: (change: (theme: ThemeEntry) => ThemeEntry, coalesceKey?: string) => void;
  /**
   * Rename or delete a palette key of one draft, or both. Saved themes
   * based on a draft follow it on save, in the same write. One history step.
   */
  editPaletteKey: (scheme: ThemeScheme | "both", edit: PaletteKeyEdit) => void;
  /** Rename the active draft. A new draft's id follows the name. */
  rename: (name: string) => void;
  setActiveScheme: (scheme: ThemeScheme) => void;
  /**
   * Pair the active draft with the other scheme: an existing user theme
   * given by `with`, the draft already open, or a new twin from
   * `deriveTwin`. Links both ways. Null when nothing could pair.
   */
  makePair: (options?: { with?: string }) => MakePairResult | null;
  unlinkPair: () => void;
  undo: () => void;
  redo: () => void;
  setCompare: (mode: CompareMode) => void;
  setInspect: (on: boolean) => void;
  inspect: (element: InspectedElement | null) => void;
  setPanelOpen: (panel: BuilderPanelId, open: boolean) => void;
  /** Open a panel and ask it to scroll to itself, or to one token. */
  revealPanel: (panel: BuilderPanelId, token?: string) => void;
  setPreviewOnApp: (on: boolean) => void;
  setPhonePreview: (open: boolean) => void;
  save: (options?: { overwrite?: boolean; repair?: boolean }) => Promise<SaveResult>;
  /** Back to the session as it opened or was last saved. One history step. */
  discard: () => void;
  /** Unsaved copies of the drafts in their place. One history step. */
  duplicate: () => void;
  /** Delete the active draft's saved theme. Themes that name it as pair lose `pair` in the same write. */
  remove: () => Promise<RemoveResult>;
  /** Download the active draft as a theme file. A linked pair downloads both in one file. */
  exportTheme: () => void;
  copyJson: () => Promise<boolean>;
  /** Drop the session and its stored copy. */
  closeSession: () => void;
}

/** The scheme on screen: the mode, and the device for System. */
export function screenScheme(): ThemeScheme {
  const mode = getThemeSetting();
  if (mode !== "system") return mode;
  const query =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-color-scheme: dark)")
      : null;
  return query?.matches === false ? "light" : "dark";
}

function themesNow(): readonly ThemeEntry[] {
  return useThemingStore.getState().themes;
}

function openContext(): OpenContext {
  const { themes, selection } = useThemingStore.getState();
  return { themes, selection, screen: screenScheme() };
}

function sessionOf(state: BuilderSession): BuilderSession {
  return { drafts: state.drafts, active: state.active, linked: state.linked };
}

/** Each draft after its saved theme changed elsewhere. The same object when nothing did. */
function follow(session: BuilderSession, themes: readonly ThemeEntry[]): BuilderSession {
  let drafts: BuilderDrafts = session.drafts;
  for (const scheme of SCHEMES) {
    const draft = drafts[scheme];
    if (!draft) continue;
    const next = followSavedTheme(draft, themes);
    if (next !== draft) drafts = { ...drafts, [scheme]: next };
  }
  return drafts === session.drafts ? session : { ...session, drafts };
}

function succeeded(outcome: SaveOutcome): boolean {
  return outcome === "saved" || outcome === "unchanged";
}

/** Tell why a write did not land, in place of the sync's toast for it. */
function showFailure(outcome: SaveOutcome): void {
  const { lastError } = useUserDocumentsStore.getState().documents.themes;
  const { title, id } = themesFailureToast(outcome, lastError);
  toast.error(title, { id });
}

function selectFor(theme: Pick<ThemeEntry, "id" | "scheme">): void {
  setThemeSelection(theme.scheme === "dark" ? { darkTheme: theme.id } : { lightTheme: theme.id });
}

/** The key and time of the last edit, for coalescing. Any other step clears it. */
let lastEdit: { key: string; at: number } | null = null;
let reveals = 0;

const DEFAULT_PANELS: BuilderPanelId[] = ["palette"];

function viewDefaults(target?: BuilderTarget) {
  return {
    compare: "off" as CompareMode,
    inspecting: false,
    inspected: null,
    reveal: null,
    openPanels: target?.kind === "new" ? (["start"] as BuilderPanelId[]) : DEFAULT_PANELS,
  };
}

/** A whole new session, with fresh history. */
function fresh(session: BuilderSession, target?: BuilderTarget): Partial<ThemeBuilderState> {
  lastEdit = null;
  return {
    ...session,
    opened: session,
    past: [],
    future: [],
    pending: null,
    ...viewDefaults(target),
  };
}

/**
 * The state after a change to the session, with the step before it on the
 * history. With a key equal to the last edit's, inside the window, the step
 * joins the last one.
 */
function step(
  state: ThemeBuilderState,
  next: BuilderSession,
  key?: string,
): Partial<ThemeBuilderState> {
  const now = Date.now();
  const joins = key !== undefined && lastEdit?.key === key && now - lastEdit.at <= COALESCE_MS;
  lastEdit = key === undefined ? null : { key, at: now };
  const inspected = next.active === state.active ? state.inspected : null;
  if (joins) return { ...next, inspected };
  return {
    ...next,
    inspected,
    past: [...state.past, sessionOf(state)].slice(-HISTORY_LIMIT),
    future: [],
  };
}

/** The session with a new twin for the active draft. */
function pairSession(
  session: BuilderSession,
  themes: readonly ThemeEntry[],
): { session: BuilderSession; unresolved: number } | null {
  const view = builderTheme(session.drafts, session.active, themes);
  if (!view) return null;
  const twin = twinTheme(view.shown, view.compiled, {
    library: view.library,
    themes,
    drafts: session.drafts,
  });
  return { session: withTwin(session, twin.theme), unresolved: twin.unresolved };
}

/** The stored session, or the single draft the old editor left. */
function restore(): BuilderSession {
  const stored = parseStoredSession(readStorage());
  if (stored) {
    return { drafts: stored.drafts, active: stored.active, linked: stored.linked };
  }
  const legacy = getStoredDraft();
  if (!legacy) return emptySession();
  const session = sessionFromDraft(legacy.draft);
  clearStoredDraft();
  writeStorage(session);
  return session;
}

function initialState(): Omit<ThemeBuilderState, keyof Actions> {
  const session = restore();
  return {
    ...session,
    opened: session,
    past: [],
    future: [],
    ...viewDefaults(),
    previewOnApp: true,
    phonePreview: true,
    pending: null,
    busy: null,
  };
}

type Actions = Pick<
  ThemeBuilderState,
  | "open"
  | "confirmPending"
  | "cancelPending"
  | "start"
  | "edit"
  | "editShared"
  | "editPaletteKey"
  | "rename"
  | "setActiveScheme"
  | "makePair"
  | "unlinkPair"
  | "undo"
  | "redo"
  | "setCompare"
  | "setInspect"
  | "inspect"
  | "setPanelOpen"
  | "revealPanel"
  | "setPreviewOnApp"
  | "setPhonePreview"
  | "save"
  | "discard"
  | "duplicate"
  | "remove"
  | "exportTheme"
  | "copyJson"
  | "closeSession"
>;

export const useThemeBuilderStore = create<ThemeBuilderState>()((set, get) => ({
  ...initialState(),

  open: (target) => {
    const state = get();
    const context = openContext();
    if (!target) {
      if (draftList(state.drafts).length > 0) return "kept";
      set(fresh(openSession({ kind: "theme", themeId: null }, context)));
      return "opened";
    }
    const match = matchingScheme(state, target, context);
    if (match) {
      set({ active: match, pending: null });
      return "kept";
    }
    if (hasUnsavedWork(state, context.themes)) {
      set({ pending: target });
      return "pending";
    }
    set(fresh(openSession(target, context), target));
    return "opened";
  },

  confirmPending: () => {
    const target = get().pending;
    if (!target) return;
    set(fresh(openSession(target, openContext()), target));
  },

  cancelPending: () => set({ pending: null }),

  start: (theme, options = {}) => {
    const themes = themesNow();
    let session = startSession(theme, themes);
    let made: MakePairResult | null = null;
    if (options.twin) {
      const paired = pairSession(session, themes);
      if (paired) {
        session = paired.session;
        made = { scheme: otherScheme(session.active), unresolved: paired.unresolved };
      }
    }
    set((state) => step(state, session));
    return made;
  },

  edit: (scheme, change, coalesceKey) =>
    set((state) => {
      const schemes = scheme === "both" ? SCHEMES : [scheme];
      let drafts = state.drafts;
      for (const each of schemes) {
        const draft = drafts[each];
        if (!draft) continue;
        const next = change(draft.theme);
        if (next === draft.theme) continue;
        const theme = next.scheme === each ? next : { ...next, scheme: each };
        drafts = { ...drafts, [each]: { ...draft, theme } };
      }
      if (drafts === state.drafts) return state;
      if (state.linked) drafts = linkDrafts(drafts);
      return step(state, { ...sessionOf(state), drafts }, coalesceKey);
    }),

  editShared: (change, coalesceKey) => {
    const state = get();
    state.edit(state.linked ? "both" : state.active, change, coalesceKey);
  },

  editPaletteKey: (scheme, edit) =>
    set((state) => {
      const next = editPaletteKey(sessionOf(state), scheme, edit);
      return next.drafts === state.drafts ? state : step(state, next);
    }),

  rename: (name) =>
    set((state) => {
      if (!state.drafts[state.active]) return state;
      return step(state, renameActive(sessionOf(state), name, themesNow()), `name:${state.active}`);
    }),

  setActiveScheme: (scheme) => {
    const state = get();
    if (state.active === scheme || !state.drafts[scheme]) return;
    lastEdit = null;
    set({ active: scheme, inspected: null });
  },

  makePair: (options = {}) => {
    const state = get();
    const themes = themesNow();
    if (!state.drafts[state.active]) return null;
    const scheme = otherScheme(state.active);
    let next: BuilderSession;
    let unresolved = 0;
    if (options.with !== undefined) {
      const draftId = state.drafts[state.active]!.theme.id;
      const pair = pairCandidates(themes, state.active, draftId).find(
        (entry) => entry.id === options.with,
      );
      if (!pair) return null;
      next = withSavedPair(sessionOf(state), pair);
    } else if (state.drafts[scheme]) {
      next = { ...sessionOf(state), drafts: linkDrafts(state.drafts), linked: true };
    } else {
      const paired = pairSession(sessionOf(state), themes);
      if (!paired) return null;
      next = paired.session;
      unresolved = paired.unresolved;
    }
    set((current) => step(current, next));
    return { scheme, unresolved };
  },

  unlinkPair: () =>
    set((state) => (state.linked ? step(state, unlinkDrafts(sessionOf(state))) : state)),

  undo: () =>
    set((state) => {
      const previous = state.past.at(-1);
      if (!previous) return state;
      lastEdit = null;
      const restored = follow(previous, themesNow());
      return {
        ...restored,
        inspected: restored.active === state.active ? state.inspected : null,
        past: state.past.slice(0, -1),
        future: [sessionOf(state), ...state.future].slice(0, HISTORY_LIMIT),
      };
    }),

  redo: () =>
    set((state) => {
      const next = state.future[0];
      if (!next) return state;
      lastEdit = null;
      const restored = follow(next, themesNow());
      return {
        ...restored,
        inspected: restored.active === state.active ? state.inspected : null,
        past: [...state.past, sessionOf(state)].slice(-HISTORY_LIMIT),
        future: state.future.slice(1),
      };
    }),

  setCompare: (compare) => set({ compare }),

  setInspect: (on) => set(on ? { inspecting: true } : { inspecting: false, inspected: null }),

  inspect: (element) =>
    set({
      inspected: element
        ? {
            label: element.label,
            tokens: [...element.tokens],
            ...(element.nearby ? { nearby: [...element.nearby] } : {}),
          }
        : null,
    }),

  setPanelOpen: (panel, open) =>
    set((state) => {
      const has = state.openPanels.includes(panel);
      if (has === open) return state;
      return {
        openPanels: open
          ? [...state.openPanels, panel]
          : state.openPanels.filter((entry) => entry !== panel),
      };
    }),

  revealPanel: (panel, token) =>
    set((state) => {
      reveals += 1;
      return {
        openPanels: state.openPanels.includes(panel)
          ? state.openPanels
          : [...state.openPanels, panel],
        reveal: { panel, ...(token ? { token } : {}), seq: reveals },
      };
    }),

  setPreviewOnApp: (previewOnApp) => set({ previewOnApp }),

  setPhonePreview: (phonePreview) => set({ phonePreview }),

  save: async (options = {}) => {
    const state = get();
    if (state.busy) return "busy";
    const themes = themesNow();
    const list = draftList(state.drafts);
    if (list.length === 0) return "empty";
    const views = list.flatMap((draft) => {
      const view = builderTheme(state.drafts, draft.theme.scheme, themes);
      return view ? [view] : [];
    });
    if (views.some((view) => view.errors)) return "invalid";
    const changed = views.filter((view) => view.draft.savedId === null || view.dirty);
    if (!options.overwrite && changed.some((view) => view.conflicted)) return "confirmOverwrite";
    const damaged = useThemingStore.getState().documentIssues.length > 0;
    if (changed.length > 0 && damaged && !options.repair) return "confirmRepair";

    const items: SaveItem[] = changed.map(({ draft }) => {
      const entry = cleanTheme(draft.theme);
      if (draft.savedId === null) return { entry, savedId: null };
      // The version the user agreed to replace, else the one the draft opened from.
      const expected = options.overwrite ? savedVersion(draft, themes) : draft.origin;
      const edits = draft.paletteEdits;
      return {
        entry,
        savedId: draft.savedId,
        ...(expected ? { expected } : {}),
        ...(edits && edits.length > 0 ? { paletteEdits: edits } : {}),
      };
    });
    set({ busy: "save" });
    let outcome: SaveOutcome = "unchanged";
    if (items.length > 0) {
      const saved = updateThemesDocument(saveMutation(items), { repair: !!options.repair });
      void flushThemesSave();
      outcome = await saved;
    }
    set({ busy: null });
    if (!succeeded(outcome)) {
      showFailure(outcome);
      return "failed";
    }

    for (const draft of list) selectFor(draft.theme);
    set((current) => {
      let drafts: BuilderDrafts = { ...current.drafts };
      for (const { entry, paletteEdits } of items) {
        const draft = drafts[entry.scheme];
        if (!draft) continue;
        // Edits made while the write ran stay, as changes on top of it.
        const later = draft.paletteEdits?.filter((edit) => !paletteEdits?.includes(edit)) ?? [];
        drafts[entry.scheme] = {
          theme: { ...draft.theme, id: entry.id },
          savedId: entry.id,
          origin: entry,
          ...(later.length > 0 ? { paletteEdits: later } : {}),
        };
      }
      // A side left unpaired was kept only to be written. It goes now.
      if (!current.linked && draftList(drafts).length === 2) {
        drafts = { [current.active]: drafts[current.active] };
      }
      const session: BuilderSession = { drafts, active: current.active, linked: current.linked };
      lastEdit = null;
      return { ...session, opened: session, past: [], future: [] };
    });
    const names = list.map((draft) => draft.theme.name.trim() || "Untitled theme").join(" and ");
    toast.success(items.length > 0 ? `Saved ${names}` : `Using ${names} on this device`);
    return "saved";
  },

  discard: () =>
    set((state) => step(state, revertSession(state.opened, state.active, themesNow()))),

  duplicate: () =>
    set((state) => {
      if (draftList(state.drafts).length === 0) return state;
      return step(state, duplicateSession(sessionOf(state), themesNow()));
    }),

  remove: async () => {
    const state = get();
    if (state.busy) return "busy";
    const draft = state.drafts[state.active];
    if (!draft || draft.savedId === null) return "failed";
    const themes = themesNow();
    const id = draft.savedId;
    const deleted = themes.find((theme) => theme.id === id) ?? cleanTheme(draft.theme);
    const damaged = useThemingStore.getState().documentIssues.length > 0;
    set({ busy: "delete" });
    // The delete dialog lists the parts of a damaged file it drops.
    const pending = updateThemesDocument(removeMutation(id), { repair: damaged });
    void flushThemesSave();
    const outcome = await pending;
    set({ busy: null });
    if (!succeeded(outcome)) {
      showFailure(outcome);
      return "failed";
    }
    const theming = useThemingStore.getState();
    const change = selectionAfterDelete(
      theming.selection,
      deleted,
      savedThemeLibrary(theming.themes),
    );
    if (change) setThemeSelection(change);
    toast.success(`Deleted ${deleted.name}`);
    const rest = get().drafts[otherScheme(state.active)];
    if (!rest) {
      get().closeSession();
      return "closed";
    }
    const { pair: _pair, ...theme } = rest.theme;
    // The write dropped the stored side's pair to the deleted theme.
    const origin =
      rest.origin.pair === id ? cleanTheme({ ...rest.origin, pair: undefined }) : rest.origin;
    const session: BuilderSession = {
      drafts: { [rest.theme.scheme]: { ...rest, theme, origin } },
      active: rest.theme.scheme,
      linked: false,
    };
    set(fresh(session));
    return "deleted";
  },

  exportTheme: () => {
    const state = get();
    if (!state.drafts[state.active]) return;
    // A linked pair goes in one file, dark first, so one import brings both back.
    const list = state.linked ? draftList(state.drafts) : [state.drafts[state.active]!];
    const entries = list.map((draft) => cleanTheme(draft.theme));
    downloadText(themeFileName(entries), themeFileText(entries));
  },

  copyJson: async () => {
    const state = get();
    const draft = state.drafts[state.active];
    if (!draft) return false;
    const copied = await copyText(themeJson(draft.theme));
    if (copied) toast.success("Theme JSON copied");
    else toast.error("Couldn't copy to the clipboard.");
    return copied;
  },

  closeSession: () => {
    set(fresh(emptySession(get().active)));
    writeNow();
  },
}));

// Storage.

function readStorage(): string | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage.getItem(THEME_BUILDER_KEY);
  } catch {
    return null;
  }
}

function writeStorage(session: BuilderSession): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (draftList(session.drafts).length === 0) localStorage.removeItem(THEME_BUILDER_KEY);
    else
      localStorage.setItem(THEME_BUILDER_KEY, storedSessionText(session, new Date().toISOString()));
  } catch {
    // Full or blocked storage. The session holds for this page.
  }
}

let writeTimer: ReturnType<typeof setTimeout> | null = null;

/** Write the session now, ending any wait. */
export function writeNow(): void {
  if (writeTimer !== null) clearTimeout(writeTimer);
  writeTimer = null;
  writeStorage(sessionOf(useThemeBuilderStore.getState()));
}

function scheduleWrite(): void {
  if (writeTimer !== null) clearTimeout(writeTimer);
  writeTimer = setTimeout(writeNow, WRITE_DELAY_MS);
}

/** Label the main tab with the theme name and whether work is unsaved. */
function syncTab(): void {
  const state = useThemeBuilderStore.getState();
  const draft = state.drafts[state.active];
  const name = draft ? draft.theme.name.trim() || "Untitled theme" : "";
  useMainTabsStore
    .getState()
    .nameThemeBuilder(name, draft ? hasUnsavedWork(state, themesNow()) : false);
}

function takeRequest(): void {
  const request = takeBuilderRequest();
  if (!request) return;
  useThemeBuilderStore.getState().open(request.target ?? undefined);
  // A reopened tab starts without a label, even when the session stays.
  syncTab();
}

/** True while the store takes a session another tab stored, so it is not written back. */
let adopting = false;

useThemeBuilderStore.subscribe((state, previous) => {
  if (
    state.drafts !== previous.drafts ||
    state.active !== previous.active ||
    state.linked !== previous.linked
  ) {
    if (!adopting) scheduleWrite();
    syncTab();
  }
});

/**
 * Another tab stored its session as `text`. This tab takes it while it has
 * no unsaved work, so both tabs hold one session: opening a theme here
 * then asks before it drops the other tab's work instead of writing over
 * it. A tab with unsaved work keeps its own. Returns true when taken.
 */
export function adoptStoredSession(text: string | null): boolean {
  const state = useThemeBuilderStore.getState();
  if (state.busy !== null || hasUnsavedWork(state, themesNow())) return false;
  const stored = parseStoredSession(text);
  if (!stored) return false;
  const session: BuilderSession = {
    drafts: stored.drafts,
    active: stored.active,
    linked: stored.linked,
  };
  if (writeTimer !== null) clearTimeout(writeTimer);
  writeTimer = null;
  lastEdit = null;
  adopting = true;
  try {
    useThemeBuilderStore.setState({
      ...session,
      opened: session,
      past: [],
      future: [],
      pending: null,
      inspected: session.active === state.active ? state.inspected : null,
    });
  } finally {
    adopting = false;
  }
  return true;
}

// A save elsewhere reaches the drafts. Without changes of their own they
// take the new version.
useThemingStore.subscribe((state, previous) => {
  if (state.themes === previous.themes) return;
  const current = sessionOf(useThemeBuilderStore.getState());
  const next = follow(current, state.themes);
  if (next !== current) useThemeBuilderStore.setState({ drafts: next.drafts });
  syncTab();
});

useSettingsViewStore.subscribe((state) => {
  if (state.builderRequest) takeRequest();
});
takeRequest();
syncTab();

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    if (writeTimer !== null) writeNow();
  });
  window.addEventListener("storage", (event) => {
    // A removal or a cleared storage leaves this tab's session as it is.
    if (event.key === THEME_BUILDER_KEY && event.newValue !== null) {
      adoptStoredSession(event.newValue);
    }
  });
}

/** Back to a fresh store over whatever storage holds now. */
export function resetThemeBuilderForTests(): void {
  if (writeTimer !== null) clearTimeout(writeTimer);
  writeTimer = null;
  lastEdit = null;
  reveals = 0;
  useThemeBuilderStore.setState(initialState());
}
