import { describe, expect, it } from "vitest";
import type { ClientMessage, ServerMessage } from "@/protocol";
import { repositoryRequest, type RepositoryClient } from "@/features/repository/repositoryRequest";
import { replaceRequest, type ActiveRequest } from "./replaceRequest";

function fakeClient() {
  const messages = new Set<(message: ServerMessage) => void>();
  const sent: ClientMessage[] = [];
  const client: RepositoryClient = {
    status: "connected",
    send: (message) => {
      sent.push(message);
    },
    onMessage: (handler) => {
      messages.add(handler);
      return () => {
        messages.delete(handler);
      };
    },
    onStatusChange: () => () => {},
  };
  const reply = (message: ServerMessage) => {
    for (const handler of messages) handler(message);
  };
  return { client, sent, messages, reply };
}

function requestId(message: ClientMessage | undefined) {
  if (message?.type !== "repo:request") throw Error("Missing request");
  return message.requestId;
}

describe("replaceRequest", () => {
  it("sends the newest search at once and drops the older answer", async () => {
    const { client, sent, messages, reply } = fakeClient();
    const active: ActiveRequest = { current: null };
    const search = (query: string) =>
      replaceRequest(active, (signal) =>
        repositoryRequest(client, { id: "%1", action: "search", path: "/src", query }, signal),
      );

    const first = search("ma");
    const second = search("main");
    // The second query did not wait for the first answer.
    expect(sent).toHaveLength(2);
    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(false);
    await expect(first.result).rejects.toMatchObject({ name: "AbortError" });
    expect(messages.size).toBe(1);

    // The machine answers the canceled scan. Nobody listens for it.
    reply({
      type: "repo:result",
      requestId: requestId(sent[0]),
      result: { kind: "error", message: "Request canceled" },
    });
    reply({
      type: "repo:result",
      requestId: requestId(sent[1]),
      result: { kind: "search", path: "/src", files: ["main.go"], truncated: false },
    });
    await expect(second.result).resolves.toMatchObject({ files: ["main.go"] });
    expect(messages.size).toBe(0);
  });

  it("keeps the newest request active until a later one replaces it", () => {
    const active: ActiveRequest = { current: null };
    const one = replaceRequest(active, () => new Promise<never>(() => {}));
    expect(active.current?.signal).toBe(one.signal);
    const two = replaceRequest(active, () => new Promise<never>(() => {}));
    expect(one.signal.aborted).toBe(true);
    expect(active.current?.signal).toBe(two.signal);
  });
});
