import { describe, expect, it } from "vitest";
import {
  autoOpenRoots,
  changeCount,
  isCleanGroup,
  type WorkspaceGroup,
} from "./use-workspace-changes";

const summary = (changes: number) => ({ summary: { branch: "main", changes, truncated: false } });
const status = (entries: number): WorkspaceGroup["status"] => ({
  kind: "status",
  root: "/src/a",
  branch: "main",
  entries: Array.from({ length: entries }, (_, i) => ({
    path: `f${i}`,
    index: " ",
    worktree: "M",
  })),
  truncated: false,
});

describe("workspace groups", () => {
  it("opens only the first three dirty repositories", () => {
    const roots = ["/a", "/b", "/c", "/d", "/e", "/f"];
    const counts = new Map(roots.map((root, i) => [root, summary(i % 2 ? 0 : 1)]));
    expect([...autoOpenRoots(roots, counts)]).toEqual(["/a", "/c", "/e"]);
    counts.set("/g", summary(4));
    expect([...autoOpenRoots([...roots, "/g"], counts)]).toEqual(["/a", "/c", "/e"]);
  });

  it("opens the first three repositories without counts", () => {
    expect([...autoOpenRoots(["/a", "/b", "/c", "/d"], null)]).toEqual(["/a", "/b", "/c"]);
  });

  it("prefers loaded entries over the summary", () => {
    const group: WorkspaceGroup = { root: "/a", primary: false, open: true, ...summary(5) };
    expect(changeCount(group)).toBe(5);
    expect(changeCount({ ...group, status: status(2) })).toBe(2);
    expect(changeCount({ root: "/a", primary: false, open: false })).toBeUndefined();
  });

  it("folds only nested repositories known to be clean", () => {
    const clean: WorkspaceGroup = { root: "/a", primary: false, open: false, ...summary(0) };
    expect(isCleanGroup(clean)).toBe(true);
    expect(isCleanGroup({ ...clean, primary: true })).toBe(false);
    expect(isCleanGroup({ ...clean, error: "Invalid Git directory pointer" })).toBe(false);
    expect(isCleanGroup({ ...clean, summary: undefined })).toBe(false);
    expect(isCleanGroup({ ...clean, status: status(1) })).toBe(false);
  });
});
