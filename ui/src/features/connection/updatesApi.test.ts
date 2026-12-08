import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClientMessage, ServerMessage } from "@/protocol";
import { type HubLink, HubRequestError, HubRequester } from "./hubSocket";
import { cancelUpdate, checkForUpdates, getUpdateStatus, startUpdate } from "./updatesApi";

type Status = HubLink["status"];
type Request = Extract<ClientMessage, { type: "hub:request" }>;

/**
 * A fake hub socket behind the real request helper. `respond` answers each
 * request, or returns undefined to leave it waiting.
 */
const hub = vi.hoisted(() => ({
  requester: undefined as unknown,
  sent: [] as unknown[],
}));

vi.mock("./hubSocket", async (importOriginal) => {
  const original = await importOriginal<typeof import("./hubSocket")>();
  return {
    ...original,
    hubRequest: (...args: Parameters<typeof original.hubRequest>) =>
      (hub.requester as InstanceType<typeof original.HubRequester>).request(...args),
  };
});

const status = { components: [], snapshot: null, job: null };
const job = {
  id: "request",
  snapshot: "snapshot",
  version: "v1",
  created: "2026-12-07T09:31:00Z",
  active: true,
  items: [],
};

let respond: (request: Request) => ServerMessage | undefined;
let linkStatus: Status;
const messageHandlers = new Set<(message: ServerMessage) => void>();
const statusHandlers = new Set<(status: Status) => void>();

const link: HubLink = {
  get status() {
    return linkStatus;
  },
  send(message) {
    hub.sent.push(message);
    const answer = respond(message as Request);
    if (answer) queueMicrotask(() => messageHandlers.forEach((handler) => handler(answer)));
  },
  onMessage(handler) {
    messageHandlers.add(handler);
    return () => messageHandlers.delete(handler);
  },
  onStatusChange(handler) {
    statusHandlers.add(handler);
    return () => statusHandlers.delete(handler);
  },
};

function ok(request: Request, result: object): ServerMessage {
  return { type: "hub:result", requestId: request.requestId, ok: true, result } as ServerMessage;
}

const sent = () => hub.sent as Request[];

beforeEach(() => {
  linkStatus = "connected";
  hub.sent = [];
  respond = (request) => {
    switch (request.op) {
      case "updates:start":
        return ok(request, { op: request.op, job });
      default:
        return ok(request, { op: request.op, status });
    }
  };
  const requester = new HubRequester();
  requester.attach(link);
  hub.requester = requester;
});

afterEach(() => {
  (hub.requester as HubRequester).detach();
  messageHandlers.clear();
  statusHandlers.clear();
});

describe("manual update requests", () => {
  it("reads local status without release check or install", async () => {
    expect(await getUpdateStatus()).toEqual(status);
    expect(sent().map((request) => request.op)).toEqual(["updates:status"]);
  });

  it("checks only through explicit check call", async () => {
    expect(sent()).toHaveLength(0);
    expect(await checkForUpdates()).toEqual(status);
    expect(sent().map((request) => request.op)).toEqual(["updates:check"]);
  });

  it("starts with the selection and returns the job", async () => {
    expect(await startUpdate("request", "snapshot", ["laptop", "server"])).toEqual(job);
    expect(sent()[0]).toMatchObject({
      op: "updates:start",
      id: "request",
      snapshot: "snapshot",
      targets: ["laptop", "server"],
    });
  });

  it("cancels the named job", async () => {
    expect(await cancelUpdate("request")).toEqual(status);
    expect(sent()[0]).toMatchObject({ op: "updates:cancel", id: "request" });
  });

  it("never sends an install again after a lost answer", async () => {
    respond = () => undefined;
    const done = startUpdate("request", "snapshot", ["server"]).catch((error: unknown) => error);
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    linkStatus = "reconnecting";
    statusHandlers.forEach((handler) => handler("reconnecting"));
    const error = await done;
    expect(error).toBeInstanceOf(HubRequestError);
    expect((error as HubRequestError).code).toBe("DISCONNECTED");
    linkStatus = "connected";
    statusHandlers.forEach((handler) => handler("connected"));
    expect(sent()).toHaveLength(1);
  });

  it("passes the hub's refusal on with its message", async () => {
    respond = (request) => ({
      type: "hub:result",
      requestId: request.requestId,
      ok: false,
      error: { code: "REFUSED", message: "another update is running" },
    });
    await expect(startUpdate("request", "snapshot", ["server"])).rejects.toThrow(
      "another update is running",
    );
  });

  it("does not send update actions while disconnected", async () => {
    linkStatus = "reconnecting";
    await expect(checkForUpdates()).rejects.toThrow("Not connected");
    expect(sent()).toHaveLength(0);
  });

  it("rejects duplicate targets before sending", async () => {
    await expect(startUpdate("request", "snapshot", ["speech", "speech"])).rejects.toThrow();
    expect(sent()).toHaveLength(0);
  });
});
