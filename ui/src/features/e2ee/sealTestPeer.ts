import type { Transport, TransportHandlers } from "@/features/connection/transport";
import {
  type Bytes,
  concatBytes,
  constantTimeEqual,
  fromBase64,
  toBase64,
  toHex,
  utf8,
} from "./bytes";
import {
  Alert,
  type AlertCode,
  Channel,
  type Frame,
  FrameKind,
  HEADER_LENGTH,
  buildAlertFrame,
  buildFrame,
  parseFrame,
} from "./frame";
import { deriveHubPsk } from "./handshake";
import { hkdf, hkdfExpand, hkdfExtract, hmacSha256, sha256 } from "./kdf";
import { OrderedQueue, RecordOpener, RecordSealer } from "./record";
import {
  type HybridKeyPair,
  decapsulate,
  deviceIdHex,
  encapsulate,
  fingerprint,
  keyId,
} from "./xwing";

// Test peer for the browser side. It plays hub and node on one relay
// socket and follows the wire spec with the shared primitives only, apart
// from the initiator code. Tests only. Production code never imports it.

const LABEL = "tmuxde-seal-v2";
const decoder = new TextDecoder();

interface Keys {
  tsI: Bytes;
  tsR: Bytes;
  tagI: Bytes;
  tagR: Bytes;
}

async function schedule(transcript: Uint8Array, ikm: Uint8Array): Promise<Keys> {
  const th = await sha256(transcript);
  const prk = await hkdfExtract(th, ikm);
  const kcI = await hkdfExpand(prk, "tmuxde v2 confirm i", 32);
  const kcR = await hkdfExpand(prk, "tmuxde v2 confirm r", 32);
  return {
    tsI: await hkdfExpand(prk, "tmuxde v2 c2s", 32),
    tsR: await hkdfExpand(prk, "tmuxde v2 s2c", 32),
    tagI: await hmacSha256(kcI, th),
    tagR: await hmacSha256(kcR, th),
  };
}

interface Open {
  sealer: RecordSealer;
  opener: RecordOpener;
}

export interface TestPeerPairing {
  codeId: string;
  psk: Uint8Array;
  /** Fails the confirm as if the code were wrong. */
  wrong?: boolean;
}

export interface TestPeerOptions {
  /** The hub's AUTH_TOKEN. */
  authToken: string;
  /** Node key A. Without it the peer is a hub socket and closes on N. */
  node?: HybridKeyPair;
  /** Known devices, device ID hex to pk_D. */
  devices?: Map<string, Uint8Array>;
  pairing?: TestPeerPairing;
  machineName?: string;
  /** Sent on H after the hub confirm. Default auth:success and server:info. */
  welcome?: object[];
  /** Alert to send instead of a hub reply. */
  hubAlert?: AlertCode;
}

export interface ReceivedMessage {
  channel: "hub" | "node";
  value: Record<string, unknown>;
}

const DEFAULT_WELCOME = [
  { type: "auth:success", serverVersion: "test", features: ["file:upload:ack"] },
  { type: "server:info", hostname: "box", platform: "linux", uptime: 1 },
];

export class TestPeer {
  readonly received: ReceivedMessage[] = [];
  readonly frames: Frame[] = [];
  closed = false;
  #options: TestPeerOptions;
  #toBrowser: (frame: Bytes) => void;
  #onClose: () => void;
  #queue = new OrderedQueue();
  #hubKeys: Keys | undefined;
  #hub: Open | undefined;
  #nodeKeys: Keys | undefined;
  #nodeMode: "device" | "pair" | undefined;
  #node: Open | undefined;
  #nodeConfirmed = false;

  constructor(options: TestPeerOptions, toBrowser: (frame: Bytes) => void, onClose: () => void) {
    this.#options = options;
    this.#toBrowser = toBrowser;
    this.#onClose = onClose;
  }

  get hubOpen(): boolean {
    return this.#hub !== undefined;
  }

  get nodeOpen(): boolean {
    return this.#nodeConfirmed;
  }

  /** Message types the browser sent, in order. */
  types(channel?: "hub" | "node"): string[] {
    return this.received
      .filter((message) => channel === undefined || message.channel === channel)
      .map((message) => String(message.value.type));
  }

  receive(data: Uint8Array): Promise<void> {
    const copy = new Uint8Array(data);
    return this.#queue.run(() => this.#handle(copy));
  }

  /** Waits for every frame handed to receive so far. */
  idle(): Promise<void> {
    return this.#queue.run(() => undefined);
  }

  sendHub(value: object): Promise<void> {
    return this.#queue.run(async () => {
      if (!this.#hub) throw new Error("hub channel not open");
      this.#out(await this.#hub.sealer.seal(utf8(JSON.stringify(value))));
    });
  }

  sendNode(value: object): Promise<void> {
    return this.#queue.run(async () => {
      if (!this.#node) throw new Error("node channel not open");
      this.#out(await this.#node.sealer.seal(utf8(JSON.stringify(value))));
    });
  }

  /** Sends raw bytes, such as a forged frame. */
  sendRaw(frame: Uint8Array): Promise<void> {
    return this.#queue.run(() => this.#out(new Uint8Array(frame)));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.#onClose();
  }

  #out(frame: Bytes): void {
    if (!this.closed) this.#toBrowser(frame);
  }

  #alertAndClose(channel: Channel, code: AlertCode): void {
    this.#out(buildAlertFrame(channel, code));
    this.close();
  }

  async #handle(data: Bytes): Promise<void> {
    if (this.closed) return;
    const frame = parseFrame(data);
    this.frames.push(frame);
    if (frame.channel === Channel.hub) await this.#onHub(frame);
    else if (frame.channel === Channel.node) await this.#onNode(frame);
    else this.close();
  }

  async #onHub(frame: Frame): Promise<void> {
    if (frame.kind === FrameKind.hello) {
      if (this.#options.hubAlert) {
        this.#alertAndClose(Channel.hub, this.#options.hubAlert);
        return;
      }
      const pkE = frame.payload.subarray(1);
      const enc = await encapsulate(pkE);
      const reply = buildFrame(
        Channel.hub,
        FrameKind.reply,
        concatBytes(Uint8Array.of(3), enc.ciphertext),
      );
      this.#hubKeys = await schedule(
        concatBytes(utf8(LABEL), frame.bytes, reply),
        concatBytes(enc.sharedSecret, await deriveHubPsk(this.#options.authToken)),
      );
      this.#out(reply);
      return;
    }
    const keys = this.#hubKeys;
    if (frame.kind !== FrameKind.data || !keys) {
      this.close();
      return;
    }
    if (!this.#hub) {
      const confirmOpener = new RecordOpener({
        channel: Channel.hub,
        trafficSecret: keys.tsI,
        keepTrailingZeros: true,
      });
      let tag: Bytes | undefined;
      try {
        tag = await confirmOpener.open(frame);
      } catch {
        tag = undefined;
      }
      if (!tag || !constantTimeEqual(tag, keys.tagI)) {
        this.#alertAndClose(Channel.hub, Alert.auth);
        return;
      }
      const opener = new RecordOpener({
        channel: Channel.hub,
        trafficSecret: keys.tsI,
        startSeq: 1,
      });
      const sealer = new RecordSealer({ channel: Channel.hub, trafficSecret: keys.tsR });
      this.#out(await sealer.seal(keys.tagR));
      this.#hub = { sealer, opener };
      for (const message of this.#options.welcome ?? DEFAULT_WELCOME) {
        this.#out(await sealer.seal(utf8(JSON.stringify(message))));
      }
      return;
    }
    const value = JSON.parse(decoder.decode(await this.#hub.opener.open(frame))) as Record<
      string,
      unknown
    >;
    this.received.push({ channel: "hub", value });
    if (value.type === "ping") {
      this.#out(
        await this.#hub.sealer.seal(
          utf8(JSON.stringify({ type: "pong", timestamp: value.timestamp })),
        ),
      );
    }
  }

  async #onNode(frame: Frame): Promise<void> {
    // The hub forwards N only after its confirm, and never for hub sockets.
    if (!this.#hub || !this.#options.node) {
      this.close();
      return;
    }
    if (frame.kind === FrameKind.hello) {
      const mode = frame.payload[0];
      if (mode === 1) await this.#deviceHello(frame, this.#options.node);
      else if (mode === 2) await this.#pairHello(frame);
      else this.#alertAndClose(Channel.node, Alert.handshake);
      return;
    }
    const keys = this.#nodeKeys;
    if (frame.kind !== FrameKind.data || !keys) {
      this.close();
      return;
    }
    if (!this.#nodeConfirmed) {
      const confirmOpener = new RecordOpener({
        channel: Channel.node,
        trafficSecret: keys.tsI,
        keepTrailingZeros: true,
      });
      let tag: Bytes | undefined;
      try {
        tag = await confirmOpener.open(frame);
      } catch {
        tag = undefined;
      }
      if (!tag || !constantTimeEqual(tag, keys.tagI) || this.#options.pairing?.wrong) {
        if (this.#nodeMode === "pair") this.#alertAndClose(Channel.node, Alert.badCode);
        else this.close();
        return;
      }
      const opener = new RecordOpener({
        channel: Channel.node,
        trafficSecret: keys.tsI,
        startSeq: 1,
      });
      const sealer = new RecordSealer({ channel: Channel.node, trafficSecret: keys.tsR });
      this.#node = { sealer, opener };
      this.#nodeConfirmed = true;
      if (this.#nodeMode === "pair") {
        this.#out(await sealer.seal(keys.tagR));
        this.#out(
          await sealer.seal(
            utf8(
              JSON.stringify({
                type: "pair:node",
                publicKey: toBase64(this.#options.node.publicKey),
                name: this.#options.machineName ?? "machine",
              }),
            ),
          ),
        );
      }
      return;
    }
    const node = this.#node;
    if (!node) {
      this.close();
      return;
    }
    const value = JSON.parse(decoder.decode(await node.opener.open(frame))) as Record<
      string,
      unknown
    >;
    this.received.push({ channel: "node", value });
    if (this.#nodeMode === "pair" && value.type === "pair:device") {
      const pkD = fromBase64(String(value.publicKey));
      const id = await deviceIdHex(pkD);
      const devices = this.#options.devices ?? new Map<string, Uint8Array>();
      devices.set(id, pkD);
      this.#options.devices = devices;
      this.#out(await node.sealer.seal(utf8(JSON.stringify({ type: "pair:done", deviceId: id }))));
      this.close();
    }
  }

  async #deviceHello(frame: Frame, node: HybridKeyPair): Promise<void> {
    const p = frame.payload;
    if (p.length !== 2377) {
      this.#alertAndClose(Channel.node, Alert.handshake);
      return;
    }
    if (!constantTimeEqual(p.subarray(1, 9), await keyId(node.publicKey))) {
      this.#alertAndClose(Channel.node, Alert.nodeKey);
      return;
    }
    const devices = this.#options.devices ?? new Map<string, Uint8Array>();
    if (devices.size === 0) {
      this.#alertAndClose(Channel.node, Alert.unpaired);
      return;
    }
    const pkE = p.subarray(9, 9 + 1216);
    const ctA = p.subarray(1225, 1225 + 1120);
    const sealedId = p.subarray(2345);
    const ssA = await decapsulate(ctA, node.privateKey);
    const sealedPart = frame.bytes.subarray(0, HEADER_LENGTH + 2345);
    const salt = await sha256(
      concatBytes(utf8(LABEL), sealedPart, await fingerprint(node.publicKey)),
    );
    const kId = await hkdf(ssA, salt, "tmuxde v2 device id", 32);
    const aes = await crypto.subtle.importKey("raw", kId, "AES-GCM", false, ["decrypt"]);
    let pkD: Uint8Array | undefined;
    try {
      const id = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: new Uint8Array(12), additionalData: sealedPart },
        aes,
        sealedId,
      );
      pkD = devices.get(toHex(new Uint8Array(id)));
    } catch {
      pkD = undefined;
    }
    if (!pkD) {
      this.#alertAndClose(Channel.node, Alert.unknownDevice);
      return;
    }
    const encD = await encapsulate(pkD);
    const encE = await encapsulate(pkE);
    const replyNoTag = buildFrame(
      Channel.node,
      FrameKind.reply,
      concatBytes(Uint8Array.of(1), encD.ciphertext, encE.ciphertext),
    );
    const keys = await schedule(
      concatBytes(
        utf8(LABEL),
        frame.bytes,
        replyNoTag,
        await fingerprint(node.publicKey),
        await fingerprint(pkD),
      ),
      concatBytes(ssA, encD.sharedSecret, encE.sharedSecret),
    );
    this.#nodeKeys = keys;
    this.#nodeMode = "device";
    this.#out(concatBytes(replyNoTag, keys.tagR));
  }

  async #pairHello(frame: Frame): Promise<void> {
    const pairing = this.#options.pairing;
    const codeId = decoder.decode(frame.payload.subarray(1, 5));
    // Like the Go node: a code ID that is not live gets a decoy reply under
    // a random PSK, so the confirm fails with bad-code as for a wrong secret.
    const psk =
      pairing?.codeId === codeId ? pairing.psk : crypto.getRandomValues(new Uint8Array(32));
    const pkE = frame.payload.subarray(5);
    const enc = await encapsulate(pkE);
    const reply = buildFrame(
      Channel.node,
      FrameKind.reply,
      concatBytes(Uint8Array.of(2), enc.ciphertext),
    );
    this.#nodeKeys = await schedule(
      concatBytes(utf8(LABEL), frame.bytes, reply),
      concatBytes(enc.sharedSecret, psk),
    );
    this.#nodeMode = "pair";
    this.#out(reply);
  }
}

/** Fake transport that wires a RelayClient or pairing run to a TestPeer. */
export class PeerTransport implements Transport {
  static instances: PeerTransport[] = [];
  peer: TestPeer | undefined;
  closed = false;
  bufferedAmount = 0;
  #handlers: TransportHandlers | undefined;
  #open = false;
  readonly #options: () => TestPeerOptions;
  readonly #autoOpen: boolean;

  /** With autoOpen the socket opens on its own right after connect. */
  constructor(options: () => TestPeerOptions, autoOpen = false) {
    this.#options = options;
    this.#autoOpen = autoOpen;
    PeerTransport.instances.push(this);
  }

  get isOpen(): boolean {
    return this.#open && !this.closed;
  }

  connect(handlers: TransportHandlers): void {
    this.#handlers = handlers;
    this.peer = new TestPeer(
      this.#options(),
      (frame) => {
        if (!this.closed) this.#handlers?.onMessage(frame.slice().buffer);
      },
      () => this.serverClose(),
    );
    if (this.#autoOpen) queueMicrotask(() => this.open());
  }

  /** The socket opens. The browser then sends its H hello. */
  open(): void {
    this.#open = true;
    this.#handlers?.onOpen();
  }

  send(frame: Uint8Array): void {
    if (!this.isOpen || !this.peer) return;
    void this.peer.receive(frame);
  }

  /** Text frames are not allowed. This delivers one anyway. */
  deliverText(text: string): void {
    const onMessage = this.#handlers?.onMessage as ((data: unknown) => void) | undefined;
    onMessage?.(text);
  }

  /** The server side closes the socket. */
  serverClose(): void {
    if (this.closed) return;
    this.#open = false;
    const handlers = this.#handlers;
    this.closed = true;
    handlers?.onClose();
  }

  close(): void {
    this.closed = true;
    this.#open = false;
    this.#handlers = undefined;
    if (this.peer) this.peer.closed = true;
  }
}
