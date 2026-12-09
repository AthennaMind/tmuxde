import { describe, expect, it } from "vitest";
import { useTerminalStore } from "./terminalStore";
import { xtermLookOptions } from "./terminalOptions";

describe("xtermLookOptions", () => {
  it("gives today's xterm options for the store defaults", () => {
    expect(xtermLookOptions({ ...useTerminalStore.getState(), fontSize: 14 })).toEqual({
      fontWeight: 600,
      fontWeightBold: 700,
      lineHeight: 1.15,
      letterSpacing: 0,
      minimumContrastRatio: 4.5,
      cursorInactiveStyle: "outline",
      drawBoldTextInBrightColors: true,
    });
  });

  it("maps every setting, with spacing in whole px at the font size", () => {
    expect(
      xtermLookOptions({
        fontSize: 20,
        terminalWeight: 300,
        terminalBoldWeight: 900,
        terminalLineHeight: 1.4,
        terminalLetterSpacing: 0.1,
        minimumContrastRatio: 7,
        cursorInactiveStyle: "none",
        boldIsBright: false,
      }),
    ).toEqual({
      fontWeight: 300,
      fontWeightBold: 900,
      lineHeight: 1.4,
      letterSpacing: 2,
      minimumContrastRatio: 7,
      cursorInactiveStyle: "none",
      drawBoldTextInBrightColors: false,
    });
  });

  it("rounds small spacing to zero and keeps negative spacing whole", () => {
    const base = { ...useTerminalStore.getState(), fontSize: 14 };
    expect(xtermLookOptions({ ...base, terminalLetterSpacing: 0.02 }).letterSpacing).toBe(0);
    expect(xtermLookOptions({ ...base, terminalLetterSpacing: -0.05 }).letterSpacing).toBe(-1);
  });
});

describe("terminal store setters", () => {
  it("keep line height, spacing and contrast in range", () => {
    const store = useTerminalStore.getState();
    store.setTerminalLineHeight(1.1 + 0.05);
    expect(useTerminalStore.getState().terminalLineHeight).toBe(1.15);
    store.setTerminalLineHeight(3);
    expect(useTerminalStore.getState().terminalLineHeight).toBe(2);
    store.setTerminalLetterSpacing(-1);
    expect(useTerminalStore.getState().terminalLetterSpacing).toBe(-0.05);
    store.setMinimumContrastRatio(30);
    expect(useTerminalStore.getState().minimumContrastRatio).toBe(21);
    store.setMinimumContrastRatio(0);
    expect(useTerminalStore.getState().minimumContrastRatio).toBe(1);
  });
});
