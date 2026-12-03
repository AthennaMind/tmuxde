import { machineId } from "@/features/connection/machine-context";
import { resolveRelayHttpBase } from "@/features/connection/relay-url";

import { readSelfHostedToken } from "@/features/connection/storage-keys";
import { downloadInShell, isDesktopShell } from "@/shared/desktop";
import { FileTicketSchema } from "@/protocol/file-ticket";

/**
 * Thrown when the current connection has no HTTP route to the relay.
 *
 * Distinguishing this from a transport failure matters: it is not retryable and
 * the UI should say so plainly rather than showing a network error.
 */
export class FilesUnavailableError extends Error {
  constructor() {
    super("Files are not available over the relay tunnel.");
    this.name = "FilesUnavailableError";
  }
}

/**
 * Read the credential for server HTTP requests (client side only). The token
 * from login, from localStorage or, with a lock, from memory.
 */
export function getStoredToken(): string {
  if (typeof window === "undefined") return "";
  return readSelfHostedToken() ?? "";
}

/** Whether `/file` requests can be made on this connection at all. */
export function filesAvailable(): boolean {
  return resolveRelayHttpBase() !== "";
}

/**
 * Build the `/file?path=..` URL WITHOUT the token in the query. Use this for
 * resources loaded via `fetchFileObjectUrl` (embedded media), where the token
 * travels in an `Authorization` header instead of leaking into the URL (and
 * thus into browser history, referrers, and server access logs).
 */
export function getFileUrl(path: string, download?: boolean, target = machineId()): string {
  const httpBase = resolveRelayHttpBase();
  if (!httpBase) throw new FilesUnavailableError();
  const params = new URLSearchParams({ path });
  if (target !== "local") params.set("machine", target);
  if (download) params.set("download", "1");
  return `${httpBase}/file?${params.toString()}`;
}

/**
 * Download a file, authenticating with a header rather than the URL.
 *
 * An `<a href download>` navigation cannot carry an `Authorization` header,
 * which is why the token used to travel in the query. Fetching the bytes and
 * handing the browser an object URL gets the same "save as" behaviour with the
 * credential never leaving the request headers.
 */
export async function downloadFile(
  path: string,
  fileName: string,
  options: {
    machineId?: string;
    signal?: AbortSignal;
    progress?: (bytes: number, total: number) => void;
  } = {},
): Promise<void> {
  // The desktop webview has no downloads. The app fetches a ticket URL
  // itself, so the bearer token never leaves the page.
  if (isDesktopShell()) {
    const url = await fetchFileStreamUrl(path, options.machineId, options.signal);
    if (downloadInShell(url, fileName)) return;
  }
  const token = getStoredToken();
  // oxlint-disable-next-line no-restricted-globals -- sanctioned file download path, token stays in the header.
  const res = await fetch(getFileUrl(path, true, options.machineId), {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    signal: options.signal,
  });
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  const total = Number(res.headers.get("Content-Length")) || 0;
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  const reader = res.body?.getReader();
  if (!reader) throw new Error("Download body unavailable");
  let received = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.length;
      options.progress?.(received, total);
    }
    options.signal?.throwIfAborted();
    if (total && received !== total) throw new Error("Download interrupted");
    const objectUrl = URL.createObjectURL(new Blob(chunks));
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = fileName;
    anchor.rel = "noopener";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    // Give mobile browsers time to consume download URL.
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/**
 * Fetch a file as a blob using the `Authorization: Bearer <token>` header
 * (never the URL) and return an object URL. The caller MUST revoke the
 * returned URL on cleanup/unmount to avoid leaks. See `useFileObjectUrl`.
 * `target` names the machine. It defaults to the active route.
 */
export async function fetchFileObjectUrl(
  path: string,
  signal?: AbortSignal,
  target = machineId(),
): Promise<string> {
  const token = getStoredToken();
  // oxlint-disable-next-line no-restricted-globals -- sanctioned file preview path, token stays in the header.
  const res = await fetch(getFileUrl(path, false, target), {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    signal,
  });
  if (!res.ok) {
    throw new Error(`Failed to load file (${res.status})`);
  }
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

/**
 * A `/file` URL the browser loads by itself, for a video, an audio element
 * or a PDF frame. Those cannot send the bearer header, so the URL carries
 * a ticket for this one file instead, minted here with the bearer and good
 * for about fifteen minutes. The server answers Range requests on it, so
 * playback starts before the whole file is down and seeks freely.
 */
export async function fetchFileStreamUrl(
  path: string,
  target = machineId(),
  signal?: AbortSignal,
): Promise<string> {
  const httpBase = resolveRelayHttpBase();
  if (!httpBase) throw new FilesUnavailableError();
  const token = getStoredToken();
  // oxlint-disable-next-line no-restricted-globals -- sanctioned ticket request, token stays in the header.
  const res = await fetch(`${httpBase}/file/ticket`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(target === "local" ? { path } : { path, machine: target }),
    signal,
  });
  if (!res.ok) throw new Error(`Failed to open file (${res.status})`);
  const { ticket } = FileTicketSchema.parse(await res.json());
  return `${getFileUrl(path, false, target)}&ticket=${encodeURIComponent(ticket)}`;
}
