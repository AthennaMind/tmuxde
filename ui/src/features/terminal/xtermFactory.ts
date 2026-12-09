import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal as XTerm } from "@xterm/xterm";
import { isDesktopShell, openInShell } from "@/shared/desktop";

import { refreshWhenFontLoads, terminalFontFamily } from "./terminalFont";
import { brightenDimText } from "./terminalDim";

import { terminalThemeToXterm, type TerminalTheme } from "./terminalThemes";
import {
  DEFAULT_MINIMUM_CONTRAST,
  DEFAULT_TERMINAL_METRICS,
  type CursorInactiveStyle,
} from "./terminalStore";

/**
 * Construct an xterm instance the way this app needs one.
 *
 * The WebGL addon is deliberately **not** here. It is loaded asynchronously
 * with its own context-loss handling and per-view lifetime, and folding that
 * into a constructor would have made this function the thing it exists to
 * avoid — a shared helper that each caller has to work around.
 */

export type XtermBundle = {
  terminal: XTerm;
  fitAddon: FitAddon;
  searchAddon: SearchAddon;
};

export type XtermOptions = {
  container: HTMLElement;
  /** The palette to draw with, from `useTerminalPalette`. */
  theme: TerminalTheme;
  fontSize: number;
  fontFamily: string;
  fontWeight: number;
  /** Weight of bold output. Default 700, the variable face's heaviest instance. */
  fontWeightBold?: number;
  /** Multiple of the font size. Default 1.15. */
  lineHeight?: number;
  /** Whole px between characters. Default 0. */
  letterSpacing?: number;
  /** Contrast xterm keeps between text and its background. Default 4.5. */
  minimumContrastRatio?: number;
  /** Cursor while the terminal does not have focus. Default outline. */
  cursorInactiveStyle?: CursorInactiveStyle;
  /** Bold text in the first eight colors uses the bright ones. Default true. */
  drawBoldTextInBrightColors?: boolean;
  cursorStyle?: "block" | "underline" | "bar";
  cursorBlink?: boolean;
  scrollback?: number;
  /** Playback has nothing to type into. */
  disableStdin?: boolean;
  cols?: number;
  rows?: number;
};

/**
 * Make xterm's `RenderService.dimensions` getter null-safe.
 *
 * xterm.js 6.0.0 reads `this._renderer.value!.dimensions` behind a non-null
 * assertion, but `_renderer.value` *can* be undefined: while the WebGL addon is
 * replacing the canvas renderer, the Viewport's deferred
 * `setTimeout(() => syncScrollArea())` can fire mid-swap. The result is
 * "Cannot read properties of undefined (reading 'dimensions')" out of
 * RenderService.ts:50 / Viewport.ts:84.
 *
 * Returning the last known-good dimensions rather than zeros matters: FitAddon
 * divides by the cell size, and a zero there turns a transient render glitch
 * into a permanently mis-sized terminal.
 */
function patchRenderServiceDimensions(terminal: XTerm): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const core = (terminal as any)._core;
  if (!core?._renderService) return;

  const rs = core._renderService;
  const proto = Object.getPrototypeOf(rs);
  const desc = Object.getOwnPropertyDescriptor(proto, "dimensions");
  if (!desc?.get) return;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let lastValidDimensions: any = null;
  Object.defineProperty(rs, "dimensions", {
    get() {
      if (this._renderer?.value) {
        lastValidDimensions = this._renderer.value.dimensions;
        return lastValidDimensions;
      }
      if (lastValidDimensions) return lastValidDimensions;
      return {
        css: {
          canvas: { width: 0, height: 0 },
          cell: { width: 0, height: 0 },
        },
        device: {
          canvas: { width: 0, height: 0 },
          cell: { width: 0, height: 0 },
          char: { width: 0, height: 0, top: 0, left: 0 },
        },
      };
    },
    configurable: true,
  });
}

export function createXterm(options: XtermOptions): XtermBundle {
  /*
   * An absent option is omitted, never passed as `undefined`.
   *
   * xterm does not fall back to its default for a key that is present with an
   * undefined value — it stores it. `scrollback` is then used as
   * `rows + scrollback`, which is `NaN`, and the buffer's `new Array(NaN)`
   * throws `RangeError: Invalid array length` from inside the `Terminal`
   * constructor. The live terminal never hit this because it always passes a
   * real number; the player, which wants xterm's own default, did.
   */
  const terminal = new XTerm({
    fontSize: options.fontSize,
    fontFamily: terminalFontFamily(options.fontFamily),
    // Same metrics on every device. Weights, line height and spacing come
    // from the Text settings, else the theme. By default bold is the
    // variable face's heaviest instance and 1.15 keeps descenders off the
    // next row.
    fontWeight: options.fontWeight,
    fontWeightBold: options.fontWeightBold ?? DEFAULT_TERMINAL_METRICS.boldWeight,
    lineHeight: options.lineHeight ?? DEFAULT_TERMINAL_METRICS.lineHeight,
    letterSpacing: options.letterSpacing ?? 0,
    minimumContrastRatio: options.minimumContrastRatio ?? DEFAULT_MINIMUM_CONTRAST,
    cursorInactiveStyle: options.cursorInactiveStyle ?? "outline",
    drawBoldTextInBrightColors: options.drawBoldTextInBrightColors ?? true,
    theme: terminalThemeToXterm(options.theme),
    allowProposedApi: true,
    macOptionIsMeta: true,
    ...(options.cursorStyle ? { cursorStyle: options.cursorStyle } : {}),
    ...(options.cursorBlink !== undefined ? { cursorBlink: options.cursorBlink } : {}),
    ...(options.scrollback !== undefined ? { scrollback: options.scrollback } : {}),
    ...(options.disableStdin ? { disableStdin: true } : {}),
    ...(options.cols ? { cols: options.cols } : {}),
    ...(options.rows ? { rows: options.rows } : {}),
    // A tmux PTY already emits CRLF. Rewriting bare \n corrupts the output of
    // applications that emit a lone linefeed deliberately.
    convertEol: false,
  });

  const fitAddon = new FitAddon();
  const searchAddon = new SearchAddon();
  const unicode11Addon = new Unicode11Addon();
  // The addon opens an empty popup and then sets its address. A webview has
  // no popups, so the desktop app gets the link instead.
  const webLinksAddon = new WebLinksAddon(
    isDesktopShell() ? (_event, uri) => void openInShell(uri) : undefined,
  );

  terminal.loadAddon(fitAddon);
  terminal.loadAddon(searchAddon);
  terminal.loadAddon(unicode11Addon);
  terminal.loadAddon(webLinksAddon);

  // No custom key handler. App bindings run in a capture listener on window
  // (features/keybindings/useKeybindings.ts) and stop the keys they handle
  // before xterm sees them.

  terminal.unicode.activeVersion = "11";
  terminal.open(options.container);
  brightenDimText(terminal);
  if (terminal.textarea) {
    terminal.textarea.enterKeyHint = "enter";
    terminal.textarea.setAttribute("aria-label", "Terminal input");
    // Prevent Safari focus zoom without changing terminal character metrics.
    terminal.textarea.style.fontSize = "16px";
  }

  patchRenderServiceDimensions(terminal);
  void refreshWhenFontLoads(
    terminal,
    document.fonts,
    () => {
      remeasureXterm(terminal);
      fitAddon.fit();
    },
    { family: options.fontFamily, weight: options.fontWeight },
  );

  return { terminal, fitAddon, searchAddon };
}

/** Measure character metrics again, after a web font loaded. Fit after it. */
export function remeasureXterm(terminal: XTerm): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (terminal as any)._core?._charSizeService?.measure();
}
