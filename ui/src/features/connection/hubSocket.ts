import type {
  ClientMessage,
  HubOp,
  HubRequestMessage,
  HubResultFor,
  ServerMessage,
} from "@/protocol";
import * as registry from "./relayRegistry";
import { resolveRelayWsUrl } from "./relayUrl";
import { TOKEN_KEY, clearStored, readSelfHostedToken } from "./storageKeys";
import { RelayClient } from "./wsClient";

/**
 * The lasting hub socket and hub requests.
 *
 * One `machine=hub` socket per page carries channel H only. It opens on the
 * first use while a token exists and stays open, with reconnect, until sign
 * out. It lives in the relay registry under `HUB_SOCKET_KEY`. Machine
 * inventory, user documents and updates travel on it as `hub:request` and
 * `hub:result`, so no browser request carries `AUTH_TOKEN` over HTTP.
 * `settings:changed` broadcasts reach the app through it, see
 * `onHubMessage`.
 *
 * `hubRequest` returns a promise per request. It times out, rejects when
 * the socket drops and never sends a change twice. Reads that were in
 * flight go out again on the next socket. Each operation has a policy
 * below, so a new operation fails to compile until it gets one.
 */

/** Registry key of the hub socket. */
export const HUB_SOCKET_KEY = "hub";

/** Codes the helper uses for failures it detects itself. */
export const HUB_DISCONNECTED = "DISCONNECTED";
export const HUB_TIMEOUT = "TIMEOUT";
export const HUB_ABORTED = "ABORTED";
export const HUB_SIGNED_OUT = "SIGNED_OUT";
export const HUB_INVALID_RESPONSE = "INVALID_RESPONSE";

type Status = RelayClient["status"];

/** What the request helper needs from a socket. RelayClient has it. */
export interface HubLink {
  readonly status: Status;
  send(message: ClientMessage): void;
  onMessage(handler: (message: ServerMessage) => void): () => void;
  onStatusChange(handler: (status: Status) => void): () => void;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** A hub request without its envelope: `op` and that operation's fields. */
export type HubRequest = DistributiveOmit<HubRequestMessage, "type" | "requestId">;
export type HubRequestFor<O extends HubOp> = Extract<HubRequest, { op: O }>;

export interface HubRequestOptions {
  signal?: AbortSignal;
  /** Overrides the operation's timeout. */
  timeoutMs?: number;
}

export class HubRequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "HubRequestError";
  }
}

interface Policy {
  /** Wait for a connection before the first send, within the timeout. */
  wait: boolean;
  /** Send again on the next socket when the socket drops before the answer. Reads only. */
  retry: boolean;
  timeoutMs: number;
}

/**
 * Per operation rules. Changes never retry: a change in flight when the
 * socket drops rejects with `DISCONNECTED` and its outcome is unknown. A
 * document save waits for a connection, since it was never sent and a
 * later save is safe. Update actions are explicit clicks and fail at once
 * while offline.
 */
const POLICIES: Record<HubOp, Policy> = {
  "machines:list": { wait: true, retry: true, timeoutMs: 15_000 },
  "document:get": { wait: true, retry: true, timeoutMs: 15_000 },
  "document:put": { wait: true, retry: false, timeoutMs: 15_000 },
  "updates:status": { wait: true, retry: true, timeoutMs: 30_000 },
  "updates:job": { wait: true, retry: true, timeoutMs: 30_000 },
  "updates:check": { wait: false, retry: false, timeoutMs: 60_000 },
  "updates:start": { wait: false, retry: false, timeoutMs: 60_000 },
  "updates:cancel": { wait: false, retry: false, timeoutMs: 30_000 },
  "file:ticket": { wait: true, retry: true, timeoutMs: 15_000 },
};

interface Pending {
  message: HubRequestMessage;
  policy: Policy;
  sent: boolean;
  resolve(result: unknown): void;
  reject(error: HubRequestError): void;
}

let sequence = 0;

function nextRequestId(): string {
  sequence += 1;
  return `h${Date.now().toString(36)}-${sequence}`;
}

/** Matches requests and results on one link at a time. */
export class HubRequester {
  #link: HubLink | null = null;
  #unlink: (() => void) | null = null;
  readonly #pending = new Map<string, Pending>();

  /** Use `link` from now on. Unsent reads go out once it is connected. */
  attach(link: HubLink): void {
    this.#unlink?.();
    this.#link = link;
    const offMessage = link.onMessage((message) => this.#receive(message));
    const offStatus = link.onStatusChange((status) => this.#status(status));
    this.#unlink = () => {
      offMessage();
      offStatus();
    };
    this.#status(link.status);
  }

  /** Stop using the link and reject every request with `code`. */
  detach(code = HUB_DISCONNECTED, message = "Hub connection closed"): void {
    this.#unlink?.();
    this.#unlink = null;
    this.#link = null;
    for (const [id, pending] of this.#pending) {
      this.#settle(id);
      pending.reject(new HubRequestError(code, message));
    }
  }

  /** Requests that wait for an answer. */
  get pendingCount(): number {
    return this.#pending.size;
  }

  request<O extends HubOp>(
    request: HubRequestFor<O>,
    options: HubRequestOptions = {},
  ): Promise<HubResultFor<O>> {
    const policy = POLICIES[request.op];
    return new Promise<HubResultFor<O>>((resolve, reject) => {
      const { signal } = options;
      if (signal?.aborted) {
        reject(new HubRequestError(HUB_ABORTED, "Request cancelled"));
        return;
      }
      const connected = this.#link?.status === "connected";
      if (!connected && !policy.wait) {
        reject(new HubRequestError(HUB_DISCONNECTED, "Not connected to the server"));
        return;
      }
      const requestId = nextRequestId();
      const message = { ...request, type: "hub:request", requestId } as HubRequestMessage;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      const fail = (code: string, text: string) => {
        if (!this.#settle(requestId)) return;
        cleanup();
        reject(new HubRequestError(code, text));
      };
      const onAbort = () => fail(HUB_ABORTED, "Request cancelled");
      timer = setTimeout(
        () => fail(HUB_TIMEOUT, "The server did not answer in time"),
        options.timeoutMs ?? policy.timeoutMs,
      );
      signal?.addEventListener("abort", onAbort, { once: true });
      this.#pending.set(requestId, {
        message,
        policy,
        sent: false,
        resolve: (result) => {
          cleanup();
          resolve(result as HubResultFor<O>);
        },
        reject: (error) => {
          cleanup();
          reject(error);
        },
      });
      if (connected) this.#send(requestId);
    });
  }

  #send(requestId: string): void {
    const pending = this.#pending.get(requestId);
    if (!pending || pending.sent || !this.#link) return;
    pending.sent = true;
    this.#link.send(pending.message);
  }

  /** Removes a request. False when it was already settled. */
  #settle(requestId: string): boolean {
    return this.#pending.delete(requestId);
  }

  #status(status: Status): void {
    if (status === "connected") {
      for (const id of this.#pending.keys()) this.#send(id);
      return;
    }
    for (const [id, pending] of this.#pending) {
      if (!pending.sent) continue;
      if (pending.policy.retry) {
        // The answer died with the socket. A read goes out again.
        pending.sent = false;
        continue;
      }
      this.#settle(id);
      pending.reject(
        new HubRequestError(HUB_DISCONNECTED, "Connection lost before the server answered"),
      );
    }
  }

  #receive(message: ServerMessage): void {
    if (message.type !== "hub:result") return;
    const pending = this.#pending.get(message.requestId);
    // A late answer after a timeout or an abort.
    if (!pending || !pending.sent) return;
    this.#settle(message.requestId);
    if (!message.ok) {
      pending.reject(new HubRequestError(message.error.code, message.error.message));
      return;
    }
    if (message.result.op !== pending.message.op) {
      pending.reject(
        new HubRequestError(HUB_INVALID_RESPONSE, "The server answered another operation"),
      );
      return;
    }
    pending.resolve(message.result);
  }
}

const requester = new HubRequester();
const statusHandlers = new Set<(status: Status) => void>();
const messageHandlers = new Set<(message: ServerMessage) => void>();
let held: { client: RelayClient; token: string } | null = null;
let windowListeners = false;

function forget(): void {
  requester.detach(HUB_SIGNED_OUT, "Signed out");
  if (held) {
    held = null;
    registry.release(HUB_SOCKET_KEY);
  }
}

function listenToWindow(): void {
  if (windowListeners || typeof window === "undefined") return;
  windowListeners = true;
  const client = () => held?.client;
  window.addEventListener("online", () => {
    const current = client();
    if (current && current.status !== "connected") current.reconnectNow();
  });
  window.addEventListener("offline", () => client()?.suspend());
  document.addEventListener("visibilitychange", () => {
    const current = client();
    if (document.visibilityState !== "visible" || !current) return;
    if (current.status === "connected" || current.status === "connecting") return;
    current.reconnectNow();
  });
}

// Sign out closes every socket. The hub socket goes with them, and its
// pending requests fail.
registry.onDisconnectAll(forget);

/**
 * The hub socket, opened on first use while a token exists. Null without a
 * token. A new token replaces the socket.
 */
export function ensureHubSocket(): RelayClient | null {
  const token = readSelfHostedToken();
  if (!token) return null;
  if (held && held.token === token && registry.get(HUB_SOCKET_KEY) === held.client) {
    return held.client;
  }
  if (held) forget();
  listenToWindow();
  const client = registry.acquire(
    HUB_SOCKET_KEY,
    () =>
      new RelayClient({
        url: resolveRelayWsUrl(HUB_SOCKET_KEY),
        token,
        machineId: HUB_SOCKET_KEY,
        onMessage: (message) => {
          for (const handler of messageHandlers) handler(message);
        },
        onStatusChange: (status) => {
          for (const handler of statusHandlers) handler(status);
        },
        onStop: (reason) => {
          if (reason !== "auth") return;
          // The token is no longer valid. Drop it and go to the login page.
          // A full navigation, so every store starts empty there.
          clearStored(TOKEN_KEY);
          if (typeof window !== "undefined") window.location.href = "/login";
        },
      }),
    token,
  );
  held = { client, token };
  requester.attach(client);
  client.connect();
  return client;
}

/** Status of the hub socket. "disconnected" while none is open. */
export function hubStatus(): Status {
  return held?.client.status ?? "disconnected";
}

/** Every status change of the hub socket, across reconnects and token changes. */
export function onHubStatus(handler: (status: Status) => void): () => void {
  statusHandlers.add(handler);
  return () => {
    statusHandlers.delete(handler);
  };
}

/**
 * Every message on the hub socket. Hub broadcasts such as
 * `settings:changed` are handled here only. Machine sockets get them too
 * and leave them alone, so each is applied once.
 */
export function onHubMessage(handler: (message: ServerMessage) => void): () => void {
  messageHandlers.add(handler);
  return () => {
    messageHandlers.delete(handler);
  };
}

/**
 * Ask the hub. Resolves with the result body of the operation. Rejects
 * with `HubRequestError`: the hub's code, or `DISCONNECTED`, `TIMEOUT`,
 * `ABORTED`, `SIGNED_OUT` or `INVALID_RESPONSE`.
 *
 * While the socket is connected the request is handed to it before this
 * returns.
 */
export function hubRequest<O extends HubOp>(
  request: HubRequestFor<O>,
  options?: HubRequestOptions,
): Promise<HubResultFor<O>> {
  if (!ensureHubSocket()) {
    return Promise.reject(new HubRequestError(HUB_SIGNED_OUT, "Not signed in"));
  }
  return requester.request(request, options);
}

/** Test seam. Forgets the socket without touching the registry. */
export function resetHubSocketForTests(): void {
  requester.detach(HUB_SIGNED_OUT, "Reset");
  held = null;
  statusHandlers.clear();
  messageHandlers.clear();
}
