import { closeDraft, draftKey, draftProtected, useFileDrafts } from "@/features/files/fileDrafts";
import { machineId } from "@/features/connection/machineContext";
import { create } from "zustand";
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware";
import { useSessionStore } from "@/features/session/sessionStore";

export type ChangeScope = "staged" | "unstaged" | "untracked";

/**
 * A file or diff open in the desktop main area, beside the terminal tab.
 *
 * Carries the pane it was opened from. Repository requests are scoped to a
 * pane's directory, and the active pane moves while the tab stays open.
 */
export interface TabOrigin {
  machineId?: string;
  sessionName?: string | null;
}

export function tabOrigin(): TabOrigin {
  if (machineId() === "local" && !useSessionStore.getState().activeSessionId) return {};
  return {
    machineId: machineId(),
    sessionName: useSessionStore.getState().activeSessionId,
  };
}

function scopedId(id: string, machine = "local"): string {
  return machine === "local" ? id : `${machine}:${id}`;
}

export interface FileTab extends TabOrigin {
  kind: "file";
  id: string;
  paneId: string;
  /** Absolute path for a file. Repository relative path for a diff. */
  path: string;
  /** Present for a diff: which side of the working tree. */
  scope?: ChangeScope;
  /** Pane directory the diff request is resolved against. */
  contextPath?: string;
  /** Repository root, so a diff tab can name its file in full. */
  root?: string | null;
  /** Unknown when opened from a Markdown link. */
  size?: number;
  /** The tree listed the path as a symbolic link. */
  symlink?: boolean;
  /** Explicit editor navigation. Identity changes on every result selection. */
  commentJump?: { id: string; requestId: string };
  position?: {
    commentId?: string;
    endLine?: number;
    line: number;
    column: number;
    endColumn: number;
    requestId: string;
  };
}

/**
 * One commit and its whole patch, opened from History.
 *
 * Commits never change, so the tab needs no reload. `contextPath` pins the
 * repository the way a diff tab does.
 */
export interface CommitTab extends TabOrigin {
  kind: "commit";
  id: string;
  paneId: string;
  /** Full hash. */
  hash: string;
  /** Empty until the commit loads when opened from a parent link. */
  subject: string;
  contextPath: string;
}

/**
 * Commit graph of every branch, tag and remote branch of one repository.
 *
 * Opened from History or the palette. `contextPath` pins the repository like
 * a commit tab, so the graph stays on it when the active pane moves. One tab
 * per repository.
 */
export interface GraphTab extends TabOrigin {
  kind: "graph";
  id: string;
  paneId: string;
  /** Absolute folder the log request is resolved against. */
  contextPath: string;
}

/** Current changes pinned to one machine and repository. */
export interface ChangesTab extends TabOrigin {
  kind: "changes";
  id: string;
  paneId: string;
  contextPath: string;
}

/** The settings page. At most one, opened from the rail or the palette. */
export interface SettingsTab {
  kind: "settings";
  id: typeof SETTINGS_TAB;
}

/**
 * Every window of every machine as a card. At most one, opened from the rail
 * or the palette. It has no origin, since it reads all machines at once.
 */
export interface OverviewTab {
  kind: "overview";
  id: typeof OVERVIEW_TAB;
}

/**
 * The theme builder. At most one, like Settings. Its drafts live in the
 * builder store. The tab keeps only the label, so the strip shows the theme
 * name after a reload without loading the builder.
 */
export interface ThemeBuilderTab {
  kind: "themeBuilder";
  id: typeof THEME_BUILDER_TAB;
  /** Name of the theme the builder shows. */
  name?: string;
  /** The builder holds changes not saved yet. */
  unsaved?: boolean;
}

export type MainTab =
  | FileTab
  | CommitTab
  | GraphTab
  | ChangesTab
  | SettingsTab
  | OverviewTab
  | ThemeBuilderTab;

/** Tabs opened from one machine and session. Settings, the overview and the builder belong to none. */
export type MachineTab = FileTab | CommitTab | GraphTab | ChangesTab;

export function isMachineTab(tab: MainTab): tab is MachineTab {
  return tab.kind !== "settings" && tab.kind !== "overview" && tab.kind !== "themeBuilder";
}

/**
 * What a bulk close takes. `all` includes settings, the overview and graphs,
 * `diffs` includes commits. The terminal stays.
 */
export type CloseGroup = "all" | "diffs" | "files";

export const TERMINAL_TAB = "terminal";
export const SETTINGS_TAB = "settings";
export const OVERVIEW_TAB = "overview";
export const THEME_BUILDER_TAB = "themeBuilder";
/** Longest theme name the builder tab keeps, as in `themes.json`. */
const BUILDER_NAME_MAX = 64;
const MAX_TABS = 12;

export function fileTabId(
  tab: Pick<FileTab, "path" | "scope" | "machineId" | "root" | "contextPath">,
): string {
  const root = tab.root ?? tab.contextPath;
  const path = tab.scope && root ? `${root.replace(/\/$/, "")}/${tab.path}` : tab.path;
  return scopedId(`${tab.scope ?? "file"}:${path}`, tab.machineId);
}

export function commitTabId(hash: string, contextPath: string, machine?: string): string {
  return scopedId(`commit:${contextPath}:${hash}`, machine);
}

export function graphTabId(contextPath: string, machine?: string): string {
  return scopedId(`graph:${contextPath}`, machine);
}

export function changesTabId(contextPath: string, machine?: string): string {
  return scopedId(`changes:${contextPath}`, machine);
}

function hasDraft(tab: MainTab): boolean {
  return (
    tab.kind === "file" &&
    !tab.scope &&
    draftProtected(useFileDrafts.getState().drafts[draftKey(tab.machineId, tab.path)])
  );
}

function confirmClose(tabs: MainTab[]): boolean {
  const dirty = tabs.filter(hasDraft);
  return (
    dirty.length === 0 ||
    window.confirm(
      dirty.length === 1
        ? "Discard unsaved edits and close this file?"
        : `Discard unsaved edits in ${dirty.length} files?`,
    )
  );
}

interface MainTabsStore {
  tabs: MainTab[];
  order: string[];
  setOrder: (order: string[]) => void;
  /** `TERMINAL_TAB` or a tab id. */
  active: string;
  openFile: (tab: Omit<FileTab, "id" | "kind">) => void;
  clearFilePosition: (id: string, requestId: string) => void;
  openCommit: (tab: Omit<CommitTab, "id" | "kind">) => void;
  /**
   * Fill in a subject the opener did not know. Never activates. Takes the
   * tab id, which carries the machine the tab was opened on. The machine
   * selected now can be another one.
   */
  nameCommit: (id: string, subject: string) => void;
  openChanges: (tab: Omit<ChangesTab, "id" | "kind">) => void;
  openGraph: (tab: Omit<GraphTab, "id" | "kind">) => void;
  openSettings: () => void;
  openOverview: () => void;
  /** Open the theme builder tab and bring it to front. The builder store picks what it shows. */
  openThemeBuilder: () => void;
  /** Label the builder tab. Never activates, and does nothing without the tab. */
  nameThemeBuilder: (name: string, unsaved: boolean) => void;
  closeTab: (id: string) => void;
  closeTabs: (group: CloseGroup) => void;
  activate: (id: string) => void;
  showTerminal: () => void;
}

/**
 * Cut the strip down to `MAX_TABS`. The oldest file or commit goes first.
 * Graphs hold loaded pages and are where commits are opened from, and
 * settings, the overview and the theme builder are single tabs, so those go
 * only when nothing else can. A tab in `keep` never goes.
 */
export function trimTabs(tabs: MainTab[], keep: ReadonlySet<string>): MainTab[] {
  if (tabs.length <= MAX_TABS) return tabs;
  const next = [...tabs];
  const protectedIds = new Set([...keep, ...tabs.filter(hasDraft).map((tab) => tab.id)]);
  while (next.length > MAX_TABS) {
    let index = next.findIndex(
      (t) =>
        (t.kind === "file" || t.kind === "commit" || t.kind === "changes") &&
        !protectedIds.has(t.id),
    );
    if (index < 0) index = next.findIndex((t) => !protectedIds.has(t.id));
    if (index < 0) break;
    next.splice(index, 1);
  }
  return next;
}

/**
 * Replace a tab in place, or append it. A full strip drops a tab as
 * `trimTabs` picks it, never the new tab or the one in front.
 */
function upsert(tabs: MainTab[], tab: MainTab, active: string): MainTab[] {
  const existing = tabs.findIndex((t) => t.id === tab.id);
  if (existing < 0) return trimTabs([...tabs, tab], new Set([tab.id, active]));
  const next = [...tabs];
  next[existing] = tab;
  return next;
}

export function inGroup(tab: MainTab, group: CloseGroup): boolean {
  if (group === "all") return true;
  if (tab.kind === "commit" || tab.kind === "changes") return group === "diffs";
  if (tab.kind !== "file") return false;
  return group === "diffs" ? !!tab.scope : !tab.scope;
}

function isMainTab(value: unknown): value is MainTab {
  const tab = value as
    | Partial<FileTab>
    | Partial<CommitTab>
    | Partial<GraphTab>
    | Partial<ChangesTab>
    | Partial<SettingsTab>
    | Partial<OverviewTab>
    | Partial<ThemeBuilderTab>
    | null;
  if (tab?.kind === "settings") return tab.id === SETTINGS_TAB;
  if (tab?.kind === "overview") return tab.id === OVERVIEW_TAB;
  if (tab?.kind === "themeBuilder") return tab.id === THEME_BUILDER_TAB;
  if (!tab) return false;
  const origin = tab as TabOrigin;
  if (
    (origin.machineId !== undefined &&
      (typeof origin.machineId !== "string" || !/^[a-zA-Z0-9_-]+$/.test(origin.machineId))) ||
    (origin.sessionName != null && typeof origin.sessionName !== "string")
  )
    return false;
  if (tab?.kind === "graph" || tab?.kind === "changes")
    return (
      typeof tab.paneId === "string" &&
      typeof tab.contextPath === "string" &&
      tab.contextPath.startsWith("/") &&
      tab.id === (tab.kind === "graph" ? graphTabId : changesTabId)(tab.contextPath, tab.machineId)
    );
  if (tab?.kind === "commit")
    return (
      typeof tab.paneId === "string" &&
      typeof tab.subject === "string" &&
      typeof tab.contextPath === "string" &&
      typeof tab.hash === "string" &&
      /^[0-9a-f]{40,64}$/.test(tab.hash) &&
      (tab.id === commitTabId(tab.hash, tab.contextPath, tab.machineId) ||
        tab.id === scopedId(`commit:${tab.hash}`, tab.machineId))
    );
  return (
    tab?.kind === "file" &&
    typeof tab.paneId === "string" &&
    typeof tab.path === "string" &&
    (tab.root == null || typeof tab.root === "string") &&
    (tab.contextPath === undefined || typeof tab.contextPath === "string") &&
    (tab.id === fileTabId(tab as FileTab) ||
      tab.id === scopedId(`${tab.scope ?? "file"}:${tab.path}`, tab.machineId))
  );
}

/** The builder tab with only a label it can show: text up to 64 characters and a flag. */
function cleanBuilderTab(tab: ThemeBuilderTab): ThemeBuilderTab {
  const out: ThemeBuilderTab = { kind: "themeBuilder", id: THEME_BUILDER_TAB };
  if (typeof tab.name === "string" && tab.name.length <= BUILDER_NAME_MAX) out.name = tab.name;
  if (tab.unsaved === true) out.unsaved = true;
  return out;
}

/** Keep well formed tabs only, and an active id that still names one. */
export function restoreTabs(persisted: unknown): Pick<MainTabsStore, "tabs" | "active" | "order"> {
  const state = persisted as Partial<MainTabsStore> | undefined;
  const keep = new Set(typeof state?.active === "string" ? [state.active] : []);
  const tabs = Array.isArray(state?.tabs)
    ? trimTabs(
        state.tabs
          .filter(isMainTab)
          .map((tab) =>
            tab.kind === "themeBuilder"
              ? cleanBuilderTab(tab)
              : tab.kind === "file" && (tab.position || tab.commentJump)
                ? { ...tab, position: undefined, commentJump: undefined }
                : tab,
          ),
        keep,
      )
    : [];
  const migrated = new Map<string, string>();
  const restored = tabs.map((tab) => {
    if (tab.kind !== "commit" && tab.kind !== "file") return tab;
    const id =
      tab.kind === "file" ? fileTabId(tab) : commitTabId(tab.hash, tab.contextPath, tab.machineId);
    if (id === tab.id) return tab;
    migrated.set(tab.id, id);
    return { ...tab, id };
  });
  const active = tabs.find((t) => t.id === state?.active)?.id ?? TERMINAL_TAB;
  const order = Array.isArray(state?.order)
    ? [
        ...new Set(
          state.order
            .filter((id): id is string => typeof id === "string")
            .map((id) => migrated.get(id) ?? id),
        ),
      ]
    : [];
  return { tabs: restored, active: migrated.get(active) ?? active, order };
}

/** Preserve positions, optionally grouping terminals before newly opened buffers. */
export function reconcileTabOrder(
  order: string[],
  visible: string[],
  terminalsFirst?: readonly string[],
): string[] {
  const remaining = new Set(visible);
  const next = order.filter((id) => remaining.delete(id));
  if (!terminalsFirst) return [...next, ...remaining];
  const terminals = new Set(terminalsFirst);
  return [
    ...next.filter((id) => terminals.has(id)),
    ...[...remaining].filter((id) => terminals.has(id)),
    ...[...remaining].filter((id) => !terminals.has(id)),
    ...next.filter((id) => !terminals.has(id)),
  ];
}

export function moveTabInOrder(
  order: string[],
  id: string,
  target: string,
  side: "before" | "after",
): string[] {
  if (id === target || !order.includes(id) || !order.includes(target)) return order;
  const next = order.filter((item) => item !== id);
  next.splice(next.indexOf(target) + (side === "after" ? 1 : 0), 0, id);
  return next;
}

/**
 * Open tabs live in `localStorage`, so they come back after a reload or a
 * restart.
 */
function storage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    // Storage blocked by the browser. Tabs last until the page goes.
    return null;
  }
}

export const tabStorage: StateStorage = {
  getItem: (key) => storage()?.getItem(key) ?? null,
  setItem: (key, value) => storage()?.setItem(key, value),
  removeItem: (key) => storage()?.removeItem(key),
};

export const useMainTabsStore = create<MainTabsStore>()(
  persist(
    (set) => ({
      tabs: [],
      order: [],
      setOrder: (order) =>
        set((s) =>
          order.length === s.order.length && order.every((id, index) => id === s.order[index])
            ? s
            : { order },
        ),
      active: TERMINAL_TAB,
      clearFilePosition: (id, requestId) =>
        set((s) => ({
          tabs: s.tabs.map((tab) =>
            tab.kind === "file" &&
            tab.id === id &&
            (tab.position?.requestId === requestId || tab.commentJump?.requestId === requestId)
              ? { ...tab, position: undefined, commentJump: undefined }
              : tab,
          ),
        })),
      openFile: (input) =>
        set((s) => {
          // Same file again: refresh what it points at, keep its place.
          const origin = { ...tabOrigin(), ...input };
          const id = fileTabId(origin);
          return {
            tabs: upsert(s.tabs, { ...origin, kind: "file", id }, s.active),
            active: id,
          };
        }),
      openCommit: (input) =>
        set((s) => {
          const origin = { ...tabOrigin(), ...input };
          const id = commitTabId(input.hash, input.contextPath, origin.machineId);
          const known = s.tabs.find((t) => t.id === id);
          // A parent link knows no subject. Keep the one already shown.
          const subject = input.subject || (known?.kind === "commit" ? known.subject : "");
          return {
            tabs: upsert(s.tabs, { ...origin, subject, kind: "commit", id }, s.active),
            active: id,
          };
        }),
      nameCommit: (id, subject) =>
        set((s) => {
          const index = s.tabs.findIndex((t) => t.id === id);
          const tab = s.tabs[index];
          if (tab?.kind !== "commit" || tab.subject === subject) return s;
          const tabs = [...s.tabs];
          tabs[index] = { ...tab, subject };
          return { tabs };
        }),
      openChanges: (input) =>
        set((s) => {
          const origin = { ...tabOrigin(), ...input };
          const id = changesTabId(input.contextPath, origin.machineId);
          return {
            tabs: upsert(s.tabs, { ...origin, kind: "changes", id }, s.active),
            active: id,
          };
        }),
      openGraph: (input) =>
        set((s) => {
          const origin = { ...tabOrigin(), ...input };
          const id = graphTabId(input.contextPath, origin.machineId);
          return {
            tabs: upsert(s.tabs, { ...origin, kind: "graph", id }, s.active),
            active: id,
          };
        }),
      openSettings: () =>
        set((s) => ({
          tabs: upsert(s.tabs, { kind: "settings", id: SETTINGS_TAB }, s.active),
          active: SETTINGS_TAB,
        })),
      openOverview: () =>
        set((s) => ({
          tabs: upsert(s.tabs, { kind: "overview", id: OVERVIEW_TAB }, s.active),
          active: OVERVIEW_TAB,
        })),
      openThemeBuilder: () =>
        set((s) => {
          // Keep the label it has until the builder names it again.
          const known = s.tabs.find((tab) => tab.id === THEME_BUILDER_TAB);
          const tab: ThemeBuilderTab =
            known?.kind === "themeBuilder"
              ? known
              : { kind: "themeBuilder", id: THEME_BUILDER_TAB };
          return { tabs: upsert(s.tabs, tab, s.active), active: THEME_BUILDER_TAB };
        }),
      nameThemeBuilder: (name, unsaved) =>
        set((s) => {
          const index = s.tabs.findIndex((tab) => tab.id === THEME_BUILDER_TAB);
          const tab = s.tabs[index];
          if (tab?.kind !== "themeBuilder") return s;
          const label = name.slice(0, BUILDER_NAME_MAX);
          if (tab.name === label && !!tab.unsaved === unsaved) return s;
          const tabs = [...s.tabs];
          tabs[index] = cleanBuilderTab({ ...tab, name: label, unsaved });
          return { tabs };
        }),
      closeTab: (id) =>
        set((s) => {
          const index = s.tabs.findIndex((t) => t.id === id);
          if (index < 0 || !confirmClose([s.tabs[index]!])) return s;
          const tabs = s.tabs.filter((t) => t.id !== id);
          if (s.active !== id) return { tabs };
          // Closing the open tab lands on its neighbour, then on the terminal.
          const next = tabs[index] ?? tabs[index - 1];
          return { tabs, active: next?.id ?? TERMINAL_TAB };
        }),
      closeTabs: (group) =>
        set((s) => {
          if (!confirmClose(s.tabs.filter((tab) => inGroup(tab, group)))) return s;
          const tabs = s.tabs.filter((t) => !inGroup(t, group));
          if (tabs.length === s.tabs.length) return s;
          const index = s.tabs.findIndex((t) => t.id === s.active);
          const current = s.tabs[index];
          if (!current || !inGroup(current, group)) return { tabs };
          // The open tab went too. Land on the nearest one left after it, then
          // before it, then on the terminal.
          const kept = s.tabs.map((t) => !inGroup(t, group));
          const after = kept.indexOf(true, index + 1);
          const next = s.tabs[after >= 0 ? after : kept.lastIndexOf(true, index)];
          return { tabs, active: next?.id ?? TERMINAL_TAB };
        }),
      activate: (active) => set({ active }),
      showTerminal: () => set({ active: TERMINAL_TAB }),
    }),
    {
      name: "tmuxde-main-tabs",
      version: 1,
      storage: createJSONStorage(() => tabStorage),
      partialize: (state) => ({ tabs: state.tabs, active: state.active, order: state.order }),
      merge: (persisted, current) => ({ ...current, ...restoreTabs(persisted) }),
    },
  ),
);

// Dispose drafts and retained editor models only after a tab really closes.
useMainTabsStore.subscribe((state, previous) => {
  const kept = new Set(state.tabs.map((tab) => tab.id));
  for (const tab of previous.tabs) {
    if (tab.kind === "file" && !tab.scope && !kept.has(tab.id))
      closeDraft(draftKey(tab.machineId, tab.path));
  }
});
