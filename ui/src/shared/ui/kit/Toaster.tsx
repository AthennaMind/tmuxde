import { Toast as BaseToast } from "@base-ui/react/toast";
import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from "lucide-react";
import { cx } from "./cx";
import { panel } from "./overlayStyles";
import { toastManager, type ToastType } from "./toast";
import type { IconType } from "./types";

const ICON: Record<ToastType, { icon: IconType; tone: string }> = {
  success: { icon: CircleCheck, tone: "text-signal-done" },
  error: { icon: CircleAlert, tone: "text-signal-failed" },
  warning: { icon: TriangleAlert, tone: "text-signal-blocked" },
  info: { icon: Info, tone: "text-signal-stalled" },
};

function iconFor(type: string | undefined) {
  return ICON[(type ?? "info") as ToastType] ?? ICON.info;
}

/**
 * Renders the toast queue. Mount it once, at the root. Toasts sit top
 * center, under the account header on a phone and under the window title
 * bar on a desktop, three at most, and a swipe up or right dismisses one.
 */
export function Toaster() {
  return (
    <BaseToast.Provider toastManager={toastManager} limit={3} timeout={4000}>
      <BaseToast.Portal>
        <BaseToast.Viewport
          className={cx(
            "fixed inset-x-0 z-(--z-toast) mx-auto flex w-[min(24rem,calc(100vw-2rem))] flex-col",
            "gap-2 outline-none",
            // Clear of the 3.5rem account header on a phone, where it holds sign out.
            "top-[calc(3.5rem+env(safe-area-inset-top)+0.5rem)]",
            "sm:top-[calc(var(--window-controls-height,0px)+1rem)]",
          )}
        >
          <ToastList />
        </BaseToast.Viewport>
      </BaseToast.Portal>
    </BaseToast.Provider>
  );
}

function ToastList() {
  const { toasts } = BaseToast.useToastManager();
  return toasts.map((item) => {
    const { icon: Icon, tone } = iconFor(item.type);
    return (
      <BaseToast.Root
        key={item.id}
        toast={item}
        swipeDirection={["up", "right"]}
        style={{
          transform:
            "translate(var(--toast-swipe-movement-x, 0px), var(--toast-swipe-movement-y, 0px))",
        }}
        className={cx(
          panel,
          "relative flex items-start gap-3 p-3 pe-10 select-none",
          "transition-[opacity,translate] duration-200 ease-out motion-reduce:transition-none",
          "data-starting-style:-translate-y-2 data-starting-style:opacity-0",
          "data-ending-style:opacity-0 data-limited:hidden data-swiping:transition-none",
        )}
      >
        <Icon aria-hidden className={cx("mt-0.5 size-4 shrink-0", tone)} />
        <div className="min-w-0 flex-1 space-y-0.5">
          <BaseToast.Title className="font-chrome text-sm leading-5 font-semibold text-pretty text-text-strong" />
          <BaseToast.Description className="text-sm leading-5 text-pretty text-text-muted" />
        </div>
        <BaseToast.Close
          aria-label="Close"
          className={cx(
            "absolute end-2 top-2 flex size-7 items-center justify-center rounded-lg",
            "text-text-muted hover:bg-surface-hover hover:text-text-strong",
          )}
        >
          <X className="size-4" aria-hidden />
        </BaseToast.Close>
      </BaseToast.Root>
    );
  });
}
