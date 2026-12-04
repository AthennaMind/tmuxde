import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FOCUS_COALESCE_MS, watchTerminalFocus, type FocusSource } from "./terminalFocus";

function source(visibility: DocumentVisibilityState = "visible") {
  const doc = Object.assign(new EventTarget(), { visibilityState: visibility });
  return { win: new EventTarget(), doc } satisfies FocusSource;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("watchTerminalFocus", () => {
  it("claims once when focus and visibility arrive together", () => {
    const claim = vi.fn();
    const s = source();
    watchTerminalFocus(claim, s);

    s.doc.dispatchEvent(new Event("visibilitychange"));
    s.win.dispatchEvent(new Event("focus"));
    expect(claim).not.toHaveBeenCalled();

    vi.advanceTimersByTime(FOCUS_COALESCE_MS);
    expect(claim).toHaveBeenCalledTimes(1);

    s.win.dispatchEvent(new Event("focus"));
    vi.advanceTimersByTime(FOCUS_COALESCE_MS);
    expect(claim).toHaveBeenCalledTimes(2);
  });

  it("never claims while the page is hidden", () => {
    const claim = vi.fn();
    const s = source("hidden");
    watchTerminalFocus(claim, s);

    s.doc.dispatchEvent(new Event("visibilitychange"));
    s.win.dispatchEvent(new Event("focus"));
    vi.advanceTimersByTime(FOCUS_COALESCE_MS);
    expect(claim).not.toHaveBeenCalled();
  });

  it("drops a claim when the page hides before it runs", () => {
    const claim = vi.fn();
    const s = source();
    watchTerminalFocus(claim, s);

    s.win.dispatchEvent(new Event("focus"));
    s.doc.visibilityState = "hidden";
    vi.advanceTimersByTime(FOCUS_COALESCE_MS);
    expect(claim).not.toHaveBeenCalled();
  });

  it("stops listening and cancels a pending claim on cleanup", () => {
    const claim = vi.fn();
    const s = source();
    const stop = watchTerminalFocus(claim, s);

    s.win.dispatchEvent(new Event("focus"));
    stop();
    vi.advanceTimersByTime(FOCUS_COALESCE_MS);
    s.win.dispatchEvent(new Event("focus"));
    vi.advanceTimersByTime(FOCUS_COALESCE_MS);
    expect(claim).not.toHaveBeenCalled();
  });
});
