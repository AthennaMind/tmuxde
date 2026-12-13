import { useEffect, useId, useRef, useState, type RefObject } from "react";
import {
  ArrowLeft,
  Clipboard,
  ClipboardCopy,
  ClipboardPaste,
  HelpCircle,
  Images,
  Keyboard,
  LayoutGrid,
  PenLine,
  Search,
  Terminal,
} from "lucide-react";
import {
  Button,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Sheet,
  Stepper,
  TabList,
  TabPanel,
  Tabs,
  cx,
  type IconType,
} from "@/shared/ui/kit";
import { useConnectionStore } from "@/features/connection/connectionStore";
import { useSessionStore } from "@/features/session/sessionStore";
import { useMachineStore } from "@/features/connection/machineStore";
import { usePaneStore } from "@/features/panes/paneStore";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/workspace/uiStore";
import { openPalette } from "@/features/palette/paletteStore";
import { useAlertStore } from "@/shared/alertStore";
import { useTerminalInput } from "@/features/terminal/terminalInput";
import { sendKeySequence } from "@/features/terminal/sendKey";
import { getRelayClient } from "@/features/connection/useWebsocket";
import { getTerminalHandle } from "@/features/terminal/terminalHandle";
import { PhotoUpload } from "@/features/photos/PhotoUpload";
import { RecentPhotoList } from "@/features/photos/RecentPhotoList";
import { TerminalKeys } from "./TerminalKeys";

interface TerminalControlsProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  triggerRef: RefObject<HTMLButtonElement | null>;
  navigation: boolean;
  onNavigation: () => void;
  onSearchOpen?: () => void;
  onCopy?: () => void;
  onHelp: () => void;
}

/** Shape of every tile. Fill, spacing and size come from the tile kind. */
// Process control tiles hold a label over its key, so they stay two line
// tiles rather than kit buttons. Same edge, radius and face as a button.
const tileBase =
  "flex min-h-14 min-w-0 flex-col items-center justify-center gap-1 rounded-control border px-1 " +
  "py-2 font-chrome text-ui-sm font-medium active:bg-surface-hover disabled:opacity-40 " +
  "focus-visible:outline-focus focus-visible:-outline-offset-2 focus-visible:outline-focus-ring";

export function TerminalControls({
  open,
  onOpenChange,
  triggerRef,
  navigation,
  onNavigation,
  onSearchOpen,
  onCopy,
  onHelp,
}: TerminalControlsProps) {
  const connected = useConnectionStore((s) => s.status === "connected");
  const session = useSessionStore((s) => s.activeSessionId);
  const machine = useMachineStore(
    (s) => s.machines.find((m) => m.id === (s.activeMachine ?? "local"))?.name,
  );
  const paneIndex = usePaneStore((s) => s.panes.find((p) => p.id === s.activePaneId)?.index);
  const capabilities = useConnectionStore((s) => s.capabilities);
  const fontSize = useTerminalStore((s) => s.fontSize);
  const [tab, setTab] = useState("keys");
  const [photos, setPhotos] = useState(false);
  const nextAction = useRef<(() => void) | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const textSizeId = useId();
  const disabled = !connected || !session;

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [tab, photos]);

  // Open another tool only after this dialog releases focus and background.
  const handoff = (action: () => void) => {
    useTerminalInput.getState().reset();
    nextAction.current = action;
    onOpenChange(false);
  };

  const paste = async () => {
    const client = getRelayClient();
    const pane = usePaneStore.getState().activePaneId;
    const terminal = getTerminalHandle();
    try {
      const text = await navigator.clipboard.readText();
      if (
        !terminal ||
        client !== getRelayClient() ||
        client?.status !== "connected" ||
        pane !== usePaneStore.getState().activePaneId ||
        session !== useSessionStore.getState().activeSessionId ||
        terminal !== getTerminalHandle()
      ) {
        useAlertStore
          .getState()
          .push("error", "Terminal changed. Open controls on intended pane and paste again.");
        return;
      }
      useTerminalInput.getState().reset();
      if (text) terminal.paste(text);
      else
        useAlertStore.getState().push("info", "Clipboard is empty. Copy text, then paste again.");
    } catch {
      useAlertStore
        .getState()
        .push("error", "Clipboard unavailable. Use Paste from device keyboard.");
    }
  };

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      style={{ height: "min(34rem, calc(var(--vv-height, 100dvh) - 1rem))" }}
      finalFocus={() => {
        const action = nextAction.current;
        nextAction.current = null;
        triggerRef.current?.focus({ preventScroll: true });
        if (action) requestAnimationFrame(action);
        return false;
      }}
    >
      <DialogHeader>
        <DialogTitle>Terminal controls</DialogTitle>
        <DialogDescription>
          {session
            ? [
                machine,
                session,
                paneIndex !== undefined ? `Pane ${paneIndex}` : null,
                !connected ? "Disconnected" : null,
              ]
                .filter(Boolean)
                .join(" · ")
            : "Select a session to send input."}
        </DialogDescription>
      </DialogHeader>
      <Tabs
        value={tab}
        onValueChange={(value) => {
          setTab(value);
          setPhotos(false);
        }}
        className="flex min-h-0 flex-1 flex-col gap-3"
      >
        <TabList
          aria-label="Control groups"
          className="shrink-0"
          items={[
            { value: "keys", label: "Keys" },
            { value: "actions", label: "Actions" },
            { value: "view", label: "View" },
          ]}
        />
        <div
          ref={bodyRef}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-1"
          data-controls-body
        >
          <TabPanel value="keys">
            <TerminalKeys />
          </TabPanel>
          <TabPanel value="actions" className="space-y-4">
            {photos ? (
              <>
                <Button
                  variant="ghost"
                  size="lg"
                  icon={ArrowLeft}
                  justify="start"
                  fullWidth
                  onClick={() => setPhotos(false)}
                >
                  Back to actions
                </Button>
                <RecentPhotoList onReused={() => onOpenChange(false)} />
              </>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-2">
                  <Action
                    icon={PenLine}
                    label="Draft command"
                    disabled={disabled}
                    onClick={() => handoff(() => useUiStore.getState().openComposer())}
                  />
                  <PhotoUpload look="tile" />
                  <Action
                    icon={Images}
                    label="Recent photos"
                    disabled={!connected || capabilities?.files === "none"}
                    onClick={() => setPhotos(true)}
                  />
                  <Action
                    icon={ClipboardPaste}
                    label="Paste"
                    disabled={disabled}
                    onClick={() => void paste()}
                  />
                  {onCopy && (
                    <Action
                      icon={Clipboard}
                      label="Copy selection"
                      disabled={disabled}
                      onClick={() => handoff(onCopy)}
                    />
                  )}
                  <Action
                    icon={ClipboardCopy}
                    label="Select text"
                    disabled={disabled}
                    onClick={() => handoff(() => useUiStore.getState().setCopyModeOpen(true))}
                  />
                </div>
                <section className="space-y-2">
                  <h3 className="font-chrome text-ui-xs font-medium text-text-muted">
                    Process controls
                  </h3>
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      ["Interrupt", "Ctrl+C", "\x03"],
                      ["End input", "Ctrl+D", "\x04"],
                      ["Suspend", "Ctrl+Z", "\x1a"],
                    ].map(([label, shortcut, sequence]) => (
                      <button
                        key={shortcut}
                        type="button"
                        disabled={disabled}
                        className={cx(
                          tileBase,
                          shortcut === "Ctrl+C"
                            ? "border-signal-failed-surface bg-signal-failed-surface text-signal-failed"
                            : "border-line-strong bg-surface-raised text-text",
                        )}
                        onClick={() => {
                          useTerminalInput.getState().reset();
                          sendKeySequence(sequence!);
                        }}
                      >
                        <span>{label}</span>
                        <span className="font-mono text-ui-xs">{shortcut}</span>
                      </button>
                    ))}
                  </div>
                </section>
              </>
            )}
          </TabPanel>
          <TabPanel value="view" className="space-y-4">
            <div className="grid grid-cols-2 gap-2">
              <Action
                icon={Keyboard}
                label={navigation ? "Typing controls" : "Navigation controls"}
                onClick={() => handoff(onNavigation)}
              />
              <Action
                icon={LayoutGrid}
                label="Panes and windows"
                disabled={disabled}
                onClick={() => handoff(() => useUiStore.getState().setFabOpen(true))}
              />
              {onSearchOpen && (
                <Action
                  icon={Search}
                  label="Find in terminal"
                  disabled={disabled}
                  onClick={() => handoff(onSearchOpen)}
                />
              )}
              <Action
                icon={Terminal}
                label="Command palette"
                onClick={() => handoff(() => openPalette("commands"))}
              />
            </div>
            <section className="flex items-center justify-between gap-3 rounded-panel border border-line px-3 py-2">
              <h3 id={textSizeId} className="font-chrome text-ui-md font-medium">
                Text size
              </h3>
              <Stepper
                aria-labelledby={textSizeId}
                value={fontSize}
                display={`${fontSize}px`}
                min={8}
                max={24}
                noun="text size"
                onChange={(size) => useTerminalStore.getState().setFontSize(size)}
              />
            </section>
            <Action
              icon={HelpCircle}
              label="Gestures and shortcuts"
              onClick={() => handoff(onHelp)}
            />
          </TabPanel>
        </div>
      </Tabs>
    </Sheet>
  );
}

/** One action tile: the kit's secondary button at the touch height. */
function Action({
  icon,
  label,
  disabled,
  onClick,
}: {
  icon: IconType;
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      variant="secondary"
      size="md"
      icon={icon}
      justify="start"
      fullWidth
      wrap
      disabled={disabled}
      onClick={onClick}
    >
      {label}
    </Button>
  );
}
