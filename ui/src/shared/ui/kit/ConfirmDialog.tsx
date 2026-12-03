import type { ReactNode } from "react";
import { AlertDialog } from "@base-ui/react/alert-dialog";
import { Button } from "./Button";
import { cx } from "./cx";
import type { OverlayChangeDetails, OverlayFocus } from "./Dialog";
import {
  centeredPopup,
  descriptionText,
  footerBar,
  panel,
  panelBody,
  scrim,
  titleBar,
  titleText,
} from "./overlayStyles";

export type ConfirmTone = "default" | "danger";

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean, details: OverlayChangeDetails) => void;
  title: ReactNode;
  description?: ReactNode;
  /** Extra content between the description and the actions, such as a list. */
  children?: ReactNode;
  /** Label of the confirm button. Leave it out to offer only the cancel button. */
  confirmLabel?: ReactNode;
  cancelLabel?: ReactNode;
  /** `danger` for an action that deletes, kills or cannot be undone. */
  tone?: ConfirmTone;
  onConfirm?: () => void;
  /**
   * Closes the dialog after onConfirm. Turn it off for work that runs while
   * the dialog stays open, then close it from the caller.
   */
  closeOnConfirm?: boolean;
  confirmDisabled?: boolean;
  /** Disables both buttons while work runs. */
  busy?: boolean;
  initialFocus?: OverlayFocus;
  finalFocus?: OverlayFocus;
}

/**
 * Asks before an action. A press outside does not close it. Escape and the
 * cancel button do. The confirm button runs onConfirm and then closes,
 * unless closeOnConfirm is off.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  confirmLabel,
  cancelLabel = "Cancel",
  tone = "default",
  onConfirm,
  closeOnConfirm = true,
  confirmDisabled = false,
  busy = false,
  initialFocus,
  finalFocus,
}: ConfirmDialogProps) {
  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className={scrim} />
        <AlertDialog.Popup
          initialFocus={initialFocus}
          finalFocus={finalFocus}
          className={cx(panel, centeredPopup, panelBody, "max-w-md")}
        >
          <div className={cx(titleBar, "pe-4")}>
            <AlertDialog.Title className={titleText}>{title}</AlertDialog.Title>
          </div>
          {description !== undefined && (
            <AlertDialog.Description className={descriptionText}>
              {description}
            </AlertDialog.Description>
          )}
          {children}
          <div className={cx(footerBar, "sm:justify-end")}>
            <AlertDialog.Close render={<Button disabled={busy} />}>{cancelLabel}</AlertDialog.Close>
            {confirmLabel !== undefined && (
              <Button
                variant={tone === "danger" ? "danger" : "primary"}
                disabled={busy || confirmDisabled}
                onClick={(event) => {
                  onConfirm?.();
                  if (closeOnConfirm) {
                    onOpenChange(false, {
                      reason: "close-press",
                      event: event.nativeEvent,
                      cancel: () => {},
                    });
                  }
                }}
              >
                {confirmLabel}
              </Button>
            )}
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
