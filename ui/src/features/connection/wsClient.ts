import type { ClientMessage, ServerMessage } from "@/protocol";
import { type Keystore, defaultKeystore } from "@/features/e2ee/keystore";
import {
  type MachineTrust,
  isSealSupported,
  onPinChange,
  setMachineTrust,
} from "@/features/e2ee/machineTrust";
import { type DriverFailure, HUB_MACHINE, SessionDriver } from "@/features/e2ee/sessionDriver";
import { relayMachineId } from "./relayUrl";
import { directTransport, type Transport, type TransportFactory } from "./transport";

type MessageHandler = (msg: ServerMessage) => void;
type StatusHandler = (status: "connecting" | "connected" | "reconnecting" | "disconnected") => void;

/**
 * Why a client stopped for good. Auth, trust, version and unsupported stop
 * every client. Busy and protocol stop only clients without reconnect, the
 * others retry with backoff.
 */
export type StopReason =
  | "device-key"
  | "auth"
  | "unpaired"
  | "unknown-device"
  | "key-changed"
  | "version"
  | "unsupported"
  | "busy"
  | "protocol";

type StopHandler = (reason: StopReason) => void;

interface RelayClientOptions {
  /** Ignored when `transport` is supplied. */
  url?: string;
  token: string;
  /**
   * Machine of this socket: its ID, "local" or "hub". Selects the pinned
   * node key. Defaults to the `machine` parameter of `url`.
   */
  machineId?: string;
  /** Transfers cannot resume on a new socket. Default true for workspaces. */
  reconnect?: boolean;
  /**
   * How to reach the server. Defaults to a plain WebSocket at `url`. Tests
   * supply a fake.
   */
  transport?: TransportFactory;
  /** Device key and pins. Defaults to the browser keystore. */
  keystore?: Keystore;
  onMessage?: MessageHandler;
  onStatusChange?: StatusHandler;
  onMessageDropped?: (droppedCount: number) => void;
  onStop?: StopHandler;
}

const MIN_RECONNECT_DELAY = 1000;
const MAX_RECONNECT_DELAY = 30000;
const MAX_PENDING_MESSAGES = 50;
const PING_INTERVAL = 10_000;
/** A ping without a pong for this long marks the socket dead. */
const ZOMBIE_TIMEOUT = 25_000;
const VERSION_RELOAD_KEY = "tmuxde-seal-version-reload";
const VERSION_RELOAD_GAP = 60_000;

/** Only context-free reads may wait for a connection. Mutations are dropped. */
const QUEUE_WHEN_DISCONNECTED: ReadonlySet<ClientMessage["type"]> = new Set([
  "session:list",
  "file:list",
  "file:read",
  "file:stat",
]);

const TRUST_STOPS: ReadonlySet<StopReason> = new Set([
  "unpaired",
  "unknown-device",
  "key-changed",
  "device-key",
]);

function shouldQueue(msg: ClientMessage): boolean {
  return QUEUE_WHEN_DISCONNECTED.has(msg.type);
}

/**
 * The server speaks another seal version, so this page is out of date.
 * Reloads at most once a minute per tab, so a mismatch cannot loop.
 */
function reloadForNewVersion(): void {
  if (typeof window === "undefined") return;
  try {
    const last = Number(window.sessionStorage.getItem(VERSION_RELOAD_KEY)) || 0;
    const now = Date.now();
    if (now - last < VERSION_RELOAD_GAP) return;
    window.sessionStorage.setItem(VERSION_RELOAD_KEY, String(now));
  } catch {
    // Without storage there is no loop guard. Stay on the page.
    return;
  }
  window.location.reload();
}

export class RelayClient {
  private transport: Transport | null = null;
  private driver: SessionDriver | null = null;
  private readonly makeTransport: TransportFactory;
  private token: string;
  readonly machineId: string;
  private readonly keystore: Keystore | undefined;
  private readonly reconnect: boolean;
  private messageHandlers: Set<MessageHandler> = new Set();
  private statusHandlers: Set<StatusHandler> = new Set();
  private stopHandlers: Set<StopHandler> = new Set();
  private reconnectDelay = MIN_RECONNECT_DELAY;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private intentionalClose = false;
  private _status: "connecting" | "connected" | "reconnecting" | "disconnected" = "disconnected";
  private _latency: number | null = null;
  private _reconnectCount = 0;
  private _stopReason: StopReason | null = null;
  /**
   * When the oldest unanswered ping went out, or null when every ping has
   * its pong. Zombie detection times this, not the time since the last
   * pong: a hidden tab runs the ping timer once a minute, so the last pong
   * is always a minute old there while the socket is fine.
   */
  private pingSentAt: number | null = null;
  // #12: Queue messages while disconnected
  private pendingMessages: ClientMessage[] = [];
  /** True between connect() and either both channels open or a close. */
  private connecting = false;
  /**
   * auth:success comes on H before N opens. It and every message after it
   * wait until the client is connected, so handlers see them in the old
   * order and only when they can send. Null while nothing is held.
   */
  private held: ServerMessage[] | null = null;
  private unwatchPins: (() => void) | null = null;
  private onMessageDroppedHandler: ((droppedCount: number) => void) | null = null;

  constructor(options: RelayClientOptions) {
    if (!options.transport && !options.url) {
      throw new Error("RelayClient needs either a url or a transport");
    }
    this.makeTransport = options.transport ?? directTransport(options.url!);
    this.token = options.token;
    this.machineId = options.machineId ?? relayMachineId(options.url ?? "");
    this.keystore = options.keystore;
    this.reconnect = options.reconnect ?? true;
    if (options.onMessage) this.messageHandlers.add(options.onMessage);
    if (options.onStatusChange) this.statusHandlers.add(options.onStatusChange);
    if (options.onMessageDropped) this.onMessageDroppedHandler = options.onMessageDropped;
    if (options.onStop) this.stopHandlers.add(options.onStop);
  }

  get status() {
    return this._status;
  }

  get latency() {
    return this._latency;
  }

  get reconnectCount() {
    return this._reconnectCount;
  }

  /** Why the client stopped for good, or null while it may still connect. */
  get stopReason(): StopReason | null {
    return this._stopReason;
  }

  private setStatus(status: typeof this._status) {
    this._status = status;
    for (const handler of this.statusHandlers) {
      handler(status);
    }
  }

  connect(): void {
    // Always clear a pending reconnect timer first so a queued reconnect can't
    // fire a second connect() and open a parallel socket (e.g. the `online`
    // event handler and a scheduled reconnect racing each other).
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    // Guard: if a transport is already connecting or open, don't open another.
    // This makes concurrent connect() calls idempotent.
    if (this.connecting) return;

    // Tear down any previous (closing/closed) transport so its stale handlers —
    // especially onClose — can't schedule another reconnect against us or
    // deliver messages onto the new connection.
    this.teardown();

    this.intentionalClose = false;
    this._stopReason = null;
    this.watchPins();
    if (!isSealSupported()) {
      this.stop("unsupported");
      return;
    }
    this.connecting = true;
    this.setStatus(this._reconnectCount > 0 ? "reconnecting" : "connecting");

    const transport = this.makeTransport();
    this.transport = transport;

    transport.connect({
      onOpen: () => {
        if (this.transport !== transport) return;
        this.startDriver(transport);
      },
      onMessage: (data) => {
        if (this.transport === transport) this.driver?.receive(data);
      },
      onClose: () => {
        if (this.transport !== transport) return;
        // An alert or a last message often comes right before the close.
        // Let the driver handle them first.
        const driver = this.driver;
        const closed = () => {
          if (this.transport === transport) this.handleClose();
        };
        if (driver) void driver.drained().then(closed);
        else closed();
      },
    });
  }

  private startDriver(transport: Transport): void {
    const driver: SessionDriver = new SessionDriver({
      machineId: this.machineId,
      authToken: this.token,
      keystore: this.machineId === HUB_MACHINE ? undefined : (this.keystore ?? defaultKeystore()),
      send: (frame) => transport.send(frame),
      onReady: () => {
        if (this.driver === driver) this.handleReady();
      },
      onMessage: (msg) => {
        if (this.driver === driver) this.handleMessage(msg, driver);
      },
      onFailure: (failure) => {
        if (this.driver === driver) this.handleFailure(failure);
      },
    });
    this.driver = driver;
    driver.start();
  }

  private handleReady(): void {
    this.connecting = false;
    this.setStatus("connected");
    this.reconnectDelay = MIN_RECONNECT_DELAY;
    this._reconnectCount = 0;
    if (this.machineId !== HUB_MACHINE) setMachineTrust(this.machineId, "paired");
    this.startPing();
    this.flushPendingMessages();
    const held = this.held ?? [];
    this.held = null;
    for (const msg of held) this.deliver(msg);
  }

  private handleMessage(msg: ServerMessage, driver: SessionDriver): void {
    // Errors before auth:success, such as MACHINE_OFFLINE, pass at once.
    if (!driver.ready && (this.held || msg.type === "auth:success")) {
      (this.held ??= []).push(msg);
      return;
    }
    this.deliver(msg);
  }

  private deliver(msg: ServerMessage): void {
    if (msg.type === "pong") {
      this._latency = Date.now() - msg.timestamp;
      this.pingSentAt = null;
    }

    for (const handler of this.messageHandlers) {
      handler(msg);
    }
  }

  private handleFailure(failure: DriverFailure): void {
    switch (failure.kind) {
      case "auth":
      case "version":
        this.stop(failure.kind);
        if (failure.kind === "version") reloadForNewVersion();
        return;
      case "unpaired":
      case "unknown-device":
      case "key-changed":
      case "device-key":
      case "unsupported":
        this.markTrust(failure.kind);
        this.stop(failure.kind);
        return;
      default:
        if (this.reconnect) {
          this.dropConnection();
        } else {
          this.stop(failure.kind === "busy" ? "busy" : "protocol");
        }
    }
  }

  private markTrust(trust: MachineTrust): void {
    if (this.machineId !== HUB_MACHINE) setMachineTrust(this.machineId, trust);
  }

  private handleClose(): void {
    this.teardownDriver();
    this.connecting = false;
    this.stopPing();
    if (!this.intentionalClose && this.reconnect) {
      this.setStatus("reconnecting");
      this.scheduleReconnect();
    } else {
      this.setStatus("disconnected");
    }
  }

  /**
   * End the client for a reason no retry can fix. Status handlers see
   * "disconnected" after the stop handlers ran. Only a pin change brings a
   * client back from a trust stop.
   */
  private stop(reason: StopReason): void {
    this.intentionalClose = true;
    this.connecting = false;
    this.stopPing();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.teardown();
    this._stopReason = reason;
    for (const handler of this.stopHandlers) handler(reason);
    this.setStatus("disconnected");
  }

  disconnect(): void {
    this.intentionalClose = true;
    this.connecting = false;
    this.stopPing();
    this.unwatchPins?.();
    this.unwatchPins = null;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    // Transports detach their handlers on close. Merely closing the underlying
    // socket would leave an orphan whose late onClose still runs and re-emits a
    // status — enough to knock a freshly reconnected client back to
    // "reconnecting", after which send() silently queues forever.
    this.teardown();
    this.setStatus("disconnected");
  }

  /**
   * Drop the socket because the network went away, and wait for it.
   *
   * Unlike `disconnect()` this is not the end of the client. Nothing retries
   * while offline, and `reconnectNow()` brings it back once the network or
   * the tab returns. A client already closed on purpose stays closed.
   */
  suspend(): void {
    this.connecting = false;
    this.stopPing();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.teardown();
    this.setStatus("disconnected");
  }

  send(msg: ClientMessage): void {
    // Only send once both channels are open (status === "connected"). The
    // socket is open well before that, while the handshakes run.
    if (this.transport?.isOpen && this._status === "connected" && this.driver?.ready) {
      this.driver.send(msg);
      return;
    }
    if (!shouldQueue(msg)) return;
    this.pendingMessages.push(msg);
    if (this.pendingMessages.length > MAX_PENDING_MESSAGES) {
      const dropped = this.pendingMessages.length - MAX_PENDING_MESSAGES;
      this.pendingMessages.splice(0, dropped);
      // Report how many were actually discarded — this used to pass the
      // post-trim queue length, so the toast always said "50".
      this.onMessageDroppedHandler?.(dropped);
    }
  }

  /**
   * Try again right now, on a fresh ladder.
   *
   * For the moments when something outside the client knows more than the
   * backoff does — the network came back, or the user returned to the tab.
   * Plain `connect()` is not enough on its own: it cancels the pending timer
   * but leaves `reconnectDelay` wherever the ladder had climbed to, so the
   * *next* failure resumes at thirty seconds and the user is back to waiting
   * out a timer that no longer describes the situation.
   */
  reconnectNow(): void {
    if (this.intentionalClose) return;
    this.reconnectDelay = MIN_RECONNECT_DELAY;
    this.connect();
  }

  onMessage(handler: MessageHandler): () => void {
    this.messageHandlers.add(handler);
    return () => this.messageHandlers.delete(handler);
  }

  onStatusChange(handler: StatusHandler): () => void {
    this.statusHandlers.add(handler);
    return () => this.statusHandlers.delete(handler);
  }

  onStop(handler: StopHandler): () => void {
    this.stopHandlers.add(handler);
    return () => this.stopHandlers.delete(handler);
  }

  /**
   * Reconnect when this machine's pin changes or a retry asks. Pairing or
   * a retry revives a client stopped for trust. A connected client
   * reconnects with the new pin. Transfer and login sockets never
   * reconnect.
   */
  private watchPins(): void {
    if (this.unwatchPins || !this.reconnect || this.machineId === HUB_MACHINE) return;
    this.unwatchPins = onPinChange(this.machineId, () => {
      if (this.intentionalClose && !(this._stopReason && TRUST_STOPS.has(this._stopReason))) {
        return;
      }
      this.connecting = false;
      this.stopPing();
      this.teardown();
      this.reconnectDelay = MIN_RECONNECT_DELAY;
      this.connect();
    });
  }

  private teardownDriver(): void {
    this.driver?.close();
    this.driver = null;
    this.held = null;
  }

  private teardown(): void {
    this.teardownDriver();
    this.transport?.close();
    this.transport = null;
  }

  private scheduleReconnect(): void {
    if (this.intentionalClose) return;

    this._reconnectCount++;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, this.reconnectDelay);

    this.reconnectDelay = Math.min(this.reconnectDelay * 2, MAX_RECONNECT_DELAY);
  }

  private startPing(): void {
    // Idempotent. A second ready on one socket must not leak an interval.
    this.stopPing();
    this.pingSentAt = null;
    this.pingTimer = setInterval(() => {
      const now = Date.now();
      // Zombie detection. A ping unanswered for more than 25s means a dead
      // socket. A late timer alone proves nothing: reconnecting a hidden tab
      // every minute re-attached its tmux client, and tmux then resized the
      // window to that client while the user watched another one.
      if (this.pingSentAt !== null && now - this.pingSentAt > ZOMBIE_TIMEOUT) {
        this.dropConnection();
        return;
      }
      // Close if send buffer is backed up (>1MB)
      if (this.transport && this.transport.bufferedAmount > 1_048_576) {
        this.dropConnection();
        return;
      }
      this.pingSentAt ??= now;
      this.send({ type: "ping", timestamp: now });
    }, PING_INTERVAL);
  }

  /**
   * Kill the current connection so the reconnect path picks it up. The
   * transport detaches its own handlers, so this synthesises the close the
   * client would otherwise wait for.
   */
  private dropConnection(): void {
    this.teardown();
    this.connecting = false;
    this.stopPing();
    this.setStatus("reconnecting");
    this.scheduleReconnect();
  }

  private stopPing(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private flushPendingMessages(): void {
    const messages = this.pendingMessages.splice(0);
    for (const msg of messages) {
      this.send(msg);
    }
  }
}
