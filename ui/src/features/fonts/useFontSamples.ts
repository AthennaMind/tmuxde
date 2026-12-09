import { useEffect, useState } from "react";
import { createRowWatcher, initialSamples, withVisible } from "./fontSamples";

export interface FontSamples {
  /** True when the row may draw in its own face. */
  sampled: (key: string) => boolean;
  /** Ref callback for the row element. It must carry `data-sample-key`. */
  watch: (element: HTMLElement | null) => (() => void) | undefined;
}

/**
 * Rows that draw in their own face: those seen in view, the first few and
 * the chosen one. `keys` lists the rows in order.
 */
export function useFontSamples(keys: readonly string[], chosen: string | null): FontSamples {
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set());
  const [watcher] = useState(() =>
    createRowWatcher((entries) => setSeen((current) => withVisible(current, entries))),
  );
  useEffect(() => () => watcher.disconnect(), [watcher]);
  const initial = initialSamples(keys, chosen);
  return {
    sampled: (key) => seen.has(key) || initial.has(key),
    watch: watcher.ref,
  };
}
