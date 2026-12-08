import { type Bytes, readU64, toBytes, u64 } from "./bytes";

// Seal frame: an 11 byte header, then the payload.
//   0     version, 2
//   1     channel
//   2     kind: 1 hello, 2 reply, 3 data, 4 alert
//   3..10 seq, big-endian, 0 unless kind is data

export const SEAL_VERSION = 2;
export const HEADER_LENGTH = 11;
export const TAG_LENGTH = 16;
/** Header plus GCM tag. */
export const SEAL_OVERHEAD = HEADER_LENGTH + TAG_LENGTH;
/** Largest plaintext from browser or agent to hub or node. */
export const C2S_MAX_PLAINTEXT = 1 << 20;
/** Largest plaintext from hub or node to browser or agent. */
export const S2C_MAX_PLAINTEXT = 2 << 20;
/** Largest frame of any kind. */
export const MAX_FRAME_LENGTH = S2C_MAX_PLAINTEXT + SEAL_OVERHEAD;
/** Data frames close at this sequence number. Valid seq is below it. */
export const SEQ_LIMIT = 2 ** 40;
/** Data frames per key epoch. Epoch e = seq >> 16. */
export const EPOCH_FRAMES = 1 << 16;

export const Channel = {
  hub: 0,
  node: 1,
  control: 2,
  stream: 3,
} as const;
export type Channel = (typeof Channel)[keyof typeof Channel];

export const FrameKind = {
  hello: 1,
  reply: 2,
  data: 3,
  alert: 4,
} as const;
export type FrameKind = (typeof FrameKind)[keyof typeof FrameKind];

export const Alert = {
  version: 1,
  unpaired: 2,
  unknownDevice: 3,
  badCode: 4,
  auth: 5,
  nodeKey: 6,
  handshake: 7,
  busy: 8,
} as const;
export type AlertCode = (typeof Alert)[keyof typeof Alert];

const ALERT_NAMES = {
  1: "version",
  2: "unpaired",
  3: "unknown-device",
  4: "bad-code",
  5: "auth",
  6: "node-key",
  7: "handshake",
  8: "busy",
} as const satisfies Record<AlertCode, string>;
export type AlertName = (typeof ALERT_NAMES)[AlertCode];

export function isAlertCode(code: number): code is AlertCode {
  return Object.hasOwn(ALERT_NAMES, code);
}

export function alertName(code: AlertCode): AlertName {
  return ALERT_NAMES[code];
}

/**
 * Why the seal layer failed. Alert names come from a received alert frame or
 * name the matching local failure. The rest are local:
 * malformed frame, confirm tag mismatch, decrypt failure, sequence mismatch,
 * size limit and use after close. Pairing adds: socket lost before the end,
 * no answer in time, node key already pinned under another machine and a
 * browser without the needed WebCrypto support. The keystore adds a stored
 * device key that no longer reads back.
 */
export type SealErrorReason =
  | AlertName
  | "malformed"
  | "confirm"
  | "decrypt"
  | "sequence"
  | "limit"
  | "closed"
  | "connection"
  | "timeout"
  | "pin-conflict"
  | "unsupported"
  | "device-key";

export class SealError extends Error {
  override readonly name = "SealError";
  readonly reason: SealErrorReason;
  /** Set when the error came from a received alert frame. Alerts are unauthenticated hints. */
  readonly alert: AlertCode | undefined;

  constructor(
    reason: SealErrorReason,
    message: string,
    options?: { alert?: AlertCode; cause?: unknown },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.reason = reason;
    this.alert = options?.alert;
  }
}

/** Error for a received alert code. */
export function alertError(code: AlertCode): SealError {
  const name = alertName(code);
  return new SealError(name, `peer sent alert ${name}`, { alert: code });
}

const isChannel = (value: number): value is Channel => value >= 0 && value <= 3;
const isFrameKind = (value: number): value is FrameKind => value >= 1 && value <= 4;

export interface Frame {
  channel: Channel;
  kind: FrameKind;
  seq: number;
  /** The 11 header bytes, the AAD of a data frame. */
  header: Bytes;
  payload: Bytes;
  /** The whole frame, header included. */
  bytes: Bytes;
}

export function encodeHeader(channel: Channel, kind: FrameKind, seq = 0): Bytes {
  if (kind !== FrameKind.data && seq !== 0) {
    throw new RangeError("only data frames carry a sequence number");
  }
  if (seq >= SEQ_LIMIT) throw new RangeError("sequence number exhausted");
  const header = new Uint8Array(HEADER_LENGTH);
  header[0] = SEAL_VERSION;
  header[1] = channel;
  header[2] = kind;
  header.set(u64(seq), 3);
  return header;
}

export function buildFrame(channel: Channel, kind: FrameKind, payload: Uint8Array, seq = 0): Bytes {
  const frame = new Uint8Array(HEADER_LENGTH + payload.length);
  frame.set(encodeHeader(channel, kind, seq), 0);
  frame.set(payload, HEADER_LENGTH);
  return frame;
}

export function buildAlertFrame(channel: Channel, code: AlertCode): Bytes {
  return buildFrame(channel, FrameKind.alert, Uint8Array.of(code));
}

/**
 * Parses and checks a frame header. Throws SealError on any defect. Every
 * defect closes the socket. A version byte other than 2 reports "version".
 */
export function parseFrame(data: Uint8Array | ArrayBuffer): Frame {
  const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : toBytes(data);
  if (bytes.length < HEADER_LENGTH) throw new SealError("malformed", "frame shorter than header");
  const version = bytes[0] ?? 0;
  const channel = bytes[1] ?? 0;
  const kind = bytes[2] ?? 0;
  if (version !== SEAL_VERSION) {
    throw new SealError("version", `unsupported seal version ${version}`);
  }
  if (bytes.length > MAX_FRAME_LENGTH) throw new SealError("limit", "frame above size limit");
  if (!isChannel(channel)) throw new SealError("malformed", `unknown channel ${channel}`);
  if (!isFrameKind(kind)) throw new SealError("malformed", `unknown frame kind ${kind}`);
  let seq: number;
  try {
    seq = readU64(bytes, 3);
  } catch {
    throw new SealError("sequence", "sequence number out of range");
  }
  if (kind !== FrameKind.data && seq !== 0) {
    throw new SealError("malformed", "sequence number on a non-data frame");
  }
  if (seq >= SEQ_LIMIT) throw new SealError("sequence", "sequence number out of range");
  return {
    channel,
    kind,
    seq,
    header: bytes.subarray(0, HEADER_LENGTH),
    payload: bytes.subarray(HEADER_LENGTH),
    bytes,
  };
}

/** Reads the code of an alert frame. Throws on a malformed payload or unknown code. */
export function parseAlert(frame: Frame): AlertCode {
  if (frame.kind !== FrameKind.alert) throw new SealError("malformed", "not an alert frame");
  const code = frame.payload[0];
  if (frame.payload.length !== 1 || code === undefined) {
    throw new SealError("malformed", "alert payload must be one byte");
  }
  if (!isAlertCode(code)) throw new SealError("malformed", `unknown alert ${code}`);
  return code;
}
