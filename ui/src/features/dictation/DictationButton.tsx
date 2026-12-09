import { Loader2, Mic, Square } from "lucide-react";
import { cx } from "@/shared/ui/kit";
import { triggerHaptic } from "@/shared/haptics";
import { useConnectionStore } from "@/features/connection/connectionStore";
import { useDictationStore } from "./dictationStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { toggleDictation } from "./dictation";
import { useDictationAvailable } from "./useDictationAvailable";
import { useKeybindingsStore } from "@/features/keybindings/keybindingsStore";
import { shortcutTitle } from "@/features/keybindings/shortcutLabel";

/**
 * Start and stop dictation.
 *
 * Never takes focus. Where the words go is decided by what has focus when
 * dictation starts, so a tap on this button must leave the command bar or
 * terminal focused. On the phone it also keeps the keyboard up.
 */
export function DictationButton({ variant }: { variant: "toolbar" | "rail" }) {
  const available = useDictationAvailable();
  const connected = useConnectionStore((s) => s.status === "connected");
  const status = useDictationStore((s) => s.status);
  const hapticEnabled = useSettingsStore((s) => s.hapticEnabled);
  const keymap = useKeybindingsStore((s) => s.keymap);
  if (!available) return null;

  const recording = status === "starting" || status === "listening";
  const label =
    status === "stopping" ? "Transcribing" : recording ? "Stop dictation" : "Start dictation";
  const Icon = status === "stopping" ? Loader2 : recording ? Square : Mic;

  return (
    <button
      type="button"
      // The keyboard toolbar keeps focus for buttons that carry this.
      data-terminal-key={variant === "toolbar" || undefined}
      aria-label={label}
      aria-pressed={recording}
      title={shortcutTitle(label, "dictation.toggle", keymap)}
      disabled={!connected || status === "stopping"}
      onPointerDown={(event) => event.preventDefault()}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        if (hapticEnabled && variant === "toolbar") triggerHaptic();
        toggleDictation();
      }}
      className={cx(
        "flex shrink-0 items-center justify-center transition-colors disabled:opacity-40",
        // The rail takes the global 2px focus outline, like its neighbours.
        variant === "toolbar"
          ? "h-touch min-w-0 rounded-control border border-line px-1 focus-visible:outline-none focus-visible:ring-focus-thin focus-visible:ring-focus-ring"
          : "h-9 w-9 rounded-md",
        recording
          ? "bg-signal-failed text-text-inverse hover:bg-signal-failed/90 active:bg-signal-failed/90"
          : variant === "toolbar"
            ? "bg-surface-panel text-text active:bg-surface-hover"
            : "text-text-muted hover:bg-surface-hover/60 hover:text-text",
      )}
    >
      <Icon
        aria-hidden
        className={cx(
          variant === "toolbar" ? "h-4 w-4" : "h-[18px] w-[18px]",
          recording && "fill-current",
          status === "stopping" && "animate-spin motion-reduce:animate-none",
        )}
      />
    </button>
  );
}
