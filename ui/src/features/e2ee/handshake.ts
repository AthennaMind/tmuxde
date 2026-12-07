import { type Bytes, concatBytes, constantTimeEqual, copyBytes, utf8, wipe } from "./bytes";
import {
  C2S_MAX_PLAINTEXT,
  Channel,
  FrameKind,
  S2C_MAX_PLAINTEXT,
  SealError,
  alertError,
  buildFrame,
  encodeHeader,
  parseAlert,
  parseFrame,
} from "./frame";
import { hkdf, hkdfExpand, hkdfExtract, hmacSha256, sha256 } from "./kdf";
import { RecordOpener, RecordSealer } from "./record";
import {
  CIPHERTEXT_LENGTH,
  type EncapsulationRandom,
  type HybridKeyPair,
  type KeyPairSecrets,
  PUBLIC_KEY_LENGTH,
  decapsulate,
  deviceId,
  encapsulate,
  fingerprint,
  generateKeyPair,
  keyId,
} from "./xwing";

// Handshake initiator for device and pair mode on channel N and hub mode on
// channel H. One round trip. See the wire spec for layouts.
//
// T  = "tmuxde-seal-v2" ‖ hello ‖ reply without tag_r ‖ S
// th = SHA-256(T)
// prk = Extract(salt=th, ikm), then ts_i, ts_r, kc_i, kc_r by Expand.
// tag_i = HMAC(kc_i, th), tag_r = HMAC(kc_r, th).
//
// Device mode: tag_r is in the reply. The initiator checks it, then sends
// data seq 0 = tag_i. PSK modes: the initiator sends data seq 0 = tag_i
// first. The responder answers with data seq 0 = tag_r. Application data
// starts at seq 1 on each side.

export type HandshakeMode = "device" | "pair" | "hub";

const MODE_BYTE = { device: 1, pair: 2, hub: 3 } as const;
const PROTOCOL_LABEL = "tmuxde-seal-v2";
const LABEL_C2S = "tmuxde v2 c2s";
const LABEL_S2C = "tmuxde v2 s2c";
const LABEL_CONFIRM_I = "tmuxde v2 confirm i";
const LABEL_CONFIRM_R = "tmuxde v2 confirm r";
const LABEL_DEVICE_ID = "tmuxde v2 device id";
const LABEL_STREAM = "tmuxde v2 stream ";
const HUB_PSK_SALT = "tmuxde v2 hub psk";
const TAG_LENGTH = 32;
const PSK_LENGTH = 32;
const CODE_ID_LENGTH = 4;
const SEALED_ID_LENGTH = 32;
const DEVICE_REPLY_LENGTH = 1 + CIPHERTEXT_LENGTH * 2 + TAG_LENGTH;
const PSK_REPLY_LENGTH = 1 + CIPHERTEXT_LENGTH;

export interface DeviceHelloParams {
  mode: "device";
  /** Pinned node public key pk_A, 1216 bytes. */
  nodePublicKey: Uint8Array;
  /** This device's key pair D. */
  device: HybridKeyPair;
}

export interface PairHelloParams {
  mode: "pair";
  /** Four ASCII characters from the pair code. */
  codeId: string;
  /** psk_pair from derivePairPsk. */
  psk: Uint8Array;
}

export interface HubHelloParams {
  mode: "hub";
  /** psk_hub from deriveHubPsk. */
  psk: Uint8Array;
}

export type HelloParams = DeviceHelloParams | PairHelloParams | HubHelloParams;

/** Fixed randomness. Tests and vectors only. */
export interface HandshakeTestRandom {
  /** Ephemeral key E. */
  ephemeral?: KeyPairSecrets;
  /** Encapsulation to pk_A in device mode. */
  nodeEncapsulation?: EncapsulationRandom;
}

/**
 * An established channel. The sealer seals this side's data and the opener
 * opens the peer's data, each with its own sequence counter. Send frames in
 * the order seal resolves and pass frames to open in arrival order.
 */
export interface SealSession {
  readonly mode: HandshakeMode;
  readonly channel: Channel;
  /** Next seq is 1. Seq 0 was the confirm. */
  readonly sealer: RecordSealer;
  /** Device mode expects seq 0 next. PSK modes expect seq 1. */
  readonly opener: RecordOpener;
  /** Wipes both traffic secrets. */
  close(): void;
}

export interface ReplyResult {
  /** Data frame seq 0 with plaintext tag_i. Send it right away. */
  confirm: Bytes;
  /**
   * Device mode: the session, since the reply carried a valid tag_r. PSK
   * modes: undefined. Pass the responder's next frame to onConfirm first.
   */
  session: SealSession | undefined;
}

export interface HelloResult {
  /** Full hello frame to send. */
  hello: Bytes;
  state: InitiatorHandshake;
}

/** psk_hub = HKDF(ikm=UTF8(AUTH_TOKEN), salt="tmuxde v2 hub psk", info="", 32). */
export function deriveHubPsk(authToken: string): Promise<Bytes> {
  return hkdf(utf8(authToken), HUB_PSK_SALT, new Uint8Array(0), PSK_LENGTH);
}

/**
 * Update stream traffic secrets from the control exporter:
 * ss_t = Expand(exp, "tmuxde v2 stream " ‖ ticket, 32), then ts_i and ts_r
 * with prk = ss_t. The agent is the initiator. There is no confirm.
 */
export async function deriveStreamSecrets(
  exporter: Uint8Array,
  ticket: Uint8Array | string,
): Promise<{ tsI: Bytes; tsR: Bytes }> {
  const ticketBytes = typeof ticket === "string" ? utf8(ticket) : ticket;
  const ssT = await hkdfExpand(exporter, concatBytes(utf8(LABEL_STREAM), ticketBytes), 32);
  try {
    return {
      tsI: await hkdfExpand(ssT, LABEL_C2S, 32),
      tsR: await hkdfExpand(ssT, LABEL_S2C, 32),
    };
  } finally {
    wipe(ssT);
  }
}

function channelFor(mode: HandshakeMode): Channel {
  return mode === "hub" ? Channel.hub : Channel.node;
}

function handshakeFailure(message: string, cause: unknown): SealError {
  if (cause instanceof SealError) return cause;
  return new SealError("handshake", message, { cause });
}

interface DeviceState {
  nodePublicKey: Bytes;
  device: HybridKeyPair;
  ssA: Bytes;
}

/** PSK mode state between the initiator confirm and the responder confirm. */
interface PendingConfirm {
  session: SealSession;
  /** Opens only the responder confirm at seq 0, with exact bytes. */
  confirmOpener: RecordOpener;
  tagR: Bytes;
}

function newSession(
  mode: HandshakeMode,
  channel: Channel,
  sealer: RecordSealer,
  opener: RecordOpener,
): SealSession {
  return {
    mode,
    channel,
    sealer,
    opener,
    close() {
      sealer.close();
      opener.close();
    },
  };
}

/**
 * Initiator state of one handshake. Call onReply once. In pair and hub mode
 * call onConfirm once more with the responder's next frame. Any error is
 * final: close the socket. Call dispose when the socket closes early.
 */
export class InitiatorHandshake {
  readonly mode: HandshakeMode;
  readonly channel: Channel;
  readonly hello: Bytes;
  #ephemeral: HybridKeyPair | undefined;
  #device: DeviceState | undefined;
  #psk: Bytes | undefined;
  #state: "reply" | "confirm" | "done" = "reply";
  #pending: PendingConfirm | undefined;

  constructor(
    mode: HandshakeMode,
    hello: Bytes,
    ephemeral: HybridKeyPair,
    device: DeviceState | undefined,
    psk: Bytes | undefined,
  ) {
    this.mode = mode;
    this.channel = channelFor(mode);
    this.hello = hello;
    this.#ephemeral = ephemeral;
    this.#device = device;
    this.#psk = psk;
  }

  /**
   * Handles the reply frame and returns the confirm to send. An alert frame
   * throws SealError with that alert. Any defect throws SealError.
   */
  async onReply(replyData: Uint8Array | ArrayBuffer): Promise<ReplyResult> {
    if (this.#state !== "reply") throw new SealError("closed", "reply already handled");
    this.#state = "done";
    const ephemeral = this.#ephemeral;
    if (!ephemeral) throw new SealError("closed", "handshake disposed");
    const secrets: (Bytes | undefined)[] = [];
    try {
      const reply = parseFrame(replyData);
      if (reply.channel !== this.channel) {
        throw new SealError("malformed", "reply on wrong channel");
      }
      if (reply.kind === FrameKind.alert) throw alertError(parseAlert(reply));
      if (reply.kind !== FrameKind.reply)
        throw new SealError("malformed", "expected a reply frame");
      const payload = reply.payload;
      const expectedLength = this.mode === "device" ? DEVICE_REPLY_LENGTH : PSK_REPLY_LENGTH;
      if (payload.length !== expectedLength || payload[0] !== MODE_BYTE[this.mode]) {
        throw new SealError("malformed", "reply does not match hello mode");
      }

      let transcriptReply: Bytes;
      let binding: Bytes;
      let ikm: Bytes;
      let replyTag: Bytes | undefined;
      if (this.mode === "device") {
        const device = this.#device;
        if (!device) throw new SealError("closed", "handshake disposed");
        const ctD = payload.subarray(1, 1 + CIPHERTEXT_LENGTH);
        const ctE = payload.subarray(1 + CIPHERTEXT_LENGTH, 1 + CIPHERTEXT_LENGTH * 2);
        replyTag = payload.subarray(1 + CIPHERTEXT_LENGTH * 2);
        transcriptReply = reply.bytes.subarray(0, reply.bytes.length - TAG_LENGTH);
        const ssD = await decapsulate(ctD, device.device.privateKey);
        secrets.push(ssD);
        const ssE = await decapsulate(ctE, ephemeral.privateKey);
        secrets.push(ssE);
        ikm = concatBytes(device.ssA, ssD, ssE);
        binding = concatBytes(
          await fingerprint(device.nodePublicKey),
          await fingerprint(device.device.publicKey),
        );
      } else {
        const psk = this.#psk;
        if (!psk) throw new SealError("closed", "handshake disposed");
        const ssE = await decapsulate(payload.subarray(1), ephemeral.privateKey);
        secrets.push(ssE);
        transcriptReply = reply.bytes;
        ikm = concatBytes(ssE, psk);
        binding = new Uint8Array(0);
      }
      secrets.push(ikm);

      const transcriptHash = await sha256(
        concatBytes(utf8(PROTOCOL_LABEL), this.hello, transcriptReply, binding),
      );
      const prk = await hkdfExtract(transcriptHash, ikm);
      secrets.push(prk);
      const tsI = await hkdfExpand(prk, LABEL_C2S, 32);
      secrets.push(tsI);
      const tsR = await hkdfExpand(prk, LABEL_S2C, 32);
      secrets.push(tsR);
      const kcI = await hkdfExpand(prk, LABEL_CONFIRM_I, 32);
      secrets.push(kcI);
      const kcR = await hkdfExpand(prk, LABEL_CONFIRM_R, 32);
      secrets.push(kcR);
      const tagI = await hmacSha256(kcI, transcriptHash);
      secrets.push(tagI);
      const tagR = await hmacSha256(kcR, transcriptHash);
      secrets.push(tagR);

      if (replyTag && !constantTimeEqual(replyTag, tagR)) {
        throw new SealError("confirm", "node confirm tag does not match");
      }

      // Sealer and openers keep their own copies of ts_i and ts_r.
      const sealer = new RecordSealer({
        channel: this.channel,
        trafficSecret: tsI,
        maxPlaintext: C2S_MAX_PLAINTEXT,
      });
      const confirm = await sealer.seal(tagI);
      if (this.mode === "device") {
        const opener = new RecordOpener({
          channel: this.channel,
          trafficSecret: tsR,
          maxPlaintext: S2C_MAX_PLAINTEXT,
        });
        return { confirm, session: newSession(this.mode, this.channel, sealer, opener) };
      }
      const opener = new RecordOpener({
        channel: this.channel,
        trafficSecret: tsR,
        maxPlaintext: S2C_MAX_PLAINTEXT,
        startSeq: 1,
      });
      const confirmOpener = new RecordOpener({
        channel: this.channel,
        trafficSecret: tsR,
        maxPlaintext: TAG_LENGTH,
        keepTrailingZeros: true,
      });
      this.#pending = {
        session: newSession(this.mode, this.channel, sealer, opener),
        confirmOpener,
        tagR: copyBytes(tagR),
      };
      this.#state = "confirm";
      return { confirm, session: undefined };
    } catch (error) {
      throw handshakeFailure("handshake failed", error);
    } finally {
      wipe(...secrets);
      this.#dropKeys();
    }
  }

  /**
   * PSK modes only. Checks the responder's first frame, data seq 0 with
   * plaintext tag_r, and returns the session. Application data starts at
   * seq 1 on both sides. An alert frame throws its alert, a hint only.
   */
  async onConfirm(frameData: Uint8Array | ArrayBuffer): Promise<SealSession> {
    const pending = this.#pending;
    if (this.#state !== "confirm" || !pending) {
      throw new SealError("closed", "no responder confirm expected");
    }
    this.#state = "done";
    this.#pending = undefined;
    try {
      const frame = parseFrame(frameData);
      if (frame.channel === this.channel && frame.kind === FrameKind.alert) {
        // Plaintext alert after a failed confirm. A hint only.
        throw alertError(parseAlert(frame));
      }
      let plaintext: Bytes;
      try {
        plaintext = await pending.confirmOpener.open(frame);
      } catch (error) {
        throw new SealError("confirm", "responder confirm failed to open", { cause: error });
      }
      if (!constantTimeEqual(plaintext, pending.tagR)) {
        throw new SealError("confirm", "responder confirm tag does not match");
      }
      return pending.session;
    } catch (error) {
      pending.session.close();
      throw handshakeFailure("handshake failed", error);
    } finally {
      pending.confirmOpener.close();
      wipe(pending.tagR);
    }
  }

  /** Abandons the handshake and wipes its secrets. Safe to call more than once. */
  dispose(): void {
    this.#state = "done";
    this.#dropKeys();
    const pending = this.#pending;
    this.#pending = undefined;
    if (pending) {
      pending.session.close();
      pending.confirmOpener.close();
      wipe(pending.tagR);
    }
  }

  #dropKeys(): void {
    if (this.#ephemeral) wipe(this.#ephemeral.privateKey.mlkemSeed);
    this.#ephemeral = undefined;
    if (this.#device) wipe(this.#device.ssA);
    this.#device = undefined;
    wipe(this.#psk);
    this.#psk = undefined;
  }
}

/**
 * Builds the hello frame for one handshake. Returns the frame to send and
 * the state that handles the reply.
 */
export async function createHello(
  params: HelloParams,
  testRandom?: HandshakeTestRandom,
): Promise<HelloResult> {
  const mode = params.mode;
  const channel = channelFor(mode);
  const ephemeral = await generateKeyPair(testRandom?.ephemeral);
  try {
    if (params.mode === "device") {
      return await deviceHello(params, ephemeral, testRandom?.nodeEncapsulation);
    }
    let payload: Bytes;
    if (params.mode === "pair") {
      if (!/^[A-Z2-7]{4}$/.test(params.codeId)) {
        throw new RangeError("pair code ID must be 4 base32 characters");
      }
      const codeId = utf8(params.codeId);
      if (codeId.length !== CODE_ID_LENGTH) throw new RangeError("pair code ID must be 4 bytes");
      payload = concatBytes(Uint8Array.of(MODE_BYTE.pair), codeId, ephemeral.publicKey);
    } else {
      payload = concatBytes(Uint8Array.of(MODE_BYTE.hub), ephemeral.publicKey);
    }
    if (params.psk.length !== PSK_LENGTH) throw new RangeError("psk must be 32 bytes");
    const hello = buildFrame(channel, FrameKind.hello, payload);
    const state = new InitiatorHandshake(mode, hello, ephemeral, undefined, copyBytes(params.psk));
    return { hello, state };
  } catch (error) {
    wipe(ephemeral.privateKey.mlkemSeed);
    throw error;
  }
}

async function deviceHello(
  params: DeviceHelloParams,
  ephemeral: HybridKeyPair,
  nodeEncapsulation: EncapsulationRandom | undefined,
): Promise<HelloResult> {
  const nodePublicKey = copyBytes(params.nodePublicKey);
  if (nodePublicKey.length !== PUBLIC_KEY_LENGTH) {
    throw new RangeError("node public key must be 1216 bytes");
  }
  if (params.device.publicKey.length !== PUBLIC_KEY_LENGTH) {
    throw new RangeError("device public key must be 1216 bytes");
  }
  const { ciphertext: ctA, sharedSecret: ssA } = await encapsulate(
    nodePublicKey,
    nodeEncapsulation,
  );
  let kId: Bytes | undefined;
  try {
    const nodeKid = await keyId(nodePublicKey);
    const header = encodeHeader(Channel.node, FrameKind.hello);
    // P covers the hello frame from offset 0 through the end of ct_A.
    const sealedPart = concatBytes(
      header,
      Uint8Array.of(MODE_BYTE.device),
      nodeKid,
      ephemeral.publicKey,
      ctA,
    );
    const salt = await sha256(
      concatBytes(utf8(PROTOCOL_LABEL), sealedPart, await fingerprint(nodePublicKey)),
    );
    kId = await hkdf(ssA, salt, LABEL_DEVICE_ID, 32);
    const aesKey = await crypto.subtle.importKey("raw", kId, "AES-GCM", false, ["encrypt"]);
    const sealedId = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: "AES-GCM", iv: new Uint8Array(12), additionalData: sealedPart, tagLength: 128 },
        aesKey,
        await deviceId(params.device.publicKey),
      ),
    );
    if (sealedId.length !== SEALED_ID_LENGTH) throw new Error("sealed device ID has wrong size");
    const hello = concatBytes(sealedPart, sealedId);
    const state = new InitiatorHandshake(
      "device",
      hello,
      ephemeral,
      { nodePublicKey, device: params.device, ssA },
      undefined,
    );
    return { hello, state };
  } catch (error) {
    wipe(ssA);
    throw error;
  } finally {
    wipe(kId);
  }
}
