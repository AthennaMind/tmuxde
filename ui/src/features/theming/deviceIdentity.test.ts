import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeviceAppearance } from "@/protocol";
import {
  DEVICE_IDENTITY_KEY,
  cleanDeviceName,
  forgetDeviceIdentity,
  getDeviceIdentity,
  isDefaultDeviceName,
  renameDevice,
  resetDeviceIdentityForTests,
  subscribeDeviceIdentity,
} from "./deviceIdentity";

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    removeItem: (k: string) => void map.delete(k),
    setItem: (k: string, v: string) => void map.set(k, v),
  };
}

let storage: Storage;

beforeEach(() => {
  storage = memoryStorage();
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("navigator", {
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15",
  });
  resetDeviceIdentityForTests();
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetDeviceIdentityForTests();
});

/** A device entry with this name passes the themes schema. */
function validName(name: string): boolean {
  return DeviceAppearance.safeParse({
    name,
    mode: "dark",
    darkTheme: "tmuxdeDark",
    lightTheme: "tmuxdeLight",
    updatedAt: "2026-12-08T21:00:00.000Z",
  }).success;
}

describe("device identity", () => {
  it("makes a 16 hex id and a default name once, then keeps them", () => {
    const first = getDeviceIdentity();
    expect(first.id).toMatch(/^[a-f0-9]{16}$/);
    expect(first.name).toBe("Safari on macOS");
    expect(JSON.parse(storage.getItem(DEVICE_IDENTITY_KEY)!)).toEqual(first);
    // The same object, as a store snapshot must be.
    expect(getDeviceIdentity()).toBe(first);
  });

  it("follows a rename made in another tab", () => {
    const first = getDeviceIdentity();
    storage.setItem(DEVICE_IDENTITY_KEY, JSON.stringify({ ...first, name: "Kitchen" }));
    expect(getDeviceIdentity()).toEqual({ id: first.id, name: "Kitchen" });
  });

  it("makes a new identity when the stored one is broken", () => {
    storage.setItem(DEVICE_IDENTITY_KEY, JSON.stringify({ id: "NOT-HEX", name: "x" }));
    const identity = getDeviceIdentity();
    expect(identity.id).toMatch(/^[a-f0-9]{16}$/);
    storage.setItem(DEVICE_IDENTITY_KEY, "{");
    expect(getDeviceIdentity().id).toMatch(/^[a-f0-9]{16}$/);
  });

  it("repairs a stored name and keeps the id", () => {
    storage.setItem(
      DEVICE_IDENTITY_KEY,
      JSON.stringify({ id: "0123456789abcdef", name: "  <b>Desk</b>  " }),
    );
    expect(getDeviceIdentity()).toEqual({ id: "0123456789abcdef", name: "bDesk/b" });
  });

  it("renames, tells listeners and falls back to the default for an empty name", () => {
    const { id } = getDeviceIdentity();
    const listener = vi.fn();
    const stop = subscribeDeviceIdentity(listener);
    expect(renameDevice("  Work   laptop ")).toEqual({ id, name: "Work laptop" });
    expect(getDeviceIdentity().name).toBe("Work laptop");
    expect(listener).toHaveBeenCalledTimes(1);
    renameDevice("Work laptop");
    expect(listener).toHaveBeenCalledTimes(1);
    expect(renameDevice("{;}").name).toBe("Safari on macOS");
    expect(renameDevice("uurl(rl(").name).toBe("Safari on macOS");
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
  });

  it("tells the default name from a rename", () => {
    expect(isDefaultDeviceName(getDeviceIdentity().name)).toBe(true);
    expect(isDefaultDeviceName(renameDevice("Studio").name)).toBe(false);
    // An empty rename goes back to the default name.
    expect(isDefaultDeviceName(renameDevice("").name)).toBe(true);
  });

  it("forgets the stored identity and makes a new one on the next read", () => {
    const first = getDeviceIdentity();
    renameDevice("Studio");
    forgetDeviceIdentity();
    expect(storage.getItem(DEVICE_IDENTITY_KEY)).toBeNull();
    const next = getDeviceIdentity();
    expect(next.id).toMatch(/^[a-f0-9]{16}$/);
    expect(next.id).not.toBe(first.id);
    expect(next.name).toBe("Safari on macOS");
    expect(JSON.parse(storage.getItem(DEVICE_IDENTITY_KEY)!)).toEqual(next);
  });

  it("keeps the identity in memory when storage is blocked", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    const identity = getDeviceIdentity();
    expect(getDeviceIdentity()).toEqual(identity);
  });
});

describe("cleanDeviceName", () => {
  it("removes text the hub refuses", () => {
    expect(cleanDeviceName("a;b{c}d<e>f\\g URL(h")).toBe("abcdefg h");
    expect(cleanDeviceName("url(x)")).toBe("x)");
  });

  it("removes a url( that a removal joins", () => {
    expect(cleanDeviceName("url;(")).toBe("");
    expect(cleanDeviceName("uurl(rl(")).toBe("");
    expect(cleanDeviceName("Mac uurl(rl(x)")).toBe("Mac x)");
    expect(cleanDeviceName("UrUrL(l(")).toBe("");
    expect(cleanDeviceName("U{RL(x")).toBe("x");
    for (const text of ["url;(", "uurl(rl(", "Mac uurl(rl(x)", "UrUrL(l(", "U{RL(x"]) {
      const name = cleanDeviceName(text);
      expect(name === "" || validName(name), text).toBe(true);
    }
  });

  it("caps length in characters and bytes", () => {
    const long = cleanDeviceName("x".repeat(100));
    expect(long).toHaveLength(64);
    expect(validName(long)).toBe(true);
    // Four bytes each: 64 of them would be 256 bytes.
    const wide = cleanDeviceName("😀".repeat(64));
    expect(new TextEncoder().encode(wide).length).toBeLessThanOrEqual(128);
    expect(validName(wide)).toBe(true);
  });

  it("yields names the themes schema accepts", () => {
    for (const text of ["MacBook Safari", "Pixel 9 · Chrome", "a".repeat(80)]) {
      expect(validName(cleanDeviceName(text)), text).toBe(true);
    }
  });
});
