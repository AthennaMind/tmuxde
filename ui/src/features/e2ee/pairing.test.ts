import { beforeEach, describe, expect, it } from "vitest";
import { Alert, SealError } from "./frame";
import { Keystore, memoryBackend } from "./keystore";
import { encodePairCode, derivePairPsk } from "./pairCode";
import { runPairing } from "./pairing";
import { PeerTransport, type TestPeerOptions } from "./sealTestPeer";
import { SessionDriver } from "./sessionDriver";
import { deviceIdHex, fingerprint, formatFingerprint, generateKeyPair } from "./xwing";

const TOKEN = "token-for-tests";
const CODE_ID = "AB2C";
const SECRET = Uint8Array.from({ length: 16 }, (_, i) => i * 7);
const CODE = encodePairCode({ codeId: CODE_ID, secret: SECRET });

async function peerOptions(extra: Partial<TestPeerOptions> = {}): Promise<TestPeerOptions> {
  return {
    authToken: TOKEN,
    node: await generateKeyPair(),
    machineName: "Alpha box",
    pairing: {
      codeId: CODE_ID,
      psk: await derivePairPsk({ codeId: CODE_ID, secret: new Uint8Array(SECRET) }),
    },
    ...extra,
  };
}

async function failure(promise: Promise<unknown>): Promise<SealError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(SealError);
  return error as SealError;
}

beforeEach(() => {
  PeerTransport.instances = [];
});

describe("pairing", () => {
  it("pins the node key, registers the device and then connects in device mode", async () => {
    const options = await peerOptions();
    const keystore = new Keystore(memoryBackend());
    const transport = new PeerTransport(() => options, true);
    // Typed with grouping and lowercase, as a person would.
    const typed = `${CODE.slice(0, 4)}-${CODE.slice(4, 15)} ${CODE.slice(15)}`.toLowerCase();
    const result = await runPairing({
      machineId: "alpha",
      authToken: TOKEN,
      code: typed,
      deviceName: "Firefox on Linux",
      keystore,
      transport,
    });

    const node = options.node!;
    expect(result.fingerprint).toBe(formatFingerprint(await fingerprint(node.publicKey)));
    expect(result.pin.publicKey).toEqual(node.publicKey);
    expect(result.pin.name).toBe("Alpha box");
    const devicePk = await keystore.devicePublicKey();
    expect(result.deviceId).toBe(await deviceIdHex(devicePk));
    expect(options.devices?.get(result.deviceId)).toEqual(devicePk);
    const sent = transport.peer?.received.find((m) => m.value.type === "pair:device");
    expect(sent?.value.name).toBe("Firefox on Linux");
    expect(transport.closed).toBe(true);

    // The new pin now opens N in device mode.
    let ready = false;
    let failed = false;
    const next = new PeerTransport(() => ({ ...options, pairing: undefined }), true);
    const driver = new SessionDriver({
      machineId: "alpha",
      authToken: TOKEN,
      keystore,
      send: (frame) => next.send(frame),
      onReady: () => {
        ready = true;
      },
      onMessage: () => {},
      onFailure: () => {
        failed = true;
      },
    });
    next.connect({
      onOpen: () => driver.start(),
      onMessage: (frame) => driver.receive(frame),
      onClose: () => {},
    });
    for (let i = 0; i < 3000 && !ready && !failed; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    expect(failed).toBe(false);
    expect(ready).toBe(true);
    driver.close();
  });

  it("rejects a wrong code with the bad-code alert", async () => {
    const options = await peerOptions();
    options.pairing!.wrong = true;
    const keystore = new Keystore(memoryBackend());
    const error = await failure(
      runPairing({
        machineId: "alpha",
        authToken: TOKEN,
        code: CODE,
        deviceName: "x",
        keystore,
        transport: new PeerTransport(() => options, true),
      }),
    );
    expect(error.reason).toBe("bad-code");
    expect(error.alert).toBe(Alert.badCode);
    expect(await keystore.pin("alpha")).toBeUndefined();
  });

  it("rejects an unknown code ID", async () => {
    const options = await peerOptions();
    const other = encodePairCode({ codeId: "ZZZZ", secret: SECRET });
    const error = await failure(
      runPairing({
        machineId: "alpha",
        authToken: TOKEN,
        code: other,
        deviceName: "x",
        keystore: new Keystore(memoryBackend()),
        transport: new PeerTransport(() => options, true),
      }),
    );
    expect(error.reason).toBe("bad-code");
    expect(error.alert).toBe(Alert.badCode);
  });

  it("rejects a malformed code before any socket opens", async () => {
    const options = await peerOptions();
    const error = await failure(
      runPairing({
        machineId: "alpha",
        authToken: TOKEN,
        code: "not a code",
        deviceName: "x",
        keystore: new Keystore(memoryBackend()),
        transport: new PeerTransport(() => options, true),
      }),
    );
    expect(error.reason).toBe("bad-code");
    expect(error.alert).toBeUndefined();
    expect(PeerTransport.instances[0]?.peer).toBeUndefined();
  });

  it("rejects a bad token as auth", async () => {
    const options = await peerOptions();
    const error = await failure(
      runPairing({
        machineId: "alpha",
        authToken: "wrong-token",
        code: CODE,
        deviceName: "x",
        keystore: new Keystore(memoryBackend()),
        transport: new PeerTransport(() => options, true),
      }),
    );
    expect(error.reason).toBe("auth");
  });

  it("refuses a node key pinned for another machine before sending the device", async () => {
    const options = await peerOptions();
    const keystore = new Keystore(memoryBackend());
    await keystore.savePin("beta", options.node!.publicKey, "Beta");
    const transport = new PeerTransport(() => options, true);
    const error = await failure(
      runPairing({
        machineId: "alpha",
        authToken: TOKEN,
        code: CODE,
        deviceName: "x",
        keystore,
        transport,
      }),
    );
    expect(error.reason).toBe("pin-conflict");
    expect(transport.peer?.types("node")).toEqual([]);
    expect(options.devices).toBeUndefined();
    expect(await keystore.pin("alpha")).toBeUndefined();
  });
});
