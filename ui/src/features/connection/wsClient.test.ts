import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { ServerMessage } from "@/protocol";
import { Keystore, memoryBackend } from "@/features/e2ee/keystore";
import {
  machineTrust,
  notePinChanged,
  retryMachine,
  useTrustStore,
} from "@/features/e2ee/machineTrust";
import { PeerTransport, type TestPeerOptions } from "@/features/e2ee/sealTestPeer";
import { deviceIdHex, generateKeyPair } from "@/features/e2ee/xwing";
import { Alert } from "@/features/e2ee/frame";
import { RelayClient, type StopReason } from "./wsClient";

/**
 * Each socket is a PeerTransport whose TestPeer plays hub and node with
 * real handshakes. Tests open sockets by hand and wait for the async crypto
 * on real event loop turns. Timers are fake, so backoff and pings move only
 * when a test advances them.
 */

const TOKEN = "t0ken";
let peerOptions: TestPeerOptions;
let keystore: Keystore;

const latest = () => PeerTransport.instances[PeerTransport.instances.length - 1]!;
const peer = () => latest().peer!;

/**
 * Waits on real event loop turns. WebCrypto runs on the thread pool, so a
 * busy machine needs clock time, not a count of turns. Fake timers leave
 * performance alone. The deadline stays under the 5 second test timeout.
 */
async function settle(check: () => boolean): Promise<void> {
  const deadline = performance.now() + 4000;
  while (!check()) {
    if (performance.now() > deadline) throw new Error("condition not met in time");
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** Lets in-flight crypto and frames finish. */
async function drain(): Promise<void> {
  for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve));
  await latest().peer?.idle();
  for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve));
}

type Options = ConstructorParameters<typeof RelayClient>[0];
const clients: RelayClient[] = [];

function makeClient(overrides: Partial<Options> = {}) {
  const client = new RelayClient({
    token: TOKEN,
    machineId: "alpha",
    keystore,
    transport: () => new PeerTransport(() => peerOptions),
    ...overrides,
  });
  clients.push(client);
  return client;
}

async function openLatest(client: RelayClient): Promise<void> {
  latest().open();
  await settle(() => client.status === "connected");
}

/** Client messages the peer received on N, by type. */
const nodeTypes = () => peer().types("node");

beforeEach(async () => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
  PeerTransport.instances = [];
  useTrustStore.setState({ trust: {}, pinRevision: {} });
  keystore = new Keystore(memoryBackend());
  const node = await generateKeyPair();
  await keystore.savePin("alpha", node.publicKey, "Alpha");
  const device = await keystore.devicePublicKey();
  peerOptions = {
    authToken: TOKEN,
    node,
    devices: new Map([[await deviceIdHex(device), device]]),
  };
});

afterEach(() => {
  // Clients watch the pin store, so none may outlive its test.
  for (const client of clients.splice(0)) client.disconnect();
  vi.useRealTimers();
});

describe("sealed connect", () => {
  it("is connected only once H and N are open and sends no token", async () => {
    const statuses: string[] = [];
    const messages: ServerMessage[] = [];
    const client = makeClient({
      onStatusChange: (status) => statuses.push(status),
      onMessage: (msg) => messages.push(msg),
    });
    client.connect();
    expect(client.status).toBe("connecting");
    await openLatest(client);
    expect(statuses).toEqual(["connecting", "connected"]);
    // The node opens N once it has checked the browser confirm.
    await settle(() => peer().nodeOpen);
    // auth:success waited for N and kept its place before server:info.
    expect(messages.map((m) => m.type)).toEqual(["auth:success", "server:info"]);
    expect(machineTrust("alpha")).toBe("paired");
    // Every frame is binary seal data. Nothing on the wire names the token.
    const wire = peer()
      .frames.map((frame) => new TextDecoder().decode(frame.bytes))
      .join("");
    expect(wire).not.toContain(TOKEN);
    client.disconnect();
  });

  it("routes messages by type and measures latency over H", async () => {
    const client = makeClient();
    client.connect();
    await openLatest(client);
    client.send({ type: "session:list" });
    vi.advanceTimersByTime(10_000);
    await settle(() => nodeTypes().length > 0 && peer().types("hub").length > 0);
    await drain();
    expect(peer().types("node")).toEqual(["session:list"]);
    expect(peer().types("hub")).toEqual(["ping"]);
    await settle(() => client.latency !== null);
    client.disconnect();
  });

  it("runs H only for machine hub", async () => {
    const client = makeClient({ machineId: "hub" });
    client.connect();
    await openLatest(client);
    expect(peer().frames.every((frame) => frame.channel === 0)).toBe(true);
    client.disconnect();
  });
});

describe("terminal states", () => {
  it("stops on a bad token without reconnecting", async () => {
    peerOptions.authToken = "other";
    const stops: StopReason[] = [];
    const client = makeClient({ onStop: (reason) => stops.push(reason) });
    client.connect();
    latest().open();
    await settle(() => client.status === "disconnected");
    expect(stops).toEqual(["auth"]);
    expect(client.stopReason).toBe("auth");
    vi.advanceTimersByTime(120_000);
    client.reconnectNow();
    expect(PeerTransport.instances).toHaveLength(1);
  });

  it("stops unpaired without an N hello and comes back after pairing", async () => {
    await keystore.forgetPin("alpha");
    const client = makeClient();
    client.connect();
    latest().open();
    await settle(() => client.stopReason !== null);
    await drain();
    expect(client.stopReason).toBe("unpaired");
    expect(client.status).toBe("disconnected");
    expect(machineTrust("alpha")).toBe("unpaired");
    expect(peer().frames.some((frame) => frame.channel === 1)).toBe(false);
    vi.advanceTimersByTime(120_000);
    expect(PeerTransport.instances).toHaveLength(1);

    // Pairing stores the pin and bumps the revision.
    await keystore.savePin("alpha", peerOptions.node!.publicKey, "Alpha");
    notePinChanged("alpha", "paired");
    expect(PeerTransport.instances).toHaveLength(2);
    await openLatest(client);
    expect(machineTrust("alpha")).toBe("paired");
    client.disconnect();
  });

  it("stops on unknown device and on a changed node key", async () => {
    const stranger = await generateKeyPair();
    peerOptions.devices = new Map([[await deviceIdHex(stranger.publicKey), stranger.publicKey]]);
    const client = makeClient();
    client.connect();
    latest().open();
    await settle(() => client.stopReason !== null);
    expect(client.stopReason).toBe("unknown-device");
    expect(machineTrust("alpha")).toBe("unknown-device");
    // A trust stop never deletes the pin.
    expect(await keystore.pin("alpha")).toBeDefined();

    peerOptions.node = stranger;
    const other = makeClient();
    other.connect();
    latest().open();
    await settle(() => other.stopReason !== null);
    expect(other.stopReason).toBe("key-changed");
    expect(machineTrust("alpha")).toBe("key-changed");
    vi.advanceTimersByTime(120_000);
    expect(PeerTransport.instances).toHaveLength(2);
  });

  it("comes back from unknown device on a retry with the same pin", async () => {
    const device = peerOptions.devices!;
    const stranger = await generateKeyPair();
    peerOptions.devices = new Map([[await deviceIdHex(stranger.publicKey), stranger.publicKey]]);
    const client = makeClient();
    client.connect();
    latest().open();
    await settle(() => client.stopReason !== null);
    expect(client.stopReason).toBe("unknown-device");

    // The node still does not know this browser. The retry changes nothing
    // in the store, so a trust screen stays put and nothing reports again.
    const changes: unknown[] = [];
    const unwatch = useTrustStore.subscribe((state) => changes.push(state.trust));
    retryMachine("alpha");
    expect(PeerTransport.instances).toHaveLength(2);
    expect(machineTrust("alpha")).toBe("unknown-device");
    latest().open();
    await settle(() => client.stopReason !== null);
    expect(client.stopReason).toBe("unknown-device");
    expect(changes).toHaveLength(1);
    unwatch();

    // The server shared this browser by now. The next retry opens.
    peerOptions.devices = device;
    retryMachine("alpha");
    expect(PeerTransport.instances).toHaveLength(3);
    await openLatest(client);
    expect(machineTrust("alpha")).toBe("paired");
    expect(await keystore.pin("alpha")).toBeDefined();
    client.disconnect();
  });

  it("stops on a version alert", async () => {
    peerOptions.hubAlert = Alert.version;
    const client = makeClient();
    client.connect();
    latest().open();
    await settle(() => client.stopReason !== null);
    expect(client.stopReason).toBe("version");
  });

  it("retries busy with backoff, and stops a transfer socket", async () => {
    peerOptions.hubAlert = Alert.busy;
    const client = makeClient();
    client.connect();
    latest().open();
    await settle(() => client.status === "reconnecting");
    expect(client.stopReason).toBeNull();
    vi.advanceTimersByTime(1000);
    expect(PeerTransport.instances).toHaveLength(2);
    client.disconnect();

    const transfer = makeClient({ reconnect: false });
    transfer.connect();
    latest().open();
    await settle(() => transfer.stopReason !== null);
    expect(transfer.stopReason).toBe("busy");
  });
});

describe("channel rules", () => {
  it("closes and reconnects when a hub type arrives on N", async () => {
    const client = makeClient();
    const messages: ServerMessage[] = [];
    client.onMessage((msg) => messages.push(msg));
    client.connect();
    await openLatest(client);
    await peer().sendNode({ type: "settings:changed", name: "settings", etag: "x" });
    await settle(() => client.status === "reconnecting");
    expect(messages.some((m) => m.type === "settings:changed")).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(PeerTransport.instances).toHaveLength(2);
    client.disconnect();
  });

  it("closes on a text frame", async () => {
    const client = makeClient();
    client.connect();
    await openLatest(client);
    latest().deliverText('{"type":"pong","timestamp":1}');
    await settle(() => client.status === "reconnecting");
    client.disconnect();
  });
});

describe("disconnect", () => {
  it("detaches handlers so the orphaned socket can't clobber the new status", async () => {
    const client = makeClient();
    client.connect();
    const first = latest();
    await openLatest(client);

    // The header's Reconnect button is exactly this pair of calls.
    client.disconnect();
    client.connect();
    const second = latest();
    await openLatest(client);

    expect(second).not.toBe(first);
    // A late server close of the old socket is inert.
    first.serverClose();
    await drain();
    expect(client.status).toBe("connected");
    client.disconnect();
  });
});

describe("suspend", () => {
  it("waits while offline and comes back on reconnectNow", async () => {
    const client = makeClient();
    client.connect();
    const first = latest();
    await openLatest(client);

    client.suspend();
    expect(client.status).toBe("disconnected");
    expect(first.closed).toBe(true);
    // No backoff ladder runs against a network that is gone.
    vi.advanceTimersByTime(60_000);
    expect(PeerTransport.instances).toHaveLength(1);

    client.reconnectNow();
    await openLatest(client);
    expect(PeerTransport.instances).toHaveLength(2);
    client.disconnect();
  });

  it("does not revive a client closed on purpose", async () => {
    const client = makeClient();
    client.connect();
    await openLatest(client);

    client.disconnect();
    client.suspend();
    client.reconnectNow();
    expect(PeerTransport.instances).toHaveLength(1);
    expect(client.status).toBe("disconnected");
  });
});

describe("queue policy", () => {
  it("never replays mutations after machine disconnect", async () => {
    const client = makeClient();
    client.send({ type: "session:create", name: "dev" });
    client.send({ type: "session:kill", name: "dev" });
    client.send({ type: "file:write", path: "/work/file", content: "changed" });
    client.send({ type: "file:delete", path: "/work/file" });
    client.send({ type: "pane:swap", id: "%1", target: "%2" });
    client.send({ type: "pane:join", id: "%1", windowId: "@2", direction: "h" });
    client.send({ type: "pane:break", id: "%1" });
    client.connect();
    await openLatest(client);
    await drain();
    expect(nodeTypes()).toEqual([]);
    client.disconnect();
  });

  it("never replays input typed while disconnected", async () => {
    const client = makeClient();
    client.connect();
    await openLatest(client);

    client.disconnect();
    client.send({ type: "terminal:input", data: "rm -rf /\r" });
    client.send({ type: "terminal:resize", size: { cols: 10, rows: 5 } });
    client.send({
      type: "file:upload",
      path: "/uploads/photo.png",
      content: "YQ==",
      final: false,
      ack: true,
    });

    client.connect();
    await openLatest(client);
    await drain();

    // The ghost keystrokes are gone, which is what makes the "input
    // paused" banner truthful.
    expect(nodeTypes()).toEqual([]);
    client.disconnect();
  });

  it("replays idempotent reads once connected, after the handshakes", async () => {
    const client = makeClient();
    client.send({ type: "session:list" });
    client.send({ type: "file:list", path: "/home" });

    client.connect();
    latest().open();
    // Still in the handshakes: reads wait.
    client.send({ type: "file:stat", path: "/home" });
    await settle(() => client.status === "connected");
    await settle(() => nodeTypes().length >= 3);
    await drain();

    expect(nodeTypes()).toEqual(["session:list", "file:list", "file:stat"]);
    client.disconnect();
  });

  it("reports the number actually dropped, not the queue length", () => {
    const dropped: number[] = [];
    const client = makeClient({ onMessageDropped: (n) => dropped.push(n) });

    for (let i = 0; i < 53; i++) {
      client.send({ type: "session:list" });
    }

    expect(dropped).toEqual([1, 1, 1]);
  });
});

describe("reconnect", () => {
  it("sends no session:attach of its own", async () => {
    // Attach is re-driven by TerminalView's status effect. A queued attach
    // flushed here would race it and respawn the PTY twice.
    const client = makeClient();
    client.connect();
    await openLatest(client);

    client.send({ type: "session:attach", name: "work", capture: true, attachId: "a1" });
    await settle(() => nodeTypes().length > 0);
    expect(nodeTypes()).toEqual(["session:attach"]);

    // Drop the connection and let the backoff timer reconnect.
    latest().serverClose();
    await settle(() => client.status === "reconnecting");
    client.send({ type: "session:attach", name: "work", capture: true });

    vi.advanceTimersByTime(1000);
    await openLatest(client);
    await drain();

    expect(nodeTypes()).toEqual([]);
    client.disconnect();
  });

  it("keeps a single ping interval across reconnects", async () => {
    const client = makeClient();
    client.connect();
    await openLatest(client);
    latest().serverClose();
    await settle(() => client.status === "reconnecting");
    vi.advanceTimersByTime(1000);
    await openLatest(client);

    vi.advanceTimersByTime(10_000);
    await settle(() => peer().types("hub").length > 0);
    await drain();
    expect(peer().types("hub")).toEqual(["ping"]);
    client.disconnect();
  });
});

describe("zombie detection", () => {
  it("drops a socket whose pings go unanswered", async () => {
    const client = makeClient();
    client.connect();
    await openLatest(client);
    // The peer stops answering: its frames never reach the client again.
    const socket = latest();
    socket.peer!.closed = true;

    vi.advanceTimersByTime(30_000);
    await drain();
    expect(socket.closed).toBe(false);

    vi.advanceTimersByTime(10_000);
    expect(socket.closed).toBe(true);
    expect(client.status).toBe("reconnecting");
    client.disconnect();
  });

  it("keeps an answered socket", async () => {
    let pongs = 0;
    const client = makeClient({
      onMessage: (msg) => {
        if (msg.type === "pong") pongs++;
      },
    });
    client.connect();
    await openLatest(client);
    const socket = latest();
    for (let round = 0; round < 6; round++) {
      vi.advanceTimersByTime(10_000);
      // Each ping gets its pong before the clock moves on.
      await settle(() => pongs === round + 1);
    }
    expect(socket.closed).toBe(false);
    expect(client.status).toBe("connected");
    client.disconnect();
  });
});

describe("transfer sockets", () => {
  it("never reconnects after connection loss", async () => {
    const client = makeClient({ reconnect: false });
    client.connect();
    await openLatest(client);
    latest().serverClose();
    await settle(() => client.status === "disconnected");
    vi.advanceTimersByTime(60_000);
    expect(PeerTransport.instances).toHaveLength(1);
    client.disconnect();
  });
});
