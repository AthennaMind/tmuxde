import type { ReactNode } from "react";
import { Toast as BaseToast } from "@base-ui/react/toast";

/** The one queue every toast goes through. Toaster renders it. */
export const toastManager = BaseToast.createToastManager();

export type ToastType = "success" | "error" | "warning" | "info";

export interface ToastOptions {
  /** A second line under the title. */
  description?: ReactNode;
  /** A toast with the same id replaces the one on screen instead of stacking. */
  id?: string;
  /** Milliseconds on screen. Infinity keeps it until it is closed. */
  duration?: number;
}

function show(type: ToastType, title: ReactNode, options: ToastOptions = {}): string {
  return toastManager.add({
    id: options.id,
    title,
    description: options.description,
    type,
    timeout: options.duration === Infinity ? 0 : options.duration,
    // Errors interrupt a screen reader. Everything else waits its turn.
    priority: type === "error" ? "high" : "low",
  });
}

/**
 * Shows a short message at the top of the screen. Works outside React, so a
 * store or a sync loop can raise one. Returns the toast id.
 */
export const toast = Object.assign(
  (title: ReactNode, options?: ToastOptions) => show("info", title, options),
  {
    success: (title: ReactNode, options?: ToastOptions) => show("success", title, options),
    error: (title: ReactNode, options?: ToastOptions) => show("error", title, options),
    warning: (title: ReactNode, options?: ToastOptions) => show("warning", title, options),
    info: (title: ReactNode, options?: ToastOptions) => show("info", title, options),
    dismiss: (id?: string) => toastManager.close(id),
  },
);
