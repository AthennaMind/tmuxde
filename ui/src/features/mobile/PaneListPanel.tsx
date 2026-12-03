import { useState } from "react";
import { LayoutGrid, Maximize2, Minimize2, Trash2 } from "lucide-react";
import {
  Button,
  ConfirmDialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  EmptyState,
  IconButton,
  Sheet,
} from "@/shared/ui/kit";
import { PaneGrid, type PaneGridProps } from "@/features/panes/PaneGrid";
import { ProcessIcon } from "@/features/panes/ProcessIcon";
import { useStableMediaQuery } from "@/shared/useMediaQuery";
import { zoomPane } from "@/features/panes/paneZoom";
import { MOBILE_MEDIA_QUERY } from "@/shared/mobileQuery";
import { paneCellText } from "@/features/panes/paneGridLayout";
import { windowPresentation } from "@/features/session/sessionPresentation";
import { usePaneStore } from "@/features/panes/paneStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useUiStore } from "@/features/workspace/uiStore";
import { getRelayClient } from "@/features/connection/useWebsocket";

/**
 * The window on screen as a pane grid, in a sheet.
 *
 * A tap on a cell selects that pane, and on a phone zooms it too. The menu
 * in the corner of each cell zooms or kills that pane without selecting it
 * first. The pane row under the grid names the pane the kill button acts
 * on, for the keyboard: the cell with keyboard focus, else the active pane.
 */
export function PaneListPanel() {
  const panes = usePaneStore((s) => s.panes);
  const windows = usePaneStore((s) => s.windows);
  const activePaneId = usePaneStore((s) => s.activePaneId);
  const zoomedPaneId = usePaneStore((s) => s.zoomedPaneId);
  const pendingKey = usePaneStore((s) => s.pendingKey);
  const showIndex = useSettingsStore((s) => s.showPaneIndexes);
  const paneListOpen = useUiStore((s) => s.paneListOpen);
  const setPaneListOpen = useUiStore((s) => s.setPaneListOpen);
  // The same question the rest of the app asks, asked the same way. The plain
  // `useMediaQuery` this used re-evaluates during a pinch, and this flag
  // decides whether selecting a pane also zooms it. A zoom gesture could
  // silently change what the next tap does. The bare width query it carried
  // also called a phone in landscape a desktop. See MOBILE_MEDIA_QUERY.
  const isMobile = useStableMediaQuery(MOBILE_MEDIA_QUERY);
  // A bottom sheet suits a thumb. On desktop it would span the whole window,
  // so the grid opens beside the terminal, like Settings.
  const side = isMobile ? "bottom" : "right";
  /** The pane a "kill" tap is waiting on, if any. */
  const [killing, setKilling] = useState<string | null>(null);
  /** Cell with keyboard focus. The kill button follows it. */
  const [focused, setFocused] = useState<string | null>(null);

  const onOpenChange = (open: boolean) => {
    if (!open) setFocused(null);
    setPaneListOpen(open);
  };

  if (panes.length === 0) {
    if (!paneListOpen) return null;
    return (
      <Sheet
        open={paneListOpen}
        onOpenChange={onOpenChange}
        side={side}
        className={isMobile ? "h-[30vh]" : undefined}
      >
        <DialogHeader>
          <DialogTitle>Panes</DialogTitle>
        </DialogHeader>
        <EmptyState
          icon={LayoutGrid}
          title="No panes available"
          body="Attach to a session to see panes"
          className="flex-1"
        />
      </Sheet>
    );
  }

  // `panes` is the window tmux shows. Its own window id names the layout,
  // also while a window switch is half announced.
  const win = windows.find((w) => w.id === panes[0]?.windowId);
  const label = win ? windowPresentation(win.name, panes).label : undefined;
  const target =
    panes.find((p) => p.id === focused) ?? panes.find((p) => p.id === activePaneId) ?? panes[0]!;
  const targetText = paneCellText(target);

  const handleSelectPane = (id: string) => {
    const client = getRelayClient();
    if (!client) return;

    if (isMobile) {
      // Auto-zoom on mobile: if tapping the already active+zoomed pane, just close
      if (id === activePaneId && id === zoomedPaneId) {
        onOpenChange(false);
        return;
      }

      // `pane:select` on the relay uses `select-pane -Z`, which carries the
      // zoom across the selection. The old unzoom, select, rezoom triple
      // flickered. Every pane of a zoomed window used to report `zoomed`, so
      // it often rezoomed a pane the user had not chosen.
      client.send({ type: "pane:select", id });
      if (!zoomedPaneId) zoomPane({ id, zoomed: true });
    } else {
      client.send({ type: "pane:select", id });
    }

    onOpenChange(false);
  };

  const killingPane = panes.find((p) => p.id === killing);

  // Acts on the pane the menu belongs to. On touch the corner button always
  // shows, so a pane that is not active is one tap from its kill confirm.
  const paneMenu: PaneGridProps["menu"] = (pane) => {
    const zoomed = pane.id === zoomedPaneId;
    return [
      {
        label: zoomed ? "Unzoom" : "Zoom",
        icon: zoomed ? Minimize2 : Maximize2,
        onSelect: () => zoomPane({ id: pane.id, zoomed: !zoomed }),
      },
      {
        label: "Kill pane",
        icon: Trash2,
        shortcut: "Del",
        destructive: true,
        separated: true,
        onSelect: () => setKilling(pane.id),
      },
    ];
  };

  return (
    <>
      <Sheet open={paneListOpen} onOpenChange={onOpenChange} side={side}>
        {/* `pe-12` clears the sheet's own close button in the top corner. */}
        <div className="flex items-center justify-between gap-2 pe-12">
          <div className="min-w-0 space-y-0.5">
            <DialogTitle>Panes</DialogTitle>
            <DialogDescription>
              {[
                win ? `Window ${win.index} ${label}` : undefined,
                `${panes.length} pane${panes.length === 1 ? "" : "s"}`,
              ]
                .filter(Boolean)
                .join(", ")}
            </DialogDescription>
          </div>
          <IconButton
            size="lg"
            label={zoomedPaneId ? "Unzoom pane" : "Zoom pane"}
            title={zoomedPaneId ? "Unzoom" : "Zoom"}
            icon={zoomedPaneId ? Minimize2 : Maximize2}
            onClick={() => zoomPane()}
          />
        </div>

        {/* Full sheet width. The grid caps itself at 128px for the
              sidebar. A phone window is tall, so the cap is lifted here to
              keep stacked panes a thumb high. */}
        <div className="font-chrome">
          <PaneGrid
            size="card"
            maxHeight="min(45dvh, 24rem)"
            layout={win?.layout ?? ""}
            panes={panes}
            dimensions={win?.dimensions}
            focusId={activePaneId}
            zoomedId={zoomedPaneId}
            active
            pendingId={pendingKey}
            showIndex={showIndex}
            label={win ? `Panes of window ${win.index} ${label}` : "Panes"}
            onSelect={(pane) => handleSelectPane(pane.id)}
            onKill={(pane) => setKilling(pane.id)}
            menu={paneMenu}
            onFocusPane={(pane) => setFocused(pane.id)}
          />
        </div>

        {/* The pane the kill button acts on, by its index and what runs.
              Kept for the keyboard. Touch kills from the cell menu. */}
        <div className="flex min-h-11 items-center gap-2 font-chrome">
          <ProcessIcon command={target.command} active />
          <p className="min-w-0 flex-1 truncate text-[13px] leading-5">
            <span className="font-medium text-foreground">Pane {target.index}</span>{" "}
            <span className="text-muted-foreground">
              {[targetText.label, targetText.folder].filter(Boolean).join(" · ")}
            </span>
          </p>
          {/* Confirms, like the same action does on the tmux sheet. A
                killed pane cannot be brought back. */}
          <Button
            variant="danger"
            size="lg"
            icon={Trash2}
            aria-label={`Kill pane ${target.index}`}
            onClick={() => setKilling(target.id)}
          >
            Kill
          </Button>
        </div>
      </Sheet>

      <ConfirmDialog
        open={killing !== null}
        onOpenChange={(open) => {
          if (!open) setKilling(null);
        }}
        title={killingPane ? `Kill pane ${killingPane.index}?` : "Kill this pane?"}
        description="The pane and every process running in it are terminated. This cannot be undone."
        confirmLabel="Kill pane"
        tone="danger"
        onConfirm={() => {
          if (killing) {
            getRelayClient()?.send({ type: "pane:kill", id: killing });
          }
          setFocused(null);
        }}
      />
    </>
  );
}
