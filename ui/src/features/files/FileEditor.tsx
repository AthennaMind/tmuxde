import { useUiStore } from "@/features/workspace/uiStore";
import { holdDirectoryWatch } from "./directoryWatch";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { X, Save, WrapText, Terminal, AlertTriangle, Lock } from "lucide-react";
import type { ServerMessage } from "@/protocol";
import { DownloadButton } from "./TransferControls";
import {
  Badge,
  Button,
  ConfirmDialog,
  IconButton,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
} from "@/shared/ui/kit";
import { useAlertStore } from "@/shared/alertStore";
import { MonacoEditor } from "./MonacoEditor";
import { FileLoading } from "./FileLoading";
import { getMonacoLanguage, getLanguageLabel } from "./fileUtils";
import { useFileStore } from "./fileStore";
import { useSessionStore } from "@/features/session/sessionStore";
import { getRelayClient } from "@/features/connection/useWebsocket";
import type { RelayClient } from "@/features/connection/wsClient";
import { machineId } from "@/features/connection/machineContext";
import { sendCommand } from "@/features/terminal/sendCommand";
import { needsSaveSocket, onSaveSocket } from "./saveSocket";
import { useConnectionStore } from "@/features/connection/connectionStore";

/** How long after a save the editor ignores changes to its own file. */
const SAVE_ECHO_MS = 1_500;

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function parentFolder(path: string): string {
  return path.slice(0, path.lastIndexOf("/")) || "/";
}

export function FileEditor() {
  const editorFile = useFileStore((s) => s.editorFile);
  if (!editorFile) return null;
  // One editor per file. Another file starts with fresh content, load state
  // and save bookkeeping instead of resetting them by hand.
  return <OpenFileEditor key={editorFile} path={editorFile} />;
}

function OpenFileEditor({ path }: { path: string }) {
  const zenMode = useUiStore((s) => s.zenMode);
  const editorTruncated = useFileStore((s) => s.editorTruncated);
  const isSaving = useFileStore((s) => s.isSaving);
  const closeEditor = useFileStore((s) => s.closeEditor);
  const setIsSaving = useFileStore((s) => s.setIsSaving);
  const { activeSessionId } = useSessionStore();
  const connectionStatus = useConnectionStore((s) => s.status);

  const [savedContent, setSavedContent] = useState<string | null>(null);
  const [currentContent, setCurrentContent] = useState<string | null>(null);
  const [isReadOnly, setIsReadOnly] = useState(false);
  const [fileStat, setFileStat] = useState<{
    size: number;
    permissions: string;
    modified: string;
    isWritable: boolean;
  } | null>(null);
  const [wordWrap, setWordWrap] = useState<"on" | "off">("on");
  const [showDiscardDialog, setShowDiscardDialog] = useState(false);
  const [externalChange, setExternalChange] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Counts loads from disk. Each one replaces the text in the editor. Typing
  // never comes back into it, so a load is the only way in.
  const [loads, setLoads] = useState(0);

  const loadTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isModified =
    savedContent !== null && currentContent !== null && savedContent !== currentContent;

  // The content of the save in flight, which becomes the saved content.
  const savingRef = useRef<string | null>(null);
  // Our own save also changes the file on disk. Its event is no news.
  const quietUntilRef = useRef(0);

  // What waits for the save in flight, such as opening the file in vim.
  const afterSaveRef = useRef<(() => void) | null>(null);

  // The answer to a save, from the terminal socket or from a save socket.
  // It touches refs and setters only, so a save socket may call it later.
  const onWriteResult = useCallback(
    (success: boolean, error?: string) => {
      setIsSaving(false);
      const written = savingRef.current;
      savingRef.current = null;
      const next = afterSaveRef.current;
      afterSaveRef.current = null;
      if (success) {
        if (written !== null) setSavedContent(written);
        quietUntilRef.current = Date.now() + SAVE_ECHO_MS;
        useAlertStore.getState().push("success", "File saved");
        next?.();
      } else {
        useAlertStore.getState().push("error", error ?? "Save failed");
      }
    },
    [setIsSaving],
  );

  // Relay messages about this file. The subscription below lives as long as
  // the file is open. As an effect event, each message still sees the edit
  // state of the latest render, not the one that subscribed.
  const onMessage = useEffectEvent((client: RelayClient, msg: ServerMessage) => {
    if (msg.type === "file:content" && msg.path === path) {
      if (loadTimeoutRef.current) {
        clearTimeout(loadTimeoutRef.current);
        loadTimeoutRef.current = null;
      }
      useFileStore.setState({ editorTruncated: !!msg.truncated });
      setSavedContent(msg.content);
      setCurrentContent(msg.content);
      setLoads((n) => n + 1);
      if (msg.truncated) {
        setIsReadOnly(true);
      }
    }
    if (msg.type === "file:stat" && msg.stat.path === path) {
      setFileStat({
        size: msg.stat.size,
        permissions: msg.stat.permissions,
        modified: msg.stat.modified,
        isWritable: msg.stat.isWritable,
      });
      if (!msg.stat.isWritable) {
        setIsReadOnly(true);
      }
    }
    if (msg.type === "file:write:result" && msg.path === path) {
      onWriteResult(msg.success, msg.error);
    }
    // The watch is on the folder, and the server names files by their
    // real path. The name picks out this file. An editor that saves
    // through a temp file and a rename shows up as add.
    if (
      msg.type === "file:changed" &&
      baseName(msg.path) === baseName(path) &&
      (msg.event === "change" || msg.event === "add") &&
      savingRef.current === null &&
      Date.now() > quietUntilRef.current
    ) {
      if (isModified) {
        // Keep the edits. The banner offers a reload.
        setExternalChange(true);
      } else {
        client.send({ type: "file:read", path });
      }
    }
  });

  // Load the file and follow its messages while it is open.
  useEffect(() => {
    const client = getRelayClient();
    if (!client) return;

    // Timeout if file:content never arrives
    loadTimeoutRef.current = setTimeout(() => {
      setLoadError("Timed out waiting for file content");
    }, 10_000);

    client.send({ type: "file:read", path });
    client.send({ type: "file:stat", path });

    const unsub = client.onMessage((msg) => onMessage(client, msg));

    return () => {
      unsub();
      if (loadTimeoutRef.current) {
        clearTimeout(loadTimeoutRef.current);
        loadTimeoutRef.current = null;
      }
    };
  }, [path]);

  // Establish (and re-establish) the server-side file watch whenever the
  // connection (re)establishes. The relay forgets watches across reconnects,
  // so a watch sent only on mount silently dies after a reconnect and
  // external-change detection stops. Keying this on connection status makes it
  // re-run and re-issue file:watch on every successful (re)connect without
  // resetting the editor's content/edit state.
  useEffect(() => {
    if (connectionStatus !== "connected") return;
    const client = getRelayClient();
    if (!client) return;
    // The server watches folders only. Watch the one that holds the file.
    const folder = parentFolder(path);
    const watch = holdDirectoryWatch(client, folder, () => {});
    return watch.release;
  }, [path, connectionStatus]);

  // The editor's Ctrl+S calls the handler of the latest render, so the text
  // saved is the text on screen.
  const handleSave = useCallback(() => {
    if (currentContent === null || isReadOnly) return;
    const client = getRelayClient();
    if (!client) return;
    setIsSaving(true);
    savingRef.current = currentContent;
    if (!needsSaveSocket(currentContent)) {
      client.send({ type: "file:write", path, content: currentContent });
      return;
    }
    // A big save on the terminal socket would hold up typing behind it.
    const content = currentContent;
    onSaveSocket(
      (own) =>
        new Promise<{ success: boolean; error?: string }>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("Save timed out")), 30_000);
          const done = (result: { success: boolean; error?: string }) => {
            clearTimeout(timer);
            resolve(result);
          };
          own.onMessage((msg) => {
            if (msg.type === "file:write:result" && msg.path === path) done(msg);
            else if (msg.type === "error") done({ success: false, error: msg.message });
          });
          own.onStatusChange((status) => {
            if (status !== "connected") done({ success: false, error: "Connection lost" });
          });
          own.send({ type: "file:write", path, content });
        }),
    ).then(
      (result) => onWriteResult(result.success, result.error),
      (error: unknown) =>
        onWriteResult(false, error instanceof Error ? error.message : "Save failed"),
    );
  }, [currentContent, isReadOnly, path, setIsSaving, onWriteResult]);

  // Keep unsaved edits visible during navigation or a machine change.
  useEffect(() => {
    if (!isModified) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    const beforeSwitch = (event: Event) => {
      if (!window.confirm("Discard unsaved changes and open another machine?")) {
        event.preventDefault();
      }
    };
    window.addEventListener("beforeunload", warn);
    window.addEventListener("tmuxde:before-workspace-change", beforeSwitch);
    return () => {
      window.removeEventListener("beforeunload", warn);
      window.removeEventListener("tmuxde:before-workspace-change", beforeSwitch);
    };
  }, [isModified]);

  const handleClose = useCallback(() => {
    if (isModified) {
      setShowDiscardDialog(true);
    } else {
      closeEditor();
    }
  }, [isModified, closeEditor]);

  const handleReload = useCallback(() => {
    const client = getRelayClient();
    if (!client) return;
    client.send({ type: "file:read", path });
    setExternalChange(false);
  }, [path]);

  const handleOpenInNewSession = useCallback(() => {
    const client = getRelayClient();
    if (!client) return;
    const dir = path.substring(0, path.lastIndexOf("/"));
    const fileName = path.split("/").pop() ?? "edit";
    client.send({
      type: "session:create",
      name: `edit-${fileName}`,
      cwd: dir,
    });
    closeEditor();
  }, [path, closeEditor]);

  const handleSendToTerminal = useCallback(() => {
    if (!activeSessionId) return;
    const open = () => {
      if (!sendCommand(`vim ${path}`, { record: false })) return;
      closeEditor();
    };
    // A save in flight must land first, or vim opens the old text.
    if (savingRef.current !== null) afterSaveRef.current = open;
    else open();
  }, [path, activeSessionId, closeEditor]);

  // Keep the draft and file watch while the terminal has the screen.
  if (zenMode) return null;

  const fileName = path.split("/").pop() ?? "";
  const language = getMonacoLanguage(path);
  const languageLabel = getLanguageLabel(path);

  return (
    <>
      {/* `fixed` escapes AppShell's frame, so this panel carries its own insets. */}
      <div
        // Ctrl with -, = and 0 size the code here. See fontZoom.ts.
        data-zoom-surface="code"
        className="fixed inset-0 z-[var(--z-panel)] flex flex-col bg-surface-base pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]"
      >
        {/* Toolbar */}
        <div className="flex items-center gap-2 border-b px-3 py-2">
          <span className="flex-1 truncate text-sm font-medium">
            {fileName}
            {isModified && (
              <span className="ml-1 text-signal-blocked" title="Unsaved changes">
                ●
              </span>
            )}
          </span>
          <Badge size="sm">{languageLabel}</Badge>
          <DownloadButton path={path} />
          {(isReadOnly || editorTruncated) && (
            <Badge variant="outline" size="sm">
              <Lock className="h-2.5 w-2.5" aria-hidden />
              {editorTruncated ? "Truncated" : "Read-only"}
            </Badge>
          )}
          <IconButton
            size="sm"
            icon={WrapText}
            label="Toggle word wrap"
            title="Toggle word wrap"
            pressed={wordWrap === "on"}
            onClick={() => setWordWrap((w) => (w === "on" ? "off" : "on"))}
          />
          <Menu>
            <MenuTrigger
              render={<IconButton size="sm" icon={Terminal} label="Terminal actions" />}
            />
            <MenuContent align="end">
              <MenuItem onSelect={handleOpenInNewSession}>Open in new session</MenuItem>
              <MenuItem onSelect={handleSendToTerminal} disabled={!activeSessionId}>
                Send to current session (vim)
              </MenuItem>
            </MenuContent>
          </Menu>
          {!isReadOnly && (
            <Button
              variant="primary"
              size="xs"
              icon={Save}
              onClick={handleSave}
              disabled={!isModified || isSaving}
            >
              {isSaving ? "Saving..." : "Save"}
            </Button>
          )}
          <IconButton size="sm" icon={X} label="Close editor" onClick={handleClose} />
        </div>

        {/* External change banner */}
        {externalChange && (
          <div className="flex items-center gap-2 border-b bg-signal-blocked/10 px-3 py-1.5 text-xs">
            <AlertTriangle className="h-3.5 w-3.5 text-signal-blocked" />
            <span>File changed on disk.</span>
            <Button size="xs" onClick={handleReload}>
              Reload
            </Button>
          </div>
        )}

        {/* Monaco Editor */}
        <div className="flex-1 overflow-hidden">
          {currentContent !== null ? (
            <MonacoEditor
              file={{ path, machine: machineId(), truncated: editorTruncated }}
              content={currentContent}
              revision={loads}
              language={language}
              readOnly={isReadOnly}
              onChange={setCurrentContent}
              onSave={handleSave}
              wordWrap={wordWrap}
            />
          ) : loadError ? (
            <div className="flex h-full flex-col items-center justify-center gap-2">
              <span className="text-sm text-signal-failed">{loadError}</span>
              <Button
                size="sm"
                onClick={() => {
                  setLoadError(null);
                  const client = getRelayClient();
                  if (client) {
                    loadTimeoutRef.current = setTimeout(() => {
                      setLoadError("Timed out waiting for file content");
                    }, 10_000);
                    client.send({ type: "file:read", path });
                  }
                }}
              >
                Retry
              </Button>
            </div>
          ) : (
            <FileLoading />
          )}
        </div>

        {/* Status bar */}
        {fileStat && (
          <div className="flex items-center gap-3 border-t px-3 py-1 text-ui-2xs text-text-muted">
            <span>{fileStat.size} bytes</span>
            <span>{fileStat.permissions}</span>
            <span>{new Date(fileStat.modified).toLocaleString()}</span>
          </div>
        )}
      </div>

      {/* Discard confirmation */}
      <ConfirmDialog
        open={showDiscardDialog}
        onOpenChange={setShowDiscardDialog}
        title="Unsaved changes"
        description={`You have unsaved changes to ${fileName}. Are you sure you want to close?`}
        confirmLabel="Discard"
        tone="danger"
        onConfirm={() => {
          setShowDiscardDialog(false);
          closeEditor();
        }}
      />
    </>
  );
}
