import { afterEach, describe, expect, it, vi } from "vitest";
import { clearTokenRefused, noteTokenRefused, tokenRefused } from "./tokenRefused";

function page() {
  const session = new Map<string, string>();
  const assign = vi.fn();
  vi.stubGlobal("window", {
    sessionStorage: {
      getItem: (key: string) => session.get(key) ?? null,
      setItem: (key: string, value: string) => session.set(key, value),
      removeItem: (key: string) => session.delete(key),
    },
    location: { assign },
  });
  return { assign };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("token refusal", () => {
  it("goes to the login page and remembers why", () => {
    const { assign } = page();
    expect(tokenRefused()).toBe(false);
    noteTokenRefused();
    expect(assign).toHaveBeenCalledWith("/login");
    expect(tokenRefused()).toBe(true);
    // Reading it twice, as a strict render does, still says refused.
    expect(tokenRefused()).toBe(true);
    clearTokenRefused();
    expect(tokenRefused()).toBe(false);
  });

  it("still navigates without session storage", () => {
    const assign = vi.fn();
    vi.stubGlobal("window", {
      get sessionStorage(): Storage {
        throw new Error("blocked");
      },
      location: { assign },
    });
    noteTokenRefused();
    expect(assign).toHaveBeenCalledWith("/login");
    expect(tokenRefused()).toBe(false);
    clearTokenRefused();
  });

  it("does nothing outside a browser", () => {
    expect(tokenRefused()).toBe(false);
    noteTokenRefused();
    clearTokenRefused();
  });
});
