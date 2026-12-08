import { type Bytes, toBase64, utf8, wipe } from "./bytes";
import { hkdf } from "./kdf";
import {
  PAIR_CODE_ID_LENGTH,
  PAIR_SECRET_LENGTH,
  type PairCode,
  derivePairPsk,
  formatPairCode,
} from "./pairCode";

// Invites add a new device to every machine at once.
//
// The trusted device makes one invite: a code ID and a 128 bit secret K,
// shown in the format of a pair code. For each paired online machine m it
// derives
//   secret_m = HKDF-SHA256(ikm = K, salt = "tmuxde v2 invite",
//                          info = UTF8(machine ID), 16 bytes)
//   psk_m    = psk_pair of (code ID, secret_m)
// and registers code ID and psk_m on m with device:invite. The new device
// takes the same code, derives psk_m for each machine and pairs in pair
// mode. K stays on the two devices. A machine learns only its own psk_m,
// so it cannot pair a device with any other machine.

const INVITE_SALT = "tmuxde v2 invite";
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** How long an invite works. Each machine keeps its share 10 minutes. */
export const INVITE_TTL_MS = 10 * 60_000;

/** A new invite: random code ID and secret K. Wipe `secret` when done. */
export function createInvite(): PairCode {
  const bits = crypto.getRandomValues(new Uint8Array(3));
  const [high = 0, middle = 0, low = 0] = bits;
  const value = (high << 16) | (middle << 8) | low;
  let codeId = "";
  for (let i = PAIR_CODE_ID_LENGTH - 1; i >= 0; i--) codeId += BASE32[(value >> (5 * i)) & 31];
  wipe(bits);
  return { codeId, secret: crypto.getRandomValues(new Uint8Array(PAIR_SECRET_LENGTH)) };
}

/** The invite as the new device types it, grouped like a pair code. */
export function inviteText(invite: PairCode): string {
  return formatPairCode(invite);
}

/** secret_m: the share of the invite for one machine. */
export function deriveInviteSecret(invite: PairCode, machineId: string): Promise<Bytes> {
  return hkdf(invite.secret, INVITE_SALT, utf8(machineId), PAIR_SECRET_LENGTH);
}

/** psk_m: psk_pair of the machine's share under the invite's code ID. */
export async function deriveInvitePsk(invite: PairCode, machineId: string): Promise<Bytes> {
  const secret = await deriveInviteSecret(invite, machineId);
  try {
    return await derivePairPsk({ codeId: invite.codeId, secret });
  } finally {
    wipe(secret);
  }
}

/** The device:invite fields for one machine. psk is psk_m in base64. */
export async function inviteMessage(
  invite: PairCode,
  machineId: string,
): Promise<{ type: "device:invite"; codeId: string; psk: string }> {
  const psk = await deriveInvitePsk(invite, machineId);
  try {
    return { type: "device:invite", codeId: invite.codeId, psk: toBase64(psk) };
  } finally {
    wipe(psk);
  }
}

/** One machine an invite fans out to. */
export interface FanOutTarget {
  id: string;
  name: string;
  online: boolean;
}

export type FanOutState = "waiting" | "working" | "done" | "offline" | "failed";

export interface FanOutEntry {
  id: string;
  name: string;
  state: FanOutState;
  /** Why it failed, safe to show. */
  message?: string;
}

/**
 * Runs one action per machine and keeps its status. Offline machines wait.
 * Retry runs one machine again. Nothing runs again on its own, so no
 * change replays after a failure or a lost connection.
 */
export class FanOut {
  readonly #run: (target: FanOutTarget) => Promise<void>;
  readonly #describe: (error: unknown, target: FanOutTarget) => string;
  readonly #onChange: (entries: FanOutEntry[]) => void;
  readonly #targets = new Map<string, FanOutTarget>();
  #entries: FanOutEntry[];

  constructor(options: {
    targets: FanOutTarget[];
    run(target: FanOutTarget): Promise<void>;
    describe(error: unknown, target: FanOutTarget): string;
    onChange?(entries: FanOutEntry[]): void;
  }) {
    this.#run = options.run;
    this.#describe = options.describe;
    this.#onChange = options.onChange ?? (() => {});
    for (const target of options.targets) this.#targets.set(target.id, target);
    this.#entries = options.targets.map((target) => ({
      id: target.id,
      name: target.name,
      state: target.online ? "waiting" : "offline",
    }));
  }

  get entries(): FanOutEntry[] {
    return this.#entries;
  }

  /** Runs every online machine at once. Resolves when all settled. */
  async start(): Promise<void> {
    await Promise.all(
      this.#entries
        .filter((entry) => entry.state === "waiting")
        .map((entry) => this.#one(entry.id)),
    );
  }

  /**
   * Runs one machine again, with fresh online state. Does nothing while it
   * runs or after it is done.
   */
  async retry(id: string, online = true): Promise<void> {
    const target = this.#targets.get(id);
    const entry = this.#entries.find((item) => item.id === id);
    if (!target || !entry || entry.state === "working" || entry.state === "done") return;
    this.#targets.set(id, { ...target, online });
    if (!online) {
      this.#set(id, { state: "offline", message: undefined });
      return;
    }
    await this.#one(id);
  }

  async #one(id: string): Promise<void> {
    const target = this.#targets.get(id);
    if (!target) return;
    this.#set(id, { state: "working", message: undefined });
    try {
      await this.#run(target);
      this.#set(id, { state: "done" });
    } catch (error) {
      this.#set(id, { state: "failed", message: this.#describe(error, target) });
    }
  }

  #set(id: string, patch: Partial<FanOutEntry>): void {
    this.#entries = this.#entries.map((entry) =>
      entry.id === id ? { ...entry, ...patch } : entry,
    );
    this.#onChange(this.#entries);
  }
}
