import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { type Bytes, concatBytes, isAllZero, toBytes, toHex, utf8, wipe } from "./bytes";
import { sha256, sha3256 } from "./kdf";

// Hybrid KEM: ML-KEM-768 plus X25519 with the X-Wing combiner.
// X25519 runs in WebCrypto so private keys stay non-extractable CryptoKeys.
// ML-KEM-768 comes from noble. A private key is the X25519 CryptoKey plus
// the 64 byte ML-KEM seed. A public key is pk_M ‖ pk_X.

export const MLKEM_PUBLIC_KEY_LENGTH = 1184;
export const MLKEM_CIPHERTEXT_LENGTH = 1088;
export const MLKEM_SEED_LENGTH = 64;
export const MLKEM_RANDOM_LENGTH = 32;
export const X25519_KEY_LENGTH = 32;
export const PUBLIC_KEY_LENGTH = MLKEM_PUBLIC_KEY_LENGTH + X25519_KEY_LENGTH;
export const CIPHERTEXT_LENGTH = MLKEM_CIPHERTEXT_LENGTH + X25519_KEY_LENGTH;
export const SHARED_SECRET_LENGTH = 32;
export const FINGERPRINT_LENGTH = 32;
export const KEY_ID_LENGTH = 8;
export const DEVICE_ID_LENGTH = 16;

// X-Wing label: the ASCII bytes \.//^\ .
const XWING_LABEL = Uint8Array.of(0x5c, 0x2e, 0x2f, 0x2f, 0x5e, 0x5c);
const X25519_ALGORITHM = { name: "X25519" } as const;
// PKCS#8 prefix for a raw X25519 private key, RFC 8410.
const X25519_PKCS8_PREFIX = Uint8Array.of(
  0x30,
  0x2e,
  0x02,
  0x01,
  0x00,
  0x30,
  0x05,
  0x06,
  0x03,
  0x2b,
  0x65,
  0x6e,
  0x04,
  0x22,
  0x04,
  0x20,
);
const X25519_BASE_POINT = (() => {
  const point = new Uint8Array(X25519_KEY_LENGTH);
  point[0] = 9;
  return point;
})();
const DEVICE_ID_LABEL = "tmuxde-v2 device";

export interface HybridPrivateKey {
  /** Non-extractable X25519 private key with deriveBits usage. */
  x25519: CryptoKey;
  /** ML-KEM-768 seed, 64 bytes. Wipe when done. */
  mlkemSeed: Bytes;
}

export interface HybridKeyPair {
  privateKey: HybridPrivateKey;
  /** pk_M ‖ pk_X, 1216 bytes. */
  publicKey: Bytes;
}

/** Fixed key material: tests, vectors and keystore.ts where it keeps the secret. */
export interface KeyPairSecrets {
  x25519Secret: Uint8Array;
  mlkemSeed: Uint8Array;
}

/** Fixed encapsulation randomness. Tests and vectors only. */
export interface EncapsulationRandom {
  /** ML-KEM encapsulation randomness, 32 bytes. */
  mlkemRandom: Uint8Array;
  /** Ephemeral X25519 secret, 32 bytes. */
  x25519Secret: Uint8Array;
}

export interface Encapsulation {
  ciphertext: Bytes;
  sharedSecret: Bytes;
}

function expectLength(data: Uint8Array, length: number, what: string): void {
  if (data.length !== length) {
    throw new Error(`${what} must be ${length} bytes, got ${data.length}`);
  }
}

/** Imports a raw X25519 secret as a non-extractable CryptoKey. */
export async function importX25519Secret(secret: Uint8Array): Promise<CryptoKey> {
  expectLength(secret, X25519_KEY_LENGTH, "X25519 secret");
  const pkcs8 = concatBytes(X25519_PKCS8_PREFIX, secret);
  try {
    return await crypto.subtle.importKey("pkcs8", pkcs8, X25519_ALGORITHM, false, ["deriveBits"]);
  } finally {
    wipe(pkcs8);
  }
}

/** X25519 with a rejection of the all-zero output. */
async function x25519(privateKey: CryptoKey, publicKey: Uint8Array): Promise<Bytes> {
  expectLength(publicKey, X25519_KEY_LENGTH, "X25519 public key");
  const peer = await crypto.subtle.importKey("raw", toBytes(publicKey), X25519_ALGORITHM, true, []);
  let bits: ArrayBuffer;
  try {
    bits = await crypto.subtle.deriveBits({ name: "X25519", public: peer }, privateKey, 256);
  } catch (error) {
    // WebCrypto throws on an all-zero output. Report it the same way.
    throw new Error("X25519 shared secret rejected", { cause: error });
  }
  const shared = new Uint8Array(bits);
  if (isAllZero(shared)) throw new Error("X25519 shared secret is all zero");
  return shared;
}

/** Public X25519 key of a private CryptoKey, computed as X25519(sk, 9). */
export function x25519PublicKey(privateKey: CryptoKey): Promise<Bytes> {
  return x25519(privateKey, X25519_BASE_POINT);
}

function mlkemPublicKey(seed: Uint8Array): Bytes {
  expectLength(seed, MLKEM_SEED_LENGTH, "ML-KEM seed");
  const { publicKey, secretKey } = ml_kem768.keygen(seed);
  wipe(secretKey);
  return toBytes(publicKey);
}

/**
 * Generates a hybrid key pair. The X25519 private key is non-extractable.
 * Pass secrets in tests, to replay vectors, or when keystore.ts must keep
 * the X25519 secret.
 */
export async function generateKeyPair(secrets?: KeyPairSecrets): Promise<HybridKeyPair> {
  let x25519Key: CryptoKey;
  let x25519Public: Bytes;
  if (secrets) {
    x25519Key = await importX25519Secret(secrets.x25519Secret);
    x25519Public = await x25519PublicKey(x25519Key);
  } else {
    const pair = (await crypto.subtle.generateKey(X25519_ALGORITHM, false, [
      "deriveBits",
    ])) as CryptoKeyPair;
    x25519Key = pair.privateKey;
    x25519Public = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  }
  const mlkemSeed = secrets
    ? new Uint8Array(secrets.mlkemSeed)
    : crypto.getRandomValues(new Uint8Array(MLKEM_SEED_LENGTH));
  const publicKey = concatBytes(mlkemPublicKey(mlkemSeed), x25519Public);
  return { privateKey: { x25519: x25519Key, mlkemSeed }, publicKey };
}

/** Recomputes pk_M ‖ pk_X for a stored private key. */
export async function publicKeyOf(privateKey: HybridPrivateKey): Promise<Bytes> {
  return concatBytes(
    mlkemPublicKey(privateKey.mlkemSeed),
    await x25519PublicKey(privateKey.x25519),
  );
}

function combine(ssM: Uint8Array, ssX: Uint8Array, ctX: Uint8Array, pkX: Uint8Array): Bytes {
  const input = concatBytes(ssM, ssX, ctX, pkX, XWING_LABEL);
  try {
    return sha3256(input);
  } finally {
    wipe(input);
  }
}

/** Encapsulates a fresh shared secret to a hybrid public key. */
export async function encapsulate(
  publicKey: Uint8Array,
  random?: EncapsulationRandom,
): Promise<Encapsulation> {
  expectLength(publicKey, PUBLIC_KEY_LENGTH, "hybrid public key");
  const pkM = publicKey.subarray(0, MLKEM_PUBLIC_KEY_LENGTH);
  const pkX = publicKey.subarray(MLKEM_PUBLIC_KEY_LENGTH);
  if (random) expectLength(random.mlkemRandom, MLKEM_RANDOM_LENGTH, "ML-KEM randomness");

  // noble runs the FIPS 203 modulus check on pk_M and throws on a
  // coefficient at or above q, as Go's crypto/mlkem does. xwing.test.ts
  // covers it.
  const mlkem = random
    ? ml_kem768.encapsulate(pkM, random.mlkemRandom)
    : ml_kem768.encapsulate(pkM);
  let ssX: Bytes | undefined;
  try {
    let ephemeral: CryptoKey;
    let ctX: Bytes;
    if (random) {
      ephemeral = await importX25519Secret(random.x25519Secret);
      ctX = await x25519PublicKey(ephemeral);
    } else {
      const pair = (await crypto.subtle.generateKey(X25519_ALGORITHM, false, [
        "deriveBits",
      ])) as CryptoKeyPair;
      ephemeral = pair.privateKey;
      ctX = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    }
    ssX = await x25519(ephemeral, pkX);
    const sharedSecret = combine(mlkem.sharedSecret, ssX, ctX, pkX);
    return { ciphertext: concatBytes(mlkem.cipherText, ctX), sharedSecret };
  } finally {
    wipe(mlkem.sharedSecret, ssX);
  }
}

/** Recovers the shared secret from a hybrid ciphertext. */
export async function decapsulate(
  ciphertext: Uint8Array,
  privateKey: HybridPrivateKey,
): Promise<Bytes> {
  expectLength(ciphertext, CIPHERTEXT_LENGTH, "hybrid ciphertext");
  expectLength(privateKey.mlkemSeed, MLKEM_SEED_LENGTH, "ML-KEM seed");
  const ctM = ciphertext.subarray(0, MLKEM_CIPHERTEXT_LENGTH);
  const ctX = ciphertext.subarray(MLKEM_CIPHERTEXT_LENGTH);
  const { secretKey } = ml_kem768.keygen(privateKey.mlkemSeed);
  let ssM: Uint8Array | undefined;
  let ssX: Bytes | undefined;
  try {
    ssM = ml_kem768.decapsulate(ctM, secretKey);
    ssX = await x25519(privateKey.x25519, ctX);
    const pkX = await x25519PublicKey(privateKey.x25519);
    return combine(ssM, ssX, ctX, pkX);
  } finally {
    wipe(secretKey, ssM, ssX);
  }
}

/** fp(pk) = SHA-256(pk). */
export function fingerprint(publicKey: Uint8Array): Promise<Bytes> {
  return sha256(publicKey);
}

/** kid(pk) = fp(pk)[0:8]. */
export async function keyId(publicKey: Uint8Array): Promise<Bytes> {
  return (await fingerprint(publicKey)).slice(0, KEY_ID_LENGTH);
}

/** device_id = SHA-256("tmuxde-v2 device" ‖ pk_D)[0:16]. */
export async function deviceId(publicKey: Uint8Array): Promise<Bytes> {
  expectLength(publicKey, PUBLIC_KEY_LENGTH, "hybrid public key");
  const digest = await sha256(concatBytes(utf8(DEVICE_ID_LABEL), publicKey));
  return digest.slice(0, DEVICE_ID_LENGTH);
}

/** Device ID as lowercase hex, the display and wire form. */
export async function deviceIdHex(publicKey: Uint8Array): Promise<string> {
  return toHex(await deviceId(publicKey));
}

/** Display form: first 16 bytes of the fingerprint, hex, groups of 4 characters. */
export function formatFingerprint(fp: Uint8Array): string {
  const hex = toHex(fp.subarray(0, 16));
  return hex.match(/.{1,4}/g)?.join(" ") ?? "";
}
