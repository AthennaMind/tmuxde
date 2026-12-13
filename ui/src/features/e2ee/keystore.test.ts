import { afterEach, describe, expect, it, vi } from "vitest";
import { SealError } from "./frame";
import {
  type KeystoreBackend,
  Keystore,
  type StoredDeviceKey,
  canKeepX25519Key,
  memoryBackend,
} from "./keystore";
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
    expect(stored.wrappedX25519).toBeUndefined();
    expect(stored.x25519?.extractable).toBe(false);
    expect(stored.wrapKey.extractable).toBe(false);
    await expect(crypto.subtle.exportKey("raw", stored.wrapKey)).rejects.toThrow();
    await expect(crypto.subtle.exportKey("pkcs8", stored.x25519!)).rejects.toThrow();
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

/**
 * Storage as WebKit has it today: records go through structured clone, and
 * one that holds an X25519 CryptoKey reads back as null.
 */
function webkitBackend(): KeystoreBackend {
  const base = memoryBackend();
  const read = (stored: StoredDeviceKey | undefined) =>
    stored?.x25519 ? (null as unknown as StoredDeviceKey) : structuredClone(stored);
  return {
    ...base,
    memory: false,
    readDevice: async () => read(await base.readDevice()),
    addDevice: async (key) => {
      const existing = await base.readDevice();
      if (existing) return read(existing) as StoredDeviceKey;
      await base.addDevice(structuredClone(key));
      return key;
    },
  };
}

describe("device key where the browser cannot keep an X25519 CryptoKey", () => {
  const persist = () => {};
  const wrapped = { persist, keepX25519Key: () => Promise.resolve(false) };

  it("loses a kept CryptoKey on reload, as WebKit does", async () => {
    const backend = webkitBackend();
    await new Keystore(backend, {
      persist,
      keepX25519Key: () => Promise.resolve(true),
    }).deviceKey();
    await expect(new Keystore(backend, { persist }).deviceKey()).rejects.toMatchObject({
      reason: "device-key",
    });
  });

  it("wraps the X25519 secret and reads it back after a reload", async () => {
    const backend = webkitBackend();
    const before = await new Keystore(backend, wrapped).deviceKey();
    const stored = (await backend.readDevice()) as StoredDeviceKey;
    expect(stored.x25519).toBeUndefined();
    expect(stored.wrappedX25519?.ciphertext).toHaveLength(32 + 16);
    expect(before.privateKey.x25519.extractable).toBe(false);
    expect(await publicKeyOf(before.privateKey)).toEqual(stored.publicKey);

    // A new keystore on the same storage is the next page load.
    const after = await new Keystore(backend, { persist }).deviceKey();
    expect(after.publicKey).toEqual(before.publicKey);
    expect(after.privateKey.x25519.extractable).toBe(false);
    expect(await publicKeyOf(after.privateKey)).toEqual(before.publicKey);
  });

  it("names a wrapped secret that no longer opens", async () => {
    const backend = memoryBackend();
    const keystore = new Keystore(backend, wrapped);
    await keystore.devicePublicKey();
    const stored = (await backend.readDevice()) as StoredDeviceKey;
    const ciphertext = stored.wrappedX25519!.ciphertext;
    ciphertext[0] = (ciphertext.at(0) ?? 0) ^ 1;
    await expect(keystore.deviceKey()).rejects.toMatchObject({ reason: "device-key" });
  });

  it("names a record without exactly one X25519 half", async () => {
    const backend = memoryBackend();
    await new Keystore(backend, wrapped).devicePublicKey();
    const stored = (await backend.readDevice()) as StoredDeviceKey;
    const { wrappedX25519: _, ...neither } = stored;
    const pair = await generateKeyPair();
    for (const record of [neither, { ...stored, x25519: pair.privateKey.x25519 }]) {
      const other = memoryBackend();
      await other.addDevice(record);
      await expect(new Keystore(other).devicePublicKey()).rejects.toMatchObject({
        reason: "device-key",
      });
    }
  });

  it("finds that this runtime keeps X25519 keys", async () => {
    await expect(canKeepX25519Key()).resolves.toBe(true);
  });
});

/** A memory backend that claims to last, as IndexedDB does. */
function lastingBackend(): KeystoreBackend {
  return { ...memoryBackend(), memory: false };
}

describe("storage persistence", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("asks once, when this keystore stores a new device key", async () => {
    const persist = vi.fn();
    const backend = lastingBackend();
    const keystore = new Keystore(backend, { persist });
    expect(keystore.inMemory).toBe(false);
    await Promise.all([keystore.devicePublicKey(), keystore.deviceKey()]);
    await keystore.devicePublicKey();
    expect(persist).toHaveBeenCalledTimes(1);

    // Another tab finds the key stored and does not ask.
    const other = vi.fn();
    await new Keystore(backend, { persist: other }).devicePublicKey();
    expect(other).not.toHaveBeenCalled();

    // A reset makes a new key, so it asks again.
    await keystore.resetDevice();
    await keystore.devicePublicKey();
    expect(persist).toHaveBeenCalledTimes(2);
  });

  it("does not ask for keys held in memory, and says they are", async () => {
    const persist = vi.fn();
    const keystore = new Keystore(memoryBackend(), { persist });
    expect(keystore.inMemory).toBe(true);
    await keystore.devicePublicKey();
    expect(persist).not.toHaveBeenCalled();
  });

  it("calls navigator.storage.persist by default and ignores its failures", async () => {
    const persist = vi.fn(() => Promise.reject(new Error("denied")));
    vi.stubGlobal("navigator", { storage: { persist } });
    await new Keystore(lastingBackend()).devicePublicKey();
    expect(persist).toHaveBeenCalledTimes(1);

    // A browser without the API, or one that throws, still makes the key.
    vi.stubGlobal("navigator", {});
    await expect(new Keystore(lastingBackend()).devicePublicKey()).resolves.toHaveLength(1216);
    vi.stubGlobal("navigator", {
      get storage(): StorageManager {
        throw new Error("blocked");
      },
    });
    await expect(new Keystore(lastingBackend()).devicePublicKey()).resolves.toHaveLength(1216);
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
