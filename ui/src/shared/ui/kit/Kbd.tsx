import type { ReactNode } from "react";
import { cx } from "./cx";

export interface KbdProps {
  children: ReactNode;
  "aria-hidden"?: boolean;
  /** Layout only: margin or flex placement. */
  className?: string;
}

/** A key or a key combination, as a small keycap. */
export function Kbd({ children, className, ...props }: KbdProps) {
  return (
    <kbd
      {...props}
      className={cx(
        "inline-flex h-5 min-w-5 items-center justify-center rounded border border-line",
        "bg-surface-sunken px-1 font-chrome text-ui-xs leading-none text-text-muted",
        className,
      )}
    >
      {children}
    </kbd>
  );
}
