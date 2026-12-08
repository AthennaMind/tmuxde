import {
  DEVICE_DISCONNECTED,
  DEVICE_SIGNED_OUT,
  DEVICE_TIMEOUT,
  DeviceError,
  type DeviceLink,
  revokeDevice,
} from "./deviceLink";
import type { Keystore } from "./keystore";
import { SERVER_MACHINE } from "./nodeKeySync";
import { DEVICE_NAME_INVALID } from "./pairing";
import { deviceIdHex } from "./xwing";

// Device management flows. Devices pair with the server, so every flow
// talks to machine "local" only. They take their sockets and keystore as
// arguments, so tests run them with fakes.

/** Node codes that say the server does not list this device. */
const NOT_LISTED: ReadonlySet<string> = new Set(["DEVICE_NOT_FOUND", "UNKNOWN_DEVICE", "UNPAIRED"]);

export interface ForgetOptions {
  keystore: Keystore;
  /** A link to one machine. Forget opens one to the server and closes it. */
  link(machineId: string): DeviceLink;
}

export interface ForgetResult {
  /** This device's ID, or null when it was not paired or the key did not read back. */
  deviceId: string | null;
  /** The server no longer lists this device, or never did. */
  removed: boolean;
  /** Why the server may still list it, safe to show. */
  message?: string;
}

/**
 * Forget this device. Asks the server to revoke this device once, then
 * deletes the device key and every pin, whatever the server answered. The
 * server then tells every agent. The caller signs out after. When the
 * revoke failed, the server keeps an entry no key can use. Rejects only
 * when the keystore cannot be wiped.
 */
export async function forgetThisDevice(options: ForgetOptions): Promise<ForgetResult> {
  const { keystore } = options;
  const pin = await keystore.pin(SERVER_MACHINE).catch(() => undefined);
  let result: ForgetResult = { deviceId: null, removed: true };
  if (pin) {
    let deviceId: string | null = null;
    try {
      deviceId = await deviceIdHex(await keystore.devicePublicKey());
    } catch {
      deviceId = null;
    }
    result = await revokeOnServer(options, deviceId);
  }
  await keystore.forgetAll();
  return result;
}

async function revokeOnServer(
  options: ForgetOptions,
  deviceId: string | null,
): Promise<ForgetResult> {
  if (!deviceId) {
    return {
      deviceId,
      removed: false,
      message: "This browser's device key did not read back.",
    };
  }
  const link = options.link(SERVER_MACHINE);
  try {
    await revokeDevice(link, deviceId);
    return { deviceId, removed: true };
  } catch (error) {
    // The server does not know this device. Nothing is left to remove.
    if (error instanceof DeviceError && NOT_LISTED.has(error.code)) {
      return { deviceId, removed: true };
    }
    return { deviceId, removed: false, message: describeDeviceError(error) };
  } finally {
    link.close();
  }
}

/** Plain words for a failed request to the server. */
export function describeDeviceError(error: unknown): string {
  if (!(error instanceof DeviceError)) return "Something went wrong with the server. Try again.";
  switch (error.code) {
    case "DEVICE_NOT_FOUND":
      return "The server no longer lists that device.";
    case "INVALID_NAME":
      return DEVICE_NAME_INVALID;
    case "BUSY":
      return "The server made too many pairing codes. Try again in a few minutes.";
    case "MACHINE_OFFLINE":
      return "The server cannot be reached right now. Try again.";
    case "UNPAIRED":
    case "UNKNOWN_DEVICE":
      return "The server does not recognize this browser. Pair it again first.";
    case "KEY_CHANGED":
      return "The server did not prove the key this browser pinned.";
    case "DEVICE_KEY":
      return "This browser's device key is damaged.";
    case "AUTH":
    case DEVICE_SIGNED_OUT:
      return "Your sign-in is no longer valid. Sign in again.";
    case "VERSION":
      return "The server runs another TmuxDE version. Reload the page.";
    case "UNSUPPORTED":
      return "This browser cannot do this here. HTTPS or localhost required.";
    case "INVALID_MESSAGE":
      return "The server does not manage devices yet. Update it.";
    case DEVICE_TIMEOUT:
      return "The server did not answer in time. Try again.";
    case DEVICE_DISCONNECTED:
      return "The connection to the server ended. Try again.";
    default:
      return "The server could not do this. Try again.";
  }
}
