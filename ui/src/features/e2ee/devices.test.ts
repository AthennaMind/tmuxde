import { beforeEach, describe, expect, it } from "vitest";
import type { MachineInfo } from "@/protocol/machines";
import { fromBase64 } from "./bytes";
import { DeviceLink } from "./deviceLink";
import {
  describeJoinFailure,
  forgetThisDevice,
  inviteTargets,
  joinMachine,
  pairedMachines,
  registerInvite,
} from "./devices";
import { FakeSocket, autoConnect } from "./fakeDeviceSocket";
import { SealError } from "./frame";
import { FanOut, createInvite, deriveInvitePsk } from "./invite";
import { Keystore, type StoredDeviceKey, memoryBackend } from "./keystore";
import type { PairPsk } from "./pairing";
import { runPairing } from "./pairing";
import { PeerTransport } from "./sealTestPeer";
import { deviceIdHex, generateKeyPair } from "./xwing";

const TOKEN = "token-for-tests";

function machine(id: string, name: string, online: boolean): MachineInfo {
  return {
    id,
    name,
    online,
    hostname: id,
    platform: "linux",
    defaultPath: "/",
    version: "dev",
    features: [],
  };
}

const MACHINES = [
  machine("alpha", "Alpha", true),
  machine("beta", "Beta", false),
  machine("gamma", "Gamma", true),
  machine("delta", "Delta", true),
];

/** A node key for a pin. Only its length and fingerprint matter here. */
function nodeKey(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(1216));
}

/** Fake machines that answer device messages, one socket list per machine. */
function fakeMachines(answer: (machineId: string, socket: FakeSocket) => void) {
  const sockets: FakeSocket[] = [];
  const link = (machineId: string) =>
    new DeviceLink(machineId, (id) => {
      const socket = new FakeSocket(id);
      autoConnect(socket);
      answer(id, socket);
      sockets.push(socket);
      return socket;
    });
  return { link, sockets };
}

beforeEach(() => {
  PeerTransport.instances = [];
});

describe("paired machines", () => {
  it("lists pinned machines with inventory names and online state", async () => {
    const keystore = new Keystore(memoryBackend());
    await keystore.savePin("gamma", nodeKey(), "gamma at pairing");
    await keystore.savePin("alpha", nodeKey(), "alpha at pairing");
    await keystore.savePin("gone", nodeKey(), "Gone box");
    expect(await pairedMachines(keystore, MACHINES)).toEqual([
      { id: "alpha", name: "Alpha", online: true },
      { id: "gamma", name: "Gamma", online: true },
      { id: "gone", name: "Gone box", online: false },
    ]);
    expect(inviteTargets(MACHINES).map((target) => target.id)).toEqual([
      "alpha",
      "beta",
      "gamma",
      "delta",
    ]);
  });
});

describe("invite fan out", () => {
  it("registers each machine's share and the new device derives the same PSK", async () => {
    const invite = createInvite();
    const registered = new Map<string, Uint8Array>();
    const { link } = fakeMachines((id, socket) => {
      socket.answer = (message) => {
        if (message.type !== "device:invite") return null;
        registered.set(id, fromBase64(message.psk));
        return { type: "device:invited", codeId: message.codeId, expires: "2026-12-07T10:25:00Z" };
      };
    });
    const targets = [
      { id: "alpha", name: "Alpha", online: true },
      { id: "beta", name: "Beta", online: false },
      { id: "gamma", name: "Gamma", online: true },
    ];
    const trusted = new FanOut({
      targets,
      run: async (target) => {
        const current = link(target.id);
        try {
          await registerInvite(current, invite);
        } finally {
          current.close();
        }
      },
      describe: () => "failed",
    });
    await trusted.start();
    expect(trusted.entries.map((entry) => entry.state)).toEqual(["done", "offline", "done"]);
    expect([...registered.keys()].sort()).toEqual(["alpha", "gamma"]);
    expect(registered.get("alpha")).not.toEqual(registered.get("gamma"));

    // The new device gets only the code text and pairs with each machine.
    const paired = new Map<string, PairPsk>();
    const joining = new FanOut({
      targets: inviteTargets(MACHINES),
      run: (target) =>
        joinMachine(invite, target.id, async (machineId, secret) => {
          const share = registered.get(machineId);
          if (!share || share.join() !== secret.psk.join()) {
            throw new SealError("bad-code", "no invite");
          }
          paired.set(machineId, { codeId: secret.codeId, psk: new Uint8Array(secret.psk) });
        }),
      describe: (error, target) => describeJoinFailure(error, target.name),
    });
    await joining.start();
    expect(joining.entries.map((entry) => entry.state)).toEqual([
      "done",
      "offline",
      "done",
      "failed",
    ]);
    expect(joining.entries[3]?.message).toContain("no live invite");
    expect(paired.get("alpha")?.codeId).toBe(invite.codeId);
    expect(paired.get("alpha")?.psk).toEqual(registered.get("alpha"));
  });

  it("pairs through a PSK on a sealed socket", async () => {
    const invite = createInvite();
    const node = await generateKeyPair();
    const options = {
      authToken: TOKEN,
      node,
      machineName: "Alpha box",
      pairing: { codeId: invite.codeId, psk: await deriveInvitePsk(invite, "alpha") },
    };
    const keystore = new Keystore(memoryBackend());
    let result: Awaited<ReturnType<typeof runPairing>> | undefined;
    await joinMachine(invite, "alpha", async (machineId, secret) => {
      result = await runPairing({
        machineId,
        authToken: TOKEN,
        psk: secret,
        deviceName: "New phone",
        keystore,
        transport: new PeerTransport(() => options, true),
      });
    });
    expect(result?.pin.publicKey).toEqual(node.publicKey);
    expect(result?.deviceId).toBe(await deviceIdHex(await keystore.devicePublicKey()));

    // The share of another machine does not open this one.
    const error = await joinMachine(invite, "beta", (machineId, secret) =>
      runPairing({
        machineId: "alpha",
        authToken: TOKEN,
        psk: secret,
        deviceName: "x",
        keystore: new Keystore(memoryBackend()),
        transport: new PeerTransport(() => options, true),
      }),
    ).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(SealError);
    expect((error as SealError).reason).toBe("bad-code");
  });

  it("refuses a malformed code ID or PSK before any socket opens", async () => {
    for (const psk of [
      { codeId: "ab2c", psk: new Uint8Array(32) },
      { codeId: "AB2C", psk: new Uint8Array(31) },
    ]) {
      const error = await runPairing({
        machineId: "alpha",
        authToken: TOKEN,
        psk,
        deviceName: "x",
        keystore: new Keystore(memoryBackend()),
        transport: new PeerTransport(() => ({ authToken: TOKEN }), true),
      }).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect((error as SealError).reason).toBe("bad-code");
    }
    expect(PeerTransport.instances.every((transport) => transport.peer === undefined)).toBe(true);
  });
});

describe("forget this device", () => {
  it("revokes itself on online machines, then wipes the key and every pin", async () => {
    const keystore = new Keystore(memoryBackend());
    const own = await deviceIdHex(await keystore.devicePublicKey());
    for (const id of ["alpha", "beta", "gamma"]) await keystore.savePin(id, nodeKey(), id);
    const { link, sockets } = fakeMachines((id, socket) => {
      socket.answer = (message) => {
        if (message.type !== "device:revoke") return null;
        if (id === "gamma") return { type: "error", code: "HANDLER_ERROR", message: "disk" };
        return { type: "device:listed", devices: [] };
      };
    });
    const result = await forgetThisDevice({
      keystore,
      machines: () => Promise.resolve(MACHINES),
      link,
    });
    expect(result.deviceId).toBe(own);
    expect(result.outcomes).toEqual([
      { id: "alpha", name: "Alpha", removed: true },
      { id: "beta", name: "Beta", removed: false, message: "Beta is offline." },
      {
        id: "gamma",
        name: "Gamma",
        removed: false,
        message: "Gamma could not do this. Try again.",
      },
    ]);
    // Offline beta got nothing. Every socket closed.
    expect(sockets.map((socket) => socket.machineId).sort()).toEqual(["alpha", "gamma"]);
    for (const socket of sockets) {
      expect(socket.sent).toEqual([{ type: "device:revoke", id: own }]);
      expect(socket.disconnected).toBe(true);
    }
    expect(await keystore.pins()).toEqual([]);
    // The next use makes a new device key.
    expect(await deviceIdHex(await keystore.devicePublicKey())).not.toBe(own);
  });

  it("still wipes when the machine list fails", async () => {
    const keystore = new Keystore(memoryBackend());
    await keystore.savePin("alpha", nodeKey(), "Alpha");
    const { link, sockets } = fakeMachines(() => {});
    const result = await forgetThisDevice({
      keystore,
      machines: () => Promise.reject(new Error("hub down")),
      link,
    });
    expect(result.outcomes).toEqual([
      { id: "alpha", name: "Alpha", removed: false, message: "Alpha is offline." },
    ]);
    expect(sockets).toEqual([]);
    expect(await keystore.pins()).toEqual([]);
  });

  it("asks nothing when the device key is damaged and wipes anyway", async () => {
    const backend = memoryBackend();
    await backend.addDevice({} as StoredDeviceKey);
    const keystore = new Keystore(backend);
    await keystore.savePin("alpha", nodeKey(), "Alpha");
    const { link, sockets } = fakeMachines(() => {});
    const result = await forgetThisDevice({
      keystore,
      machines: () => Promise.resolve(MACHINES),
      link,
    });
    expect(result.deviceId).toBeNull();
    expect(result.outcomes[0]?.removed).toBe(false);
    expect(sockets).toEqual([]);
    expect(await backend.readDevice()).toBeUndefined();
    expect(await keystore.pins()).toEqual([]);
  });

  it("does nothing on a browser without pins but deletes its key", async () => {
    const keystore = new Keystore(memoryBackend());
    const own = await deviceIdHex(await keystore.devicePublicKey());
    const result = await forgetThisDevice({
      keystore,
      machines: () => Promise.reject(new Error("not called")),
      link: () => {
        throw new Error("not called");
      },
    });
    expect(result).toEqual({ deviceId: null, outcomes: [] });
    expect(await deviceIdHex(await keystore.devicePublicKey())).not.toBe(own);
  });
});
