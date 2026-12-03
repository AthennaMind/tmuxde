import { useEffect, useRef, useCallback } from "react";
import { ArrowUp, ArrowDown, ArrowLeft, ArrowRight, X } from "lucide-react";
import {
  DialogDescription,
  DialogPopupRaw,
  DialogRootRaw,
  DialogTitle,
  IconButton,
} from "@/shared/ui/kit";
import { usePaneStore } from "@/features/panes/paneStore";
import { useUiStore } from "@/features/workspace/uiStore";
import { getRelayClient } from "@/features/connection/useWebsocket";

const DIRECTION_LABELS: Record<"U" | "D" | "L" | "R", string> = {
  U: "Grow pane upwards",
  D: "Grow pane downwards",
  L: "Grow pane to the left",
  R: "Grow pane to the right",
};

/**
 * A D-pad layered over the terminal while resize mode is on.
 *
 * Built on the kit dialog rather than the `fixed inset-0` pattern this
 * directory grew up with — the same call the command composer makes, for the
 * same reason: that pattern has no focus trap, no `role="dialog"`, no
 * `aria-modal` and no Escape handling, so what sits behind it is a live pty
 * that keyboard focus can wander back into while an opaque overlay hides it.
 * A surface whose whole job is to swallow input has to actually swallow it.
 *
 * `DialogPopupRaw` rather than `Dialog`, because the chrome here is the
 * full-bleed backdrop, not a centred card.
 */
export function PaneResizeControls() {
  const activePaneId = usePaneStore((s) => s.activePaneId);
  const resizeModeActive = useUiStore((s) => s.resizeModeActive);
  const setResizeModeActive = useUiStore((s) => s.setResizeModeActive);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const sendResize = useCallback(
    (direction: "U" | "D" | "L" | "R") => {
      if (!activePaneId) return;
      getRelayClient()?.send({
        type: "pane:resize",
        id: activePaneId,
        direction,
        amount: 5,
      });
    },
    [activePaneId],
  );

  const stopRepeat = useCallback(() => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
  }, []);

  const startRepeat = useCallback(
    (direction: "U" | "D" | "L" | "R") => {
      // Never two at once: a second pointer landing on another arrow used to
      // orphan the first interval, and orphaned means it repeats forever.
      stopRepeat();
      sendResize(direction);
      intervalRef.current = setInterval(() => sendResize(direction), 200);
    },
    [sendResize, stopRepeat],
  );

  // The repeat has to die with the component too. Closing resize mode unmounts
  // this without a pointer event of any kind, and the interval outlives it —
  // which is a pane that keeps resizing after the overlay is gone.
  useEffect(() => stopRepeat, [stopRepeat]);

  const directionButton = (direction: "U" | "D" | "L" | "R", Icon: typeof ArrowUp) => (
    <IconButton
      variant="secondary"
      size="xl"
      icon={Icon}
      label={DIRECTION_LABELS[direction]}
      onPointerDown={() => startRepeat(direction)}
      onPointerUp={stopRepeat}
      onPointerLeave={stopRepeat}
      // The one the original was missing. A touch interrupted by a call, a
      // notification or the browser claiming the gesture fires `pointercancel`
      // and nothing else — so without this the pane resizes until the tab is
      // closed.
      onPointerCancel={stopRepeat}
    />
  );

  return (
    <DialogRootRaw
      open={resizeModeActive}
      onOpenChange={(open) => {
        if (!open) {
          stopRepeat();
          setResizeModeActive(false);
        }
      }}
    >
      <DialogPopupRaw className="fixed inset-0 z-(--z-transient) flex items-center justify-center pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)] outline-none">
        <div className="flex flex-col items-center gap-2 rounded-xl border border-line bg-surface-panel p-4 shadow-float">
          <DialogTitle>Resize Pane</DialogTitle>
          {/* Not decoration: the dialog takes its name from the title and
                its description from this, and "what does holding one of these
                do" is the one thing the arrows cannot say themselves. */}
          <DialogDescription srOnly>
            Each press moves the pane boundary five cells. Press and hold to keep moving it. Press
            Escape to leave resize mode.
          </DialogDescription>
          <div className="grid grid-cols-3 gap-2">
            <div />
            {directionButton("U", ArrowUp)}
            <div />
            {directionButton("L", ArrowLeft)}
            <IconButton
              variant="danger"
              size="xl"
              icon={X}
              label="Done resizing"
              onClick={() => setResizeModeActive(false)}
            />
            {directionButton("R", ArrowRight)}
            <div />
            {directionButton("D", ArrowDown)}
            <div />
          </div>
        </div>
      </DialogPopupRaw>
    </DialogRootRaw>
  );
}
