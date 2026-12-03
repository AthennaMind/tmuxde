import type { ClipboardEvent, CSSProperties, ReactElement, ReactNode, RefObject } from "react";
import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { cx } from "./cx";
import { IconButton } from "./IconButton";
import { panel, scrim } from "./overlayStyles";

/** Why an overlay is about to open or close. `cancel()` keeps it as it is. */
export interface OverlayChangeDetails {
  reason: string;
  event: Event;
  cancel: () => void;
}

/**
 * Where focus goes as an overlay opens or closes. A function runs at that
 * moment. It returns an element to focus, true for the default, or false to
 * leave focus alone after moving it itself.
 */
export type OverlayFocus =
  | boolean
  | RefObject<HTMLElement | null>
  | ((
      interaction: "mouse" | "touch" | "pen" | "keyboard" | "",
    ) => boolean | void | HTMLElement | null);

export type DialogSize = "sm" | "md" | "lg";

interface DialogRootProps {
  open: boolean;
  onOpenChange: (open: boolean, details: OverlayChangeDetails) => void;
  /** Called after the open or close transition has finished. */
  onOpenChangeComplete?: (open: boolean) => void;
  children: ReactNode;
}

export interface DialogProps extends DialogRootProps {
  size?: DialogSize;
  /** Draws the close button in the corner. Leave it on unless the footer closes. */
  closeButton?: boolean;
  /** Focus on open. Defaults to the first field or button inside. */
  initialFocus?: OverlayFocus;
  /** Focus on close. Defaults to the element that had focus before. */
  finalFocus?: OverlayFocus;
  /** Accessible name, when the dialog has no DialogTitle. */
  "aria-label"?: string;
  /** Work runs that the user must not interrupt: the panel goes inert and busy. */
  busy?: boolean;
  onPaste?: (event: ClipboardEvent<HTMLDivElement>) => void;
}

const SIZE: Record<DialogSize, string> = {
  sm: "max-w-sm",
  md: "max-w-md",
  lg: "max-w-lg",
};

/** The centered panel: scale and fade in, the same out. */
const POPUP =
  "fixed top-1/2 left-1/2 z-(--z-modal) flex max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] " +
  "-translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-y-auto overscroll-contain p-5 " +
  "outline-none transition-[opacity,scale] duration-150 ease-out " +
  "data-starting-style:scale-[0.98] data-starting-style:opacity-0 " +
  "data-ending-style:scale-[0.98] data-ending-style:opacity-0 motion-reduce:transition-none";

/**
 * A modal panel over a dim scrim. Focus stays inside while it is open,
 * Escape and a press on the scrim close it, and focus goes back after.
 * Compose its content from DialogHeader, DialogTitle, DialogDescription and
 * DialogFooter.
 */
export function Dialog({
  open,
  onOpenChange,
  onOpenChangeComplete,
  size = "lg",
  closeButton = true,
  initialFocus,
  finalFocus,
  busy = false,
  children,
  ...popup
}: DialogProps) {
  return (
    <BaseDialog.Root
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={onOpenChangeComplete}
    >
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className={scrim} />
        <BaseDialog.Popup
          {...popup}
          initialFocus={initialFocus}
          finalFocus={finalFocus}
          inert={busy || undefined}
          aria-busy={busy || undefined}
          className={cx(panel, POPUP, SIZE[size])}
        >
          {children}
          {closeButton && (
            <BaseDialog.Close
              render={
                <IconButton label="Close" icon={X} size="sm" className="absolute end-3 top-3" />
              }
            />
          )}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

/** Title and description at the top of a dialog or sheet, clear of the close button. */
export function DialogHeader({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-1.5 pe-8">{children}</div>;
}

/** Names the dialog. Chrome face, like the sidebar and the tab strip. */
export function DialogTitle({ children }: { children: ReactNode }) {
  return (
    <BaseDialog.Title className="font-chrome text-sm leading-5 font-semibold break-words text-text-strong">
      {children}
    </BaseDialog.Title>
  );
}

/** One or two sentences under the title, read as the dialog's description. */
export function DialogDescription({
  children,
  srOnly = false,
}: {
  children: ReactNode;
  /** Read to screen readers only, where the controls already show what it says. */
  srOnly?: boolean;
}) {
  return (
    <BaseDialog.Description
      className={srOnly ? "sr-only" : "text-sm leading-5 text-pretty text-text-muted"}
    >
      {children}
    </BaseDialog.Description>
  );
}

/** Actions at the bottom: stacked on a phone, in a row at the end from sm up. */
export function DialogFooter({
  children,
  align = "end",
}: {
  children: ReactNode;
  /** `between` puts the first action at the start and the rest at the end. */
  align?: "end" | "between";
}) {
  return (
    <div
      className={cx(
        "flex flex-col-reverse gap-2 sm:flex-row",
        align === "between" ? "sm:justify-between" : "sm:justify-end",
      )}
    >
      {children}
    </div>
  );
}

/**
 * A button that closes the nearest dialog or sheet. The element passed in
 * becomes the button, so it keeps its own look.
 */
export function DialogClose({ render }: { render: ReactElement }) {
  return <BaseDialog.Close render={render} />;
}

export interface DialogRootRawProps extends DialogRootProps {}

/**
 * The dialog state without any panel. Pair it with DialogPopupRaw for a
 * dialog that owns its geometry, such as the command palette or the phone
 * command composer.
 */
export function DialogRootRaw({
  open,
  onOpenChange,
  onOpenChangeComplete,
  children,
}: DialogRootRawProps) {
  return (
    <BaseDialog.Root
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={onOpenChangeComplete}
    >
      {children}
    </BaseDialog.Root>
  );
}

export interface DialogPopupRawProps {
  children: ReactNode;
  /** Geometry of the panel. The raw popup adds no look of its own. */
  className?: string;
  style?: CSSProperties;
  initialFocus?: OverlayFocus;
  finalFocus?: OverlayFocus;
  "aria-label"?: string;
  /** Marks the popup for selectors, such as data-palette. */
  "data-palette"?: string;
}

/**
 * The escape hatch for custom geometry: the kit scrim, focus trap, Escape
 * and return focus, with a popup whose classes come from the caller. Use the
 * one overlay recipe on it where the design allows.
 */
export function DialogPopupRaw({ children, className, style, ...props }: DialogPopupRawProps) {
  return (
    <BaseDialog.Portal>
      <BaseDialog.Backdrop className={scrim} />
      <BaseDialog.Popup {...props} className={className} style={style}>
        {children}
      </BaseDialog.Popup>
    </BaseDialog.Portal>
  );
}
