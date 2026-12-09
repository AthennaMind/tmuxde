import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  forwardRef,
  useImperativeHandle,
} from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { SearchAddon } from "@xterm/addon-search";
import "@xterm/xterm/css/xterm.css";
import { terminalThemeToXterm } from "./terminalThemes";
import { useTerminalPalette } from "./useTerminalPalette";
import { createXterm, remeasureXterm } from "./xtermFactory";
import { fileLinkProvider } from "./fileLinks";
import { resolveFileLink } from "./resolveFileLink";
import { useFileStore } from "@/features/files/fileStore";
import { explorerTreeKey, useExplorerStore } from "@/features/workspace/explorerStore";
import { machineId } from "@/features/connection/machineContext";
import { useMainTabsStore } from "@/features/workspace/mainTabsStore";
import { useUiStore } from "@/features/workspace/uiStore";
import { copyText, copyFailureReason } from "@/shared/clipboard";
import { decodeOsc52 } from "./osc52";
import { refreshWhenFontLoads, terminalFontFamily, watchFontFaces } from "./terminalFont";
import { consumeTerminalInput } from "./terminalInput";
import { clipboardImage } from "@/features/photos/photoUploadClient";
import { insertPhoto, photoInsertBlocker } from "@/features/photos/photoInsert";
import { useTerminalStore } from "./terminalStore";
import { xtermLookOptions } from "./terminalOptions";
import { usePaneStore } from "@/features/panes/paneStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { isMobileViewport } from "@/shared/mobileQuery";
import { useAlertStore } from "@/shared/alertStore";
import {
  filesDisabled,
  isReadOnly,
  supportsFocus,
  useConnectionStore,
} from "@/features/connection/connectionStore";
import { getRelayClient, useRelaySubscription } from "@/features/connection/useWebsocket";
import { watchTerminalFocus } from "./terminalFocus";
import {
  IDLE,
  attachedName,
  needsAttach,
  nextAttachId,
  reduceAttach,
  shouldWriteOutput,
  type AttachState,
} from "./attachState";
import { setTerminalHandle, type TerminalHandle } from "./terminalHandle";
import { noteDetachSent } from "@/features/session/sessionTarget";
import { Terminal, Plus, Loader2 } from "lucide-react";
import { Button, cx } from "@/shared/ui/kit";
import type { ServerMessage } from "@/protocol";

interface TerminalViewProps {
  sessionName: string | null;
  className?: string;
  onCreateSession?: () => void;
}

export type TerminalViewHandle = TerminalHandle;

/**
 * All layout signals (ResizeObserver, window resize, orientation, visualViewport,
 * tab visibility, font changes) funnel into a single debounced fit. Previously
 * each had its own timer ladder, producing up to a dozen fits — and a dozen
 * `terminal:resize` round-trips — in the first 1.5s after mount. Every distinct
 * size is a SIGWINCH that makes tmux redraw for *all* attached clients, which is
 * what the flicker actually was.
 */
const FIT_DEBOUNCE_MS = 80;
/** One trailing fit after CSS transitions settle (the sidebar toggle is 200ms). */
const FIT_SETTLE_MS = 260;
/** Mount-time ladder for a container that is still 0-height (mobile tabs, CSS). */
const MOUNT_FIT_RETRY_DELAYS = [0, 50, 100, 200, 400, 800, 1500];
/**
 * When the GPU canvas is measured against its CSS box, in ms after mount.
 *
 * More than one because the box may not exist yet on the first pass and the
 * addon sizes itself asynchronously; the check is idempotent and stops mattering
 * once the addon is gone.
 */
const WEBGL_CHECK_DELAYS = [0, 250, 1000];
const ATTACH_TIMEOUT_MS = 5000;
const FALLBACK_SIZE = { cols: 80, rows: 24 };

export const TerminalView = forwardRef<TerminalViewHandle, TerminalViewProps>(function TerminalView(
  { sessionName, className, onCreateSession },
  ref,
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<XTerm | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const searchAddonRef = useRef<SearchAddon | null>(null);
  const webglAddonRef = useRef<WebglAddon | null>(null);

  // Single source of truth for the attach lifecycle. See features/terminal/attachState.ts.
  const attachStateRef = useRef<AttachState>(IDLE);
  // Last size actually sent to the relay, so repeated fits at the same
  // dimensions never hit the wire.
  const lastSentSizeRef = useRef<{ cols: number; rows: number } | null>(null);

  // Imperative handles owned by the init effect, used by the effects below.
  const scheduleFitRef = useRef<(() => void) | null>(null);
  const syncSizeRef = useRef<(() => void) | null>(null);

  const fitTimersRef = useRef<{
    debounce: ReturnType<typeof setTimeout> | null;
    settle: ReturnType<typeof setTimeout> | null;
    mountRetries: ReturnType<typeof setTimeout>[];
  }>({ debounce: null, settle: null, mountRetries: [] });
  const optionsRafRef = useRef<number | null>(null);
  /** Font family and weight whose face was last waited for. */
  const loadedFontRef = useRef("");
  const atlasDisposableRef = useRef<{ dispose: () => void } | null>(null);

  // Per-field selectors: a change to one setting shouldn't re-render this
  // component for the others (pinch-zoom writes fontSize many times a second).
  const fontSize = useTerminalStore((s) => s.fontSize);
  const fontFamily = useTerminalStore((s) => s.fontFamily);
  const terminalWeight = useTerminalStore((s) => s.terminalWeight);
  const boldWeight = useTerminalStore((s) => s.terminalBoldWeight);
  const lineHeight = useTerminalStore((s) => s.terminalLineHeight);
  const letterSpacingEm = useTerminalStore((s) => s.terminalLetterSpacing);
  const minimumContrastRatio = useTerminalStore((s) => s.minimumContrastRatio);
  const cursorInactiveStyle = useTerminalStore((s) => s.cursorInactiveStyle);
  const boldIsBright = useTerminalStore((s) => s.boldIsBright);
  // Weights, metrics, contrast and bold colors as xterm takes them.
  const look = xtermLookOptions({
    fontSize,
    terminalWeight,
    terminalBoldWeight: boldWeight,
    terminalLineHeight: lineHeight,
    terminalLetterSpacing: letterSpacingEm,
    minimumContrastRatio,
    cursorInactiveStyle,
    boldIsBright,
  });
  const letterSpacing = look.letterSpacing;
  // The resolved palette. The object changes only when a color does.
  const palette = useTerminalPalette();
  const cursorStyle = useTerminalStore((s) => s.cursorStyle);
  const cursorBlink = useTerminalStore((s) => s.cursorBlink);
  const scrollback = useTerminalStore((s) => s.scrollback);
  // Read once per mount: swapping renderers on a live terminal is not
  // something xterm supports cleanly, so the init effect below owns this and
  // the toggle takes effect on the next mount/reload.
  const gpuRendering = useTerminalStore((s) => s.gpuRendering);
  const status = useConnectionStore((s) => s.status);
  const readOnly = isReadOnly(useConnectionStore((s) => s.capabilities));
  /*
   * The attach overlay. Until the ack lands the terminal is a blank black
   * rectangle, for up to ATTACH_TIMEOUT_MS.
   *
   * Derived from the inputs of the attach effect below, not mirrored from the
   * attach machine. Every run of that effect with a session and a connected
   * client sends one attach, so the overlay shows from the render that starts
   * the run until the run settles: the ack lands or the attach timer gives
   * up. A new session or connection status starts a new run and clears the
   * flag here, during render. The store status stands in for the client's.
   * Should the two ever disagree, the attach timer still settles the run.
   */
  const [attachRun, setAttachRun] = useState({ sessionName, status });
  const [attachSettled, setAttachSettled] = useState(false);
  if (attachRun.sessionName !== sessionName || attachRun.status !== status) {
    setAttachRun({ sessionName, status });
    setAttachSettled(false);
  }
  const attaching = !!sessionName && status === "connected" && !attachSettled;

  // Capabilities land with `auth:success`, after the init effect below has
  // already built the terminal — so this is its own effect rather than a
  // constructor option. It hides the cursor and stops mobile raising the
  // keyboard; the `onData` guard is what actually enforces it.
  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal) return;
    terminal.options.disableStdin = readOnly;
  }, [readOnly, status]);

  /**
   * Re-fit, drop the glyph atlas and repaint every row.
   *
   * The blur this fixes is a backing-store mismatch: xterm sizes its canvases
   * once, in device pixels, from the devicePixelRatio and box it saw at the
   * time. Nothing re-derives that later, so a DPR change, a `filter` applied
   * to an ancestor while the tab is hidden, or a mobile tab swap that never
   * re-fits all leave a canvas the browser has to scale — and scaled text is
   * soft text. Clearing the texture atlas is the part that matters for the
   * WebGL renderer; the DOM renderer needs only the refresh.
   */
  const redraw = useCallback(() => {
    const terminal = terminalRef.current;
    if (!terminal) return;
    try {
      fitAddonRef.current?.fit();
    } catch {
      // Renderer mid-swap; the refresh below is still worth attempting.
    }
    try {
      webglAddonRef.current?.clearTextureAtlas();
    } catch {
      // Addon already disposed.
    }
    try {
      if (terminal.rows > 0) terminal.refresh(0, terminal.rows - 1);
    } catch {
      // Same.
    }
  }, []);

  /**
   * One handle, two consumers.
   *
   * The ref and the module-level registry used to carry hand-copied twins of
   * this object, so every method had to be added twice and the two could
   * silently drift. Built once here instead; the refs it closes over are
   * stable for the component's life, so it never needs rebuilding.
   */
  const makeHandle = useCallback(
    (): TerminalViewHandle => ({
      focus: () => terminalRef.current?.focus(),
      blur: () => terminalRef.current?.blur(),
      paste: (text) => terminalRef.current?.paste(text),
      search: (term: string) => {
        searchAddonRef.current?.findNext(term);
      },
      findNext: () => {
        searchAddonRef.current?.findNext("");
      },
      findPrevious: () => {
        searchAddonRef.current?.findPrevious("");
      },
      getSelection: () => terminalRef.current?.getSelection() ?? "",
      clearSelection: () => terminalRef.current?.clearSelection(),
      getCellHeightPx: () => {
        // No public API exposes the measured cell box. This is the same
        // `_core` reach the renderer patch below already depends on, and the
        // caller treats 0 as "estimate instead".
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const core = (terminalRef.current as any)?._core;
        const height: unknown = core?._renderService?.dimensions?.css?.cell?.height;
        return typeof height === "number" && height > 0 ? height : 0;
      },
      getGeometry: () => {
        const term = terminalRef.current;
        const screen = containerRef.current?.querySelector(".xterm-screen") ?? null;
        // Same `_core` reach as `getCellHeightPx`: no public API exposes the
        // measured cell box, and the width matters as much as the height
        // once a point has to become a column.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const cell = (terminalRef.current as any)?._core?._renderService?.dimensions?.css?.cell;
        const width: unknown = cell?.width;
        const height: unknown = cell?.height;
        if (
          !term ||
          !screen ||
          typeof width !== "number" ||
          typeof height !== "number" ||
          width <= 0 ||
          height <= 0
        ) {
          return null;
        }
        const rect = screen.getBoundingClientRect();
        return {
          left: rect.left,
          top: rect.top,
          cellWidth: width,
          cellHeight: height,
          cols: term.cols,
          rows: term.rows,
        };
      },
      redraw,
      inspect: () => {
        const term = terminalRef.current;
        if (!term) {
          return {
            cols: 0,
            rows: 0,
            cursor: { x: 0, y: 0 },
            alt: false,
            scrollback: 0,
            viewportY: 0,
            lines: [],
            wrapped: [],
          };
        }
        const buf = term.buffer.active;
        const lines: string[] = [];
        const wrapped: boolean[] = [];
        for (let y = 0; y < term.rows; y++) {
          // `buf.viewportY + y`, not `y`: `getLine` indexes the whole buffer
          // including scrollback, so reading from zero returns the oldest
          // history rather than what is on screen.
          const line = buf.getLine(buf.viewportY + y);
          lines.push((line?.translateToString(true) ?? "").replace(/\s+$/, ""));
          // Whether this row is the continuation of the one above it. A
          // reader that does not know cannot tell a line the terminal wrapped
          // from two separate lines, which at 47 columns is most of them.
          wrapped.push(line?.isWrapped === true);
        }
        return {
          cols: term.cols,
          rows: term.rows,
          cursor: { x: buf.cursorX, y: buf.cursorY },
          alt: buf.type === "alternate",
          scrollback: buf.baseY,
          viewportY: buf.viewportY,
          lines,
          wrapped,
        };
      },
    }),
    [redraw],
  );

  useImperativeHandle(ref, makeHandle, [makeHandle]);

  // Same handle, reachable from outside this subtree — see terminalHandle.ts.
  useEffect(() => {
    setTerminalHandle(makeHandle());
    return () => setTerminalHandle(null);
  }, [makeHandle]);

  /*
   * A pasted screenshot goes through the Photo flow: upload, then the path at
   * the prompt. Capture phase on the container, so the event never reaches
   * xterm's textarea. xterm reads only text, and an image-only clipboard
   * would arrive at the shell as an empty bracketed paste.
   */
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const onPaste = (event: ClipboardEvent) => {
      const file = clipboardImage(event.clipboardData);
      if (!file) return;
      event.preventDefault();
      event.stopPropagation();
      const blocked = photoInsertBlocker();
      if (blocked) {
        useAlertStore.getState().push("info", `${blocked}. Photo not pasted.`);
        return;
      }
      void insertPhoto(file);
    };
    container.addEventListener("paste", onPaste, true);
    return () => container.removeEventListener("paste", onPaste, true);
  }, []);

  /*
   * The settings the terminal is built with. The init effect below reads them
   * once, at mount. Later changes go through the options effect further down,
   * and `gpuRendering` waits for the next mount.
   */
  const initialSettings = useEffectEvent(() => ({
    options: {
      theme: palette,
      fontSize,
      fontFamily,
      fontWeight: terminalWeight,
      fontWeightBold: boldWeight,
      lineHeight,
      letterSpacing,
      minimumContrastRatio: look.minimumContrastRatio,
      cursorInactiveStyle: look.cursorInactiveStyle,
      drawBoldTextInBrightColors: look.drawBoldTextInBrightColors,
      cursorStyle,
      cursorBlink,
      scrollback,
    },
    gpuRendering,
  }));

  // Initialize terminal ONCE on mount, with no sessionName dependency.
  // `redraw` is stable, so its dependency never reruns this.
  useEffect(() => {
    if (!containerRef.current) return;

    // Stable object for the lifetime of this effect — captured once so the
    // cleanup below doesn't read a ref that could have been reassigned.
    const timers = fitTimersRef.current;
    const settings = initialSettings();
    const { terminal, fitAddon, searchAddon } = createXterm({
      container: containerRef.current,
      ...settings.options,
    });
    // createXterm waits for this face itself.
    loadedFontRef.current = `${settings.options.fontWeight} ${settings.options.fontFamily}`;

    terminalRef.current = terminal;
    fitAddonRef.current = fitAddon;
    searchAddonRef.current = searchAddon;

    const copyTerminalText = (text: string) => {
      void copyText(text).then((copied) => {
        if (!copied) {
          useAlertStore.getState().push("error", copyFailureReason());
        }
      });
    };
    let fileLinkRequest: AbortController | null = null;
    const fileLinksDisposable = terminal.registerLinkProvider(
      fileLinkProvider(
        terminal,
        () => {
          const session = attachedName(attachStateRef.current);
          if (
            !session ||
            !shouldWriteOutput(attachStateRef.current) ||
            filesDisabled(useConnectionStore.getState().capabilities)
          )
            return null;
          return {
            machineId: machineId(),
            sessionName: session,
            panes: usePaneStore.getState().panes,
          };
        },
        (target) => {
          const client = getRelayClient();
          if (!client || filesDisabled(useConnectionStore.getState().capabilities)) return;
          const attachment = attachStateRef.current;
          fileLinkRequest?.abort();
          const panePath = usePaneStore
            .getState()
            .panes.find((pane) => pane.id === target.paneId)?.path;
          const request = new AbortController();
          fileLinkRequest = request;
          const valid = () =>
            !request.signal.aborted &&
            attachStateRef.current === attachment &&
            !filesDisabled(useConnectionStore.getState().capabilities) &&
            machineId() === target.machineId &&
            attachedName(attachStateRef.current) === target.sessionName &&
            shouldWriteOutput(attachStateRef.current) &&
            getRelayClient() === client &&
            usePaneStore
              .getState()
              .panes.some((pane) => pane.id === target.paneId && pane.path === panePath);
          const offStatus = client.onStatusChange((connectionStatus) => {
            if (connectionStatus !== "connected") request.abort();
          });
          request.signal.addEventListener("abort", offStatus, { once: true });
          void resolveFileLink(client, target, request.signal)
            .then(({ entry, context }) => {
              if (!valid()) return;
              if (entry.type === "directory") {
                const root = context.root ?? context.path;
                if (
                  usePaneStore.getState().activePaneId !== target.paneId ||
                  (entry.path !== root && !entry.path.startsWith(`${root.replace(/\/$/, "")}/`))
                ) {
                  useAlertStore
                    .getState()
                    .push("info", `Folder is outside active file tree: ${entry.path}`);
                  return;
                }
                const key = explorerTreeKey(target.machineId, "files", root, context.path);
                useExplorerStore.getState().updateFolders(key, (previous) => {
                  const expanded = new Set(previous);
                  let path = entry.path;
                  while (path.length >= root.length) {
                    expanded.add(path);
                    if (path === root) break;
                    path = path.slice(0, path.lastIndexOf("/"));
                  }
                  return expanded;
                });
                useFileStore.getState().setRevealPath(entry.path === root ? null : entry.path);
                useUiStore.getState().showSidebarView("files");
                useUiStore.getState().setMobileTab("files");
                return;
              }
              if (entry.type !== "file") {
                useAlertStore.getState().push("info", `Open this path from Files: ${entry.path}`);
                return;
              }
              const { relativePath: _relativePath, ...file } = target;
              useMainTabsStore.getState().openFile({ ...file, path: entry.path });
              useUiStore.getState().setMobileTab("terminal");
            })
            .catch((error: unknown) => {
              if (valid())
                useAlertStore
                  .getState()
                  .push("error", error instanceof Error ? error.message : "Could not open path.");
            })
            .finally(() => {
              offStatus();
              request.signal.removeEventListener("abort", offStatus);
            });
        },
      ),
    );

    // Tmux and terminal apps copy through OSC 52 when they own selection.
    // Consume queries without replying. Clipboard reads stay in browser.
    const clipboardDisposable = terminal.parser.registerOscHandler(52, (data) => {
      if (useTerminalStore.getState().copyOnSelect) {
        const text = decodeOsc52(data);
        if (text !== null) copyTerminalText(text);
      }
      return true;
    });

    // Copy once on release, while clipboard access has user activation.
    // Selection-change events also include search hits and buffer updates.
    const terminalElement = terminal.element!;
    let selecting = false;
    const cancelSelectionCopy = () => {
      selecting = false;
    };
    const startSelectionCopy = (event: MouseEvent) => {
      selecting = event.button === 0;
    };
    const finishSelectionCopy = (event: MouseEvent) => {
      if (event.button !== 0 || !selecting) return;
      selecting = false;
      if (!useTerminalStore.getState().copyOnSelect) return;
      const selection = terminal.getSelection();
      if (!selection) return;
      copyTerminalText(selection);
    };
    // Capture also sees Shift-drag when xterm stops mouse propagation.
    terminalElement.addEventListener("mousedown", startSelectionCopy, true);
    // Window receives releases outside terminal after xterm handles them.
    window.addEventListener("mouseup", finishSelectionCopy);
    window.addEventListener("blur", cancelSelectionCopy);

    // Safe fit wrapper — renderer may not be initialized during deferred calls
    const safeFit = () => {
      try {
        fitAddon.fit();
      } catch {
        // Renderer not ready — ignore
      }
    };

    const runFit = () => {
      safeFit();
      try {
        if (terminal.rows > 0) terminal.refresh(0, terminal.rows - 1);
      } catch {
        // refresh can throw if the renderer is mid-swap
      }
    };

    // THE fit entry point. Every layout signal calls this and nothing else.
    const scheduleFit = () => {
      if (timers.debounce) clearTimeout(timers.debounce);
      timers.debounce = setTimeout(() => {
        timers.debounce = null;
        runFit();
      }, FIT_DEBOUNCE_MS);
      if (timers.settle) clearTimeout(timers.settle);
      timers.settle = setTimeout(() => {
        timers.settle = null;
        runFit();
      }, FIT_SETTLE_MS);
    };
    scheduleFitRef.current = scheduleFit;

    // THE resize send point. Guarded on an attached session (an unguarded send
    // during startup earns a NOT_ATTACHED error toast) and deduped against the
    // last size we actually sent.
    const sendResize = (cols: number, rows: number) => {
      if (cols < 1 || rows < 1) return;
      if (!shouldWriteOutput(attachStateRef.current)) return;
      const last = lastSentSizeRef.current;
      if (last && last.cols === cols && last.rows === rows) return;
      lastSentSizeRef.current = { cols, rows };
      getRelayClient()?.send({
        type: "terminal:resize",
        size: { cols, rows },
      });
    };

    // Reconcile after an attach: the size advertised in `session:attach` may
    // predate the container being laid out.
    syncSizeRef.current = () => {
      sendResize(terminal.cols, terminal.rows);
    };

    const hasBox = () =>
      !!containerRef.current &&
      containerRef.current.offsetWidth > 0 &&
      containerRef.current.offsetHeight > 0;

    let webglAddon: WebglAddon | null = null;
    // The WebGL renderer places cells using device-pixel metrics in CSS space
    // — it applies devicePixelRatio exactly one time too many. At DPR 2 only
    // half the columns paint, at DPR 3 only a third; the rest of every line is
    // drawn off-canvas and is simply invisible. At DPR 1 the error cancels,
    // which is why this only shows up on mobile / HiDPI. Disabling the addon
    // renders correctly at every DPR, so `gpuRendering` exists as an escape
    // hatch (Settings → Terminal) for anyone hitting it.
    //
    // DOM rendering is the default everywhere. It draws text with the
    // browser's own rasterizer, which stays sharp at any DPR, and it is the
    // renderer `brightenDimText` patches. GPU is opt-in for heavy output.
    if (settings.gpuRendering && !isMobileViewport()) {
      try {
        webglAddon = new WebglAddon();
        webglAddon.onContextLoss(() => {
          try {
            webglAddon?.dispose();
          } catch {
            // Already disposed
          }
          webglAddon = null;
          webglAddonRef.current = null;
          // Disposing hands rendering back to the DOM renderer, but nothing
          // tells it to paint — so without this the terminal froze on the
          // last GPU frame until the next resize. It is also why a lost
          // context used to look like a hang rather than a fallback.
          redraw();
        });
        terminal.loadAddon(webglAddon);
        webglAddonRef.current = webglAddon;
      } catch {
        // WebGL not supported, using default canvas renderer
        webglAddon = null;
        webglAddonRef.current = null;
      }
    }

    /*
     * Prove the GPU canvas is actually at device resolution, or drop it.
     *
     * On a DPR-3 phone the WebGL canvas is created with a 375x496 backing
     * store for a 375x496 CSS box while the DOM layers alongside it are
     * correctly 1125x1488 — a 1x render the browser then upscales 3x. That
     * is the blur, and it is silent: nothing throws, the text is simply
     * soft. So the size is checked rather than assumed, and a renderer that
     * cannot be trusted at this DPR is replaced by the DOM one, which is
     * correct at every DPR.
     *
     * Deferred behind a frame and retried: at mount the container is often
     * still 0-height (the mobile tab ladder above exists for the same
     * reason), and a zero box makes the comparison meaningless.
     */
    const isCanvasCrisp = (canvas: HTMLCanvasElement): boolean => {
      const cssWidth = canvas.clientWidth;
      const cssHeight = canvas.clientHeight;
      if (cssWidth < 1 || cssHeight < 1) return true; // Not laid out; no verdict.
      const dpr = window.devicePixelRatio || 1;
      // Rounding differs by a pixel between browsers; 1.5 device pixels of
      // slack is well inside that and nowhere near a whole DPR step.
      return (
        Math.abs(canvas.width - cssWidth * dpr) <= 1.5 &&
        Math.abs(canvas.height - cssHeight * dpr) <= 1.5
      );
    };

    const checkWebglResolution = () => {
      const addon = webglAddonRef.current;
      const container = containerRef.current;
      if (!addon || !container) return;
      if (container.offsetWidth < 1 || container.offsetHeight < 1) return;
      // The DOM/canvas layers carry `xterm-*-layer` classes; the WebGL
      // addon's canvas is appended bare, which is what tells them apart.
      const canvases = Array.from(container.querySelectorAll<HTMLCanvasElement>("canvas")).filter(
        (c) => c.className === "",
      );
      if (canvases.length === 0) return;
      if (canvases.every(isCanvasCrisp)) return;
      try {
        addon.dispose();
      } catch {
        // Already gone.
      }
      webglAddon = null;
      webglAddonRef.current = null;
      atlasDisposableRef.current?.dispose();
      atlasDisposableRef.current = null;
      redraw();
    };

    if (webglAddonRef.current) {
      WEBGL_CHECK_DELAYS.forEach((delay) => {
        timers.mountRetries.push(
          setTimeout(() => {
            requestAnimationFrame(checkWebglResolution);
          }, delay),
        );
      });
    }

    // Initial fit — if the container has dimensions, fit immediately;
    // otherwise walk a retry ladder until it does (0-height at mount happens
    // with mobile tab visibility and CSS layout settling), stopping at the
    // first success.
    if (hasBox()) {
      safeFit();
    } else {
      let attempt = 0;
      const retryFit = () => {
        if (attempt >= MOUNT_FIT_RETRY_DELAYS.length) return;
        const delay = MOUNT_FIT_RETRY_DELAYS[attempt++]!;
        const timerId = setTimeout(() => {
          if (hasBox()) {
            safeFit();
            return;
          }
          retryFit();
        }, delay);
        timers.mountRetries.push(timerId);
      };
      retryFit();
    }

    // Wire terminal input to WebSocket.
    //
    // The read-only check is here rather than only in `disableStdin` because
    // this effect runs once on mount, before `auth:success` has said what the
    // credential may do. Reading the store at send time is the version that
    // cannot be stale.
    const dataDisposable = terminal.onData((data) => {
      if (isReadOnly(useConnectionStore.getState().capabilities)) return;
      getRelayClient()?.send({
        type: "terminal:input",
        data: consumeTerminalInput(data),
      });
    });

    // xterm fires onResize only when fit() actually changes the dimensions,
    // which makes it the natural single place to notify the relay.
    const resizeDisposable = terminal.onResize(({ cols, rows }) => {
      sendResize(cols, rows);
    });

    const resizeObserver = new ResizeObserver(() => scheduleFit());
    resizeObserver.observe(containerRef.current);

    // Window resize — catches devtools responsive toggle, desktop resize
    const handleWindowResize = () => scheduleFit();
    window.addEventListener("resize", handleWindowResize);

    // Orientation change on mobile
    const handleOrientationChange = () => scheduleFit();
    window.addEventListener("orientationchange", handleOrientationChange);

    // visualViewport resize/scroll — browser-level zoom, on-screen keyboard,
    // panning a zoomed viewport
    const handleViewportChange = () => scheduleFit();
    window.visualViewport?.addEventListener("resize", handleViewportChange);
    window.visualViewport?.addEventListener("scroll", handleViewportChange);

    // Mobile tab visibility (display:none → display:flex)
    const intersectionObserver = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting) scheduleFit();
    });
    intersectionObserver.observe(containerRef.current);

    return () => {
      if (timers.debounce) clearTimeout(timers.debounce);
      if (timers.settle) clearTimeout(timers.settle);
      timers.mountRetries.forEach((id) => clearTimeout(id));
      timers.debounce = null;
      timers.settle = null;
      timers.mountRetries = [];
      if (optionsRafRef.current !== null) {
        cancelAnimationFrame(optionsRafRef.current);
        optionsRafRef.current = null;
      }
      atlasDisposableRef.current?.dispose();
      atlasDisposableRef.current = null;
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
      window.removeEventListener("resize", handleWindowResize);
      window.removeEventListener("orientationchange", handleOrientationChange);
      window.visualViewport?.removeEventListener("resize", handleViewportChange);
      window.visualViewport?.removeEventListener("scroll", handleViewportChange);
      dataDisposable.dispose();
      resizeDisposable.dispose();
      clipboardDisposable.dispose();
      fileLinksDisposable.dispose();
      fileLinkRequest?.abort();
      terminalElement.removeEventListener("mousedown", startSelectionCopy, true);
      window.removeEventListener("mouseup", finishSelectionCopy);
      window.removeEventListener("blur", cancelSelectionCopy);
      // Real unmount — release the relay-side PTY. (Session *switches* don't
      // detach: the relay's attach handler replaces the bridge, and an
      // unpaired detach is exactly what used to wedge the client.)
      if (attachedName(attachStateRef.current)) {
        getRelayClient()?.send({ type: "session:detach" });
        noteDetachSent();
      }
      attachStateRef.current = IDLE;
      lastSentSizeRef.current = null;
      scheduleFitRef.current = null;
      syncSizeRef.current = null;
      terminal.dispose();
      terminalRef.current = null;
      fitAddonRef.current = null;
      searchAddonRef.current = null;
      webglAddonRef.current = null;
    };
  }, [redraw]);

  /*
   * Repaint when the tab comes back, and when the display changes.
   *
   * Two separate ways the canvas goes stale while nobody is looking:
   *
   *  - A hidden tab puts `filter: blur(18px)` on `body`
   *    (`globals.css`), which rasterizes the canvas through a filter
   *    layer. Coming back needs an explicit repaint; xterm has no reason to
   *    issue one, because from its side nothing changed.
   *  - devicePixelRatio changes — moving a window between a laptop panel and
   *    an external monitor, or browser zoom, which is a DPR change as far as
   *    canvas sizing is concerned. The atlas was built for the old ratio and
   *    is simply the wrong resolution for the new one.
   *
   * A DPR change cannot be observed directly; the idiom is a `resolution`
   * media query for the *current* ratio, which stops matching the moment it
   * changes — so the listener has to be re-armed at the new ratio each time.
   */
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      requestAnimationFrame(redraw);
    };
    document.addEventListener("visibilitychange", onVisible);

    let query: MediaQueryList | null = null;
    const onDprChange = () => {
      redraw();
      arm();
    };
    const arm = () => {
      query?.removeEventListener("change", onDprChange);
      if (typeof window.matchMedia !== "function") return;
      query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      query.addEventListener("change", onDprChange);
    };
    arm();

    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      query?.removeEventListener("change", onDprChange);
    };
  }, [redraw]);

  /*
   * Take the tmux window size back when this terminal comes to the front.
   *
   * tmux sizes a window to the client that was active last. Another browser,
   * device or reconnecting tab on the same session takes the size, and this
   * terminal then shows that size, clipped on the right with blank rows
   * below, until the user types. `terminal:focus` makes this connection's
   * tmux client the latest one again. Only while attached, so it never
   * races the attach, and never queued for a reconnect: the attach that
   * follows a reconnect takes the size by itself.
   */
  useEffect(
    () =>
      watchTerminalFocus(() => {
        if (!shouldWriteOutput(attachStateRef.current)) return;
        if (!supportsFocus(useConnectionStore.getState().features)) return;
        getRelayClient()?.send({ type: "terminal:focus" });
      }),
    [],
  );

  // Apply terminal option changes. Writes are coalesced into a single frame:
  // each write can trigger a WebGL character-atlas rebuild, and pinch-to-zoom
  // drives fontSize many times per second.
  useEffect(() => {
    if (!terminalRef.current) return;

    if (optionsRafRef.current !== null) {
      cancelAnimationFrame(optionsRafRef.current);
    }
    optionsRafRef.current = requestAnimationFrame(() => {
      optionsRafRef.current = null;
      const terminal = terminalRef.current;
      if (!terminal) return;

      terminal.options.fontSize = fontSize;
      terminal.options.fontFamily = terminalFontFamily(fontFamily);
      terminal.options.fontWeight = terminalWeight;
      terminal.options.fontWeightBold = boldWeight;
      terminal.options.lineHeight = lineHeight;
      terminal.options.letterSpacing = letterSpacing;
      terminal.options.minimumContrastRatio = minimumContrastRatio;
      terminal.options.cursorInactiveStyle = cursorInactiveStyle;
      terminal.options.drawBoldTextInBrightColors = boldIsBright;
      terminal.options.cursorStyle = cursorStyle;
      terminal.options.cursorBlink = cursorBlink;
      terminal.options.scrollback = scrollback;
      terminal.options.theme = terminalThemeToXterm(palette);

      scheduleFitRef.current?.();

      // A theme or a setting can pick a face that loads only on request,
      // such as IBM Plex Mono. Remeasure and repaint once it is in.
      const font = `${terminalWeight} ${fontFamily}`;
      if (loadedFontRef.current !== font) {
        loadedFontRef.current = font;
        void refreshWhenFontLoads(
          terminal,
          document.fonts,
          () => {
            remeasureXterm(terminal);
            scheduleFitRef.current?.();
          },
          { family: fontFamily, weight: terminalWeight },
        );
      }

      // A font/theme change rebuilds the WebGL atlas asynchronously; refit
      // once it lands, otherwise cell metrics can be stale. Debounced through
      // scheduleFit, so this is bounded no matter how often the atlas churns.
      atlasDisposableRef.current?.dispose();
      const webgl = webglAddonRef.current;
      if (webgl) {
        atlasDisposableRef.current = webgl.onChangeTextureAtlas(() => {
          scheduleFitRef.current?.();
        });
      }
    });
  }, [
    fontSize,
    fontFamily,
    terminalWeight,
    boldWeight,
    lineHeight,
    letterSpacing,
    minimumContrastRatio,
    cursorInactiveStyle,
    boldIsBright,
    palette,
    cursorStyle,
    cursorBlink,
    scrollback,
  ]);

  // A face of the terminal font can finish loading after the wait above:
  // a bold face, a fallback, or a font uploaded on this device after the
  // terminal opened. Measure and repaint again then, so cells never keep
  // the size or glyphs of a fallback face.
  useEffect(
    () =>
      watchFontFaces(terminalFontFamily(fontFamily), () => {
        const terminal = terminalRef.current;
        if (!terminal) return;
        void refreshWhenFontLoads(
          terminal,
          document.fonts,
          () => {
            remeasureXterm(terminal);
            scheduleFitRef.current?.();
          },
          { family: fontFamily, weight: terminalWeight },
        );
      }),
    [fontFamily, terminalWeight],
  );

  useRelaySubscription((msg: ServerMessage) => {
    // NOTE: there is deliberately no auth:success re-attach here. Reconnects
    // flow through the status-dependent attach effect below, so exactly one
    // session:attach is sent per connection — two would kill and respawn the
    // PTY, replaying the capture twice.
    if (msg.type === "session:attached") {
      const prev = attachStateRef.current;
      const next = reduceAttach(prev, {
        type: "serverAttached",
        name: msg.name,
        attachId: msg.attachId,
      });
      // Stale ack for a superseded attach — ignore it rather than let it
      // corrupt the state machine.
      if (next === prev) return;
      attachStateRef.current = next;
      setAttachSettled(true);
      // reset(), not clear(): clear() leaves modes and the alternate buffer
      // intact, so old content bleeds through the replayed scrollback.
      terminalRef.current?.reset();
      syncSizeRef.current?.();
      return;
    }
    if (
      msg.type === "terminal:output" &&
      terminalRef.current &&
      shouldWriteOutput(attachStateRef.current)
    ) {
      terminalRef.current.write(msg.data);
    }
  });

  // Attach when the session changes *or* the connection comes up. The status
  // dependency is what fixes the mount-order race: TerminalView's effects run
  // before the parent layout has created the relay client, so the first pass
  // has nothing to send to and must re-run once the client exists.
  //
  // `status` is used purely as a re-run trigger — the decision below reads the
  // client's own status. The store can be written directly (the browser
  // `offline` event does), and trusting a value that doesn't match the live
  // socket would freeze the terminal while its connection is perfectly fine.
  useEffect(() => {
    if (!sessionName) {
      if (attachedName(attachStateRef.current)) {
        getRelayClient()?.send({ type: "session:detach" });
        noteDetachSent();
      }
      attachStateRef.current = reduceAttach(attachStateRef.current, {
        type: "detach",
      });
      lastSentSizeRef.current = null;
      return;
    }

    // Armed before any early return so a stuck attach is always surfaced,
    // whatever the reason it stalled.
    const errorTimer = setTimeout(() => {
      setAttachSettled(true);
      if (
        !shouldWriteOutput(attachStateRef.current) &&
        attachedName(attachStateRef.current) === sessionName &&
        // While the relay is unreachable the ConnectionBanner already says so;
        // a second "couldn't open session" toast per switch is just noise.
        getRelayClient()?.status === "connected"
      ) {
        useAlertStore
          .getState()
          .push("error", `Couldn't open session "${sessionName}" — try again or check the relay.`);
      }
    }, ATTACH_TIMEOUT_MS);

    const client = getRelayClient();
    if (!client || client.status !== "connected") {
      // Nothing to send to yet. Remember the desired session so the next run
      // (triggered by the status change) issues exactly one attach.
      attachStateRef.current = reduceAttach(attachStateRef.current, {
        type: "connectionLost",
      });
      return () => clearTimeout(errorTimer);
    }

    if (needsAttach(attachStateRef.current, sessionName)) {
      const terminal = terminalRef.current;
      const size =
        terminal && terminal.cols > 0 && terminal.rows > 0
          ? { cols: terminal.cols, rows: terminal.rows }
          : FALLBACK_SIZE;
      const attachId = nextAttachId();

      attachStateRef.current = reduceAttach(attachStateRef.current, {
        type: "requestAttach",
        name: sessionName,
        attachId,
      });
      lastSentSizeRef.current = size;

      client.send({
        type: "session:attach",
        name: sessionName,
        size,
        capture: true,
        attachId,
      });
      client.send({ type: "pane:list" });
      client.send({ type: "window:list" });

      if (useSettingsStore.getState().autoZoom && isMobileViewport()) {
        usePaneStore.getState().setPendingAutoZoom(true);
      }
    }

    return () => clearTimeout(errorTimer);
  }, [sessionName, status]);

  return (
    <div
      className={cx("relative", className)}
      style={{ width: "100%", height: "100%" }}
      // Ctrl with -, = and 0 size the terminal font here. See fontZoom.ts.
      data-zoom-surface="terminal"
    >
      {/*
          Terminal container — always mounted.

          Named, because the product's primary surface was a bare `<div>` to
          assistive tech: no role, no label, nothing to announce on focus. The
          group role is the honest one — xterm builds its own focusable textarea
          and (when screen-reader mode is on) its own live region inside this
          element, so claiming `textbox` here would describe a control that is
          not this node.

          Painted with the terminal background, so the gutter around xterm's
          content box matches the cells. See `.xterm-viewport` in globals.css.
        */}
      <div
        ref={containerRef}
        role="group"
        aria-label={sessionName ? `Terminal, session ${sessionName}` : "Terminal"}
        className={cx("h-full w-full", !sessionName && "invisible")}
        style={{ backgroundColor: palette.background }}
      />

      {/* Attaching — pointer-events-none so keyboard/touch input still lands
            on the terminal underneath the moment output starts flowing. */}
      {attaching && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 bg-surface-base/80 text-text-muted">
          <Loader2 className="h-6 w-6 animate-spin" />
          <p className="font-chrome text-ui-md">
            Attaching to <span className="font-mono">{sessionName}</span>…
          </p>
        </div>
      )}

      {/* No session overlay */}
      {!sessionName && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 text-text-muted bg-surface-base">
          <Terminal className="h-16 w-16 text-text-muted/20" />
          <div className="text-center">
            <p className="font-chrome text-ui-lg font-semibold text-text-strong">
              No session selected
            </p>
            <p className="mt-1 text-ui-md">Create or select a session to get started</p>
          </div>
          {onCreateSession && (
            <Button variant="primary" icon={Plus} onClick={onCreateSession}>
              Create Session
            </Button>
          )}
        </div>
      )}
    </div>
  );
});
