import { useState, type ReactNode } from "react";
import { cx } from "./cx";
import { MiniScrollbar } from "./MiniScrollbar";

export interface ScrollAreaProps {
  children: ReactNode;
  /** Which axis gets an overlay bar. Defaults to vertical. */
  scrollbars?: "vertical" | "horizontal" | "both";
  /** Layout only: size and placement of the scrolling box. */
  className?: string;
}

/**
 * A scrolling box with a thin overlay bar in place of the native one.
 *
 * The bar shows whenever there is something to scroll, touch screens too.
 * A hover only bar is no bar on a phone, so panels that plainly scrolled
 * showed nothing at all. The bar reads the box's own scroll numbers, so it
 * cannot disagree with what the user sees.
 */
export function ScrollArea({ children, scrollbars = "vertical", className }: ScrollAreaProps) {
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  return (
    <div className={cx("relative overflow-hidden", className)}>
      <div
        ref={setViewport}
        className={cx(
          "size-full overscroll-contain scrollbar-none",
          scrollbars === "vertical" && "overflow-y-auto",
          scrollbars === "horizontal" && "overflow-x-auto",
          scrollbars === "both" && "overflow-auto",
        )}
      >
        <div>{children}</div>
      </div>
      {scrollbars !== "horizontal" && <MiniScrollbar target={viewport} />}
      {scrollbars !== "vertical" && <MiniScrollbar target={viewport} orientation="horizontal" />}
    </div>
  );
}
