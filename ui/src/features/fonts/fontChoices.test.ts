import { describe, expect, it } from "vitest";
import {
  DEVICE_GROUP_LABEL,
  choiceKey,
  fontGroups,
  fontListStatus,
  isUploadIn,
  leadFamily,
} from "./fontChoices";

function families(groups: ReturnType<typeof fontGroups>): string[] {
  return groups.flatMap((group) => group.fonts.map((font) => font.family));
}

describe("font choices", () => {
  it("reads the lead family of a list", () => {
    expect(leadFamily('"Fira Code", monospace')).toBe("Fira Code");
    expect(leadFamily("monospace")).toBeNull();
    expect(leadFamily("url(x)")).toBeNull();
    expect(leadFamily(undefined)).toBeNull();
  });

  it("lists mono faces only for code and sans first for reading text", () => {
    expect(fontGroups("code").map((group) => group.kind)).toEqual(["mono"]);
    expect(fontGroups("terminal").map((group) => group.kind)).toEqual(["mono"]);
    expect(fontGroups("sans").map((group) => group.kind)).toEqual(["sans", "mono"]);
    expect(fontGroups("chrome").map((group) => group.kind)).toEqual(["mono", "sans"]);
    expect(families(fontGroups("chrome", "plex"))).toEqual(
      expect.arrayContaining(["IBM Plex Mono", "IBM Plex Sans"]),
    );
  });

  it("lists uploads first, on every surface, and searches them too", () => {
    const uploads = ["My Mono", "Reading Face"];
    for (const surface of ["code", "terminal", "sans", "chrome"] as const) {
      const [first] = fontGroups(surface, "", uploads);
      expect(first).toMatchObject({ kind: "device", label: DEVICE_GROUP_LABEL });
      expect(first!.fonts).toEqual([
        { key: "upload:my mono", family: "My Mono", source: "upload", ligatures: false },
        {
          key: "upload:reading face",
          family: "Reading Face",
          source: "upload",
          ligatures: false,
        },
      ]);
    }
    const found = fontGroups("code", "mono", uploads);
    expect(found[0]!.fonts.map((font) => font.family)).toEqual(["My Mono"]);
    expect(families(found)).toContain("JetBrains Mono");
    expect(fontGroups("code", "reading", uploads).map((group) => group.kind)).toEqual(["device"]);
    expect(fontGroups("code", "nothing like it", uploads)).toEqual([]);
  });

  it("marks bundled rows with their ligatures and unique keys", () => {
    const rows = fontGroups("code").flatMap((group) => group.fonts);
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
    expect(rows.find((row) => row.family === "Fira Code")).toEqual({
      key: "bundled:firaCode",
      family: "Fira Code",
      source: "bundled",
      ligatures: true,
    });
  });

  it("finds the row key of a family, an upload first", () => {
    expect(choiceKey("fira code")).toBe("bundled:firaCode");
    expect(choiceKey("My Mono", ["my mono"])).toBe("upload:my mono");
    expect(choiceKey("Menlo")).toBeNull();
  });

  it("says which names are missing, or that an upload stays here", () => {
    expect(fontListStatus(["Menlo"], "Menlo", [])).toBe(
      "Not on this device: Menlo. The next font in the list shows.",
    );
    expect(fontListStatus([], "my mono", ["My Mono"])).toBe(
      "my mono is uploaded on this device. Other devices show the next font in the list.",
    );
    expect(fontListStatus([], "Hack", ["My Mono"])).toBeNull();
    expect(fontListStatus([], null, ["My Mono"])).toBeNull();
    expect(isUploadIn("MY MONO", ["My Mono"])).toBe(true);
  });
});
