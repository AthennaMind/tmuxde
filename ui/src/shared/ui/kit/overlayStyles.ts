// The one overlay recipe. Dialogs, sheets, menus, selects, popovers and
// toasts take their fill, edge, radius and shadow from here, so they read as
// one product with the sidebar and the tab strip.

/** Dim layer behind dialogs and sheets. */
export const scrim =
  "fixed inset-0 z-(--z-modal) bg-black/60 transition-opacity duration-150 ease-out " +
  "data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none";

/** Fill, edge, radius and shadow of every floating panel. */
export const panel = "rounded-xl border border-line bg-surface-panel text-text shadow-float";

/** Positioned wrapper of an anchored popup. It carries the stacking step. */
export const positioner = "z-(--z-modal) outline-none data-anchor-hidden:invisible";

/** Fade and slight scale for a popup anchored to a trigger or the pointer. */
export const popupMotion =
  "origin-(--transform-origin) transition-[opacity,scale] duration-150 ease-out " +
  "data-starting-style:scale-95 data-starting-style:opacity-0 " +
  "data-ending-style:scale-95 data-ending-style:opacity-0 motion-reduce:transition-none";

/** Menu and select list panel. Chrome face, like the sidebar it opens from. */
export const listPanel =
  "max-h-(--available-height) overflow-y-auto overscroll-contain p-1 " +
  "font-chrome text-[13px] outline-none";

/**
 * One row of a menu or a select list. Text color and cursor come from the
 * row kind, see `listItemTone`, since classes do not merge.
 */
export const listItem =
  "relative flex min-h-8 items-center gap-2 rounded-lg px-2 outline-none select-none " +
  "data-highlighted:bg-surface-hover data-disabled:pointer-events-none " +
  "data-disabled:opacity-50 pointer-coarse:min-h-11";

export type ListItemTone = "default" | "danger";

/** Text color of a list row, at rest and highlighted. */
export const listItemTone: Record<ListItemTone, string> = {
  default: "text-text data-highlighted:text-text-strong",
  danger: "text-signal-failed",
};

/** Hairline between groups of a menu. */
export const listSeparator = "-mx-1 my-1 h-px bg-line";

export type MenuWidth = "sm" | "md" | "lg";

/** Minimum widths of a menu panel. */
export const menuWidth: Record<MenuWidth, string> = {
  sm: "min-w-40",
  md: "min-w-48",
  lg: "min-w-52",
};
