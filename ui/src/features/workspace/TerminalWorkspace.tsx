import { MachineContent } from "./MachineWorkspace";
import { useCallback, useRef, useEffect } from "react";
import { useStableMediaQuery } from "@/shared/useMediaQuery";
import { MOBILE_MEDIA_QUERY } from "@/shared/mobileQuery";
import { TerminalView, type TerminalViewHandle } from "@/features/terminal/TerminalView";
import { FloatingAlerts } from "@/shared/AlertBanner";
import { TerminalSearch } from "@/features/terminal/TerminalSearch";
import { TerminalScrollRail } from "@/features/terminal/TerminalScrollRail";
import { MachinesTree } from "./MachinesTree";
import { useMachineStore } from "@/features/connection/machineStore";
import { useSessionTreeStore } from "@/features/session/sessionTreeStore";
import { LAST_SESSION_KEY, writeStored } from "@/features/connection/storageKeys";
import { machineId } from "@/features/connection/machineContext";
import { WorkspaceSidebar } from "./WorkspaceSidebar";
import { MainTabs } from "./MainTabs";
import { SessionCreateDialog } from "@/features/session/SessionCreateDialog";
import { RepositoryBrowser } from "@/features/repository/RepositoryBrowser";
import { SettingsPanel } from "@/features/settings/SettingsPanel";
import { OverviewView } from "@/features/panes/OverviewView";
import { WindowTabs } from "@/features/mobile/WindowTabs";
import { TmuxFab } from "@/features/mobile/TmuxFab";
import { PaneListPanel } from "@/features/mobile/PaneListPanel";
import { PaneOptionsSheet } from "@/features/mobile/PaneOptionsSheet";
import { PaneResizeControls } from "@/features/mobile/PaneResizeControls";
import { TerminalGestureSurface } from "@/features/terminal/TerminalGestureSurface";
import { SwitchHint } from "@/features/terminal/SwitchHint";
import { DictationIndicator } from "@/features/dictation/DictationIndicator";
import { cx } from "@/shared/ui/kit";
import { getFileViewMode } from "@/features/files/fileUtils";
import { useSessionStore } from "@/features/session/sessionStore";
import { useFileStore } from "@/features/files/fileStore";
import { FileLoading } from "@/features/files/FileLoading";
import { useUiStore } from "./uiStore";
import { THEME_BUILDER_TAB, TERMINAL_TAB, isMachineTab, useMainTabsStore } from "./mainTabsStore";
import { activateView } from "./workspaceTarget";
import { useWheelScroll } from "@/features/terminal/useWheelScroll";
import { lazyComponent } from "@/shared/lazyComponent";
import { leaveCopyMode } from "@/features/terminal/terminalScroll";
import { getTerminalHandle } from "@/features/terminal/terminalHandle";

const FileEditor = lazyComponent(
  () => import("@/features/files/FileEditor").then((m) => m.FileEditor),
  <div className="fixed inset-0 z-[var(--z-panel)] bg-surface-base pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]">
    <FileLoading />
  </div>,
);

const FileTabView = lazyComponent(
  () => import("@/features/files/FileTabView").then((m) => m.FileTabView),
  <div className="absolute inset-0">
    <FileLoading />
  </div>,
);

const ChangesTabView = lazyComponent(() =>
  import("@/features/repository/CurrentChangesView").then((m) => m.ChangesTabView),
);
const CommitTabView = lazyComponent(() =>
  import("@/features/repository/CommitTabView").then((m) => m.CommitTabView),
);

const GraphTabView = lazyComponent(() =>
  import("@/features/repository/GraphTabView").then((m) => m.GraphTabView),
);
const FileViewer = lazyComponent(() =>
  import("@/features/files/FileViewer").then((m) => m.FileViewer),
);

const CopyModeOverlay = lazyComponent(() =>
  import("@/features/mobile/CopyModeOverlay").then((m) => m.CopyModeOverlay),
);

const ThemeBuilder = lazyComponent(
  () => import("@/features/themeBuilder/ThemeBuilder").then((m) => m.ThemeBuilder),
  <div className="absolute inset-0">
    <FileLoading />
  </div>,
);

/** Close the builder tab and show what the strip lands on. Its drafts stay in the builder store. */
function closeBuilderTab() {
  useMainTabsStore.getState().closeTab(THEME_BUILDER_TAB);
  activateView(useMainTabsStore.getState().active);
}

function setCreateDialogOpen(open: boolean) {
  useMachineStore.setState({ createSession: open });
}

/** Shared workspace chrome stays mounted across session and machine changes. */
export function TerminalWorkspace() {
  const zenMode = useUiStore((s) => s.zenMode);
  const isMobile = useStableMediaQuery(MOBILE_MEDIA_QUERY);
  const activeSessionId = useSessionStore((s) => s.activeSessionId);
  const activeMachine = useMachineStore((s) => s.activeMachine);
  const createDialogOpen = useMachineStore((s) => s.createSession && s.requested === null);
  // Drop any pending dialog when the workspace unmounts.
  useEffect(
    () => () => {
      setCreateDialogOpen(false);
    },
    [],
  );
  useEffect(() => {
    if (activeSessionId) {
      useMachineStore.getState().openTerminal(machineId(), activeSessionId);
      writeStored(LAST_SESSION_KEY, activeSessionId);
    }
  }, [activeSessionId, activeMachine]);
  const attachedSession = useSessionTreeStore((s) => s.attachedSession);
  const editorFile = useFileStore((s) => s.editorFile);
  const editorForceText = useFileStore((s) => s.editorForceText);
  const mobileTab = useUiStore((s) => s.mobileTab);
  const setMobileTab = useUiStore((s) => s.setMobileTab);
  const copyModeOpen = useUiStore((s) => s.copyModeOpen);
  // Opened from the mobile keyboard toolbar, which lives in the layout's footer
  // and so can only reach the terminal through the store.
  const terminalSearchOpen = useUiStore((s) => s.terminalSearchOpen);
  const setTerminalSearchOpen = useUiStore((s) => s.setTerminalSearchOpen);
  const mainTabs = useMainTabsStore((s) => s.tabs);
  const mainTab = useMainTabsStore((s) => s.active);
  const selectedTab =
    mainTab === TERMINAL_TAB ? undefined : mainTabs.find((tab) => tab.id === mainTab);
  // Settings and the overview belong to no machine. Other tabs show once
  // their machine and session are the attached ones.
  const activeTab =
    selectedTab &&
    (!isMachineTab(selectedTab) ||
      ((selectedTab.machineId ?? "local") === machineId() &&
        (!selectedTab.sessionName || selectedTab.sessionName === attachedSession)))
      ? selectedTab
      : undefined;
  const terminalRef = useRef<TerminalViewHandle>(null);
  /*
   * The terminal pane, for the wheel — see `useWheelScroll`.
   *
   * One callback ref shared by both layouts: only one of them is ever mounted,
   * and a callback ref is what lets the listener follow the swap between them.
   */
  const paneRef = useWheelScroll();

  // A machine switch mounts a new xterm, even with the tab strip hidden.
  useEffect(() => {
    if (!zenMode || mainTab !== TERMINAL_TAB || mobileTab !== "terminal") return;
    const frame = requestAnimationFrame(() => terminalRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [zenMode, mainTab, activeMachine, activeSessionId, mobileTab]);

  // #3: Auto-switch to terminal tab on session attach
  useEffect(() => {
    if (activeSessionId && isMobile) {
      setMobileTab("terminal");
    }
  }, [activeSessionId, isMobile, setMobileTab]);

  /*
   * Repaint on the way back to the terminal tab.
   *
   * The tab swap is `visibility: hidden` rather than `display: none` (see the
   * comment on the pane below, which explains why that has to stay), and a
   * hidden-but-laid-out element never stops intersecting — so the
   * `IntersectionObserver` refit inside `TerminalView` does not fire on the way
   * back, and neither does anything else. The terminal was left holding a
   * canvas sized for whatever the layout was when it was last painted, which is
   * the "it goes blurry when I come back" report.
   *
   * Twice: once on the next frame for the common case, and once after the tab
   * transition has settled, because a fit against a box that is still moving
   * measures the wrong box.
   */
  useEffect(() => {
    if (!isMobile || mobileTab !== "terminal") return;
    const frame = requestAnimationFrame(() => terminalRef.current?.redraw());
    const settle = setTimeout(() => terminalRef.current?.redraw(), 300);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(settle);
    };
  }, [isMobile, mobileTab]);

  // Same repaint on desktop, on the way back from a file or settings tab. The
  // terminal stays laid out while hidden, for the reason given above.
  useEffect(() => {
    if (isMobile || activeTab) return;
    const frame = requestAnimationFrame(() => terminalRef.current?.redraw());
    return () => cancelAnimationFrame(frame);
  }, [isMobile, activeTab]);

  /*
   * A plain click on the terminal leaves copy mode on desktop, as a tap does
   * on a phone. Only on the terminal itself, so the scroll rail and the find
   * bar keep their own clicks, and not after a drag that selected text.
   */
  const handleTerminalClick = useCallback((event: React.MouseEvent) => {
    if (event.button !== 0) return;
    if (!(event.target instanceof Element) || !event.target.closest(".xterm")) return;
    if (getTerminalHandle()?.getSelection()) return;
    leaveCopyMode();
  }, []);

  const handleSearch = useCallback((term: string) => {
    terminalRef.current?.search(term);
  }, []);

  const handleSearchNext = useCallback(() => {
    terminalRef.current?.findNext();
  }, []);

  const handleSearchPrevious = useCallback(() => {
    terminalRef.current?.findPrevious();
  }, []);

  // Reads every machine, so it stays outside `MachineContent` and lives
  // through a machine switch. Mounted only while in front: hidden, it would
  // still render on every inventory update of every machine.
  const overview =
    activeTab?.kind === "overview" ? <OverviewView className="absolute inset-0" /> : null;

  // Belongs to no machine, so it stays outside `MachineContent` and keeps
  // its preview through a machine switch. Mounted only while in front, and
  // on a phone only while the terminal view shows it, like Settings.
  const builder =
    activeTab?.kind === "themeBuilder" && (!isMobile || mobileTab === "terminal") ? (
      <ThemeBuilder
        layout={isMobile ? "phone" : "desktop"}
        onBack={isMobile ? closeBuilderTab : undefined}
        onClose={closeBuilderTab}
        className="absolute inset-0"
      />
    ) : null;

  const tabContent = (
    <MachineContent>
      {selectedTab && !activeTab && (
        <div
          role="status"
          className="absolute inset-0 grid place-items-center bg-surface-base text-sm text-text-muted"
        >
          Waiting for session on this machine
        </div>
      )}
      {activeTab?.kind === "file" && (
        <FileTabView key={activeTab.id} tab={activeTab} className="absolute inset-0" />
      )}
      {activeTab?.kind === "changes" && (
        <ChangesTabView key={activeTab.id} tab={activeTab} className="absolute inset-0" />
      )}
      {activeTab?.kind === "commit" && (
        <CommitTabView key={activeTab.id} tab={activeTab} className="absolute inset-0" />
      )}
      {/* Graphs stay mounted while hidden, so loaded pages, scroll and
          the last opened commit survive a trip to a commit tab. */}
      {mainTabs.map((tab) =>
        tab.kind === "graph" &&
        (tab.machineId ?? "local") === machineId() &&
        (!tab.sessionName || tab.sessionName === attachedSession) ? (
          <GraphTabView
            key={tab.id}
            tab={tab}
            active={activeTab?.id === tab.id}
            className={cx("absolute inset-0", activeTab?.id !== tab.id && "hidden")}
          />
        ) : null,
      )}
      {/* The phone has its own Settings view. This copy mounts only while
          the terminal view shows it. The phone's own view mounts its
          editor and cards only while it shows, so only one editor and
          gallery ever run. */}
      {activeTab?.kind === "settings" && (!isMobile || mobileTab === "terminal") && (
        <SettingsPanel touch={false} className="absolute inset-0" />
      )}
    </MachineContent>
  );

  if (isMobile) {
    return (
      <div className="absolute inset-0 overflow-hidden">
        {/* Terminal tab: use visibility+absolute instead of display:none to keep xterm's
            internal renderer dimensions valid and prevent Viewport ResizeObserver crashes */}
        <div
          className={cx(
            "h-full flex flex-col",
            mobileTab !== "terminal" && "invisible absolute inset-0 pointer-events-none",
          )}
        >
          <div className="flex h-full flex-col">
            {!zenMode && <MainTabs />}
            {!zenMode && !selectedTab && (
              <MachineContent>
                <WindowTabs className="tmuxde-hide-when-keyboard" />
              </MachineContent>
            )}
            <div ref={paneRef} className="relative flex-1 overflow-hidden">
              {/* One recogniser for scroll, swipe and pinch — the three used
                  to be split across two stacked components that fought each
                  other. See features/terminal/touchGestures.ts. */}
              <TerminalGestureSurface
                className={cx("absolute inset-0", selectedTab && "invisible pointer-events-none")}
              >
                <MachineContent>
                  <TerminalView
                    ref={terminalRef}
                    sessionName={activeSessionId}
                    // Keep the gutter narrow on phone screens.
                    className="h-full [&_.xterm]:px-1"
                    onCreateSession={() => setCreateDialogOpen(true)}
                  />
                </MachineContent>
              </TerminalGestureSurface>
              {!zenMode && <SwitchHint />}
              {terminalSearchOpen && (
                <TerminalSearch
                  className="absolute inset-x-2 top-2 z-[var(--z-banner)]"
                  onSearch={handleSearch}
                  onNext={handleSearchNext}
                  onPrevious={handleSearchPrevious}
                  onClose={() => setTerminalSearchOpen(false)}
                />
              )}
              {/* Actions open from More, outside terminal gesture handling. */}
              {!zenMode && !selectedTab && <TmuxFab />}
              {/* A sibling of the gesture surface, like everything else that
                  needs its own touches: `touch-action: none` cannot be given
                  back to a descendant. */}
              {!zenMode && !selectedTab && (
                <MachineContent>
                  <TerminalScrollRail sessionName={activeSessionId} />
                </MachineContent>
              )}
              {tabContent}
              {overview}
              {builder}
            </div>
          </div>
        </div>
        <div className={cx("h-full flex-col", mobileTab === "sessions" ? "flex" : "hidden")}>
          {(!zenMode || mobileTab === "sessions") && (
            <MachinesTree
              onCreateSession={() => setCreateDialogOpen(true)}
              visible={mobileTab === "sessions"}
            />
          )}
        </div>
        <div className={cx("h-full flex-col", mobileTab === "files" ? "flex" : "hidden")}>
          {mobileTab === "files" && (
            <MachineContent>
              <RepositoryBrowser className="min-h-0 flex-1" />
            </MachineContent>
          )}
        </div>
        <div className={cx("h-full flex-col", mobileTab === "settings" ? "flex" : "hidden")}>
          {(!zenMode || mobileTab === "settings") && <SettingsPanel className="h-full" />}
        </div>
        {/* Outside the terminal tab, which turns invisible on the others, and
            the toolbar mic goes with it. A live microphone must stay visible
            whatever tab is open. */}
        <DictationIndicator />
        {/* File editor overlay */}
        {editorFile &&
          (editorForceText || getFileViewMode(editorFile) === "text" ? (
            <MachineContent>
              <FileEditor />
            </MachineContent>
          ) : (
            <MachineContent>{!zenMode && <FileViewer />}</MachineContent>
          ))}
        {/* Copy mode overlay */}
        {!zenMode && copyModeOpen && (
          <MachineContent>
            <CopyModeOverlay />
          </MachineContent>
        )}
        {!zenMode && (
          <MachineContent>
            <PaneListPanel />
            <PaneOptionsSheet />
            <PaneResizeControls />
          </MachineContent>
        )}
        <MachineContent>
          <SessionCreateDialog open={createDialogOpen} onOpenChange={setCreateDialogOpen} />
        </MachineContent>
      </div>
    );
  }

  // Desktop layout: rail and sidebar, then the main area. File and settings
  // tabs share the main area with the terminal, which stays mounted under them.
  const tabActive = !!selectedTab;
  return (
    <div className="absolute inset-0 flex">
      {!zenMode && <WorkspaceSidebar onCreateSession={() => setCreateDialogOpen(true)} />}

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {!zenMode && <MainTabs />}
        <div className="relative min-h-0 flex-1">
          <div
            className={cx(
              "absolute inset-0 flex flex-col",
              tabActive && "invisible pointer-events-none",
            )}
            inert={tabActive}
          >
            <div
              ref={paneRef}
              className="relative flex-1 overflow-hidden"
              onClick={handleTerminalClick}
            >
              {/* Gutter between sidebar border and column one. Output with no
                  leading space of its own sat flush against the border. The
                  padding goes on xterm's `.xterm` element, not this box: the
                  fit addon subtracts that element's padding when it counts
                  columns, so nothing is clipped. TerminalView paints its
                  container in the theme background, so the gutter matches
                  the cells. */}
              <MachineContent>
                <TerminalView
                  ref={terminalRef}
                  sessionName={activeSessionId}
                  className="h-full [&_.xterm]:px-2"
                  onCreateSession={() => setCreateDialogOpen(true)}
                />
              </MachineContent>
              {!zenMode && <SwitchHint />}
              {/* Floats like a browser find bar. Opened from the command
                  palette. */}
              {terminalSearchOpen && (
                <TerminalSearch
                  className="absolute end-6 top-2 z-[var(--z-banner)] w-80"
                  onSearch={handleSearch}
                  onNext={handleSearchNext}
                  onPrevious={handleSearchPrevious}
                  onClose={() => setTerminalSearchOpen(false)}
                />
              )}
              {!zenMode && (
                <MachineContent>
                  <TerminalScrollRail sessionName={activeSessionId} />
                </MachineContent>
              )}
            </div>
          </div>
          {tabContent}
          {overview}
          {builder}
          {!zenMode && <FloatingAlerts />}
          {/* Outside the terminal box, which turns invisible under a file
              tab. A live microphone must stay visible whatever is open. */}
          <DictationIndicator />
        </div>
      </div>

      {/* File editor overlay */}
      {editorFile &&
        (editorForceText || getFileViewMode(editorFile) === "text" ? (
          <MachineContent>
            <FileEditor />
          </MachineContent>
        ) : (
          <MachineContent>{!zenMode && <FileViewer />}</MachineContent>
        ))}

      <MachineContent>
        <SessionCreateDialog open={createDialogOpen} onOpenChange={setCreateDialogOpen} />
      </MachineContent>
    </div>
  );
}
