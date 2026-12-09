import { describe, expect, it } from "vitest";
import type { UploadedFont } from "./fontFiles";
import {
  indexedDbFontStorage,
  memoryFontStorage,
  readStoredFont,
  type FontStorage,
} from "./fontStorage";
import { fakeIndexedDb } from "./testIndexedDb";

function font(id: string, overrides: Partial<UploadedFont> = {}): UploadedFont {
  return {
    id,
    family: `Font ${id}`,
    weight: { min: 400, max: 400 },
    style: "normal",
    format: "ttf",
    size: 4,
    addedAt: Number(id.replace(/\D/g, "")) || 1,
    fileName: `${id}.ttf`,
    ...overrides,
  };
}

function blob(size = 4): Blob {
  return new Blob([new Uint8Array(size)]);
}

/** The same behavior from both backends. */
function contract(name: string, make: () => FontStorage) {
  describe(name, () => {
    it("adds, lists oldest first, updates and removes", async () => {
      const storage = make();
      expect(await storage.list()).toEqual([]);
      expect(await storage.add(font("f2"), blob(), 20)).toBe(true);
      expect(await storage.add(font("f1"), blob(), 20)).toBe(true);
      const listed = await storage.list();
      expect(listed.map((entry) => entry.font.id)).toEqual(["f1", "f2"]);
      expect(listed[0]!.blob.size).toBe(4);

      expect(await storage.update({ ...font("f1"), family: "Renamed" })).toBe(true);
      expect((await storage.list())[0]!.font.family).toBe("Renamed");
      expect(await storage.update(font("gone"))).toBe(false);

      await storage.remove("f1");
      expect((await storage.list()).map((entry) => entry.font.id)).toEqual(["f2"]);
    });

    it("stops at the limit", async () => {
      const storage = make();
      expect(await storage.add(font("f1"), blob(), 2)).toBe(true);
      expect(await storage.add(font("f2"), blob(), 2)).toBe(true);
      expect(await storage.add(font("f3"), blob(), 2)).toBe(false);
      expect(await storage.list()).toHaveLength(2);
    });
  });
}

contract("memory font storage", memoryFontStorage);
contract("IndexedDB font storage", () => indexedDbFontStorage(fakeIndexedDb().factory));

describe("IndexedDB font storage", () => {
  it("keeps fonts for the next page load", async () => {
    const db = fakeIndexedDb();
    await indexedDbFontStorage(db.factory).add(font("f1"), blob(), 20);
    const again = await indexedDbFontStorage(db.factory).list();
    expect(again.map((entry) => entry.font)).toEqual([font("f1")]);
    expect(again[0]!.blob).toBeInstanceOf(Blob);
  });

  it("keeps facts and file apart, under one id", async () => {
    const db = fakeIndexedDb();
    await indexedDbFontStorage(db.factory).add(font("f1"), blob(), 20);
    expect(db.rows("tmuxde-fonts", "fonts").get("f1")).toEqual(font("f1"));
    expect(db.rows("tmuxde-fonts", "files").get("f1")).toEqual({
      id: "f1",
      blob: expect.any(Blob),
    });
  });

  it("leaves out records that do not check", async () => {
    const db = fakeIndexedDb();
    const storage = indexedDbFontStorage(db.factory);
    await storage.add(font("f1"), blob(), 20);
    await storage.add(font("f2"), blob(), 20);
    await storage.add(font("f3"), blob(), 20);
    await storage.add(font("f4"), blob(), 20);
    const fonts = db.rows("tmuxde-fonts", "fonts");
    const files = db.rows("tmuxde-fonts", "files");
    // A name CSS could misread, a file of another size, a missing file.
    fonts.set("f1", { ...font("f1"), family: 'x"; src: url(evil)' });
    files.set("f2", { id: "f2", blob: blob(9) });
    files.delete("f3");
    expect((await storage.list()).map((entry) => entry.font.id)).toEqual(["f4"]);
  });

  it("rejects every call when storage is blocked", async () => {
    const db = fakeIndexedDb();
    db.failOpens();
    const storage = indexedDbFontStorage(db.factory);
    await expect(storage.list()).rejects.toThrow();
    await expect(indexedDbFontStorage(undefined).list()).rejects.toThrow(/not available/);
  });
});

describe("stored records", () => {
  it("checks every field", () => {
    const file = { id: "a", blob: blob() };
    expect(readStoredFont(font("a"), file)?.font).toEqual(font("a"));
    expect(readStoredFont({ ...font("a"), weight: { min: 900, max: 100 } }, file)).toBeNull();
    expect(readStoredFont({ ...font("a"), format: "woff" }, file)).toBeNull();
    expect(readStoredFont({ ...font("a"), size: 11 * 1024 * 1024 }, file)).toBeNull();
    expect(readStoredFont({ ...font("a"), family: "monospace" }, file)).toBeNull();
    expect(readStoredFont(font("a"), { id: "a", blob: "text" })).toBeNull();
    expect(readStoredFont(null, file)).toBeNull();
  });
});
