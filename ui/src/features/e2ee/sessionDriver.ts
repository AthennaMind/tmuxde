import { type ClientMessage, ServerMessage, serialize } from "@/protocol";
import { type Bytes, utf8, wipe } from "./bytes";
import { Channel, type Frame, FrameKind, SealError, parseFrame } from "./frame";
import {
  type HelloResult,
  type InitiatorHandshake,
  type ReplyResult,
  type SealSession,
  createHello,
  deriveHubPsk,
} from "./handshake";
import type { Keystore } from "./keystore";
import { OrderedQueue } from "./record";
import type { HybridKeyPair } from "./xwing";

// One relay socket, sealed. Channel H runs first, then channel N:
//   1. H hello in hub mode with psk_hub from AUTH_TOKEN, reply, our confirm,
//      the hub's confirm. The hub then sends auth:success and server:info.
//   2. N hello in device mode with the pinned node key, or pair mode while
//      pairing. Sockets for machine "hub" carry H only.
// Ready means every channel of this socket is open. Inbound frames and
// outbound messages each run through one ordered queue, so the order on
// the wire is the order of calls.

/** Sockets with this machine ID carry channel H only. */
export const HUB_MACHINE = "hub";

export type SealChannelName = "hub" | "node";

/** Client messages the hub answers itself. The rest go to the node. */
export function clientChannel(type: ClientMessage["type"]): SealChannelName {
  return type === "ping" || type === "hub:request" || type.startsWith("dictation:")
    ? "hub"
    : "node";
}

const HUB_SERVER_TYPES: ReadonlySet<string> = new Set([
  "auth:success",
  "server:info",
  "pong",
  "settings:changed",
  "hub:result",
]);

/**
 * Whether a server message type may arrive on a channel. Hub types arrive on
 * H only, node types on N only. Errors come from both.
 */
export function serverTypeAllowed(type: string, channel: SealChannelName): boolean {
  if (type === "error") return true;
  const hubType = HUB_SERVER_TYPES.has(type) || type.startsWith("dictation:");
  return hubType === (channel === "hub");
}

/**
 * Why a socket ended. Trust kinds and auth are final. Busy and protocol
 * allow a retry with backoff. Bad code happens only while pairing. Device
 * key means the stored device key no longer reads back.
 */
export type FailureKind =
  | "device-key"
  | "auth"
  | "unpaired"
  | "unknown-device"
  | "key-changed"
  | "version"
  | "busy"
  | "unsupported"
  | "bad-code"
  | "protocol";

export interface DriverFailure {
  kind: FailureKind;
  error: SealError;
}

export interface PairMode {
  /** Four characters from the pair code. */
  codeId: string;
  /** psk_pair. The driver keeps its own copy. */
  psk: Uint8Array;
}

export interface SessionDriverOptions {
  /** Pin key: a machine ID, "local" for the server's own node, or "hub". */
  machineId: string;
  authToken: string;
  /** Needed for device mode. Hub sockets and pairing do not read it. */
  keystore?: Keystore;
  /** Runs pair mode on N instead of device mode. */
  pair?: PairMode;
  /** Writes one binary frame to the socket. */
  send(frame: Bytes): void;
  /** Every channel of this socket is open. */
  onReady(): void;
  /** One decoded, valid server message and the channel it came on. */
  onMessage(message: ServerMessage, channel: SealChannelName): void;
  /** Pair mode only. Parsed JSON from N after both confirms. */
  onPairMessage?(value: unknown): void;
  /** Fatal. The caller closes the socket. Called at most once. */
  onFailure(failure: DriverFailure): void;
}

type Stage = "idle" | "reply" | "confirm" | "open";

interface ChannelState {
  stage: Stage;
  handshake: InitiatorHandshake | undefined;
  session: SealSession | undefined;
}

const decoder = new TextDecoder();

function protocolError(message: string): SealError {
  return new SealError("malformed", message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Maps an error to the failure the caller acts on. */
function classify(error: unknown, channel: SealChannelName | undefined): DriverFailure {
  if (error instanceof DOMException && error.name === "NotSupportedError") {
    return {
      kind: "unsupported",
      error: new SealError("unsupported", "WebCrypto lacks X25519", { cause: error }),
    };
  }
  if (!(error instanceof SealError)) {
    return {
      kind: "protocol",
      error: new SealError("closed", "seal layer failed", { cause: error }),
    };
  }
  const reason = error.reason;
  if (reason === "version") return { kind: "version", error };
  if (reason === "busy") return { kind: "busy", error };
  if (reason === "unsupported") return { kind: "unsupported", error };
  if (reason === "device-key") return { kind: "device-key", error };
  if (channel === "hub") {
    // A failed hub confirm means the token does not match.
    if (reason === "auth" || reason === "confirm") return { kind: "auth", error };
    return { kind: "protocol", error };
  }
  if (channel === "node") {
    if (reason === "unpaired") return { kind: "unpaired", error };
    if (reason === "unknown-device") return { kind: "unknown-device", error };
    if (reason === "node-key") return { kind: "key-changed", error };
    if (reason === "bad-code") return { kind: "bad-code", error };
  }
  return { kind: "protocol", error };
}

/** Rethrows outside the queue, so a failing handler does not end the socket. */
function rethrowLater(error: unknown): void {
  queueMicrotask(() => {
    throw error;
  });
}

export class SessionDriver {
  readonly machineId: string;
  readonly #options: SessionDriverOptions;
  readonly #inbound = new OrderedQueue();
  readonly #outbound = new OrderedQueue();
  readonly #hub: ChannelState = { stage: "idle", handshake: undefined, session: undefined };
  readonly #node: ChannelState = { stage: "idle", handshake: undefined, session: undefined };
  #device: HybridKeyPair | undefined;
  #pairPsk: Bytes | undefined;
  #started = false;
  #ready = false;
  #done = false;

  constructor(options: SessionDriverOptions) {
    this.machineId = options.machineId;
    this.#options = options;
    this.#pairPsk = options.pair ? new Uint8Array(options.pair.psk) : undefined;
  }

  get ready(): boolean {
    return this.#ready;
  }

  /** True once failed or closed. Nothing more is sent or delivered. */
  get done(): boolean {
    return this.#done;
  }

  get #hubOnly(): boolean {
    return this.machineId === HUB_MACHINE;
  }

  /** Sends the H hello. Call once the socket is open. */
  start(): void {
    if (this.#started || this.#done) return;
    this.#started = true;
    void this.#inbound.run(() => this.#guard("hub", () => this.#startHub()));
  }

  /** Takes one WebSocket message. A text message ends the socket. */
  receive(data: ArrayBuffer | Uint8Array | string): void {
    if (this.#done) return;
    if (typeof data === "string") {
      this.#fail({ kind: "protocol", error: protocolError("text frame on a sealed socket") });
      return;
    }
    // A copy, so later changes by the caller cannot reach the queue.
    const bytes = new Uint8Array(data);
    void this.#inbound.run(() => this.#process(bytes));
  }

  /**
   * Seals one message on its channel. Returns false when it cannot go out:
   * not ready, already done, or a node message on a hub socket.
   */
  send(message: ClientMessage): boolean {
    if (!this.#ready || this.#done || this.#options.pair) return false;
    const channel = clientChannel(message.type);
    const session = channel === "hub" ? this.#hub.session : this.#node.session;
    if (!session) return false;
    this.#seal(session, utf8(serialize(message)), channel);
    return true;
  }

  /** Pair mode only. Seals one JSON value on N. */
  sendPair(value: Record<string, unknown>): boolean {
    const session = this.#node.session;
    if (!this.#ready || this.#done || !this.#options.pair || !session) return false;
    this.#seal(session, utf8(JSON.stringify(value)), "node");
    return true;
  }

  /**
   * Resolves once every frame received so far is handled. A peer often
   * sends an alert or a last message right before it closes, so callers
   * wait for this before they act on the close.
   */
  drained(): Promise<void> {
    return this.#inbound.run(() => undefined);
  }

  /** Wipes every key. Safe to call more than once. */
  close(): void {
    this.#done = true;
    this.#dispose();
  }

  #seal(session: SealSession, plaintext: Bytes, channel: SealChannelName): void {
    void this.#outbound.run(async () => {
      if (this.#done) return;
      let frame: Bytes;
      try {
        frame = await session.sealer.seal(plaintext);
      } catch (error) {
        // Too large for one frame. The message is dropped, nothing else.
        if (error instanceof SealError && error.reason === "limit") return;
        this.#fail(classify(error, channel));
        return;
      } finally {
        wipe(plaintext);
      }
      if (!this.#done) this.#options.send(frame);
    });
  }

  /** Handshake frames share the outbound queue with sealed messages. */
  #write(frame: Bytes): void {
    void this.#outbound.run(() => {
      if (!this.#done) this.#options.send(frame);
    });
  }

  async #guard(channel: SealChannelName | undefined, task: () => Promise<void>): Promise<void> {
    if (this.#done) return;
    try {
      await task();
    } catch (error) {
      this.#fail(classify(error, channel));
    }
  }

  async #startHub(): Promise<void> {
    const psk = await deriveHubPsk(this.#options.authToken);
    try {
      const { hello, state } = await createHello({ mode: "hub", psk });
      if (this.#done) {
        state.dispose();
        return;
      }
      this.#hub.handshake = state;
      this.#hub.stage = "reply";
      this.#write(hello);
    } finally {
      wipe(psk);
    }
  }

  async #startNode(): Promise<void> {
    if (this.#hubOnly) {
      this.#becomeReady();
      return;
    }
    const pair = this.#options.pair;
    let result: HelloResult;
    if (pair && this.#pairPsk) {
      result = await createHello({ mode: "pair", codeId: pair.codeId, psk: this.#pairPsk });
      wipe(this.#pairPsk);
      this.#pairPsk = undefined;
    } else {
      const keystore = this.#options.keystore;
      if (!keystore) throw new SealError("closed", "device mode needs a keystore");
      const pin = await keystore.pin(this.machineId);
      // No pin: report unpaired without asking the node.
      if (!pin) throw new SealError("unpaired", "no pinned node key for this machine");
      const device = await keystore.deviceKey();
      if (this.#done) {
        wipe(device.privateKey.mlkemSeed);
        return;
      }
      // Kept until the reply is handled, then wiped.
      this.#device = device;
      result = await createHello({ mode: "device", nodePublicKey: pin.publicKey, device });
    }
    if (this.#done) {
      result.state.dispose();
      return;
    }
    this.#node.handshake = result.state;
    this.#node.stage = "reply";
    this.#write(result.hello);
  }

  #becomeReady(): void {
    if (this.#done || this.#ready) return;
    this.#ready = true;
    try {
      this.#options.onReady();
    } catch (error) {
      rethrowLater(error);
    }
  }

  async #process(bytes: Bytes): Promise<void> {
    if (this.#done) return;
    let frame: Frame;
    try {
      frame = parseFrame(bytes);
    } catch (error) {
      this.#fail(classify(error, undefined));
      return;
    }
    if (frame.channel === Channel.hub) {
      await this.#guard("hub", () => this.#onHub(frame));
    } else if (frame.channel === Channel.node) {
      await this.#guard("node", () => this.#onNode(frame));
    } else {
      this.#fail({ kind: "protocol", error: protocolError("frame on an unknown channel") });
    }
  }

  async #onHub(frame: Frame): Promise<void> {
    const hub = this.#hub;
    switch (hub.stage) {
      case "reply": {
        const handshake = hub.handshake;
        if (!handshake) throw protocolError("no hub handshake");
        const { confirm } = await handshake.onReply(frame.bytes);
        hub.stage = "confirm";
        this.#write(confirm);
        return;
      }
      case "confirm": {
        const handshake = hub.handshake;
        if (!handshake) throw protocolError("no hub handshake");
        hub.handshake = undefined;
        hub.session = await handshake.onConfirm(frame.bytes);
        hub.stage = "open";
        if (this.#done) return;
        // The hub forwards N frames only after this point.
        await this.#guard("node", () => this.#startNode());
        return;
      }
      case "open": {
        // Alerts count only before keys exist.
        if (frame.kind !== FrameKind.data) throw protocolError("hub frame after keys");
        const session = hub.session;
        if (!session) throw protocolError("no hub session");
        this.#deliver(await session.opener.open(frame), "hub");
        return;
      }
      default:
        throw protocolError("hub frame before hello");
    }
  }

  async #onNode(frame: Frame): Promise<void> {
    const node = this.#node;
    switch (node.stage) {
      case "reply": {
        const handshake = node.handshake;
        if (!handshake) throw protocolError("no node handshake");
        let result: ReplyResult;
        try {
          result = await handshake.onReply(frame.bytes);
        } finally {
          this.#dropDevice();
        }
        this.#write(result.confirm);
        if (result.session) {
          node.handshake = undefined;
          node.session = result.session;
          node.stage = "open";
          this.#becomeReady();
        } else {
          node.stage = "confirm";
        }
        return;
      }
      case "confirm": {
        const handshake = node.handshake;
        if (!handshake) throw protocolError("no node handshake");
        node.handshake = undefined;
        node.session = await handshake.onConfirm(frame.bytes);
        node.stage = "open";
        this.#becomeReady();
        return;
      }
      case "open": {
        if (frame.kind !== FrameKind.data) throw protocolError("node frame after keys");
        const session = node.session;
        if (!session) throw protocolError("no node session");
        const plaintext = await session.opener.open(frame);
        if (this.#options.pair) this.#deliverPair(plaintext);
        else this.#deliver(plaintext, "node");
        return;
      }
      default:
        throw protocolError("node frame before hello");
    }
  }

  #deliver(plaintext: Bytes, channel: SealChannelName): void {
    let value: unknown;
    try {
      value = JSON.parse(decoder.decode(plaintext));
    } catch {
      // Unreadable messages are dropped, as before sealing.
      return;
    }
    if (!isRecord(value) || typeof value.type !== "string") return;
    if (!serverTypeAllowed(value.type, channel)) {
      throw protocolError(`${value.type} arrived on the wrong channel`);
    }
    const parsed = ServerMessage.safeParse(value);
    if (!parsed.success || this.#done) return;
    try {
      this.#options.onMessage(parsed.data, channel);
    } catch (error) {
      rethrowLater(error);
    }
  }

  #deliverPair(plaintext: Bytes): void {
    let value: unknown;
    try {
      value = JSON.parse(decoder.decode(plaintext));
    } catch {
      throw protocolError("pair message is not JSON");
    }
    try {
      this.#options.onPairMessage?.(value);
    } catch (error) {
      rethrowLater(error);
    }
  }

  #fail(failure: DriverFailure): void {
    if (this.#done) return;
    this.#done = true;
    this.#dispose();
    this.#options.onFailure(failure);
  }

  #dropDevice(): void {
    if (this.#device) wipe(this.#device.privateKey.mlkemSeed);
    this.#device = undefined;
  }

  #dispose(): void {
    this.#ready = false;
    this.#dropDevice();
    wipe(this.#pairPsk);
    this.#pairPsk = undefined;
    for (const state of [this.#hub, this.#node]) {
      state.handshake?.dispose();
      state.handshake = undefined;
      state.session?.close();
      state.session = undefined;
    }
  }
}
