import { describe, expect, it } from "vitest";
import type { MachineTrust } from "./machineTrust";
import { serverNeedsPairing } from "./serverTrust";
import { type TrustView, explainsInList, trustView } from "./trustView";

describe("server pairing", () => {
  it("is needed without a server pin or when the server does not know this browser", () => {
    expect(serverNeedsPairing("unknown", false)).toBe(true);
    expect(serverNeedsPairing("unpaired", true)).toBe(true);
    expect(serverNeedsPairing("unknown-device", true)).toBe(true);
    // Not read yet is not a missing pin.
    expect(serverNeedsPairing("unknown", null)).toBe(false);
    expect(serverNeedsPairing("paired", true)).toBe(false);
    // A changed server key has its own screen.
    expect(serverNeedsPairing("key-changed", true)).toBe(false);
  });
});

describe("trust view", () => {
  const states: MachineTrust[] = [
    "unknown",
    "paired",
    "unpaired",
    "unknown-device",
    "key-changed",
    "device-key",
    "unsupported",
  ];

  it("asks every machine for one server pairing while the server is not paired", () => {
    expect(states.map((trust) => trustView("alpha", trust, true))).toEqual([
      "none",
      "none",
      "pair-server",
      "pair-server",
      "agent-key-changed",
      "device-key",
      "unsupported",
    ]);
  });

  it("says the server has not shared an agent yet once the server is paired", () => {
    expect(states.map((trust) => trustView("alpha", trust, false))).toEqual([
      "none",
      "none",
      "not-shared",
      "not-shared",
      "agent-key-changed",
      "device-key",
      "unsupported",
    ]);
  });

  it("keeps the server's own flows", () => {
    for (const needed of [true, false]) {
      expect(states.map((trust) => trustView("local", trust, needed))).toEqual([
        "none",
        "none",
        "pair-server",
        "pair-server",
        "server-key-changed",
        "device-key",
        "unsupported",
      ]);
    }
  });
});

describe("machine list notices", () => {
  it("leaves a missing server pairing to the one prompt above the list", () => {
    const views: TrustView[] = [
      "none",
      "pair-server",
      "server-key-changed",
      "not-shared",
      "agent-key-changed",
      "device-key",
      "unsupported",
    ];
    expect(views.filter(explainsInList)).toEqual([
      "server-key-changed",
      "not-shared",
      "agent-key-changed",
      "device-key",
      "unsupported",
    ]);
  });
});
