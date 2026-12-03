import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ChevronRight, FileSearch, Loader2, TextSearch, X } from "lucide-react";
import {
  CommandInput,
  CommandList,
  CommandRoot,
  ConfirmDialog,
  DialogClose,
  DialogPopupRaw,
  DialogRootRaw,
  IconButton,
  Kbd,
  cx,
} from "@/shared/ui/kit";
import { getTerminalHandle } from "@/features/terminal/terminalHandle";
import { isMobileViewport } from "@/shared/mobileQuery";
import type { PaletteMode } from "./paletteKey";
import type { CommandId } from "@/features/keybindings/commandIds";
import { useKeybindingsStore } from "@/features/keybindings/keybindingsStore";
import { shortcutLabel } from "@/features/keybindings/shortcutLabel";
import { sendCommand } from "@/features/terminal/sendCommand";
import { closePalette, usePaletteStore, type PalettePrompt } from "./paletteStore";
import { isReadOnly, useConnectionStore } from "@/features/connection/connectionStore";
import { useSessionStore } from "@/features/session/sessionStore";
import { searchTerminals, useTerminalSearchStore } from "./terminalSearchStore";
import { CONTROL_CLASS, PaletteFooter } from "./PalettePrimitives";
import { PaletteContext } from "./paletteContext";
import { CommandsMode } from "./CommandsMode";
import { CodeMode } from "./CodeMode";
import { FilesMode } from "./FilesMode";
import { TerminalsMode } from "./TerminalsMode";

const MODES: {
  id: PaletteMode;
  label: string;
  icon: typeof ChevronRight;
  /** Binding whose chord the mode chip shows. */
  command: CommandId;
  title: string;
  placeholder: string;
}[] = [
  {
    id: "commands",
    label: "Commands",
    icon: ChevronRight,
    command: "palette.commands",
    title: "Command palette",
    placeholder: "Type a command or search…",
  },
  {
    id: "files",
    label: "Files",
    icon: FileSearch,
    command: "palette.files",
    title: "Find files",
    placeholder: "Find a file…",
  },
  {
    id: "code",
    label: "Code",
    icon: TextSearch,
    command: "palette.code",
    title: "Search repository content",
    placeholder: "Find text in repository…",
  },
  {
    id: "terminals",
    label: "Terminals",
    icon: TextSearch,
    command: "palette.terminals",
    title: "Search terminals",
    placeholder: "Search terminal history…",
  },
];

/**
 * One dialog for commands, files, repository content and terminal history.
 *
 * Content mounts on open and unmounts on close, so every opening starts from
 * a clean query and the exit is instant. A confirmation for a destructive
 * command shows after the palette has gone.
 */
export function Palette() {
  const open = usePaletteStore((s) => s.open);
  return (
    <>
      <DialogRootRaw
        open={open}
        onOpenChange={(next, details) => {
          // Escape leaves a prompt first and closes on the second press.
          if (!next && details.reason === "escape-key" && usePaletteStore.getState().prompt) {
            details.cancel();
            usePaletteStore.setState({ prompt: null });
            return;
          }
          if (!next) closePalette();
        }}
      >
        {open && <PaletteDialog />}
      </DialogRootRaw>
      <PaletteConfirm />
    </>
  );
}

/** Focus the query. A restored search or a current name is selected, so typing replaces it. */
function focusQuery(
  element: HTMLInputElement | null,
  mode: PaletteMode,
  prompt: PalettePrompt | null,
) {
  if (!element) return;
  element.focus();
  if (prompt?.initial || (mode === "terminals" && element.value)) element.select();
}

function PaletteDialog() {
  const mode = usePaletteStore((s) => s.mode);
  const prompt = usePaletteStore((s) => s.prompt);
  const [query, setQuery] = useState(() =>
    mode === "terminals" ? useTerminalSearchStore.getState().query : "",
  );
  const [caseSensitive, setCaseSensitive] = useState(
    () => useTerminalSearchStore.getState().caseSensitive,
  );
  const [promptValue, setPromptValue] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  // Read at mount, before any focus moves into the dialog.
  const [opener] = useState(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  const after = useRef<"terminal" | "editor" | null>(null);
  const keymap = useKeybindingsStore((s) => s.keymap);
  const [seenMode, setSeenMode] = useState(mode);
  const [seenPrompt, setSeenPrompt] = useState(prompt);

  // Reset during render, not in an effect. A key pressed right after the
  // shortcut would otherwise read the old text and put it back.
  if (seenMode !== mode) {
    setSeenMode(mode);
    setQuery(mode === "terminals" ? useTerminalSearchStore.getState().query : "");
  }
  if (seenPrompt !== prompt) {
    setSeenPrompt(prompt);
    setPromptValue(prompt?.initial ?? "");
    // Back from a prompt, the text that found the command has done its job.
    if (!prompt) setQuery("");
  }

  const focusInput = () => focusQuery(input.current, mode, prompt);
  // The dialog focuses the query on open. Later mode and prompt changes refocus here.
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    focusQuery(input.current, mode, prompt);
  }, [mode, prompt]);

  const current = MODES.find((entry) => entry.id === mode) ?? MODES[0]!;
  const Icon = current.icon;
  const setMode = (next: PaletteMode) => usePaletteStore.setState({ mode: next, prompt: null });
  const finish = (focus?: "terminal" | "editor") => {
    after.current = focus ?? null;
    closePalette();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (prompt) {
      if (event.key === "Enter") {
        event.preventDefault();
        const text = promptValue.trim();
        if (!text) return;
        prompt.submit(text);
        finish("terminal");
      } else if (event.key === "Backspace" && !promptValue) {
        event.preventDefault();
        usePaletteStore.setState({ prompt: null });
      }
      return;
    }
    if (event.key !== "Enter") return;
    if (mode === "terminals" && !event.ctrlKey && !event.metaKey) {
      const search = useTerminalSearchStore.getState();
      const stale =
        !search.requestId || search.query !== query || search.caseSensitive !== caseSensitive;
      if (stale && query.trim()) {
        event.preventDefault();
        searchTerminals(query, caseSensitive);
      }
      return;
    }
    if (mode === "commands" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      if (!canType() || !sendCommand(query)) return;
      finish("terminal");
    }
  };

  return (
    <PaletteContext.Provider value={{ query, finish, setMode, setBusy }}>
      <DialogPopupRaw
        data-palette=""
        aria-label={current.title}
        initialFocus={() => {
          focusInput();
          return false;
        }}
        finalFocus={() => {
          if (after.current === "terminal") {
            if (!isMobileViewport()) getTerminalHandle()?.focus();
          } else if (after.current !== "editor" && opener?.isConnected) {
            opener.focus();
          }
          return false;
        }}
        className={cx(
          "fixed inset-x-3 z-(--z-modal) flex flex-col overflow-hidden rounded-[1.375rem] border border-line bg-surface-panel font-sans text-text shadow-float outline-none",
          "top-[var(--palette-top)] h-[calc(var(--vv-height,100dvh)_-_var(--palette-top)_-_0.75rem)] [--palette-top:calc(var(--vv-offset-top,0px)_+_max(0.75rem,env(safe-area-inset-top)))]",
          "sm:inset-x-auto sm:left-1/2 sm:top-1/2 sm:h-[min(32rem,calc(100dvh_-_4rem))] sm:w-[40rem] sm:max-w-[calc(100vw-3rem)] sm:-translate-x-1/2 sm:-translate-y-1/2",
          "transition-[opacity,scale] duration-150 ease-out data-starting-style:scale-95 data-starting-style:opacity-0 motion-reduce:transition-none",
        )}
      >
        <CommandRoot loop onKeyDown={onKeyDown} className="flex min-h-0 flex-1 flex-col">
          <div className="shrink-0 border-b border-foreground/10">
            <div className="flex h-14 items-center gap-3 pe-2 ps-4">
              {prompt ? (
                <span className="shrink-0 rounded-md bg-accent px-2 py-1 text-xs font-medium text-accent-foreground">
                  {prompt.label}
                </span>
              ) : busy ? (
                <Loader2
                  className="size-5 shrink-0 animate-spin text-primary motion-reduce:animate-none"
                  aria-hidden
                />
              ) : (
                <Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden />
              )}
              <CommandInput
                ref={input}
                aria-label={current.title}
                value={prompt ? promptValue : query}
                onValueChange={prompt ? setPromptValue : setQuery}
                placeholder={prompt?.placeholder ?? current.placeholder}
                maxLength={256}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                enterKeyHint={mode === "terminals" ? "search" : "go"}
              />
              {(mode === "terminals" || mode === "code") && !prompt && (
                <button
                  type="button"
                  aria-pressed={caseSensitive}
                  aria-label="Match case"
                  title="Match case"
                  onClick={() => {
                    setCaseSensitive((value) => !value);
                    input.current?.focus();
                  }}
                  className={cx(
                    "flex size-10 shrink-0 items-center justify-center rounded-xl font-mono text-sm",
                    CONTROL_CLASS,
                    caseSensitive
                      ? "bg-accent text-accent-foreground"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground",
                  )}
                >
                  Aa
                </button>
              )}
              <span className="hidden sm:flex">
                <Kbd>esc</Kbd>
              </span>
              <DialogClose
                render={<IconButton size="lg" icon={X} label="Close" className="sm:hidden" />}
              />
            </div>
            {!prompt && (
              <div
                role="group"
                aria-label="Search in"
                className="flex flex-wrap items-center gap-1 px-3 pb-2.5"
              >
                {MODES.map((entry) => {
                  const active = entry.id === mode;
                  const keys = shortcutLabel(entry.command, keymap);
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      aria-pressed={active}
                      title={keys}
                      onClick={() => setMode(entry.id)}
                      className={cx(
                        "flex min-h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium",
                        CONTROL_CLASS,
                        active
                          ? "bg-accent text-accent-foreground"
                          : "text-muted-foreground hover:bg-accent hover:text-foreground",
                      )}
                    >
                      <entry.icon className="size-3.5" aria-hidden />
                      {entry.label}
                      {keys && (
                        <span aria-hidden className="hidden md:flex">
                          <Kbd>{keys}</Kbd>
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          {prompt ? (
            <>
              <CommandList aria-label={prompt.label}>
                <p className="px-2 py-4 text-sm text-muted-foreground">{prompt.hint}</p>
              </CommandList>
              <PaletteFooter
                right={[
                  ["↵", prompt.label.toLowerCase()],
                  ["esc", "back"],
                ]}
              />
            </>
          ) : mode === "commands" ? (
            <CommandsMode />
          ) : mode === "code" ? (
            <CodeMode caseSensitive={caseSensitive} />
          ) : mode === "files" ? (
            <FilesMode />
          ) : (
            <TerminalsMode caseSensitive={caseSensitive} />
          )}
        </CommandRoot>
      </DialogPopupRaw>
    </PaletteContext.Provider>
  );
}

function canType(): boolean {
  const connection = useConnectionStore.getState();
  return (
    connection.status === "connected" &&
    !isReadOnly(connection.capabilities) &&
    !!useSessionStore.getState().activeSessionId
  );
}

function PaletteConfirm() {
  const confirm = usePaletteStore((s) => s.confirm);
  const clear = () => usePaletteStore.setState({ confirm: null });
  return (
    <ConfirmDialog
      open={confirm !== null}
      onOpenChange={(open) => {
        if (!open) clear();
      }}
      title={confirm?.title}
      description={confirm?.description}
      confirmLabel={confirm?.label}
      tone="danger"
      onConfirm={() => {
        confirm?.run();
        clear();
      }}
    />
  );
}
