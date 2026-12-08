/**
 * Sealed media through the service worker, page side.
 *
 * A video, an audio element or a PDF frame loads its URL by itself and
 * cannot open sealed chunks. The page hands the file key and the sealed
 * `/file` URL to the service worker, see public/sw.js, and gives the
 * element `/_sealed/<fileId>/file.<ext>`. The worker answers that path
 * with plaintext, ranges included, so playback starts at once and seeks.
 *
 * The virtual URL never holds the real file name. A media request that
 * skips the worker reaches the hub, which then sees only the random file
 * ID and the extension.
 *
 * The page keeps a registry of the files it shows. A restarted worker has
 * lost its keys and asks the page again. When the worker is missing, too
 * old or does not answer, the caller falls back to a blob. The worker takes
 * only `/file` URLs on its own origin, so a build with a relay on another
 * origin always uses the blob.
 */

/** Protocol version public/sw.js answers to `sealed:ping`. */
const WORKER_VERSION = 1;
const PING_TIMEOUT_MS = 1000;
const REPLY_TIMEOUT_MS = 3000;
const SEALED_PATH = "/_sealed/";

/**
 * Largest media file loaded whole into a blob when the worker path is out.
 * The blob holds the whole file in memory.
 */
export const MEDIA_BLOB_LIMIT = 512 * 1024 * 1024;
export const MEDIA_TOO_LARGE_TEXT = "File too large to preview here. Download it instead.";

/** One file the worker serves. */
export interface SealedMedia {
  fileId: string;
  /** File key, standard base64. */
  key: string;
  /** Plaintext size in bytes. */
  size: number;
  /** Content type the worker answers with. */
  type: string;
  /**
   * File name. Only its extension leaves the page: the worker and the
   * virtual URL get `file.<ext>`, see sealedMediaName.
   */
  name: string;
  /** Sealed `/file` URL with a ticket. */
  sealedUrl: string;
}

/** What the page needs from a service worker container. */
export interface WorkerContainer {
  readonly controller: Pick<ServiceWorker, "postMessage"> | null;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
}

/** The page's files, by file ID. The worker asks here after a restart. */
const shown = new Map<string, SealedMedia>();
let listening: WorkerContainer | null = null;
let probed: { worker: Pick<ServiceWorker, "postMessage">; ready: Promise<boolean> } | null = null;

function defaultContainer(): WorkerContainer | null {
  if (typeof window === "undefined" || !window.isSecureContext) return null;
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
  return navigator.serviceWorker;
}

let containerSource: () => WorkerContainer | null = defaultContainer;

/** Test seam. Replaces the service worker container. */
export function setWorkerContainerForTests(source: (() => WorkerContainer | null) | null): void {
  containerSource = source ?? defaultContainer;
  shown.clear();
  listening = null;
  probed = null;
}

/** Answers the worker's key requests from the registry. */
function onWorkerMessage(event: MessageEvent): void {
  const data: unknown = event.data;
  if (typeof data !== "object" || data === null) return;
  const request = data as { type?: unknown; fileId?: unknown };
  if (request.type !== "sealed:key-request" || typeof request.fileId !== "string") return;
  const port = event.ports[0];
  if (!port) return;
  const file = shown.get(request.fileId);
  port.postMessage({ type: "sealed:key", file: file ? { ...file } : null });
}

function container(): WorkerContainer | null {
  const found = containerSource();
  if (found && listening !== found) {
    found.addEventListener("message", onWorkerMessage);
    listening = found;
  }
  return found;
}

/** Posts message to worker and waits for the answer on a private port. */
function ask(
  worker: Pick<ServiceWorker, "postMessage">,
  message: Record<string, unknown>,
  timeoutMs: number,
): Promise<Record<string, unknown> | null> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const finish = (value: Record<string, unknown> | null) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    channel.port1.onmessage = (event: MessageEvent) => {
      const data: unknown = event.data;
      finish(typeof data === "object" && data !== null ? (data as Record<string, unknown>) : null);
    };
    try {
      worker.postMessage(message, [channel.port2]);
    } catch {
      finish(null);
    }
  });
}

/**
 * Whether the worker path works here: a secure context, a controlling
 * worker, and one that answers the current sealed protocol. Asked once
 * per controller.
 */
export function sealedWorkerReady(): Promise<boolean> {
  const worker = container()?.controller;
  if (!worker) return Promise.resolve(false);
  if (probed?.worker !== worker) {
    probed = {
      worker,
      ready: ask(worker, { type: "sealed:ping" }, PING_TIMEOUT_MS).then(
        (answer) => answer?.type === "sealed:pong" && answer.version === WORKER_VERSION,
      ),
    };
  }
  return probed.ready;
}

/**
 * `file` plus the extension of name, lower case, such as `file.mp4`. Just
 * `file` when name has no plain extension of 1 to 8 letters and digits.
 */
export function sealedMediaName(name: string): string {
  const ext = /\.([A-Za-z0-9]{1,8})$/.exec(name.split("/").pop() ?? "");
  if (!ext || ext.index === 0) return "file";
  return `file.${ext[1]!.toLowerCase()}`;
}

/** The virtual URL of a file the worker serves. It never holds the name. */
export function sealedMediaUrl(fileId: string, name: string): string {
  return `${SEALED_PATH}${fileId}/${sealedMediaName(name)}`;
}

/**
 * Hands a file to the worker. Resolves with its virtual URL, or null when
 * the worker did not take it. The registry keeps it until `dropSealedMedia`.
 */
export async function showSealedMedia(file: SealedMedia): Promise<string | null> {
  const worker = container()?.controller;
  if (!worker) return null;
  const opaque = { ...file, name: sealedMediaName(file.name) };
  shown.set(file.fileId, opaque);
  const answer = await ask(worker, { type: "sealed:put", file: { ...opaque } }, REPLY_TIMEOUT_MS);
  if (answer?.ok !== true) {
    shown.delete(file.fileId);
    return null;
  }
  return sealedMediaUrl(file.fileId, opaque.name);
}

/** Points the worker at a fresh sealed URL, before the old ticket expires. */
export function renewSealedMedia(fileId: string, sealedUrl: string): void {
  const file = shown.get(fileId);
  if (!file) return;
  file.sealedUrl = sealedUrl;
  container()?.controller?.postMessage({ type: "sealed:renew", fileId, sealedUrl });
}

/** The viewer closed. The worker and the registry forget the key. */
export function dropSealedMedia(fileId: string): void {
  shown.delete(fileId);
  container()?.controller?.postMessage({ type: "sealed:drop", fileId });
}

/** How a media preview loads, given what the page knows. */
export type MediaRoute = "worker" | "blob" | "too-large";

/**
 * Worker when it is ready and the caller did not fall back. Otherwise a
 * blob, up to MEDIA_BLOB_LIMIT.
 */
export function mediaRoute(workerReady: boolean, size: number, forceBlob = false): MediaRoute {
  if (workerReady && !forceBlob) return "worker";
  return size > MEDIA_BLOB_LIMIT ? "too-large" : "blob";
}

/**
 * When to renew a ticket valid until `validUntil`, by this browser's
 * clock: a minute ahead, at least five seconds and at most ten minutes
 * from now.
 */
export function renewDelay(validUntil: number, now = Date.now()): number {
  return Math.min(10 * 60_000, Math.max(5_000, validUntil - now - 60_000));
}
