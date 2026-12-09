import type { ReactNode } from "react";
import { cx } from "./cx";

export type BadgeVariant = "soft" | "outline";
export type BadgeSize = "sm" | "md";
export type BadgeTone = "neutral" | "warning";

export interface BadgeProps {
  children: ReactNode;
  /** `soft` is a filled chip for a kind or a state. `outline` is a quieter mark. */
  variant?: BadgeVariant;
  /** `warning` draws in the blocked signal color, for a thing with problems. */
  tone?: BadgeTone;
  size?: BadgeSize;
  title?: string;
  /** Layout only: margin or flex placement. */
  className?: string;
}

const VARIANT: Record<BadgeVariant, Record<BadgeTone, string>> = {
  soft: {
    neutral: "border-transparent bg-surface-hover text-text",
    warning: "border-transparent bg-signal-blocked-surface text-signal-blocked",
  },
  outline: {
    neutral: "border-line-strong text-text-muted",
    warning: "border-signal-blocked text-signal-blocked",
  },
};

const SIZE: Record<BadgeSize, string> = {
  sm: "h-4 gap-1 px-1 text-ui-2xs",
  md: "h-5 gap-1 px-1.5 text-ui-xs",
};

/** A short word about a thing, such as its kind, size or state. */
export function Badge({
  children,
  variant = "soft",
  tone = "neutral",
  size = "md",
  title,
  className,
}: BadgeProps) {
  return (
    <span
      title={title}
      className={cx(
        "inline-flex shrink-0 items-center rounded border font-chrome font-medium whitespace-nowrap",
        VARIANT[variant][tone],
        SIZE[size],
        className,
      )}
    >
      {children}
    </span>
  );
}
