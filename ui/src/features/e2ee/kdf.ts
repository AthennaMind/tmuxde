import { sha3_256 } from "@noble/hashes/sha3.js";
import { type Bytes, concatBytes, toBytes, utf8 } from "./bytes";

// Hash and key derivation helpers. SHA-256 and HMAC come from WebCrypto.
// SHA3-256 comes from noble, since WebCrypto has no SHA3.

const HASH_LENGTH = 32;
const HMAC_PARAMS = { name: "HMAC", hash: "SHA-256" } as const;

export async function sha256(data: Uint8Array): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", toBytes(data)));
}

export function sha3256(data: Uint8Array): Bytes {
  return toBytes(sha3_256(data));
}

/** Imports an HMAC-SHA256 key that can only sign. */
async function importHmacKey(key: Uint8Array): Promise<CryptoKey> {
  // WebCrypto refuses empty HMAC keys. HMAC pads short keys with zeros up to
  // the block size, so an all-zero key of hash length gives the same result.
  const raw = key.length === 0 ? new Uint8Array(HASH_LENGTH) : toBytes(key);
  return crypto.subtle.importKey("raw", raw, HMAC_PARAMS, false, ["sign"]);
}

export async function hmacSha256(key: Uint8Array, data: Uint8Array): Promise<Bytes> {
  const cryptoKey = await importHmacKey(key);
  return new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, toBytes(data)));
}

/** HKDF-Extract from RFC 5869 with SHA-256. */
export function hkdfExtract(salt: Uint8Array, ikm: Uint8Array): Promise<Bytes> {
  return hmacSha256(salt, ikm);
}

/** HKDF-Expand from RFC 5869 with SHA-256. */
export async function hkdfExpand(
  prk: Uint8Array,
  info: Uint8Array | string,
  length: number,
): Promise<Bytes> {
  if (!Number.isInteger(length) || length < 1 || length > 255 * HASH_LENGTH) {
    throw new RangeError(`hkdf expand length out of range: ${length}`);
  }
  const infoBytes = typeof info === "string" ? utf8(info) : info;
  const key = await importHmacKey(prk);
  const out = new Uint8Array(length);
  let previous: Uint8Array = new Uint8Array(0);
  for (let block = 1, offset = 0; offset < length; block++) {
    const input = concatBytes(previous, infoBytes, Uint8Array.of(block));
    const next = new Uint8Array(await crypto.subtle.sign("HMAC", key, input));
    out.set(next.subarray(0, Math.min(HASH_LENGTH, length - offset)), offset);
    offset += HASH_LENGTH;
    previous.fill(0);
    previous = next;
  }
  previous.fill(0);
  return out;
}

/** Full HKDF: Expand(Extract(salt, ikm), info, length). */
export async function hkdf(
  ikm: Uint8Array,
  salt: Uint8Array | string,
  info: Uint8Array | string,
  length: number,
): Promise<Bytes> {
  const prk = await hkdfExtract(typeof salt === "string" ? utf8(salt) : salt, ikm);
  try {
    return await hkdfExpand(prk, info, length);
  } finally {
    prk.fill(0);
  }
}
