import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerMessage } from "@/protocol";
import type { NodeKeyInfo } from "@/protocol/devices";
import { toBase64 } from "./bytes";
import { DeviceError, DeviceLink } from "./deviceLink";
import { FakeSocket, autoConnect } from "./fakeDeviceSocket";
import { Keystore, memoryBackend } from "./keystore";
import { machineTrust, useTrustStore } from "./machineTrust";
import { SERVER_MACHINE, syncNodeKeys } from "./nodeKeySync";

function nodeKey(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(1216));
}

function listed(machineId: string, key: Uint8Array, name = machineId): NodeKeyInfo {
  return { machineId, name, publicKey: toBase64(key) };
}

/**
 * A fake server. `keys` is what the next node-key:list gets. Every socket
 * it opens lands in `sockets`.
 */
function fakeServer(keys: () => NodeKeyInfo[] | ServerMessage) {
  const sockets: FakeSocket[] = [];
  const link = (machineId: string) =>
    new DeviceLink(machineId, (id) => {
      const socket = new FakeSocket(id);
      autoConnect(socket);
      socket.answer = (message) => {
        if (message.type !== "node-key:list") return null;
        const answer = keys();
        return Array.isArray(answer) ? { type: "node-key:listed", keys: answer } : answer;
      };
      sockets.push(socket);
      return socket;
    });
  return { link, sockets };
}

function revision(machineId: string): number {
  return useTrustStore.getState().pinRevision[machineId] ?? 0;
}

async function pinKey(keystore: Keystore, machineId: string): Promise<Uint8Array | undefined> {
  return (await keystore.pin(machineId))?.publicKey;
}

beforeEach(() => {
  useTrustStore.setState({ trust: {}, pinRevision: {} });
});

describe("node key sync", () => {
  it("asks nothing while the server is not paired", async () => {
    const keystore = new Keystore(memoryBackend());
    await keystore.savePin("alpha", nodeKey(), "alpha");
    const { link, sockets } = fakeServer(() => []);
    const result = await syncNodeKeys({ keystore, link });
    expect(result.serverPaired).toBe(false);
    expect(sockets).toEqual([]);
    // Without the server's word nothing changes.
    expect(await keystore.pin("alpha")).toBeDefined();
    expect(useTrustStore.getState().pinRevision).toEqual({});
  });

  it("pins new agents, replaces changed keys and keeps equal ones", async () => {
    const keystore = new Keystore(memoryBackend());
    const server = nodeKey();
    const beta = nodeKey();
    const oldGamma = nodeKey();
    const alpha = nodeKey();
    const gamma = nodeKey();
    await keystore.savePin(SERVER_MACHINE, server, "Server");
    await keystore.savePin("beta", beta, "beta");
    await keystore.savePin("gamma", oldGamma, "gamma");
    useTrustStore.setState({ trust: { gamma: "key-changed", beta: "paired" }, pinRevision: {} });

    const { link, sockets } = fakeServer(() => [
      listed("alpha", alpha, "Alpha box"),
      listed("beta", beta),
      listed("gamma", gamma),
    ]);
    const result = await syncNodeKeys({ keystore, link });
    expect(result).toEqual({
      serverPaired: true,
      added: ["alpha"],
      replaced: ["gamma"],
      removed: [],
      unchanged: ["beta"],
      conflicts: [],
    });
    // One request, to the server, and the link is closed.
    expect(sockets.map((socket) => socket.machineId)).toEqual([SERVER_MACHINE]);
    expect(sockets[0]?.sent).toEqual([{ type: "node-key:list" }]);
    expect(sockets[0]?.disconnected).toBe(true);

    expect(await pinKey(keystore, "alpha")).toEqual(alpha);
    expect((await keystore.pin("alpha"))?.name).toBe("Alpha box");
    expect(await pinKey(keystore, "gamma")).toEqual(gamma);
    expect(await pinKey(keystore, SERVER_MACHINE)).toEqual(server);
    // Changed pins reconnect their machines. An equal one does not.
    expect(revision("alpha")).toBe(1);
    expect(revision("gamma")).toBe(1);
    expect(revision("beta")).toBe(0);
    expect(machineTrust("gamma")).toBe("unknown");
    expect(machineTrust("beta")).toBe("paired");
  });

  it("forgets agents the server no longer lists and never the server's pin", async () => {
    const keystore = new Keystore(memoryBackend());
    const server = nodeKey();
    await keystore.savePin(SERVER_MACHINE, server, "Server");
    await keystore.savePin("gone", nodeKey(), "gone");
    const { link } = fakeServer(() => []);
    const result = await syncNodeKeys({ keystore, link });
    expect(result.removed).toEqual(["gone"]);
    expect(await keystore.pin("gone")).toBeUndefined();
    expect(machineTrust("gone")).toBe("unpaired");
    expect(revision("gone")).toBe(1);
    expect(await pinKey(keystore, SERVER_MACHINE)).toEqual(server);
    expect(revision(SERVER_MACHINE)).toBe(0);
  });

  it("skips a key another machine holds and marks the agent key-changed", async () => {
    const keystore = new Keystore(memoryBackend());
    const server = nodeKey();
    const oldAlpha = nodeKey();
    await keystore.savePin(SERVER_MACHINE, server, "Server");
    await keystore.savePin("alpha", oldAlpha, "alpha");
    useTrustStore.setState({ trust: { alpha: "paired" }, pinRevision: {} });
    // The server lists its own key for an agent. The hub refuses that, so
    // only a broken or hostile server sends it.
    const { link } = fakeServer(() => [listed("alpha", server), listed("evil", server)]);
    const result = await syncNodeKeys({ keystore, link });
    expect(result.conflicts).toEqual(["alpha", "evil"]);
    expect(result.added).toEqual([]);
    expect(result.replaced).toEqual([]);
    expect(await pinKey(keystore, "alpha")).toEqual(oldAlpha);
    expect(await keystore.pin("evil")).toBeUndefined();
    expect(machineTrust("alpha")).toBe("key-changed");
    expect(machineTrust("evil")).toBe("key-changed");
    expect(revision("alpha")).toBe(0);
  });

  it("follows a key that moved from one agent to another", async () => {
    const keystore = new Keystore(memoryBackend());
    const k1 = nodeKey();
    const k2 = nodeKey();
    const k3 = nodeKey();
    await keystore.savePin(SERVER_MACHINE, nodeKey(), "Server");
    await keystore.savePin("alpha", k1, "alpha");
    await keystore.savePin("beta", k2, "beta");
    // alpha takes beta's old key, beta gets a new one, in the order the
    // server sorts them.
    const { link } = fakeServer(() => [listed("alpha", k2), listed("beta", k3)]);
    const result = await syncNodeKeys({ keystore, link });
    expect(result.replaced.sort()).toEqual(["alpha", "beta"]);
    expect(result.conflicts).toEqual([]);
    expect(await pinKey(keystore, "alpha")).toEqual(k2);
    expect(await pinKey(keystore, "beta")).toEqual(k3);
  });

  it("changes nothing when the server cannot be asked", async () => {
    const keystore = new Keystore(memoryBackend());
    await keystore.savePin(SERVER_MACHINE, nodeKey(), "Server");
    await keystore.savePin("alpha", nodeKey(), "alpha");
    const { link, sockets } = fakeServer(() => ({
      type: "error",
      code: "INVALID_MESSAGE",
      message: "no",
    }));
    const error = await syncNodeKeys({ keystore, link }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(DeviceError);
    expect((error as DeviceError).code).toBe("INVALID_MESSAGE");
    expect(await keystore.pin("alpha")).toBeDefined();
    expect(sockets[0]?.disconnected).toBe(true);
    expect(useTrustStore.getState().pinRevision).toEqual({});
  });

  it("runs one sync at a time and one more for calls that came during it", async () => {
    const keystore = new Keystore(memoryBackend());
    await keystore.savePin(SERVER_MACHINE, nodeKey(), "Server");
    const sockets: FakeSocket[] = [];
    const link = (machineId: string) =>
      new DeviceLink(machineId, (id) => {
        const socket = new FakeSocket(id);
        autoConnect(socket);
        sockets.push(socket);
        return socket;
      });
    const reply = (index: number, keys: NodeKeyInfo[]) =>
      sockets[index]?.emit({ type: "node-key:listed", keys });

    const first = syncNodeKeys({ keystore, link });
    await vi.waitFor(() => expect(sockets[0]?.sent).toHaveLength(1));
    // Both wait for the running sync, then share one more.
    const second = syncNodeKeys({ keystore, link });
    const third = syncNodeKeys({ keystore, link });
    expect(sockets).toHaveLength(1);
    const alpha = nodeKey();
    reply(0, []);
    expect((await first).added).toEqual([]);
    await vi.waitFor(() => expect(sockets[1]?.sent).toHaveLength(1));
    reply(1, [listed("alpha", alpha)]);
    expect((await second).added).toEqual(["alpha"]);
    expect(await third).toEqual(await second);
    expect(sockets).toHaveLength(2);

    // Idle again: the next call runs at once.
    const fourth = syncNodeKeys({ keystore, link });
    await vi.waitFor(() => expect(sockets[2]?.sent).toHaveLength(1));
    reply(2, [listed("alpha", alpha)]);
    expect((await fourth).unchanged).toEqual(["alpha"]);
  });
});
