import type { ReactNode } from "react";
import { CircleAlert, Info, TriangleAlert } from "lucide-react";
import { cx } from "./cx";
import type { IconType } from "./types";

export type CalloutTone = "neutral" | "info" | "warning" | "danger";

export interface CalloutProps {
  children: ReactNode;
  /** `warning` and `danger` draw on the signal tint with a signal icon. */
  tone?: CalloutTone;
  /** Replaces the tone's icon. */
  icon?: IconType;
  /** Layout only: margin or width. */
  className?: string;
}

const TONE: Record<CalloutTone, { box: string; icon: string; Icon: IconType }> = {
  neutral: { box: "border-line bg-surface-sunken", icon: "text-text-muted", Icon: Info },
  info: {
    box: "border-signal-stalled/40 bg-signal-stalled-surface",
    icon: "text-signal-stalled",
    Icon: Info,
  },
  warning: {
    box: "border-signal-blocked/40 bg-signal-blocked-surface",
    icon: "text-signal-blocked",
    Icon: TriangleAlert,
  },
  danger: {
    box: "border-signal-failed/40 bg-signal-failed-surface",
    icon: "text-signal-failed",
    Icon: CircleAlert,
  },
};

/**
 * A short note set apart from the text around it, such as a warning before
 * a choice that cannot be undone. Not a live region: it is there on render.
 */
export function Callout({ children, tone = "neutral", icon, className }: CalloutProps) {
  const style = TONE[tone];
  const Icon = icon ?? style.Icon;
  return (
    <div
      className={cx(
        "flex items-start gap-2 rounded-control border px-3 py-2.5 text-ui-md text-text",
        style.box,
        className,
      )}
    >
      <Icon aria-hidden className={cx("mt-0.5 size-4 shrink-0", style.icon)} />
      <div className="min-w-0 flex-1 text-pretty">{children}</div>
    </div>
  );
}
