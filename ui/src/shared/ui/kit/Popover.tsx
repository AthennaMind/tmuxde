import type { CSSProperties, KeyboardEvent, PointerEvent, ReactNode, Ref } from "react";
import { Popover as BasePopover } from "@base-ui/react/popover";
import { cx } from "./cx";
import type { OverlayChangeDetails, OverlayFocus } from "./Dialog";
import { panel, popupMotion, positioner } from "./overlayStyles";

/** A box to place a popover against, when no element is the anchor. */
export interface VirtualAnchor {
  getBoundingClientRect: () => DOMRect;
  contextElement?: Element;
}

export interface PopoverProps {
  open: boolean;
  onOpenChange: (open: boolean, details: OverlayChangeDetails) => void;
  children: ReactNode;
}

/** A non modal panel beside an anchor. A press outside, Escape or focus leaving closes it. */
export function Popover({ open, onOpenChange, children }: PopoverProps) {
  return (
    <BasePopover.Root open={open} onOpenChange={onOpenChange}>
      {children}
    </BasePopover.Root>
  );
}

export interface PopoverContentProps {
  children: ReactNode;
  anchor: Element | VirtualAnchor | null;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  collisionPadding?: number;
  initialFocus?: OverlayFocus;
  finalFocus?: OverlayFocus;
  "aria-label"?: string;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  onPointerEnter?: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerLeave?: (event: PointerEvent<HTMLDivElement>) => void;
  /** Layout only: width and flex layout of the content. */
  className?: string;
  style?: CSSProperties;
  ref?: Ref<HTMLDivElement>;
}

/**
 * The floating panel of a Popover. It hides while its anchor is scrolled out
 * of view. Inside it, `--available-width` and `--available-height` hold the
 * room left on screen.
 */
export function PopoverContent({
  children,
  anchor,
  side = "bottom",
  align = "center",
  sideOffset = 6,
  collisionPadding = 8,
  className,
  ...popup
}: PopoverContentProps) {
  return (
    <BasePopover.Portal>
      <BasePopover.Positioner
        className={positioner}
        anchor={anchor}
        side={side}
        align={align}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
      >
        <BasePopover.Popup
          {...popup}
          className={cx(panel, popupMotion, "overflow-hidden outline-none", className)}
        >
          {children}
        </BasePopover.Popup>
      </BasePopover.Positioner>
    </BasePopover.Portal>
  );
}
