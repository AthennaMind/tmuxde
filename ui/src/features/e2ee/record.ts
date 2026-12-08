import { type Bytes, copyBytes, u64, wipe } from "./bytes";
import {
  C2S_MAX_PLAINTEXT,
  type Channel,
  EPOCH_FRAMES,
  type Frame,
  FrameKind,
  HEADER_LENGTH,
  S2C_MAX_PLAINTEXT,
  SEQ_LIMIT,
  SealError,
  TAG_LENGTH,
  encodeHeader,
  parseFrame,
} from "./frame";
import { hkdfExpand } from "./kdf";

// Record layer for data frames. Each direction has its own traffic secret
// ts_0. Frame seq s uses epoch e = s >> 16:
//   key_e = Expand(ts_e, "tmuxde v2 key", 32)
//   iv_e  = Expand(ts_e, "tmuxde v2 iv", 12)
//   ts_e+1 = Expand(ts_e, "tmuxde v2 ku", 32)
// Payload is AES-256-GCM(key_e, iv_e XOR (0^4 ‖ u64(seq)), aad=header, plaintext).
//
// WebCrypto is async. Sealer and opener run their calls one at a time in
// call order, so seq order equals call order. Callers that send or handle
// results must keep that order too. OrderedQueue helps with that.

const KEY_LABEL = "tmuxde v2 key";
const IV_LABEL = "tmuxde v2 iv";
const KEY_UPDATE_LABEL = "tmuxde v2 ku";
const IV_LENGTH = 12;
const SECRET_LENGTH = 32;

/** Runs async tasks one at a time, in the order they were added. */
export class OrderedQueue {
  #tail: Promise<unknown> = Promise.resolve();

  run<T>(task: () => T | Promise<T>): Promise<T> {
    const result = this.#tail.then(task);
    this.#tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

export interface RecordOptions {
  channel: Channel;
  /** ts_0 for this direction. The record layer keeps its own copy. */
  trafficSecret: Uint8Array;
  /** Largest plaintext. Sealer default 1 MiB (c2s), opener default 2 MiB (s2c). */
  maxPlaintext?: number;
  /** First sequence number. Default 0. Vectors and confirm handling use it. */
  startSeq?: number;
  /** Opener only. Keep trailing zero bytes. Confirm tags need exact bytes. */
  keepTrailingZeros?: boolean;
}

interface EpochKeys {
  epoch: number;
  key: CryptoKey;
  iv: Bytes;
}

/** Shared epoch and sequence bookkeeping for one direction. */
class Direction {
  readonly channel: Channel;
  readonly maxPlaintext: number;
  readonly queue = new OrderedQueue();
  readonly keepTrailingZeros: boolean;
  seq: number;
  closed = false;
  #usage: KeyUsage;
  #secret: Bytes;
  #secretEpoch = 0;
  #keys: EpochKeys | undefined;

  constructor(options: RecordOptions, usage: KeyUsage, defaultMax: number) {
    if (options.trafficSecret.length !== SECRET_LENGTH) {
      throw new RangeError("traffic secret must be 32 bytes");
    }
    const start = options.startSeq ?? 0;
    if (!Number.isSafeInteger(start) || start < 0 || start >= SEQ_LIMIT) {
      throw new RangeError("start sequence out of range");
    }
    this.channel = options.channel;
    this.maxPlaintext = options.maxPlaintext ?? defaultMax;
    this.keepTrailingZeros = options.keepTrailingZeros ?? false;
    this.seq = start;
    this.#usage = usage;
    this.#secret = copyBytes(options.trafficSecret);
  }

  /** Keys for seq. Advances epochs forward and wipes each old secret. */
  async keysFor(seq: number): Promise<EpochKeys> {
    const epoch = Math.floor(seq / EPOCH_FRAMES);
    if (this.#keys?.epoch === epoch) return this.#keys;
    if (epoch < this.#secretEpoch) throw new SealError("sequence", "epoch went backwards");
    while (this.#secretEpoch < epoch) {
      const next = await hkdfExpand(this.#secret, KEY_UPDATE_LABEL, SECRET_LENGTH);
      wipe(this.#secret);
      this.#secret = next;
      this.#secretEpoch++;
    }
    const raw = await hkdfExpand(this.#secret, KEY_LABEL, SECRET_LENGTH);
    try {
      const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, [this.#usage]);
      const iv = await hkdfExpand(this.#secret, IV_LABEL, IV_LENGTH);
      if (this.#keys) wipe(this.#keys.iv);
      this.#keys = { epoch, key, iv };
      return this.#keys;
    } finally {
      wipe(raw);
    }
  }

  close(): void {
    this.closed = true;
    wipe(this.#secret, this.#keys?.iv);
    this.#keys = undefined;
  }
}

function nonce(iv: Uint8Array, seq: number): Bytes {
  const out = copyBytes(iv);
  const counter = u64(seq);
  for (let i = 0; i < 8; i++) out[4 + i] = (out[4 + i] ?? 0) ^ (counter[i] ?? 0);
  return out;
}

/** Drops trailing zero bytes. They are reserved for padding. */
function stripPadding(plaintext: Bytes): Bytes {
  let end = plaintext.length;
  while (end > 0 && plaintext[end - 1] === 0) end--;
  return plaintext.subarray(0, end);
}

/** Seals outgoing data frames for one channel and direction. */
export class RecordSealer {
  #direction: Direction;

  constructor(options: RecordOptions) {
    this.#direction = new Direction(options, "encrypt", C2S_MAX_PLAINTEXT);
  }

  get channel(): Channel {
    return this.#direction.channel;
  }

  /** Sequence number of the next sealed frame. */
  get nextSeq(): number {
    return this.#direction.seq;
  }

  /** Seals one plaintext into a full data frame. Calls resolve in call order. */
  seal(plaintext: Uint8Array): Promise<Bytes> {
    const direction = this.#direction;
    if (plaintext.length > direction.maxPlaintext) {
      return Promise.reject(new SealError("limit", "plaintext exceeds frame limit"));
    }
    const data = copyBytes(plaintext);
    return direction.queue.run(async () => {
      if (direction.closed) throw new SealError("closed", "sealer is closed");
      const seq = direction.seq;
      if (seq >= SEQ_LIMIT) {
        direction.close();
        throw new SealError("sequence", "sequence number exhausted");
      }
      try {
        const keys = await direction.keysFor(seq);
        const header = encodeHeader(direction.channel, FrameKind.data, seq);
        const sealed = await crypto.subtle.encrypt(
          { name: "AES-GCM", iv: nonce(keys.iv, seq), additionalData: header, tagLength: 128 },
          keys.key,
          data,
        );
        direction.seq = seq + 1;
        const frame = new Uint8Array(HEADER_LENGTH + sealed.byteLength);
        frame.set(header, 0);
        frame.set(new Uint8Array(sealed), HEADER_LENGTH);
        return frame;
      } catch (error) {
        direction.close();
        if (error instanceof SealError) throw error;
        throw new SealError("closed", "seal failed", { cause: error });
      } finally {
        wipe(data);
      }
    });
  }

  /** Wipes the traffic secret. Later calls fail. */
  close(): void {
    void this.#direction.queue.run(() => this.#direction.close());
  }
}

/**
 * Opens incoming data frames for one channel and direction. Any failure is
 * fatal: the opener closes and the caller must close the socket.
 */
export class RecordOpener {
  #direction: Direction;

  constructor(options: RecordOptions) {
    this.#direction = new Direction(options, "decrypt", S2C_MAX_PLAINTEXT);
  }

  get channel(): Channel {
    return this.#direction.channel;
  }

  /** Sequence number the next frame must carry. */
  get expectedSeq(): number {
    return this.#direction.seq;
  }

  /**
   * Opens one data frame and returns its plaintext without trailing zero
   * bytes. Calls resolve in call order, so pass frames in arrival order.
   */
  open(input: Uint8Array | ArrayBuffer | Frame): Promise<Bytes> {
    const direction = this.#direction;
    return direction.queue.run(async () => {
      if (direction.closed) throw new SealError("closed", "opener is closed");
      try {
        const frame =
          input instanceof Uint8Array || input instanceof ArrayBuffer ? parseFrame(input) : input;
        if (frame.kind !== FrameKind.data) {
          throw new SealError("malformed", "expected a data frame");
        }
        if (frame.channel !== direction.channel) {
          throw new SealError("malformed", "data frame on wrong channel");
        }
        if (frame.seq !== direction.seq) {
          throw new SealError("sequence", `expected seq ${direction.seq}, got ${frame.seq}`);
        }
        if (frame.payload.length < TAG_LENGTH) {
          throw new SealError("malformed", "data frame shorter than tag");
        }
        if (frame.payload.length - TAG_LENGTH > direction.maxPlaintext) {
          throw new SealError("limit", "plaintext exceeds frame limit");
        }
        const keys = await direction.keysFor(frame.seq);
        let opened: ArrayBuffer;
        try {
          opened = await crypto.subtle.decrypt(
            {
              name: "AES-GCM",
              iv: nonce(keys.iv, frame.seq),
              additionalData: frame.header,
              tagLength: 128,
            },
            keys.key,
            frame.payload,
          );
        } catch (error) {
          throw new SealError("decrypt", "data frame failed to open", { cause: error });
        }
        direction.seq = frame.seq + 1;
        const plaintext = new Uint8Array(opened);
        return direction.keepTrailingZeros ? plaintext : stripPadding(plaintext);
      } catch (error) {
        direction.close();
        if (error instanceof SealError) throw error;
        throw new SealError("closed", "open failed", { cause: error });
      }
    });
  }

  /** Wipes the traffic secret. Later calls fail. */
  close(): void {
    void this.#direction.queue.run(() => this.#direction.close());
  }
}
