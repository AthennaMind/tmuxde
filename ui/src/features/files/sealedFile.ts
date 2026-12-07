import type { ClientMessage, ServerMessage } from "@/protocol";
import { hubRequest } from "@/features/connection/hubSocket";
import * as registry from "@/features/connection/relayRegistry";
import { resolveRelayHttpBase } from "@/features/connection/relayUrl";

/**
 * Sealed file reads, browser side.
 *
 * The browser opens a file with `file:open` on the machine's sealed socket
 * and gets a random file ID and a file key. The hub serves the sealed bytes
 * at `/file?machine=<id>&id=<fileId>&ticket=<ticket>`, with a ticket from
 * the `file:ticket` hub request. The URL names no path and carries no
 * token, and the hub never sees the key. A file ID lives as long as the
 * socket that opened it, or until `file:close`.
 *
 * Nothing here calls fetch. fileUrl.ts reads the bytes.
 */

/** How long `file:open` may take, connection wait included. */
export const FILE_OPEN_TIMEOUT_MS = 15_000;
/** A cached ticket is used again only with this much life left. */
const TICKET_REUSE_MS = 120_000;
/**
 * How long the browser counts a ticket as valid, from the moment the hub's
 * answer arrived. The hub gives a ticket 10 minutes. Its `expires` is by
 * the hub clock, which may differ from this one, so it is not used.
 */
export const TICKET_LIFE_MS = 8 * 60_000;

/**
 * Thrown when the current connection has no HTTP route to the server.
 * Not retryable, so the UI says so plainly.
 */
export class FilesUnavailableError extends Error {
  constructor() {
    super("Files are not available on this connection.");
    this.name = "FilesUnavailableError";
  }
}

/** A failed `file:open`. `code` is the node's error code or one of ours. */
export class FileOpenError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "FileOpenError";
  }
}

export const FILE_OFFLINE = "OFFLINE";
export const FILE_TIMEOUT = "TIMEOUT";
export const FILE_DISCONNECTED = "DISCONNECTED";
export const FILE_ABORTED = "ABORTED";

type LinkStatus = "connecting" | "connected" | "reconnecting" | "disconnected";

/** What a file open needs from a socket. RelayClient has it. */
export interface FileLink {
  readonly status: LinkStatus;
  send(message: ClientMessage): void;
  onMessage(handler: (message: ServerMessage) => void): () => void;
  onStatusChange(handler: (status: LinkStatus) => void): () => void;
}

/**
 * The sealed socket of a machine: the workspace socket when the workspace
 * shows that machine, else the machine's inventory socket. A connected one
 * wins.
 */
export function fileLinkFor(target: string): FileLink | null {
  const links = [registry.get(target), registry.get(`inventory:${target}`)];
  return links.find((link) => link?.status === "connected") ?? links.find(Boolean) ?? null;
}

/** One file opened on a node. */
export interface OpenedFile {
  readonly target: string;
  readonly path: string;
  /** 32 lower case hex characters. */
  readonly fileId: string;
  /** Standard base64 of 32 bytes. */
  readonly key: string;
  /** Plaintext size in bytes. */
  readonly size: number;
  /** False once the socket that opened it dropped or the file was closed. */
  readonly alive: boolean;
  /** Sends `file:close` once. Safe to call again. */
  close(): void;
}

/** An open file and a URL for its sealed bytes. */
export interface SealedFile extends OpenedFile {
  /** Sealed `/file` URL. */
  readonly url: string;
  /** End of the ticket's life by this browser's clock, Unix milliseconds. */
  readonly validUntil: number;
  /** A fresh URL for the same file ID, for playback that outlives a ticket. */
  renew(signal?: AbortSignal): Promise<{ url: string; validUntil: number }>;
}

/** Node error codes that answer a file request. */
const FILE_ERROR_CODES = new Set(["ACCESS_DENIED", "HANDLER_ERROR"]);

function answersFileOpen(code: string): boolean {
  return FILE_ERROR_CODES.has(code) || code.startsWith("FILE") || code.includes("TOO_MANY");
}

type OpenedMessage = Extract<ServerMessage, { type: "file:opened" }>;

interface Waiter {
  path: string;
  resolve(message: OpenedMessage): void;
  reject(error: FileOpenError): void;
}

/** How long an abandoned open waits for its answer, to close that file. */
const LATE_ANSWER_MS = 60_000;

interface LinkWaiters {
  list: Waiter[];
  stop(): void;
}

const waiting = new WeakMap<FileLink, LinkWaiters>();

function removeWaiter(link: FileLink, waiter: Waiter): void {
  const entry = waiting.get(link);
  if (!entry) return;
  const at = entry.list.indexOf(waiter);
  if (at >= 0) entry.list.splice(at, 1);
  if (entry.list.length) return;
  entry.stop();
  waiting.delete(link);
}

/**
 * Matches answers to opens on one socket. `file:opened` names its path,
 * as `file:content` does. An `error` carries no request, so a file error
 * fails the oldest open. A dropped socket fails them all, since file IDs
 * die with it.
 */
function addWaiter(link: FileLink, waiter: Waiter): void {
  let entry = waiting.get(link);
  if (!entry) {
    const list: Waiter[] = [];
    const offMessage = link.onMessage((message) => {
      if (message.type === "file:opened") {
        const match = list.find((item) => item.path === message.path);
        if (!match) return;
        removeWaiter(link, match);
        match.resolve(message);
      } else if (message.type === "error" && answersFileOpen(message.code)) {
        const first = list[0];
        if (!first) return;
        removeWaiter(link, first);
        first.reject(new FileOpenError(message.code, message.message));
      }
    });
    const offStatus = link.onStatusChange((status) => {
      if (status === "connected") return;
      const dropped = list.splice(0);
      waiting.get(link)?.stop();
      waiting.delete(link);
      for (const item of dropped) {
        item.reject(new FileOpenError(FILE_DISCONNECTED, "Connection lost while opening the file"));
      }
    });
    entry = {
      list,
      stop: () => {
        offMessage();
        offStatus();
      },
    };
    waiting.set(link, entry);
  }
  entry.list.push(waiter);
}

/**
 * The caller gave up, but the node may still answer. A late `file:opened`
 * names a file nobody reads, so it is closed at once.
 */
function abandon(link: FileLink, waiter: Waiter): void {
  const timer = setTimeout(() => removeWaiter(link, waiter), LATE_ANSWER_MS);
  waiter.resolve = (message) => {
    clearTimeout(timer);
    link.send({ type: "file:close", fileId: message.fileId });
  };
  waiter.reject = () => clearTimeout(timer);
}

/** Resolves once link is connected. */
function whenConnected(link: FileLink, signal: AbortSignal): Promise<void> {
  if (link.status === "connected") return Promise.resolve();
  return new Promise((resolve, reject) => {
    const done = () => {
      off();
      signal.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      done();
      reject(signal.reason);
    };
    const off = link.onStatusChange((status) => {
      if (status !== "connected") return;
      done();
      resolve();
    });
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Aborts on the caller's signal or after the open timeout. */
function openSignal(signal: AbortSignal | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(FILE_OPEN_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function openFailure(signal: AbortSignal, caller: AbortSignal | undefined): FileOpenError {
  return caller?.aborted
    ? new FileOpenError(FILE_ABORTED, "Cancelled")
    : new FileOpenError(FILE_TIMEOUT, "The machine did not open the file in time");
}

export interface OpenOptions {
  signal?: AbortSignal;
  /** The socket to use. Defaults to `fileLinkFor(target)`. */
  link?: FileLink | null;
}

/** Opens path on machine target. Rejects with FileOpenError. */
export async function openFile(
  path: string,
  target: string,
  options: OpenOptions = {},
): Promise<OpenedFile> {
  const link = options.link === undefined ? fileLinkFor(target) : options.link;
  if (!link) throw new FileOpenError(FILE_OFFLINE, "This machine is not connected");
  const signal = openSignal(options.signal);
  try {
    await whenConnected(link, signal);
  } catch {
    throw openFailure(signal, options.signal);
  }
  const opened = await new Promise<OpenedMessage>((resolve, reject) => {
    const onAbort = () => {
      abandon(link, waiter);
      reject(openFailure(signal, options.signal));
    };
    const waiter: Waiter = {
      path,
      resolve: (message) => {
        signal.removeEventListener("abort", onAbort);
        resolve(message);
      },
      reject: (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    };
    if (signal.aborted) {
      reject(openFailure(signal, options.signal));
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    addWaiter(link, waiter);
    link.send({ type: "file:open", path });
  });
  return trackFile(link, target, path, opened);
}

function trackFile(
  link: FileLink,
  target: string,
  path: string,
  opened: OpenedMessage,
): OpenedFile {
  let alive = link.status === "connected";
  const offStatus = link.onStatusChange((status) => {
    if (status !== "connected") stop();
  });
  function stop() {
    alive = false;
    offStatus();
  }
  return {
    target,
    path,
    fileId: opened.fileId,
    key: opened.key,
    size: opened.size,
    get alive() {
      return alive;
    },
    close() {
      if (!alive) return;
      stop();
      link.send({ type: "file:close", fileId: opened.fileId });
    },
  };
}

interface Ticket {
  ticket: string;
  /** Receipt time plus TICKET_LIFE_MS, by this browser's clock. */
  validUntil: number;
}

const tickets = new Map<string, Ticket>();
const ticketRequests = new Map<string, Promise<Ticket>>();

// Sign out drops cached tickets with the sockets.
registry.onDisconnectAll(() => {
  tickets.clear();
  ticketRequests.clear();
});

function raceSignal<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/**
 * A `/file` ticket for machine target. A ticket covers every file of the
 * machine until it expires, so one with enough life left is used again.
 * `fresh` skips the cache, for a renewal.
 */
export function fileTicket(
  target: string,
  options: { signal?: AbortSignal; fresh?: boolean } = {},
): Promise<Ticket> {
  const cached = tickets.get(target);
  if (!options.fresh && cached && cached.validUntil - Date.now() > TICKET_REUSE_MS) {
    return Promise.resolve(cached);
  }
  let request = ticketRequests.get(target);
  if (!request) {
    request = hubRequest({ op: "file:ticket", machine: target })
      .then(({ ticket }) => {
        const fresh = { ticket, validUntil: Date.now() + TICKET_LIFE_MS };
        tickets.set(target, fresh);
        return fresh;
      })
      .finally(() => ticketRequests.delete(target));
    ticketRequests.set(target, request);
  }
  return raceSignal(request, options.signal);
}

/**
 * Drops the cached ticket of target after the hub refused it. A hub
 * restart voids every ticket, whatever its age.
 */
export function forgetFileTicket(target: string): void {
  tickets.delete(target);
}

/** The sealed `/file` URL of an open file. */
export function sealedFileUrl(target: string, fileId: string, ticket: string): string {
  const base = resolveRelayHttpBase();
  if (!base) throw new FilesUnavailableError();
  const params = new URLSearchParams({ machine: target, id: fileId, ticket });
  return `${base}/file?${params.toString()}`;
}

/** Opens path on target and gets a ticket for it, both at once. */
export async function openSealedFile(
  path: string,
  target: string,
  options: OpenOptions = {},
): Promise<SealedFile> {
  if (!resolveRelayHttpBase()) throw new FilesUnavailableError();
  const link = options.link === undefined ? fileLinkFor(target) : options.link;
  if (!link) throw new FileOpenError(FILE_OFFLINE, "This machine is not connected");
  const opening = openFile(path, target, { ...options, link });
  const ticketing = fileTicket(target, { signal: options.signal });
  const [file, ticket] = await Promise.allSettled([opening, ticketing]);
  if (file.status === "rejected") throw file.reason;
  if (ticket.status === "rejected") {
    file.value.close();
    throw ticket.reason;
  }
  const opened = file.value;
  return {
    target: opened.target,
    path: opened.path,
    fileId: opened.fileId,
    key: opened.key,
    size: opened.size,
    get alive() {
      return opened.alive;
    },
    close: () => opened.close(),
    url: sealedFileUrl(target, opened.fileId, ticket.value.ticket),
    validUntil: ticket.value.validUntil,
    async renew(signal?: AbortSignal) {
      const next = await fileTicket(target, { signal, fresh: true });
      return {
        url: sealedFileUrl(target, opened.fileId, next.ticket),
        validUntil: next.validUntil,
      };
    },
  };
}

/** Test seam. Forgets cached tickets. */
export function resetFileTicketsForTests(): void {
  tickets.clear();
  ticketRequests.clear();
}
