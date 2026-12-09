import type { ReactNode } from "react";
import { Collapsible } from "@base-ui/react/collapsible";
import { ChevronRight } from "lucide-react";
import { cx } from "./cx";

export interface DisclosureProps {
  /** The header text. It names the button that opens and closes the section. */
  title: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** A short mark at the end of the header, such as a Badge with a count. Read as part of the name. */
  badge?: ReactNode;
  /** Controls beside the header, outside the button, such as Fix all. */
  actions?: ReactNode;
  /** `section` is a panel of a control column, edged below. `group` sits inside one, without an edge. */
  variant?: "section" | "group";
  /** Heading level of the header. */
  level?: 2 | 3 | 4;
  /** Id of the root, for a link or a scroll target. */
  id?: string;
  /** Layout only: margin or placement. */
  className?: string;
  /** The section's content, rendered only while open. */
  children?: ReactNode;
}

const TRIGGER = {
  section:
    "min-h-bar px-4 font-chrome text-ui-md font-medium text-text-strong pointer-coarse:min-h-touch",
  group: "min-h-row px-2 font-chrome text-ui-md text-text pointer-coarse:min-h-touch",
} as const;

const PANEL = {
  section: "px-4 pt-1 pb-4",
  group: "px-2 pt-1 pb-3",
} as const;

/**
 * A section that opens and closes, on Base UI's collapsible. The header is
 * a heading with one button in it, and a closed section renders nothing
 * inside, so a long column stays light. `actions` sit beside the button.
 */
export function Disclosure({
  title,
  open,
  onOpenChange,
  badge,
  actions,
  variant = "section",
  level = 3,
  id,
  className,
  children,
}: DisclosureProps) {
  const Heading = `h${level}` as const;
  return (
    <Collapsible.Root
      id={id}
      open={open}
      onOpenChange={(next) => onOpenChange(next)}
      className={cx(variant === "section" && "border-b border-line", className)}
    >
      <div className="flex items-center gap-1">
        <Heading className="min-w-0 flex-1">
          <Collapsible.Trigger
            className={cx(
              "group flex w-full items-center gap-2 text-start select-none",
              "transition-colors duration-150 hover:bg-surface-hover motion-reduce:transition-none",
              "focus-visible:outline-focus focus-visible:-outline-offset-2",
              "focus-visible:outline-focus-ring",
              variant === "group" && "rounded-control",
              TRIGGER[variant],
            )}
          >
            <ChevronRight
              aria-hidden
              className="size-4 shrink-0 text-text-muted transition-transform duration-150 group-data-panel-open:rotate-90 motion-reduce:transition-none"
            />
            <span className="min-w-0 flex-1 truncate">{title}</span>
            {badge}
          </Collapsible.Trigger>
        </Heading>
        {actions && (
          <div className={cx("flex shrink-0 items-center gap-1", variant === "section" && "pe-2")}>
            {actions}
          </div>
        )}
      </div>
      <Collapsible.Panel className={PANEL[variant]}>{children}</Collapsible.Panel>
    </Collapsible.Root>
  );
}
