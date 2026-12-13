import { afterEach, describe, expect, it, vi } from "vitest";
import type { FaceEvents, FaceRegistry } from "./fontFaces";
import type { UploadedFont } from "./fontFiles";
import { indexedDbFontStorage, memoryFontStorage, type FontStorage } from "./fontStorage";
import { staticFont, woff2Head } from "./testFontBytes";
import { fakeIndexedDb } from "./testIndexedDb";
import {
  addUploadedFonts,
  isUploadedFamily,
  onUploadedFontsChange,
  removeUploadedFont,
  renameUploadedFont,
  startUploadedFonts,
  stopUploadedFonts,
  uploadedFamilies,
  useUploadedFontsStore,
  type UploadedFontsChange,
  type UploadedFontsDeps,
} from "./uploadedFonts";

function fakeFaces() {
  const live = new Map<string, { font: UploadedFont; events: FaceEvents }>();
  const registry: FaceRegistry = {
    add(font, _blob, events) {
      live.set(font.id, { font, events });
      return () => {
        live.delete(font.id);
      };
    },
  };
  return { registry, live };
}

function fakeChannel() {
  return {
    postMessage: vi.fn(),
    close: vi.fn(),
    onmessage: null as ((event: MessageEvent) => void) | null,
  };
}

function setup(overrides: Partial<UploadedFontsDeps> = {}) {
  const faces = fakeFaces();
  const channel = fakeChannel();
  const storage = overrides.storage ?? memoryFontStorage();
  let id = 0;
  let clock = 1000;
  const deps: Partial<UploadedFontsDeps> = {
    storage,
    faces: faces.registry,
    canRead: () => Promise.resolve(true),
    channel: channel as unknown as UploadedFontsDeps["channel"],
    now: () => (clock += 1),
    newId: () => `id${++id}`,
    ...overrides,
  };
  const changes: UploadedFontsChange[] = [];
  return {
    faces,
    channel,
    storage,
    changes,
    start: async () => {
      await startUploadedFonts(deps);
      onUploadedFontsChange((change) => changes.push(change));
    },
  };
}

function fontFile(name: string, bytes: Uint8Array = staticFont()): File {
  return new File([bytes as Uint8Array<ArrayBuffer>], name);
}

function stored(id: string, family: string, addedAt = 1): UploadedFont {
  return {
    id,
    family,
    weight: { min: 400, max: 400 },
    style: "normal",
    format: "ttf",
    size: 4,
    addedAt,
    fileName: `${family}.ttf`,
  };
}

function state() {
  return useUploadedFontsStore.getState();
}

afterEach(() => {
  stopUploadedFonts();
});

describe("start", () => {
  it("registers stored fonts and lists them by family", async () => {
    const storage = memoryFontStorage();
    await storage.add(stored("b", "Zeta", 1), new Blob([new Uint8Array(4)]), 20);
    await storage.add(stored("a", "alpha", 2), new Blob([new Uint8Array(4)]), 20);
    const test = setup({ storage });
    await test.start();
    expect(state().status).toBe("ready");
    expect(state().fonts.map((font) => font.family)).toEqual(["alpha", "Zeta"]);
    expect([...test.faces.live.keys()].sort()).toEqual(["a", "b"]);
    expect(isUploadedFamily("ZETA")).toBe(true);
    expect(isUploadedFamily("Gamma")).toBe(false);
  });

  it("starts once", async () => {
    const test = setup();
    const first = startUploadedFonts({ storage: test.storage, faces: null, channel: null });
    expect(startUploadedFonts()).toBe(first);
    await first;
  });

  it("marks storage that does not open as unavailable, and adds nothing", async () => {
    const broken: FontStorage = {
      ...memoryFontStorage(),
      list: () => Promise.reject(new Error("blocked")),
    };
    const test = setup({ storage: broken });
    await test.start();
    expect(state().status).toBe("unavailable");
    const [outcome] = await addUploadedFonts([fontFile("A.ttf")]);
    expect(outcome).toMatchObject({ ok: false, reason: expect.stringMatching(/does not let/) });
  });
});

describe("add", () => {
  it("checks, stores and registers a file, then tells listeners and other tabs", async () => {
    const test = setup();
    await test.start();
    const [outcome] = await addUploadedFonts([
      fontFile("Mono-BoldItalic.ttf", staticFont(700, true)),
    ]);
    expect(outcome).toMatchObject({ ok: true, fileName: "Mono-BoldItalic.ttf" });
    const font = state().fonts[0]!;
    expect(font).toMatchObject({
      id: "id1",
      family: "Mono",
      weight: { min: 700, max: 700 },
      style: "italic",
      format: "ttf",
      fileName: "Mono-BoldItalic.ttf",
    });
    expect((await test.storage.list()).map((entry) => entry.font)).toEqual([font]);
    expect(test.faces.live.get("id1")?.font).toEqual(font);
    expect(test.changes).toEqual([{ kind: "list", families: ["Mono"] }]);
    expect(test.channel.postMessage).toHaveBeenCalledWith("changed");
  });

  it("gives each file its own outcome", async () => {
    const test = setup();
    await test.start();
    const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], "Big.ttf");
    const outcomes = await addUploadedFonts([
      fontFile("photo.ttf", new Uint8Array([0x89, 0x50, 0x4e, 0x47])),
      big,
      fontFile("Good.ttf"),
      fontFile("old.woff", new Uint8Array([0x77, 0x4f, 0x46, 0x46, 0, 0])),
    ]);
    expect(outcomes.map((outcome) => (outcome.ok ? "ok" : outcome.reason))).toEqual([
      "Not a font file. Use WOFF2, TTF or OTF.",
      "The file is larger than 10 MB.",
      "ok",
      "WOFF 1 files are not supported. Use WOFF2, TTF or OTF.",
    ]);
    expect(state().fonts).toHaveLength(1);
  });

  it("refuses a file the browser cannot decode", async () => {
    const test = setup({ canRead: () => Promise.resolve(false) });
    await test.start();
    const [outcome] = await addUploadedFonts([fontFile("Broken.ttf")]);
    expect(outcome).toMatchObject({ ok: false, reason: expect.stringMatching(/cannot read/) });
    expect(await test.storage.list()).toEqual([]);
  });

  it("keeps at most 20 fonts", async () => {
    const test = setup();
    await test.start();
    const files = Array.from({ length: 21 }, (_, index) => fontFile(`F${index}.ttf`));
    const outcomes = await addUploadedFonts(files);
    expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(20);
    expect(outcomes[20]).toMatchObject({
      ok: false,
      reason: "This device keeps at most 20 fonts. Remove one first.",
    });
    expect(await test.storage.list()).toHaveLength(20);
  });

  it("names a second copy apart, and groups faces of one family", async () => {
    const test = setup();
    await test.start();
    await addUploadedFonts([
      fontFile("Fam-Regular.ttf", staticFont(400)),
      fontFile("Fam-Bold.ttf", staticFont(700)),
      fontFile("Fam-Regular.ttf", staticFont(400)),
      fontFile("Fira Code.ttf"),
    ]);
    expect(state().fonts.map((font) => `${font.family} ${font.weight.min}`)).toEqual([
      "Fam 400",
      "Fam 700",
      "Fam 2 400",
      "Fira Code 2 400",
    ]);
    expect(uploadedFamilies(state().fonts)).toEqual(["Fam", "Fam 2", "Fira Code 2"]);
  });

  it("reads a variable WOFF2 as a weight range, through IndexedDB", async () => {
    const db = fakeIndexedDb();
    const test = setup({ storage: indexedDbFontStorage(db.factory) });
    await test.start();
    await addUploadedFonts([fontFile("Flex[wght].woff2", woff2Head([0, 10, 47]))]);
    expect(state().fonts[0]).toMatchObject({
      family: "Flex",
      format: "woff2",
      weight: { min: 100, max: 900 },
    });
    expect(db.rows("tmuxde-fonts", "fonts").size).toBe(1);
  });
});

describe("rename and remove", () => {
  async function withFonts() {
    const test = setup();
    await test.start();
    await addUploadedFonts([fontFile("One.ttf"), fontFile("Two.ttf")]);
    test.changes.length = 0;
    test.channel.postMessage.mockClear();
    return test;
  }

  it("renames and registers the face again", async () => {
    const test = await withFonts();
    const result = await renameUploadedFont("id1", "  Uno  ");
    expect(result).toEqual({ ok: true, value: "Uno" });
    expect(state().fonts.map((font) => font.family)).toEqual(["Two", "Uno"]);
    expect(test.faces.live.get("id1")?.font.family).toBe("Uno");
    expect((await test.storage.list()).find((entry) => entry.font.id === "id1")?.font.family).toBe(
      "Uno",
    );
    expect(test.changes).toEqual([{ kind: "list", families: ["One", "Uno"] }]);
    expect(test.channel.postMessage).toHaveBeenCalledWith("changed");
  });

  it("refuses names that break the rule or collide", async () => {
    await withFonts();
    expect(await renameUploadedFont("id1", "Two")).toMatchObject({ ok: false });
    expect(await renameUploadedFont("id1", "JetBrains Mono")).toMatchObject({
      ok: false,
      reason: "JetBrains Mono is a bundled font. Pick another name.",
    });
    expect(await renameUploadedFont("id1", "a;b")).toMatchObject({ ok: false });
    expect(await renameUploadedFont("nope", "Fine")).toEqual({
      ok: false,
      reason: "This font is gone.",
    });
    expect(state().fonts.map((font) => font.family)).toEqual(["One", "Two"]);
  });

  it("removes a font, its file and its face", async () => {
    const test = await withFonts();
    expect(await removeUploadedFont("id2")).toBe(true);
    expect(state().fonts.map((font) => font.id)).toEqual(["id1"]);
    expect(test.faces.live.has("id2")).toBe(false);
    expect((await test.storage.list()).map((entry) => entry.font.id)).toEqual(["id1"]);
    expect(test.changes).toEqual([{ kind: "list", families: ["Two"] }]);
  });
});

describe("events", () => {
  it("tells listeners when a face loaded, and marks one that failed", async () => {
    const test = setup();
    await test.start();
    await addUploadedFonts([fontFile("Face.ttf")]);
    test.changes.length = 0;
    test.faces.live.get("id1")!.events.loaded();
    expect(test.changes).toEqual([{ kind: "loaded", families: ["Face"] }]);
    test.faces.live.get("id1")!.events.failed();
    expect(state().failed).toEqual(["id1"]);
    await removeUploadedFont("id1");
    expect(state().failed).toEqual([]);
  });

  it("stops telling a listener once it stops", async () => {
    const test = setup();
    await test.start();
    const heard = vi.fn();
    const stop = onUploadedFontsChange(heard);
    stop();
    await addUploadedFonts([fontFile("Quiet.ttf")]);
    expect(heard).not.toHaveBeenCalled();
  });

  it("follows changes another tab made", async () => {
    const test = setup();
    await test.start();
    await test.storage.add(stored("other", "From Tab"), new Blob([new Uint8Array(4)]), 20);
    const revision = state().revision;
    test.channel.onmessage?.(new MessageEvent("message", { data: "changed" }));
    await vi.waitFor(() => expect(state().fonts.map((font) => font.family)).toEqual(["From Tab"]));
    expect(state().revision).toBe(revision + 1);
    expect(test.faces.live.has("other")).toBe(true);
    expect(test.changes).toEqual([{ kind: "list", families: ["From Tab"] }]);

    await test.storage.remove("other");
    test.channel.onmessage?.(new MessageEvent("message", { data: "changed" }));
    await vi.waitFor(() => expect(state().fonts).toEqual([]));
    expect(test.faces.live.size).toBe(0);
  });
});
