import type { CSSProperties, ReactNode } from "react";
import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { cx } from "./cx";
import type { OverlayChangeDetails, OverlayFocus } from "./Dialog";
import { IconButton } from "./IconButton";
import { scrim } from "./overlayStyles";

export type SheetSide = "bottom" | "right";

export interface SheetProps {
  open: boolean;
  onOpenChange: (open: boolean, details: OverlayChangeDetails) => void;
  /** `bottom` rises from the bottom edge on a phone. `right` slides in beside the content. */
  side?: SheetSide;
  closeButton?: boolean;
  initialFocus?: OverlayFocus;
  finalFocus?: OverlayFocus;
  children: ReactNode;
  /** Layout only: height of a bottom sheet, flex layout and padding of the body. */
  className?: string;
  style?: CSSProperties;
}

const BASE =
  "fixed z-(--z-modal) flex flex-col gap-4 border-line bg-surface-panel p-4 text-text " +
  "shadow-float outline-none transition-transform duration-200 ease-out " +
  "motion-reduce:transition-none";

const SIDE: Record<SheetSide, string> = {
  // Portalled to <body>, so it keeps its own content off the home indicator.
  bottom:
    "inset-x-0 bottom-0 max-h-[85dvh] rounded-t-xl border-t " +
    "pb-[calc(1rem+env(safe-area-inset-bottom))] " +
    "data-starting-style:translate-y-full data-ending-style:translate-y-full",
  right:
    "inset-y-0 right-0 h-full w-3/4 border-s sm:max-w-sm " +
    "data-starting-style:translate-x-full data-ending-style:translate-x-full",
};

// A bottom sheet follows the visual viewport (CSS variables set by
// VisualViewportSync), so pinch zoom cannot push it off the visible area.
// Inline, since nested var(), calc() and max() do not survive as classes.
const VISUAL_VIEWPORT: Record<SheetSide, CSSProperties | undefined> = {
  bottom: {
    left: "var(--vv-offset-left, 0px)",
    width: "var(--vv-width, 100%)",
    right: "auto",
    bottom: "max(0px, calc(100vh - var(--vv-height, 100vh) - var(--vv-offset-top, 0px)))",
  },
  right: undefined,
};

/**
 * A modal panel on an edge of the screen. It traps focus, closes on Escape
 * and on a press on the scrim, and returns focus after. Use DialogHeader,
 * DialogTitle and DialogDescription for its top, as a dialog does.
 */
export function Sheet({
  open,
  onOpenChange,
  side = "bottom",
  closeButton = true,
  initialFocus,
  finalFocus,
  children,
  className,
  style,
}: SheetProps) {
  return (
    <BaseDialog.Root open={open} onOpenChange={onOpenChange}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className={scrim} />
        <BaseDialog.Popup
          initialFocus={initialFocus}
          finalFocus={finalFocus}
          className={cx(BASE, SIDE[side], className)}
          style={{ ...VISUAL_VIEWPORT[side], ...style }}
        >
          {children}
          {closeButton && (
            <BaseDialog.Close
              render={
                <IconButton label="Close" icon={X} size="md" className="absolute end-2 top-2" />
              }
            />
          )}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}
