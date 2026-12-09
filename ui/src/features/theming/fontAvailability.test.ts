import { afterEach, describe, expect, it, vi } from "vitest";
import type { UploadedFont } from "@/features/fonts/fontFiles";
import { useUploadedFontsStore } from "@/features/fonts/uploadedFonts";
import { fontListReport, isFontAvailable } from "./fontAvailability";

describe("font list report", () => {
  const installed = new Set(["Cascadia Code", "IBM Plex Mono"]);
  const available = (family: string) => installed.has(family);

  it("says nothing for an empty list", () => {
    expect(fontListReport("  ", available)).toEqual({ error: null, missing: [], named: false });
  });

  it("lists the named fonts this device lacks, in order", () => {
    expect(fontListReport('"Fira Code", Cascadia Code, Menlo, monospace', available)).toEqual({
      error: null,
      missing: ["Fira Code", "Menlo"],
      named: true,
    });
  });

  it("never asks about generic families", () => {
    const asked: string[] = [];
    const report = fontListReport("ui-monospace, monospace", (family) => {
      asked.push(family);
      return false;
    });
    expect(report).toEqual({ error: null, missing: [], named: false });
    expect(asked).toEqual([]);
  });

  it("says why a list does not read", () => {
    expect(fontListReport('url("x.woff")', available).error).toMatch(/fonts only/);
    expect(fontListReport('"Open', available).error).toBe("A quote is not closed.");
  });

  it("trusts every font outside a browser", () => {
    expect(isFontAvailable("Anything")).toBe(true);
  });
});

describe("uploaded fonts", () => {
  const upload: UploadedFont = {
    id: "u1",
    family: "My Upload",
    weight: { min: 400, max: 400 },
    style: "normal",
    format: "woff2",
    size: 10,
    addedAt: 1,
    fileName: "my.woff2",
  };

  afterEach(() => {
    useUploadedFontsStore.setState({ fonts: [], revision: 0 });
    vi.unstubAllGlobals();
  });

  it("counts a font uploaded on this device, and forgets it once removed", () => {
    // A browser where no other font exists.
    vi.stubGlobal("document", {
      fonts: { forEach: () => {}, check: () => false },
      createElement: () => ({ getContext: () => null }),
    });
    expect(isFontAvailable("My Upload")).toBe(false);
    useUploadedFontsStore.setState({ fonts: [upload], revision: 1 });
    expect(isFontAvailable("My Upload")).toBe(true);
    expect(isFontAvailable("my upload")).toBe(true);
    expect(fontListReport('"My Upload", monospace', isFontAvailable).missing).toEqual([]);
    useUploadedFontsStore.setState({ fonts: [], revision: 2 });
    expect(isFontAvailable("My Upload")).toBe(false);
  });
});
