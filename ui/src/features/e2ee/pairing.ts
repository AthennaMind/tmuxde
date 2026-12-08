import { z } from "zod";
import type { Transport } from "@/features/connection/transport";
import { fromBase64, fromHex, toBase64, wipe } from "./bytes";
import { DeviceName } from "@/protocol/devices";
import { SealError } from "./frame";
import type { Keystore } from "./keystore";
import { parsePairCode, derivePairPsk } from "./pairCode";
import { OrderedQueue } from "./record";
import { SessionDriver } from "./sessionDriver";
import { PUBLIC_KEY_LENGTH, deviceIdHex, formatFingerprint } from "./xwing";

// Pair mode inner exchange, JSON on N after both confirms:
//   1. node:    {"type":"pair:node","publicKey":"<base64 pk_A>","name":"<machine>"}
//   2. browser: {"type":"pair:device","publicKey":"<base64 pk_D>","name":"<device>"}
//   3. node:    {"type":"pair:done","deviceId":"<hex>"}, then it closes.
// runPairing pins nothing. Its caller pins pk_A once pair:done named this
// device's ID and, for a typed code, the user said the fingerprints match.

const PAIR_TIMEOUT_MS = 30_000;
const NAME_MAX = 64;
const CODE_ID = /^[A-Z2-7]{4}$/;
const PSK_LENGTH = 32;

const PairNodeMessage = z.object({
  type: z.literal("pair:node"),
  publicKey: z.string().min(1).max(4096),
  name: z.string().max(256),
});

const PairDoneMessage = z.object({
  type: z.literal("pair:done"),
  deviceId: z.string().regex(/^[0-9a-f]{32}$/),
});

const NodeErrorMessage = z.object({
  type: z.literal("error"),
  message: z.string(),
});

/** A code ID and its psk_pair, as an invite gives one machine. */
export interface PairPsk {
  codeId: string;
  /** psk_pair, 32 bytes. runPairing keeps its own copy. */
  psk: Uint8Array;
}

export interface PairingOptions {
  machineId: string;
  authToken: string;
  /**
   * The code as typed. Lowercase, spaces and hyphens are fine. Exactly one
   * of code and psk is set.
   */
  code?: string;
  /** A code ID and psk_pair instead of a typed code. */
  psk?: PairPsk;
  deviceName: string;
  keystore: Keystore;
  /** A fresh transport to the machine's relay socket, not yet connected. */
  transport: Transport;
  timeoutMs?: number;
}

export interface PairingResult {
  /** pk_A as the node sent it, 1216 bytes. Not pinned yet. */
  nodeKey: Uint8Array;
  /** Machine name the node sent in pair:node. */
  nodeName: string;
  /** Display form of fp(pk_A): 16 bytes, hex, groups of 4. */
  fingerprint: string;
  /** This device's ID on the node, hex. */
  deviceId: string;
}

/** What a device name field says about a name the node refuses. */
export const DEVICE_NAME_INVALID =
  "A device name needs 1 to 64 characters, without control or text direction characters.";

function clampName(name: string): string {
  const trimmed = name.trim();
  return (trimmed || "Browser").slice(0, NAME_MAX);
}

/**
 * Whether a typed device name is one the node takes. Blank is fine, it
 * means the default name. Go checks the same list in the trust store.
 */
export function deviceNameOk(name: string): boolean {
  const trimmed = name.trim();
  return trimmed === "" || DeviceName.safeParse(trimmed).success;
}

/**
 * A machine name as the node sent it, made safe to show: control and
 * format characters, bidi controls among them, removed and the rest
 * trimmed.
 */
export function shownMachineName(name: string): string {
  return name.replace(/[\p{Cc}\p{Cf}]/gu, "").trim();
}

/**
 * Whether the name a node sent differs from the hub's label for the
 * machine, after trim and case fold. The hub picks the label, so only the
 * node's own name is proof of which machine answered.
 */
export function nodeNameDiffers(nodeName: string, hubLabel: string): boolean {
  const fold = (value: string) => shownMachineName(value).toLowerCase();
  return fold(nodeName) !== fold(hubLabel);
}

/**
 * Pairs this device with one machine over its own socket. Pins nothing:
 * the result carries the node key for the caller to pin. Rejects with a
 * SealError: bad-code for a wrong or malformed code, auth for a bad token,
 * pin-conflict when the node key is pinned for another machine, malformed
 * for a device name the node refuses, connection or timeout when the socket
 * ends early.
 */
export async function runPairing(options: PairingOptions): Promise<PairingResult> {
  const deviceName = clampName(options.deviceName);
  // The node would refuse it after the handshake. Say so before any socket.
  if (!DeviceName.safeParse(deviceName).success) {
    throw new SealError("malformed", "device name is not valid");
  }
  const { codeId, psk } = await pairSecret(options);
  const { transport, keystore, machineId } = options;

  return new Promise<PairingResult>((resolve, reject) => {
    const steps = new OrderedQueue();
    let stage: "node" | "done" | "finished" = "node";
    let nodeKey: Uint8Array | undefined;
    let nodeName = "";
    let devicePublicKey: Uint8Array | undefined;
    let settled = false;

    const finish = (error: SealError | undefined, result?: PairingResult) => {
      if (settled) return;
      settled = true;
      stage = "finished";
      clearTimeout(timer);
      driver.close();
      transport.close();
      if (error) reject(error);
      else if (result) resolve(result);
    };

    const timer = setTimeout(
      () => finish(new SealError("timeout", "the machine did not answer in time")),
      options.timeoutMs ?? PAIR_TIMEOUT_MS,
    );

    const onPairMessage = async (value: unknown) => {
      if (settled) return;
      const error = NodeErrorMessage.safeParse(value);
      if (error.success) throw new SealError("handshake", error.data.message);
      if (stage === "node") {
        const message = PairNodeMessage.parse(value);
        const key = fromBase64(message.publicKey);
        if (key.length !== PUBLIC_KEY_LENGTH) {
          throw new SealError("malformed", "node public key must be 1216 bytes");
        }
        // Refuse before the node learns this device.
        await keystore.checkPin(machineId, key);
        nodeKey = key;
        nodeName = message.name;
        devicePublicKey = await keystore.devicePublicKey();
        stage = "done";
        if (
          !driver.sendPair({
            type: "pair:device",
            publicKey: toBase64(devicePublicKey),
            name: deviceName,
          })
        ) {
          throw new SealError("connection", "pairing socket closed");
        }
        return;
      }
      if (stage === "done" && nodeKey && devicePublicKey) {
        const message = PairDoneMessage.parse(value);
        const ownId = await deviceIdHex(devicePublicKey);
        if (message.deviceId !== ownId) {
          throw new SealError("malformed", "node registered another device ID");
        }
        // Check again: another pairing may have pinned this key meanwhile.
        const fp = await keystore.checkPin(machineId, nodeKey);
        finish(undefined, {
          nodeKey,
          nodeName,
          fingerprint: formatFingerprint(fromHex(fp)),
          deviceId: ownId,
        });
        return;
      }
      throw new SealError("malformed", "unexpected pair message");
    };

    const driver = new SessionDriver({
      machineId,
      authToken: options.authToken,
      pair: { codeId, psk },
      send: (frame) => transport.send(frame),
      onReady: () => {},
      onMessage: (message) => {
        // Hub errors, such as an offline machine, end the attempt.
        if (message.type === "error") {
          finish(new SealError("connection", message.message));
        }
      },
      onPairMessage: (value) => {
        void steps
          .run(() => onPairMessage(value))
          .catch((error: unknown) => {
            finish(
              error instanceof SealError
                ? error
                : new SealError("malformed", "pair message is not valid", { cause: error }),
            );
          });
      },
      onFailure: ({ error }) => finish(error),
    });
    wipe(psk);

    transport.connect({
      onOpen: () => driver.start(),
      onMessage: (data) => driver.receive(data),
      onClose: () => {
        // The node closes right after pair:done. Frames and steps still in
        // flight finish first.
        void driver
          .drained()
          .then(() =>
            steps.run(() => finish(new SealError("connection", "the pairing socket closed early"))),
          );
      },
    });
  });
}

/** The code ID and a fresh copy of psk_pair for one pairing. */
async function pairSecret(options: PairingOptions): Promise<{ codeId: string; psk: Uint8Array }> {
  if (options.psk) {
    if (options.code !== undefined)
      throw new SealError("bad-code", "give a code or a PSK, not both");
    const { codeId, psk } = options.psk;
    if (!CODE_ID.test(codeId) || psk.length !== PSK_LENGTH) {
      throw new SealError("bad-code", "pair code ID or PSK is not valid");
    }
    return { codeId, psk: new Uint8Array(psk) };
  }
  const code = parsePairCode(options.code ?? "");
  if (!code) throw new SealError("bad-code", "pair code is not valid");
  try {
    return { codeId: code.codeId, psk: await derivePairPsk(code) };
  } finally {
    wipe(code.secret);
  }
}

/** A readable name for this browser, such as "Firefox on macOS". */
export function defaultDeviceName(): string {
  if (typeof navigator === "undefined") return "Browser";
  const ua = navigator.userAgent ?? "";
  const data = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /OPR\//.test(ua)
      ? "Opera"
      : /Firefox\//.test(ua)
        ? "Firefox"
        : /Chrome\//.test(ua)
          ? "Chrome"
          : /Safari\//.test(ua)
            ? "Safari"
            : "Browser";
  const hint = data?.platform || ua;
  const platform = /iPhone/i.test(hint)
    ? "iPhone"
    : /iPad/i.test(hint)
      ? "iPad"
      : /Android/i.test(hint)
        ? "Android"
        : /CrOS|Chrome OS/i.test(hint)
          ? "ChromeOS"
          : /Mac/i.test(hint)
            ? "macOS"
            : /Win/i.test(hint)
              ? "Windows"
              : /Linux/i.test(hint)
                ? "Linux"
                : "";
  return platform ? `${browser} on ${platform}` : browser;
}
