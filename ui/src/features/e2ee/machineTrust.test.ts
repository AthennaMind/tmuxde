import { beforeEach, describe, expect, it } from "vitest";
import {
  isSealSupported,
  machineTrust,
  notePinChanged,
  onPinChange,
  setMachineTrust,
  useTrustStore,
} from "./machineTrust";
import { defaultDeviceName } from "./pairing";

beforeEach(() => {
  useTrustStore.setState({ trust: {}, pinRevision: {} });
});

describe("machine trust store", () => {
  it("starts unknown and keeps one state per machine", () => {
    expect(machineTrust("alpha")).toBe("unknown");
    setMachineTrust("alpha", "unpaired");
    setMachineTrust("beta", "paired");
    expect(machineTrust("alpha")).toBe("unpaired");
    expect(machineTrust("beta")).toBe("paired");
  });

  it("tells pin watchers of their machine only", () => {
    const alpha: number[] = [];
    const stop = onPinChange("alpha", () => alpha.push(1));
    notePinChanged("beta", "paired");
    expect(alpha).toEqual([]);
    notePinChanged("alpha", "paired");
    expect(alpha).toEqual([1]);
    expect(machineTrust("alpha")).toBe("paired");
    // A trust change alone is not a pin change.
    setMachineTrust("alpha", "unknown-device");
    expect(alpha).toEqual([1]);
    stop();
    notePinChanged("alpha", "unpaired");
    expect(alpha).toEqual([1]);
  });

  it("supports the seal layer where WebCrypto exists", () => {
    expect(isSealSupported()).toBe(true);
  });

  it("names the device without a browser", () => {
    expect(defaultDeviceName()).toMatch(/\S/);
  });
});
