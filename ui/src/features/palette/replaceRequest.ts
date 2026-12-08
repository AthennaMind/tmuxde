/** Holds the request that is still wanted. */
export type ActiveRequest = { current: AbortController | null };

/**
 * Starts a request that replaces the one before it. The older request is
 * aborted at once, so its answer never shows. The machine cancels an older
 * search from the same connection when a newer one arrives, so the newest
 * query never waits for a stale scan.
 */
export function replaceRequest<T>(
  active: ActiveRequest,
  start: (signal: AbortSignal) => Promise<T>,
): { signal: AbortSignal; result: Promise<T> } {
  active.current?.abort();
  const controller = new AbortController();
  active.current = controller;
  return { signal: controller.signal, result: start(controller.signal) };
}
