import type { ComponentPropsWithoutRef, ReactElement, ReactNode, Ref } from "react";
import { ContextMenu as BaseContextMenu } from "@base-ui/react/context-menu";
import { cx } from "./cx";
import type { OverlayChangeDetails, OverlayFocus } from "./Dialog";
import {
  listBackdrop,
  listPanel,
  menuWidth,
  panel,
  popupMotion,
  positioner,
  type MenuWidth,
} from "./overlayStyles";

export interface ContextMenuProps {
  onOpenChange?: (open: boolean, details: OverlayChangeDetails) => void;
  children: ReactNode;
}

/**
 * A menu that opens at the pointer on a right click or a long press. Fill it
 * with MenuItem, MenuSeparator and MenuSub, the same rows a Menu uses.
 */
export function ContextMenu({ onOpenChange, children }: ContextMenuProps) {
  return <BaseContextMenu.Root onOpenChange={onOpenChange}>{children}</BaseContextMenu.Root>;
}

type TriggerHandlers = Pick<ComponentPropsWithoutRef<"div">, "onContextMenu" | "onKeyDown">;

export interface ContextMenuTriggerProps extends TriggerHandlers {
  /** The area that opens the menu. It keeps its own element, look and layout. */
  render: ReactElement;
  ref?: Ref<HTMLElement>;
}

/** The area a right click or long press opens the menu from. */
export function ContextMenuTrigger({ render, ref, ...handlers }: ContextMenuTriggerProps) {
  return <BaseContextMenu.Trigger {...handlers} ref={ref as Ref<HTMLDivElement>} render={render} />;
}

export interface ContextMenuContentProps {
  children: ReactNode;
  width?: MenuWidth;
  /** Focus on close. Defaults to the trigger area. */
  finalFocus?: OverlayFocus;
}

/** The floating list of a ContextMenu, at the pointer, in the chrome face. */
export function ContextMenuContent({
  children,
  width = "sm",
  finalFocus,
}: ContextMenuContentProps) {
  return (
    <BaseContextMenu.Portal>
      <BaseContextMenu.Backdrop className={listBackdrop} />
      <BaseContextMenu.Positioner className={positioner}>
        <BaseContextMenu.Popup
          finalFocus={finalFocus}
          className={cx(panel, popupMotion, listPanel, menuWidth[width])}
        >
          {children}
        </BaseContextMenu.Popup>
      </BaseContextMenu.Positioner>
    </BaseContextMenu.Portal>
  );
}
