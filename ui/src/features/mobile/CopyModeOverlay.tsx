import { useEffect, useCallback } from "react";
import { X, RefreshCw, Copy, ChevronDown } from "lucide-react";
import {
  Button,
  IconButton,
  Menu,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "@/shared/ui/kit";
import { MonacoEditor } from "@/features/files/MonacoEditor";
import { useUiStore } from "@/features/workspace/uiStore";
import { usePaneStore } from "@/features/panes/paneStore";
import { useAlertStore } from "@/shared/alertStore";
import { getRelayClient } from "@/features/connection/useWebsocket";
import { copyText, copyFailureReason } from "@/shared/clipboard";
import { formatPaneName } from "@/shared/tmuxLabels";

export function CopyModeOverlay() {
  // Per field: this overlay stays mounted over a live pane, and an unselected
  // subscription re-renders the Monaco editor below on every unrelated store
  // write — including the font-size writes a pinch produces by the frame.
  const capturedPaneId = useUiStore((s) => s.capturedPaneId);
  const capturedContent = useUiStore((s) => s.capturedContent);
  const setCopyModeOpen = useUiStore((s) => s.setCopyModeOpen);
  const setCapturedPane = useUiStore((s) => s.setCapturedPane);
  const panes = usePaneStore((s) => s.panes);
  const activePaneId = usePaneStore((s) => s.activePaneId);
  const windows = usePaneStore((s) => s.windows);

  const currentPaneId = capturedPaneId ?? activePaneId;
  const currentPane = panes.find((p) => p.id === currentPaneId);

  // Request capture on mount for active pane
  useEffect(() => {
    const id = activePaneId;
    if (!id) return;
    getRelayClient()?.send({ type: "pane:capture", id });
  }, [activePaneId]);

  const handleClose = useCallback(() => {
    setCopyModeOpen(false);
  }, [setCopyModeOpen]);

  const handleRefresh = useCallback(() => {
    if (!currentPaneId) return;
    setCapturedPane(currentPaneId, null);
    getRelayClient()?.send({ type: "pane:capture", id: currentPaneId });
  }, [currentPaneId, setCapturedPane]);

  const handlePaneSwitch = useCallback(
    (paneId: string) => {
      setCapturedPane(paneId, null);
      getRelayClient()?.send({ type: "pane:capture", id: paneId });
    },
    [setCapturedPane],
  );

  const handleCopyAll = useCallback(async () => {
    if (!capturedContent) return;
    // Not `navigator.clipboard` directly: on the self-hosted LAN origin the
    // whole API is undefined, and this is *the* copy button on the *copy*
    // screen. `copyText` falls back to execCommand, which does work there.
    if (await copyText(capturedContent)) {
      useAlertStore.getState().push("success", "Copied to clipboard");
    } else {
      useAlertStore.getState().push("error", copyFailureReason());
    }
  }, [capturedContent]);

  // Group panes by window
  const panesByWindow = new Map<string, typeof panes>();
  for (const pane of panes) {
    const list = panesByWindow.get(pane.windowId) ?? [];
    list.push(pane);
    panesByWindow.set(pane.windowId, list);
  }

  return (
    // `fixed` escapes AppShell's frame, so the bars carry their own insets or
    // they run under the notch and the home indicator.
    <div className="fixed inset-0 z-[var(--z-panel)] flex flex-col bg-surface-base pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]">
      {/* Top bar — title + pane switcher */}
      <div className="flex min-h-bar items-center gap-2 border-b border-line px-3">
        <span className="font-chrome text-ui-md font-semibold text-text-strong">Copy Mode</span>
        <div className="flex-1" />
        <Menu>
          <MenuTrigger
            render={
              <Button size="sm" className="max-w-[180px]">
                <span className="truncate">
                  {currentPane
                    ? `${currentPane.index}: ${formatPaneName(currentPane.command, currentPane.path)}`
                    : "Select pane"}
                </span>
                <ChevronDown className="h-3 w-3 shrink-0" aria-hidden />
              </Button>
            }
          />
          <MenuContent align="end">
            {Array.from(panesByWindow.entries()).map(([windowId, windowPanes], i) => {
              const win = windows.find((w) => w.id === windowId);
              const items = windowPanes.map((pane) => (
                <MenuItem key={pane.id} onSelect={() => handlePaneSwitch(pane.id)}>
                  {pane.index}: {formatPaneName(pane.command, pane.path)}
                </MenuItem>
              ));
              return (
                <div key={windowId}>
                  {i > 0 && <MenuSeparator />}
                  {windows.length > 1 ? (
                    <MenuGroup label={win?.name ?? windowId}>{items}</MenuGroup>
                  ) : (
                    items
                  )}
                </div>
              );
            })}
          </MenuContent>
        </Menu>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-hidden">
        {capturedContent === null ? (
          <div className="flex h-full items-center justify-center text-text-muted">
            <RefreshCw className="h-5 w-5 animate-spin mr-2" />
            <span className="text-ui-md">Capturing pane content...</span>
          </div>
        ) : (
          <MonacoEditor
            content={capturedContent}
            language="plaintext"
            readOnly
            wordWrap="on"
            fontSize={13}
          />
        )}
      </div>

      {/* Bottom action bar — thumb-reachable actions */}
      <div className="flex items-center gap-2 border-t border-line px-3 py-2">
        <Button variant="ghost" size="lg" icon={X} onClick={handleClose}>
          Close
        </Button>
        <div className="flex-1" />
        <IconButton size="lg" icon={RefreshCw} label="Recapture pane" onClick={handleRefresh} />
        <Button size="lg" icon={Copy} onClick={handleCopyAll} disabled={!capturedContent}>
          Copy All
        </Button>
      </div>
    </div>
  );
}
