import { Loader2 } from "lucide-react";
import { cx } from "./cx";

export type SpinnerSize = "sm" | "md";

export interface SpinnerProps {
  size?: SpinnerSize;
  /** Announced as a status. Leave it out where the parent already says it is busy. */
  label?: string;
  /** Layout only: margin or flex placement. */
  className?: string;
}

const SIZE: Record<SpinnerSize, string> = {
  sm: "size-4",
  md: "size-5",
};

/** A turning ring in the current text color, for a control or a line that waits. */
export function Spinner({ size = "sm", label, className }: SpinnerProps) {
  return (
    <span
      role={label ? "status" : undefined}
      aria-hidden={label ? undefined : true}
      className={cx("inline-flex shrink-0", className)}
    >
      <Loader2 className={cx("animate-spin motion-reduce:animate-none", SIZE[size])} />
      {label && <span className="sr-only">{label}</span>}
    </span>
  );
}
