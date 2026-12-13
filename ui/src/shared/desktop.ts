/**
 * The TmuxDE desktop app shows this UI in a native webview. A webview has no
 * tabs, popups or downloads, so links, downloads and saves go to the app
 * through a message bridge. The app answers only this server's main frame.
 */

/** The desktop app adds this to the user agent. */
const MARKER = "TmuxDE-Desktop/";
/**
 * Added when the app hides its native title bar. public/theme-init.js reads
 * it before first paint and sets `data-desktop-titlebar` on the root.
 */
const OVERLAY_MARKER = "TitleBar/overlay";
/** Added by apps that take `download-sealed`. Older apps drop that message. */
const SEALED_MARKER = "Download/sealed";
/** The app ignores messages without it. */
const PREFIX = "tmuxde:";

type ShellMessage =
  | { type: "open"; url: string }
  | {
      type: "download-sealed";
      url: string;
      name: string;
      key: string;
      fileId: string;
      size: number;
    }
  | { type: "save"; name: string; text: string }
  | { type: "titlebar"; native: boolean }
  | { type: "change-server" }
  | { type: "state" }
  | { type: "auto-update"; enabled: boolean }
  | { type: "check-update" }
  | ({ type: "appearance" } & DesktopAppearance);

/** The theme on screen, which the desktop window follows. */
export interface DesktopAppearance {
  /** The user's mode. */
  mode: "system" | "dark" | "light";
  /** The scheme on screen. An explicit mode is its own scheme. */
  scheme: "dark" | "light";
  /** Page background of that scheme as lower case `#rrggbb`. */
  background: string;
}

/** App settings the desktop app reports. Older app versions never answer. */
export type DesktopState = {
  version: string;
  nativeTitleBar: boolean;
  /** Whether this build can update itself. macOS only. */
  updates: boolean;
  /** Daily update checks. Off until the user turns them on. */
  autoUpdate: boolean;
  /** Whether the app takes `download-sealed`. Older apps leave it out. */
  downloadSealed?: boolean;
};

/** The app answers a state message with this event on window. */
const STATE_EVENT = "tmuxde:desktop-state";
/** The app sends this event on window when a sealed download ends. */
const DOWNLOAD_EVENT = "tmuxde:desktop-download";

type Bridge = { postMessage(text: string): void };

type BridgeWindow = Window & {
  webkit?: { messageHandlers?: { external?: Bridge } };
  chrome?: { webview?: Bridge };
};

/** Whether this page runs inside the desktop app. */
export function isDesktopShell(): boolean {
  return typeof navigator !== "undefined" && navigator.userAgent.includes(MARKER);
}

/** App version, or null outside the app. */
export function desktopVersion(userAgent = agent()): string | null {
  const at = userAgent.indexOf(MARKER);
  if (at === -1) return null;
  return userAgent.slice(at + MARKER.length).split(/\s/, 1)[0] || null;
}

/**
 * Whether the app can save a sealed file. The app says so in its user
 * agent. Old apps drop the message, so the UI asks for an update instead
 * of sending it.
 */
export function supportsSealedDownload(userAgent = agent()): boolean {
  return userAgent.includes(MARKER) && userAgent.includes(SEALED_MARKER);
}

/** Whether the app hides its native title bar and the UI draws that row. */
export function hasOverlayTitleBar(userAgent = agent()): boolean {
  return userAgent.includes(MARKER) && userAgent.includes(OVERLAY_MARKER);
}

function agent(): string {
  return typeof navigator === "undefined" ? "" : navigator.userAgent;
}

function bridge(): Bridge | null {
  if (typeof window === "undefined" || !isDesktopShell()) return null;
  const w = window as BridgeWindow;
  return w.webkit?.messageHandlers?.external ?? w.chrome?.webview ?? null;
}

/** Sends a message to the desktop app. False outside the app. */
function post(message: ShellMessage): boolean {
  return postRaw(PREFIX + JSON.stringify(message));
}

function postRaw(text: string): boolean {
  const target = bridge();
  if (!target) return false;
  target.postMessage(text);
  return true;
}

/**
 * Shows or hides the native title bar. The app reopens its window, since a
 * webview keeps its style for life. tmux sessions keep running.
 */
export function setNativeTitleBar(native: boolean): boolean {
  return post({ type: "titlebar", native });
}

/**
 * Asks the app for its settings. The answer arrives through onDesktopState.
 * Wails runs app scripts in a page only after its ready message, so that
 * goes first.
 */
export function requestDesktopState(): boolean {
  return postRaw("wails:runtime:ready") && post({ type: "state" });
}

/** Calls listener with each state the app sends. */
export function onDesktopState(
  listener: (state: DesktopState) => void,
  target: Window = window,
): () => void {
  const onState = (event: Event) => {
    const detail: unknown = (event as CustomEvent).detail;
    if (isDesktopState(detail)) listener(detail);
  };
  target.addEventListener(STATE_EVENT, onState);
  return () => target.removeEventListener(STATE_EVENT, onState);
}

function isDesktopState(value: unknown): value is DesktopState {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.version === "string" &&
    typeof v.nativeTitleBar === "boolean" &&
    typeof v.updates === "boolean" &&
    typeof v.autoUpdate === "boolean"
  );
}

/** Turns daily update checks on or off. */
export function setAutoUpdateInShell(enabled: boolean): boolean {
  return post({ type: "auto-update", enabled });
}

/**
 * Tells the app the theme on screen. It sets the window background and the
 * macOS appearance, and the start page matches on the next launch. Older
 * apps drop the message. False outside the app.
 */
export function setDesktopAppearance(appearance: DesktopAppearance): boolean {
  const { mode, scheme, background } = appearance;
  return post({ type: "appearance", mode, scheme, background });
}

/** Checks for an update now. The app answers with its own dialogs. */
export function checkForUpdatesInShell(): boolean {
  return post({ type: "check-update" });
}

/** Returns the app to its start page to pick another server. */
export function changeServerInShell(): boolean {
  return post({ type: "change-server" });
}

/** Opens url in the system browser. False outside the app. */
export function openInShell(url: string): boolean {
  return post({ type: "open", url });
}

/** A sealed file for the app to save. */
export interface SealedDownload {
  /** Sealed `/file` URL with machine, file ID and ticket. */
  url: string;
  /** File name to suggest. */
  name: string;
  /** File key, standard base64 of 32 bytes. */
  key: string;
  /** File ID, 32 lower case hex characters. */
  fileId: string;
  /** Plaintext size in bytes. */
  size: number;
}

/**
 * Lets the app save a sealed file into a file the user picks. The app
 * fetches the sealed bytes and opens them with the key. Check
 * `supportsSealedDownload` first. False outside the app. The end of the
 * download arrives through onDesktopDownload.
 */
export function downloadSealedInShell(file: SealedDownload): boolean {
  const { url, name, key, fileId, size } = file;
  return post({ type: "download-sealed", url, name, key, fileId, size });
}

/** How a sealed download in the app ended. */
export type DesktopDownloadStatus = "saved" | "failed" | "cancelled";

/** Calls listener with the file ID and status of each finished download. */
export function onDesktopDownload(
  listener: (fileId: string, status: DesktopDownloadStatus) => void,
  target: Window = window,
): () => void {
  const onDone = (event: Event) => {
    const detail: unknown = (event as CustomEvent).detail;
    if (typeof detail !== "object" || detail === null) return;
    const { fileId, status } = detail as Record<string, unknown>;
    if (typeof fileId !== "string") return;
    if (status === "saved" || status === "failed" || status === "cancelled") {
      listener(fileId, status);
    }
  };
  target.addEventListener(DOWNLOAD_EVENT, onDone);
  return () => target.removeEventListener(DOWNLOAD_EVENT, onDone);
}

/** Lets the app save text into a file the user picks. */
export function saveInShell(name: string, text: string): boolean {
  return post({ type: "save", name, text });
}

/**
 * Link that must leave the window: another origin, a new tab request or a
 * modifier click. Plain same origin links stay with the router.
 */
export function leavesWindow(
  anchor: Pick<HTMLAnchorElement, "href" | "target" | "hasAttribute">,
  event: Pick<MouseEvent, "metaKey" | "ctrlKey" | "shiftKey" | "button">,
  origin: string,
): string | null {
  if (anchor.hasAttribute("download")) return null;
  let url: URL;
  try {
    url = new URL(anchor.href);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const newWindow =
    anchor.target === "_blank" ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.button === 1;
  return url.origin !== origin || newWindow ? url.href : null;
}

/**
 * Sends links that would open a tab or leave the server to the system
 * browser. Runs after React handlers, so router links that already handled
 * the click stay untouched. Does nothing outside the app.
 */
export function installDesktopLinks(target: Window = window): () => void {
  if (!isDesktopShell()) return () => {};
  const onClick = (event: MouseEvent) => {
    if (event.defaultPrevented || (event.button !== 0 && event.button !== 1)) return;
    const anchor = (event.target as Element | null)?.closest?.("a[href]");
    if (!(anchor instanceof HTMLAnchorElement)) return;
    const url = leavesWindow(anchor, event, target.location.origin);
    if (!url) return;
    event.preventDefault();
    openInShell(url);
  };
  target.addEventListener("click", onClick);
  target.addEventListener("auxclick", onClick);
  return () => {
    target.removeEventListener("click", onClick);
    target.removeEventListener("auxclick", onClick);
  };
}

/** Empty parts of the title bar row. Controls inside it keep their clicks. */
const DRAG_AREA = ".tmuxde-window-drag-region, .tmuxde-main-tabs";
const NO_DRAG =
  "[data-view-id], button, a, input, textarea, select, [role='button'], [role='tab'], [contenteditable='true'], [draggable='true']";

/**
 * Lets empty parts of the title bar row move the window when the app hides
 * its native title bar. WebKit has no `app-region`, so a press there asks
 * the app for a native window drag, and a double click zooms the window.
 * Does nothing outside the app or with the native title bar.
 */
export function installDesktopWindowDrag(target: Window = window): () => void {
  if (!hasOverlayTitleBar()) return () => {};
  const onMouseDown = (event: MouseEvent) => {
    if (event.button !== 0 || event.defaultPrevented) return;
    const element = event.target as Element | null;
    if (!element?.closest?.(DRAG_AREA) || element.closest(NO_DRAG)) return;
    postRaw(event.detail === 2 ? "wails:drag:doubleclick" : "wails:drag");
  };
  target.addEventListener("mousedown", onMouseDown);
  return () => target.removeEventListener("mousedown", onMouseDown);
}
