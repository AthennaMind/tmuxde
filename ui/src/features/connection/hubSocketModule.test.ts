import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClientMessage, ServerMessage } from "@/protocol";
import {
  HUB_SIGNED_OUT,
  HUB_SOCKET_KEY,
  HubRequestError,
  ensureHubSocket,
  hubRequest,
  hubStatus,
  onHubMessage,
  onHubStatus,
  resetHubSocketForTests,
} from "./hubSocket";
import { disconnectAll, get, resetRegistry } from "./relayRegistry";

type Status = "connecting" | "connected" | "reconnecting" | "disconnected";

interface Options {
  url: string;
  token: string;
  machineId: string;
  onMessage(message: ServerMessage): void;
  onStatusChange(status: Status): void;
  onStop(reason: string): void;
}

/** RelayClient stand in. The module under test builds it. */
const fake = vi.hoisted(() => {
  class FakeClient {
    static built: FakeClient[] = [];
    status: Status = "disconnected";
    sent: unknown[] = [];
    connects = 0;
    disconnects = 0;
    readonly messageHandlers = new Set<(message: unknown) => void>();
    readonly statusHandlers = new Set<(status: Status) => void>();
    constructor(readonly options: Options) {
      FakeClient.built.push(this);
    }
    connect() {
      this.connects += 1;
    }
    disconnect() {
      this.disconnects += 1;
      this.setStatus("disconnected");
    }
    reconnectNow() {}
    suspend() {}
    send(message: unknown) {
      this.sent.push(message);
    }
    onMessage(handler: (message: unknown) => void) {
      this.messageHandlers.add(handler);
      return () => this.messageHandlers.delete(handler);
    }
    onStatusChange(handler: (status: Status) => void) {
      this.statusHandlers.add(handler);
      return () => this.statusHandlers.delete(handler);
    }
    setStatus(status: Status) {
      this.status = status;
      this.options.onStatusChange(status);
      for (const handler of this.statusHandlers) handler(status);
    }
    deliver(message: unknown) {
      this.options.onMessage(message as ServerMessage);
      for (const handler of this.messageHandlers) handler(message);
    }
  }
  return {
    FakeClient,
    token: { value: "tok-1" as string | null },
    cleared: [] as string[],
    refused: { count: 0 },
  };
});

vi.mock("./wsClient", () => ({ RelayClient: fake.FakeClient }));
vi.mock("./relayUrl", () => ({
  resolveRelayWsUrl: (id: string) => `wss://hub.test/_relay?machine=${id}`,
}));
vi.mock("./storageKeys", () => ({
  TOKEN_KEY: "tmuxde-token",
  readSelfHostedToken: () => fake.token.value,
  clearStored: (key: string) => {
    fake.cleared.push(key);
    fake.token.value = null;
  },
}));
vi.mock("./tokenRefused", () => ({
  noteTokenRefused: () => {
    fake.refused.count += 1;
  },
}));

const built = () => fake.FakeClient.built;

beforeEach(() => {
  fake.FakeClient.built = [];
  fake.token.value = "tok-1";
  fake.cleared = [];
  fake.refused.count = 0;
  resetRegistry();
  resetHubSocketForTests();
});

afterEach(() => {
  resetHubSocketForTests();
  resetRegistry();
});

describe("the lasting hub socket", () => {
  it("opens nothing without a token and rejects requests", async () => {
    fake.token.value = null;
    expect(ensureHubSocket()).toBeNull();
    const error = await hubRequest({ op: "machines:list" }).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(HubRequestError);
    expect((error as HubRequestError).code).toBe(HUB_SIGNED_OUT);
    expect(built()).toHaveLength(0);
  });

  it("opens one machine=hub socket under the hub key and keeps it", () => {
    const client = ensureHubSocket();
    expect(built()).toHaveLength(1);
    const [first] = built();
    expect(first!.options).toMatchObject({
      url: "wss://hub.test/_relay?machine=hub",
      token: "tok-1",
      machineId: "hub",
    });
    expect(first!.connects).toBe(1);
    expect(get(HUB_SOCKET_KEY)).toBe(client);
    expect(ensureHubSocket()).toBe(client);
    expect(built()).toHaveLength(1);
  });

  it("sends requests on it and fans out status and messages", async () => {
    const statuses: string[] = [];
    const messages: string[] = [];
    const offStatus = onHubStatus((status) => statuses.push(status));
    const offMessage = onHubMessage((message) => messages.push(message.type));
    const done = hubRequest({ op: "machines:list" });
    const [client] = built();
    expect(client!.sent).toHaveLength(0);
    client!.setStatus("connected");
    expect(hubStatus()).toBe("connected");
    const sent = client!.sent[0] as Extract<ClientMessage, { type: "hub:request" }>;
    expect(sent).toMatchObject({ type: "hub:request", op: "machines:list" });
    client!.deliver({ type: "settings:changed", name: "settings", etag: '"e"' });
    client!.deliver({
      type: "hub:result",
      requestId: sent.requestId,
      ok: true,
      result: { op: "machines:list", machines: [] },
    });
    await expect(done).resolves.toEqual({ op: "machines:list", machines: [] });
    expect(statuses).toEqual(["connected"]);
    expect(messages).toEqual(["settings:changed", "hub:result"]);
    offStatus();
    offMessage();
  });

  it("signs out with the registry: pending requests fail and the socket goes", async () => {
    const client = ensureHubSocket() as unknown as InstanceType<typeof fake.FakeClient>;
    client.setStatus("connected");
    const done = hubRequest({ op: "machines:list" });
    disconnectAll();
    const error = await done.then(
      () => undefined,
      (reason: unknown) => reason as HubRequestError,
    );
    expect(error?.code).toBe(HUB_SIGNED_OUT);
    expect(client.disconnects).toBeGreaterThan(0);
    expect(get(HUB_SOCKET_KEY)).toBeNull();
  });

  it("replaces the socket when the token changes", () => {
    const first = ensureHubSocket();
    fake.token.value = "tok-2";
    const second = ensureHubSocket();
    expect(second).not.toBe(first);
    expect(built()).toHaveLength(2);
    expect(built()[0]!.disconnects).toBe(1);
    expect(built()[1]!.options.token).toBe("tok-2");
    expect(get(HUB_SOCKET_KEY)).toBe(second);
  });

  it("keeps the token when the hub refuses it and goes to the login page", () => {
    ensureHubSocket();
    built()[0]!.options.onStop("auth");
    expect(fake.cleared).toEqual([]);
    expect(fake.token.value).toBe("tok-1");
    expect(fake.refused.count).toBe(1);
    built()[0]!.options.onStop("busy");
    expect(fake.refused.count).toBe(1);
  });
});
