// The one overlay recipe. Dialogs, sheets, menus, selects, popovers, toasts
// and the palette take their fill, edge, radius, shadow, type and spacing
// from here, so they read as one product with the sidebar and the tab strip.

/** Dim layer behind dialogs, sheets and the palette. Lighter on a light page. */
export const scrim =
  "fixed inset-0 z-(--z-modal) bg-black/40 dark:bg-black/60 transition-opacity duration-150 " +
  "ease-out data-starting-style:opacity-0 data-ending-style:opacity-0 " +
  "motion-reduce:transition-none";

/** The centered panel: scale and fade in, the same out. */
export const centeredPopup =
  "fixed top-1/2 left-1/2 z-(--z-modal) flex max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] " +
  "-translate-x-1/2 -translate-y-1/2 flex-col overflow-y-auto overscroll-contain " +
  "outline-none transition-[opacity,scale] duration-150 ease-out " +
  "data-starting-style:scale-[0.98] data-starting-style:opacity-0 " +
  "data-ending-style:scale-[0.98] data-ending-style:opacity-0 motion-reduce:transition-none";

/** Fill, edge, radius and shadow of every floating panel. */
export const panel = "rounded-panel border border-line bg-surface-panel text-text shadow-float";

/**
 * Inner padding of a dialog or sheet. The title bar and the footer bar
 * reach the panel edge with negative margins of the same size.
 */
export const panelBody = "gap-4 p-4";

/** Title bar at the top of a dialog or sheet: one sidebar header high. */
export const titleBar =
  "-mx-4 -mt-4 flex min-h-bar items-center gap-2 border-b border-line py-2.5 ps-4";

/** Action bar at the bottom: stacked on a phone, in a row from sm up. */
export const footerBar =
  "-mx-4 -mb-4 mt-auto flex flex-col-reverse gap-2 border-t border-line px-4 py-3 sm:flex-row";

/** Title of a dialog, sheet or toast. Chrome face, like the sidebar header. */
export const titleText = "font-chrome text-ui-md font-semibold break-words text-text-strong";

/** One or two sentences under a title. Sans, since it reads as prose. */
export const descriptionText = "text-ui-md text-pretty text-text-muted";

/** The close button in the corner, centred in the title bar. */
export const closeCorner = "absolute end-2 top-2 pointer-coarse:end-0 pointer-coarse:top-0";

/** Positioned wrapper of an anchored popup. It carries the stacking step. */
export const positioner = "z-(--z-modal) outline-none data-anchor-hidden:invisible";

/**
 * Clear layer under an open menu or select, on the same stacking step. A
 * press outside the list lands here and only closes it, even over a panel
 * or a pinned control that has a z-index of its own. It lets presses
 * through while the list fades out.
 */
export const listBackdrop = "fixed inset-0 z-(--z-modal) data-ending-style:pointer-events-none";

/** Fade and slight scale for a popup anchored to a trigger or the pointer. */
export const popupMotion =
  "origin-(--transform-origin) transition-[opacity,scale] duration-150 ease-out " +
  "data-starting-style:scale-95 data-starting-style:opacity-0 " +
  "data-ending-style:scale-95 data-ending-style:opacity-0 motion-reduce:transition-none";

/** Menu and select list panel. Chrome face, like the sidebar it opens from. */
export const listPanel =
  "max-h-(--available-height) overflow-y-auto overscroll-contain p-1 " +
  "font-chrome text-ui-md outline-none";

/**
 * One row of a menu or a select list, one sidebar row high. Text color and
 * cursor come from the row kind, see `listItemTone`, since classes do not
 * merge.
 */
export const listItem =
  "relative flex min-h-row items-center gap-2 rounded-control px-2 outline-none select-none " +
  "data-highlighted:bg-surface-hover data-disabled:pointer-events-none " +
  "data-disabled:opacity-50 pointer-coarse:min-h-touch";

export type ListItemTone = "default" | "danger";

/** Text color of a list row, at rest and highlighted. */
export const listItemTone: Record<ListItemTone, string> = {
  default: "text-text data-highlighted:text-text-strong",
  danger: "text-signal-failed",
};

/** Title over a group of rows. */
export const listLabel = "px-2 pt-2 pb-1 font-chrome text-ui-xs font-medium text-text-muted";

/** Key hint at the end of a row. */
export const listShortcut = "ms-auto shrink-0 ps-4 font-chrome text-ui-sm text-text-muted";

/** Hairline between groups of a menu. */
export const listSeparator = "-mx-1 my-1 h-px bg-line";

export type MenuWidth = "sm" | "md" | "lg";

/** Minimum widths of a menu panel. */
export const menuWidth: Record<MenuWidth, string> = {
  sm: "min-w-40",
  md: "min-w-48",
  lg: "min-w-56",
};
