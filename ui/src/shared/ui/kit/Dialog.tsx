import {
  createContext,
  useContext,
  type ClipboardEvent,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { cx } from "./cx";
import { IconButton } from "./IconButton";
import {
  centeredPopup,
  closeCorner,
  descriptionText,
  footerBar,
  panel,
  panelBody,
  scrim,
  titleBar,
  titleText,
} from "./overlayStyles";

/** Whether the panel draws its own close button, so the title bar clears it. */
const CloseButtonContext = createContext(false);

/** Provides the close button state to DialogHeader. Sheet uses it too. */
export const CloseButtonProvider = CloseButtonContext.Provider;

/** The kit close button, in the corner of the title bar. */
export function CornerClose() {
  return (
    <BaseDialog.Close
      render={<IconButton label="Close" icon={X} size="sm" className={closeCorner} />}
    />
  );
}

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
          className={cx(panel, centeredPopup, panelBody, SIZE[size])}
        >
          <CloseButtonProvider value={closeButton}>{children}</CloseButtonProvider>
          {closeButton && <CornerClose />}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

/**
 * The title bar of a dialog or sheet: title and description, a hairline
 * under them, clear of the close button. `actions` sit at its end.
 */
export function DialogHeader({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  const closeButton = useContext(CloseButtonContext);
  return (
    <div className={cx(titleBar, closeButton ? "pe-12" : "pe-4")}>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">{children}</div>
      {actions}
    </div>
  );
}

/** Names the dialog. Chrome face, like the sidebar header. */
export function DialogTitle({ children }: { children: ReactNode }) {
  return <BaseDialog.Title className={titleText}>{children}</BaseDialog.Title>;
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
    <BaseDialog.Description className={srOnly ? "sr-only" : descriptionText}>
      {children}
    </BaseDialog.Description>
  );
}

/** The action bar at the bottom of a dialog or sheet, over a hairline. */
export function DialogFooter({
  children,
  align = "end",
}: {
  children: ReactNode;
  /** `between` puts the first action at the start and the rest at the end. */
  align?: "end" | "between";
}) {
  return (
    <div className={cx(footerBar, align === "between" ? "sm:justify-between" : "sm:justify-end")}>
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
  /** `panel` adds the overlay recipe: fill, edge, radius and shadow. */
  look?: "panel" | "none";
}

/**
 * The escape hatch for custom geometry: the kit scrim, focus trap, Escape
 * and return focus, with a popup whose classes come from the caller. Pass
 * `look="panel"` for the one overlay recipe, or `none` for a popup that
 * draws its own chrome.
 */
export function DialogPopupRaw({
  children,
  className,
  style,
  look = "none",
  ...props
}: DialogPopupRawProps) {
  return (
    <BaseDialog.Portal>
      <BaseDialog.Backdrop className={scrim} />
      <BaseDialog.Popup
        {...props}
        className={cx(look === "panel" && panel, className)}
        style={style}
      >
        {children}
      </BaseDialog.Popup>
    </BaseDialog.Portal>
  );
}
