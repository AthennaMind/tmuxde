/**
 * Which font rows draw their sample in their own face.
 *
 * Drawing a row in its face makes the browser load that face. A list of
 * every bundled family would load them all, so a row draws in its face
 * only once it has been in view, plus a few rows ahead. Before the list
 * reports what shows, the first rows and the chosen one draw. A row that
 * was seen keeps its face, since the file is loaded by then.
 */

/** Rows that draw before the list reports what shows. About one screen of the picker. */
export const SAMPLE_WINDOW = 8;

/** Rows carry their key in this attribute, for the watcher. */
export const SAMPLE_KEY_ATTRIBUTE = "data-sample-key";

/** Rows ahead of the visible ones that load too, so a slow scroll finds faces ready. */
const LOOKAHEAD = "96px 0px";

export interface SampleEntry {
  key: string;
  visible: boolean;
}

/** The first rows and the chosen one. */
export function initialSamples(
  keys: readonly string[],
  chosen: string | null,
  size = SAMPLE_WINDOW,
): ReadonlySet<string> {
  const rows = new Set(keys.slice(0, size));
  if (chosen !== null && keys.includes(chosen)) rows.add(chosen);
  return rows;
}

/** `seen` with the rows that came into view. The same set when none is new, so React skips a render. */
export function withVisible(
  seen: ReadonlySet<string>,
  entries: readonly SampleEntry[],
): ReadonlySet<string> {
  let next: Set<string> | null = null;
  for (const entry of entries) {
    if (!entry.visible || seen.has(entry.key) || next?.has(entry.key)) continue;
    next ??= new Set(seen);
    next.add(entry.key);
  }
  return next ?? seen;
}

type ObserverLike = Pick<IntersectionObserver, "observe" | "unobserve" | "disconnect">;

export type MakeObserver = (
  callback: IntersectionObserverCallback,
  options: IntersectionObserverInit,
) => ObserverLike | null;

const browserObserver: MakeObserver = (callback, options) =>
  typeof IntersectionObserver === "function" ? new IntersectionObserver(callback, options) : null;

export interface RowWatcher {
  /** Ref callback for a row element that carries `data-sample-key`. */
  ref: (element: HTMLElement | null) => (() => void) | undefined;
  disconnect: () => void;
}

/**
 * Watches rows and reports which came into view. Rows that scroll in a
 * listbox are watched against it, others against the page. Without
 * IntersectionObserver nothing is reported, and only the first rows draw.
 */
export function createRowWatcher(
  report: (entries: SampleEntry[]) => void,
  make: MakeObserver = browserObserver,
): RowWatcher {
  let observer: ObserverLike | null = null;
  let root: Element | null | undefined;
  const callback: IntersectionObserverCallback = (entries) => {
    const read = entries.flatMap((entry) => {
      const key = entry.target.getAttribute(SAMPLE_KEY_ATTRIBUTE);
      return key ? [{ key, visible: entry.isIntersecting }] : [];
    });
    if (read.length > 0) report(read);
  };
  return {
    ref(element) {
      if (!element) return undefined;
      const scroller = element.closest('[role="listbox"]');
      if (!observer || scroller !== root) {
        observer?.disconnect();
        root = scroller;
        observer = make(callback, { root: scroller, rootMargin: LOOKAHEAD });
      }
      const current = observer;
      current?.observe(element);
      return () => current?.unobserve(element);
    },
    disconnect() {
      observer?.disconnect();
      observer = null;
      root = undefined;
    },
  };
}
