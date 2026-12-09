import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KEYBOARD_SHORTCUTS_SECTION, revealSettingsSection } from "./settingsReveal";
import { resetSettingsViewForTests, useSettingsViewStore } from "./settingsViewStore";

/** Frames run by hand, so a test steps through them. */
let frames: (() => void)[] = [];
let now = 0;

function runFrames(count: number): void {
  for (let step = 0; step < count; step += 1) {
    const due = frames;
    frames = [];
    now += 16;
    for (const frame of due) frame();
  }
}

function section(visible = true) {
  return {
    getClientRects: () => (visible ? [{}] : []),
    scrollIntoView: vi.fn(),
    focus: vi.fn(),
  };
}

let found: ReturnType<typeof section>[] = [];

beforeEach(() => {
  frames = [];
  now = 0;
  found = [];
  vi.stubGlobal("localStorage", undefined);
  vi.stubGlobal("requestAnimationFrame", (frame: () => void) => frames.push(frame));
  vi.stubGlobal("performance", { now: () => now });
  vi.stubGlobal("document", { querySelectorAll: () => found });
  resetSettingsViewForTests();
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetSettingsViewForTests();
});

describe("revealSettingsSection", () => {
  it("switches to the section's tab and waits for the section to load", () => {
    useSettingsViewStore.setState({ tab: "theming" });
    revealSettingsSection(KEYBOARD_SHORTCUTS_SECTION);
    expect(useSettingsViewStore.getState().tab).toBe("general");
    runFrames(10);
    // A hidden copy, such as the phone's page behind another view, is skipped.
    const hidden = section(false);
    const shown = section();
    found = [hidden, shown];
    runFrames(1);
    expect(shown.scrollIntoView).toHaveBeenCalledWith({ block: "start" });
    expect(shown.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(hidden.focus).not.toHaveBeenCalled();
    expect(frames).toEqual([]);
  });

  it("gives up after a few seconds", () => {
    revealSettingsSection(KEYBOARD_SHORTCUTS_SECTION);
    runFrames(400);
    expect(frames).toEqual([]);
    const late = section();
    found = [late];
    runFrames(1);
    expect(late.focus).not.toHaveBeenCalled();
  });

  it("lets a newer reveal replace one still waiting", () => {
    revealSettingsSection(KEYBOARD_SHORTCUTS_SECTION);
    runFrames(3);
    revealSettingsSection(KEYBOARD_SHORTCUTS_SECTION);
    const target = section();
    found = [target];
    runFrames(3);
    expect(target.focus).toHaveBeenCalledTimes(1);
  });
});
