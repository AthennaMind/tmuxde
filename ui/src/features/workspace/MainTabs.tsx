import { CommentComposer } from "@/features/files/CommentComposer";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { draftKey, draftModified, useFileDrafts } from "@/features/files/fileDrafts";
import { useCallback, useEffect, useId, useMemo } from "react";
import {
  GitCommitHorizontal,
  GitCompareArrows,
  GitGraph,
  LayoutGrid,
  Palette,
  Settings,
  SquareTerminal,
  X,
} from "lucide-react";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger, MenuItem, cx } from "@/shared/ui/kit";
import { RepositoryFileIcon } from "@/features/files/RepositoryFileIcon";
import {
  inGroup,
  reconcileTabOrder,
  useMainTabsStore,
  TERMINAL_TAB,
  type CloseGroup,
  type FileTab,
  type TabOrigin,
} from "./mainTabsStore";
import { useMachineStore } from "@/features/connection/machineStore";
import { LAST_SESSION_KEY, clearStored } from "@/features/connection/storageKeys";
import { activateView, openMachineSession } from "./workspaceTarget";
import { terminalViewId } from "./viewStep";
import { useTabReorder } from "./useTabReorder";
import { useSessionStore } from "@/features/session/sessionStore";

const SCOPE_SHORT = { staged: "staged", unstaged: "diff", untracked: "new" };

function tabLabel(tab: FileTab) {
  return tab.path.split("/").pop() || tab.path;
}

/**
 * Terminal plus every open file, settings, the overview and the theme
 * builder, above the desktop main area.
 *
 * Session tabs are unique per machine and session. File and repository tabs
 * retain their origin when another terminal becomes active.
 */
export function MainTabs() {
  const tabs = useMainTabsStore((s) => s.tabs);
  const active = useMainTabsStore((s) => s.active);
  const terminalsFirst = useSettingsStore((s) => s.keepTerminalTabsFirst);
  const savedOrder = useMainTabsStore((s) => s.order);
  const setOrder = useMainTabsStore((s) => s.setOrder);
  const reorderHelp = useId();
  const activate = activateView;
  const drafts = useFileDrafts((state) => state.drafts);
  const closeTab = useMainTabsStore((s) => s.closeTab);
  const closeTabs = useMainTabsStore((s) => s.closeTabs);
  const session = useSessionStore((s) => s.activeSessionId);

  const terminals = useMachineStore((s) => s.terminals);
  const machines = useMachineStore((s) => s.machines);
  const activeMachine = useMachineStore((s) => s.activeMachine);
  const machineName = (id: string) => machines.find((machine) => machine.id === id)?.name ?? id;

  const originName = (tab: TabOrigin) =>
    machines.length > 1 ? machineName(tab.machineId ?? "local") : undefined;

  const closeTerminal = (machine: string, name: string) => {
    useMachineStore.getState().closeTerminal(machine, name);
    if (machine !== activeMachine || name !== session) return;
    const remaining = useMachineStore.getState().terminals;
    const next = remaining.at(-1);
    if (next) openMachineSession(next.machineId, next.sessionName);
    else {
      useSessionStore.getState().setActiveSession(null);
      clearStored(LAST_SESSION_KEY);
    }
  };

  const terminalIds = useMemo(() => terminals.map(terminalViewId), [terminals]);
  const terminalSet = useMemo(() => new Set(terminalIds), [terminalIds]);
  const order = useMemo(
    () =>
      reconcileTabOrder(
        savedOrder,
        [...terminalIds, ...tabs.map((tab) => tab.id)],
        terminalsFirst ? terminalIds : undefined,
      ),
    [savedOrder, terminalIds, tabs, terminalsFirst],
  );
  const canMove = useCallback(
    (id: string, destination: string) =>
      !terminalsFirst || terminalSet.has(id) === terminalSet.has(destination),
    [terminalsFirst, terminalSet],
  );
  const { navProps, dragging, target, announcement } = useTabReorder(order, setOrder, canMove);
  useEffect(() => {
    setOrder(order);
  }, [order, setOrder]);
  const reorderProps = (id: string) => ({
    id,
    reorderHelp,
    dragging: dragging === id,
    dropSide: dragging !== id && target?.id === id ? target.side : undefined,
  });

  if (!tabs.length && !terminals.length) return null;

  const has = (group: CloseGroup) => tabs.some((tab) => inGroup(tab, group));

  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={
          <nav
            {...navProps}
            aria-label="Open views"
            className="tmuxde-main-tabs flex min-h-11 shrink-0 items-end gap-0.5 overflow-x-auto border-b px-1.5 font-chrome scrollbar-none"
          >
            {[
              ...terminals.map((terminal) => (
                <Tab
                  key={terminalViewId(terminal)}
                  {...reorderProps(terminalViewId(terminal))}
                  label={terminal.sessionName}
                  detail={machineName(terminal.machineId)}
                  title={`${terminal.sessionName} on ${machineName(terminal.machineId)}`}
                  icon={<SquareTerminal className="h-3.5 w-3.5 shrink-0" aria-hidden />}
                  active={
                    active === TERMINAL_TAB &&
                    terminal.machineId === activeMachine &&
                    terminal.sessionName === session
                  }
                  onSelect={() => openMachineSession(terminal.machineId, terminal.sessionName)}
                  onClose={() => closeTerminal(terminal.machineId, terminal.sessionName)}
                />
              )),
              ...tabs.map((tab) =>
                tab.kind === "commit" ? (
                  <Tab
                    key={tab.id}
                    {...reorderProps(tab.id)}
                    label={tab.subject || tab.hash.slice(0, 7)}
                    detail={[tab.subject ? tab.hash.slice(0, 7) : undefined, originName(tab)]
                      .filter(Boolean)
                      .join(" · ")}
                    title={`${tab.hash.slice(0, 7)} ${tab.subject} (${machineName(tab.machineId ?? "local")})`.trim()}
                    icon={<GitCommitHorizontal className="h-3.5 w-3.5 shrink-0" aria-hidden />}
                    active={active === tab.id}
                    onSelect={() => activate(tab.id)}
                    onClose={() => {
                      closeTab(tab.id);
                      activateView(useMainTabsStore.getState().active);
                    }}
                  />
                ) : tab.kind === "graph" || tab.kind === "changes" ? (
                  <Tab
                    key={tab.id}
                    {...reorderProps(tab.id)}
                    label={tab.kind === "graph" ? "Graph" : "Current changes"}
                    detail={[
                      tab.contextPath.replace(/\/+$/, "").split("/").pop() || tab.contextPath,
                      originName(tab),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    title={`${tab.kind === "graph" ? "Graph" : "Current changes"} of ${tab.contextPath}`}
                    icon={
                      tab.kind === "graph" ? (
                        <GitGraph className="h-3.5 w-3.5 shrink-0" aria-hidden />
                      ) : (
                        <GitCompareArrows className="h-3.5 w-3.5 shrink-0" aria-hidden />
                      )
                    }
                    active={active === tab.id}
                    onSelect={() => activate(tab.id)}
                    onClose={() => {
                      closeTab(tab.id);
                      activateView(useMainTabsStore.getState().active);
                    }}
                  />
                ) : tab.kind === "settings" ? (
                  <Tab
                    key={tab.id}
                    {...reorderProps(tab.id)}
                    label="Settings"
                    icon={<Settings className="h-3.5 w-3.5 shrink-0" aria-hidden />}
                    active={active === tab.id}
                    onSelect={() => activate(tab.id)}
                    onClose={() => {
                      closeTab(tab.id);
                      activateView(useMainTabsStore.getState().active);
                    }}
                  />
                ) : tab.kind === "overview" ? (
                  <Tab
                    key={tab.id}
                    {...reorderProps(tab.id)}
                    label="Overview"
                    icon={<LayoutGrid className="h-3.5 w-3.5 shrink-0" aria-hidden />}
                    active={active === tab.id}
                    onSelect={() => activate(tab.id)}
                    onClose={() => {
                      closeTab(tab.id);
                      activateView(useMainTabsStore.getState().active);
                    }}
                  />
                ) : tab.kind === "themeBuilder" ? (
                  // Closing keeps the drafts. The builder offers them again.
                  <Tab
                    key={tab.id}
                    {...reorderProps(tab.id)}
                    label={`${tab.name || "Theme builder"}${tab.unsaved ? " *" : ""}`}
                    title={
                      tab.name
                        ? `Theme builder: ${tab.name}${tab.unsaved ? ", not saved" : ""}`
                        : "Theme builder"
                    }
                    icon={<Palette className="h-3.5 w-3.5 shrink-0" aria-hidden />}
                    active={active === tab.id}
                    onSelect={() => activate(tab.id)}
                    onClose={() => {
                      closeTab(tab.id);
                      activateView(useMainTabsStore.getState().active);
                    }}
                  />
                ) : (
                  <Tab
                    key={tab.id}
                    {...reorderProps(tab.id)}
                    label={`${tabLabel(tab)}${!tab.scope && draftModified(drafts[draftKey(tab.machineId, tab.path)]) ? " *" : ""}`}
                    detail={[tab.scope ? SCOPE_SHORT[tab.scope] : undefined, originName(tab)]
                      .filter(Boolean)
                      .join(" · ")}
                    title={tab.scope ? `${tab.path} (${tab.scope} changes)` : tab.path}
                    icon={<RepositoryFileIcon path={tab.path} size="sm" />}
                    active={active === tab.id}
                    onSelect={() => activate(tab.id)}
                    onClose={() => {
                      closeTab(tab.id);
                      activateView(useMainTabsStore.getState().active);
                    }}
                  />
                ),
              ),
            ].sort((a, b) => order.indexOf(String(a.key)) - order.indexOf(String(b.key)))}
            <span id={reorderHelp} className="sr-only">
              Drag to reorder, or press Alt+ArrowLeft or Alt+ArrowRight.
              {terminalsFirst && " Terminal tabs stay first. Reorder within each group."}
            </span>
            <span className="sr-only" role="status">
              {announcement}
            </span>
            <CommentComposer machine={activeMachine} workspaceReview />
          </nav>
        }
      />
      <ContextMenuContent>
        <MenuItem onSelect={() => closeTabs("all")}>Close all</MenuItem>
        <MenuItem disabled={!has("diffs")} onSelect={() => closeTabs("diffs")}>
          Close diffs
        </MenuItem>
        <MenuItem disabled={!has("files")} onSelect={() => closeTabs("files")}>
          Close files
        </MenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

function Tab({
  id,
  reorderHelp,
  dragging,
  dropSide,
  label,
  detail,
  title,
  icon,
  active,
  onSelect,
  onClose,
}: {
  id: string;
  reorderHelp: string;
  dragging: boolean;
  dropSide?: "before" | "after";
  label: string;
  detail?: string;
  title?: string;
  icon: React.ReactNode;
  active: boolean;
  onSelect: () => void;
  onClose?: () => void;
}) {
  return (
    <div
      data-view-id={id}
      className={cx(
        "group relative -mb-px flex h-9 max-w-64 shrink-0 items-center rounded-t-md border border-b-0 text-ui-md",
        dragging && "opacity-40",
        dropSide === "before" &&
          "before:absolute before:inset-y-0 before:-left-px before:w-0.5 before:bg-brand",
        dropSide === "after" &&
          "after:absolute after:inset-y-0 after:-right-px after:w-0.5 after:bg-brand",
        active
          ? "border-line bg-surface-base text-text"
          : "border-transparent text-text-muted hover:bg-surface-hover/50 hover:text-text",
      )}
      onAuxClick={(event) => {
        // Middle click closes, like a browser tab.
        if (event.button === 1 && onClose) {
          event.preventDefault();
          onClose();
        }
      }}
    >
      <button
        type="button"
        data-view-handle
        draggable
        aria-describedby={reorderHelp}
        aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
        aria-current={active ? "page" : undefined}
        title={title ?? label}
        onClick={onSelect}
        className={cx(
          "flex h-full min-w-0 cursor-grab items-center active:cursor-grabbing gap-1.5 rounded-t-md focus-visible:outline-none focus-visible:ring-focus focus-visible:ring-inset focus-visible:ring-focus-ring",
          onClose ? "ps-3 pe-1" : "px-3",
        )}
      >
        {icon}
        <span className="truncate">{label}</span>
        {detail && (
          <span className="max-w-28 shrink-0 truncate text-xs text-text-muted">{detail}</span>
        )}
      </button>
      {onClose && (
        <button
          type="button"
          aria-label={`Close ${label}`}
          title="Close"
          onClick={onClose}
          className={cx(
            "me-1 flex h-6 w-6 shrink-0 items-center justify-center rounded text-text-muted hover:bg-surface-hover hover:text-text focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-focus focus-visible:ring-focus-ring",
            !active && "opacity-0 group-hover:opacity-100",
          )}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
