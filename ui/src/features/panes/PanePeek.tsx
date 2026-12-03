import { useEffect, useId, useMemo, useRef } from "react";
import { Popover, PopoverContent, type VirtualAnchor } from "@/shared/ui/kit";
import { paneCellName, gridAspect } from "./paneGridLayout";
import { TerminalScreen } from "@/features/terminal/TerminalScreen";
import { previewKey, useTerminalPreviewStore, watchPreview } from "./terminalPreviewStore";
import { useMachineStore } from "@/features/connection/machineStore";
import { ProcessIcon } from "./ProcessIcon";
import type { Peek } from "./usePanePeek";

/** Terminal color and style escapes, cut from the screen reader copy. */
// oxlint-disable-next-line no-control-regex -- matches the ESC byte of terminal escapes on purpose.
const SGR_ESCAPES = /\x1b\[[0-9;:]*m/g;

/**
 * A live screen beside its cell.
 *
 * Opened by hover it takes no focus and closes when the pointer leaves both
 * the cell and the popover. Opened by key it moves focus to the text, where
 * Escape or P hands focus back to the cell. Tab moves out of the preview.
 * Focus moving anywhere else, a press outside or Escape close it in every
 * case.
 */
export function PanePeek({
  peek,
  scope,
  onClose,
  onPointerEnter,
  onPointerLeave,
  returnFocus,
}: {
  peek: Peek | null;
  scope: { machineId: string; session: string };
  onClose: () => void;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  /** Focus the cell this peek belongs to. */
  returnFocus: (paneId: string) => void;
}) {
  const owner = useId();
  const key = previewKey(scope.machineId, peek?.pane.id ?? "");
  const frame = useTerminalPreviewStore((s) => s.frames[key]);
  const supported = useMachineStore((s) =>
    s.machines
      .find((machine) => machine.id === scope.machineId)
      ?.features.includes("terminal:preview"),
  );
  const connected = useMachineStore((s) => s.inventory[scope.machineId]?.status === "connected");
  const paneId = peek?.pane.id;
  useEffect(() => {
    if (!paneId || !supported) return;
    return watchPreview(owner, scope.machineId, [{ session: scope.session, paneId }], true);
  }, [owner, scope.machineId, scope.session, paneId, supported]);
  const contentRef = useRef<HTMLDivElement>(null);
  // The last peek on screen. Focus goes back once `peek` is already null.
  const last = useRef(peek);
  useEffect(() => {
    if (peek) last.current = peek;
  }, [peek]);
  // Beside the whole grid at the cell's height, so the popover never covers
  // the other cells of the window.
  const anchor = useMemo((): VirtualAnchor | null => {
    const cell = peek?.anchor;
    if (!cell) return null;
    return {
      contextElement: cell,
      getBoundingClientRect: () => {
        const own = cell.getBoundingClientRect();
        const grid = cell.closest("[role=group]")?.getBoundingClientRect() ?? own;
        return DOMRect.fromRect({
          x: grid.left,
          y: own.top,
          width: grid.width,
          height: own.height,
        });
      },
    };
  }, [peek?.anchor]);
  const status = !supported
    ? "Update machine to enable previews"
    : !connected
      ? "Reconnecting…"
      : frame?.unavailable
        ? "Preview unavailable"
        : !frame
          ? "Loading preview…"
          : null;
  const aspect = gridAspect(frame ? { cols: frame.cols, rows: frame.rows } : peek?.pane.dimensions);
  const name = peek ? paneCellName(peek.pane) : "";

  return (
    <Popover
      open={!!peek}
      onOpenChange={(open, details) => {
        if (open) return;
        // A touch focuses the pressed cell when the finger lifts, after a
        // long press opened the peek. That cell is not focus going away.
        const target = (details.event as FocusEvent).relatedTarget ?? details.event.target;
        if (
          details.reason === "focus-out" &&
          target instanceof Node &&
          peek?.anchor.contains(target)
        ) {
          details.cancel();
          return;
        }
        onClose();
      }}
    >
      <PopoverContent
        ref={contentRef}
        anchor={anchor}
        side="right"
        align="start"
        sideOffset={6}
        collisionPadding={8}
        style={{ width: `max(20rem, min(44rem, calc(65dvh * ${aspect})))` }}
        aria-label={`Peek at pane ${peek?.pane.index ?? ""}`}
        initialFocus={peek?.via === "key"}
        finalFocus={() => {
          const was = last.current;
          if (was?.via !== "key") return false;
          // Back to the cell, unless focus already went somewhere else.
          const active = document.activeElement;
          if (!active || active === document.body || contentRef.current?.contains(active)) {
            returnFocus(was.pane.id);
          }
          return false;
        }}
        onPointerEnter={onPointerEnter}
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse") onPointerLeave();
        }}
        onKeyDown={(event) => {
          const p =
            (event.key === "p" || event.key === "P") &&
            !event.altKey &&
            !event.ctrlKey &&
            !event.metaKey;
          if (p) {
            event.preventDefault();
            onClose();
          }
        }}
        className="flex max-w-[min(calc(100vw-1rem),var(--available-width))] flex-col font-chrome"
      >
        <div className="flex min-w-0 items-center gap-1.5 border-b px-2.5 py-1.5 text-xs leading-4 text-muted-foreground">
          {peek && <ProcessIcon command={peek.pane.command} size="sm" />}
          <span className="min-w-0 flex-1 truncate">{name}</span>
        </div>
        <div
          role="region"
          tabIndex={0}
          aria-label={`Terminal preview of pane ${peek?.pane.index ?? ""}`}
          aria-busy={supported && connected && !frame}
          className="relative w-full overflow-hidden bg-background focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          style={{
            aspectRatio: aspect,
            maxHeight: "min(65dvh, calc(var(--available-height) - 3.5rem))",
          }}
        >
          {status ? (
            <p
              role="status"
              className="absolute inset-0 flex items-center justify-center p-3 text-center text-xs text-muted-foreground"
            >
              {status}
            </p>
          ) : (
            frame && (
              <>
                <TerminalScreen frame={frame} />
                <pre className="sr-only" aria-live="off">
                  {frame.content.replace(SGR_ESCAPES, "")}
                </pre>
              </>
            )
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
