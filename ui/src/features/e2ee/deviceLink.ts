import type { ClientMessage, ServerMessage } from "@/protocol";
import { type DeviceInfo, DeviceName, type NodeKeyInfo } from "@/protocol/devices";
import { onDisconnectAll } from "@/features/connection/relayRegistry";
import { resolveRelayWsUrl } from "@/features/connection/relayUrl";
import { readSelfHostedToken } from "@/features/connection/storageKeys";
import { RelayClient, type StopReason } from "@/features/connection/wsClient";
import { OrderedQueue } from "./record";

// Device management talks to the server over its own sealed socket, apart
// from the workspace sockets. Requests run one at a time, so the answer or
// error that comes next belongs to the request in flight. A request whose
// socket drops rejects with DISCONNECTED and never goes out again. The next
// request opens a new socket.

type Status = RelayClient["status"];

/** What a device link needs from a socket. RelayClient has it. */
export interface DeviceSocket {
  readonly status: Status;
  readonly stopReason: StopReason | null;
  connect(): void;
  disconnect(): void;
  send(message: ClientMessage): void;
  onMessage(handler: (message: ServerMessage) => void): () => void;
  onStatusChange(handler: (status: Status) => void): () => void;
  onStop(handler: (reason: StopReason) => void): () => void;
}

export type DeviceSocketFactory = (machineId: string) => DeviceSocket;

/** Codes for failures the link detects itself. Node codes pass as they are. */
export const DEVICE_DISCONNECTED = "DISCONNECTED";
export const DEVICE_TIMEOUT = "TIMEOUT";
export const DEVICE_SIGNED_OUT = "SIGNED_OUT";

const REQUEST_TIMEOUT_MS = 15_000;

export class DeviceError extends Error {
  /**
   * The node's error code, such as DEVICE_NOT_FOUND or BUSY, a code above,
   * or a stop reason of the socket in upper case, such as UNKNOWN_DEVICE.
   */
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "DeviceError";
    this.code = code;
  }
}

function stopError(reason: StopReason): DeviceError {
  return new DeviceError(reason.toUpperCase().replaceAll("-", "_"), `socket stopped: ${reason}`);
}

/** A sealed socket to one machine that never reconnects on its own. */
export function relayDeviceSocket(machineId: string): DeviceSocket {
  const token = readSelfHostedToken();
  if (!token) throw new DeviceError(DEVICE_SIGNED_OUT, "Not signed in");
  return new RelayClient({
    url: resolveRelayWsUrl(machineId),
    token,
    machineId,
    reconnect: false,
  });
}

type Answer<T extends ServerMessage["type"]> = Extract<ServerMessage, { type: T }>;

/** Requests and answers with one machine. */
export class DeviceLink {
  readonly machineId: string;
  readonly #factory: DeviceSocketFactory;
  readonly #timeoutMs: number;
  readonly #queue = new OrderedQueue();
  #socket: DeviceSocket | null = null;
  #closed = false;
  #unwatch: (() => void) | null;

  constructor(
    machineId: string,
    factory: DeviceSocketFactory = relayDeviceSocket,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ) {
    this.machineId = machineId;
    this.#factory = factory;
    this.#timeoutMs = timeoutMs;
    // Sign out ends every socket, this one too.
    this.#unwatch = onDisconnectAll(() => this.close());
  }

  /**
   * Sends one message and resolves with the next message of type `expect`.
   * Rejects with DeviceError on a node error, a stop, a drop or a timeout.
   */
  request<T extends ServerMessage["type"]>(message: ClientMessage, expect: T): Promise<Answer<T>> {
    return this.#queue.run(() => this.#exchange(message, expect));
  }

  /** Closes the socket. Requests in flight reject. */
  close(): void {
    this.#closed = true;
    this.#unwatch?.();
    this.#unwatch = null;
    this.#socket?.disconnect();
    this.#socket = null;
  }

  /** The open socket, or a new one when the last one ended. */
  #current(): DeviceSocket {
    if (this.#closed) throw new DeviceError(DEVICE_DISCONNECTED, "Link closed");
    const socket = this.#socket;
    if (socket && socket.stopReason === null && socket.status !== "disconnected") return socket;
    socket?.disconnect();
    const fresh = this.#factory(this.machineId);
    this.#socket = fresh;
    fresh.connect();
    return fresh;
  }

  #exchange<T extends ServerMessage["type"]>(
    message: ClientMessage,
    expect: T,
  ): Promise<Answer<T>> {
    return new Promise<Answer<T>>((resolve, reject) => {
      let socket: DeviceSocket;
      try {
        socket = this.#current();
      } catch (error) {
        reject(error);
        return;
      }
      let sent = false;
      let hubError: DeviceError | null = null;
      const offs: (() => void)[] = [];
      const timer = setTimeout(() => {
        finish(new DeviceError(DEVICE_TIMEOUT, "The machine did not answer in time"));
        // A late answer must not reach the next request. Drop the socket.
        if (this.#socket === socket) this.#socket = null;
        socket.disconnect();
      }, this.#timeoutMs);
      const finish = (error: DeviceError | null, answer?: Answer<T>) => {
        clearTimeout(timer);
        for (const off of offs.splice(0)) off();
        if (error) reject(error);
        else resolve(answer!);
      };
      const send = () => {
        if (sent) return;
        sent = true;
        socket.send(message);
      };
      offs.push(
        socket.onMessage((msg) => {
          if (msg.type === "error") {
            const error = new DeviceError(msg.code, msg.message);
            // Before the socket is up an error comes from the hub, such as
            // MACHINE_OFFLINE. Report it when the socket ends.
            if (sent) finish(error);
            else hubError = error;
            return;
          }
          if (sent && msg.type === expect) finish(null, msg as Answer<T>);
        }),
        socket.onStop((reason) => finish(hubError ?? stopError(reason))),
        socket.onStatusChange((status) => {
          if (status === "connected") send();
          else if (status === "disconnected" || status === "reconnecting") {
            finish(hubError ?? new DeviceError(DEVICE_DISCONNECTED, "The connection ended"));
          }
        }),
      );
      // connect() can stop at once, such as without WebCrypto.
      if (socket.stopReason !== null) finish(stopError(socket.stopReason));
      else if (socket.status === "connected") send();
      else if (socket.status === "disconnected") {
        finish(new DeviceError(DEVICE_DISCONNECTED, "The connection ended"));
      }
    });
  }
}

/** The paired devices of the link's machine. */
export async function listDevices(link: DeviceLink): Promise<DeviceInfo[]> {
  return (await link.request({ type: "device:list" }, "device:listed")).devices;
}

/** Renames a device. A name the node would refuse fails here with INVALID_NAME. */
export async function renameDevice(
  link: DeviceLink,
  id: string,
  name: string,
): Promise<DeviceInfo[]> {
  const clean = name.trim();
  if (!DeviceName.safeParse(clean).success) {
    throw new DeviceError("INVALID_NAME", "device name is not valid");
  }
  return (await link.request({ type: "device:rename", id, name: clean }, "device:listed")).devices;
}

/** Revokes a device. Revoking this device closes the link's socket after the answer. */
export async function revokeDevice(link: DeviceLink, id: string): Promise<DeviceInfo[]> {
  return (await link.request({ type: "device:revoke", id }, "device:listed")).devices;
}

export async function createPairingCode(
  link: DeviceLink,
): Promise<{ code: string; expires: string }> {
  const { code, expires } = await link.request({ type: "pair:create" }, "pair:created");
  return { code, expires };
}

/**
 * The node keys of the agents, as the server lists them. Only the server,
 * machine "local", answers. Agents answer INVALID_MESSAGE.
 */
export async function listNodeKeys(link: DeviceLink): Promise<NodeKeyInfo[]> {
  return (await link.request({ type: "node-key:list" }, "node-key:listed")).keys;
}
