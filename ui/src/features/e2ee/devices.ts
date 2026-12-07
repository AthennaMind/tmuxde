import type { MachineInfo } from "@/protocol/machines";
import { wipe } from "./bytes";
import {
  DEVICE_DISCONNECTED,
  DEVICE_SIGNED_OUT,
  DEVICE_TIMEOUT,
  DeviceError,
  type DeviceLink,
  revokeDevice,
} from "./deviceLink";
import { SealError } from "./frame";
import { type FanOutTarget, deriveInvitePsk, inviteMessage } from "./invite";
import type { Keystore } from "./keystore";
import type { PairCode } from "./pairCode";
import type { PairPsk } from "./pairing";
import { deviceIdHex } from "./xwing";

// Device management flows. They take their sockets, keystore and machine
// list as arguments, so tests run them with fakes.

/**
 * The machines this browser holds a pin for, with names and online state
 * from the hub inventory. A pinned machine the hub no longer lists counts
 * as offline under the name it gave at pairing.
 */
export async function pairedMachines(
  keystore: Keystore,
  machines: readonly MachineInfo[],
): Promise<FanOutTarget[]> {
  const pins = await keystore.pins();
  return pins
    .map((pin) => {
      const machine = machines.find((item) => item.id === pin.machineId);
      return {
        id: pin.machineId,
        name: machine?.name || pin.name || pin.machineId,
        online: machine?.online ?? false,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Every machine the hub lists, for the device that joins with an invite. */
export function inviteTargets(machines: readonly MachineInfo[]): FanOutTarget[] {
  return machines.map((machine) => ({
    id: machine.id,
    name: machine.name || machine.id,
    online: machine.online,
  }));
}

/**
 * Registers the invite on the link's machine. Resolves with the time the
 * machine's share expires. Sending it again after a lost answer is safe:
 * the machine keeps the share it has.
 */
export async function registerInvite(link: DeviceLink, invite: PairCode): Promise<string> {
  const message = await inviteMessage(invite, link.machineId);
  return (await link.request(message, "device:invited")).expires;
}

/** Pairs this browser with one machine through its share of the invite. */
export async function joinMachine(
  invite: PairCode,
  machineId: string,
  pair: (machineId: string, secret: PairPsk) => Promise<unknown>,
): Promise<void> {
  const psk = await deriveInvitePsk(invite, machineId);
  try {
    await pair(machineId, { codeId: invite.codeId, psk });
  } finally {
    wipe(psk);
  }
}

export interface ForgetOptions {
  keystore: Keystore;
  /** The hub inventory. A failure counts every machine as offline. */
  machines(): Promise<readonly MachineInfo[]>;
  /** A link to one machine. Forget closes it. */
  link(machineId: string): DeviceLink;
}

export interface ForgetOutcome {
  id: string;
  name: string;
  /** The machine removed this device. */
  removed: boolean;
  /** Why not, safe to show. */
  message?: string;
}

export interface ForgetResult {
  /** This device's ID, or null when the device key did not read back. */
  deviceId: string | null;
  outcomes: ForgetOutcome[];
}

/**
 * Forget this device. Asks every online paired machine to revoke this
 * device, then deletes the device key and every pin, whatever the
 * machines answered. The caller signs out after. A machine that was
 * offline keeps an entry no key can use. Rejects only when the keystore
 * cannot be wiped.
 */
export async function forgetThisDevice(options: ForgetOptions): Promise<ForgetResult> {
  const { keystore } = options;
  const pins = await keystore.pins();
  let deviceId: string | null = null;
  if (pins.length > 0) {
    try {
      deviceId = await deviceIdHex(await keystore.devicePublicKey());
    } catch {
      deviceId = null;
    }
  }
  let machines: readonly MachineInfo[] = [];
  if (pins.length > 0) {
    try {
      machines = await options.machines();
    } catch {
      machines = [];
    }
  }
  const targets = await pairedMachines(keystore, machines);
  const outcomes = await Promise.all(
    targets.map(async (target): Promise<ForgetOutcome> => {
      const base = { id: target.id, name: target.name };
      if (!deviceId) {
        return { ...base, removed: false, message: "This browser's device key did not read back." };
      }
      if (!target.online) return { ...base, removed: false, message: `${target.name} is offline.` };
      const link = options.link(target.id);
      try {
        await revokeDevice(link, deviceId);
        return { ...base, removed: true };
      } catch (error) {
        return { ...base, removed: false, message: describeDeviceError(error, target.name) };
      } finally {
        link.close();
      }
    }),
  );
  await keystore.forgetAll();
  return { deviceId, outcomes };
}

/** Plain words for a failed device request. */
export function describeDeviceError(error: unknown, name: string): string {
  if (!(error instanceof DeviceError)) return `Something went wrong with ${name}. Try again.`;
  switch (error.code) {
    case "DEVICE_NOT_FOUND":
      return `${name} no longer lists that device.`;
    case "INVALID_NAME":
      return "A device name needs 1 to 64 characters.";
    case "BUSY":
      return `${name} made too many pairing codes. Try again in a few minutes.`;
    case "CODE_IN_USE":
      return `${name} has another live code with this ID. Close this and make a new invite.`;
    case "MACHINE_OFFLINE":
      return `${name} is offline.`;
    case "UNPAIRED":
    case "UNKNOWN_DEVICE":
      return `${name} does not recognize this browser. Pair it again first.`;
    case "KEY_CHANGED":
      return `${name} did not prove the key this browser pinned.`;
    case "DEVICE_KEY":
      return "This browser's device key is damaged.";
    case "AUTH":
    case DEVICE_SIGNED_OUT:
      return "Your sign-in is no longer valid. Sign in again.";
    case "VERSION":
      return `${name} runs another TmuxDE version. Update it.`;
    case "UNSUPPORTED":
      return "This browser cannot do this here. HTTPS or localhost required.";
    case "INVALID_MESSAGE":
      return `${name} does not manage devices yet. Update it.`;
    case DEVICE_TIMEOUT:
      return `${name} did not answer in time. Try again.`;
    case DEVICE_DISCONNECTED:
      return `The connection to ${name} ended. Try again.`;
    default:
      return `${name} could not do this. Try again.`;
  }
}

/** Plain words for a failed pairing through an invite. */
export function describeJoinFailure(error: unknown, name: string): string {
  if (!(error instanceof SealError)) return `Pairing with ${name} failed. Try again.`;
  switch (error.reason) {
    case "bad-code":
      return `${name} has no live invite with this code. It was not invited, or the invite expired or was used.`;
    case "busy":
      return `${name} saw too many attempts. Wait a few minutes, then try again.`;
    case "connection":
      return `Could not reach ${name}. Check that it is online, then try again.`;
    case "timeout":
      return `${name} did not answer in time. Try again.`;
    case "auth":
      return "Your sign-in is no longer valid. Sign in again.";
    case "pin-conflict":
      return `This browser pins the key of ${name} for another machine already.`;
    case "unsupported":
      return "This browser cannot pair here. HTTPS or localhost required.";
    case "version":
      return `${name} runs another TmuxDE version. Update it, then try again.`;
    case "device-key":
      return "This browser cannot read its own device key. Reset it first.";
    default:
      return `Pairing with ${name} failed. Try again.`;
  }
}
