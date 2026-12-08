import { describe, expect, it } from "vitest";
import { DeviceError, DeviceLink } from "./deviceLink";
import { describeDeviceError, forgetThisDevice } from "./devices";
import { FakeSocket, autoConnect } from "./fakeDeviceSocket";
import { Keystore, type StoredDeviceKey, memoryBackend } from "./keystore";
import { deviceIdHex } from "./xwing";

/** A node key for a pin. Only its length and fingerprint matter here. */
function nodeKey(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(1216));
}

/** Links whose sockets answer through `answer` and land in `sockets`. */
function fakeLinks(setup: (socket: FakeSocket) => void) {
  const sockets: FakeSocket[] = [];
  const link = (machineId: string) =>
    new DeviceLink(machineId, (id) => {
      const socket = new FakeSocket(id);
      setup(socket);
      sockets.push(socket);
      return socket;
    });
  return { link, sockets };
}

function answering(answer: FakeSocket["answer"]) {
  return fakeLinks((socket) => {
    autoConnect(socket);
    socket.answer = answer;
  });
}

async function pairedKeystore(): Promise<Keystore> {
  const keystore = new Keystore(memoryBackend());
  await keystore.savePin("local", nodeKey(), "Server");
  await keystore.savePin("alpha", nodeKey(), "alpha");
  return keystore;
}

describe("forget this device", () => {
  it("revokes itself on the server once, then wipes the key and every pin", async () => {
    const keystore = await pairedKeystore();
    const own = await deviceIdHex(await keystore.devicePublicKey());
    const { link, sockets } = answering((message) =>
      message.type === "device:revoke" ? { type: "device:listed", devices: [] } : null,
    );
    const result = await forgetThisDevice({ keystore, link });
    expect(result).toEqual({ deviceId: own, removed: true });
    // One socket, to the server, never to an agent.
    expect(sockets.map((socket) => socket.machineId)).toEqual(["local"]);
    expect(sockets[0]?.sent).toEqual([{ type: "device:revoke", id: own }]);
    expect(sockets[0]?.disconnected).toBe(true);
    expect(await keystore.pins()).toEqual([]);
    // The next use makes a new device key.
    expect(await deviceIdHex(await keystore.devicePublicKey())).not.toBe(own);
  });

  it("says why the server may still list it and wipes anyway", async () => {
    const keystore = await pairedKeystore();
    const own = await deviceIdHex(await keystore.devicePublicKey());
    const { link, sockets } = answering(() => ({
      type: "error",
      code: "HANDLER_ERROR",
      message: "disk",
    }));
    const result = await forgetThisDevice({ keystore, link });
    expect(result).toEqual({
      deviceId: own,
      removed: false,
      message: "The server could not do this. Try again.",
    });
    expect(sockets[0]?.disconnected).toBe(true);
    expect(await keystore.pins()).toEqual([]);
  });

  it("counts a server that no longer knows this device as removed", async () => {
    for (const stop of ["unknown-device", "unpaired"] as const) {
      const keystore = await pairedKeystore();
      const { link } = fakeLinks((socket) => {
        socket.connect = () => {
          socket.setStatus("connecting");
          queueMicrotask(() => socket.stop(stop));
        };
      });
      expect((await forgetThisDevice({ keystore, link })).removed).toBe(true);
      expect(await keystore.pins()).toEqual([]);
    }
    const keystore = await pairedKeystore();
    const { link } = answering(() => ({
      type: "error",
      code: "DEVICE_NOT_FOUND",
      message: "gone",
    }));
    expect((await forgetThisDevice({ keystore, link })).removed).toBe(true);
  });

  it("asks nothing when the device key is damaged and wipes anyway", async () => {
    const backend = memoryBackend();
    await backend.addDevice({} as StoredDeviceKey);
    const keystore = new Keystore(backend);
    await keystore.savePin("local", nodeKey(), "Server");
    const { link, sockets } = answering(() => null);
    const result = await forgetThisDevice({ keystore, link });
    expect(result.deviceId).toBeNull();
    expect(result.removed).toBe(false);
    expect(result.message).toContain("device key");
    expect(sockets).toEqual([]);
    expect(await backend.readDevice()).toBeUndefined();
    expect(await keystore.pins()).toEqual([]);
  });

  it("asks nothing without a server pin but deletes the key and agent pins", async () => {
    const keystore = new Keystore(memoryBackend());
    const own = await deviceIdHex(await keystore.devicePublicKey());
    await keystore.savePin("alpha", nodeKey(), "alpha");
    const result = await forgetThisDevice({
      keystore,
      link: () => {
        throw new Error("not called");
      },
    });
    expect(result).toEqual({ deviceId: null, removed: true });
    expect(await keystore.pins()).toEqual([]);
    expect(await deviceIdHex(await keystore.devicePublicKey())).not.toBe(own);
  });
});

describe("device errors", () => {
  it("names the server in plain words", () => {
    expect(describeDeviceError(new DeviceError("BUSY", "x"))).toContain("too many pairing codes");
    expect(describeDeviceError(new DeviceError("UNKNOWN_DEVICE", "x"))).toBe(
      "The server does not recognize this browser. Pair it again first.",
    );
    expect(describeDeviceError(new DeviceError("TIMEOUT", "x"))).toBe(
      "The server did not answer in time. Try again.",
    );
    expect(describeDeviceError(new Error("x"))).toBe(
      "Something went wrong with the server. Try again.",
    );
  });
});
