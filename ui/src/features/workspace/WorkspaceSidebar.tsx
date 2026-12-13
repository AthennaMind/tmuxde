import { useEffect, useRef, useState } from "react";
import {
  FolderTree,
  GitCompareArrows,
  LayoutGrid,
  History,
  Images,
  Settings,
  SquareTerminal,
} from "lucide-react";
import { MachineContent } from "./MachineWorkspace";
import { cx } from "@/shared/ui/kit";
import type { ConnectionState } from "@/protocol";
import { getRelayClient } from "@/features/connection/useWebsocket";
import { usePhotoHistory } from "@/features/photos/usePhotoHistory";
import { readStored, writeStored } from "@/features/connection/storageKeys";
import { DictationButton } from "@/features/dictation/DictationButton";
import { useShortcutTitle } from "@/features/keybindings/shortcutLabel";
import { filesDisabled, useConnectionStore } from "@/features/connection/connectionStore";
import { OVERVIEW_TAB, SETTINGS_TAB, useMainTabsStore } from "./mainTabsStore";
import {
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  useUiStore,
  type SidebarView,
} from "./uiStore";
import { MachinesTree } from "./MachinesTree";
import { FilesView } from "@/features/files/FilesView";
import { useWorkspaceChanges } from "@/features/repository/useWorkspaceChanges";
import { ChangesView } from "@/features/repository/ChangesView";
import { HistoryView } from "@/features/repository/HistoryView";
import { PhotosView } from "@/features/photos/PhotosView";
import { useRepositoryState } from "@/features/repository/useRepositoryState";

const PREFS_KEY = "tmuxde-sidebar";
const VIEWS: SidebarView[] = ["sessions", "files", "changes", "history", "photos"];
/** Views that read the active pane's repository. */
const REPO_VIEWS: SidebarView[] = ["files", "changes", "history"];

/** Load view, width and collapsed state once, then save on every change. */
function useSidebarPrefs() {
  useEffect(() => {
    try {
      const raw = readStored(PREFS_KEY);
      const saved = raw
        ? (JSON.parse(raw) as {
            view?: SidebarView;
            width?: number;
            collapsed?: boolean;
          })
        : null;
      if (saved) {
        const ui = useUiStore.getState();
        if (saved.view && VIEWS.includes(saved.view))
          useUiStore.setState({ sidebarView: saved.view });
        if (typeof saved.width === "number") ui.setSidebarWidth(saved.width);
        if (typeof saved.collapsed === "boolean")
          useUiStore.setState({ sidebarCollapsed: saved.collapsed });
      }
    } catch {
      /* Bad JSON or no storage. Defaults stand. */
    }
    return useUiStore.subscribe((s, prev) => {
      if (
        s.sidebarView === prev.sidebarView &&
        s.sidebarWidth === prev.sidebarWidth &&
        s.sidebarCollapsed === prev.sidebarCollapsed
      )
        return;
      try {
        writeStored(
          PREFS_KEY,
          JSON.stringify({
            view: s.sidebarView,
            width: s.sidebarWidth,
            collapsed: s.sidebarCollapsed,
          }),
        );
      } catch {
        /* Storage full or blocked. Keep it for this visit. */
      }
    });
  }, []);
}

/** Root CSS variable that holds where the sidebar ends, in pixels. */
const SIDEBAR_END = "--sidebar-end";

/**
 * Publishes the sidebar's trailing edge on the root element. Title bar tabs
 * in the desktop app and installed windows start there, see globals.css. The
 * observer follows resizes and collapse, and unmount clears the value.
 */
function useSidebarEnd(ref: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement.style;
    const update = () =>
      root.setProperty(SIDEBAR_END, `${Math.round(element.getBoundingClientRect().right)}px`);
    const observer = new ResizeObserver(update);
    observer.observe(element);
    update();
    return () => {
      observer.disconnect();
      root.removeProperty(SIDEBAR_END);
    };
  }, [ref]);
}

/**
 * Desktop sidebar: an icon rail and one panel.
 *
 * The rail is always there, so a collapsed sidebar still reaches every view.
 * The panel shows one view at a time at full height and can be resized from
 * its trailing edge.
 */
export function WorkspaceSidebar({ onCreateSession }: { onCreateSession: () => void }) {
  useSidebarPrefs();
  const rootRef = useRef<HTMLDivElement>(null);
  useSidebarEnd(rootRef);
  const collapsed = useUiStore((s) => s.sidebarCollapsed);
  const view = useUiStore((s) => s.sidebarView);
  const toggleView = useUiStore((s) => s.toggleSidebarView);
  const showView = useUiStore((s) => s.showSidebarView);
  const capabilities = useConnectionStore((s) => s.capabilities);
  const noFiles = filesDisabled(capabilities);
  const { paths } = usePhotoHistory();
  const settingsActive = useMainTabsStore((s) => s.active === SETTINGS_TAB);
  const overviewActive = useMainTabsStore((s) => s.active === OVERVIEW_TAB);
  const overviewLabel = useShortcutTitle("Overview", "overview.toggle");
  const filesLabel = useShortcutTitle("Files", "sidebar.files");

  const [changeCount, setChangeCount] = useState(0);
  // A share without file access has no repository views to show.
  useEffect(() => {
    if (noFiles && REPO_VIEWS.includes(view)) showView("sessions");
  }, [noFiles, view, showView]);

  const open = (v: SidebarView) => !collapsed && view === v;

  return (
    <div ref={rootRef} className="flex shrink-0 font-chrome">
      <nav
        aria-label="Sidebar"
        className="flex w-12 shrink-0 flex-col items-center gap-1 border-e bg-surface-sunken py-1.5"
      >
        {/* Overview tab first. A second click goes back to the terminal. */}
        <RailButton
          label={overviewLabel}
          icon={LayoutGrid}
          active={overviewActive}
          onClick={() => {
            const tabs = useMainTabsStore.getState();
            if (overviewActive) tabs.showTerminal();
            else tabs.openOverview();
          }}
        />
        <RailButton
          label="Sessions"
          icon={SquareTerminal}
          active={open("sessions")}
          onClick={() => toggleView("sessions")}
        />
        {!noFiles && (
          <>
            <RailButton
              label={filesLabel}
              icon={FolderTree}
              active={open("files")}
              onClick={() => toggleView("files")}
            />
            <RailButton
              label={
                changeCount
                  ? `Changes, ${changeCount} file${changeCount === 1 ? "" : "s"}`
                  : "Changes"
              }
              icon={GitCompareArrows}
              active={open("changes")}
              badge={changeCount}
              onClick={() => toggleView("changes")}
            />
            <RailButton
              label="History"
              icon={History}
              active={open("history")}
              onClick={() => toggleView("history")}
            />
          </>
        )}
        <RailButton
          label={paths.length ? `Photos, ${paths.length}` : "Photos"}
          icon={Images}
          active={open("photos")}
          onClick={() => toggleView("photos")}
        />

        <div className="mt-auto flex flex-col items-center gap-1">
          <DictationButton variant="rail" />
          <RailConnection />
          {/* Opens settings as a main-area tab. A second click goes back to
              the terminal and leaves the tab open. */}
          <RailButton
            label="Settings"
            icon={Settings}
            active={settingsActive}
            onClick={() => {
              const tabs = useMainTabsStore.getState();
              if (settingsActive) tabs.showTerminal();
              else tabs.openSettings();
            }}
          />
        </div>
      </nav>

      <div className={cx("min-h-0", collapsed ? "hidden" : "flex")}>
        <SidebarPanel>
          <div className={cx("min-h-0 flex-1 flex-col", view === "sessions" ? "flex" : "hidden")}>
            <MachinesTree
              onCreateSession={onCreateSession}
              visible={!collapsed && view === "sessions"}
            />
          </div>
          <MachineContent>
            <RepositoryViews view={view} noFiles={noFiles} onChangeCount={setChangeCount} />
            {view === "photos" && <PhotosView />}
          </MachineContent>
        </SidebarPanel>
      </div>
    </div>
  );
}

/** Pane-specific requests reset independently of sidebar tree and scroll. */
function RepositoryViews({
  view,
  noFiles,
  onChangeCount,
}: {
  view: SidebarView;
  noFiles: boolean;
  onChangeCount: (count: number) => void;
}) {
  const collapsed = useUiStore((s) => s.sidebarCollapsed);
  const watching = !collapsed && REPO_VIEWS.includes(view);
  const repo = useRepositoryState(watching);
  const { refreshStatus } = repo;
  const workspace = useWorkspaceChanges(
    repo.client,
    repo.paneId,
    repo.context,
    repo.status,
    repo.refreshKey,
    watching && (view === "changes" || view === "history"),
  );
  const count = workspace.count;
  useEffect(() => onChangeCount(count), [count, onChangeCount]);
  useEffect(() => {
    if (watching) refreshStatus();
  }, [watching, view, refreshStatus]);
  if (noFiles) return null;
  if (view === "files") return <FilesView repo={repo} />;
  if (view === "changes") return <ChangesView repo={repo} workspace={workspace} />;
  if (view === "history") return <HistoryView repo={repo} workspace={workspace} />;
  return null;
}

/**
 * The resizable panel. It alone reads the width, so a drag re-renders this box
 * and its handle. The view comes in as `children`, elements the sidebar made,
 * and React skips them. Reading the width in the sidebar re-rendered the whole
 * view on every frame of a drag, a few hundred rows in History.
 *
 * Lists inside scroll without a visible bar. The bar sat against the resize
 * handle and the main area border and added nothing to the wheel, trackpad
 * and keyboard scrolling.
 */
function SidebarPanel({ children }: { children: React.ReactNode }) {
  const width = useUiStore((s) => s.sidebarWidth);
  return (
    <div className="relative flex min-w-0 flex-col border-e [&_*]:scrollbar-none" style={{ width }}>
      {children}
      <ResizeHandle />
    </div>
  );
}

function RailButton({
  label,
  icon: Icon,
  active,
  badge,
  onClick,
}: {
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  active: boolean;
  badge?: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      title={label}
      onClick={onClick}
      className={cx(
        "relative flex h-9 w-9 items-center justify-center rounded-md transition-colors",
        active
          ? "bg-surface-hover text-text"
          : "text-text-muted hover:bg-surface-hover/60 hover:text-text",
      )}
    >
      {/* Marks the open view at the rail's leading edge. */}
      {active && (
        <span
          aria-hidden
          className="absolute -start-1.5 top-2 bottom-2 w-0.5 rounded-full bg-brand"
        />
      )}
      <Icon className="h-[18px] w-[18px]" />
      {!!badge && (
        <span
          aria-hidden
          className="absolute -end-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-brand px-1 text-ui-xs font-medium tabular-nums text-brand-contrast"
        >
          {badge > 99 ? "99+" : badge}
        </span>
      )}
    </button>
  );
}

const DOT: Record<ConnectionState, { color: string; label: string }> = {
  connected: { color: "bg-signal-done", label: "Connected" },
  connecting: { color: "bg-signal-blocked", label: "Connecting" },
  authenticating: { color: "bg-signal-blocked", label: "Connecting" },
  reconnecting: { color: "bg-signal-blocked", label: "Reconnecting" },
  disconnected: { color: "bg-signal-failed", label: "Disconnected" },
};

/** Connection dot. Latency in the tooltip. Click reconnects when down. */
function RailConnection() {
  // Field by field. `setLatency` writes on every pong.
  const status = useConnectionStore((s) => s.status);
  const latency = useConnectionStore((s) => s.latency);
  const dot = DOT[status] ?? DOT.disconnected;
  const down = status === "disconnected" || status === "reconnecting";
  const label =
    status === "connected" && latency != null
      ? `${dot.label}, ${latency}ms`
      : down
        ? `${dot.label}. Click to reconnect`
        : dot.label;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={!down}
      onClick={() => {
        const client = getRelayClient();
        if (!client) return;
        client.disconnect();
        client.connect();
      }}
      className="flex h-9 w-9 items-center justify-center rounded-md enabled:hover:bg-surface-hover/60"
    >
      <span
        aria-hidden
        className={cx(
          "h-2.5 w-2.5 rounded-full",
          dot.color,
          status !== "connected" &&
            status !== "disconnected" &&
            "animate-pulse motion-reduce:animate-none",
        )}
      />
    </button>
  );
}

/** Drag, arrow keys or double click to reset. */
function ResizeHandle() {
  const width = useUiStore((s) => s.sidebarWidth);
  const setWidth = useUiStore((s) => s.setSidebarWidth);
  const cleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanup.current?.(), []);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const startX = event.clientX;
    const startWidth = useUiStore.getState().sidebarWidth;
    const direction = getComputedStyle(handle).direction === "rtl" ? -1 : 1;
    let frame = 0;
    handle.setPointerCapture(event.pointerId);
    const body = document.body.style;
    const previous = { cursor: body.cursor, userSelect: body.userSelect };
    body.cursor = "col-resize";
    body.userSelect = "none";

    const move = (e: PointerEvent) => {
      const next = startWidth + (e.clientX - startX) * direction;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setWidth(next));
    };
    const end = () => {
      cancelAnimationFrame(frame);
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      body.cursor = previous.cursor;
      body.userSelect = previous.userSelect;
      cleanup.current = null;
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
    cleanup.current = end;
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      aria-valuemin={SIDEBAR_MIN_WIDTH}
      aria-valuemax={SIDEBAR_MAX_WIDTH}
      aria-valuenow={width}
      tabIndex={0}
      title="Drag to resize. Double click to reset."
      onPointerDown={onPointerDown}
      onDoubleClick={() => setWidth(SIDEBAR_DEFAULT_WIDTH)}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 64 : 16;
        const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
        const grow = rtl ? "ArrowLeft" : "ArrowRight";
        const shrink = rtl ? "ArrowRight" : "ArrowLeft";
        if (event.key === grow) setWidth(width + step);
        else if (event.key === shrink) setWidth(width - step);
        else if (event.key === "Home") setWidth(SIDEBAR_MIN_WIDTH);
        else if (event.key === "End") setWidth(SIDEBAR_MAX_WIDTH);
        else return;
        event.preventDefault();
      }}
      className="group absolute inset-y-0 -end-1 z-10 flex w-2 cursor-col-resize touch-none justify-center focus-visible:outline-none"
    >
      <span
        aria-hidden
        className="w-px bg-transparent transition-colors group-hover:bg-brand/60 group-focus-visible:bg-focus-ring"
      />
    </div>
  );
}
