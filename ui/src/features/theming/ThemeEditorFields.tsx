import { useId, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, RotateCcw } from "lucide-react";
import type { ThemeEntry } from "@/protocol";
import { Badge, Button, ColorField, TextInput, type ColorFieldProps } from "@/shared/ui/kit";
import type { DocumentIssue } from "@/features/settings/settingsSchema";
import { settingsHint } from "@/features/settings/SettingsRows";
import type { CompiledScheme } from "./compileTheme";

/** What every editor section gets from the editor. */
export interface EditorSectionProps {
  /** The draft as typed. Empty text means unset. */
  theme: ThemeEntry;
  /** Apply a change to the draft. It previews at once. */
  edit: (change: (theme: ThemeEntry) => ThemeEntry) => void;
  /** The draft, cleaned and named, as it previews. */
  shown: ThemeEntry;
  /** The draft compiled in its scheme. */
  compiled: CompiledScheme;
  /** The theme it extends, compiled. Unset values come from it. */
  parent: CompiledScheme;
  /** Saved user themes. */
  themes: readonly ThemeEntry[];
  issues: readonly DocumentIssue[];
}

export type DraftColorFieldProps = Omit<ColorFieldProps, "error" | "onBlur" | "size"> & {
  /** The draft's problem with this color. It shows once the field was left. */
  issue?: string;
};

/**
 * A ColorField for a draft value. A problem shows only after the field
 * loses focus, so typing a color does not flash an error at every key.
 * The field marks text that does not parse as invalid on its own.
 */
export function DraftColorField({ issue, ...field }: DraftColorFieldProps) {
  const [left, setLeft] = useState(false);
  return (
    <ColorField
      {...field}
      size="sm"
      error={left ? issue : undefined}
      onBlur={() => setLeft(true)}
    />
  );
}

/**
 * A group that opens and closes, such as one token group. Closed groups
 * render nothing inside, so a long editor stays light on a phone.
 */
export function EditorDisclosure({
  label,
  hint,
  badge,
  open,
  onOpenChange,
  children,
}: {
  label: string;
  hint?: ReactNode;
  /** A short note at the end of the header, such as how many values are set. */
  badge?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="px-2 py-1">
      <Button
        variant="ghost"
        size="md"
        justify="start"
        fullWidth
        icon={open ? ChevronDown : ChevronRight}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => onOpenChange(!open)}
      >
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {badge && <Badge size="sm">{badge}</Badge>}
      </Button>
      {open && (
        <div id={id} className="space-y-3 px-2 pt-1 pb-3">
          {hint && <p className={settingsHint}>{hint}</p>}
          {children}
        </div>
      )}
    </div>
  );
}

/**
 * A whole number. The text is kept while typing, so a lone minus sign or
 * an empty field does not snap back. Each text that is a number in range
 * applies at once.
 */
export function IntegerInput({
  label,
  value,
  min,
  max,
  onChange,
  className,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  /** Layout only. */
  className?: string;
}) {
  const [text, setText] = useState<string | null>(null);
  const read = (input: string) => {
    const number = Number(input);
    return input.trim() !== "" && Number.isInteger(number) && number >= min && number <= max
      ? number
      : null;
  };
  return (
    <TextInput
      label={label}
      size="sm"
      align="end"
      className={className}
      // A numeric keypad has no minus sign. Offsets can be negative.
      inputMode={min < 0 ? "text" : "numeric"}
      autoComplete="off"
      value={text ?? String(value)}
      error={text !== null && read(text) === null ? `${min} to ${max}` : undefined}
      onChange={(event) => {
        const next = event.target.value;
        setText(next);
        const number = read(next);
        if (number !== null) onChange(number);
      }}
      onBlur={() => setText(null)}
    />
  );
}

/** A ghost Reset button for a value the theme sets itself. */
export function ResetButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button size="sm" variant="ghost" icon={RotateCcw} aria-label={label} onClick={onClick}>
      Reset
    </Button>
  );
}
