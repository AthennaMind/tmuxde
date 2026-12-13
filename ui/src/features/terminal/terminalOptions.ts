import type { ITerminalOptions } from "@xterm/xterm";
import { terminalLetterSpacing } from "@/features/theming/typography";
import type { CursorInactiveStyle, FontWeight } from "./terminalStore";

/**
 * How xterm draws text, from the terminal store.
 *
 * The store holds values in effect: the user's setting, else the theme's
 * value, else today's. Each one is parsed and in range by then. This turns
 * them into xterm options, so the live terminal sets them the same way at
 * mount and on every change.
 */

/** Terminal store fields that set how text draws. */
export interface TerminalLook {
  fontSize: number;
  terminalWeight: FontWeight;
  terminalBoldWeight: FontWeight;
  /** A multiple of the font size. */
  terminalLineHeight: number;
  /** In em. */
  terminalLetterSpacing: number;
  minimumContrastRatio: number;
  cursorInactiveStyle: CursorInactiveStyle;
  boldIsBright: boolean;
}

export type XtermLookOptions = Required<
  Pick<
    ITerminalOptions,
    | "fontWeight"
    | "fontWeightBold"
    | "lineHeight"
    | "letterSpacing"
    | "minimumContrastRatio"
    | "cursorInactiveStyle"
    | "drawBoldTextInBrightColors"
  >
>;

export function xtermLookOptions(look: TerminalLook): XtermLookOptions {
  return {
    fontWeight: look.terminalWeight,
    fontWeightBold: look.terminalBoldWeight,
    lineHeight: look.terminalLineHeight,
    // Spacing is in em, as in a theme. xterm takes whole px at the current size.
    letterSpacing: terminalLetterSpacing(look.terminalLetterSpacing, look.fontSize),
    minimumContrastRatio: look.minimumContrastRatio,
    cursorInactiveStyle: look.cursorInactiveStyle,
    drawBoldTextInBrightColors: look.boldIsBright,
  };
}
