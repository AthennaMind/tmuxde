import { describe, expect, it } from "vitest";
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
