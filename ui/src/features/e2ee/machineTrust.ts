import { create } from "zustand";
import { DirectTransport } from "@/features/connection/transport";
import { resolveRelayWsUrl } from "@/features/connection/relayUrl";
import { readSelfHostedToken } from "@/features/connection/storageKeys";
import { SealError } from "./frame";
import { defaultKeystore } from "./keystore";
import { type PairPsk, defaultDeviceName, runPairing } from "./pairing";

// Trust contract for the UI. Machine IDs are the hub's, "local" for the
// server's own node.
//
//   unknown         nothing learned yet on this page
//   paired          channel N opened in device mode
//   unpaired        no pin here, or the node knows no device
//   unknown-device  the node does not know this device
//   key-changed     the node says its key is not the pinned one. The alert
//                   is unauthenticated, so the path may have forged it.
//   device-key      this browser's stored device key no longer reads back
//   unsupported     this browser cannot run the seal layer
//
// Every state but paired and unknown stops the machine's sockets. Pairing
// and forgetting a pin bump the pin revision, which reconnects them.

export type MachineTrust =
  | "unknown"
  | "paired"
  | "unpaired"
  | "unknown-device"
  | "key-changed"
  | "device-key"
  | "unsupported";

export { SealError };

interface TrustState {
  trust: Record<string, MachineTrust>;
  /** Grows by one on every pin change of a machine. */
  pinRevision: Record<string, number>;
}

export const useTrustStore = create<TrustState>(() => ({ trust: {}, pinRevision: {} }));

export function useMachineTrust(machineId: string): MachineTrust {
  return useTrustStore((state) => state.trust[machineId] ?? "unknown");
}

export function machineTrust(machineId: string): MachineTrust {
  return useTrustStore.getState().trust[machineId] ?? "unknown";
}

export function setMachineTrust(machineId: string, trust: MachineTrust): void {
  if (machineTrust(machineId) === trust) return;
  useTrustStore.setState((state) => ({ trust: { ...state.trust, [machineId]: trust } }));
}

/** Records a pin change. Sockets of that machine reconnect. */
export function notePinChanged(machineId: string, trust: MachineTrust): void {
  useTrustStore.setState((state) => ({
    trust: { ...state.trust, [machineId]: trust },
    pinRevision: {
      ...state.pinRevision,
      [machineId]: (state.pinRevision[machineId] ?? 0) + 1,
    },
  }));
}

/** Calls handler after every pin change of one machine. Returns the unsubscribe. */
export function onPinChange(machineId: string, handler: () => void): () => void {
  let revision = useTrustStore.getState().pinRevision[machineId] ?? 0;
  return useTrustStore.subscribe((state) => {
    const next = state.pinRevision[machineId] ?? 0;
    if (next === revision) return;
    revision = next;
    handler();
  });
}

/** WebCrypto in a secure context. Plain HTTP on a LAN address has neither. */
export function isSealSupported(): boolean {
  if (typeof isSecureContext === "boolean" && !isSecureContext) return false;
  return typeof crypto !== "undefined" && typeof crypto.subtle?.importKey === "function";
}

/**
 * Pairs this browser with a machine using a code from `tmuxde pair` on its
 * host. Opens its own socket, pins the node key and reconnects the
 * machine's sockets. Rejects with SealError, see runPairing.
 */
export function pairMachine(
  machineId: string,
  code: string,
  deviceName: string = defaultDeviceName(),
): Promise<{ fingerprint: string }> {
  return pairWith(machineId, { code }, deviceName);
}

/**
 * Pairs this browser with a machine using a code ID and psk_pair, as an
 * invite gives each machine. Same as pairMachine otherwise.
 */
export function pairMachineWithPsk(
  machineId: string,
  pair: PairPsk,
  deviceName: string = defaultDeviceName(),
): Promise<{ fingerprint: string }> {
  return pairWith(machineId, { psk: pair }, deviceName);
}

async function pairWith(
  machineId: string,
  secret: { code: string } | { psk: PairPsk },
  deviceName: string,
): Promise<{ fingerprint: string }> {
  if (!isSealSupported()) {
    throw new SealError("unsupported", "this browser cannot pair: HTTPS or localhost required");
  }
  const authToken = readSelfHostedToken();
  if (!authToken) throw new SealError("auth", "sign in before pairing");
  const result = await runPairing({
    machineId,
    authToken,
    ...secret,
    deviceName,
    keystore: defaultKeystore(),
    transport: new DirectTransport(resolveRelayWsUrl(machineId)),
  });
  notePinChanged(machineId, "paired");
  return { fingerprint: result.fingerprint };
}

/**
 * Replaces a damaged device key with a new one. No machine knows the new
 * key, so each one asks for pairing again. Pins stay. Machines stopped for
 * the damaged key reconnect.
 */
export async function resetDeviceKey(): Promise<void> {
  await defaultKeystore().resetDevice();
  const { trust } = useTrustStore.getState();
  for (const [machineId, state] of Object.entries(trust)) {
    if (state === "device-key") notePinChanged(machineId, "unknown");
  }
}

/** Forgets the pinned node key of one machine. The device key stays. */
export async function forgetMachinePin(machineId: string): Promise<void> {
  await defaultKeystore().forgetPin(machineId);
  notePinChanged(machineId, "unpaired");
}
