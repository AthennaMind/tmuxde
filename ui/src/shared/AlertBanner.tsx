import { X } from "lucide-react";
import { cx } from "@/shared/ui/kit";
import { useAlertStore } from "./alertStore";

// A `/15` wash is nearly the page background, so the text has to be the *solid*
// status color — its `-foreground` is the pairing for a solid fill, not a wash.
const typeStyles: Record<string, string> = {
  info: "bg-signal-stalled/15 text-signal-stalled",
  success: "bg-signal-done/15 text-signal-done",
  warning: "bg-signal-blocked/15 text-signal-blocked",
  error: "bg-signal-failed/15 text-signal-failed",
};

export function AlertBanner() {
  const alerts = useAlertStore((s) => s.alerts);
  const dismiss = useAlertStore((s) => s.dismiss);

  if (alerts.length === 0) return null;

  const latest = alerts[alerts.length - 1]!;
  const extraCount = alerts.length - 1;

  return (
    <div
      role="status"
      aria-live="polite"
      className={cx(
        "flex animate-enter items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium transition-all duration-200",
        // The banner grows on a touch device so its dismiss button can reach
        // the 44px floor. It was 16px — which is not a small target, it is a
        // target you miss, on the one control whose whole job is to get an
        // interruption off the screen.
        "pointer-coarse:min-h-11",
        typeStyles[latest.type],
      )}
    >
      <span className="truncate max-w-[200px] sm:max-w-[300px]" title={latest.message}>
        {latest.message}
      </span>
      {extraCount > 0 && (
        <span
          className="shrink-0 rounded-full bg-text/10 px-1.5 text-ui-xs"
          title={`${extraCount} more alert${extraCount === 1 ? "" : "s"}`}
        >
          +{extraCount}
        </span>
      )}
      <button
        className="flex shrink-0 items-center justify-center rounded-sm p-0.5 transition-colors hover:bg-text/10 pointer-coarse:h-11 pointer-coarse:w-11"
        onClick={() => dismiss(latest.id)}
        aria-label="Dismiss alert"
        title="Dismiss alert"
      >
        <X className="h-3 w-3" />
      </button>
    </div>
  );
}

/**
 * Desktop alerts, floating top center over the main area.
 *
 * They lived in the terminal bar, which is gone. Top center keeps them clear
 * of the search bar at the trailing edge. The opaque backing keeps the tinted
 * pill readable over terminal text. Its own component, so an alert does not
 * re-render the terminal tree around it.
 */
export function FloatingAlerts() {
  const visible = useAlertStore((s) => s.alerts.length > 0);
  if (!visible) return null;
  return (
    <div className="pointer-events-none absolute inset-x-0 top-2 z-[var(--z-banner)] flex justify-center px-4">
      <div className="pointer-events-auto rounded-md bg-surface-base shadow-md">
        <AlertBanner />
      </div>
    </div>
  );
}
