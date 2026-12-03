import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useConnectionStore } from "@/features/connection/connection-store";
import { machineId } from "@/features/connection/machine-context";
import { useExplorerStore } from "@/features/workspace/explorer-store";
import { useVisibleInterval } from "@/shared/use-visible-interval";
import { useRepoWatchStore, watchHealthy } from "./repo-watch-store";
import { repositoryRequest, type RepositoryClient } from "./repository-request";
import type { RepositoryContext, RepositoryStatus } from "./use-repository-state";
import { useRepositoryQuery } from "./use-repository-query";

type Loaded = { status?: RepositoryStatus; error?: string };
type Summary = { branch: string | null; changes: number; truncated: boolean };
type Reported = { root: string; summary?: Summary; error?: string };

export type WorkspaceGroup = {
  root: string;
  /** The pane's own repository. Its status comes from the pane. */
  primary: boolean;
  open: boolean;
  /** Changed files. Loaded only while the group is open. */
  status?: RepositoryStatus;
  /** Counts the server reported with discovery. */
  summary?: Summary;
  error?: string;
};

/** Nested groups opened without a click. Keeps the first load small. */
const AUTO_OPEN = 3;
/** Separates roots in keys. Paths cannot hold it. */
const SEP = "\0";

/** Changed files a group shows: live entries when loaded, else the summary. */
export function changeCount(group: WorkspaceGroup): number | undefined {
  return group.status?.entries.length ?? group.summary?.changes;
}

/** A nested repository known to have no changes. Changes folds these into one row. */
export function isCleanGroup(group: WorkspaceGroup): boolean {
  return !group.primary && !group.error && changeCount(group) === 0;
}

/**
 * Nested roots that open without a click: the first dirty ones by path.
 * Without counts, from an older agent, the first ones.
 */
export function autoOpenRoots(
  nested: string[],
  summaries: ReadonlyMap<string, { summary?: Summary }> | null,
): Set<string> {
  const dirty = summaries
    ? nested.filter((root) => (summaries.get(root)?.summary?.changes ?? 0) > 0)
    : nested;
  return new Set(dirty.slice(0, AUTO_OPEN));
}

/**
 * Repositories under the pane workspace. One `workspace` request returns
 * every root with its change count. Open groups load their entries. Watch
 * events and changed counts reload only the groups they touch.
 */
export function useWorkspaceChanges(
  client: RepositoryClient | null,
  paneId: string | null,
  context: RepositoryContext | undefined,
  parent: RepositoryStatus | undefined,
  refresh: number,
  visible: boolean,
) {
  const supported = useConnectionStore((s) => s.features.has("repo:roots"));
  const summarized = useConnectionStore((s) => s.features.has("repo:workspace"));
  const [revision, setRevision] = useState(0);
  useVisibleInterval(() => setRevision((n) => n + 1), 30_000, {
    enabled: visible && !!context && supported,
  });
  const primary = context?.root;
  const path = primary ?? context?.path;
  const query = useRepositoryQuery(
    client,
    supported && path && paneId
      ? { id: paneId, path, action: summarized ? "workspace" : "roots" }
      : null,
    refresh + revision,
    { keepOnRefresh: true },
  );
  const result = query.result;
  const reported = useMemo(() => {
    const items: Reported[] =
      result?.kind === "workspace"
        ? result.roots
        : result?.kind === "roots"
          ? result.roots.map((root) => ({ root }))
          : [];
    return new Map(items.map((item) => [item.root, item]));
  }, [result]);
  const scanTruncated =
    result?.kind === "workspace" || result?.kind === "roots" ? result.truncated : undefined;
  // A rescan that finds the same roots keeps the same list, so nothing reloads.
  const nestedKey = [...reported.keys()].filter((root) => root !== primary).join(SEP);
  const nested = useMemo(() => (nestedKey ? nestedKey.split(SEP) : []), [nestedKey]);

  const [choices, setChoices] = useState<{ path?: string; open: Record<string, boolean> }>({
    open: {},
  });
  const chosen = choices.path === path ? choices.open : undefined;
  const autoOpen = useMemo(
    () => autoOpenRoots(nested, summarized ? reported : null),
    [nested, reported, summarized],
  );
  const isOpen = (root: string) => chosen?.[root] ?? (root === primary || autoOpen.has(root));
  const setOpen = useCallback(
    (root: string, open: boolean) =>
      setChoices((previous) => ({
        path,
        open: { ...(previous.path === path ? previous.open : {}), [root]: open },
      })),
    [path],
  );
  const openNested = nested.filter(isOpen);

  const [loaded, setLoaded] = useState<{
    path: string;
    client: RepositoryClient;
    values: Record<string, Loaded>;
  }>();
  const load = useRef<((root: string) => void) | null>(null);
  const watched = useRef(new Set<string>());
  const requested = useRef(new Map<string, string>());
  useEffect(() => {
    requested.current = new Map();
    if (!client || !paneId || !path) return;
    const controller = new AbortController();
    const owner = machineId();
    const pending = new Set<string>();
    const active = new Set<string>();
    let timer: ReturnType<typeof setTimeout>;
    const save = (root: string, value: Loaded) => {
      setLoaded((previous) => ({
        path,
        client,
        values: {
          ...(previous?.client === client && previous.path === path ? previous.values : {}),
          [root]: value,
        },
      }));
    };
    const read = async (root: string) => {
      try {
        const status = await repositoryRequest(
          client,
          { id: paneId, path: root, action: "status" },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        if (status.kind !== "status" || status.root !== root)
          throw new Error("Repository moved. Refresh Changes.");
        useExplorerStore.getState().reconcileGit(owner, status);
        save(root, { status });
      } catch (error) {
        if (!controller.signal.aborted)
          save(root, { error: error instanceof Error ? error.message : "Could not load changes." });
      } finally {
        active.delete(root);
        pump();
      }
    };
    function pump() {
      if (controller.signal.aborted) return;
      for (const root of pending) {
        if (active.size >= 4) break;
        if (active.has(root)) continue;
        pending.delete(root);
        active.add(root);
        void read(root);
      }
    }
    load.current = (root) => {
      pending.add(root);
      pump();
    };
    const stop = useRepoWatchStore.subscribe((next, prev) => {
      const change = next.lastChange;
      if (!change || change === prev.lastChange || !watched.current.has(change.root)) return;
      pending.add(change.root);
      clearTimeout(timer);
      timer = setTimeout(pump, 180);
    });
    return () => {
      controller.abort();
      clearTimeout(timer);
      stop();
      load.current = null;
    };
  }, [client, paneId, path]);

  // Each open group reloads when its version moves: a manual refresh, a new
  // count from discovery, or a poll while no watch covers it.
  const watches = useRepoWatchStore((s) => s.roots);
  const versions = openNested
    .map((root) => {
      const item = reported.get(root);
      const counted = item?.summary
        ? `${item.summary.changes}:${item.summary.branch}:${item.summary.truncated}`
        : (item?.error ?? "");
      const poll = watchHealthy(watches[root]) ? "" : revision;
      return `${root}${SEP}${refresh}:${counted}:${poll}`;
    })
    .join("\n");
  useEffect(() => {
    const lines = versions ? versions.split("\n") : [];
    const open = new Map(lines.map((line) => line.split(SEP) as [string, string]));
    watched.current = new Set(open.keys());
    // Hidden lists load nothing. Showing them again reloads every open group.
    if (!visible) {
      requested.current.clear();
      return;
    }
    for (const root of requested.current.keys())
      if (!open.has(root)) requested.current.delete(root);
    for (const [root, version] of open) {
      if (requested.current.get(root) === version) continue;
      requested.current.set(root, version);
      load.current?.(root);
    }
  }, [versions, visible, client, paneId, path]);

  const values = loaded?.path === path && loaded?.client === client ? loaded?.values : undefined;
  const groups: WorkspaceGroup[] = [
    ...(primary
      ? [
          {
            root: primary,
            primary: true,
            open: isOpen(primary),
            status: parent?.root === primary ? parent : undefined,
          },
        ]
      : []),
    ...nested.map((root) => {
      const item = reported.get(root);
      const open = isOpen(root);
      const live = open ? values?.[root] : undefined;
      return {
        root,
        primary: false,
        open,
        status: live?.status,
        summary: item?.summary,
        error: live ? live.error : item?.error,
      };
    }),
  ];
  return {
    groups,
    setOpen,
    count: groups.reduce((n, g) => n + (changeCount(g) ?? 0), 0),
    truncated:
      !!scanTruncated || groups.some((g) => (g.status ? g.status.truncated : g.summary?.truncated)),
    /** Some groups have no count yet. */
    partial: groups.some((g) => !g.primary && changeCount(g) === undefined && !g.error),
    scanTruncated,
    loading: query.loading && !result,
    error: query.error,
    supported,
  };
}
export type WorkspaceChanges = ReturnType<typeof useWorkspaceChanges>;
