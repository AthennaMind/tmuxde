import { Check, CircleAlert, CircleDashed, RefreshCw, WifiOff } from "lucide-react";
import { Button, Spinner } from "@/shared/ui/kit";
import type { FanOutEntry, FanOutState } from "./invite";

const STATE_TEXT: Record<FanOutState, string> = {
  waiting: "Waiting",
  working: "Working…",
  done: "Done",
  offline: "Offline",
  failed: "Failed",
};

/**
 * One row per machine of an invite: its state, why it failed and a retry
 * button. Retries show only while `canRetry` holds, which is while the
 * invite still works.
 */
export function FanOutList({
  entries,
  doneText,
  canRetry,
  onRetry,
}: {
  entries: FanOutEntry[];
  /** What done means here, such as "Invite ready" or "Paired". */
  doneText: string;
  canRetry: boolean;
  onRetry: (id: string) => void;
}) {
  if (entries.length === 0) return null;
  return (
    <ul className="divide-y divide-line-subtle rounded-control border border-line">
      {entries.map((entry) => (
        <li key={entry.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
          <StateIcon state={entry.state} />
          <div className="min-w-0 flex-1 basis-40">
            <p className="truncate font-chrome text-ui-md font-medium text-text">{entry.name}</p>
            <p className="text-ui-sm text-pretty text-text-muted">
              {entry.state === "done" ? doneText : (entry.message ?? STATE_TEXT[entry.state])}
            </p>
          </div>
          {canRetry && (entry.state === "failed" || entry.state === "offline") && (
            <Button size="sm" icon={RefreshCw} onClick={() => onRetry(entry.id)}>
              Retry
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

function StateIcon({ state }: { state: FanOutState }) {
  switch (state) {
    case "working":
      return <Spinner label="Working" />;
    case "done":
      return <Check aria-hidden className="size-4 shrink-0 text-signal-done" />;
    case "failed":
      return <CircleAlert aria-hidden className="size-4 shrink-0 text-signal-failed" />;
    case "offline":
      return <WifiOff aria-hidden className="size-4 shrink-0 text-text-muted" />;
    default:
      return <CircleDashed aria-hidden className="size-4 shrink-0 text-text-muted" />;
  }
}
