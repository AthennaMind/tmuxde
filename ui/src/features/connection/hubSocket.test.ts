import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClientMessage, ConnectionState, ServerMessage } from "@/protocol";
import { PeerTransport } from "@/features/e2ee/sealTestPeer";
import {
  HUB_ABORTED,
  HUB_DISCONNECTED,
  HUB_INVALID_RESPONSE,
  HUB_TIMEOUT,
  type HubLink,
  HubRequestError,
  HubRequester,
} from "./hubSocket";
import { RelayClient } from "./wsClient";

type Status = Exclude<ConnectionState, "authenticating">;

/** A hub socket stand in. Tests move its status and deliver its messages. */
class FakeLink implements HubLink {
  status: Status = "disconnected";
  readonly sent: ClientMessage[] = [];
  readonly #messages = new Set<(message: ServerMessage) => void>();
  readonly #statuses = new Set<(status: Status) => void>();

  send(message: ClientMessage): void {
    this.sent.push(message);
  }

  onMessage(handler: (message: ServerMessage) => void): () => void {
    this.#messages.add(handler);
    return () => this.#messages.delete(handler);
  }

  onStatusChange(handler: (status: Status) => void): () => void {
    this.#statuses.add(handler);
    return () => this.#statuses.delete(handler);
  }

  setStatus(status: Status): void {
    this.status = status;
    for (const handler of this.#statuses) handler(status);
  }

  deliver(message: ServerMessage): void {
    for (const handler of this.#messages) handler(message);
  }

  /** Request IDs sent so far, in order. */
  ids(): string[] {
    return this.sent.map((message) => (message.type === "hub:request" ? message.requestId : ""));
  }

  answer(requestId: string, result: unknown): void {
    this.deliver({ type: "hub:result", requestId, ok: true, result } as ServerMessage);
  }

  fail(requestId: string, code: string, message: string): void {
    this.deliver({ type: "hub:result", requestId, ok: false, error: { code, message } });
  }
}

const MACHINES = { op: "machines:list", machines: [] } as const;

async function rejection(promise: Promise<unknown>): Promise<HubRequestError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(HubRequestError);
    return error as HubRequestError;
  }
  throw new Error("request resolved");
}

let link: FakeLink;
let requester: HubRequester;

beforeEach(() => {
  vi.useFakeTimers();
  link = new FakeLink();
  requester = new HubRequester();
  requester.attach(link);
});

afterEach(() => {
  requester.detach();
  vi.useRealTimers();
});

describe("hub requests", () => {
  it("sends at once while connected and resolves with the result body", async () => {
    link.setStatus("connected");
    const done = requester.request({ op: "machines:list" });
    // Handed to the socket before request returned.
    expect(link.sent).toHaveLength(1);
    const [sent] = link.sent;
    expect(sent).toMatchObject({ type: "hub:request", op: "machines:list" });
    link.answer(link.ids()[0]!, MACHINES);
    await expect(done).resolves.toEqual(MACHINES);
    expect(requester.pendingCount).toBe(0);
  });

  it("gives every request its own ID and matches answers out of order", async () => {
    link.setStatus("connected");
    const first = requester.request({ op: "document:get", name: "settings" });
    const second = requester.request({ op: "document:get", name: "keybindings" });
    const [a, b] = link.ids();
    expect(a).not.toBe(b);
    link.answer(b!, { op: "document:get", name: "keybindings", text: "[]", etag: '"k"' });
    link.answer(a!, { op: "document:get", name: "settings", text: "{}", etag: '"s"' });
    await expect(first).resolves.toMatchObject({ name: "settings" });
    await expect(second).resolves.toMatchObject({ name: "keybindings" });
  });

  it("rejects with the hub's code and message", async () => {
    link.setStatus("connected");
    const done = requester.request({
      op: "document:put",
      name: "settings",
      ifMatch: '"old"',
      text: "{}",
    });
    link.fail(link.ids()[0]!, "STALE", "Document changed");
    const error = await rejection(done);
    expect([error.code, error.message]).toEqual(["STALE", "Document changed"]);
  });

  it("rejects an answer for another operation", async () => {
    link.setStatus("connected");
    const done = requester.request({ op: "updates:status" });
    link.answer(link.ids()[0]!, MACHINES);
    expect((await rejection(done)).code).toBe(HUB_INVALID_RESPONSE);
  });

  it("ignores answers it did not ask for", async () => {
    link.setStatus("connected");
    const done = requester.request({ op: "machines:list" });
    link.answer("someone-else", MACHINES);
    link.deliver({ type: "pong", timestamp: 1 });
    expect(requester.pendingCount).toBe(1);
    link.answer(link.ids()[0]!, MACHINES);
    await expect(done).resolves.toEqual(MACHINES);
  });

  it("times out and drops a late answer", async () => {
    link.setStatus("connected");
    const done = requester.request({ op: "machines:list" }, { timeoutMs: 1000 });
    const error = rejection(done);
    vi.advanceTimersByTime(1000);
    expect((await error).code).toBe(HUB_TIMEOUT);
    link.answer(link.ids()[0]!, MACHINES);
    expect(requester.pendingCount).toBe(0);
  });

  it("stops on abort, before and after the send", async () => {
    link.setStatus("connected");
    const before = new AbortController();
    before.abort();
    expect((await rejection(requester.request({ op: "machines:list" }, before))).code).toBe(
      HUB_ABORTED,
    );
    expect(link.sent).toHaveLength(0);

    const after = new AbortController();
    const done = requester.request({ op: "machines:list" }, { signal: after.signal });
    after.abort();
    expect((await rejection(done)).code).toBe(HUB_ABORTED);
    expect(requester.pendingCount).toBe(0);
  });
});

describe("connection loss", () => {
  it("waits for a connection before a read goes out", async () => {
    link.setStatus("reconnecting");
    const done = requester.request({ op: "updates:status" });
    expect(link.sent).toHaveLength(0);
    link.setStatus("connected");
    expect(link.sent).toHaveLength(1);
    link.answer(link.ids()[0]!, {
      op: "updates:status",
      status: { components: [], snapshot: null, job: null },
    });
    await expect(done).resolves.toMatchObject({ op: "updates:status" });
  });

  it("sends a read again on the next socket", async () => {
    link.setStatus("connected");
    const done = requester.request({ op: "machines:list" });
    link.setStatus("reconnecting");
    link.setStatus("connected");
    expect(link.ids()).toHaveLength(2);
    expect(link.ids()[0]).toBe(link.ids()[1]);
    link.answer(link.ids()[1]!, MACHINES);
    await expect(done).resolves.toEqual(MACHINES);
  });

  it("never sends a change again after the socket dropped", async () => {
    link.setStatus("connected");
    const put = requester.request({
      op: "document:put",
      name: "settings",
      ifMatch: "*",
      text: "{}",
    });
    const start = requester.request({
      op: "updates:start",
      id: "job",
      snapshot: "snap",
      targets: ["server"],
    });
    link.setStatus("reconnecting");
    expect((await rejection(put)).code).toBe(HUB_DISCONNECTED);
    expect((await rejection(start)).code).toBe(HUB_DISCONNECTED);
    link.setStatus("connected");
    expect(link.sent).toHaveLength(2);
    expect(requester.pendingCount).toBe(0);
  });

  it("sends a document save that waited for the connection once", async () => {
    link.setStatus("disconnected");
    const put = requester.request({
      op: "document:put",
      name: "settings",
      ifMatch: "*",
      text: "{}",
    });
    expect(link.sent).toHaveLength(0);
    link.setStatus("connected");
    link.setStatus("reconnecting");
    link.setStatus("connected");
    expect(link.sent).toHaveLength(1);
    expect((await rejection(put)).code).toBe(HUB_DISCONNECTED);
  });

  it("refuses update actions while not connected", async () => {
    link.setStatus("reconnecting");
    for (const request of [
      requester.request({ op: "updates:check" }),
      requester.request({ op: "updates:cancel", id: "job" }),
      requester.request({ op: "updates:start", id: "job", snapshot: "snap", targets: ["server"] }),
    ]) {
      expect((await rejection(request)).code).toBe(HUB_DISCONNECTED);
    }
    link.setStatus("connected");
    expect(link.sent).toHaveLength(0);
  });

  it("rejects everything on detach and uses a new link after attach", async () => {
    link.setStatus("connected");
    const done = requester.request({ op: "machines:list" });
    requester.detach("SIGNED_OUT", "Signed out");
    expect((await rejection(done)).code).toBe("SIGNED_OUT");

    const next = new FakeLink();
    next.status = "connected";
    requester.attach(next);
    const again = requester.request({ op: "machines:list" });
    expect(next.sent).toHaveLength(1);
    link.answer(next.ids()[0]!, MACHINES);
    expect(requester.pendingCount).toBe(1);
    next.answer(next.ids()[0]!, MACHINES);
    await expect(again).resolves.toEqual(MACHINES);
  });
});

describe("over a sealed hub socket", () => {
  it("sends hub:request on H and takes hub:result from H", async () => {
    vi.useRealTimers();
    PeerTransport.instances = [];
    const client = new RelayClient({
      token: "t0ken",
      machineId: "hub",
      transport: () => new PeerTransport(() => ({ authToken: "t0ken" }), true),
    });
    const sealed = new HubRequester();
    sealed.attach(client);
    try {
      client.connect();
      await vi.waitFor(() => expect(client.status).toBe("connected"));
      const done = sealed.request({ op: "machines:list" });
      const peer = PeerTransport.instances[0]!.peer!;
      await vi.waitFor(() => expect(peer.types("hub")).toContain("hub:request"));
      const request = peer.received.find((message) => message.value.type === "hub:request")!;
      expect(request.channel).toBe("hub");
      expect(request.value).toMatchObject({ op: "machines:list" });
      await peer.sendHub({
        type: "hub:result",
        requestId: request.value.requestId,
        ok: true,
        result: MACHINES,
      });
      await expect(done).resolves.toEqual(MACHINES);
    } finally {
      sealed.detach();
      client.disconnect();
    }
  });
});
