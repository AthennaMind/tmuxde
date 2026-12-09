import { afterEach, describe, expect, it, vi } from "vitest";
import { scrollWithin } from "./scrollWithin";

interface FakeBox {
  overflowY: string;
  top: number;
  scrollTop: number;
  clientHeight: number;
  parentElement: FakeBox | null;
  scrollTo: ReturnType<typeof vi.fn>;
  getBoundingClientRect: () => { top: number };
}

function box(overflowY: string, top: number, parent: FakeBox | null): FakeBox {
  return {
    overflowY,
    top,
    scrollTop: 0,
    clientHeight: 400,
    parentElement: parent,
    scrollTo: vi.fn(),
    getBoundingClientRect: () => ({ top }),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("scrollWithin", () => {
  it("scrolls the nearest scrolling box and leaves a clipping host alone", () => {
    vi.stubGlobal("getComputedStyle", (element: FakeBox) => ({ overflowY: element.overflowY }));
    const host = box("hidden", 0, null);
    const column = box("auto", 100, host);
    column.scrollTop = 50;
    const section = box("visible", 0, column);
    const target = {
      parentElement: section,
      offsetHeight: 40,
      getBoundingClientRect: () => ({ top: 700 }),
    } as unknown as HTMLElement;

    scrollWithin(target, "start");
    expect(column.scrollTo).toHaveBeenCalledWith({ top: 650, behavior: "auto" });
    scrollWithin(target, "center", "smooth");
    expect(column.scrollTo).toHaveBeenLastCalledWith({ top: 470, behavior: "smooth" });
    expect(host.scrollTo).not.toHaveBeenCalled();
  });

  it("keeps the target's scroll margin at the top, as scrollIntoView does", () => {
    vi.stubGlobal("getComputedStyle", (element: { overflowY?: string; margin?: string }) => ({
      overflowY: element.overflowY,
      scrollMarginTop: element.margin,
    }));
    const page = box("auto", 0, null);
    const target = {
      parentElement: page,
      margin: "24px",
      offsetHeight: 40,
      getBoundingClientRect: () => ({ top: 500 }),
    } as unknown as HTMLElement;

    scrollWithin(target, "start");
    expect(page.scrollTo).toHaveBeenCalledWith({ top: 476, behavior: "auto" });
    // Centered, the margin plays no part.
    scrollWithin(target, "center");
    expect(page.scrollTo).toHaveBeenLastCalledWith({ top: 320, behavior: "auto" });
  });
});
