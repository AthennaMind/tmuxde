import type { ReactElement, ReactNode, Ref } from "react";
import { Menu as BaseMenu } from "@base-ui/react/menu";
import { ChevronRight } from "lucide-react";
import { cx } from "./cx";
import type { OverlayChangeDetails, OverlayFocus } from "./Dialog";
import {
  listItem,
  listItemTone,
  listPanel,
  listSeparator,
  menuWidth,
  panel,
  popupMotion,
  positioner,
  type MenuWidth,
} from "./overlayStyles";
import type { IconType } from "./types";

export interface MenuProps {
  open?: boolean;
  onOpenChange?: (open: boolean, details: OverlayChangeDetails) => void;
  children: ReactNode;
}

/** A list of actions that opens from a trigger. */
export function Menu({ open, onOpenChange, children }: MenuProps) {
  return (
    <BaseMenu.Root open={open} onOpenChange={onOpenChange}>
      {children}
    </BaseMenu.Root>
  );
}

export interface MenuTriggerProps {
  /** The element that opens the menu, usually a Button or an IconButton. */
  render: ReactElement;
  disabled?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

/** Opens the menu. The element in `render` keeps its own look and label. */
export function MenuTrigger({ render, disabled, ref }: MenuTriggerProps) {
  return <BaseMenu.Trigger ref={ref} render={render} disabled={disabled} />;
}

export interface MenuContentProps {
  children: ReactNode;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  width?: MenuWidth;
  /** Focus on close. Defaults to the trigger. */
  finalFocus?: OverlayFocus;
}

/** The floating list of a Menu, portalled to the body in the chrome face. */
export function MenuContent({
  children,
  side = "bottom",
  align = "start",
  width = "sm",
  finalFocus,
}: MenuContentProps) {
  return (
    <BaseMenu.Portal>
      <BaseMenu.Positioner className={positioner} side={side} align={align} sideOffset={4}>
        <BaseMenu.Popup
          finalFocus={finalFocus}
          className={cx(panel, popupMotion, listPanel, menuWidth[width])}
        >
          {children}
        </BaseMenu.Popup>
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  );
}

export interface MenuItemProps {
  children: ReactNode;
  onSelect?: () => void;
  icon?: IconType;
  /** Reserve the icon column without an icon, so labels line up. */
  iconSpace?: boolean;
  /** Key hint at the end of the row. */
  shortcut?: ReactNode;
  tone?: "default" | "danger";
  disabled?: boolean;
}

/** One action. Works in a Menu and in a ContextMenu. */
export function MenuItem({
  children,
  onSelect,
  icon: Icon,
  iconSpace = false,
  shortcut,
  tone = "default",
  disabled,
}: MenuItemProps) {
  return (
    <BaseMenu.Item
      disabled={disabled}
      onClick={onSelect}
      className={cx(listItem, listItemTone[tone], "cursor-default")}
    >
      <MenuItemContent icon={Icon} iconSpace={iconSpace} shortcut={shortcut} tone={tone}>
        {children}
      </MenuItemContent>
    </BaseMenu.Item>
  );
}

function MenuItemContent({
  children,
  icon: Icon,
  iconSpace,
  shortcut,
  tone,
}: {
  children: ReactNode;
  icon?: IconType;
  iconSpace: boolean;
  shortcut?: ReactNode;
  tone: "default" | "danger";
}) {
  return (
    <>
      {Icon ? (
        <Icon
          aria-hidden
          className={cx(
            "size-3.5 shrink-0",
            tone === "danger" ? "text-current" : "text-text-muted",
          )}
        />
      ) : (
        iconSpace && <span aria-hidden className="w-3.5 shrink-0" />
      )}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {shortcut && (
        <span className="ms-auto shrink-0 ps-4 font-mono text-xs text-text-muted">{shortcut}</span>
      )}
    </>
  );
}

/** A titled run of actions, such as the panes of one window. */
export function MenuGroup({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <BaseMenu.Group>
      <BaseMenu.GroupLabel className="px-2 pt-1.5 pb-1 text-[11px] font-semibold text-text-muted">
        {label}
      </BaseMenu.GroupLabel>
      {children}
    </BaseMenu.Group>
  );
}

/** Hairline between groups of actions. */
export function MenuSeparator() {
  return <BaseMenu.Separator className={listSeparator} />;
}

/** A nested menu. Put a MenuSubTrigger and a MenuSubContent inside. */
export function MenuSub({ children }: { children: ReactNode }) {
  return <BaseMenu.SubmenuRoot>{children}</BaseMenu.SubmenuRoot>;
}

export interface MenuSubTriggerProps {
  children: ReactNode;
  icon?: IconType;
  iconSpace?: boolean;
  disabled?: boolean;
}

/** The row that opens a nested menu, with a chevron at its end. */
export function MenuSubTrigger({
  children,
  icon,
  iconSpace = false,
  disabled,
}: MenuSubTriggerProps) {
  return (
    <BaseMenu.SubmenuTrigger
      disabled={disabled}
      className={cx(
        listItem,
        listItemTone.default,
        "cursor-default data-popup-open:bg-surface-hover",
      )}
    >
      <MenuItemContent icon={icon} iconSpace={iconSpace} tone="default">
        {children}
      </MenuItemContent>
      <ChevronRight aria-hidden className="size-3.5 shrink-0 text-text-muted" />
    </BaseMenu.SubmenuTrigger>
  );
}

/** The floating list of a nested menu, beside its trigger. */
export function MenuSubContent({
  children,
  width = "sm",
}: {
  children: ReactNode;
  width?: MenuWidth;
}) {
  return (
    <BaseMenu.Portal>
      <BaseMenu.Positioner className={positioner} alignOffset={-5} sideOffset={2}>
        <BaseMenu.Popup className={cx(panel, popupMotion, listPanel, menuWidth[width])}>
          {children}
        </BaseMenu.Popup>
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  );
}
