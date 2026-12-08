import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { type Bytes, concatBytes, fromHex, toBase64 } from "@/features/e2ee/bytes";
import { sealedFileSize, sealedRangeForPlain } from "@/features/e2ee/fileChunk";

// public/sw.js is a classic script outside the build. These tests run its
// source with a fake `self` and check its chunk math against fileChunk.ts
// and its decrypt against the shared vectors.

const ORIGIN = "https://hub.test";
const source = fs.readFileSync(
  fileURLToPath(new URL("../../../public/sw.js", import.meta.url)),
  "utf8",
);

interface FileVector {
  name: string;
  fileKey: string;
  fileId: string;
  size: number;
  chunks: { index: number; last: boolean; plaintext: string; sealed: string }[];
}

const vectors = JSON.parse(
  fs.readFileSync(
    fileURLToPath(new URL("../../protocol/fixtures/seal/file.json", import.meta.url)),
    "utf8",
  ),
) as FileVector[];
const twoChunks = vectors.find((v) => v.chunks.length === 2)!;
const sealedBytes = (v: FileVector) => concatBytes(...v.chunks.map((c) => fromHex(c.sealed)));
const plainBytes = (v: FileVector) => concatBytes(...v.chunks.map((c) => fromHex(c.plaintext)));

type Range = { start: number; end: number } | "unsatisfiable" | null;
type Span = ReturnType<typeof sealedRangeForPlain>;
type Listener = (event: unknown) => void;

interface Worker {
  parsePlainRange(header: string | null, size: number): Range;
  sealedSpan(size: number, start: number, end: number): Span;
  openChunk(
    key: CryptoKey,
    id: Uint8Array,
    size: number,
    index: number,
    sealed: Uint8Array,
  ): Promise<Uint8Array>;
  sealedFiles: Map<string, unknown>;
  listeners: Map<string, Listener>;
  preload: { enable: ReturnType<typeof vi.fn>; disable: ReturnType<typeof vi.fn> };
  fetch: ReturnType<typeof vi.fn>;
  clients: Map<string, { postMessage: (message: unknown, transfer: MessagePort[]) => void }>;
}

/** Runs sw.js with a fake worker scope. fetch serves `sealed` by range. */
function loadWorker(sealed: Bytes = sealedBytes(twoChunks), status?: number): Worker {
  const listeners = new Map<string, Listener>();
  const preload = { enable: vi.fn(async () => {}), disable: vi.fn(async () => {}) };
  const clients = new Map<string, { postMessage: (m: unknown, t: MessagePort[]) => void }>();
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    if (status) return new Response(null, { status });
    const range = /bytes=(\d+)-(\d+)/.exec(new Headers(init.headers).get("Range") ?? "");
    if (!range) return new Response(sealed, { status: 200 });
    const start = Number(range[1]);
    const end = Math.min(Number(range[2]), sealed.length - 1);
    return new Response(sealed.slice(start, end + 1), { status: 206 });
  });
  const self = {
    location: { origin: ORIGIN },
    registration: { navigationPreload: preload },
    clients: {
      get: async (id: string) => clients.get(id) ?? null,
      matchAll: async () => [...clients.values()],
    },
    addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
    skipWaiting: () => {},
  };
  const run = new Function(
    "self",
    "fetch",
    "caches",
    `${source}\nreturn { parsePlainRange, sealedSpan, openChunk, sealedFiles };`,
  ) as (self: unknown, fetch: unknown, caches: unknown) => Omit<Worker, "listeners">;
  const api = run(self, fetch, {});
  return { ...api, listeners, preload, fetch, clients };
}

/** A window of the app's own origin, as the worker sees a page. */
const PAGE = { type: "window", url: `${ORIGIN}/m/local` };

/**
 * Sends a message to the worker from a source and waits for its answer.
 * Null when the worker does not answer within a short wait.
 */
function message(worker: Worker, data: unknown, from: unknown = PAGE): Promise<unknown> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      resolve(null);
    }, 200);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(event.data);
    };
    const waits: Promise<unknown>[] = [];
    worker.listeners.get("message")!({
      data,
      source: from,
      ports: [channel.port2],
      waitUntil: (promise: Promise<unknown>) => waits.push(promise),
    });
  });
}

/** Runs the worker's fetch handler. Null when it leaves the request alone. */
async function request(
  worker: Worker,
  path: string,
  headers: Record<string, string> = {},
  clientId = "",
): Promise<Response | null> {
  let answer: Promise<Response> | null = null;
  worker.listeners.get("fetch")!({
    request: new Request(`${ORIGIN}${path}`, { headers }),
    clientId,
    respondWith: (response: Promise<Response> | Response) => {
      answer = Promise.resolve(response);
    },
  });
  return answer;
}

function fileOf(v: FileVector, extra: Record<string, unknown> = {}) {
  return {
    fileId: v.fileId,
    key: toBase64(fromHex(v.fileKey)),
    size: v.size,
    type: "video/mp4",
    name: "file.mp4",
    sealedUrl: `${ORIGIN}/file?machine=alpha&id=${v.fileId}&ticket=T1`,
    ...extra,
  };
}

describe("service worker chunk math", () => {
  const worker = loadWorker();

  it("maps plaintext ranges like fileChunk.ts", () => {
    const sizes = [1, 13, 65535, 65536, 65537, 2 * 65536, 3 * 65536 + 100];
    for (const size of sizes) {
      const points = [0, 1, 65535, 65536, 65537, size - 2, size - 1].filter(
        (p) => p >= 0 && p < size,
      );
      for (const start of points) {
        for (const end of points) {
          if (end < start) continue;
          expect(worker.sealedSpan(size, start, end)).toEqual(
            sealedRangeForPlain(size, start, end),
          );
        }
      }
      const whole = worker.sealedSpan(size, 0, size - 1);
      expect(whole.sealedEnd + 1).toBe(sealedFileSize(size));
    }
    expect(worker.sealedSpan(0, 0, 0)).toEqual(sealedRangeForPlain(0, 0, 0));
  });

  it("reads the first range of a Range header", () => {
    expect(worker.parsePlainRange(null, 100)).toBeNull();
    expect(worker.parsePlainRange("items=0-1", 100)).toBeNull();
    expect(worker.parsePlainRange("bytes=0-", 100)).toEqual({ start: 0, end: 99 });
    expect(worker.parsePlainRange("bytes=0-1", 100)).toEqual({ start: 0, end: 1 });
    expect(worker.parsePlainRange("bytes=10-500", 100)).toEqual({ start: 10, end: 99 });
    expect(worker.parsePlainRange("bytes=-30", 100)).toEqual({ start: 70, end: 99 });
    expect(worker.parsePlainRange("bytes=-300", 100)).toEqual({ start: 0, end: 99 });
    expect(worker.parsePlainRange("bytes=5-9, 20-30", 100)).toEqual({ start: 5, end: 9 });
    expect(worker.parsePlainRange("bytes=100-", 100)).toBe("unsatisfiable");
    expect(worker.parsePlainRange("bytes=9-5", 100)).toBe("unsatisfiable");
    expect(worker.parsePlainRange("bytes=-0", 100)).toBe("unsatisfiable");
    expect(worker.parsePlainRange("bytes=0-", 0)).toBe("unsatisfiable");
  });

  it.each(vectors.map((v) => [v.name, v] as const))("opens vector %s", async (_name, v) => {
    const key = await crypto.subtle.importKey("raw", fromHex(v.fileKey), "AES-GCM", false, [
      "decrypt",
    ]);
    for (const chunk of v.chunks) {
      const plain = await worker.openChunk(
        key,
        fromHex(v.fileId),
        v.size,
        chunk.index,
        fromHex(chunk.sealed),
      );
      expect(Buffer.from(plain).toString("hex")).toBe(chunk.plaintext);
    }
    const tampered = fromHex(v.chunks[0]!.sealed);
    tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 1;
    await expect(
      worker.openChunk(key, fromHex(v.fileId), v.size, 0, tampered),
    ).rejects.toBeDefined();
  });
});

describe("service worker sealed answers", () => {
  it("answers ping and keeps navigation preload off while files are held", async () => {
    const worker = loadWorker();
    expect(await message(worker, { type: "sealed:ping" })).toEqual({
      type: "sealed:pong",
      version: 1,
    });
    expect(await message(worker, { type: "sealed:put", file: fileOf(twoChunks) })).toEqual({
      type: "sealed:put",
      ok: true,
    });
    expect(worker.preload.disable).toHaveBeenCalled();
    expect(await message(worker, { type: "sealed:drop", fileId: twoChunks.fileId })).toEqual({
      type: "sealed:drop",
      ok: true,
    });
    expect(worker.preload.enable).toHaveBeenCalled();
    expect(worker.sealedFiles.size).toBe(0);
  });

  it.each([
    ["short key", { key: toBase64(new Uint8Array(16)) }],
    ["bad id", { fileId: "XYZ" }],
    ["other path", { sealedUrl: `${ORIGIN}/assets/x` }],
    ["other origin", { sealedUrl: `https://evil.test/file?machine=alpha&id=${twoChunks.fileId}` }],
    ["other scheme", { sealedUrl: `http://hub.test/file?machine=alpha&id=${twoChunks.fileId}` }],
    ["other file", { sealedUrl: `${ORIGIN}/file?machine=alpha&id=${"0".repeat(32)}&ticket=T1` }],
    ["negative size", { size: -1 }],
  ])("refuses a file with a %s", async (_name, extra) => {
    const worker = loadWorker();
    expect(await message(worker, { type: "sealed:put", file: fileOf(twoChunks, extra) })).toEqual({
      type: "sealed:put",
      ok: false,
    });
  });

  it.each([
    ["no source", null],
    ["another origin", { type: "window", url: "https://evil.test/" }],
    ["a worker", { type: "worker", url: `${ORIGIN}/assets/w.js` }],
    ["a bad URL", { type: "window", url: "not a url" }],
  ])("ignores messages from %s", async (_name, from) => {
    const worker = loadWorker();
    expect(await message(worker, { type: "sealed:ping" }, from)).toBeNull();
    expect(await message(worker, { type: "sealed:put", file: fileOf(twoChunks) }, from)).toBe(null);
    expect(worker.sealedFiles.size).toBe(0);
  });

  it("refuses a renewal to another origin or file", async () => {
    const worker = loadWorker();
    await message(worker, { type: "sealed:put", file: fileOf(twoChunks) });
    for (const sealedUrl of [
      `https://evil.test/file?machine=alpha&id=${twoChunks.fileId}&ticket=T2`,
      `${ORIGIN}/file?machine=alpha&id=${"0".repeat(32)}&ticket=T2`,
    ]) {
      expect(
        await message(worker, { type: "sealed:renew", fileId: twoChunks.fileId, sealedUrl }),
      ).toEqual({ type: "sealed:renew", ok: false });
    }
    await request(worker, `/_sealed/${twoChunks.fileId}/file.mp4`, { Range: "bytes=0-0" });
    expect(worker.fetch.mock.calls[0]![0]).toBe(fileOf(twoChunks).sealedUrl);
  });

  it.each([
    ["video/mp4", "video/mp4", true],
    ["Audio/MPEG", "audio/mpeg", true],
    ["image/png", "image/png", true],
    ["application/pdf", "application/pdf", false],
    ["text/html", "application/octet-stream", true],
    ["image/svg+xml", "application/octet-stream", true],
    ["video/mp4; codecs=avc1", "application/octet-stream", true],
    ["application/javascript", "application/octet-stream", true],
    ["", "application/octet-stream", true],
  ])("serves type %j as %s", async (type, served, sandboxed) => {
    const worker = loadWorker();
    await message(worker, { type: "sealed:put", file: fileOf(twoChunks, { type }) });
    const res = (await request(worker, `/_sealed/${twoChunks.fileId}/file`, {
      Range: "bytes=0-0",
    }))!;
    expect(res.status).toBe(206);
    expect(res.headers.get("Content-Type")).toBe(served);
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Content-Security-Policy")).toBe(sandboxed ? "sandbox" : null);
  });

  it("sandboxes error answers", async () => {
    const worker = loadWorker();
    const res = (await request(worker, "/_sealed/not-an-id/x"))!;
    expect(res.status).toBe(404);
    expect(res.headers.get("Content-Security-Policy")).toBe("sandbox");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("answers a range with 206 and the plaintext", async () => {
    const worker = loadWorker();
    await message(worker, { type: "sealed:put", file: fileOf(twoChunks) });
    const res = (await request(worker, `/_sealed/${twoChunks.fileId}/file.mp4`, {
      Range: "bytes=65530-65540",
    }))!;
    expect(res.status).toBe(206);
    expect(res.headers.get("Content-Range")).toBe(`bytes 65530-65540/${twoChunks.size}`);
    expect(res.headers.get("Content-Length")).toBe("11");
    expect(res.headers.get("Accept-Ranges")).toBe("bytes");
    expect(res.headers.get("Content-Type")).toBe("video/mp4");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(
      plainBytes(twoChunks).subarray(65530, 65541),
    );
    const [url, init] = worker.fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${ORIGIN}/file?machine=alpha&id=${twoChunks.fileId}&ticket=T1`);
    expect(new Headers(init.headers).get("Range")).toBe(
      `bytes=0-${sealedFileSize(twoChunks.size) - 1}`,
    );
  });

  it("answers without a range with 200 and the whole file", async () => {
    const worker = loadWorker();
    await message(worker, { type: "sealed:put", file: fileOf(twoChunks) });
    const res = (await request(worker, `/_sealed/${twoChunks.fileId}/file.mp4`))!;
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Length")).toBe(String(twoChunks.size));
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(plainBytes(twoChunks));
  });

  it("refuses ranges past the end and leaves other paths alone", async () => {
    const worker = loadWorker();
    await message(worker, { type: "sealed:put", file: fileOf(twoChunks) });
    const res = (await request(worker, `/_sealed/${twoChunks.fileId}/file.mp4`, {
      Range: `bytes=${twoChunks.size}-`,
    }))!;
    expect(res.status).toBe(416);
    expect(res.headers.get("Content-Range")).toBe(`bytes */${twoChunks.size}`);
    expect(await request(worker, "/assets/app.js")).toBeNull();
    expect(worker.fetch).not.toHaveBeenCalled();
  });

  it("uses a renewed URL", async () => {
    const worker = loadWorker();
    await message(worker, { type: "sealed:put", file: fileOf(twoChunks) });
    const renewed = `${ORIGIN}/file?machine=alpha&id=${twoChunks.fileId}&ticket=T2`;
    expect(
      await message(worker, { type: "sealed:renew", fileId: twoChunks.fileId, sealedUrl: renewed }),
    ).toEqual({ type: "sealed:renew", ok: true });
    await request(worker, `/_sealed/${twoChunks.fileId}/file.mp4`, { Range: "bytes=0-0" });
    expect(worker.fetch.mock.calls[0]![0]).toBe(renewed);
  });

  it("asks its pages for a key it lost", async () => {
    const worker = loadWorker();
    const asked: unknown[] = [];
    worker.clients.set("page", {
      postMessage(data, [port]) {
        asked.push(data);
        port!.postMessage({ type: "sealed:key", file: fileOf(twoChunks) });
      },
    });
    const res = (await request(
      worker,
      `/_sealed/${twoChunks.fileId}/file.mp4`,
      { Range: "bytes=0-9" },
      "page",
    ))!;
    expect(asked).toEqual([{ type: "sealed:key-request", fileId: twoChunks.fileId }]);
    expect(res.status).toBe(206);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(plainBytes(twoChunks).subarray(0, 10));
  });

  it("answers 404 when no page has the key", async () => {
    const worker = loadWorker();
    worker.clients.set("page", {
      postMessage(_data, [port]) {
        port!.postMessage({ type: "sealed:key", file: null });
      },
    });
    const res = (await request(worker, `/_sealed/${twoChunks.fileId}/file.mp4`))!;
    expect(res.status).toBe(404);
    expect((await request(worker, "/_sealed/not-an-id/x"))!.status).toBe(404);
  });

  it("turns upstream failures into statuses", async () => {
    for (const [upstream, answer] of [
      [404, 404],
      [403, 502],
      [409, 502],
    ]) {
      const worker = loadWorker(sealedBytes(twoChunks), upstream);
      await message(worker, { type: "sealed:put", file: fileOf(twoChunks) });
      const res = (await request(worker, `/_sealed/${twoChunks.fileId}/file.mp4`))!;
      expect(res.status).toBe(answer);
    }
  });

  it("refuses chunks that do not open", async () => {
    const tampered = sealedBytes(twoChunks);
    tampered[30] = tampered[30]! ^ 1;
    const worker = loadWorker(tampered);
    await message(worker, { type: "sealed:put", file: fileOf(twoChunks) });
    const res = (await request(worker, `/_sealed/${twoChunks.fileId}/file.mp4`))!;
    expect(res.status).toBe(502);
  });
});
