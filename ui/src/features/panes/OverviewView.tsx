import { useMemo, useState } from "react";
import {
  KeyRound,
  Loader2,
  Lock,
  Plus,
  PlugZap,
  RefreshCw,
  ShieldAlert,
  SquareTerminal,
} from "lucide-react";
import type { ClientMessage } from "@/protocol";
import { Button, cx } from "@/shared/ui/kit";
import { LivePreview } from "./LivePreview";
import { PreviewControls } from "./PreviewControls";
import { getTerminalHandle } from "@/features/terminal/terminalHandle";
import { isMobileViewport } from "@/shared/mobileQuery";
import { openMachineSession, openWorkspace } from "@/features/workspace/workspaceTarget";
import { isReadOnly, useConnectionStore } from "@/features/connection/connectionStore";
import { useMachineStore } from "@/features/connection/machineStore";
import { useTrustStore } from "@/features/e2ee/machineTrust";
import { openPairDialog } from "@/features/e2ee/pairDialogStore";
import { syncWithServer, useServerTrustStore } from "@/features/e2ee/serverTrust";
import { trustView, useServerNeedsPairing } from "@/features/e2ee/trustView";
import { get as getClient } from "@/features/connection/relayRegistry";
import { getRelayClient } from "@/features/connection/useWebsocket";
import { TERMINAL_TAB, useMainTabsStore } from "@/features/workspace/mainTabsStore";
import { usePaneStore } from "./paneStore";
import { useSessionStore } from "@/features/session/sessionStore";
import { useSessionTreeStore } from "@/features/session/sessionTreeStore";
import { paneCellName, paneCellText } from "./paneGridLayout";
import {
  buildMachine,
  isTrustState,
  overviewPanes,
  machineStatusLabel,
  type LiveState,
  type OverviewMachine,
  type OverviewPane,
} from "./overviewModel";

/** Attach the session on its machine, run the messages, show the terminal. */
function go(machineId: string, session: string, messages: ClientMessage[]) {
  if (!openMachineSession(machineId, session, messages)) return;
  useMainTabsStore.getState().showTerminal();
  // The clicked cell goes away with this page. The next keystroke belongs to
  // the terminal. A phone keeps its keyboard down until the terminal is tapped.
  if (!isMobileViewport()) requestAnimationFrame(() => getTerminalHandle()?.focus());
}

/** Open the new session dialog on a machine, switching to it first. */
function newSession(machineId: string) {
  if (openWorkspace({ machineId, sessionName: "", tabId: TERMINAL_TAB, messages: [] })) {
    useMachineStore.setState({ createSession: true });
  }
}

/** The attached machine's live state, the part the session tree merges in. */
function useLiveState(): LiveState {
  const machineId = useMachineStore((s) => s.activeMachine);
  const sessions = useSessionStore((s) => s.sessions);
  const sessionsLoaded = useSessionStore((s) => s.sessionsLoaded);
  const activeSessionId = useSessionStore((s) => s.activeSessionId);
  const status = useConnectionStore((s) => s.status);
  const attachedSession = useSessionTreeStore((s) => s.attachedSession);
  const details = useSessionTreeStore((s) => s.details);
  const windows = usePaneStore((s) => s.windows);
  const panes = usePaneStore((s) => s.panes);
  const activeWindowId = usePaneStore((s) => s.activeWindowId);
  const activePaneId = usePaneStore((s) => s.activePaneId);
  const zoomedPaneId = usePaneStore((s) => s.zoomedPaneId);
  const pendingKey = usePaneStore((s) => s.pendingKey);
  return useMemo(
    () => ({
      machineId,
      sessions,
      sessionsLoaded,
      status,
      activeSessionId,
      attachedSession,
      details,
      windows,
      panes,
      activeWindowId,
      activePaneId,
      zoomedPaneId,
      pendingKey,
    }),
    [
      machineId,
      sessions,
      sessionsLoaded,
      status,
      activeSessionId,
      attachedSession,
      details,
      windows,
      panes,
      activeWindowId,
      activePaneId,
      zoomedPaneId,
      pendingKey,
    ],
  );
}

/** Flat gallery of live panes across every machine and session. */
export function OverviewView({ className }: { className?: string }) {
  const machines = useMachineStore((s) => s.machines);
  const loaded = useMachineStore((s) => s.loaded);
  const error = useMachineStore((s) => s.error);
  const inventory = useMachineStore((s) => s.inventory);
  const live = useLiveState();
  // Trust is read here so a pairing or a revoke redraws the overview.
  const trust = useTrustStore((s) => s.trust);
  const needsServerPairing = useServerNeedsPairing();
  const readOnly = useConnectionStore((s) => isReadOnly(s.capabilities));
  const [previewSize, setPreviewSize] = useState("20rem");
  const all = useMemo(
    () =>
      machines.map((machine) =>
        buildMachine(machine, inventory[machine.id], live, trust[machine.id] ?? "unknown"),
      ),
    [machines, inventory, live, trust],
  );
  const panes = useMemo(() => overviewPanes(all, ""), [all]);
  const available = all.find((view) => view.connected);
  const loading = all.some(
    (view) => view.state === "loading" || view.sessions.some((session) => session.loading),
  );
  const openPane = (view: OverviewPane) =>
    go(view.machine.machine.id, view.session.session.name, [
      { type: "pane:select", id: view.pane.id },
    ]);

  return (
    <div
      style={{ "--preview-size": previewSize } as React.CSSProperties}
      className={cx(
        "@container overflow-y-auto overscroll-contain bg-surface-base font-chrome",
        className,
      )}
    >
      <div className="mx-auto w-full max-w-[120rem] px-4 pt-6 pb-16 @lg:px-8 @lg:pt-8">
        <header className="mb-6 flex justify-end">
          <PreviewControls size={previewSize} setSize={setPreviewSize} />
        </header>
        {error && !machines.length ? (
          <EmptyState
            icon={PlugZap}
            title="Server unavailable"
            body="Waiting for connection. Retrying automatically."
          />
        ) : !loaded ? (
          <Loading label="Loading machines" />
        ) : !machines.length ? (
          <EmptyState
            icon={SquareTerminal}
            title="No machines registered"
            body="Connected machines appear here."
          />
        ) : panes.length ? (
          <ul
            aria-label="Terminal previews"
            className="grid items-start gap-x-6 gap-y-8"
            style={{
              gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, var(--preview-size)), 1fr))",
            }}
          >
            {panes.map((view) => (
              <li key={view.key} className="min-w-0">
                <PaneCard view={view} onOpen={() => openPane(view)} />
              </li>
            ))}
          </ul>
        ) : loading ? (
          <Loading label="Loading panes" />
        ) : (
          <EmptyState
            icon={SquareTerminal}
            title="No terminals yet"
            body="Start a session to see its panes here."
            action={
              !readOnly && available ? (
                <Button
                  variant="primary"
                  size="sm"
                  icon={Plus}
                  onClick={() => newSession(available.machine.id)}
                >
                  New session
                </Button>
              ) : undefined
            }
          />
        )}
        <div className="mt-6 space-y-2 text-xs text-text-muted">
          {needsServerPairing && (
            <div className="flex flex-wrap items-center gap-2">
              <Lock aria-hidden className="h-3.5 w-3.5" />
              <span>Pair this browser with the server to open its machines.</span>
              <Button size="sm" variant="primary" icon={KeyRound} onClick={openPairDialog}>
                Pair with the server
              </Button>
            </div>
          )}
          {all
            .filter((view) => !view.connected || view.sessions.some((session) => session.loading))
            .map((view) =>
              isTrustState(view.state) ? (
                <TrustRow
                  key={view.machine.id}
                  view={view}
                  needsServerPairing={needsServerPairing}
                />
              ) : (
                <p key={view.machine.id}>
                  {view.machine.name}:{" "}
                  {view.connected
                    ? "Loading panes…"
                    : machineStatusLabel(view.state, view.connected)}
                </p>
              ),
            )}
        </div>
      </div>
    </div>
  );
}

/**
 * A machine stopped for trust: its lock state and the way out. A missing
 * server pairing has one button above the rows, not one per machine.
 */
function TrustRow({
  view,
  needsServerPairing,
}: {
  view: OverviewMachine;
  needsServerPairing: boolean;
}) {
  const { machine, state } = view;
  const shown = isTrustState(state) ? trustView(machine.id, state, needsServerPairing) : "none";
  const retrying = useServerTrustStore((s) => s.retrying[machine.id] === true);
  const keyFailed = shown === "server-key-changed" || shown === "agent-key-changed";
  const Icon = keyFailed || shown === "device-key" ? ShieldAlert : Lock;
  // The key screens are the machine's workspace.
  const reviewKey = () =>
    openWorkspace({ machineId: machine.id, sessionName: "", tabId: TERMINAL_TAB, messages: [] });
  // Ask the server for keys again, then reconnect whatever it answered.
  const retryShared = () => {
    const client =
      useMachineStore.getState().activeMachine === machine.id
        ? getRelayClient()
        : getClient(`inventory:${machine.id}`);
    syncWithServer()
      .catch(() => {})
      .finally(() => client?.connect());
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Icon aria-hidden className={cx("h-3.5 w-3.5", keyFailed && "text-signal-failed")} />
      <span>
        {machine.name}:{" "}
        {shown === "not-shared" ? "Not shared yet" : machineStatusLabel(state, false)}
      </span>
      {shown === "not-shared" && (
        <Button size="sm" icon={RefreshCw} loading={retrying} onClick={retryShared}>
          Try again
        </Button>
      )}
      {keyFailed && (
        <Button size="sm" icon={ShieldAlert} onClick={reviewKey}>
          Review key change
        </Button>
      )}
      {shown === "device-key" && (
        <Button size="sm" icon={ShieldAlert} onClick={reviewKey}>
          Reset device key
        </Button>
      )}
    </div>
  );
}

function PaneCard({ view, onOpen }: { view: OverviewPane; onOpen: () => void }) {
  const { machine, session, window, pane } = view;
  const selected = window.showing && window.focusId === pane.id;
  const title = paneCellText(pane).label;
  const location = `${machine.machine.name} / ${session.session.name} / ${window.window.index}: ${window.window.name} / Pane ${pane.index}`;
  const name = `${paneCellName(pane)}, ${location}`;
  return (
    <button
      type="button"
      aria-label={`Open ${name}`}
      aria-current={selected ? "true" : undefined}
      title={name}
      onClick={onOpen}
      disabled={!machine.connected}
      className="group block w-full min-w-0 rounded-panel text-start disabled:cursor-wait focus-visible:outline-focus focus-visible:outline-offset-4 focus-visible:outline-focus-ring"
    >
      <div className="rounded-panel">
        <LivePreview
          machineId={machine.machine.id}
          session={session.session.name}
          paneId={pane.id}
          supported={machine.machine.features.includes("terminal:preview")}
          connected={machine.connected}
        />
      </div>
      <span className="mt-3 flex min-w-0 items-center gap-2 text-sm leading-5 text-text">
        <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
        {selected && <span className="shrink-0 text-xs text-text-muted">Selected</span>}
      </span>
      <span className="mt-0.5 block truncate text-xs leading-5 text-text-muted">{location}</span>
    </button>
  );
}

function EmptyState({
  icon: Icon,
  title,
  body,
  action,
}: {
  icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  title: string;
  body: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex max-w-lg flex-col items-start gap-3 rounded-[10px] border border-dashed px-4 py-5">
      <Icon aria-hidden className="h-5 w-5 text-text-muted" />
      <div className="space-y-1">
        <p className="text-sm font-medium text-text">{title}</p>
        <p className="text-ui-md leading-5 text-text-muted text-pretty">{body}</p>
      </div>
      {action}
    </div>
  );
}

function Loading({ label, compact = false }: { label: string; compact?: boolean }) {
  return (
    <p
      role="status"
      className={cx("flex items-center gap-2 text-text-muted", compact ? "text-xs" : "text-sm")}
    >
      <Loader2 aria-hidden className="h-4 w-4 animate-spin motion-reduce:animate-none" />
      {label}
    </p>
  );
}
