import { describe, expect, it } from "vitest";
import { SealError } from "./frame";
import { Keystore, type StoredDeviceKey, memoryBackend } from "./keystore";
import { fingerprint, generateKeyPair, publicKeyOf } from "./xwing";
import { toHex } from "./bytes";

describe("device key", () => {
  it("is made once and shared by keystores on one backend", async () => {
    const backend = memoryBackend();
    const first = new Keystore(backend);
    const second = new Keystore(backend);
    const [a, b] = await Promise.all([first.devicePublicKey(), second.devicePublicKey()]);
    expect(a).toEqual(b);
    expect(a).toHaveLength(1216);
    expect(await first.devicePublicKey()).toEqual(a);
  });

  it("keeps both CryptoKeys non-extractable and the seed wrapped", async () => {
    const backend = memoryBackend();
    const keystore = new Keystore(backend);
    const pair = await keystore.deviceKey();
    const stored = (await backend.readDevice()) as StoredDeviceKey;
    expect(stored.x25519.extractable).toBe(false);
    expect(stored.wrapKey.extractable).toBe(false);
    await expect(crypto.subtle.exportKey("raw", stored.wrapKey)).rejects.toThrow();
    await expect(crypto.subtle.exportKey("pkcs8", stored.x25519)).rejects.toThrow();
    expect(Object.keys(stored)).not.toContain("mlkemSeed");
    expect(stored.wrappedSeed).toHaveLength(64 + 16);
    expect(toHex(stored.wrappedSeed)).not.toContain(toHex(pair.privateKey.mlkemSeed));
    // The unwrapped seed and the X25519 key still make the stored public key.
    expect(await publicKeyOf(pair.privateKey)).toEqual(stored.publicKey);
  });

  it("hands out a fresh seed copy each time", async () => {
    const keystore = new Keystore(memoryBackend());
    const first = await keystore.deviceKey();
    const copy = new Uint8Array(first.privateKey.mlkemSeed);
    first.privateKey.mlkemSeed.fill(0);
    const second = await keystore.deviceKey();
    expect(second.privateKey.mlkemSeed).toEqual(copy);
  });

  it("names a damaged stored key and replaces it after a reset", async () => {
    const backend = memoryBackend();
    const keystore = new Keystore(backend);
    const before = await keystore.devicePublicKey();
    const stored = (await backend.readDevice()) as StoredDeviceKey;
    // A wrapped seed that no longer opens.
    stored.wrappedSeed[0] = (stored.wrappedSeed.at(0) ?? 0) ^ 1;
    await expect(keystore.deviceKey()).rejects.toMatchObject({ reason: "device-key" });

    // A record that is not a key at all.
    const broken = memoryBackend();
    await broken.addDevice({ publicKey: new Uint8Array(3) } as unknown as StoredDeviceKey);
    await expect(new Keystore(broken).devicePublicKey()).rejects.toMatchObject({
      reason: "device-key",
    });

    const node = await generateKeyPair();
    await keystore.savePin("alpha", node.publicKey, "Alpha");
    await keystore.resetDevice();
    const after = await keystore.devicePublicKey();
    expect(after).not.toEqual(before);
    expect((await keystore.deviceKey()).publicKey).toEqual(after);
    // Pins stay. Each machine asks for pairing again on its own.
    expect(await keystore.pin("alpha")).toBeDefined();
  });
});

describe("pins", () => {
  it("saves, lists and forgets pins and keeps the device key", async () => {
    const keystore = new Keystore(memoryBackend());
    const device = await keystore.devicePublicKey();
    const node = await generateKeyPair();
    const pin = await keystore.savePin("alpha", node.publicKey, "Alpha");
    expect(pin.fingerprint).toBe(toHex(await fingerprint(node.publicKey)));
    expect(pin.name).toBe("Alpha");
    expect((await keystore.pin("alpha"))?.publicKey).toEqual(node.publicKey);
    expect((await keystore.pins()).map((p) => p.machineId)).toEqual(["alpha"]);

    await keystore.forgetPin("alpha");
    expect(await keystore.pin("alpha")).toBeUndefined();
    expect(await keystore.devicePublicKey()).toEqual(device);
  });

  it("refuses one node key under two machine IDs", async () => {
    const keystore = new Keystore(memoryBackend());
    const node = await generateKeyPair();
    await keystore.savePin("alpha", node.publicKey, "Alpha");
    // The same machine may pin again, for example after a key change.
    await keystore.savePin("alpha", node.publicKey, "Alpha again");
    const error = await keystore.savePin("beta", node.publicKey, "Beta").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SealError);
    expect((error as SealError).reason).toBe("pin-conflict");
    expect(await keystore.pin("beta")).toBeUndefined();
  });

  it("rejects a node key of the wrong size", async () => {
    const keystore = new Keystore(memoryBackend());
    await expect(keystore.savePin("alpha", new Uint8Array(32), "x")).rejects.toMatchObject({
      reason: "malformed",
    });
  });
});
