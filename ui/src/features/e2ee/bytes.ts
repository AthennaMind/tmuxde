// Byte helpers for the seal layer. Everything here is synchronous and
// independent of WebCrypto.

/** Byte array backed by a plain ArrayBuffer. WebCrypto accepts only these. */
export type Bytes = Uint8Array<ArrayBuffer>;

const textEncoder = new TextEncoder();

/** Returns a view WebCrypto accepts. Copies only when the buffer is shared. */
export function toBytes(data: Uint8Array): Bytes {
  if (data.buffer instanceof ArrayBuffer) return data as Bytes;
  return new Uint8Array(data);
}

export function copyBytes(data: Uint8Array): Bytes {
  return new Uint8Array(data);
}

export function concatBytes(...parts: Uint8Array[]): Bytes {
  let length = 0;
  for (const part of parts) length += part.length;
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function utf8(text: string): Bytes {
  return textEncoder.encode(text);
}

/** Overwrites secret bytes with zeros. */
export function wipe(...parts: (Uint8Array | undefined)[]): void {
  for (const part of parts) part?.fill(0);
}

/** Compares in time that depends only on the lengths. */
export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

export function isAllZero(data: Uint8Array): boolean {
  let acc = 0;
  for (const byte of data) acc |= byte;
  return acc === 0;
}

const TWO_POW_32 = 0x1_0000_0000;

/** Encodes a non-negative safe integer as 8 bytes, big-endian. */
export function u64(value: number): Bytes {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`u64 out of range: ${value}`);
  }
  const out = new Uint8Array(8);
  const view = new DataView(out.buffer);
  view.setUint32(0, Math.floor(value / TWO_POW_32));
  view.setUint32(4, value >>> 0);
  return out;
}

/** Reads 8 big-endian bytes. Throws when the value exceeds 2^53 - 1. */
export function readU64(data: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 8 > data.length) throw new RangeError("u64 read out of bounds");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const high = view.getUint32(offset);
  const low = view.getUint32(offset + 4);
  if (high > 0x1f_ffff) throw new RangeError("u64 exceeds safe integer range");
  return high * TWO_POW_32 + low;
}

export function toHex(data: Uint8Array): string {
  let out = "";
  for (const byte of data) out += byte.toString(16).padStart(2, "0");
  return out;
}

export function fromHex(hex: string): Bytes {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
    throw new Error("invalid hex string");
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** Standard base64 with padding, as Go encoding/base64 StdEncoding writes it. */
export function toBase64(data: Uint8Array): string {
  let binary = "";
  for (const byte of data) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function fromBase64(text: string): Bytes {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}
