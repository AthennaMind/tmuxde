import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClientMessage, ServerMessage } from "@/protocol";
import { concatBytes, fromHex, toBase64 } from "@/features/e2ee/bytes";
import { setMachineId } from "@/features/connection/machineContext";
import { DESKTOP_UPDATE_TEXT, downloadFile, fetchFileBlob, fetchFileObjectUrl } from "./fileUrl";
import {
  FILE_DISCONNECTED,
  type FileLink,
  FileOpenError,
  TICKET_LIFE_MS,
  fileTicket,
  openFile,
  openSealedFile,
} from "./sealedFile";

const links = new Map<string, FileLink>();
const hubRequest = vi.fn();

vi.mock("@/features/connection/relayUrl", () => ({
  resolveRelayHttpBase: () => "https://hub.test",
}));
vi.mock("@/features/connection/storageKeys", () => ({ readSelfHostedToken: () => "test-token" }));
vi.mock("@/features/connection/relayRegistry", () => ({
  get: (id: string) => links.get(id) ?? null,
  onDisconnectAll: () => () => {},
}));
vi.mock("@/features/connection/hubSocket", () => ({
  hubRequest: (...args: unknown[]) => hubRequest(...args),
}));

interface FileVector {
  name: string;
  fileKey: string;
  fileId: string;
  size: number;
  chunks: { index: number; last: boolean; nonce: string; plaintext: string; sealed: string }[];
}

const vectors = JSON.parse(
  fs.readFileSync(
    fileURLToPath(new URL("../../protocol/fixtures/seal/file.json", import.meta.url)),
    "utf8",
  ),
) as FileVector[];
const twoChunks = vectors.find((v) => v.chunks.length === 2)!;
const empty = vectors.find((v) => v.size === 0)!;

/** Lets queued microtasks and socket answers run. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function sealedOf(v: FileVector) {
  return concatBytes(...v.chunks.map((chunk) => fromHex(chunk.sealed)));
}

function plainOf(v: FileVector) {
  return concatBytes(...v.chunks.map((chunk) => fromHex(chunk.plaintext)));
}

/** A socket that answers file:open with the vector, or with answer. */
function fakeLink(
  vector: FileVector,
  answer?: (msg: ClientMessage) => ServerMessage | null,
): FileLink & { sent: ClientMessage[]; emit(msg: ServerMessage): void; set(s: string): void } {
  const messages = new Set<(msg: ServerMessage) => void>();
  const statuses = new Set<(status: FileLink["status"]) => void>();
  const link = {
    status: "connected" as FileLink["status"],
    sent: [] as ClientMessage[],
    send(msg: ClientMessage) {
      link.sent.push(msg);
      if (msg.type !== "file:open") return;
      const reply = answer
        ? answer(msg)
        : ({
            type: "file:opened",
            path: msg.path,
            fileId: vector.fileId,
            key: toBase64(fromHex(vector.fileKey)),
            size: vector.size,
            chunkSize: 65536,
          } as ServerMessage);
      if (reply) queueMicrotask(() => link.emit(reply));
    },
    onMessage(handler: (msg: ServerMessage) => void) {
      messages.add(handler);
      return () => messages.delete(handler);
    },
    onStatusChange(handler: (status: FileLink["status"]) => void) {
      statuses.add(handler);
      return () => statuses.delete(handler);
    },
    emit(msg: ServerMessage) {
      for (const handler of messages) handler(msg);
    },
    set(status: string) {
      link.status = status as FileLink["status"];
      for (const handler of statuses) handler(link.status);
    },
  };
  return link;
}

/** A response body cut into odd pieces, as a network delivers it. */
function bodyOf(bytes: Uint8Array, piece = 1000) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (let at = 0; at < bytes.length; at += piece) {
        controller.enqueue(bytes.slice(at, at + piece));
      }
      controller.close();
    },
  });
}

function stubFetch(...bodies: (Uint8Array | number)[]) {
  const fetch = vi.fn(async () => {
    const next = bodies.length > 1 ? bodies.shift()! : bodies[0]!;
    if (typeof next === "number") return new Response("no", { status: next });
    return new Response(bodyOf(next), { status: 200 });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

function ticketAnswer(ticket = "T1", life = 15 * 60_000) {
  hubRequest.mockImplementation(async () => ({
    op: "file:ticket",
    ticket,
    expires: Date.now() + life,
  }));
}

beforeEach(() => {
  ticketAnswer();
});

afterEach(() => {
  links.clear();
  hubRequest.mockReset();
  setMachineId(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("sealed blob reads", () => {
  it("opens the file, fetches by ID and decrypts into a typed blob", async () => {
    const link = fakeLink(twoChunks);
    links.set("alpha", link);
    const fetch = stubFetch(sealedOf(twoChunks));
    const blob = await fetchFileBlob("/home/dev/secret plans/pic.png", "alpha");
    expect(blob.type).toBe("image/png");
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(plainOf(twoChunks));
    expect(link.sent).toEqual([
      { type: "file:open", path: "/home/dev/secret plans/pic.png" },
      { type: "file:close", fileId: twoChunks.fileId },
    ]);
    expect(hubRequest).toHaveBeenCalledWith(
      { op: "file:ticket", machine: "alpha", fileId: twoChunks.fileId },
      { signal: undefined },
    );
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe("https://hub.test/file");
    expect([...parsed.searchParams.keys()]).toEqual(["machine", "id", "ticket"]);
    expect(parsed.searchParams.get("machine")).toBe("alpha");
    expect(parsed.searchParams.get("id")).toBe(twoChunks.fileId);
    expect(parsed.searchParams.get("ticket")).toBe("T1");
    expect(url).not.toMatch(/secret|pic|token/);
    expect(init.headers).toBeUndefined();
  });

  it("names the local machine and prefers a connected socket", async () => {
    const workspace = fakeLink(empty);
    workspace.set("reconnecting");
    const inventory = fakeLink(empty);
    links.set("local", workspace);
    links.set("inventory:local", inventory);
    const fetch = stubFetch(sealedOf(empty));
    const blob = await fetchFileBlob("/x.txt", "local");
    expect(blob.size).toBe(0);
    expect(blob.type).toBe("application/octet-stream");
    expect(inventory.sent[0]).toEqual({ type: "file:open", path: "/x.txt" });
    expect(workspace.sent).toEqual([]);
    const url = new URL((fetch.mock.calls[0] as unknown as [string])[0]);
    expect(url.searchParams.get("machine")).toBe("local");
  });

  it("follows the active route without a target", async () => {
    setMachineId("beta");
    const link = fakeLink(empty);
    links.set("beta", link);
    stubFetch(sealedOf(empty));
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
    expect(await fetchFileObjectUrl("/x")).toBe("blob:x");
    expect(link.sent[0]?.type).toBe("file:open");
  });

  it("opens the file again once after a failed read", async () => {
    const link = fakeLink(twoChunks);
    links.set("alpha", link);
    const fetch = stubFetch(409, sealedOf(twoChunks));
    const blob = await fetchFileBlob("/a.bin", "alpha");
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(plainOf(twoChunks));
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(link.sent.map((m) => m.type)).toEqual([
      "file:open",
      "file:close",
      "file:open",
      "file:close",
    ]);
  });

  it("refuses tampered, short and long bodies", async () => {
    links.set("alpha", fakeLink(twoChunks));
    const tampered = sealedOf(twoChunks);
    tampered[20] = tampered[20]! ^ 1;
    stubFetch(tampered);
    await expect(fetchFileBlob("/a", "alpha")).rejects.toThrow("failed to open");
    stubFetch(sealedOf(twoChunks).subarray(0, 65564));
    await expect(fetchFileBlob("/a", "alpha")).rejects.toThrow("interrupted");
    stubFetch(concatBytes(sealedOf(twoChunks), new Uint8Array(1)));
    await expect(fetchFileBlob("/a", "alpha")).rejects.toThrow("longer");
  });

  it("passes node errors on without a fetch or a second open", async () => {
    const link = fakeLink(twoChunks, () => ({
      type: "error",
      code: "ACCESS_DENIED",
      message: "Path outside allowed directories",
    }));
    links.set("alpha", link);
    const fetch = stubFetch(sealedOf(twoChunks));
    await expect(fetchFileBlob("/etc/shadow", "alpha")).rejects.toMatchObject({
      code: "ACCESS_DENIED",
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(link.sent).toHaveLength(1);
  });

  it("fails without a socket for the machine", async () => {
    await expect(fetchFileBlob("/a", "gamma")).rejects.toBeInstanceOf(FileOpenError);
    expect(hubRequest).not.toHaveBeenCalled();
  });
});

describe("file opens", () => {
  it("matches answers by path and fails on a dropped socket", async () => {
    const link = fakeLink(twoChunks, () => null);
    const first = openFile("/a", "alpha", { link });
    const second = openFile("/b", "alpha", { link });
    await flush();
    link.emit({
      type: "file:opened",
      path: "/b",
      fileId: "11".repeat(16),
      key: toBase64(new Uint8Array(32)),
      size: 3,
      chunkSize: 65536,
    });
    const b = await second;
    expect(b.fileId).toBe("11".repeat(16));
    expect(b.alive).toBe(true);
    link.set("reconnecting");
    await expect(first).rejects.toMatchObject({ code: FILE_DISCONNECTED });
    expect(b.alive).toBe(false);
    b.close();
    expect(link.sent.filter((m) => m.type === "file:close")).toEqual([]);
  });

  it("waits for a connection before it sends", async () => {
    const link = fakeLink(empty);
    link.set("connecting");
    const opening = openFile("/a", "alpha", { link });
    await flush();
    expect(link.sent).toEqual([]);
    link.set("connected");
    expect((await opening).size).toBe(0);
  });

  it("closes a file whose answer comes after the caller gave up", async () => {
    const link = fakeLink(twoChunks, () => null);
    const controller = new AbortController();
    const opening = openFile("/a", "alpha", { link, signal: controller.signal });
    await flush();
    controller.abort();
    await expect(opening).rejects.toMatchObject({ code: "ABORTED" });
    link.emit({
      type: "file:opened",
      path: "/a",
      fileId: twoChunks.fileId,
      key: toBase64(fromHex(twoChunks.fileKey)),
      size: twoChunks.size,
      chunkSize: 65536,
    });
    expect(link.sent.at(-1)).toEqual({ type: "file:close", fileId: twoChunks.fileId });
  });
});

describe("file tickets", () => {
  it("asks for a ticket per file ID and counts its life from receipt", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // A hub clock an hour behind: its expiry is already past here.
    ticketAnswer("T1", -60 * 60_000);
    const before = Date.now();
    const first = await fileTicket("alpha", "11".repeat(16));
    expect(first).toEqual({ ticket: "T1", validUntil: before + TICKET_LIFE_MS });
    // A hub clock an hour ahead does not stretch it.
    ticketAnswer("T2", 2 * 60 * 60_000);
    const second = await fileTicket("alpha", "22".repeat(16));
    expect(second.validUntil).toBe(before + TICKET_LIFE_MS);
    expect(hubRequest.mock.calls.map(([request]) => request)).toEqual([
      { op: "file:ticket", machine: "alpha", fileId: "11".repeat(16) },
      { op: "file:ticket", machine: "alpha", fileId: "22".repeat(16) },
    ]);
  });

  it("asks for the ticket only once the open names the file ID", async () => {
    const link = fakeLink(twoChunks, () => null);
    void openSealedFile("/a", "alpha", { link }).catch(() => {});
    await flush();
    expect(link.sent).toEqual([{ type: "file:open", path: "/a" }]);
    expect(hubRequest).not.toHaveBeenCalled();
    link.set("disconnected");
  });

  it("renews the ticket of the same file ID", async () => {
    const link = fakeLink(twoChunks);
    const file = await openSealedFile("/a", "alpha", { link });
    ticketAnswer("T2");
    const next = await file.renew();
    expect(new URL(next.url).searchParams.get("ticket")).toBe("T2");
    expect(new URL(next.url).searchParams.get("id")).toBe(twoChunks.fileId);
    expect(hubRequest.mock.calls.map(([request]) => request)).toEqual([
      { op: "file:ticket", machine: "alpha", fileId: twoChunks.fileId },
      { op: "file:ticket", machine: "alpha", fileId: twoChunks.fileId },
    ]);
  });

  it("closes the file when the hub gives no ticket", async () => {
    const link = fakeLink(twoChunks);
    hubRequest.mockImplementation(async () => {
      throw new Error("refused");
    });
    await expect(openSealedFile("/a", "alpha", { link })).rejects.toThrow("refused");
    expect(link.sent).toEqual([
      { type: "file:open", path: "/a" },
      { type: "file:close", fileId: twoChunks.fileId },
    ]);
  });

  it("reads once more with a new open and ticket after a refusal", async () => {
    links.set("alpha", fakeLink(twoChunks));
    const fetch = stubFetch(403, sealedOf(twoChunks));
    hubRequest
      .mockImplementationOnce(async () => ({ op: "file:ticket", ticket: "T1", expires: 1 }))
      .mockImplementationOnce(async () => ({ op: "file:ticket", ticket: "T2", expires: 1 }));
    const blob = await fetchFileBlob("/a.bin", "alpha");
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(plainOf(twoChunks));
    const tickets = (fetch.mock.calls as unknown as [string][]).map(([url]) =>
      new URL(url).searchParams.get("ticket"),
    );
    expect(tickets).toEqual(["T1", "T2"]);
  });
});

function browser() {
  const click = vi.fn();
  const anchor = { href: "", download: "", rel: "", click, remove: vi.fn() };
  vi.stubGlobal("window", {});
  vi.stubGlobal("document", { createElement: () => anchor, body: { appendChild: vi.fn() } });
  const objectUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  return { anchor, click, objectUrl };
}

describe("browser downloads", () => {
  it("decrypts as it reads, with plaintext progress", async () => {
    const { anchor, objectUrl } = browser();
    links.set("alpha", fakeLink(twoChunks));
    stubFetch(sealedOf(twoChunks));
    const progress = vi.fn();
    await downloadFile("/same path/你好.bin", "你好.bin", { machineId: "alpha", progress });
    const blob = objectUrl.mock.calls[0]![0] as Blob;
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(plainOf(twoChunks));
    expect(anchor.download).toBe("你好.bin");
    expect(progress.mock.calls).toEqual([
      [0, twoChunks.size],
      [65536, twoChunks.size],
      [twoChunks.size, twoChunks.size],
    ]);
  });

  it("stops on cancel without a download", async () => {
    const { click } = browser();
    links.set("alpha", fakeLink(twoChunks));
    stubFetch(sealedOf(twoChunks));
    await expect(
      downloadFile("/x", "x", { machineId: "alpha", signal: AbortSignal.abort() }),
    ).rejects.toThrow();
    expect(click).not.toHaveBeenCalled();
  });

  it.each([403, 404, 503])("reports HTTP %s without a download", async (status) => {
    const { click } = browser();
    links.set("alpha", fakeLink(twoChunks));
    stubFetch(status);
    await expect(downloadFile("/x", "x", { machineId: "alpha" })).rejects.toThrow(String(status));
    expect(click).not.toHaveBeenCalled();
  });
});

describe("desktop downloads", () => {
  const NEW_APP = "TmuxDE-Desktop/0.0.16 Download/sealed";

  /**
   * The app window. It answers each download with the completion event
   * when status is set, as after the save panel.
   */
  function desktop(mark: string, status?: string) {
    const target = new EventTarget();
    const postMessage = vi.fn((text: string) => {
      if (!status) return;
      const { fileId } = JSON.parse(text.slice("tmuxde:".length)) as { fileId: string };
      queueMicrotask(() =>
        target.dispatchEvent(
          new CustomEvent("tmuxde:desktop-download", { detail: { fileId, status } }),
        ),
      );
    });
    vi.stubGlobal("navigator", { userAgent: `Mozilla/5.0 AppleWebKit/605.1.15 ${mark}` });
    vi.stubGlobal(
      "window",
      Object.assign(target, { webkit: { messageHandlers: { external: { postMessage } } } }),
    );
    return { postMessage, target };
  }

  it("hands the sealed URL and key to a new app and closes the file after", async () => {
    const { postMessage } = desktop(NEW_APP, "saved");
    const link = fakeLink(twoChunks);
    links.set("alpha", link);
    const fetch = stubFetch(sealedOf(twoChunks));
    const progress = vi.fn();
    await downloadFile("/docs/report.pdf", "report.pdf", { machineId: "alpha", progress });
    expect(fetch).not.toHaveBeenCalled();
    const text = postMessage.mock.calls[0]![0];
    expect(text.startsWith("tmuxde:")).toBe(true);
    const message = JSON.parse(text.slice("tmuxde:".length));
    expect(message).toEqual({
      type: "download-sealed",
      url: `https://hub.test/file?machine=alpha&id=${twoChunks.fileId}&ticket=T1`,
      name: "report.pdf",
      key: toBase64(fromHex(twoChunks.fileKey)),
      fileId: twoChunks.fileId,
      size: twoChunks.size,
    });
    expect(progress.mock.calls).toEqual([
      [0, twoChunks.size],
      [twoChunks.size, twoChunks.size],
    ]);
    expect(link.sent).toEqual([
      { type: "file:open", path: "/docs/report.pdf" },
      { type: "file:close", fileId: twoChunks.fileId },
    ]);
  });

  it("keeps the file open until the app reports the end", async () => {
    const { target } = desktop(NEW_APP);
    const link = fakeLink(twoChunks);
    links.set("alpha", link);
    const controller = new AbortController();
    const download = downloadFile("/x", "x", { machineId: "alpha", signal: controller.signal });
    await vi.waitFor(() => expect(link.sent).toHaveLength(1));
    const other = { fileId: "ff".repeat(16), status: "saved" };
    target.dispatchEvent(new CustomEvent("tmuxde:desktop-download", { detail: other }));
    controller.abort();
    await expect(download).rejects.toThrow();
    expect(link.sent.map((m) => m.type)).toEqual(["file:open"]);
    const done = { fileId: twoChunks.fileId, status: "saved" };
    target.dispatchEvent(new CustomEvent("tmuxde:desktop-download", { detail: done }));
    expect(link.sent.map((m) => m.type)).toEqual(["file:open", "file:close"]);
  });

  it("reports a closed save panel as cancelled and a failure as failed", async () => {
    desktop(NEW_APP, "cancelled");
    const link = fakeLink(twoChunks);
    links.set("alpha", link);
    await expect(downloadFile("/x", "x", { machineId: "alpha" })).rejects.toMatchObject({
      name: "AbortError",
    });
    desktop(NEW_APP, "failed");
    await expect(downloadFile("/x", "x", { machineId: "alpha" })).rejects.toThrow(
      "Download failed",
    );
    expect(link.sent.map((m) => m.type)).toEqual([
      "file:open",
      "file:close",
      "file:open",
      "file:close",
    ]);
  });

  it("asks an app without the sealed mark to update and opens nothing", async () => {
    const { postMessage } = desktop("TmuxDE-Desktop/0.0.17 TitleBar/overlay", "saved");
    const link = fakeLink(twoChunks);
    links.set("alpha", link);
    await expect(downloadFile("/x", "x", { machineId: "alpha" })).rejects.toThrow(
      DESKTOP_UPDATE_TEXT,
    );
    expect(postMessage).not.toHaveBeenCalled();
    expect(link.sent).toEqual([]);
  });
});
