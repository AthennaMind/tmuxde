import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ClientMessage, type ServerMessage, USER_DOCUMENT_MAX_BYTES } from "@/protocol";
import { HUB_SIGNED_OUT, type HubLink, HubRequestError, HubRequester } from "./hubSocket";
import { getUserDocument, putUserDocument } from "./userDocumentsApi";

type Status = HubLink["status"];
type Request = Extract<ClientMessage, { type: "hub:request" }>;

/** The real request helper over a fake hub socket. */
const hub = vi.hoisted(() => ({
  requester: undefined as unknown,
  signedIn: true,
}));

vi.mock("./hubSocket", async (importOriginal) => {
  const original = await importOriginal<typeof import("./hubSocket")>();
  return {
    ...original,
    hubRequest: (...args: Parameters<typeof original.hubRequest>) =>
      hub.signedIn
        ? (hub.requester as InstanceType<typeof original.HubRequester>).request(...args)
        : Promise.reject(new original.HubRequestError(original.HUB_SIGNED_OUT, "Not signed in")),
  };
});

let respond: (request: Request) => ServerMessage | undefined;
let linkStatus: Status;
let sent: Request[];
const messageHandlers = new Set<(message: ServerMessage) => void>();
const statusHandlers = new Set<(status: Status) => void>();

const link: HubLink = {
  get status() {
    return linkStatus;
  },
  send(message) {
    sent.push(message as Request);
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

function setStatus(status: Status): void {
  linkStatus = status;
  statusHandlers.forEach((handler) => handler(status));
}

function failWith(code: string, message: string) {
  respond = (request) => ({
    type: "hub:result",
    requestId: request.requestId,
    ok: false,
    error: { code, message },
  });
}

beforeEach(() => {
  hub.signedIn = true;
  linkStatus = "connected";
  sent = [];
  respond = (request) => {
    if (request.op === "document:get") {
      return {
        type: "hub:result",
        requestId: request.requestId,
        ok: true,
        result: {
          op: "document:get",
          name: request.name,
          text: '{"files.wrapLines": true}',
          etag: '"abc"',
        },
      };
    }
    if (request.op === "document:put") {
      return {
        type: "hub:result",
        requestId: request.requestId,
        ok: true,
        result: { op: "document:put", name: request.name, etag: '"new"' },
      };
    }
    return undefined;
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

describe("getUserDocument", () => {
  it("reads text and etag with document:get", async () => {
    expect(await getUserDocument("settings")).toEqual({
      kind: "ok",
      text: '{"files.wrapLines": true}',
      etag: '"abc"',
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: "hub:request", op: "document:get", name: "settings" });
    expect(JSON.stringify(sent[0])).not.toContain("token");
  });

  it("waits for the hub socket and reads again after a drop", async () => {
    setStatus("reconnecting");
    respond = () => undefined;
    const done = getUserDocument("keybindings");
    expect(sent).toHaveLength(0);
    setStatus("connected");
    expect(sent).toHaveLength(1);
    setStatus("reconnecting");
    respond = (request) => ({
      type: "hub:result",
      requestId: request.requestId,
      ok: true,
      result: { op: "document:get", name: "keybindings", text: "[]", etag: '"k"' },
    });
    setStatus("connected");
    expect(await done).toEqual({ kind: "ok", text: "[]", etag: '"k"' });
    expect(sent).toHaveLength(2);
  });

  it.each([
    ["NOT_FOUND", "Unknown document", { kind: "notFound" }],
    [
      "UNAVAILABLE",
      "Settings unavailable",
      { kind: "network", message: "Settings unavailable", code: "UNAVAILABLE" },
    ],
  ])("maps %s", async (code, message, expected) => {
    failWith(code, message);
    expect(await getUserDocument("keybindings")).toEqual(expected);
  });

  it("maps a timeout to network without throwing", async () => {
    vi.useFakeTimers();
    try {
      respond = () => undefined;
      const done = getUserDocument("settings");
      vi.advanceTimersByTime(15_000);
      expect(await done).toMatchObject({ kind: "network", code: "TIMEOUT" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not call the hub without a token", async () => {
    hub.signedIn = false;
    expect(await getUserDocument("settings")).toEqual({ kind: "unauthorized" });
    expect(sent).toHaveLength(0);
  });
});

describe("putUserDocument", () => {
  it("sends the text with ifMatch and returns the new etag", async () => {
    expect(await putUserDocument("keybindings", "[]", '"old"')).toEqual({
      kind: "ok",
      text: "[]",
      etag: '"new"',
    });
    expect(sent[0]).toMatchObject({
      op: "document:put",
      name: "keybindings",
      ifMatch: '"old"',
      text: "[]",
    });
  });

  it("hands the save to the socket before it returns", async () => {
    const pending = putUserDocument("settings", "{}", '"old"');
    hub.signedIn = false;
    expect(sent).toHaveLength(1);
    expect(await pending).toMatchObject({ kind: "ok" });
  });

  it("refuses a document over the size limit without sending it", async () => {
    const big = `{"a.b": "${"x".repeat(USER_DOCUMENT_MAX_BYTES)}"}`;
    expect(await putUserDocument("settings", big, "*")).toEqual({ kind: "tooLarge" });
    expect(sent).toHaveLength(0);
  });

  it("never sends a save again after the socket dropped", async () => {
    respond = () => undefined;
    const done = putUserDocument("settings", "{}", '"old"');
    setStatus("reconnecting");
    setStatus("connected");
    expect(await done).toMatchObject({ kind: "network", code: "DISCONNECTED" });
    expect(sent).toHaveLength(1);
  });

  it.each([
    ["STALE", "Document changed", { kind: "conflict" }],
    ["TOO_LARGE", "Document too large", { kind: "tooLarge" }],
    ["INVALID_DOCUMENT", "Invalid document", { kind: "invalid", message: "Invalid document" }],
    ["INVALID_REQUEST", "ifMatch required", { kind: "invalid", message: "ifMatch required" }],
    [HUB_SIGNED_OUT, "Not signed in", { kind: "unauthorized" }],
    [
      "INTERNAL",
      "Request failed",
      { kind: "network", message: "Request failed", code: "INTERNAL" },
    ],
  ])("maps %s", async (code, message, expected) => {
    failWith(code, message);
    expect(await putUserDocument("settings", "{}", "*")).toEqual(expected);
  });

  it("keeps errors typed", () => {
    expect(new HubRequestError("STALE", "x")).toBeInstanceOf(Error);
  });
});
