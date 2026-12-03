import type { ReactNode } from "react";
import { Check } from "lucide-react";
import { CommandItem, EmptyState, Kbd, cx } from "@/shared/ui/kit";
import { splitHighlight, type Range } from "./paletteMatch";

export const CONTROL_CLASS =
  "transition-[background-color,color,scale] duration-150 ease-out active:scale-[0.96] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";

export interface PaletteItem {
  id: string;
  label: string;
  detail?: string;
  keywords?: string[];
  icon: ReactNode;
  shortcut?: string[];
  /** Label is a command or a name from the terminal. */
  mono?: boolean;
  /** The state the app is already in, marked with a check. */
  current?: boolean;
  destructive?: boolean;
  run: () => void;
}

export function Highlight({ text, ranges }: { text: string; ranges: readonly Range[] }) {
  if (!ranges.length) return <>{text}</>;
  return (
    <>
      {splitHighlight(text, ranges).map((part, index) =>
        part.hit ? (
          <mark key={index} className="bg-transparent font-semibold text-current">
            {part.text}
          </mark>
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
    </>
  );
}

export function PaletteRow({
  item,
  ranges = [],
}: {
  item: PaletteItem;
  ranges?: readonly Range[];
}) {
  return (
    <CommandItem value={item.id} onSelect={item.run} title={item.detail}>
      <span
        aria-hidden
        className={cx(
          "flex size-[18px] shrink-0 items-center justify-center [&_svg]:size-[18px]",
          item.destructive
            ? "text-destructive"
            : "text-muted-foreground group-data-selected:text-accent-foreground",
        )}
      >
        {item.icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className={cx("block truncate", item.mono ? "font-chrome" : "font-medium")}>
          <Highlight text={item.label} ranges={ranges} />
        </span>
        {item.detail && (
          <span className="block truncate font-chrome text-xs text-muted-foreground">
            {item.detail}
          </span>
        )}
      </span>
      {item.current && (
        <>
          <Check className="size-4 shrink-0 text-primary" aria-hidden />
          <span className="sr-only">Current</span>
        </>
      )}
      {item.shortcut && (
        <span className="hidden shrink-0 items-center gap-1 sm:flex" aria-hidden>
          {item.shortcut.map((key, index) => (
            <Kbd key={index}>{key}</Kbd>
          ))}
        </span>
      )}
    </CommandItem>
  );
}

export function PaletteEmpty({
  children,
  action,
}: {
  children: ReactNode;
  action?: { label: string; onClick: () => void };
}) {
  return <EmptyState title={children} action={action} />;
}

/** One line: context on the leading side, key hints trailing on desktop. */
export function PaletteFooter({
  left,
  right = [],
}: {
  left?: ReactNode;
  right?: [string, string][];
}) {
  return (
    <div className="flex h-10 shrink-0 items-center gap-4 border-t border-foreground/10 px-4 text-[11px] leading-4 text-muted-foreground">
      <div className="flex min-w-0 flex-1 items-center gap-2">{left}</div>
      {right.length > 0 && (
        <div className="hidden shrink-0 items-center gap-3 sm:flex" aria-hidden>
          {right.map(([key, label]) => (
            <span key={label} className="flex items-center gap-1">
              <Kbd>{key}</Kbd>
              {label}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/** Machine, session and folder as separate truncating pieces. */
export function ContextLine({ parts }: { parts: (string | null | undefined)[] }) {
  const visible = parts.filter((part): part is string => !!part);
  return (
    <>
      {visible.map((part, index) => (
        <span key={index} className="flex min-w-0 items-center gap-2">
          {index > 0 && (
            <span aria-hidden className="opacity-50">
              ·
            </span>
          )}
          <span className={cx("truncate", index > 0 && "font-chrome")}>{part}</span>
        </span>
      ))}
    </>
  );
}
