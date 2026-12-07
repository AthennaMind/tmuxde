import { describe, expect, it } from "vitest";
import { type Bytes, concatBytes } from "./bytes";
import {
  FILE_CHUNK_SIZE,
  decryptFile,
  decryptFileChunk,
  fileChunkAad,
  fileChunkCount,
  importFileKey,
  plainChunkLength,
  sealedChunkLength,
  sealedChunkOffset,
  sealedFileSize,
  sealedRangeForPlain,
} from "./fileChunk";
import { SealError } from "./frame";

const rawKey = new Uint8Array(32).fill(7);
const fileId = new Uint8Array(16).fill(9);

// getRandomValues caps at 64 KiB, so fill a pattern instead.
function plainBytes(size: number): Bytes {
  const out = new Uint8Array(size);
  for (let i = 0; i < size; i++) out[i] = (i * 31 + 7) & 0xff;
  return out;
}

// Test-only encryptor. Nodes seal chunks in Go.
async function sealFile(plain: Bytes): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["encrypt"]);
  const parts: Uint8Array[] = [];
  for (let index = 0; index < fileChunkCount(plain.length); index++) {
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const chunk = plain.subarray(index * FILE_CHUNK_SIZE, (index + 1) * FILE_CHUNK_SIZE);
    const sealed = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce, additionalData: fileChunkAad(fileId, plain.length, index) },
      key,
      chunk,
    );
    parts.push(nonce, new Uint8Array(sealed));
  }
  return concatBytes(...parts);
}

describe("file chunk sizes", () => {
  it("counts chunks and sealed bytes", () => {
    expect(fileChunkCount(0)).toBe(1);
    expect(fileChunkCount(1)).toBe(1);
    expect(fileChunkCount(65536)).toBe(1);
    expect(fileChunkCount(65537)).toBe(2);
    expect(sealedFileSize(0)).toBe(28);
    expect(sealedFileSize(65536)).toBe(65536 + 28);
    expect(sealedFileSize(65537)).toBe(65537 + 56);
    expect(plainChunkLength(65537, 1)).toBe(1);
    expect(sealedChunkLength(65537, 0)).toBe(65564);
    expect(sealedChunkOffset(2)).toBe(2 * 65564);
    expect(() => plainChunkLength(10, 1)).toThrow();
    expect(() => fileChunkCount(-1)).toThrow();
  });

  it("maps plaintext ranges to whole chunks", () => {
    const size = 3 * 65536 + 100;
    expect(sealedRangeForPlain(size, 0, 0)).toEqual({
      firstChunk: 0,
      lastChunk: 0,
      sealedStart: 0,
      sealedEnd: 65563,
      skip: 0,
    });
    expect(sealedRangeForPlain(size, 65540, size - 1)).toEqual({
      firstChunk: 1,
      lastChunk: 3,
      sealedStart: 65564,
      sealedEnd: sealedFileSize(size) - 1,
      skip: 4,
    });
    expect(() => sealedRangeForPlain(size, 0, size)).toThrow();
    expect(sealedRangeForPlain(0, 0, 0).sealedEnd).toBe(27);
  });
});

describe("file chunk decrypt", () => {
  it("round trips files of several sizes", async () => {
    const key = await importFileKey(rawKey);
    for (const size of [0, 5, 65536, 65537, 2 * 65536 + 3]) {
      const plain = plainBytes(size);
      const sealed = await sealFile(plain);
      expect(sealed).toHaveLength(sealedFileSize(size));
      expect(await decryptFile(key, fileId, size, sealed)).toEqual(plain);
    }
  });

  it("rejects tampering, wrong index and wrong size", async () => {
    const key = await importFileKey(rawKey);
    const size = 65537;
    const sealed = await sealFile(plainBytes(size));
    const first = sealed.subarray(0, sealedChunkLength(size, 0));

    const flipped = first.slice();
    flipped[20] = (flipped[20] ?? 0) ^ 1;
    await expect(
      decryptFileChunk({ key, fileId, size, index: 0, sealed: flipped }),
    ).rejects.toThrow(SealError);
    // Same chunk under another declared size changes the last flag and size in AAD.
    await expect(
      decryptFileChunk({ key, fileId, size: 65536, index: 0, sealed: first }),
    ).rejects.toMatchObject({ reason: "decrypt" });
    await expect(
      decryptFileChunk({ key, fileId: new Uint8Array(16), size, index: 0, sealed: first }),
    ).rejects.toMatchObject({ reason: "decrypt" });
    await expect(
      decryptFileChunk({ key, fileId, size, index: 1, sealed: first }),
    ).rejects.toMatchObject({ reason: "malformed" });
    await expect(decryptFile(key, fileId, size, sealed.subarray(1))).rejects.toMatchObject({
      reason: "malformed",
    });
  });
});
