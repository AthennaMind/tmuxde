import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MEDIA_BLOB_LIMIT,
  type SealedMedia,
  type WorkerContainer,
  dropSealedMedia,
  mediaRoute,
  renewDelay,
  renewSealedMedia,
  sealedMediaUrl,
  sealedWorkerReady,
  setWorkerContainerForTests,
  showSealedMedia,
} from "./sealedMedia";

const FILE: SealedMedia = {
  fileId: "ab".repeat(16),
  key: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
  size: 1234,
  type: "video/mp4",
  name: "clip one.mp4",
  sealedUrl: "https://hub.test/file?machine=alpha&id=abab&ticket=T1",
};

type Answer = (message: Record<string, unknown>) => unknown;

/** A controlling worker that answers on the message port, or stays silent. */
function fakeContainer(answer: Answer | null) {
  const posted: Record<string, unknown>[] = [];
  let listener: ((event: MessageEvent) => void) | null = null;
  const container: WorkerContainer = {
    controller: {
      postMessage(message: Record<string, unknown>, transfer?: Transferable[]) {
        posted.push(message);
        const port = (transfer as MessagePort[] | undefined)?.[0];
        if (!port) return;
        const reply = answer?.(message);
        if (reply !== undefined) port.postMessage(reply);
      },
    } as Pick<ServiceWorker, "postMessage">,
    addEventListener: (_type, handler) => {
      listener = handler;
    },
  };
  setWorkerContainerForTests(() => container);
  /** The worker asks the page for a key, as after a restart. */
  const askKey = (fileId: string) =>
    new Promise<unknown>((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = (event) => {
        channel.port1.close();
        resolve(event.data);
      };
      listener?.({
        data: { type: "sealed:key-request", fileId },
        ports: [channel.port2],
      } as unknown as MessageEvent);
    });
  return { posted, askKey };
}

const workerAnswers: Answer = (message) => {
  if (message.type === "sealed:ping") return { type: "sealed:pong", version: 1 };
  if (message.type === "sealed:put") return { type: "sealed:put", ok: true };
  return undefined;
};

afterEach(() => {
  setWorkerContainerForTests(null);
  vi.useRealTimers();
});

describe("media route", () => {
  it("streams through a ready worker at any size", () => {
    expect(mediaRoute(true, 10)).toBe("worker");
    expect(mediaRoute(true, MEDIA_BLOB_LIMIT * 4)).toBe("worker");
  });

  it("falls back to a blob up to the limit", () => {
    expect(mediaRoute(false, 0)).toBe("blob");
    expect(mediaRoute(false, MEDIA_BLOB_LIMIT)).toBe("blob");
    expect(mediaRoute(false, MEDIA_BLOB_LIMIT + 1)).toBe("too-large");
    expect(mediaRoute(true, 10, true)).toBe("blob");
    expect(mediaRoute(true, MEDIA_BLOB_LIMIT + 1, true)).toBe("too-large");
  });

  it("renews a minute ahead within bounds", () => {
    expect(renewDelay(1_000_000 + 15 * 60_000, 1_000_000)).toBe(10 * 60_000);
    expect(renewDelay(1_000_000 + 5 * 60_000, 1_000_000)).toBe(4 * 60_000);
    expect(renewDelay(1_000_000 + 30_000, 1_000_000)).toBe(5_000);
    expect(renewDelay(0, 1_000_000)).toBe(5_000);
  });
});

describe("service worker probe", () => {
  it("is out without a secure context or a controller", async () => {
    setWorkerContainerForTests(() => null);
    expect(await sealedWorkerReady()).toBe(false);
    setWorkerContainerForTests(() => ({ controller: null, addEventListener: () => {} }));
    expect(await sealedWorkerReady()).toBe(false);
    expect(await showSealedMedia(FILE)).toBeNull();
  });

  it("takes a worker that answers the sealed protocol", async () => {
    const { posted } = fakeContainer(workerAnswers);
    expect(await sealedWorkerReady()).toBe(true);
    expect(await sealedWorkerReady()).toBe(true);
    expect(posted.filter((m) => m.type === "sealed:ping")).toHaveLength(1);
  });

  it("refuses an old worker and a wrong version", async () => {
    vi.useFakeTimers();
    fakeContainer(null);
    const ready = sealedWorkerReady();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await ready).toBe(false);
    vi.useRealTimers();
    fakeContainer(() => ({ type: "sealed:pong", version: 2 }));
    expect(await sealedWorkerReady()).toBe(false);
  });
});

describe("sealed media registry", () => {
  it("hands the file to the worker and gives a virtual URL without the name", async () => {
    const { posted } = fakeContainer(workerAnswers);
    const url = await showSealedMedia(FILE);
    expect(url).toBe(`/_sealed/${FILE.fileId}/file.mp4`);
    expect(posted).toContainEqual({ type: "sealed:put", file: { ...FILE, name: "file.mp4" } });
    expect(JSON.stringify(posted)).not.toContain("clip");
  });

  it("keeps only a plain extension of the name", () => {
    const id = FILE.fileId;
    expect(sealedMediaUrl(id, "")).toBe(`/_sealed/${id}/file`);
    expect(sealedMediaUrl(id, "Secret Plan.PDF")).toBe(`/_sealed/${id}/file.pdf`);
    expect(sealedMediaUrl(id, "/home/dev/talk.final.webm")).toBe(`/_sealed/${id}/file.webm`);
    expect(sealedMediaUrl(id, "README")).toBe(`/_sealed/${id}/file`);
    expect(sealedMediaUrl(id, ".bashrc")).toBe(`/_sealed/${id}/file`);
    expect(sealedMediaUrl(id, "a.dir/notes")).toBe(`/_sealed/${id}/file`);
    expect(sealedMediaUrl(id, "x.ünï")).toBe(`/_sealed/${id}/file`);
    expect(sealedMediaUrl(id, "clip.toolongext")).toBe(`/_sealed/${id}/file`);
  });

  it("answers key requests until the viewer closes", async () => {
    const { askKey, posted } = fakeContainer(workerAnswers);
    await showSealedMedia(FILE);
    renewSealedMedia(FILE.fileId, "https://hub.test/file?machine=alpha&id=abab&ticket=T2");
    expect(posted.at(-1)).toEqual({
      type: "sealed:renew",
      fileId: FILE.fileId,
      sealedUrl: "https://hub.test/file?machine=alpha&id=abab&ticket=T2",
    });
    expect(await askKey(FILE.fileId)).toEqual({
      type: "sealed:key",
      file: {
        ...FILE,
        name: "file.mp4",
        sealedUrl: "https://hub.test/file?machine=alpha&id=abab&ticket=T2",
      },
    });
    expect(await askKey("cd".repeat(16))).toEqual({ type: "sealed:key", file: null });
    dropSealedMedia(FILE.fileId);
    expect(posted.at(-1)).toEqual({ type: "sealed:drop", fileId: FILE.fileId });
    expect(await askKey(FILE.fileId)).toEqual({ type: "sealed:key", file: null });
  });

  it("forgets a file the worker refused", async () => {
    const { askKey } = fakeContainer((message) =>
      message.type === "sealed:put" ? { type: "sealed:put", ok: false } : undefined,
    );
    expect(await showSealedMedia(FILE)).toBeNull();
    expect(await askKey(FILE.fileId)).toEqual({ type: "sealed:key", file: null });
  });
});
