import { type MachineTrust, useMachineTrust } from "./machineTrust";
import { SERVER_MACHINE } from "./nodeKeySync";
import { serverNeedsPairing, useServerTrustStore } from "./serverTrust";

/** The machine a trust screen speaks about. */
export interface TrustTarget {
  machineId: string;
  /** Machine name, as the sidebar shows it. */
  name: string;
}

/**
 * What the screens show for a machine stopped for trust.
 *
 *   pair-server         this browser is not paired with the server. One
 *                       pairing opens every machine.
 *   server-key-changed  the server did not prove its pinned key
 *   not-shared          the server is paired, but has not shared this
 *                       browser with the agent, or the agent's key with
 *                       this browser, yet
 *   agent-key-changed   the agent did not prove the key the server shared
 *   device-key          this browser's device key no longer reads back
 *   unsupported         this browser cannot run the seal layer
 *   none                nothing stops the machine
 */
export type TrustView =
  | "none"
  | "pair-server"
  | "server-key-changed"
  | "not-shared"
  | "agent-key-changed"
  | "device-key"
  | "unsupported";

export function trustView(
  machineId: string,
  trust: MachineTrust,
  needsServerPairing: boolean,
): TrustView {
  const server = machineId === SERVER_MACHINE;
  switch (trust) {
    case "unsupported":
    case "device-key":
      return trust;
    case "key-changed":
      return server ? "server-key-changed" : "agent-key-changed";
    case "unpaired":
    case "unknown-device":
      return server || needsServerPairing ? "pair-server" : "not-shared";
    default:
      return "none";
  }
}

/** A trust view that a machine explains in its own place in the machine list. */
export type ListedTrustView = Exclude<TrustView, "none" | "pair-server">;

/**
 * Whether a machine explains its trust view in its own place in the
 * machine list. A missing server pairing is one prompt above the list, so
 * no machine repeats it.
 */
export function explainsInList(view: TrustView): view is ListedTrustView {
  return view !== "none" && view !== "pair-server";
}

export function useServerNeedsPairing(): boolean {
  const trust = useMachineTrust(SERVER_MACHINE);
  const pinned = useServerTrustStore((state) => state.pinned);
  return serverNeedsPairing(trust, pinned);
}

/** The trust view of one machine. */
export function useTrustView(machineId: string): TrustView {
  const trust = useMachineTrust(machineId);
  return trustView(machineId, trust, useServerNeedsPairing());
}
