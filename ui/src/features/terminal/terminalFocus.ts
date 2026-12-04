type Listenable = Pick<EventTarget, "addEventListener" | "removeEventListener">;

/** Where focus and visibility come from. Tests pass plain event targets. */
export type FocusSource = {
  win: Listenable;
  doc: Listenable & { readonly visibilityState: DocumentVisibilityState };
};

/** Window focus and tab visibility often fire together. One call covers both. */
export const FOCUS_COALESCE_MS = 50;

/**
 * Calls `claim` when the page comes to the front: its window gains focus or
 * its tab becomes visible. Both events of one switch lead to one call. A
 * hidden page never claims, so a background tab cannot take the tmux window
 * size from the one the user looks at. Returns the cleanup.
 */
export function watchTerminalFocus(
  claim: () => void,
  source: FocusSource = { win: window, doc: document },
): () => void {
  const { win, doc } = source;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const onFront = () => {
    if (doc.visibilityState !== "visible" || timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      if (doc.visibilityState === "visible") claim();
    }, FOCUS_COALESCE_MS);
  };
  win.addEventListener("focus", onFront);
  doc.addEventListener("visibilitychange", onFront);
  return () => {
    win.removeEventListener("focus", onFront);
    doc.removeEventListener("visibilitychange", onFront);
    if (timer !== null) clearTimeout(timer);
  };
}
