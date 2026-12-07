import { machineId } from "@/features/connection/machineContext";
import { resolveRelayHttpBase } from "@/features/connection/relayUrl";
import { readSelfHostedToken } from "@/features/connection/storageKeys";
import { type Bytes, fromBase64, fromHex } from "@/features/e2ee/bytes";
import {
  decryptFileChunk,
  fileChunkCount,
  importFileKey,
  sealedChunkLength,
} from "@/features/e2ee/fileChunk";
import {
  type DesktopDownloadStatus,
  downloadSealedInShell,
  isDesktopShell,
  onDesktopDownload,
  supportsSealedDownload,
} from "@/shared/desktop";
import { fileMimeType } from "./fileUtils";
import {
  FILE_ABORTED,
  FileOpenError,
  type SealedFile,
  forgetFileTicket,
  openSealedFile,
} from "./sealedFile";

/**
 * File bytes for previews and downloads. The only place in features that
 * calls fetch for files.
 *
 * Every read opens the file on its machine first, see sealedFile.ts. The
 * `/file` URL carries the machine, a random file ID and a ticket, never a
 * path or a token. The bytes are sealed chunks, and the page opens them
 * with the key from `file:opened`.
 */

/**
 * Read the browser token. Upload sockets prove it in their hub handshake.
 * No file URL carries it.
 */
export function getStoredToken(): string {
  if (typeof window === "undefined") return "";
  return readSelfHostedToken() ?? "";
}

/** Whether `/file` requests can be made on this connection at all. */
export function filesAvailable(): boolean {
  return resolveRelayHttpBase() !== "";
}

/** A sealed read that went wrong after the open. Reading again may help. */
export class SealedReadError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "SealedReadError";
  }
}

export const DESKTOP_UPDATE_TEXT = "Update the desktop app to download files";

function isAbort(error: unknown, signal: AbortSignal | undefined): boolean {
  return (
    !!signal?.aborted ||
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof FileOpenError && error.code === FILE_ABORTED)
  );
}

/**
 * Fetches the sealed bytes of an open file and opens them chunk by chunk.
 * Each plaintext chunk goes to onPlain in order. Checks the length, every
 * tag and, through the AAD, each chunk's index and last flag.
 */
export async function readSealedFile(
  file: Pick<SealedFile, "url" | "fileId" | "key" | "size">,
  onPlain: (plain: Bytes) => void,
  signal?: AbortSignal,
): Promise<void> {
  const rawKey = fromBase64(file.key);
  const key = await importFileKey(rawKey);
  rawKey.fill(0);
  const fileId = fromHex(file.fileId);
  // oxlint-disable-next-line no-restricted-globals -- sanctioned sealed file read. The URL holds machine, file ID and ticket only.
  const res = await fetch(file.url, { signal, cache: "no-store", referrerPolicy: "no-referrer" });
  if (!res.ok) throw new SealedReadError(`File read failed (${res.status})`, res.status);
  const reader = res.body?.getReader();
  if (!reader) throw new SealedReadError("File body unavailable");
  const count = fileChunkCount(file.size);
  let index = 0;
  let chunk = new Uint8Array(sealedChunkLength(file.size, 0));
  let filled = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      let at = 0;
      while (at < value.length) {
        if (index >= count) throw new SealedReadError("File is longer than it was");
        const take = Math.min(chunk.length - filled, value.length - at);
        chunk.set(value.subarray(at, at + take), filled);
        filled += take;
        at += take;
        if (filled < chunk.length) continue;
        onPlain(await decryptFileChunk({ key, fileId, size: file.size, index, sealed: chunk }));
        index++;
        if (index < count) chunk = new Uint8Array(sealedChunkLength(file.size, index));
        filled = 0;
      }
    }
    signal?.throwIfAborted();
    if (index !== count) throw new SealedReadError("File read was interrupted");
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Blob reads at once per page. Each holds a file open on its node. */
const MAX_READS = 4;
let reads = 0;
const readQueue: (() => void)[] = [];

async function readSlot<T>(work: () => Promise<T>): Promise<T> {
  if (reads >= MAX_READS) await new Promise<void>((resolve) => readQueue.push(resolve));
  reads++;
  try {
    return await work();
  } finally {
    reads--;
    readQueue.shift()?.();
  }
}

/**
 * Opens path on target, runs work on it and closes it. A failed read opens
 * the file again once: the file may have changed size since the open, its
 * socket may have dropped, or the hub may have refused the ticket. `first`
 * is a file the caller opened already.
 */
export async function withSealedFile<T>(
  path: string,
  target: string,
  signal: AbortSignal | undefined,
  work: (file: SealedFile) => Promise<T>,
  first?: SealedFile,
): Promise<T> {
  let file = first ?? (await openSealedFile(path, target, { signal }));
  try {
    try {
      return await work(file);
    } catch (error) {
      if (isAbort(error, signal) || error instanceof FileOpenError) throw error;
      if (error instanceof SealedReadError && error.status === 403) forgetFileTicket(target);
      file.close();
      file = await openSealedFile(path, target, { signal });
      return await work(file);
    }
  } finally {
    file.close();
  }
}

/** Reads an open file into a Blob typed by its name. */
function readBlob(file: SealedFile, path: string, signal?: AbortSignal): Promise<Blob> {
  const parts: Bytes[] = [];
  return readSealedFile(file, (plain) => parts.push(plain), signal).then(
    () => new Blob(parts, { type: fileMimeType(path) }),
  );
}

/**
 * The plaintext of a file as a Blob, typed from its name in the browser.
 * `first` is a file the caller opened already. It is closed here.
 */
export function fetchFileBlob(
  path: string,
  target = machineId(),
  signal?: AbortSignal,
  first?: SealedFile,
): Promise<Blob> {
  return readSlot(() =>
    withSealedFile(path, target, signal, (file) => readBlob(file, path, signal), first),
  );
}

/**
 * Fetch a file and return an object URL of its plaintext. The caller MUST
 * revoke the returned URL on cleanup. See `useFileObjectUrl`. `target`
 * names the machine. It defaults to the active route.
 */
export async function fetchFileObjectUrl(
  path: string,
  signal?: AbortSignal,
  target = machineId(),
): Promise<string> {
  return URL.createObjectURL(await fetchFileBlob(path, target, signal));
}

interface DownloadOptions {
  machineId?: string;
  signal?: AbortSignal;
  progress?: (bytes: number, total: number) => void;
}

/** Resolves with promise, or rejects when signal aborts first. */
function untilAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    void promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/**
 * The desktop app saves the file itself after the user picks a place. The
 * file stays open on its node until the app reports the end, then closes.
 * A cancelled wait leaves it open for the app, which may still read it.
 */
async function downloadInShell(
  path: string,
  fileName: string,
  target: string,
  { signal, progress }: DownloadOptions,
): Promise<void> {
  const file = await openSealedFile(path, target, { signal });
  let stop = () => {};
  const ended = new Promise<DesktopDownloadStatus>((resolve) => {
    stop = onDesktopDownload((fileId, status) => {
      if (fileId !== file.fileId) return;
      stop();
      file.close();
      resolve(status);
    });
  });
  const sent = downloadSealedInShell({
    url: file.url,
    name: fileName,
    key: file.key,
    fileId: file.fileId,
    size: file.size,
  });
  if (!sent) {
    stop();
    file.close();
    throw new Error(DESKTOP_UPDATE_TEXT);
  }
  progress?.(0, file.size);
  const status = await untilAbort(ended, signal);
  if (status === "cancelled") throw new DOMException("Download cancelled", "AbortError");
  // The app shows its own dialog with the reason.
  if (status === "failed") throw new Error("Download failed");
  progress?.(file.size, file.size);
}

/**
 * Download a file. The browser gets the plaintext as a Blob and saves it
 * under fileName. The desktop app has no downloads in its webview, so it
 * gets the sealed URL and the key, and fetches and opens the file itself.
 */
export async function downloadFile(
  path: string,
  fileName: string,
  options: DownloadOptions = {},
): Promise<void> {
  const target = options.machineId ?? machineId();
  const { signal } = options;
  if (isDesktopShell()) {
    if (!supportsSealedDownload()) throw new Error(DESKTOP_UPDATE_TEXT);
    await downloadInShell(path, fileName, target, options);
    return;
  }
  const parts: Bytes[] = [];
  await withSealedFile(path, target, signal, async (file) => {
    parts.length = 0;
    let received = 0;
    options.progress?.(0, file.size);
    await readSealedFile(
      file,
      (plain) => {
        parts.push(plain);
        received += plain.length;
        options.progress?.(received, file.size);
      },
      signal,
    );
  });
  signal?.throwIfAborted();
  const objectUrl = URL.createObjectURL(new Blob(parts, { type: "application/octet-stream" }));
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = fileName;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Give mobile browsers time to consume download URL.
  setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
}

/**
 * Checks that a `/_sealed/` URL answers through the service worker, with
 * the first plaintext byte. False on any failure. Media and frames report
 * errors late or never, so the page asks first.
 */
export async function probeSealedMediaUrl(url: string, signal?: AbortSignal): Promise<boolean> {
  try {
    // oxlint-disable-next-line no-restricted-globals -- sanctioned probe of a same origin service worker URL. Without a worker the hub sees only the file ID and extension.
    const res = await fetch(url, { signal, cache: "no-store", headers: { Range: "bytes=0-0" } });
    await res.body?.cancel().catch(() => {});
    return res.status === 206 || res.status === 200;
  } catch {
    return false;
  }
}
