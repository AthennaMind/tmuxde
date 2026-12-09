import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  CaseSensitive,
  ChevronRight,
  FileSearch,
  Palette as PaletteIcon,
  TextSearch,
  X,
} from "lucide-react";
import {
  Badge,
  Button,
  CommandInput,
  CommandList,
  CommandRoot,
  ConfirmDialog,
  DialogClose,
  DialogPopupRaw,
  DialogRootRaw,
  IconButton,
  Kbd,
  Spinner,
  cx,
} from "@/shared/ui/kit";
import { getTerminalHandle } from "@/features/terminal/terminalHandle";
import { isMobileViewport } from "@/shared/mobileQuery";
import type { PaletteMode } from "./paletteKey";
import type { CommandId } from "@/features/keybindings/commandIds";
import { useKeybindingsStore } from "@/features/keybindings/keybindingsStore";
import { shortcutLabel } from "@/features/keybindings/shortcutLabel";
import { sendCommand } from "@/features/terminal/sendCommand";
import {
  closePalette,
  usePaletteStore,
  type PalettePicker,
  type PalettePrompt,
} from "./paletteStore";
import { isReadOnly, useConnectionStore } from "@/features/connection/connectionStore";
import { useSessionStore } from "@/features/session/sessionStore";
import { searchTerminals, useTerminalSearchStore } from "./terminalSearchStore";
import { PaletteFooter } from "./PalettePrimitives";
import { PaletteContext } from "./paletteContext";
import { ColorThemePicker } from "./ColorThemePicker";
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

/** Pickers a command opens in place of the modes. */
const PICKERS: Record<PalettePicker, { title: string; placeholder: string }> = {
  colorTheme: { title: "Select color theme", placeholder: "Find a color theme…" },
};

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
  const picker = usePaletteStore((s) => s.picker);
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
  const [seenPicker, setSeenPicker] = useState(picker);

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
  if (seenPicker !== picker) {
    setSeenPicker(picker);
    setQuery(mode === "terminals" && !picker ? useTerminalSearchStore.getState().query : "");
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
  }, [mode, prompt, picker]);

  const modeEntry = MODES.find((entry) => entry.id === mode) ?? MODES[0]!;
  const current = picker ? { ...PICKERS[picker], icon: PaletteIcon } : modeEntry;
  const Icon = current.icon;
  const setMode = (next: PaletteMode) =>
    usePaletteStore.setState({ mode: next, prompt: null, picker: null });
  const finish = (focus?: "terminal" | "editor") => {
    after.current = focus ?? null;
    closePalette();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // The list runs the highlighted row.
    if (picker) return;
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
        look="panel"
        className={cx(
          "fixed inset-x-3 z-(--z-modal) flex flex-col overflow-hidden font-chrome outline-none",
          "top-[var(--palette-top)] h-[calc(var(--vv-height,100dvh)_-_var(--palette-top)_-_0.75rem)] [--palette-top:calc(var(--vv-offset-top,0px)_+_max(0.75rem,env(safe-area-inset-top)))]",
          "sm:inset-x-auto sm:left-1/2 sm:top-1/2 sm:h-[min(32rem,calc(100dvh_-_4rem))] sm:w-[40rem] sm:max-w-[calc(100vw-3rem)] sm:-translate-x-1/2 sm:-translate-y-1/2",
        )}
      >
        <CommandRoot loop onKeyDown={onKeyDown} className="flex min-h-0 flex-1 flex-col">
          <div className="shrink-0 border-b border-line">
            <div className="flex h-12 items-center gap-2.5 ps-3 pe-2">
              {prompt ? (
                <Badge>{prompt.label}</Badge>
              ) : busy ? (
                <Spinner className="text-brand" />
              ) : (
                <Icon className="size-4 shrink-0 text-text-muted" aria-hidden />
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
                enterKeyHint={mode === "terminals" && !picker ? "search" : "go"}
              />
              {(mode === "terminals" || mode === "code") && !prompt && !picker && (
                <IconButton
                  icon={CaseSensitive}
                  label="Match case"
                  title="Match case"
                  pressed={caseSensitive}
                  onClick={() => {
                    setCaseSensitive((value) => !value);
                    input.current?.focus();
                  }}
                />
              )}
              <span className="hidden sm:flex">
                <Kbd>esc</Kbd>
              </span>
              <DialogClose
                render={<IconButton size="lg" icon={X} label="Close" className="sm:hidden" />}
              />
            </div>
            {!prompt && !picker && (
              <div
                role="group"
                aria-label="Search in"
                className="flex flex-wrap items-center gap-1 px-2 pb-2"
              >
                {MODES.map((entry) => {
                  const active = entry.id === mode;
                  const keys = shortcutLabel(entry.command, keymap);
                  return (
                    <Button
                      key={entry.id}
                      variant="ghost"
                      size="sm"
                      icon={entry.icon}
                      aria-pressed={active}
                      title={keys}
                      onClick={() => setMode(entry.id)}
                    >
                      {entry.label}
                      {keys && (
                        <span aria-hidden className="hidden md:flex">
                          <Kbd>{keys}</Kbd>
                        </span>
                      )}
                    </Button>
                  );
                })}
              </div>
            )}
          </div>
          {prompt ? (
            <>
              <CommandList aria-label={prompt.label}>
                <p className="px-2 py-3 font-sans text-ui-md text-text-muted">{prompt.hint}</p>
              </CommandList>
              <PaletteFooter
                right={[
                  ["↵", prompt.label.toLowerCase()],
                  ["esc", "back"],
                ]}
              />
            </>
          ) : picker === "colorTheme" ? (
            <ColorThemePicker />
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
