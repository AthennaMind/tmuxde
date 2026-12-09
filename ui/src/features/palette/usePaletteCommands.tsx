import {
  AppWindow,
  ArrowLeftRight,
  Bookmark,
  BookOpen,
  ChevronsLeftRight,
  CircleStop,
  CircleX,
  Columns2,
  Eraser,
  FileSearch,
  FolderTree,
  GitCommitHorizontal,
  GitCompareArrows,
  GitGraph,
  History,
  Images,
  Keyboard,
  LayoutGrid,
  LayoutList,
  LayoutTemplate,
  LogOut,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Monitor,
  Moon,
  Paintbrush,
  Palette,
  PanelLeft,
  Pause,
  PenLine,
  Plus,
  Radio,
  RotateCw,
  Rows2,
  ScrollText,
  Search,
  Send,
  Settings,
  SlidersHorizontal,
  Square,
  SquareTerminal,
  StepBack,
  StepForward,
  Sun,
  TextSearch,
  Trash2,
  Unplug,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { ClientMessage } from "@/protocol";
import { RepositoryFileIcon } from "@/features/files/RepositoryFileIcon";
import { draftKey, useFileDrafts } from "@/features/files/fileDrafts";
import { isMarkdownPath } from "@/features/files/markdown";
import { useQuickOpenQuery } from "./useQuickOpenQuery";
import { useDictationAvailable } from "@/features/dictation/useDictationAvailable";
import { getRelayClient, useRelayClient } from "@/features/connection/useWebsocket";
import { useStableMediaQuery } from "@/shared/useMediaQuery";
import { useThemeMode } from "@/theme/useTheme";
import { noteEnteredCopyMode } from "@/features/terminal/copyModeBelief";
import { MOBILE_MEDIA_QUERY } from "@/shared/mobileQuery";
import { zoomPane } from "@/features/panes/paneZoom";
import type { CommandId } from "@/features/keybindings/commandIds";
import { runCommand } from "@/features/keybindings/commands";
import { useKeybindingsStore } from "@/features/keybindings/keybindingsStore";
import { shortcutLabel } from "@/features/keybindings/shortcutLabel";
import { sendCommand } from "@/features/terminal/sendCommand";
import { runInSession } from "@/features/session/sessionTarget";
import { savedThemeLibrary, terminalPaletteOptions } from "@/features/theming/themeChoices";
import { setThemeSelection, useThemingStore } from "@/features/theming/themingStore";
import { activateView, openMachineSession } from "@/features/workspace/workspaceTarget";
import { useCommandStore } from "@/features/terminal/commandStore";
import {
  filesDisabled,
  isReadOnly,
  supportsStep,
  useConnectionStore,
} from "@/features/connection/connectionStore";
import { useDictationStore } from "@/features/dictation/dictationStore";
import { useMachineStore } from "@/features/connection/machineStore";
import {
  TERMINAL_TAB,
  inGroup,
  useMainTabsStore,
  type MainTab,
  type TabOrigin,
} from "@/features/workspace/mainTabsStore";
import { confirmAfterPalette, promptInPalette } from "./paletteStore";
import { usePaneStore } from "@/features/panes/paneStore";
import { useSessionStore } from "@/features/session/sessionStore";
import { useSessionTreeStore } from "@/features/session/sessionTreeStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { resetTerminalFontSize } from "@/features/terminal/fontZoom";
import { clampFontSize, useTerminalStore } from "@/features/terminal/terminalStore";
import { useUiStore, type SidebarView } from "@/features/workspace/uiStore";
import type { PaletteItem } from "./PalettePrimitives";
import { usePalette } from "./paletteContext";
import { settingItems } from "./settingItems";

export interface PaletteGroup {
  id: string;
  heading: string;
  items: PaletteItem[];
}

const SCOPE_SHORT = { staged: "staged", unstaged: "diff", untracked: "new" } as const;

function join(parts: (string | undefined | null)[]): string | undefined {
  const text = parts.filter(Boolean).join(" · ");
  return text || undefined;
}

function folderName(path: string): string {
  return path.replace(/\/+$/, "").split("/").pop() || path;
}

function parentDir(path: string): string | undefined {
  const slash = path.lastIndexOf("/");
  return slash > 0 ? path.slice(0, slash) : undefined;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export function useCanType(): boolean {
  const connected = useConnectionStore((s) => s.status === "connected");
  const readOnly = useConnectionStore((s) => isReadOnly(s.capabilities));
  const session = useSessionStore((s) => s.activeSessionId);
  return connected && !readOnly && !!session;
}

export function useWorkspaceContext(): {
  machine: string;
  session: string | null;
  folder: string | null;
} {
  const machines = useMachineStore((s) => s.machines);
  const activeMachine = useMachineStore((s) => s.activeMachine);
  const session = useSessionStore((s) => s.activeSessionId);
  const folder = usePaneStore((s) => s.panes.find((p) => p.id === s.activePaneId)?.path ?? null);
  return {
    machine: machines.find((m) => m.id === activeMachine)?.name ?? activeMachine,
    session,
    folder,
  };
}

function describeTab(
  tab: MainTab,
  origin: (tab: TabOrigin) => string | undefined,
): Pick<PaletteItem, "label" | "detail" | "icon" | "keywords"> {
  switch (tab.kind) {
    case "settings":
      return { label: "Settings", icon: <Settings />, keywords: ["preferences"] };
    case "overview":
      return {
        label: "Overview",
        icon: <LayoutGrid />,
        keywords: ["sessions", "windows", "panes"],
      };
    case "themeBuilder":
      return {
        label: tab.name || "Theme builder",
        detail: tab.name ? "Theme builder" : undefined,
        icon: <Palette />,
        keywords: ["theme", "colors", "builder"],
      };
    case "commit":
      return {
        label: tab.subject || tab.hash.slice(0, 7),
        detail: join([tab.subject ? tab.hash.slice(0, 7) : undefined, origin(tab)]),
        icon: <GitCommitHorizontal />,
        keywords: ["commit", "diff", tab.hash.slice(0, 7)],
      };
    case "graph":
      return {
        label: "Graph",
        detail: join([folderName(tab.contextPath), origin(tab)]),
        icon: <GitGraph />,
        keywords: ["git", "log", "branches"],
      };
    case "changes":
      return {
        label: "Current changes",
        detail: join([folderName(tab.contextPath), origin(tab)]),
        icon: <GitCompareArrows />,
        keywords: ["git", "diff", "status"],
      };
    default:
      return {
        label: tab.path.split("/").pop() || tab.path,
        detail: join([
          tab.scope ? SCOPE_SHORT[tab.scope] : undefined,
          parentDir(tab.path),
          origin(tab),
        ]),
        icon: <RepositoryFileIcon path={tab.path} />,
        keywords: ["file", tab.path],
      };
  }
}

/**
 * Everything the app can do, read live from the stores.
 *
 * Built on every render while the palette is open. A few dozen items is
 * cheaper than keeping a memo in step with twenty store fields.
 */
export function usePaletteCommands(query: string): PaletteGroup[] {
  const { finish, setMode } = usePalette();
  const mobile = useStableMediaQuery(MOBILE_MEDIA_QUERY);
  const status = useConnectionStore((s) => s.status);
  const capabilities = useConnectionStore((s) => s.capabilities);
  const features = useConnectionStore((s) => s.features);
  const session = useSessionStore((s) => s.activeSessionId);
  const localSessions = useSessionStore((s) => s.sessions);
  const attached = useSessionTreeStore((s) => s.attachedSession);
  const windows = usePaneStore((s) => s.windows);
  const panes = usePaneStore((s) => s.panes);
  const activeWindowId = usePaneStore((s) => s.activeWindowId);
  const activePaneId = usePaneStore((s) => s.activePaneId);
  const zoomedPaneId = usePaneStore((s) => s.zoomedPaneId);
  const machines = useMachineStore((s) => s.machines);
  const inventory = useMachineStore((s) => s.inventory);
  const terminals = useMachineStore((s) => s.terminals);
  const activeMachine = useMachineStore((s) => s.activeMachine);
  const tabs = useMainTabsStore((s) => s.tabs);
  const activeTab = useMainTabsStore((s) => s.active);
  const file = tabs.find((tab) => tab.id === activeTab);
  const markdown =
    !mobile && file?.kind === "file" && !file.scope && isMarkdownPath(file.path) ? file : null;
  const markdownDraft = useFileDrafts((s) =>
    markdown ? s.drafts[draftKey(markdown.machineId, markdown.path)] : undefined,
  );
  const markdownPreview = useSettingsStore((s) => s.markdownPreview);
  const zenMode = useUiStore((s) => s.zenMode);
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const { theme, resolvedTheme, setTheme } = useThemeMode();
  const terminalTheme = useThemingStore((s) => s.selection.terminalTheme);
  const userThemes = useThemingStore((s) => s.themes);
  const appPalette = useThemingStore((s) => s.compiled[resolvedTheme].terminal);
  const fontSize = useTerminalStore((s) => s.fontSize);
  const dictationAvailable = useDictationAvailable();
  const dictating = useDictationStore((s) => s.status === "starting" || s.status === "listening");
  const history = useCommandStore((s) => s.history);
  const snippets = useCommandStore((s) => s.snippets);
  const client = useRelayClient();
  const keymap = useKeybindingsStore((s) => s.keymap);

  const connected = status === "connected" && client !== null;
  const noFiles = filesDisabled(capabilities);
  const canType = connected && !isReadOnly(capabilities) && !!session;
  const inTmux = canType && attached !== null && attached === session;
  const context = useQuickOpenQuery(
    client,
    connected && !mobile && !noFiles && activePaneId
      ? { id: activePaneId, action: "context" }
      : null,
    0,
  );
  const root = context.result?.kind === "context" ? context.result.root : null;
  const many = machines.length > 1;
  const machineName = (id: string) => machines.find((m) => m.id === id)?.name ?? id;
  const origin = (tab: TabOrigin) => (many ? machineName(tab.machineId ?? "local") : undefined);
  const send = (message: ClientMessage) => getRelayClient()?.send(message);
  const sendAll = (messages: ClientMessage[]) => {
    for (const message of messages) send(message);
  };
  const terminal = (messages: ClientMessage[]) => () => {
    sendAll(messages);
    finish("terminal");
  };
  // Hints come from the keymap, so they follow the platform and user bindings.
  const hint = (id: CommandId) => {
    const label = shortcutLabel(id, keymap);
    return label ? [label] : undefined;
  };
  // Static items with a registered command run it, then close the palette.
  const invoke = (id: CommandId, focus?: "terminal") => () => {
    runCommand(id);
    finish(focus);
  };
  const showSidebar = (view: SidebarView) => () => {
    useUiStore.getState().showSidebarView(view);
    finish();
  };
  const groups: PaletteGroup[] = [];
  const add = (id: string, heading: string, items: PaletteItem[]) => {
    if (items.length) groups.push({ id, heading, items });
  };

  // Open views: terminals and every tab beside them.
  const views: PaletteItem[] = terminals.map((entry) => ({
    id: `view:terminal:${entry.machineId}:${entry.sessionName}`,
    label: entry.sessionName,
    detail: many ? machineName(entry.machineId) : undefined,
    keywords: ["terminal", "session", machineName(entry.machineId)],
    icon: <SquareTerminal />,
    current:
      activeTab === TERMINAL_TAB &&
      entry.machineId === activeMachine &&
      entry.sessionName === session,
    run: () => {
      openMachineSession(entry.machineId, entry.sessionName);
      finish("terminal");
    },
  }));
  for (const tab of tabs) {
    views.push({
      id: `view:${tab.id}`,
      ...describeTab(tab, origin),
      current: activeTab === tab.id,
      run: () => {
        activateView(tab.id);
        finish();
      },
    });
  }
  add("views", "Open views", views);

  if (markdown && markdownDraft?.base) {
    const readOnly =
      markdownDraft.moving ||
      !markdownDraft.base.writable ||
      isReadOnly(capabilities) ||
      (capabilities !== null && capabilities.files !== "write");
    add("markdown", "Markdown", [
      {
        id: "markdown:edit",
        label: readOnly ? "Show Markdown source" : "Edit Markdown",
        detail: markdown.path,
        keywords: ["md", "source", "text", "editor"],
        icon: <PenLine />,
        current: !markdownPreview,
        run: () => {
          useSettingsStore.getState().setMarkdownPreview(false);
          finish();
        },
      },
      {
        id: "markdown:preview",
        label: "Preview Markdown",
        detail: markdown.path,
        keywords: ["md", "render", "read"],
        icon: <BookOpen />,
        current: markdownPreview,
        run: () => {
          useSettingsStore.getState().setMarkdownPreview(true);
          finish();
        },
      },
    ]);
  }

  // Sessions on every online machine, then windows and panes of this one.
  const sessions: PaletteItem[] = [];
  for (const machine of machines) {
    if (!machine.online) continue;
    const list =
      inventory[machine.id]?.sessions ?? (machine.id === activeMachine ? localSessions : []);
    for (const entry of list) {
      sessions.push({
        id: `session:${machine.id}:${entry.name}`,
        label: entry.name,
        detail: join([many ? machine.name : undefined, plural(entry.windows, "window")]),
        keywords: ["session", "switch", "attach", machine.name],
        icon: <LayoutList />,
        current: machine.id === activeMachine && entry.name === session,
        run: () => {
          openMachineSession(machine.id, entry.name);
          finish("terminal");
        },
      });
    }
  }
  if (connected) {
    sessions.push({
      id: "tmux:new-session",
      label: "New session…",
      keywords: ["create", "start", "tmux"],
      icon: <Plus />,
      run: () => {
        useMachineStore.setState({ createSession: true });
        finish();
      },
    });
  }
  add("sessions", "Sessions", sessions);

  if (inTmux && attached && windows.length > 1) {
    add(
      "windows",
      "Windows",
      windows.map((window) => ({
        id: `window:${window.id}`,
        label: window.name,
        detail: join([`window ${window.index}`, plural(window.paneCount, "pane")]),
        keywords: ["window", "switch", String(window.index)],
        icon: <AppWindow />,
        current: window.active,
        run: () => {
          runInSession(attached, [{ type: "window:select", id: window.id }]);
          finish("terminal");
        },
      })),
    );
  }
  const windowPanes = panes.filter((pane) => pane.windowId === activeWindowId);
  if (inTmux && attached && windowPanes.length > 1) {
    add(
      "panes",
      "Panes",
      windowPanes.map((pane) => ({
        id: `pane:${pane.id}`,
        label: pane.command || `Pane ${pane.index}`,
        detail: join([`pane ${pane.index}`, pane.path]),
        keywords: ["pane", "switch", String(pane.index)],
        icon: <Square />,
        current: pane.id === activePaneId,
        run: () => {
          runInSession(attached, [{ type: "pane:select", id: pane.id }]);
          finish("terminal");
        },
      })),
    );
  }

  // Go to.
  const navigate: PaletteItem[] = [
    {
      id: "go:overview",
      label: "Overview",
      keywords: ["sessions", "windows", "panes", "machines"],
      icon: <LayoutGrid />,
      shortcut: hint("overview.toggle"),
      run: () => {
        useMainTabsStore.getState().openOverview();
        if (mobile) useUiStore.getState().setMobileTab("terminal");
        finish();
      },
    },
    {
      id: "go:settings",
      label: "Settings",
      keywords: ["preferences", "theme", "font"],
      icon: <SlidersHorizontal />,
      run: invoke("settings.open"),
    },
    {
      id: "go:theming",
      label: "Theming settings",
      // No "colors": "color theme" should find the theme picker first.
      keywords: ["preferences", "theme", "font", "appearance"],
      icon: <Palette />,
      shortcut: hint("settings.openTheming"),
      run: invoke("settings.openTheming"),
    },
    {
      id: "go:sessions",
      label: "Sessions list",
      keywords: ["sidebar", "tree", "machines"],
      icon: <LayoutList />,
      run: mobile
        ? () => {
            useUiStore.getState().setMobileTab("sessions");
            finish();
          }
        : showSidebar("sessions"),
    },
  ];
  if (!noFiles) {
    navigate.push({
      id: "go:files",
      label: "Files",
      keywords: ["sidebar", "tree", "folder"],
      icon: <FolderTree />,
      shortcut: hint("sidebar.files"),
      run: mobile
        ? () => {
            useUiStore.getState().setMobileTab("files");
            finish();
          }
        : showSidebar("files"),
    });
    navigate.push({
      id: "go:search-code",
      label: "Search repository content",
      keywords: ["code", "text", "grep", "find in files"],
      icon: <TextSearch />,
      shortcut: hint("palette.code"),
      run: () => setMode("code"),
    });
    navigate.push({
      id: "go:find-files",
      label: "Find files",
      keywords: ["quick open", "search", "jump"],
      icon: <FileSearch />,
      shortcut: hint("palette.files"),
      run: () => setMode("files"),
    });
  }
  if (!mobile && !noFiles) {
    navigate.push({
      id: "go:changes",
      label: "Changes",
      keywords: ["git", "status", "diff", "sidebar"],
      icon: <GitCompareArrows />,
      run: showSidebar("changes"),
    });
    navigate.push({
      id: "go:history",
      label: "History",
      keywords: ["git", "log", "commits", "sidebar"],
      icon: <History />,
      run: showSidebar("history"),
    });
  }
  if (!mobile) {
    navigate.push({
      id: "go:photos",
      label: "Photos",
      keywords: ["images", "screenshots", "sidebar"],
      icon: <Images />,
      run: showSidebar("photos"),
    });
    navigate.push({
      id: "go:zen",
      label: zenMode ? "Exit Zen mode" : "Enter Zen mode",
      keywords: ["terminal", "focus", "hide"],
      icon: zenMode ? <Minimize2 /> : <Maximize2 />,
      shortcut: hint("zen.toggle"),
      run: invoke("zen.toggle", zenMode ? undefined : "terminal"),
    });
    navigate.push({
      id: "go:sidebar",
      label: sidebarCollapsed ? "Show sidebar" : "Hide sidebar",
      keywords: ["toggle", "panel", "collapse"],
      icon: <PanelLeft />,
      shortcut: hint("sidebar.toggle"),
      run: invoke("sidebar.toggle"),
    });
    if (root && activePaneId && features.has("repo:graph")) {
      navigate.push({
        id: "go:graph",
        label: "Open git graph",
        detail: folderName(root),
        keywords: ["git", "log", "branches", "history"],
        icon: <GitGraph />,
        run: () => {
          useMainTabsStore.getState().openGraph({ paneId: activePaneId, contextPath: root });
          finish();
        },
      });
      navigate.push({
        id: "go:current-changes",
        label: "Open current changes",
        detail: folderName(root),
        keywords: ["git", "diff", "status", "working tree"],
        icon: <GitCompareArrows />,
        run: () => {
          useMainTabsStore.getState().openChanges({ paneId: activePaneId, contextPath: root });
          finish();
        },
      });
    }
  }
  navigate.push({
    id: "go:search-terminals",
    label: "Search terminals",
    keywords: ["history", "output", "all machines", "grep"],
    icon: <TextSearch />,
    shortcut: hint("palette.terminals"),
    run: () => setMode("terminals"),
  });
  if (session) {
    navigate.push({
      id: "go:find",
      label: "Find in terminal",
      keywords: ["search", "scrollback"],
      icon: <Search />,
      shortcut: hint("terminal.search"),
      run: invoke("terminal.search"),
    });
  }
  navigate.push({
    id: "go:shortcuts",
    label: "Keyboard shortcuts",
    keywords: ["help", "keys"],
    icon: <Keyboard />,
    shortcut: hint("shortcuts.open"),
    run: invoke("shortcuts.open"),
  });
  add("navigate", "Go to", navigate);

  // Terminal signals and tmux keys.
  if (canType) {
    const items: PaletteItem[] = [
      {
        id: "term:interrupt",
        label: "Interrupt",
        detail: "Ctrl+C to the running process",
        icon: <CircleX />,
        shortcut: ["^C"],
        destructive: true,
        run: terminal([{ type: "command:interrupt" }]),
      },
      {
        id: "term:eof",
        label: "End input",
        detail: "Ctrl+D",
        icon: <CircleStop />,
        shortcut: ["^D"],
        run: terminal([{ type: "command:eof" }]),
      },
      {
        id: "term:clear",
        label: "Clear screen",
        detail: "Ctrl+L",
        icon: <Eraser />,
        shortcut: ["^L"],
        run: terminal([{ type: "command:clear" }]),
      },
      {
        id: "term:suspend",
        label: "Suspend process",
        detail: "Ctrl+Z",
        icon: <Pause />,
        shortcut: ["^Z"],
        run: terminal([{ type: "command:suspend" }]),
      },
      {
        id: "term:prefix",
        label: "Send tmux prefix",
        detail: "Then press a tmux key",
        keywords: ["ctrl+b"],
        icon: <Radio />,
        run: terminal([{ type: "tmux:prefix" }]),
      },
      {
        id: "term:copy-mode",
        label: "Scroll history",
        detail: "tmux copy mode",
        keywords: ["scrollback", "copy mode"],
        icon: <ScrollText />,
        run: () => {
          send({ type: "tmux:copy-mode" });
          noteEnteredCopyMode(session);
          finish("terminal");
        },
      },
      {
        id: "term:detach",
        label: "Detach session",
        keywords: ["leave", "disconnect tmux"],
        icon: <LogOut />,
        run: terminal([{ type: "session:detach" }]),
      },
    ];
    if (dictationAvailable) {
      items.push({
        id: "term:dictation",
        label: dictating ? "Stop dictation" : "Start dictation",
        keywords: ["voice", "speech", "microphone"],
        icon: dictating ? <MicOff /> : <Mic />,
        shortcut: hint("dictation.toggle"),
        // Dictation types where focus is. Wait for the terminal to take it back.
        run: () => {
          finish("terminal");
          requestAnimationFrame(() => requestAnimationFrame(() => runCommand("dictation.toggle")));
        },
      });
    }
    if (mobile) {
      items.push({
        id: "term:draft",
        label: "Draft command",
        detail: "Multi line editor",
        keywords: ["compose", "write"],
        icon: <PenLine />,
        run: () => {
          useUiStore.getState().openComposer();
          finish();
        },
      });
    }
    add("terminal", "Terminal", items);
  }

  // Panes, windows and sessions of the attached session.
  if (inTmux && session) {
    const split = (direction: "h" | "v") => () => {
      send({ type: "pane:split", direction });
      if (mobile && useSettingsStore.getState().autoZoom)
        usePaneStore.getState().setPendingAutoZoom(true);
      finish("terminal");
    };
    const several = panes.length > 1;
    const step = supportsStep(features);
    const windowName = windows.find((window) => window.id === activeWindowId)?.name ?? "";
    const items: PaletteItem[] = [
      {
        id: "tmux:split-right",
        label: "Split pane right",
        keywords: ["horizontal", "vertical split", "new pane"],
        icon: <Columns2 />,
        run: split("h"),
      },
      {
        id: "tmux:split-down",
        label: "Split pane down",
        keywords: ["vertical", "horizontal split", "new pane"],
        icon: <Rows2 />,
        run: split("v"),
      },
    ];
    if (several || zoomedPaneId) {
      items.push({
        id: "tmux:zoom",
        label: zoomedPaneId ? "Unzoom pane" : "Zoom pane",
        keywords: ["maximize", "focus", "full"],
        icon: zoomedPaneId ? <Minimize2 /> : <Maximize2 />,
        run: () => {
          zoomPane();
          finish("terminal");
        },
      });
    }
    if (several && step) {
      items.push({
        id: "tmux:next-pane",
        label: "Next pane",
        keywords: ["focus", "cycle"],
        icon: <StepForward />,
        run: terminal([{ type: "pane:step", delta: 1 }]),
      });
      items.push({
        id: "tmux:previous-pane",
        label: "Previous pane",
        keywords: ["focus", "cycle"],
        icon: <StepBack />,
        run: terminal([{ type: "pane:step", delta: -1 }]),
      });
    }
    if (several && activePaneId) {
      items.push({
        id: "tmux:swap",
        label: "Swap pane down",
        keywords: ["move", "reorder"],
        icon: <ArrowLeftRight />,
        run: terminal([{ type: "pane:swap", id: activePaneId, direction: "D" }]),
      });
      items.push({
        id: "tmux:rotate",
        label: "Rotate panes",
        keywords: ["layout", "cycle"],
        icon: <RotateCw />,
        run: terminal([{ type: "layout:rotate" }]),
      });
      items.push({
        id: "tmux:tiled",
        label: "Tile panes",
        keywords: ["layout", "grid", "even"],
        icon: <LayoutTemplate />,
        run: terminal([{ type: "window:layout", preset: "tiled" }]),
      });
      items.push({
        id: "tmux:main-vertical",
        label: "Main pane left",
        keywords: ["layout", "main-vertical"],
        icon: <ChevronsLeftRight />,
        run: terminal([{ type: "window:layout", preset: "main-vertical" }]),
      });
    }
    items.push({
      id: "tmux:new-window",
      label: "New window",
      keywords: ["tab", "create"],
      icon: <Plus />,
      run: terminal([{ type: "window:create" }]),
    });
    if (activeWindowId) {
      items.push({
        id: "tmux:rename-window",
        label: "Rename window…",
        detail: windowName,
        keywords: ["name", "title"],
        icon: <PenLine />,
        run: () =>
          promptInPalette({
            label: "Rename window",
            placeholder: "Window name",
            hint: `New name for window ${windowName || activeWindowId}. Press Enter to apply.`,
            initial: windowName,
            submit: (name) => send({ type: "window:rename", id: activeWindowId, name }),
          }),
      });
    }
    if (windows.length > 1 && step) {
      items.push({
        id: "tmux:next-window",
        label: "Next window",
        keywords: ["cycle", "switch"],
        icon: <StepForward />,
        run: terminal([{ type: "window:step", delta: 1 }]),
      });
      items.push({
        id: "tmux:previous-window",
        label: "Previous window",
        keywords: ["cycle", "switch"],
        icon: <StepBack />,
        run: terminal([{ type: "window:step", delta: -1 }]),
      });
    }
    if (several && activePaneId) {
      items.push({
        id: "tmux:kill-pane",
        label: "Kill pane…",
        keywords: ["close", "terminate"],
        icon: <Trash2 />,
        destructive: true,
        run: () =>
          confirmAfterPalette({
            title: "Kill this pane?",
            description:
              "The pane and every process running in it are terminated. This cannot be undone.",
            label: "Kill pane",
            run: () => send({ type: "pane:kill", id: activePaneId }),
          }),
      });
    }
    if (activeWindowId) {
      items.push({
        id: "tmux:kill-window",
        label: "Kill window…",
        detail: windowName,
        keywords: ["close", "terminate"],
        icon: <Trash2 />,
        destructive: true,
        run: () =>
          confirmAfterPalette({
            title: windowName ? `Kill window “${windowName}”?` : "Kill this window?",
            description:
              "The window, all of its panes and every process in them are terminated. This cannot be undone.",
            label: "Kill window",
            run: () => send({ type: "window:kill", id: activeWindowId }),
          }),
      });
    }
    items.push({
      id: "tmux:rename-session",
      label: "Rename session…",
      detail: session,
      keywords: ["name"],
      icon: <PenLine />,
      run: () =>
        promptInPalette({
          label: "Rename session",
          placeholder: "Session name",
          hint: `New name for session ${session}. Press Enter to apply.`,
          initial: session,
          submit: (newName) => {
            if (newName !== session) send({ type: "session:rename", oldName: session, newName });
          },
        }),
    });
    items.push({
      id: "tmux:kill-session",
      label: "Kill session…",
      detail: session,
      keywords: ["close", "terminate", "end"],
      icon: <Trash2 />,
      destructive: true,
      run: () =>
        confirmAfterPalette({
          title: `Kill session “${session}”?`,
          description:
            "Every window, pane and process in the session is terminated. This cannot be undone.",
          label: "Kill session",
          run: () => send({ type: "session:kill", name: session }),
        }),
    });
    add("tmux", "Panes and windows", items);
  }

  // Managing the tab strip.
  const manage: PaletteItem[] = [];
  const has = (group: "all" | "files" | "diffs") => tabs.some((tab) => inGroup(tab, group));
  if (activeTab !== TERMINAL_TAB && tabs.some((tab) => tab.id === activeTab)) {
    manage.push({
      id: "views:close",
      label: "Close current view",
      keywords: ["tab", "close"],
      icon: <CircleX />,
      shortcut: hint("views.close"),
      run: invoke("views.close"),
    });
  }
  if (tabs.length)
    manage.push({
      id: "views:close-all",
      label: "Close all views",
      keywords: ["tabs"],
      icon: <CircleX />,
      shortcut: hint("views.closeAll"),
      run: invoke("views.closeAll"),
    });
  if (has("files"))
    manage.push({
      id: "views:close-files",
      label: "Close files",
      keywords: ["tabs"],
      icon: <CircleX />,
      run: () => {
        useMainTabsStore.getState().closeTabs("files");
        activateView(useMainTabsStore.getState().active);
        finish();
      },
    });
  if (has("diffs"))
    manage.push({
      id: "views:close-diffs",
      label: "Close diffs",
      keywords: ["tabs", "commits", "changes"],
      icon: <CircleX />,
      run: () => {
        useMainTabsStore.getState().closeTabs("diffs");
        activateView(useMainTabsStore.getState().active);
        finish();
      },
    });
  add("manage", "Views", manage);

  // Appearance.
  const maxFont = clampFontSize(Number.MAX_SAFE_INTEGER);
  add("appearance", "Appearance", [
    {
      id: "theme:light",
      label: "Light theme",
      keywords: ["appearance", "mode"],
      icon: <Sun />,
      current: theme === "light",
      shortcut: hint("theme.light"),
      run: () => {
        setTheme("light");
        finish();
      },
    },
    {
      id: "theme:dark",
      label: "Dark theme",
      keywords: ["appearance", "mode"],
      icon: <Moon />,
      current: theme === "dark",
      shortcut: hint("theme.dark"),
      run: () => {
        setTheme("dark");
        finish();
      },
    },
    {
      id: "theme:system",
      label: "System theme",
      keywords: ["appearance", "mode", "auto"],
      icon: <Monitor />,
      current: theme === "system",
      shortcut: hint("theme.system"),
      run: () => {
        setTheme("system");
        finish();
      },
    },
    {
      id: "theme:select",
      label: "Color theme…",
      detail: "Preview themes as you move",
      keywords: ["appearance", "colors", "scheme", "select color theme"],
      icon: <Palette />,
      shortcut: hint("theme.selectColorTheme"),
      // Opens the theme list in place of this one. The palette stays.
      run: () => runCommand("theme.selectColorTheme"),
    },
    {
      id: "theme:customize",
      label: "Customize color theme",
      keywords: ["appearance", "colors", "theme builder", "theme editor", "edit theme"],
      icon: <Paintbrush />,
      shortcut: hint("theme.customize"),
      run: invoke("theme.customize"),
    },
    {
      id: "theme:new",
      label: "New color theme",
      keywords: ["appearance", "colors", "theme builder", "create theme", "make theme"],
      icon: <Plus />,
      shortcut: hint("theme.new"),
      run: invoke("theme.new"),
    },
    {
      id: "theme:builder",
      label: "Open theme builder",
      keywords: ["appearance", "colors", "theme editor", "palette", "unsaved theme"],
      icon: <Palette />,
      shortcut: hint("theme.openBuilder"),
      run: invoke("theme.openBuilder"),
    },
    ...(fontSize < maxFont
      ? [
          {
            id: "text:larger",
            label: "Larger terminal text",
            detail: `${fontSize}px`,
            keywords: ["font", "zoom", "size"],
            icon: <ZoomIn />,
            shortcut: hint("terminal.zoomIn"),
            run: () => {
              useTerminalStore.getState().setFontSize(clampFontSize(fontSize + 1));
              finish("terminal");
            },
          },
        ]
      : []),
    ...(fontSize > 8
      ? [
          {
            id: "text:smaller",
            label: "Smaller terminal text",
            detail: `${fontSize}px`,
            keywords: ["font", "zoom", "size"],
            icon: <ZoomOut />,
            shortcut: hint("terminal.zoomOut"),
            run: () => {
              useTerminalStore.getState().setFontSize(clampFontSize(fontSize - 1));
              finish("terminal");
            },
          },
        ]
      : []),
    {
      id: "text:reset",
      label: "Reset text size",
      keywords: ["font", "zoom", "default"],
      icon: <ZoomOut />,
      shortcut: hint("terminal.zoomReset"),
      run: () => {
        resetTerminalFontSize();
        finish("terminal");
      },
    },
  ]);
  add(
    "terminal-theme",
    "Terminal theme",
    terminalPaletteOptions(savedThemeLibrary(userThemes), appPalette).map(({ key, name }) => ({
      id: `terminal-theme:${key}`,
      label: name,
      keywords: ["terminal theme", "colors", "scheme"],
      icon: <Palette />,
      current: terminalTheme === key,
      run: () => {
        setThemeSelection({ terminalTheme: key });
        finish();
      },
    })),
  );

  // Settings rows, by name, description, section or key. Only while the
  // user types, so the list stays short.
  if (query.trim()) add("settings", "Settings", settingItems(finish));

  // Sign out.
  add("connection", "Connection", [
    {
      id: "disconnect",
      label: "Disconnect this browser…",
      keywords: ["sign out", "log out", "token"],
      icon: <Unplug />,
      shortcut: hint("session.disconnect"),
      // The confirmation closes the palette itself.
      run: () => runCommand("session.disconnect"),
    },
  ]);

  // Saved and recent shell commands.
  if (canType) {
    const runShell = (command: string) => () => {
      if (sendCommand(command)) finish("terminal");
    };
    const sorted = [...snippets].sort((a, b) => Number(b.pinned) - Number(a.pinned));
    add(
      "snippets",
      "Snippets",
      sorted.map((snippet) => ({
        id: `snippet:${snippet.id}`,
        label: snippet.name,
        detail: snippet.command,
        keywords: ["snippet", snippet.command],
        icon: snippet.pinned ? <Bookmark /> : <Send />,
        run: runShell(snippet.command),
      })),
    );
    add(
      "history",
      "Recent commands",
      (query ? history : history.slice(0, 8)).map((command, index) => ({
        id: `history:${index}:${command}`,
        label: command,
        keywords: ["history", "recent"],
        icon: <History />,
        run: runShell(command),
      })),
    );
  }

  return groups;
}
