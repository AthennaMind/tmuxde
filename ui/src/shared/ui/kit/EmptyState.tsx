import type { ReactNode } from "react";
import { Button } from "./Button";
import { cx } from "./cx";
import type { IconType } from "./types";

export interface EmptyStateProps {
  /** Names what is missing. After a search, name the search too. */
  title: ReactNode;
  body?: ReactNode;
  icon?: IconType;
  /** One recovery action, such as Try again. */
  action?: { label: string; onClick: () => void };
  /** Layout only: margin or height. */
  className?: string;
}

/** Stands in for a list or a panel that has nothing to show. */
export function EmptyState({ title, body, icon: Icon, action, className }: EmptyStateProps) {
  return (
    <div
      className={cx(
        "flex flex-col items-center justify-center gap-2 px-6 py-10 text-center",
        className,
      )}
    >
      {Icon && <Icon aria-hidden className="mb-1 size-7 text-text-faint" />}
      <p className="font-chrome text-ui-md text-text">{title}</p>
      {body !== undefined && <p className="text-ui-sm text-text-muted">{body}</p>}
      {action && (
        <Button size="sm" className="mt-1" onClick={action.onClick}>
          {action.label}
        </Button>
      )}
    </div>
  );
}
