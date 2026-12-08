import { shake256 } from "@noble/hashes/sha3.js";
import { ml_kem768_x25519 } from "@noble/post-quantum/hybrid.js";
import { describe, expect, it } from "vitest";
import { concatBytes, fromHex, toHex, utf8 } from "./bytes";
import { sha256 } from "./kdf";
import {
  CIPHERTEXT_LENGTH,
  MLKEM_PUBLIC_KEY_LENGTH,
  PUBLIC_KEY_LENGTH,
  decapsulate,
  deviceId,
  deviceIdHex,
  encapsulate,
  fingerprint,
  formatFingerprint,
  generateKeyPair,
  importX25519Secret,
  keyId,
  publicKeyOf,
  x25519PublicKey,
} from "./xwing";

const filled = (length: number, value: number) => new Uint8Array(length).fill(value);

/** A copy of publicKey with one 12 bit coefficient of pk_M set to value. */
function withCoefficient(publicKey: Uint8Array, index: number, value: number): Uint8Array {
  const out = new Uint8Array(publicKey);
  const at = Math.floor(index / 2) * 3;
  if (index % 2 === 0) {
    out[at] = value & 0xff;
    out[at + 1] = (out[at + 1]! & 0xf0) | (value >> 8);
  } else {
    out[at + 1] = (out[at + 1]! & 0x0f) | ((value & 0x0f) << 4);
    out[at + 2] = value >> 4;
  }
  return out;
}

describe("hybrid KEM", () => {
  it("derives the RFC 7748 X25519 public key from an imported secret", async () => {
    const key = await importX25519Secret(
      fromHex("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a"),
    );
    expect(key.extractable).toBe(false);
    expect(toHex(await x25519PublicKey(key))).toBe(
      "8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a",
    );
  });

  it("round trips with random keys", async () => {
    const pair = await generateKeyPair();
    expect(pair.publicKey).toHaveLength(PUBLIC_KEY_LENGTH);
    expect(pair.privateKey.mlkemSeed).toHaveLength(64);
    expect(pair.privateKey.x25519.extractable).toBe(false);
    expect(pair.privateKey.x25519.usages).toEqual(["deriveBits"]);
    expect(await publicKeyOf(pair.privateKey)).toEqual(pair.publicKey);

    const { ciphertext, sharedSecret } = await encapsulate(pair.publicKey);
    expect(ciphertext).toHaveLength(CIPHERTEXT_LENGTH);
    expect(sharedSecret).toHaveLength(32);
    expect(await decapsulate(ciphertext, pair.privateKey)).toEqual(sharedSecret);

    const other = await generateKeyPair();
    expect(await decapsulate(ciphertext, other.privateKey)).not.toEqual(sharedSecret);
  });

  it("matches the noble X-Wing preset", async () => {
    for (const fill of [1, 7, 0x42]) {
      const seed = filled(32, fill);
      const expected = ml_kem768_x25519.keygen(seed);
      // X-Wing expands its 32 byte seed with SHAKE256 into ML-KEM seed ‖ X25519 secret.
      const expanded = shake256(seed, { dkLen: 96 });
      const pair = await generateKeyPair({
        mlkemSeed: expanded.subarray(0, 64),
        x25519Secret: expanded.subarray(64, 96),
      });
      expect(toHex(pair.publicKey)).toBe(toHex(expected.publicKey));

      const random = filled(64, fill + 1);
      const theirs = ml_kem768_x25519.encapsulate(expected.publicKey, random);
      const ours = await encapsulate(pair.publicKey, {
        mlkemRandom: random.subarray(0, 32),
        x25519Secret: random.subarray(32, 64),
      });
      expect(toHex(ours.ciphertext)).toBe(toHex(theirs.cipherText));
      expect(toHex(ours.sharedSecret)).toBe(toHex(theirs.sharedSecret));
      expect(toHex(await decapsulate(ours.ciphertext, pair.privateKey))).toBe(
        toHex(theirs.sharedSecret),
      );

      // Encapsulate with random values on our side, decapsulate with noble.
      const fresh = await encapsulate(pair.publicKey);
      expect(toHex(ml_kem768_x25519.decapsulate(fresh.ciphertext, expected.secretKey))).toBe(
        toHex(fresh.sharedSecret),
      );
    }
  });

  it("rejects an all-zero X25519 output", async () => {
    const pair = await generateKeyPair();
    const lowOrder = concatBytes(
      pair.publicKey.subarray(0, MLKEM_PUBLIC_KEY_LENGTH),
      new Uint8Array(32),
    );
    await expect(encapsulate(lowOrder)).rejects.toThrow();

    const { ciphertext } = await encapsulate(pair.publicKey);
    const zeroCt = concatBytes(ciphertext.subarray(0, CIPHERTEXT_LENGTH - 32), new Uint8Array(32));
    await expect(decapsulate(zeroCt, pair.privateKey)).rejects.toThrow();
  });

  // ML-KEM-768 pk_M holds 768 coefficients of 12 bits, two per three bytes,
  // then the 32 byte seed. FIPS 203 section 7.2 refuses a coefficient at or
  // above q = 3329. Go's crypto/mlkem does, and so must this side.
  it("rejects an ML-KEM public key with a coefficient at or above q", async () => {
    const pair = await generateKeyPair({ mlkemSeed: filled(64, 9), x25519Secret: filled(32, 5) });
    for (const index of [0, 1, 400, 767]) {
      for (const value of [3329, 4095]) {
        await expect(
          encapsulate(withCoefficient(pair.publicKey, index, value)),
          `coefficient ${index} = ${value}`,
        ).rejects.toThrow(/modulus/);
      }
      // q - 1 is still a valid coefficient.
      const edge = withCoefficient(pair.publicKey, index, 3328);
      expect((await encapsulate(edge)).ciphertext).toHaveLength(CIPHERTEXT_LENGTH);
    }
  });

  it("rejects wrong lengths", async () => {
    const pair = await generateKeyPair();
    await expect(encapsulate(pair.publicKey.subarray(1))).rejects.toThrow();
    await expect(
      decapsulate(new Uint8Array(CIPHERTEXT_LENGTH - 1), pair.privateKey),
    ).rejects.toThrow();
    await expect(
      generateKeyPair({ mlkemSeed: new Uint8Array(63), x25519Secret: filled(32, 1) }),
    ).rejects.toThrow();
  });

  it("derives fingerprint, key ID and device ID", async () => {
    const pair = await generateKeyPair({ mlkemSeed: filled(64, 3), x25519Secret: filled(32, 4) });
    const fp = await fingerprint(pair.publicKey);
    expect(fp).toEqual(await sha256(pair.publicKey));
    expect(await keyId(pair.publicKey)).toEqual(fp.subarray(0, 8));
    const expectedId = (await sha256(concatBytes(utf8("tmuxde-v2 device"), pair.publicKey))).slice(
      0,
      16,
    );
    expect(await deviceId(pair.publicKey)).toEqual(expectedId);
    expect(await deviceIdHex(pair.publicKey)).toBe(toHex(expectedId));
    const display = formatFingerprint(fp);
    expect(display).toMatch(/^([0-9a-f]{4} ){7}[0-9a-f]{4}$/);
    expect(display.replaceAll(" ", "")).toBe(toHex(fp.subarray(0, 16)));
  });
});
