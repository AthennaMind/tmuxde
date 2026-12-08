import type { NodeKeyInfo } from "@/protocol/devices";
import { constantTimeEqual, fromBase64 } from "./bytes";
import { type DeviceLink, listNodeKeys } from "./deviceLink";
import { SealError } from "./frame";
import type { Keystore } from "./keystore";
import { notePinChanged, setMachineTrust } from "./machineTrust";

// The browser pairs with the server only. The server lists the node keys of
// its agents on channel N, in device mode, so the list is as trusted as the
// server's own pinned key. Sync copies that list into the pins:
//
//   new agent            pin its key
//   other key            forget the old pin, then pin the new key
//   same key             nothing
//   no longer listed     forget the pin
//   key pinned for       skip it, keep its old pin and mark it key-changed
//   another machine
//
// The server's own pin, machine "local", comes from pairing and sync never
// touches it.

/** The server's own node. The one machine this browser pairs with. */
export const SERVER_MACHINE = "local";

export interface NodeKeySyncOptions {
  keystore: Keystore;
  /** A link to one machine. Sync opens one to the server and closes it. */
  link(machineId: string): DeviceLink;
}

export interface NodeKeySyncResult {
  /** This browser holds a pin for the server. Without one nothing was asked. */
  serverPaired: boolean;
  /** Agents pinned for the first time. */
  added: string[];
  /** Agents whose pin changed to the key the server lists. */
  replaced: string[];
  /** Agents the server no longer lists. Their pins are gone. */
  removed: string[];
  /** Agents whose pin already was the key the server lists. */
  unchanged: string[];
  /** Agents whose listed key another machine holds here. Skipped. */
  conflicts: string[];
}

interface PendingPin {
  machineId: string;
  name: string;
  key: Uint8Array;
  replacing: boolean;
}

let running: Promise<NodeKeySyncResult> | null = null;
let queued: Promise<NodeKeySyncResult> | null = null;

/**
 * Copies the server's list of agent node keys into this browser's pins.
 * Single flight: calls while a sync runs share one more sync after it, since
 * the running one may have read the list before the change that asked.
 * Rejects with DeviceError when the server could not be asked. Then no pin
 * changed.
 */
export function syncNodeKeys(options: NodeKeySyncOptions): Promise<NodeKeySyncResult> {
  if (!running) {
    running = runSync(options).finally(() => {
      running = null;
    });
    return running;
  }
  queued ??= running
    .then(
      () => undefined,
      () => undefined,
    )
    .then(() => {
      queued = null;
      return syncNodeKeys(options);
    });
  return queued;
}

async function runSync(options: NodeKeySyncOptions): Promise<NodeKeySyncResult> {
  const { keystore } = options;
  const result: NodeKeySyncResult = {
    serverPaired: false,
    added: [],
    replaced: [],
    removed: [],
    unchanged: [],
    conflicts: [],
  };
  if (!(await keystore.pin(SERVER_MACHINE))) return result;
  result.serverPaired = true;

  const link = options.link(SERVER_MACHINE);
  let keys: NodeKeyInfo[];
  try {
    keys = await listNodeKeys(link);
  } finally {
    link.close();
  }
  const listed = new Map<string, NodeKeyInfo>();
  for (const key of keys) {
    // The schema refuses both already. The server's pin is never the list's.
    if (key.machineId !== SERVER_MACHINE && !listed.has(key.machineId)) {
      listed.set(key.machineId, key);
    }
  }

  try {
    await applyKeys(keystore, listed, result);
  } finally {
    // Pins that changed before a failed write still reconnect their machines.
    for (const machineId of result.removed) notePinChanged(machineId, "unpaired");
    for (const machineId of [...result.added, ...result.replaced]) {
      notePinChanged(machineId, "unknown");
    }
    for (const machineId of result.conflicts) setMachineTrust(machineId, "key-changed");
  }
  return result;
}

/** Writes the listed keys into the pins and records each change in result. */
async function applyKeys(
  keystore: Keystore,
  listed: ReadonlyMap<string, NodeKeyInfo>,
  result: NodeKeySyncResult,
): Promise<void> {
  const pins = await keystore.pins();
  // Stale pins go first, so a key that moved to another machine is free.
  for (const pin of pins) {
    if (pin.machineId === SERVER_MACHINE || listed.has(pin.machineId)) continue;
    await keystore.forgetPin(pin.machineId);
    result.removed.push(pin.machineId);
  }

  let pending: PendingPin[] = [];
  for (const [machineId, info] of listed) {
    const key = fromBase64(info.publicKey);
    const pin = pins.find((item) => item.machineId === machineId);
    if (pin && constantTimeEqual(pin.publicKey, key)) {
      result.unchanged.push(machineId);
      continue;
    }
    pending.push({ machineId, name: info.name, key, replacing: pin !== undefined });
  }

  // One list can move a key from one machine to another. A pin that
  // conflicts waits for the others and tries again while any pin lands.
  while (pending.length > 0) {
    const waiting: PendingPin[] = [];
    for (const item of pending) {
      if (await savePin(keystore, item)) {
        (item.replacing ? result.replaced : result.added).push(item.machineId);
      } else {
        waiting.push(item);
      }
    }
    if (waiting.length === pending.length) break;
    pending = waiting;
  }
  result.conflicts = pending.map((item) => item.machineId);
}

/**
 * Pins one listed key. A replacement forgets the old pin first. Returns
 * false when another machine holds the key, and then changes nothing.
 */
async function savePin(keystore: Keystore, item: PendingPin): Promise<boolean> {
  try {
    await keystore.checkPin(item.machineId, item.key);
  } catch (error) {
    if (isConflict(error)) return false;
    throw error;
  }
  if (item.replacing) await keystore.forgetPin(item.machineId);
  try {
    await keystore.savePin(item.machineId, item.key, item.name);
    return true;
  } catch (error) {
    // Another pin landed in between. The old pin is gone, which is safe.
    if (isConflict(error)) return false;
    throw error;
  }
}

function isConflict(error: unknown): boolean {
  return error instanceof SealError && error.reason === "pin-conflict";
}
