import { describe, expect, it, vi } from "vitest";
import {
  SAMPLE_WINDOW,
  createRowWatcher,
  initialSamples,
  withVisible,
  type MakeObserver,
} from "./fontSamples";

const keys = Array.from({ length: 30 }, (_, index) => `row${index}`);

describe("rows that draw in their face", () => {
  it("starts with a small window and the chosen row", () => {
    const first = initialSamples(keys, null);
    expect([...first]).toEqual(keys.slice(0, SAMPLE_WINDOW));
    expect(initialSamples(keys, "row25").has("row25")).toBe(true);
    expect(initialSamples(keys, "row25").size).toBe(SAMPLE_WINDOW + 1);
    expect(initialSamples(keys, "missing").size).toBe(SAMPLE_WINDOW);
    expect(initialSamples([], "row1").size).toBe(0);
  });

  it("adds rows that came into view and keeps them", () => {
    const seen = new Set(["row1"]);
    const next = withVisible(seen, [
      { key: "row20", visible: true },
      { key: "row21", visible: false },
      { key: "row1", visible: false },
    ]);
    expect([...next]).toEqual(["row1", "row20"]);
    // A row that leaves the view keeps its face, since its file is loaded.
    expect(withVisible(next, [{ key: "row20", visible: false }])).toBe(next);
  });

  it("returns the same set when nothing new showed", () => {
    const seen = new Set(["row1"]);
    expect(withVisible(seen, [{ key: "row1", visible: true }])).toBe(seen);
    expect(withVisible(seen, [])).toBe(seen);
  });
});

/** An element with a sample key and a listbox or nothing around it. */
function row(key: string, root: Element | null): HTMLElement {
  return {
    getAttribute: (name: string) => (name === "data-sample-key" ? key : null),
    closest: (selector: string) => (selector === '[role="listbox"]' ? root : null),
  } as unknown as HTMLElement;
}

function fakeObservers() {
  const made: {
    callback: IntersectionObserverCallback;
    options: IntersectionObserverInit;
    observed: Set<Element>;
    disconnect: ReturnType<typeof vi.fn>;
  }[] = [];
  const make: MakeObserver = (callback, options) => {
    const observed = new Set<Element>();
    const disconnect = vi.fn();
    made.push({ callback, options, observed, disconnect });
    return {
      observe: (element) => observed.add(element),
      unobserve: (element) => observed.delete(element),
      disconnect,
    };
  };
  return { made, make };
}

describe("row watcher", () => {
  it("watches rows against their listbox and reports those in view", () => {
    const listbox = {} as Element;
    const { made, make } = fakeObservers();
    const report = vi.fn();
    const watcher = createRowWatcher(report, make);
    const a = row("a", listbox);
    const b = row("b", listbox);
    watcher.ref(a);
    const stopB = watcher.ref(b);
    expect(made).toHaveLength(1);
    expect(made[0]!.options.root).toBe(listbox);
    expect(made[0]!.options.rootMargin).toBe("96px 0px");
    expect([...made[0]!.observed]).toEqual([a, b]);

    made[0]!.callback(
      [
        { target: a, isIntersecting: true },
        { target: b, isIntersecting: false },
      ] as unknown as IntersectionObserverEntry[],
      {} as IntersectionObserver,
    );
    expect(report).toHaveBeenCalledWith([
      { key: "a", visible: true },
      { key: "b", visible: false },
    ]);
    stopB?.();
    expect([...made[0]!.observed]).toEqual([a]);
  });

  it("starts a new observer when the list opens again", () => {
    const { made, make } = fakeObservers();
    const watcher = createRowWatcher(() => {}, make);
    watcher.ref(row("a", {} as Element));
    watcher.ref(row("a", {} as Element));
    expect(made).toHaveLength(2);
    expect(made[0]!.disconnect).toHaveBeenCalled();
    watcher.disconnect();
    expect(made[1]!.disconnect).toHaveBeenCalled();
    // A page without a listbox watches against the viewport.
    watcher.ref(row("b", null));
    expect(made[2]!.options.root).toBeNull();
  });

  it("does nothing without IntersectionObserver", () => {
    const report = vi.fn();
    const watcher = createRowWatcher(report, () => null);
    expect(() => watcher.ref(row("a", null))?.()).not.toThrow();
    expect(watcher.ref(null)).toBeUndefined();
    expect(report).not.toHaveBeenCalled();
  });
});
