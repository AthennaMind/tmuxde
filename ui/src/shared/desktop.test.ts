import { afterEach, describe, expect, it, vi } from "vitest";
import {
  changeServerInShell,
  checkForUpdatesInShell,
  type DesktopState,
  desktopVersion,
  downloadSealedInShell,
  hasOverlayTitleBar,
  installDesktopWindowDrag,
  isDesktopShell,
  leavesWindow,
  onDesktopDownload,
  onDesktopState,
  openInShell,
  requestDesktopState,
  saveInShell,
  setAutoUpdateInShell,
  setDesktopAppearance,
  setNativeTitleBar,
  supportsSealedDownload,
} from "./desktop";

const ORIGIN = "https://tmuxde.example.com";
const DESKTOP_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) TmuxDE-Desktop/0.0.12";

function anchor(href: string, extra: { target?: string; download?: boolean } = {}) {
  return {
    href: new URL(href, ORIGIN).href,
    target: extra.target ?? "",
    hasAttribute: (name: string) => name === "download" && !!extra.download,
  };
}

const click = { metaKey: false, ctrlKey: false, shiftKey: false, button: 0 };

function stubShell(agent: string) {
  const postMessage = vi.fn();
  vi.stubGlobal("navigator", { userAgent: agent });
  vi.stubGlobal("window", { webkit: { messageHandlers: { external: { postMessage } } } });
  return postMessage;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("desktop links", () => {
  it("keeps plain same origin links in the window", () => {
    expect(leavesWindow(anchor("/m/alpha/s/1"), click, ORIGIN)).toBeNull();
  });

  it("sends other origins, new tabs and modifier clicks to the browser", () => {
    expect(leavesWindow(anchor("https://github.com/x"), click, ORIGIN)).toBe(
      "https://github.com/x",
    );
    expect(leavesWindow(anchor("/settings", { target: "_blank" }), click, ORIGIN)).toBe(
      `${ORIGIN}/settings`,
    );
    expect(leavesWindow(anchor("/settings"), { ...click, metaKey: true }, ORIGIN)).toBe(
      `${ORIGIN}/settings`,
    );
    expect(leavesWindow(anchor("/settings"), { ...click, button: 1 }, ORIGIN)).toBe(
      `${ORIGIN}/settings`,
    );
  });

  it("leaves downloads and other schemes alone", () => {
    expect(leavesWindow(anchor("/export.json", { download: true }), click, ORIGIN)).toBeNull();
    expect(leavesWindow(anchor("mailto:a@example.com"), click, ORIGIN)).toBeNull();
    expect(leavesWindow(anchor("blob:https://tmuxde.example.com/x"), click, ORIGIN)).toBeNull();
  });
});

describe("desktop bridge", () => {
  it("does nothing in a browser", () => {
    const postMessage = stubShell("Mozilla/5.0 (Macintosh) Safari/605.1.15");
    expect(isDesktopShell()).toBe(false);
    expect(openInShell("https://github.com/")).toBe(false);
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("posts prefixed JSON in the desktop app", () => {
    const postMessage = stubShell(DESKTOP_AGENT);
    expect(isDesktopShell()).toBe(true);
    expect(openInShell("https://github.com/")).toBe(true);
    expect(
      downloadSealedInShell({
        size: 3,
        fileId: "00112233445566778899aabbccddeeff",
        key: "a2V5",
        name: "a.txt",
        url: `${ORIGIN}/file?machine=local&id=00112233445566778899aabbccddeeff&ticket=t`,
      }),
    ).toBe(true);
    expect(saveInShell("export.json", "{}")).toBe(true);
    expect(setNativeTitleBar(true)).toBe(true);
    expect(changeServerInShell()).toBe(true);
    expect(requestDesktopState()).toBe(true);
    expect(setAutoUpdateInShell(false)).toBe(true);
    expect(checkForUpdatesInShell()).toBe(true);
    expect(postMessage.mock.calls.map(([text]) => text)).toEqual([
      'tmuxde:{"type":"open","url":"https://github.com/"}',
      `tmuxde:{"type":"download-sealed","url":"${ORIGIN}/file?machine=local&id=00112233445566778899aabbccddeeff&ticket=t","name":"a.txt","key":"a2V5","fileId":"00112233445566778899aabbccddeeff","size":3}`,
      'tmuxde:{"type":"save","name":"export.json","text":"{}"}',
      'tmuxde:{"type":"titlebar","native":true}',
      'tmuxde:{"type":"change-server"}',
      "wails:runtime:ready",
      'tmuxde:{"type":"state"}',
      'tmuxde:{"type":"auto-update","enabled":false}',
      'tmuxde:{"type":"check-update"}',
    ]);
  });

  it("sends the appearance with only its own fields", () => {
    const postMessage = stubShell(DESKTOP_AGENT);
    const extra = { mode: "system", scheme: "light", background: "#fcfdfb", css: "x" } as const;
    expect(setDesktopAppearance(extra)).toBe(true);
    expect(postMessage.mock.calls.map(([text]) => text)).toEqual([
      'tmuxde:{"type":"appearance","mode":"system","scheme":"light","background":"#fcfdfb"}',
    ]);
  });

  it("sends no appearance in a browser", () => {
    const postMessage = stubShell("Mozilla/5.0 (Macintosh) Safari/605.1.15");
    expect(setDesktopAppearance({ mode: "dark", scheme: "dark", background: "#0a0b0a" })).toBe(
      false,
    );
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("passes on app state and ignores malformed answers", () => {
    const target = new EventTarget() as Window;
    const listener = vi.fn();
    const stop = onDesktopState(listener, target);
    const state: DesktopState = {
      version: "0.0.13",
      nativeTitleBar: false,
      updates: true,
      autoUpdate: true,
    };
    target.dispatchEvent(new CustomEvent("tmuxde:desktop-state", { detail: state }));
    target.dispatchEvent(new CustomEvent("tmuxde:desktop-state", { detail: { version: 1 } }));
    target.dispatchEvent(new CustomEvent("tmuxde:desktop-state", { detail: null }));
    stop();
    target.dispatchEvent(new CustomEvent("tmuxde:desktop-state", { detail: state }));
    expect(listener.mock.calls).toEqual([[state]]);
  });

  it("reads version and title bar mode from the user agent", () => {
    expect(desktopVersion(DESKTOP_AGENT)).toBe("0.0.12");
    expect(desktopVersion(`${DESKTOP_AGENT} TitleBar/overlay`)).toBe("0.0.12");
    expect(desktopVersion("Mozilla/5.0 Safari/605.1.15")).toBeNull();
    expect(hasOverlayTitleBar(DESKTOP_AGENT)).toBe(false);
    expect(hasOverlayTitleBar(`${DESKTOP_AGENT} TitleBar/overlay`)).toBe(true);
    expect(hasOverlayTitleBar("Mozilla/5.0 TitleBar/overlay")).toBe(false);
  });
});

describe("sealed downloads", () => {
  const agentOf = (version: string) => `Mozilla/5.0 AppleWebKit/605.1.15 TmuxDE-Desktop/${version}`;

  it("refuses apps without the sealed mark and browsers", () => {
    expect(supportsSealedDownload(agentOf("0.0.15"))).toBe(false);
    expect(supportsSealedDownload(`${agentOf("0.0.16")} TitleBar/overlay`)).toBe(false);
    expect(supportsSealedDownload(agentOf("dev"))).toBe(false);
    expect(supportsSealedDownload("Mozilla/5.0 Safari/605.1.15")).toBe(false);
    expect(supportsSealedDownload("Mozilla/5.0 Safari/605.1.15 Download/sealed")).toBe(false);
  });

  it("takes any app with the sealed mark", () => {
    expect(supportsSealedDownload(`${agentOf("0.0.16")} Download/sealed`)).toBe(true);
    expect(supportsSealedDownload(`${agentOf("dev")} Download/sealed TitleBar/overlay`)).toBe(true);
  });

  it("passes on finished downloads and ignores malformed ones", () => {
    const target = new EventTarget() as Window;
    const listener = vi.fn();
    const stop = onDesktopDownload(listener, target);
    const send = (detail: unknown) =>
      target.dispatchEvent(new CustomEvent("tmuxde:desktop-download", { detail }));
    send({ fileId: "ab", status: "saved" });
    send({ fileId: "cd", status: "cancelled" });
    send({ fileId: "ef", status: "failed" });
    send({ fileId: "ab", status: "done" });
    send({ fileId: 1, status: "saved" });
    send(null);
    stop();
    send({ fileId: "ab", status: "saved" });
    expect(listener.mock.calls).toEqual([
      ["ab", "saved"],
      ["cd", "cancelled"],
      ["ef", "failed"],
    ]);
  });
});

describe("desktop window drag", () => {
  function element(matches: (selector: string) => boolean) {
    return { closest: (selector: string) => (matches(selector) ? {} : null) };
  }

  function press(target: Window, node: unknown, detail = 1) {
    const listener = vi.mocked(target.addEventListener).mock.calls[0]?.[1] as (e: unknown) => void;
    listener({ button: 0, defaultPrevented: false, detail, target: node });
  }

  it("drags from empty title bar space and leaves controls alone", () => {
    const postMessage = stubShell(`${DESKTOP_AGENT} TitleBar/overlay`);
    const target = { addEventListener: vi.fn(), removeEventListener: vi.fn() } as unknown as Window;
    const remove = installDesktopWindowDrag(target);
    const empty = element((selector) => selector.includes(".tmuxde-main-tabs"));
    const tab = element(() => true);
    const pane = element(() => false);
    press(target, empty);
    press(target, empty, 2);
    press(target, tab);
    press(target, pane);
    expect(postMessage.mock.calls.map(([text]) => text)).toEqual([
      "wails:drag",
      "wails:drag:doubleclick",
    ]);
    remove();
    expect(target.removeEventListener).toHaveBeenCalled();
  });

  it("does nothing with the native title bar", () => {
    stubShell(DESKTOP_AGENT);
    const target = { addEventListener: vi.fn(), removeEventListener: vi.fn() } as unknown as Window;
    installDesktopWindowDrag(target);
    expect(target.addEventListener).not.toHaveBeenCalled();
  });
});
