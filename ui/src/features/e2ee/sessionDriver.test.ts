import { describe, expect, it } from "vitest";
import type { ServerMessage } from "@/protocol";
import { deviceIdHex, generateKeyPair, type HybridKeyPair } from "./xwing";
import { Alert, Channel, buildAlertFrame } from "./frame";
import { Keystore, memoryBackend } from "./keystore";
import { TestPeer, type TestPeerOptions } from "./sealTestPeer";
import {
  type DriverFailure,
  type SealChannelName,
  SessionDriver,
  clientChannel,
  serverTypeAllowed,
} from "./sessionDriver";

const TOKEN = "token-for-tests";

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 3000; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error("condition not met in time");
}

interface Setup {
  driver: SessionDriver;
  peer: TestPeer;
  ready: () => boolean;
  messages: { message: ServerMessage; channel: SealChannelName }[];
  failures: DriverFailure[];
  peerClosed: () => boolean;
}

function connect(
  peerOptions: TestPeerOptions,
  options: { machineId?: string; token?: string; keystore?: Keystore } = {},
): Setup {
  const messages: Setup["messages"] = [];
  const failures: DriverFailure[] = [];
  let ready = false;
  let closed = false;
  let peer: TestPeer | undefined;
  const driver = new SessionDriver({
    machineId: options.machineId ?? "alpha",
    authToken: options.token ?? TOKEN,
    keystore: options.keystore,
    send: (frame) => void peer?.receive(frame),
    onReady: () => {
      ready = true;
    },
    onMessage: (message, channel) => messages.push({ message, channel }),
    onFailure: (failure) => failures.push(failure),
  });
  peer = new TestPeer(
    peerOptions,
    (frame) => driver.receive(frame.slice().buffer),
    () => {
      closed = true;
    },
  );
  driver.start();
  return { driver, peer, ready: () => ready, messages, failures, peerClosed: () => closed };
}

interface Paired {
  keystore: Keystore;
  node: HybridKeyPair;
  devices: Map<string, Uint8Array>;
}

async function paired(machineId = "alpha"): Promise<Paired> {
  const keystore = new Keystore(memoryBackend());
  const node = await generateKeyPair();
  await keystore.savePin(machineId, node.publicKey, "Alpha");
  const devicePk = await keystore.devicePublicKey();
  const devices = new Map([[await deviceIdHex(devicePk), devicePk]]);
  return { keystore, node, devices };
}

const settled = (setup: Setup) => () => setup.ready() || setup.failures.length > 0;

describe("routing rules", () => {
  it("sends ping and dictation on H and the rest on N", () => {
    expect(clientChannel("ping")).toBe("hub");
    expect(clientChannel("dictation:start")).toBe("hub");
    expect(clientChannel("dictation:audio")).toBe("hub");
    expect(clientChannel("session:list")).toBe("node");
    expect(clientChannel("terminal:input")).toBe("node");
    expect(clientChannel("file:upload")).toBe("node");
  });

  it("allows hub types on H only, node types on N only and errors on both", () => {
    for (const type of [
      "auth:success",
      "server:info",
      "pong",
      "settings:changed",
      "dictation:ready",
      "dictation:text",
      "dictation:done",
      "dictation:error",
    ]) {
      expect(serverTypeAllowed(type, "hub"), type).toBe(true);
      expect(serverTypeAllowed(type, "node"), type).toBe(false);
    }
    for (const type of ["session:list", "terminal:output", "file:op:result", "repo:result"]) {
      expect(serverTypeAllowed(type, "node"), type).toBe(true);
      expect(serverTypeAllowed(type, "hub"), type).toBe(false);
    }
    expect(serverTypeAllowed("error", "hub")).toBe(true);
    expect(serverTypeAllowed("error", "node")).toBe(true);
  });
});

describe("session driver", () => {
  it("opens H, then N in device mode, and tags messages with their channel", async () => {
    const { keystore, node, devices } = await paired();
    const setup = connect({ authToken: TOKEN, node, devices }, { keystore });
    await until(settled(setup));
    expect(setup.failures).toEqual([]);
    expect(setup.ready()).toBe(true);
    // H hello, H confirm, N hello, N confirm, in that order.
    expect(setup.peer.frames.map((frame) => [frame.channel, frame.kind, frame.seq])).toEqual([
      [0, 1, 0],
      [0, 3, 0],
      [1, 1, 0],
      [1, 3, 0],
    ]);
    expect(setup.messages.map((m) => [m.message.type, m.channel])).toEqual([
      ["auth:success", "hub"],
      ["server:info", "hub"],
    ]);

    expect(setup.driver.send({ type: "ping", timestamp: 7 })).toBe(true);
    expect(setup.driver.send({ type: "session:list" })).toBe(true);
    await until(() => setup.peer.received.length === 2);
    await setup.peer.idle();
    expect(setup.peer.received.map((m) => [m.value.type, m.channel])).toEqual([
      ["ping", "hub"],
      ["session:list", "node"],
    ]);
    await until(() => setup.messages.some((m) => m.message.type === "pong"));

    await setup.peer.sendNode({ type: "session:list", sessions: [] });
    await setup.peer.sendNode({ type: "error", code: "HANDLER_ERROR", message: "x" });
    await setup.peer.sendHub({ type: "error", code: "RATE_LIMITED", message: "y" });
    await until(() => setup.messages.length === 6);
    expect(setup.messages.slice(2).map((m) => [m.message.type, m.channel])).toEqual([
      ["pong", "hub"],
      ["session:list", "node"],
      ["error", "node"],
      ["error", "hub"],
    ]);
    expect(setup.failures).toEqual([]);
  });

  it("runs H only for the hub socket", async () => {
    const setup = connect({ authToken: TOKEN }, { machineId: "hub" });
    await until(settled(setup));
    expect(setup.ready()).toBe(true);
    expect(setup.peer.frames.every((frame) => frame.channel === Channel.hub)).toBe(true);
    // A node message has nowhere to go on a hub socket.
    expect(setup.driver.send({ type: "session:list" })).toBe(false);
    expect(setup.driver.send({ type: "ping", timestamp: 1 })).toBe(true);
  });

  it("reports unpaired without an N hello when no pin exists", async () => {
    const node = await generateKeyPair();
    const keystore = new Keystore(memoryBackend());
    const setup = connect({ authToken: TOKEN, node }, { keystore });
    await until(settled(setup));
    expect(setup.failures.map((f) => f.kind)).toEqual(["unpaired"]);
    expect(setup.ready()).toBe(false);
    await setup.peer.idle();
    expect(setup.peer.frames.some((frame) => frame.channel === Channel.node)).toBe(false);
  });

  it("maps node alerts to trust states", async () => {
    const { keystore, node, devices } = await paired();
    const stranger = await generateKeyPair();
    const otherDevices = new Map([[await deviceIdHex(stranger.publicKey), stranger.publicKey]]);

    const unknown = connect({ authToken: TOKEN, node, devices: otherDevices }, { keystore });
    await until(settled(unknown));
    expect(unknown.failures.map((f) => f.kind)).toEqual(["unknown-device"]);
    expect(unknown.failures[0]?.error.alert).toBe(Alert.unknownDevice);

    const empty = connect({ authToken: TOKEN, node, devices: new Map() }, { keystore });
    await until(settled(empty));
    expect(empty.failures.map((f) => f.kind)).toEqual(["unpaired"]);

    const changed = connect({ authToken: TOKEN, node: stranger, devices }, { keystore });
    await until(settled(changed));
    expect(changed.failures.map((f) => f.kind)).toEqual(["key-changed"]);
  });

  it("reports auth for a wrong token", async () => {
    const setup = connect({ authToken: "other-token" }, { machineId: "hub" });
    await until(settled(setup));
    expect(setup.failures.map((f) => f.kind)).toEqual(["auth"]);
    expect(setup.failures[0]?.error.alert).toBe(Alert.auth);
  });

  it("maps hub alerts before keys", async () => {
    const busy = connect({ authToken: TOKEN, hubAlert: Alert.busy }, { machineId: "hub" });
    await until(settled(busy));
    expect(busy.failures.map((f) => f.kind)).toEqual(["busy"]);

    const version = connect({ authToken: TOKEN, hubAlert: Alert.version }, { machineId: "hub" });
    await until(settled(version));
    expect(version.failures.map((f) => f.kind)).toEqual(["version"]);
  });

  it("ignores the meaning of an alert once keys exist", async () => {
    const setup = connect({ authToken: TOKEN }, { machineId: "hub" });
    await until(settled(setup));
    await setup.peer.sendRaw(buildAlertFrame(Channel.hub, Alert.auth));
    await until(() => setup.failures.length > 0);
    expect(setup.failures.map((f) => f.kind)).toEqual(["protocol"]);
  });

  it("closes when a hub type arrives on N", async () => {
    const { keystore, node, devices } = await paired();
    const setup = connect({ authToken: TOKEN, node, devices }, { keystore });
    await until(settled(setup));
    await setup.peer.sendNode({ type: "auth:success", serverVersion: "forged" });
    await until(() => setup.failures.length > 0);
    expect(setup.failures.map((f) => f.kind)).toEqual(["protocol"]);
    expect(setup.messages.filter((m) => m.channel === "node")).toEqual([]);
  });

  it("closes when a node type arrives on H", async () => {
    const { keystore, node, devices } = await paired();
    const setup = connect({ authToken: TOKEN, node, devices }, { keystore });
    await until(settled(setup));
    await setup.peer.sendHub({ type: "session:list", sessions: [] });
    await until(() => setup.failures.length > 0);
    expect(setup.failures.map((f) => f.kind)).toEqual(["protocol"]);
  });

  it("drops messages that fail the schema without closing", async () => {
    const { keystore, node, devices } = await paired();
    const setup = connect({ authToken: TOKEN, node, devices }, { keystore });
    await until(settled(setup));
    await setup.peer.sendNode({ type: "session:list" });
    await setup.peer.sendNode({ type: "session:list", sessions: [] });
    await until(() => setup.messages.length === 3);
    expect(setup.failures).toEqual([]);
  });

  it("refuses a text frame and an N frame on a hub socket", async () => {
    const text = connect({ authToken: TOKEN }, { machineId: "hub" });
    text.driver.receive("{}");
    expect(text.failures.map((f) => f.kind)).toEqual(["protocol"]);

    const hub = connect({ authToken: TOKEN }, { machineId: "hub" });
    await until(settled(hub));
    await hub.peer.sendRaw(buildAlertFrame(Channel.node, Alert.unpaired));
    await until(() => hub.failures.length > 0);
    expect(hub.failures.map((f) => f.kind)).toEqual(["protocol"]);
  });

  it("sends nothing after close", async () => {
    const setup = connect({ authToken: TOKEN }, { machineId: "hub" });
    await until(settled(setup));
    setup.driver.close();
    expect(setup.driver.send({ type: "ping", timestamp: 1 })).toBe(false);
    expect(setup.driver.done).toBe(true);
  });
});
