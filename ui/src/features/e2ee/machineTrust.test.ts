import { beforeEach, describe, expect, it } from "vitest";
import { SealError } from "./frame";
import { Keystore, memoryBackend } from "./keystore";
import {
  holdPairing,
  isSealSupported,
  machineTrust,
  notePinChanged,
  onPinChange,
  retryMachine,
  setMachineTrust,
  useTrustStore,
} from "./machineTrust";
import { defaultDeviceName } from "./pairing";
import { generateKeyPair } from "./xwing";

beforeEach(() => {
  useTrustStore.setState({ trust: {}, pinRevision: {} });
});

describe("machine trust store", () => {
  it("starts unknown and keeps one state per machine", () => {
    expect(machineTrust("alpha")).toBe("unknown");
    setMachineTrust("alpha", "unpaired");
    setMachineTrust("beta", "paired");
    expect(machineTrust("alpha")).toBe("unpaired");
    expect(machineTrust("beta")).toBe("paired");
  });

  it("tells pin watchers of their machine only", () => {
    const alpha: number[] = [];
    const stop = onPinChange("alpha", () => alpha.push(1));
    notePinChanged("beta", "paired");
    expect(alpha).toEqual([]);
    notePinChanged("alpha", "paired");
    expect(alpha).toEqual([1]);
    expect(machineTrust("alpha")).toBe("paired");
    // A trust change alone is not a pin change.
    setMachineTrust("alpha", "unknown-device");
    expect(alpha).toEqual([1]);
    stop();
    notePinChanged("alpha", "unpaired");
    expect(alpha).toEqual([1]);
  });

  it("tells pin watchers of a retry and keeps trust as it is", () => {
    setMachineTrust("alpha", "unknown-device");
    const alpha: number[] = [];
    const stop = onPinChange("alpha", () => alpha.push(1));
    retryMachine("beta");
    expect(alpha).toEqual([]);
    retryMachine("alpha");
    expect(alpha).toEqual([1]);
    expect(machineTrust("alpha")).toBe("unknown-device");
    expect(useTrustStore.getState().pinRevision.alpha).toBe(1);
    stop();
  });

  it("supports the seal layer where WebCrypto exists", () => {
    expect(isSealSupported()).toBe(true);
  });

  it("names the device without a browser", () => {
    expect(defaultDeviceName()).toMatch(/\S/);
  });
});

describe("pending pairing", () => {
  async function finished() {
    const node = await generateKeyPair();
    return {
      nodeKey: node.publicKey,
      nodeName: "Alpha box",
      fingerprint: "ffff",
      deviceId: "ab".repeat(16),
    };
  }

  it("pins and reconnects only on confirm", async () => {
    const keystore = new Keystore(memoryBackend());
    const reconnects: number[] = [];
    const stop = onPinChange("alpha", () => reconnects.push(1));
    const result = await finished();
    const pending = holdPairing("alpha", result, keystore);
    expect(pending).toMatchObject({ nodeName: "Alpha box", deviceId: "ab".repeat(16) });
    expect(await keystore.pin("alpha")).toBeUndefined();
    expect(reconnects).toEqual([]);
    expect(machineTrust("alpha")).toBe("unknown");

    await pending.confirm();
    const pin = await keystore.pin("alpha");
    expect(pin?.publicKey).toEqual(result.nodeKey);
    expect(pin?.name).toBe("Alpha box");
    expect(reconnects).toEqual([1]);
    expect(machineTrust("alpha")).toBe("paired");
    // A second press changes nothing.
    await pending.confirm();
    expect(reconnects).toEqual([1]);
    stop();
  });

  it("never pins a dropped pairing", async () => {
    const keystore = new Keystore(memoryBackend());
    holdPairing("alpha", await finished(), keystore);
    expect(await keystore.pins()).toEqual([]);
    expect(useTrustStore.getState().pinRevision).toEqual({});
  });

  it("refuses at confirm a key another machine pinned meanwhile", async () => {
    const keystore = new Keystore(memoryBackend());
    const result = await finished();
    const pending = holdPairing("alpha", result, keystore);
    await keystore.savePin("beta", result.nodeKey, "Beta");
    const error = await pending.confirm().catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(SealError);
    expect((error as SealError).reason).toBe("pin-conflict");
    expect(await keystore.pin("alpha")).toBeUndefined();
    expect(useTrustStore.getState().pinRevision).toEqual({});
  });
});
