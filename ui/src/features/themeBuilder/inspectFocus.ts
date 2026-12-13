import { useThemeBuilderStore } from "./themeBuilderStore";

/**
 * Leave inspect mode from `from`, the element that had focus or was
 * clicked. A part stops taking focus, so focus goes to its scene. The
 * desktop inspector closes, so focus inside it goes to the header's
 * Inspect toggle. Focus anywhere else stays.
 */
export function leaveInspect(from: Element | null): void {
  useThemeBuilderStore.getState().setInspect(false);
  if (!from) return;
  const root = from.closest<HTMLElement>("[data-scene-root]");
  if (root) {
    if (root !== from) root.focus();
    return;
  }
  // The desktop inspector column and the header's Inspect toggle carry these marks.
  if (!from.closest("[data-builder-inspector]")) return;
  from
    .closest("[data-theme-builder]")
    ?.querySelector<HTMLElement>("[data-builder-inspect-toggle]")
    ?.focus();
}
