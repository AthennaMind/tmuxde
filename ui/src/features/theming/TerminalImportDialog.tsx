import { useId, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { FileUp } from "lucide-react";
import { THEME_TERMINAL_KEYS, type ThemeScheme, type ThemeTerminalKey } from "@/protocol";
import {
  Button,
  Callout,
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  IssueList,
  TextArea,
  controlFrame,
  controlSize,
  cx,
  type OverlayFocus,
} from "@/shared/ui/kit";
import { settingsFocus, settingsHint, settingsName } from "@/features/settings/SettingsRows";
import {
  paletteSummary,
  readTerminalColors,
  readTerminalColorsFile,
  type ImportedPalette,
} from "./terminalImport";

export interface TerminalImportOptions {
  /** The user asked to tint the app with the colors too. */
  tint: boolean;
}

export interface TerminalImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  /** Label of the button that takes the colors. */
  confirmLabel: string;
  /** Offers "Also tint the app" and passes the choice on. */
  offerTint?: boolean;
  /** Scheme of the theme the colors go into. A note shows when the colors look like the other one. */
  targetScheme?: ThemeScheme;
  /** A note over the actions, such as what the colors replace. */
  notice?: ReactNode;
  onImport: (palette: ImportedPalette, options: TerminalImportOptions) => void;
  finalFocus?: OverlayFocus;
}

/**
 * Terminal colors from another app: a picked file or pasted text. It shows
 * what it read, lets the user pick one scheme of a settings file, lists
 * what it left out, and hands the palette on. Nothing changes until the
 * confirm button.
 */
export function TerminalImportDialog({
  open,
  onOpenChange,
  finalFocus,
  ...form
}: TerminalImportDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(next) => onOpenChange(next)} finalFocus={finalFocus}>
      {/* Mounted while open only, so each opening starts empty. */}
      {open && <TerminalImportForm {...form} />}
    </Dialog>
  );
}

const ANSI_KEYS = THEME_TERMINAL_KEYS.filter(
  (key) => !/^(foreground|background|cursor|cursorAccent|selection)/.test(key),
);

function TerminalImportForm({
  title,
  description,
  confirmLabel,
  offerTint = false,
  targetScheme,
  notice,
  onImport,
}: Omit<TerminalImportDialogProps, "open" | "onOpenChange" | "finalFocus">) {
  const fileRef = useRef<HTMLInputElement>(null);
  // Counts file reads, so a slow read never lands over newer text.
  const reads = useRef(0);
  const pasteId = useId();
  const schemeId = useId();
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState<string | undefined>(undefined);
  const [fileError, setFileError] = useState<string | null>(null);
  const [pick, setPick] = useState(0);
  const [tint, setTint] = useState(false);

  const result = useMemo(
    () => (text.trim() === "" ? null : readTerminalColors(text, fileName)),
    [text, fileName],
  );
  const palettes = result?.ok ? result.palettes : [];
  const palette = palettes[Math.min(pick, palettes.length - 1)];
  const error = fileError ?? (result && !result.ok ? result.error : null);

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    // Cleared, so picking the same file again fires change again.
    event.target.value = "";
    if (!file) return;
    const read = ++reads.current;
    const outcome = await readTerminalColorsFile(file);
    if (read !== reads.current) return;
    setFileName(file.name);
    setPick(0);
    if ("error" in outcome) {
      setFileError(outcome.error);
      setText("");
    } else {
      setFileError(null);
      setText(outcome.text);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Button size="sm" icon={FileUp} onClick={() => fileRef.current?.click()}>
            Choose file
          </Button>
          <span className="min-w-0 flex-1 truncate text-ui-sm text-text-muted">
            {fileName ?? "Windows Terminal, iTerm2 or base16"}
          </span>
          <input
            ref={fileRef}
            type="file"
            className="hidden"
            onChange={(event) => void choose(event)}
          />
        </div>
        <Field
          id={pasteId}
          label="Or paste the text"
          hint="A Windows Terminal scheme or settings file, an .itermcolors file or a base16 YAML file."
        >
          {(ids) => (
            <TextArea
              id={ids.controlId}
              aria-describedby={ids.describedBy}
              rows={5}
              spellCheck={false}
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              className="w-full"
              value={text}
              onChange={(event) => {
                reads.current += 1;
                setText(event.target.value);
                setFileName(undefined);
                setFileError(null);
                setPick(0);
              }}
            />
          )}
        </Field>
        {error && (
          <p role="alert" className="text-ui-md leading-5 text-pretty text-signal-failed">
            {error}
          </p>
        )}
        {palette && result?.ok && (
          <div className="space-y-3">
            {palettes.length > 1 && (
              <Field
                id={schemeId}
                label="Color scheme"
                hint={`${palettes.length} schemes in this file. Pick one.`}
              >
                {(ids) => (
                  <select
                    id={ids.controlId}
                    aria-describedby={ids.describedBy}
                    className={cx(controlFrame, controlSize.md, "truncate")}
                    value={String(palettes.indexOf(palette))}
                    onChange={(event) => setPick(Number(event.target.value))}
                  >
                    {palettes.map((option, index) => (
                      <option key={index} value={index}>
                        {option.name}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            )}
            <PalettePreview palette={palette} />
            <p className={settingsHint}>{paletteSummary(palette)}</p>
            {targetScheme && palette.scheme !== targetScheme && (
              <Callout tone="info">
                These colors look {palette.scheme}. This theme is {targetScheme}, so check the
                preview before you save.
              </Callout>
            )}
            <IssueList aria-label="Left out" issues={[...result.issues, ...palette.warnings]} />
            {offerTint && (
              <label className="flex cursor-pointer items-start gap-3 pointer-coarse:min-h-touch pointer-coarse:items-center">
                <input
                  type="checkbox"
                  className={cx("mt-0.5 size-4 shrink-0 accent-brand", settingsFocus)}
                  checked={tint}
                  onChange={(event) => setTint(event.target.checked)}
                />
                {/* Phrasing content only inside a label, so spans, not p. */}
                <span className="block min-w-0 space-y-0.5">
                  <span className={settingsName}>Also tint the app</span>
                  <span className={cx("block", settingsHint)}>
                    The app takes its background, text and accent from these colors.
                  </span>
                </span>
              </label>
            )}
          </div>
        )}
        {notice}
      </div>
      <DialogFooter>
        <DialogClose render={<Button>Cancel</Button>} />
        <Button
          variant="primary"
          disabled={!palette}
          onClick={() => palette && onImport(palette, { tint: offerTint && tint })}
        >
          {confirmLabel}
        </Button>
      </DialogFooter>
    </>
  );
}

/**
 * A prompt in the palette's text color on its background, then its 16
 * colors. A color the file lacks shows as an empty dashed cell. Decorative.
 */
function PalettePreview({ palette }: { palette: ImportedPalette }) {
  const { terminal } = palette;
  const color = (key: ThemeTerminalKey) => (terminal[key] ? { color: terminal[key] } : undefined);
  return (
    <div
      aria-hidden
      className="space-y-2 overflow-hidden rounded-control border border-line p-3 font-mono text-ui-sm leading-5"
      style={{ backgroundColor: terminal.background, color: terminal.foreground }}
    >
      <p className="truncate">
        <span style={color("green")}>~/src</span> <span style={color("blue")}>git</span> status{" "}
        <span style={color("red")}>M</span> <span style={color("yellow")}>??</span>
      </p>
      <div className="grid grid-cols-8 gap-1">
        {ANSI_KEYS.map((key) => (
          <span
            key={key}
            className={cx(
              "h-3 rounded-sm",
              !terminal[key] && "border border-dashed border-current opacity-40",
            )}
            style={terminal[key] ? { backgroundColor: terminal[key] } : undefined}
          />
        ))}
      </div>
    </div>
  );
}
