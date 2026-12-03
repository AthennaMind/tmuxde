import { describe, expect, it, vi } from "vitest";
import { createCommandStore } from "./commandStore";

/** A row as the store reads it: its value, its group and its scroll call. */
function row(value: string) {
  return {
    dataset: { value },
    closest: () => null,
    scrollIntoView: vi.fn(),
    click: vi.fn(),
  };
}

function listOf(values: string[]) {
  const rows = values.map(row);
  const root = { querySelectorAll: () => rows } as unknown as HTMLElement;
  const store = createCommandStore();
  store.setRoot(root);
  return { store, rows };
}

describe("createCommandStore", () => {
  it("makes the first row active and scrolls to it", () => {
    const { store, rows } = listOf(["a", "b", "c"]);
    store.selectFirst();
    expect(store.active()).toBe("a");
    expect(rows[0]!.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
  });

  it("scrolls back to the first row when it is already active", () => {
    // A wheel scroll moves the list without moving the active row. A new
    // query that keeps the same first row must still bring it into view.
    const { store, rows } = listOf(["a", "b", "c"]);
    store.selectFirst();
    rows[0]!.scrollIntoView.mockClear();
    const listener = vi.fn();
    store.subscribe(listener);
    store.selectFirst();
    expect(store.active()).toBe("a");
    expect(rows[0]!.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(listener).not.toHaveBeenCalled();
  });

  it("moves, loops and runs the active row", () => {
    const { store, rows } = listOf(["a", "b", "c"]);
    store.selectFirst();
    store.move(-1, true);
    expect(store.active()).toBe("c");
    store.move(1, false);
    expect(store.active()).toBe("c");
    store.edge("first");
    store.run();
    expect(rows[0]!.click).toHaveBeenCalledTimes(1);
  });
});
