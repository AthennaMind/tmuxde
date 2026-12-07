import { type Bytes, concatBytes, toBytes, u64, utf8 } from "./bytes";
import { SealError } from "./frame";

// Sealed file chunks. Chunk i of a file with n chunks is
//   nonce12 ‖ AES-256-GCM(fileKey, nonce12,
//     aad = "tmuxde v2 file" ‖ fileId ‖ u64(i) ‖ u8(last) ‖ u64(size),
//     plaintext of at most 65536 bytes)
// n = max(1, ceil(size / 65536)). An empty file is one chunk with last = 1.
// Sealed size is size + 28n.

export const FILE_CHUNK_SIZE = 65536;
export const FILE_NONCE_LENGTH = 12;
export const FILE_TAG_LENGTH = 16;
export const FILE_CHUNK_OVERHEAD = FILE_NONCE_LENGTH + FILE_TAG_LENGTH;
export const FILE_KEY_LENGTH = 32;
export const FILE_ID_LENGTH = 16;
/** Sealed bytes of one full chunk. */
export const SEALED_CHUNK_SIZE = FILE_CHUNK_SIZE + FILE_CHUNK_OVERHEAD;

const AAD_LABEL = utf8("tmuxde v2 file");

function checkSize(size: number): void {
  if (!Number.isSafeInteger(size) || size < 0) throw new RangeError(`bad file size ${size}`);
}

/** n = max(1, ceil(size / 65536)). */
export function fileChunkCount(size: number): number {
  checkSize(size);
  return Math.max(1, Math.ceil(size / FILE_CHUNK_SIZE));
}

/** Total sealed size: size + 28n. */
export function sealedFileSize(size: number): number {
  return size + FILE_CHUNK_OVERHEAD * fileChunkCount(size);
}

function checkIndex(size: number, index: number): void {
  if (!Number.isSafeInteger(index) || index < 0 || index >= fileChunkCount(size)) {
    throw new RangeError(`chunk index ${index} out of range`);
  }
}

/** Plaintext bytes in chunk index. */
export function plainChunkLength(size: number, index: number): number {
  checkIndex(size, index);
  return Math.min(FILE_CHUNK_SIZE, size - index * FILE_CHUNK_SIZE);
}

/** Sealed bytes in chunk index. */
export function sealedChunkLength(size: number, index: number): number {
  return plainChunkLength(size, index) + FILE_CHUNK_OVERHEAD;
}

/** Offset of chunk index in the sealed file. */
export function sealedChunkOffset(index: number): number {
  return index * SEALED_CHUNK_SIZE;
}

/** Chunk holding a plaintext byte offset. */
export function chunkIndexForOffset(offset: number): number {
  return Math.floor(offset / FILE_CHUNK_SIZE);
}

export interface SealedRange {
  firstChunk: number;
  lastChunk: number;
  /** First sealed byte to fetch. */
  sealedStart: number;
  /** Last sealed byte to fetch, inclusive, as in an HTTP Range header. */
  sealedEnd: number;
  /** Bytes to skip in the plaintext of firstChunk. */
  skip: number;
}

/**
 * Maps a plaintext byte range, end inclusive, to the whole sealed chunks
 * that cover it. Range reads always fetch whole chunks.
 */
export function sealedRangeForPlain(size: number, start: number, end: number): SealedRange {
  checkSize(size);
  if (size === 0) {
    return {
      firstChunk: 0,
      lastChunk: 0,
      sealedStart: 0,
      sealedEnd: FILE_CHUNK_OVERHEAD - 1,
      skip: 0,
    };
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
    throw new RangeError("bad plaintext range");
  }
  if (end >= size) throw new RangeError("plaintext range past end of file");
  const firstChunk = chunkIndexForOffset(start);
  const lastChunk = chunkIndexForOffset(end);
  return {
    firstChunk,
    lastChunk,
    sealedStart: sealedChunkOffset(firstChunk),
    sealedEnd: sealedChunkOffset(lastChunk) + sealedChunkLength(size, lastChunk) - 1,
    skip: start - firstChunk * FILE_CHUNK_SIZE,
  };
}

/** Imports a 32 byte file key as a non-extractable AES-GCM key. */
export function importFileKey(raw: Uint8Array): Promise<CryptoKey> {
  if (raw.length !== FILE_KEY_LENGTH) throw new RangeError("file key must be 32 bytes");
  return crypto.subtle.importKey("raw", toBytes(raw), "AES-GCM", false, ["decrypt"]);
}

/** AAD of chunk index: label ‖ fileId ‖ u64(i) ‖ u8(last) ‖ u64(size). */
export function fileChunkAad(fileId: Uint8Array, size: number, index: number): Bytes {
  if (fileId.length !== FILE_ID_LENGTH) throw new RangeError("file ID must be 16 bytes");
  checkIndex(size, index);
  const last = index === fileChunkCount(size) - 1 ? 1 : 0;
  return concatBytes(AAD_LABEL, fileId, u64(index), Uint8Array.of(last), u64(size));
}

export interface FileChunkInput {
  key: CryptoKey;
  fileId: Uint8Array;
  /** Plaintext size of the whole file. */
  size: number;
  index: number;
  /** nonce12 ‖ ciphertext ‖ tag16 of this chunk. */
  sealed: Uint8Array;
}

/** Opens one sealed chunk. Throws SealError on a wrong size or a bad tag. */
export async function decryptFileChunk(input: FileChunkInput): Promise<Bytes> {
  const { key, fileId, size, index, sealed } = input;
  const aad = fileChunkAad(fileId, size, index);
  if (sealed.length !== sealedChunkLength(size, index)) {
    throw new SealError("malformed", `sealed chunk ${index} has wrong size`);
  }
  const bytes = toBytes(sealed);
  try {
    const plain = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: bytes.subarray(0, FILE_NONCE_LENGTH),
        additionalData: aad,
        tagLength: 128,
      },
      key,
      bytes.subarray(FILE_NONCE_LENGTH),
    );
    return new Uint8Array(plain);
  } catch (error) {
    throw new SealError("decrypt", `file chunk ${index} failed to open`, { cause: error });
  }
}

/** Opens a whole sealed file held in memory. */
export async function decryptFile(
  key: CryptoKey,
  fileId: Uint8Array,
  size: number,
  sealed: Uint8Array,
): Promise<Bytes> {
  if (sealed.length !== sealedFileSize(size)) {
    throw new SealError("malformed", "sealed file has wrong size");
  }
  const out = new Uint8Array(size);
  const count = fileChunkCount(size);
  for (let index = 0; index < count; index++) {
    const offset = sealedChunkOffset(index);
    const chunk = sealed.subarray(offset, offset + sealedChunkLength(size, index));
    const plain = await decryptFileChunk({ key, fileId, size, index, sealed: chunk });
    out.set(plain, index * FILE_CHUNK_SIZE);
  }
  return out;
}
