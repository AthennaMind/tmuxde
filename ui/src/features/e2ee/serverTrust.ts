import { useEffect } from "react";
import { create } from "zustand";
import type { MachineInfo } from "@/protocol/machines";
import { useMachineStore } from "@/features/connection/machineStore";
import { DeviceLink } from "./deviceLink";
import { type Keystore, defaultKeystore } from "./keystore";
import {
  type MachineTrust,
  type TrustStoreState,
  machineTrust,
  notePinChanged,
  retryMachine,
  useTrustStore,
} from "./machineTrust";
import { type NodeKeySyncResult, SERVER_MACHINE, syncNodeKeys } from "./nodeKeySync";
import { HUB_MACHINE } from "./sessionDriver";

// When the browser asks the server for agent keys again:
//
//   - the server pairing was confirmed
//   - the machine list shows an online agent without a pin
//   - an agent reports unpaired, unknown-device or key-changed
//
// Each agent asks at most once per SYNC_GAP_MS, so an agent that keeps
// failing does not loop. A confirmed server pairing and a retry the user
// pressed always run. A sync also opens a socket to the server, so it finds
// out whether the server still knows this browser. That matters when the
// machine list hides the server and nothing else talks to it.
//
// The server shares a new device with its agents a moment after pairing.
// Until then an agent answers unpaired or unknown-device. While the server
// knows this browser, such an agent is retried after each of
// RETRY_DELAYS_MS before its screen counts as final. One series per agent
// per SYNC_GAP_MS, so an agent the server never shares does not loop.

/** Least time between two syncs one agent asks for. */
export const SYNC_GAP_MS = 30_000;

/** Waits before each automatic retry of an agent that does not know this browser yet. */
export const RETRY_DELAYS_MS: readonly number[] = [1_000, 3_000, 8_000];

/** How long the last automatic retry has to answer before the screen counts as final. */
export const RETRY_SETTLE_MS = 3_000;

interface ServerTrustState {
  /** This browser holds a pin for the server. Null until read. */
  pinned: boolean | null;
  /** Syncs running now. */
  syncing: number;
  /**
   * Agents whose pin the server listed at a sync asked for after their
   * last key-changed report.
   */
  vouched: Record<string, true>;
  /** Agents that do not know this browser yet and are retried on their own. */
  retrying: Record<string, true>;
}

export const useServerTrustStore = create<ServerTrustState>(() => ({
  pinned: null,
  syncing: 0,
  vouched: {},
  retrying: {},
}));

/**
 * Whether this browser must pair with the server: it holds no pin for it,
 * or the server says it does not know this browser.
 */
export function serverNeedsPairing(
  serverTrust: MachineTrust,
  serverPinned: boolean | null,
): boolean {
  return serverPinned === false || serverTrust === "unpaired" || serverTrust === "unknown-device";
}

/** Allows one sync per machine per gap. */
export class SyncThrottle {
  readonly #last = new Map<string, number>();
  readonly #now: () => number;
  readonly #gapMs: number;

  constructor(now: () => number = Date.now, gapMs = SYNC_GAP_MS) {
    this.#now = now;
    this.#gapMs = gapMs;
  }

  /** True when machineId may ask now. Then it waits a full gap again. */
  take(machineId: string): boolean {
    const now = this.#now();
    const last = this.#last.get(machineId);
    if (last !== undefined && now - last < this.#gapMs) return false;
    this.#last.set(machineId, now);
    return true;
  }

  /** Lets every machine ask again at once. */
  clear(): void {
    this.#last.clear();
  }
}

function isAgent(machineId: string): boolean {
  return machineId !== SERVER_MACHINE && machineId !== HUB_MACHINE;
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

const SYNC_TRUST: ReadonlySet<MachineTrust> = new Set([
  "unpaired",
  "unknown-device",
  "key-changed",
]);

/** Agent states that the server may fix by sharing this browser. */
const NOT_SHARED: ReadonlySet<MachineTrust> = new Set(["unpaired", "unknown-device"]);

/**
 * Agents that just reported unpaired, unknown-device or key-changed. A pin
 * change or a retry sets trust too, but that is this browser's own doing,
 * not a report.
 */
export function trustTriggers(previous: TrustStoreState, next: TrustStoreState): string[] {
  const out: string[] = [];
  for (const [machineId, trust] of Object.entries(next.trust)) {
    if (!isAgent(machineId) || !SYNC_TRUST.has(trust)) continue;
    if (previous.trust[machineId] === trust) continue;
    if ((previous.pinRevision[machineId] ?? 0) !== (next.pinRevision[machineId] ?? 0)) continue;
    out.push(machineId);
  }
  return out;
}

/** Agents stopped as unpaired, unknown-device or key-changed right now. */
function stoppedAgents(state: TrustStoreState): string[] {
  return Object.entries(state.trust)
    .filter(([machineId, trust]) => isAgent(machineId) && SYNC_TRUST.has(trust))
    .map(([machineId]) => machineId);
}

/**
 * Reconnects agents stopped because they did not know this browser. After a
 * new server pairing their pins may be the same, so the sync alone would
 * leave them stopped.
 */
function reconnectWaiting(): void {
  for (const [machineId, trust] of Object.entries(useTrustStore.getState().trust)) {
    if (isAgent(machineId) && NOT_SHARED.has(trust)) {
      notePinChanged(machineId, "unknown");
    }
  }
}

/** True when the server pin changed and the server is now paired. */
export function serverPairingConfirmed(previous: TrustStoreState, next: TrustStoreState): boolean {
  return (
    (previous.pinRevision[SERVER_MACHINE] ?? 0) !== (next.pinRevision[SERVER_MACHINE] ?? 0) &&
    next.trust[SERVER_MACHINE] === "paired"
  );
}

/** Online agents in the machine list that have no pin here. */
export function unpinnedOnline(
  machines: readonly MachineInfo[],
  pinned: ReadonlySet<string>,
): string[] {
  return machines
    .filter((machine) => machine.online && isAgent(machine.id) && !pinned.has(machine.id))
    .map((machine) => machine.id);
}

/** Counts key-changed reports of agents. */
let keyReports = 0;
/** The count at each agent's last key-changed report. */
const lastKeyReport = new Map<string, number>();

/**
 * An agent reported key-changed. A sync from before the report says
 * nothing about it, so the agent is no longer vouched for. Only a sync
 * asked for after the report vouches for it again.
 */
function noteKeyReport(machineId: string): void {
  keyReports += 1;
  lastKeyReport.set(machineId, keyReports);
  useServerTrustStore.setState((state) => ({ vouched: without(state.vouched, machineId) }));
}

function defaultSync(): Promise<NodeKeySyncResult> {
  return syncNodeKeys({
    keystore: defaultKeystore(),
    link: (machineId) => new DeviceLink(machineId),
  });
}

/**
 * Runs a sync now and keeps what it learned in the store. Rejects with
 * DeviceError when the server could not be asked.
 */
export async function syncWithServer(
  sync: () => Promise<NodeKeySyncResult> = defaultSync,
): Promise<NodeKeySyncResult> {
  // A sync reads the list after it was asked for, see syncNodeKeys. So it
  // answers every report made up to now, and none made while it runs.
  const asked = keyReports;
  useServerTrustStore.setState((state) => ({ syncing: state.syncing + 1 }));
  try {
    const result = await sync();
    const vouched: Record<string, true> = {};
    for (const machineId of [...result.unchanged, ...result.added, ...result.replaced]) {
      if ((lastKeyReport.get(machineId) ?? 0) <= asked) vouched[machineId] = true;
    }
    useServerTrustStore.setState({ pinned: result.serverPaired, vouched });
    return result;
  } finally {
    useServerTrustStore.setState((state) => ({ syncing: state.syncing - 1 }));
  }
}

export interface ServerTrustDeps {
  keystore: Keystore;
  sync(): Promise<NodeKeySyncResult>;
  now?(): number;
}

/**
 * Watches the trust store and the machine list and syncs when they call for
 * it. Retries agents that do not know this browser yet. Returns the stop.
 */
export function startServerTrust(
  deps: ServerTrustDeps = { keystore: defaultKeystore(), sync: defaultSync },
): () => void {
  const throttle = new SyncThrottle(deps.now);
  const retryTurns = new SyncThrottle(deps.now);
  const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let stopped = false;

  const run = () => {
    if (!stopped) syncWithServer(deps.sync).catch(() => {});
  };
  const runAfterPairing = () => {
    syncWithServer(deps.sync)
      .catch(() => {})
      .finally(() => {
        if (!stopped) reconnectWaiting();
      });
  };
  const ask = (machineIds: string[]) => {
    // Every allowed machine takes its turn, so filter, not some.
    if (machineIds.filter((machineId) => throttle.take(machineId)).length > 0) run();
  };
  const serverKnows = () =>
    !serverNeedsPairing(machineTrust(SERVER_MACHINE), useServerTrustStore.getState().pinned);
  const endRetries = (machineId: string) => {
    clearTimeout(retryTimers.get(machineId));
    retryTimers.delete(machineId);
    useServerTrustStore.setState((state) => ({ retrying: without(state.retrying, machineId) }));
  };
  // Waits, then retries while the agent still does not know this browser.
  // After the last retry it waits once more for the answer, then ends.
  const nextRetry = (machineId: string, attempt: number) => {
    const last = attempt >= RETRY_DELAYS_MS.length;
    const timer = setTimeout(
      () => {
        const trust = machineTrust(machineId);
        // Unknown is a socket that has not answered yet. It may still fail.
        if (last || !serverKnows() || (trust !== "unknown" && !NOT_SHARED.has(trust))) {
          endRetries(machineId);
          return;
        }
        if (NOT_SHARED.has(trust)) retryMachine(machineId);
        nextRetry(machineId, attempt + 1);
      },
      last ? RETRY_SETTLE_MS : RETRY_DELAYS_MS[attempt],
    );
    retryTimers.set(machineId, timer);
  };
  const startRetries = (machineIds: string[]) => {
    for (const machineId of machineIds) {
      if (stopped || retryTimers.has(machineId) || !NOT_SHARED.has(machineTrust(machineId))) {
        continue;
      }
      if (!serverKnows() || !retryTurns.take(machineId)) continue;
      useServerTrustStore.setState((state) => ({
        retrying: { ...state.retrying, [machineId]: true },
      }));
      nextRetry(machineId, 0);
    }
  };
  const readPin = () => {
    deps.keystore.pin(SERVER_MACHINE).then(
      (pin) => {
        if (!stopped) useServerTrustStore.setState({ pinned: pin !== undefined });
      },
      () => {},
    );
  };
  const checkMachines = (machines: readonly MachineInfo[]) => {
    if (!machines.some((machine) => machine.online && isAgent(machine.id))) return;
    deps.keystore.pins().then(
      (pins) => {
        if (stopped) return;
        ask(unpinnedOnline(machines, new Set(pins.map((pin) => pin.machineId))));
      },
      () => {},
    );
  };

  const offTrust = useTrustStore.subscribe((next, previous) => {
    if ((previous.pinRevision[SERVER_MACHINE] ?? 0) !== (next.pinRevision[SERVER_MACHINE] ?? 0)) {
      readPin();
    }
    const reports = trustTriggers(previous, next);
    for (const machineId of reports) {
      if (next.trust[machineId] === "key-changed") noteKeyReport(machineId);
    }
    // An agent that opened, or stopped for another reason, needs no retry.
    for (const machineId of retryTimers.keys()) {
      const trust = next.trust[machineId] ?? "unknown";
      if (trust !== "unknown" && !NOT_SHARED.has(trust)) endRetries(machineId);
    }
    if (serverPairingConfirmed(previous, next)) {
      throttle.clear();
      retryTurns.clear();
      runAfterPairing();
      return;
    }
    ask(reports);
    startRetries(reports);
  });
  const offMachines = useMachineStore.subscribe((next, previous) => {
    if (next.machines !== previous.machines) checkMachines(next.machines);
  });

  readPin();
  const waiting = stoppedAgents(useTrustStore.getState());
  ask(waiting);
  startRetries(waiting);
  checkMachines(useMachineStore.getState().machines);

  return () => {
    stopped = true;
    offTrust();
    offMachines();
    for (const timer of retryTimers.values()) clearTimeout(timer);
    retryTimers.clear();
    useServerTrustStore.setState({ retrying: {} });
  };
}

/** Keeps agent pins in step with the server while the workspace is open. */
export function useServerTrust(): void {
  useEffect(() => startServerTrust(), []);
}
