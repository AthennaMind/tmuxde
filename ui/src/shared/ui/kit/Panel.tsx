import type { ReactNode } from "react";
import { cx } from "./cx";
import { panel } from "./overlayStyles";

export interface PanelProps {
  children: ReactNode;
  /** Names the panel as a region. */
  "aria-label"?: string;
  /** Layout only: position, width, stacking step and flex layout. */
  className?: string;
}

/**
 * A floating panel that is part of the page rather than a popup, such as
 * the transfer queue. Same fill, edge, radius and shadow as every overlay.
 */
export function Panel({ children, className, ...props }: PanelProps) {
  return (
    <section {...props} className={cx(panel, "overflow-hidden", className)}>
      {children}
    </section>
  );
}
