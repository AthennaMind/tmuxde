import { afterEach, describe, expect, it, vi } from "vitest";
import type { ServerMessage } from "@/protocol";
import type { DeviceInfo } from "@/protocol/devices";
import { disconnectAll } from "@/features/connection/relayRegistry";
import {
  DeviceError,
  DeviceLink,
  createPairingCode,
  listDevices,
  listNodeKeys,
  renameDevice,
  revokeDevice,
} from "./deviceLink";
import { FakeSocket, autoConnect } from "./fakeDeviceSocket";

const DEVICE: DeviceInfo = {
  id: "4f2a9c01d3b7e85a6c0f1e2d3b4a5968",
  name: "Laptop",
  added: "2026-12-07T10:15:00Z",
  addedBy: "code AB2C by cli",
  current: true,
};

/** A link whose sockets come from a list the test can read. */
function fakeLink(setup?: (socket: FakeSocket) => void, timeoutMs?: number) {
  const sockets: FakeSocket[] = [];
  const link = new DeviceLink(
    "alpha",
    (machineId) => {
      const socket = new FakeSocket(machineId);
      setup?.(socket);
      sockets.push(socket);
      return socket;
    },
    timeoutMs,
  );
  return { link, sockets };
}

async function rejection(promise: Promise<unknown>): Promise<DeviceError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(DeviceError);
  return error as DeviceError;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("device link", () => {
  it("sends after connect and resolves with the answer of the expected type", async () => {
    const { link, sockets } = fakeLink((socket) => {
      autoConnect(socket);
      socket.answer = (message) =>
        message.type === "device:list" ? { type: "device:listed", devices: [DEVICE] } : null;
    });
    const pending = listDevices(link);
    expect(await pending).toEqual([DEVICE]);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]?.sent).toEqual([{ type: "device:list" }]);

    // The next request reuses the socket.
    expect(await listDevices(link)).toEqual([DEVICE]);
    expect(sockets).toHaveLength(1);
    link.close();
    expect(sockets[0]?.disconnected).toBe(true);
  });

  it("ignores other messages and rejects on a node error", async () => {
    const { link } = fakeLink((socket) => {
      autoConnect(socket);
      socket.answer = (message) => {
        queueMicrotask(() =>
          socket.emit({ type: "session:list", sessions: [] } as unknown as ServerMessage),
        );
        return message.type === "device:revoke"
          ? { type: "error", code: "DEVICE_NOT_FOUND", message: "gone" }
          : { type: "pair:created", code: "AB2CA-AEAQC-AMBAF-AYDQI-BEBIF-AYDQA", expires: "x" };
      };
    });
    expect(await createPairingCode(link)).toEqual({
      code: "AB2CA-AEAQC-AMBAF-AYDQI-BEBIF-AYDQA",
      expires: "x",
    });
    const error = await rejection(revokeDevice(link, DEVICE.id));
    expect(error.code).toBe("DEVICE_NOT_FOUND");
    link.close();
  });

  it("reports a trust stop and a hub error before connect", async () => {
    const { link } = fakeLink((socket) => {
      socket.connect = () => {
        socket.setStatus("connecting");
        queueMicrotask(() => socket.stop("unknown-device"));
      };
    });
    expect((await rejection(listDevices(link))).code).toBe("UNKNOWN_DEVICE");
    link.close();

    const offline = fakeLink((socket) => {
      socket.connect = () => {
        socket.setStatus("connecting");
        queueMicrotask(() => {
          socket.emit({ type: "error", code: "MACHINE_OFFLINE", message: "offline" });
          socket.setStatus("disconnected");
        });
      };
    });
    expect((await rejection(listDevices(offline.link))).code).toBe("MACHINE_OFFLINE");
    offline.link.close();
  });

  it("rejects a request whose socket drops and never sends it again", async () => {
    const { link, sockets } = fakeLink(autoConnect);
    const pending = revokeDevice(link, DEVICE.id);
    await vi.waitFor(() => expect(sockets[0]?.sent).toHaveLength(1));
    sockets[0]?.setStatus("disconnected");
    expect((await rejection(pending)).code).toBe("DISCONNECTED");
    expect(sockets[0]?.sent).toHaveLength(1);

    // The next request opens a new socket. The old request stays dropped.
    const again = listDevices(link);
    await vi.waitFor(() => expect(sockets[1]?.sent).toHaveLength(1));
    sockets[1]?.emit({ type: "device:listed", devices: [DEVICE] });
    expect(await again).toEqual([DEVICE]);
    expect(sockets[1]?.sent).toEqual([{ type: "device:list" }]);
    expect(sockets[0]?.sent).toHaveLength(1);
    link.close();
  });

  it("times out, drops the socket and serves the next request on a new one", async () => {
    const { link, sockets } = fakeLink(autoConnect, 50);
    expect((await rejection(listDevices(link))).code).toBe("TIMEOUT");
    expect(sockets[0]?.disconnected).toBe(true);
    const next = listDevices(link);
    await vi.waitFor(() => expect(sockets[1]?.sent).toHaveLength(1));
    // A late answer on the old socket reaches nobody.
    sockets[0]?.emit({ type: "device:listed", devices: [] });
    sockets[1]?.emit({ type: "device:listed", devices: [DEVICE] });
    expect(await next).toEqual([DEVICE]);
    link.close();
  });

  it("runs requests one at a time", async () => {
    const { link, sockets } = fakeLink(autoConnect);
    const first = listDevices(link);
    const second = createPairingCode(link);
    await vi.waitFor(() => expect(sockets[0]?.sent).toHaveLength(1));
    sockets[0]?.emit({ type: "device:listed", devices: [] });
    await first;
    await vi.waitFor(() => expect(sockets[0]?.sent).toHaveLength(2));
    expect(sockets[0]?.sent[1]).toEqual({ type: "pair:create" });
    sockets[0]?.emit({
      type: "pair:created",
      code: "AB2CA-AEAQC-AMBAF-AYDQI-BEBIF-AYDQA",
      expires: "x",
    });
    await second;
    link.close();
  });

  it("refuses a name the node would refuse before sending", async () => {
    const { link, sockets } = fakeLink(autoConnect);
    for (const name of ["   ", "a\u0007b", "x".repeat(65)]) {
      expect((await rejection(renameDevice(link, DEVICE.id, name))).code).toBe("INVALID_NAME");
    }
    expect(sockets).toHaveLength(0);
    const pending = renameDevice(link, DEVICE.id, "  Phone ");
    await vi.waitFor(() => expect(sockets[0]?.sent).toHaveLength(1));
    expect(sockets[0]?.sent[0]).toEqual({ type: "device:rename", id: DEVICE.id, name: "Phone" });
    sockets[0]?.emit({ type: "device:listed", devices: [{ ...DEVICE, name: "Phone" }] });
    expect((await pending)[0]?.name).toBe("Phone");
    link.close();
  });

  it("asks for node keys and reports an agent's refusal", async () => {
    const keys = [{ machineId: "alpha", name: "Alpha", publicKey: "AA==" }];
    const server = fakeLink((socket) => {
      autoConnect(socket);
      socket.answer = (message) =>
        message.type === "node-key:list" ? { type: "node-key:listed", keys } : null;
    });
    expect(await listNodeKeys(server.link)).toEqual(keys);
    expect(server.sockets[0]?.sent).toEqual([{ type: "node-key:list" }]);
    server.link.close();

    const agent = fakeLink((socket) => {
      autoConnect(socket);
      socket.answer = () => ({
        type: "error",
        code: "INVALID_MESSAGE",
        message: "The server manages devices",
      });
    });
    expect((await rejection(listNodeKeys(agent.link))).code).toBe("INVALID_MESSAGE");
    agent.link.close();
  });

  it("closes on sign out", async () => {
    const { link, sockets } = fakeLink(autoConnect);
    const pending = listDevices(link);
    await vi.waitFor(() => expect(sockets[0]?.sent).toHaveLength(1));
    disconnectAll();
    expect((await rejection(pending)).code).toBe("DISCONNECTED");
    expect(sockets[0]?.disconnected).toBe(true);
    expect((await rejection(listDevices(link))).code).toBe("DISCONNECTED");
  });
});
