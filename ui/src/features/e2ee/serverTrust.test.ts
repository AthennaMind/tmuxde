import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MachineInfo } from "@/protocol/machines";
import { useMachineStore } from "@/features/connection/machineStore";
import { Keystore, memoryBackend } from "./keystore";
import { DeviceError } from "./deviceLink";
import {
  type MachineTrust,
  type TrustStoreState,
  machineTrust,
  notePinChanged,
  setMachineTrust,
  useTrustStore,
} from "./machineTrust";
import type { NodeKeySyncResult } from "./nodeKeySync";
import {
  RETRY_DELAYS_MS,
  RETRY_SETTLE_MS,
  SYNC_GAP_MS,
  SyncThrottle,
  serverNeedsPairing,
  serverPairingConfirmed,
  startServerTrust,
  syncWithServer,
  trustTriggers,
  unpinnedOnline,
  useServerTrustStore,
} from "./serverTrust";
import { trustView } from "./trustView";

function machine(id: string, online = true): MachineInfo {
  return {
    id,
    name: id,
    online,
    hostname: id,
    platform: "linux",
    defaultPath: "/",
    version: "dev",
    features: [],
  };
}

function state(
  trust: Record<string, MachineTrust>,
  pinRevision: Record<string, number> = {},
): TrustStoreState {
  return { trust, pinRevision };
}

function done(patch: Partial<NodeKeySyncResult> = {}): NodeKeySyncResult {
  return {
    serverPaired: true,
    added: [],
    replaced: [],
    removed: [],
    unchanged: [],
    conflicts: [],
    ...patch,
  };
}

function nodeKey(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(1216));
}

beforeEach(() => {
  useTrustStore.setState({ trust: {}, pinRevision: {} });
  useServerTrustStore.setState({ pinned: null, syncing: 0, vouched: {}, retrying: {} });
  useMachineStore.setState({ machines: [] });
});

describe("sync throttle", () => {
  it("lets each machine ask once per gap", () => {
    let now = 1_000;
    const throttle = new SyncThrottle(() => now);
    expect(throttle.take("alpha")).toBe(true);
    expect(throttle.take("alpha")).toBe(false);
    // Another machine has its own turn.
    expect(throttle.take("beta")).toBe(true);
    now += SYNC_GAP_MS - 1;
    expect(throttle.take("alpha")).toBe(false);
    now += 1;
    expect(throttle.take("alpha")).toBe(true);
    expect(throttle.take("alpha")).toBe(false);
    throttle.clear();
    expect(throttle.take("alpha")).toBe(true);
  });
});

describe("sync triggers", () => {
  it("fires for agents that report unpaired, unknown-device or key-changed", () => {
    const before = state({ alpha: "paired", beta: "unknown", gamma: "unpaired" });
    const after = state({
      alpha: "unpaired",
      beta: "key-changed",
      gamma: "unpaired",
      delta: "unknown-device",
      epsilon: "paired",
      local: "unpaired",
      hub: "key-changed",
    });
    // gamma did not change, epsilon opened, local and hub are not agents.
    expect(trustTriggers(before, after)).toEqual(["alpha", "beta", "delta"]);
  });

  it("ignores trust set by a pin change", () => {
    const before = state({ alpha: "paired" }, { alpha: 1 });
    expect(trustTriggers(before, state({ alpha: "unpaired" }, { alpha: 2 }))).toEqual([]);
  });

  it("sees a confirmed server pairing", () => {
    const before = state({ local: "unpaired" });
    expect(serverPairingConfirmed(before, state({ local: "paired" }, { local: 1 }))).toBe(true);
    // A forgotten server pin is a pin change too, but not a pairing.
    expect(serverPairingConfirmed(before, state({ local: "unpaired" }, { local: 1 }))).toBe(false);
    // A socket that opens is no pin change.
    expect(serverPairingConfirmed(before, state({ local: "paired" }))).toBe(false);
  });

  it("lists online agents without a pin", () => {
    const machines = [machine("local"), machine("alpha"), machine("beta", false), machine("gamma")];
    expect(unpinnedOnline(machines, new Set(["gamma"]))).toEqual(["alpha"]);
  });
});

describe("server trust watcher", () => {
  let stop: (() => void) | undefined;

  afterEach(() => {
    stop?.();
    stop = undefined;
  });

  it("syncs on triggers, once per agent per gap, and always after server pairing", async () => {
    let now = 50_000;
    const keystore = new Keystore(memoryBackend());
    const sync = vi.fn(() => Promise.resolve(done()));
    stop = startServerTrust({ keystore, sync, now: () => now });
    expect(sync).toHaveBeenCalledTimes(0);

    setMachineTrust("alpha", "unpaired");
    expect(sync).toHaveBeenCalledTimes(1);
    // A failing agent comes back at once. The throttle holds it.
    setMachineTrust("alpha", "unknown");
    setMachineTrust("alpha", "unpaired");
    expect(sync).toHaveBeenCalledTimes(1);
    // Another agent has its own turn.
    setMachineTrust("beta", "key-changed");
    expect(sync).toHaveBeenCalledTimes(2);
    // Server and pin changes are no reports.
    setMachineTrust("local", "unpaired");
    notePinChanged("gamma", "unpaired");
    expect(sync).toHaveBeenCalledTimes(2);

    // A confirmed server pairing runs at once and resets every turn.
    await keystore.savePin("local", nodeKey(), "Server");
    notePinChanged("local", "paired");
    expect(sync).toHaveBeenCalledTimes(3);
    await vi.waitFor(() => expect(useServerTrustStore.getState().pinned).toBe(true));
    setMachineTrust("alpha", "key-changed");
    expect(sync).toHaveBeenCalledTimes(4);

    now += SYNC_GAP_MS;
    setMachineTrust("beta", "unknown");
    setMachineTrust("beta", "key-changed");
    expect(sync).toHaveBeenCalledTimes(5);

    stop();
    stop = undefined;
    setMachineTrust("gamma", "key-changed");
    expect(sync).toHaveBeenCalledTimes(5);
  });

  it("syncs for an online agent without a pin in the machine list", async () => {
    let now = 0;
    const keystore = new Keystore(memoryBackend());
    await keystore.savePin("local", nodeKey(), "Server");
    await keystore.savePin("alpha", nodeKey(), "alpha");
    const sync = vi.fn(() => Promise.resolve(done()));
    stop = startServerTrust({ keystore, sync, now: () => now });
    await vi.waitFor(() => expect(useServerTrustStore.getState().pinned).toBe(true));

    // Pinned, offline and the server itself ask nothing.
    useMachineStore.setState({
      machines: [machine("local"), machine("alpha"), machine("beta", false)],
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sync).toHaveBeenCalledTimes(0);

    useMachineStore.setState({ machines: [machine("local"), machine("alpha"), machine("beta")] });
    await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(1));
    // The list polls every few seconds. The throttle holds until the gap.
    useMachineStore.setState({ machines: [machine("alpha"), machine("beta")] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sync).toHaveBeenCalledTimes(1);
    now += SYNC_GAP_MS;
    useMachineStore.setState({ machines: [machine("beta")] });
    await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(2));
  });

  it("reconnects agents that did not know this browser after a server pairing", async () => {
    useTrustStore.setState({
      trust: { alpha: "unknown-device", beta: "unpaired", gamma: "key-changed", local: "unpaired" },
      pinRevision: {},
    });
    const answers: (() => void)[] = [];
    const sync = vi.fn(
      () =>
        new Promise<NodeKeySyncResult>((resolve) => {
          answers.push(() => resolve(done()));
        }),
    );
    stop = startServerTrust({ keystore: new Keystore(memoryBackend()), sync });
    notePinChanged("local", "paired");
    // Nothing reconnects before the server answered.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(useTrustStore.getState().pinRevision.alpha).toBeUndefined();
    for (const answer of answers) answer();
    await vi.waitFor(() => expect(useTrustStore.getState().pinRevision.alpha).toBe(1));
    expect(useTrustStore.getState().pinRevision.beta).toBe(1);
    expect(useTrustStore.getState().trust.alpha).toBe("unknown");
    // A key that did not check out is not a missing pairing.
    expect(useTrustStore.getState().pinRevision.gamma).toBeUndefined();
    expect(useTrustStore.getState().trust.gamma).toBe("key-changed");
  });

  it("syncs at start for agents already stopped", () => {
    useTrustStore.setState({ trust: { alpha: "key-changed", local: "paired" }, pinRevision: {} });
    const sync = vi.fn(() => Promise.resolve(done()));
    stop = startServerTrust({ keystore: new Keystore(memoryBackend()), sync });
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it("asks the server when an agent no longer knows this browser", async () => {
    const keystore = new Keystore(memoryBackend());
    await keystore.savePin("local", nodeKey(), "Server");
    // The sync opens a socket to the server, which revoked this browser.
    const sync = vi.fn(async (): Promise<NodeKeySyncResult> => {
      await Promise.resolve();
      setMachineTrust("local", "unknown-device");
      throw new DeviceError("UNKNOWN_DEVICE", "socket stopped: unknown-device");
    });
    stop = startServerTrust({ keystore, sync });
    await vi.waitFor(() => expect(useServerTrustStore.getState().pinned).toBe(true));

    // The machine list hides the server, so only the agent tells.
    setMachineTrust("alpha", "unknown-device");
    expect(sync).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(machineTrust("local")).toBe("unknown-device"));
    const needed = serverNeedsPairing(machineTrust("local"), useServerTrustStore.getState().pinned);
    expect(trustView("alpha", machineTrust("alpha"), needed)).toBe("pair-server");
  });

  it("vouches for an agent only with a sync asked for after its key report", async () => {
    await syncWithServer(() => Promise.resolve(done({ unchanged: ["alpha", "beta"] })));
    expect(useServerTrustStore.getState().vouched).toEqual({ alpha: true, beta: true });
    const sync = vi.fn(() => new Promise<NodeKeySyncResult>(() => {}));
    stop = startServerTrust({ keystore: new Keystore(memoryBackend()), sync });

    let answer: (result: NodeKeySyncResult) => void = () => {};
    const early = syncWithServer(
      () =>
        new Promise<NodeKeySyncResult>((resolve) => {
          answer = resolve;
        }),
    );
    setMachineTrust("alpha", "key-changed");
    expect(sync).toHaveBeenCalledTimes(1);
    // The report alone takes back what the last sync said.
    expect(useServerTrustStore.getState().vouched).toEqual({ beta: true });

    // A sync asked for before the report says nothing about it.
    answer(done({ unchanged: ["alpha", "beta"] }));
    await early;
    expect(useServerTrustStore.getState().vouched).toEqual({ beta: true });

    // One asked for after it does.
    await syncWithServer(() => Promise.resolve(done({ unchanged: ["alpha", "beta"] })));
    expect(useServerTrustStore.getState().vouched).toEqual({ alpha: true, beta: true });
  });

  it("reads whether the server is pinned", async () => {
    const keystore = new Keystore(memoryBackend());
    stop = startServerTrust({ keystore, sync: () => Promise.resolve(done()) });
    await vi.waitFor(() => expect(useServerTrustStore.getState().pinned).toBe(false));
  });
});

describe("sync with server", () => {
  it("keeps the agents the server vouched for", async () => {
    const result = await syncWithServer(() =>
      Promise.resolve(
        done({ added: ["alpha"], unchanged: ["beta"], removed: ["gone"], conflicts: ["evil"] }),
      ),
    );
    expect(result.added).toEqual(["alpha"]);
    expect(useServerTrustStore.getState()).toEqual({
      pinned: true,
      syncing: 0,
      vouched: { alpha: true, beta: true },
      retrying: {},
    });

    await syncWithServer(() => Promise.resolve(done({ serverPaired: false })));
    expect(useServerTrustStore.getState()).toMatchObject({ pinned: false, vouched: {} });
  });

  it("counts running syncs and keeps the old record on failure", async () => {
    useServerTrustStore.setState({ pinned: true, vouched: { alpha: true } });
    let fail: (error: Error) => void = () => {};
    const pending = syncWithServer(
      () =>
        new Promise<NodeKeySyncResult>((_, reject) => {
          fail = reject;
        }),
    );
    expect(useServerTrustStore.getState().syncing).toBe(1);
    fail(new Error("down"));
    await expect(pending).rejects.toThrow("down");
    expect(useServerTrustStore.getState()).toEqual({
      pinned: true,
      syncing: 0,
      vouched: { alpha: true },
      retrying: {},
    });
  });
});

describe("automatic retries", () => {
  let stop: (() => void) | undefined;
  let now = 0;
  const sync = vi.fn(() => Promise.resolve(done()));
  const revision = (machineId: string) => useTrustStore.getState().pinRevision[machineId] ?? 0;
  const retrying = () => useServerTrustStore.getState().retrying;

  /** Starts the watcher with the server pinned, or without a server pin. */
  async function start(serverPinned = true): Promise<void> {
    const keystore = new Keystore(memoryBackend());
    if (serverPinned) await keystore.savePin("local", nodeKey(), "Server");
    stop = startServerTrust({ keystore, sync, now: () => now });
    await vi.waitFor(() => expect(useServerTrustStore.getState().pinned).toBe(serverPinned));
  }

  beforeEach(() => {
    now = 0;
    sync.mockClear();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });

  afterEach(() => {
    stop?.();
    stop = undefined;
    vi.useRealTimers();
  });

  it("retries an agent that does not know this browser yet, then counts it final", async () => {
    await start();
    setMachineTrust("alpha", "unknown-device");
    expect(retrying()).toEqual({ alpha: true });

    vi.advanceTimersByTime(RETRY_DELAYS_MS[0]! - 1);
    expect(revision("alpha")).toBe(0);
    vi.advanceTimersByTime(1);
    expect(revision("alpha")).toBe(1);
    // Trust stays until a socket answers, so the screen does not blink.
    expect(machineTrust("alpha")).toBe("unknown-device");
    vi.advanceTimersByTime(RETRY_DELAYS_MS[1]!);
    expect(revision("alpha")).toBe(2);
    vi.advanceTimersByTime(RETRY_DELAYS_MS[2]!);
    expect(revision("alpha")).toBe(3);
    // The last retry gets time to answer.
    expect(retrying()).toEqual({ alpha: true });
    vi.advanceTimersByTime(RETRY_SETTLE_MS);
    expect(retrying()).toEqual({});
    vi.advanceTimersByTime(60_000);
    expect(revision("alpha")).toBe(3);
  });

  it("starts one series per agent per gap, so an unshared agent cannot loop", async () => {
    await start();
    setMachineTrust("alpha", "unpaired");
    vi.advanceTimersByTime(20_000);
    expect(retrying()).toEqual({});
    expect(revision("alpha")).toBe(RETRY_DELAYS_MS.length);

    // The agent comes back and refuses again within the gap.
    setMachineTrust("alpha", "unknown");
    setMachineTrust("alpha", "unknown-device");
    expect(retrying()).toEqual({});
    vi.advanceTimersByTime(20_000);
    expect(revision("alpha")).toBe(RETRY_DELAYS_MS.length);

    now += SYNC_GAP_MS;
    setMachineTrust("alpha", "unknown");
    setMachineTrust("alpha", "unknown-device");
    expect(retrying()).toEqual({ alpha: true });
  });

  it("ends once the agent opens or the server no longer knows this browser", async () => {
    await start();
    setMachineTrust("alpha", "unpaired");
    setMachineTrust("beta", "unknown-device");
    vi.advanceTimersByTime(RETRY_DELAYS_MS[0]!);
    expect([revision("alpha"), revision("beta")]).toEqual([1, 1]);

    setMachineTrust("alpha", "paired");
    expect(retrying()).toEqual({ beta: true });

    // A sync found that the server revoked this browser. Pairing is the
    // way out, not another retry.
    setMachineTrust("local", "unknown-device");
    vi.advanceTimersByTime(RETRY_DELAYS_MS[1]!);
    expect(revision("beta")).toBe(1);
    expect(retrying()).toEqual({});
  });

  it("does not retry while the server needs pairing", async () => {
    await start(false);
    setMachineTrust("alpha", "unknown-device");
    expect(retrying()).toEqual({});
    vi.advanceTimersByTime(20_000);
    expect(revision("alpha")).toBe(0);
  });

  it("retries agents the new device list has not reached right after a server pairing", async () => {
    useTrustStore.setState({
      trust: { alpha: "unknown-device", local: "unpaired" },
      pinRevision: {},
    });
    const keystore = new Keystore(memoryBackend());
    stop = startServerTrust({ keystore, sync, now: () => now });
    expect(retrying()).toEqual({});

    await keystore.savePin("local", nodeKey(), "Server");
    notePinChanged("local", "paired");
    // The sync ran, then the waiting agent reconnected.
    await vi.waitFor(() => expect(revision("alpha")).toBe(1));
    expect(machineTrust("alpha")).toBe("unknown");

    // The hub has not pushed the new device list to the agent yet.
    setMachineTrust("alpha", "unknown-device");
    expect(retrying()).toEqual({ alpha: true });
    vi.advanceTimersByTime(RETRY_DELAYS_MS[0]!);
    expect(revision("alpha")).toBe(2);

    // The push arrived and the retry opened.
    setMachineTrust("alpha", "paired");
    expect(retrying()).toEqual({});
    vi.advanceTimersByTime(20_000);
    expect(revision("alpha")).toBe(2);
  });

  it("clears its timers on stop", async () => {
    await start();
    setMachineTrust("alpha", "unknown-device");
    stop?.();
    stop = undefined;
    expect(retrying()).toEqual({});
    vi.advanceTimersByTime(20_000);
    expect(revision("alpha")).toBe(0);
  });
});
