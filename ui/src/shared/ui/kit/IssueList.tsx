import { CircleAlert, TriangleAlert } from "lucide-react";
import { cx } from "./cx";

export type IssueSeverity = "error" | "warning";

/** One problem. Same shape as the issues of settings, keybindings and theme checks. */
export interface IssueListItem {
  severity: IssueSeverity;
  message: string;
  /** Where the problem is, such as `colors.text`. Shown before the message in the code face. */
  path?: string;
}

export type IssueListSize = "sm" | "md";

export interface IssueListProps {
  issues: readonly IssueListItem[];
  /** Height the list grows to before it scrolls. `sm` suits a dialog, `md` a page section. */
  size?: IssueListSize;
  "aria-label"?: string;
  /** Layout only: margin or width. */
  className?: string;
}

const SIZE: Record<IssueListSize, string> = {
  sm: "max-h-48",
  md: "max-h-56",
};

/**
 * Problems found in a file or a draft, one per line: an error or warning
 * icon, the path in the code face and the message. Each line also says
 * Error or Warning to screen readers, so the icon is not the only cue.
 * Renders nothing for an empty list.
 */
export function IssueList({
  issues,
  size = "sm",
  "aria-label": ariaLabel,
  className,
}: IssueListProps) {
  if (issues.length === 0) return null;
  return (
    <ul
      aria-label={ariaLabel}
      className={cx(
        "space-y-1 overflow-y-auto overscroll-contain rounded-control border border-line",
        "bg-surface-sunken p-2.5",
        SIZE[size],
        className,
      )}
    >
      {issues.map((issue, index) => (
        <li
          key={`${index}:${issue.path ?? ""}:${issue.message}`}
          className="flex items-start gap-2 text-ui-md leading-5"
        >
          {issue.severity === "error" ? (
            <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-signal-failed" aria-hidden />
          ) : (
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-signal-blocked" aria-hidden />
          )}
          <span className="sr-only">{issue.severity === "error" ? "Error" : "Warning"}:</span>
          <span className="min-w-0 break-words">
            {issue.path && <code className="me-1.5 font-mono text-text">{issue.path}</code>}
            <span className="text-text-muted">{issue.message}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
