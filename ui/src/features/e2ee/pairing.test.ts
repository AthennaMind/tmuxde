import { beforeEach, describe, expect, it } from "vitest";
import { Alert, SealError } from "./frame";
import { Keystore, memoryBackend } from "./keystore";
import { encodePairCode, derivePairPsk } from "./pairCode";
import { deviceNameOk, nodeNameDiffers, runPairing, shownMachineName } from "./pairing";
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
  it("registers the device, pins nothing, and connects once the caller pins", async () => {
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
    expect(result.nodeKey).toEqual(node.publicKey);
    expect(result.nodeName).toBe("Alpha box");
    // The user has not compared fingerprints yet.
    expect(await keystore.pin("alpha")).toBeUndefined();
    const devicePk = await keystore.devicePublicKey();
    expect(result.deviceId).toBe(await deviceIdHex(devicePk));
    expect(options.devices?.get(result.deviceId)).toEqual(devicePk);
    const sent = transport.peer?.received.find((m) => m.value.type === "pair:device");
    expect(sent?.value.name).toBe("Firefox on Linux");
    expect(transport.closed).toBe(true);

    // The pin the caller saves after the compare opens N in device mode.
    await keystore.savePin("alpha", result.nodeKey, result.nodeName);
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

  it("refuses a device name the node would refuse before any socket opens", async () => {
    const options = await peerOptions();
    for (const name of ["Laptop\u202Egnp.exe", "a\u2066b", "a\u0007b"]) {
      const transport = new PeerTransport(() => options, true);
      const error = await failure(
        runPairing({
          machineId: "alpha",
          authToken: TOKEN,
          code: CODE,
          deviceName: name,
          keystore: new Keystore(memoryBackend()),
          transport,
        }),
      );
      expect(error.reason).toBe("malformed");
      expect(transport.peer).toBeUndefined();
    }
  });
});

describe("device names", () => {
  it("takes blank and plain names and refuses control and bidi characters", () => {
    for (const name of ["", "  ", "Firefox on Linux", "Ünïcödé 名前", "x".repeat(64)]) {
      expect(deviceNameOk(name), JSON.stringify(name)).toBe(true);
    }
    const bad = [
      "x".repeat(65),
      "a\u0000b",
      "a\u007Fb",
      "a\u0085b",
      "a\u061Cb",
      "a\u200Eb",
      "a\u200Fb",
      ..."\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069".split("").map((c) => `a${c}b`),
    ];
    for (const name of bad) expect(deviceNameOk(name), JSON.stringify(name)).toBe(false);
  });
});

describe("machine names from the node", () => {
  it("drops control and format characters for display", () => {
    expect(shownMachineName("  alpha\u202Ebox\u0007 ")).toBe("alphabox");
    expect(shownMachineName("\u200B")).toBe("");
  });

  it("compares with the hub label after trim and case fold", () => {
    expect(nodeNameDiffers("Dev Alpha", " dev alpha ")).toBe(false);
    expect(nodeNameDiffers("DEV ALPHA\u200E", "Dev Alpha")).toBe(false);
    expect(nodeNameDiffers("alpha-host", "Dev Alpha")).toBe(true);
    expect(nodeNameDiffers("", "Dev Alpha")).toBe(true);
  });
});
