import { Palette } from "@/features/palette/Palette";
import { useCallback, useEffect, useState } from "react";
import { TransferPanel } from "@/features/files/TransferControls";
import { Outlet, useNavigate } from "react-router";
import { TerminalWorkspace } from "@/features/workspace/TerminalWorkspace";
import { useMachineStore } from "@/features/connection/machineStore";
import { MachineWorkspace } from "@/features/workspace/MachineWorkspace";
import { useActiveTabMachine } from "@/features/workspace/useActiveTabMachine";
import { useLocalFallback } from "@/features/workspace/localFallback";
import { NoMachineScreen } from "@/features/workspace/NoMachineScreen";
import { useWorkspaceTitle } from "@/features/workspace/useWorkspaceTitle";
import { AppShell } from "./AppShell";
import { useWebSocket } from "@/features/connection/useWebsocket";
import { useUserDocumentsSync } from "@/features/settings/settingsSync";
import {
  filesDisabled,
  isReadOnly,
  useConnectionStore,
} from "@/features/connection/connectionStore";
import { useSessionStore } from "@/features/session/sessionStore";
import { useStableMediaQuery } from "@/shared/useMediaQuery";
import { MOBILE_MEDIA_QUERY } from "@/shared/mobileQuery";
import { trackZoomPointer } from "@/features/terminal/fontZoom";
import { useKeybindings } from "@/features/keybindings/useKeybindings";
import { MobileNav } from "@/features/mobile/MobileNav";
import { CommandComposer } from "@/features/mobile/CommandComposer";
import { KeyboardToolbar } from "@/features/mobile/KeyboardToolbar";
import { useUiStore } from "@/features/workspace/uiStore";
import { TERMINAL_TAB, useMainTabsStore } from "@/features/workspace/mainTabsStore";
import { useAlertStore } from "@/shared/alertStore";
import { getTerminalHandle } from "@/features/terminal/terminalHandle";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { KeyboardShortcutsDialog } from "@/features/palette/KeyboardShortcutsDialog";
import { TerminalErrorBoundary } from "./TerminalErrorBoundary";
import { ConnectionBanner } from "@/features/connection/ConnectionBanner";
import { CapabilityBanner } from "@/features/connection/CapabilityBanner";
import { VisualViewportSync } from "@/features/mobile/VisualViewportSync";
import { useMobileHistory } from "@/features/mobile/useMobileHistory";
import { resolveRelayWsUrl } from "@/features/connection/relayUrl";
import { Loader2 } from "lucide-react";
import { copyFailureReason, copyText } from "@/shared/clipboard";
import { useHiddenBlur } from "@/shared/useHiddenBlur";
import {
  LAST_SESSION_KEY,
  readSelfHostedToken,
  readStored,
} from "@/features/connection/storageKeys";
import * as relayRegistry from "@/features/connection/relayRegistry";
import { getRelayClient } from "@/features/connection/useWebsocket";
import { isSealSupported, useMachineTrust, type MachineTrust } from "@/features/e2ee/machineTrust";
import { MachineTrustScreen } from "@/features/e2ee/MachineTrustScreen";
import { PairMachineDialog } from "@/features/e2ee/PairMachineDialog";
import type { TrustTarget } from "@/features/e2ee/trustView";
import { UnsupportedScreen } from "@/features/e2ee/UnsupportedScreen";
import { MachinesTree } from "@/features/workspace/MachinesTree";
import { OVERVIEW_TAB, SETTINGS_TAB, THEME_BUILDER_TAB } from "@/features/workspace/mainTabsStore";
import { EntryHeader } from "./EntryHeader";

/** Trust states that stop every socket to a machine. */
const TRUST_STOPS: ReadonlySet<MachineTrust> = new Set([
  "unpaired",
  "unknown-device",
  "key-changed",
  "device-key",
  "unsupported",
]);

export function TerminalLayout() {
  // Every message is sealed in the page. Without WebCrypto in a secure
  // context nothing could connect, so nothing tries.
  if (!isSealSupported()) {
    return (
      <div className="flex min-h-[var(--app-height)] flex-col bg-surface-base">
        <EntryHeader />
        <main className="flex flex-1 flex-col">
          <UnsupportedScreen />
        </main>
      </div>
    );
  }
  return (
    <MachineWorkspace>
      <TerminalLayoutInner />
    </MachineWorkspace>
  );
}

/** Opens the active machine's sockets again with the same pin. */
function retryActiveMachine(machine: string) {
  getRelayClient()?.connect();
  relayRegistry.get(`inventory:${machine}`)?.connect();
}

function openCreateSession() {
  useMachineStore.setState({ createSession: true });
}

function TerminalLayoutInner() {
  useWorkspaceTitle();
  useHiddenBlur();
  const navigate = useNavigate();
  // The token from login. Read once per mount, since the read is synchronous.
  // Without a token the browser goes back to /login.
  const [token] = useState(readSelfHostedToken);
  // Selected, and for the sharpest reason of all: `composerDraft` lives in this
  // same store and is written on every keystroke in the command composer.
  const zenMode = useUiStore((s) => s.zenMode);
  const mobileTab = useUiStore((s) => s.mobileTab);
  const setMobileTab = useUiStore((s) => s.setMobileTab);
  const terminalTabActive = useMainTabsStore((s) => s.active === TERMINAL_TAB);

  const isMobile = useStableMediaQuery(MOBILE_MEDIA_QUERY);

  useMobileHistory();

  useEffect(() => {
    if (!token) navigate("/login", { replace: true });
  }, [token, navigate]);

  // What this credential may do, per `auth:success`. Null on the self-hosted
  // and full-grant paths, which is what unrestricted looks like.
  const capabilities = useConnectionStore((s) => s.capabilities);

  // A share with files off must not leave the browser sitting on a Files tab
  // that no longer has a nav entry — including the case where the tab was
  // restored from a previous, unscoped connection to the same machine.
  const noFiles = filesDisabled(capabilities);
  useEffect(() => {
    if (noFiles && mobileTab === "files") setMobileTab("terminal");
  }, [noFiles, mobileTab, setMobileTab]);

  // Restore the last session once per mount.
  // Not whenever nothing is active: a kill or an exit clears the active
  // session on purpose, and restoring then attached the dead session again.
  useEffect(() => {
    const lastSession = readStored(LAST_SESSION_KEY);
    if (lastSession && !useSessionStore.getState().activeSessionId) {
      useSessionStore.getState().setActiveSession(lastSession);
    }
  }, []);

  // Key bindings, one capture listener on window. See features/keybindings.
  useKeybindings();

  // Zoom keys size what was clicked last when nothing has focus.
  useEffect(() => trackZoomPointer(), []);

  // Copy the terminal's current selection. The toolbar lives in the shell
  // footer, outside the tree holding the terminal ref, hence the module-level
  // handle.
  const handleCopySelection = useCallback(async () => {
    const selection = getTerminalHandle()?.getSelection() ?? "";
    if (!selection) {
      // The old copy said "long-press the terminal", which does not work:
      // xterm's selection is mouse-driven and a long press on its canvas
      // produces nothing. Pointing at the thing that does work beats repeating
      // advice that has never been true on a phone.
      useAlertStore.getState().push("info", "Nothing selected. Use Copy Mode to copy the pane.");
      return;
    }
    if (await copyText(selection)) {
      useAlertStore.getState().push("success", "Copied selection");
    } else {
      useAlertStore.getState().push("error", copyFailureReason());
    }
  }, []);

  // File and diff views read their weight and size settings from CSS. A store
  // subscription rather than a selector, so a change does not re-render the
  // terminal tree.
  useEffect(() => {
    const apply = (weight: number, zoom: number) => {
      const root = document.documentElement.style;
      root.setProperty("--code-weight", String(weight));
      root.setProperty("--code-zoom", String(zoom));
    };
    const { codeWeight, codeZoom } = useTerminalStore.getState();
    apply(codeWeight, codeZoom);
    return useTerminalStore.subscribe((s) => apply(s.codeWeight, s.codeZoom));
  }, []);

  // Called for its effect: this is where the socket is opened and registered.
  // Children reach it through `getRelayClient()`, not through a return value.
  // The active tab's machine is settled first. A tab of another machine asks
  // for a switch, and the socket effect then waits for it.
  const activeMachine = useMachineStore((s) => s.activeMachine);
  const switching = useMachineStore((s) => s.requested !== null);
  useActiveTabMachine();
  // A server without local tmux hides local. Nothing opens to it, and the
  // workspace moves to the first online machine.
  const local = useLocalFallback();
  useWebSocket(
    token && !switching && !local.hidden ? resolveRelayWsUrl(activeMachine) : "",
    token ?? "",
  );
  // Settings and keybindings from the hub, loaded on every connect.
  useUserDocumentsSync();

  // A machine stopped for trust shows why in place of its workspace. Views
  // that need no machine, the overview, settings and the theme builder, stay open.
  const activeTrust = useMachineTrust(activeMachine);
  const mainTab = useMainTabsStore((s) => s.active);
  const sidebarWidth = useUiStore((s) => s.sidebarWidth);
  const activeInfo = useMachineStore((s) => s.machines.find((m) => m.id === s.activeMachine));
  const retrying = useConnectionStore(
    (s) => s.status === "connecting" || s.status === "reconnecting",
  );
  const machineFree = isMobile
    ? mobileTab === "sessions" || mobileTab === "settings"
    : mainTab === OVERVIEW_TAB || mainTab === SETTINGS_TAB || mainTab === THEME_BUILDER_TAB;
  const gated = TRUST_STOPS.has(activeTrust) && !machineFree;
  const noMachine = local.stranded && !switching && !machineFree;
  // No socket is meant to be open, so the connection banner stays away.
  const bannerless = gated || local.hidden;

  if (!token) {
    // A screen reader user gets told what is happening, and a sighted one can
    // tell "leaving" apart from "crashed".
    return (
      <div
        className="flex min-h-[var(--app-height)] items-center justify-center bg-surface-base"
        role="status"
        aria-live="polite"
      >
        <Loader2 className="h-5 w-5 animate-spin text-text-muted" aria-hidden />
        <span className="sr-only">Taking you to the connect page</span>
      </div>
    );
  }

  // Desktop has no header row. Window strip and actions sit in the terminal
  // bar, connection status in the sidebar. Banners stay here so a degraded
  // connection pushes the terminal down instead of covering its first row.
  // A trust screen says why the socket is down, so the banner and its
  // retry stay away.
  const header = (
    <>
      {!isMobile && !bannerless && <ConnectionBanner />}
      {!isMobile && <CapabilityBanner />}
    </>
  );

  // Both of these exist only to send input, so a read-only share should not
  // carry them — a send button that does nothing is worse than no button.
  const canType = !isReadOnly(capabilities);

  const toolbar = isMobile ? (
    <div>
      {!bannerless && <ConnectionBanner />}
      <CapabilityBanner />
      {mobileTab === "terminal" && terminalTabActive && canType && !gated && !noMachine && (
        <KeyboardToolbar
          onFocusTerminal={() => getTerminalHandle()?.focus()}
          onBlurTerminal={() => getTerminalHandle()?.blur()}
          onSearchOpen={() => useUiStore.getState().setTerminalSearchOpen(true)}
          onCopy={handleCopySelection}
        />
      )}
      {/* Hidden by CSS while the keyboard is up — see globals.css. The
          wrapper exists so the nav itself stays a plain component. */}
      <div className="tmuxde-hide-when-keyboard">
        <MobileNav activeTab={mobileTab} onTabChange={setMobileTab} />
      </div>
    </div>
  ) : undefined;

  const trustTarget: TrustTarget = {
    machineId: activeMachine,
    name: activeInfo?.name ?? (activeMachine === "local" ? "This server" : activeMachine),
  };
  // The machine list stays beside the screen, so another machine is one
  // click away.
  const machineList = !isMobile && !zenMode && (
    <div className="flex min-w-0 shrink-0 flex-col border-e" style={{ width: sidebarWidth }}>
      <MachinesTree onCreateSession={openCreateSession} sidebarToggle={false} />
    </div>
  );
  const trustGate = (
    <div className="absolute inset-0 flex">
      {machineList}
      <MachineTrustScreen
        key={activeMachine}
        target={trustTarget}
        retrying={retrying}
        onRetry={() => retryActiveMachine(activeMachine)}
      />
    </div>
  );
  const noMachineGate = (
    <div className="absolute inset-0 flex">
      {machineList}
      <NoMachineScreen />
    </div>
  );

  return (
    <AppShell
      className="tmuxde-terminal-shell"
      header={!zenMode && header}
      toolbar={!zenMode && toolbar}
    >
      {/* WebKit skips edge colors from boxes at most 10px tall. Clipping
          background to empty text preserves its color without covering content. */}
      {isMobile && (
        <div
          aria-hidden="true"
          className="tmuxde-status-bar pointer-events-none fixed inset-x-0 top-0 z-[var(--z-banner)] h-[max(11px,env(safe-area-inset-top))] bg-surface-base bg-clip-text"
        />
      )}
      <VisualViewportSync />
      <TerminalErrorBoundary fallbackMessage="Terminal crashed">
        <Outlet />
        {gated ? trustGate : noMachine ? noMachineGate : <TerminalWorkspace />}
      </TerminalErrorBoundary>
      {!zenMode && <TransferPanel />}
      <Palette />
      {!zenMode && <CommandComposer />}
      <KeyboardShortcutsDialog />
      <PairMachineDialog />
    </AppShell>
  );
}
