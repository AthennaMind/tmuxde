import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  REDUCE_MOTION_CACHE_KEY,
  REDUCE_MOTION_CLASS,
  getReduceMotion,
  resetReduceMotionForTests,
  setReduceMotion,
} from "./reduceMotion";
import { createTestDocument, createTestStorage, type TestDocument } from "./testDocument";

let doc: TestDocument;
let storage: Storage;

beforeEach(() => {
  doc = createTestDocument();
  storage = createTestStorage();
  vi.stubGlobal("document", doc);
  vi.stubGlobal("localStorage", storage);
});

afterEach(() => {
  resetReduceMotionForTests();
  vi.unstubAllGlobals();
});

describe("reduce motion", () => {
  it("starts from the cache, system when missing or unknown", () => {
    expect(getReduceMotion()).toBe("system");
    resetReduceMotionForTests();
    storage.setItem(REDUCE_MOTION_CACHE_KEY, "on");
    expect(getReduceMotion()).toBe("on");
    resetReduceMotionForTests();
    storage.setItem(REDUCE_MOTION_CACHE_KEY, "fast");
    expect(getReduceMotion()).toBe("system");
  });

  it("adds the root class only for on, and caches the choice", () => {
    setReduceMotion("on");
    expect(doc.classes.has(REDUCE_MOTION_CLASS)).toBe(true);
    expect(storage.getItem(REDUCE_MOTION_CACHE_KEY)).toBe("on");

    setReduceMotion("off");
    expect(doc.classes.has(REDUCE_MOTION_CLASS)).toBe(false);
    expect(storage.getItem(REDUCE_MOTION_CACHE_KEY)).toBe("off");
    expect(getReduceMotion()).toBe("off");

    setReduceMotion("system");
    expect(doc.classes.has(REDUCE_MOTION_CLASS)).toBe(false);
    expect(storage.getItem(REDUCE_MOTION_CACHE_KEY)).toBeNull();
  });

  it("still applies with blocked storage", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    });
    setReduceMotion("on");
    expect(doc.classes.has(REDUCE_MOTION_CLASS)).toBe(true);
    expect(getReduceMotion()).toBe("on");
  });
});
