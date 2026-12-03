import { ConfirmDialog } from "@/shared/ui/kit";
import type { ChangeTarget } from "./changeActions";

export function ChangeDiscardDialog({
  target,
  pending,
  completed,
  error,
  onConfirm,
  onClose,
}: {
  target: ChangeTarget;
  pending: boolean;
  completed: number;
  error: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const deleting = target.scope === "untracked";
  const label =
    target.entries.length === 1 ? target.entries[0]!.path : `${target.entries.length} files`;
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && !pending && onClose()}
      finalFocus={() => {
        requestAnimationFrame(() =>
          document
            .querySelector<HTMLElement>("[data-change-menu-origin], [data-changes-list]")
            ?.focus({ preventScroll: true }),
        );
        return false;
      }}
      title={deleting ? `Delete ${label}?` : `Discard changes to ${label}?`}
      description={
        deleting
          ? "Selected untracked files will be permanently deleted. Git cannot recover them."
          : "Unstaged changes will be lost. Files will return to their staged versions. Staged changes will be kept."
      }
      cancelLabel={error ? "Close" : "Cancel"}
      confirmLabel={
        error ? undefined : pending ? "Working…" : deleting ? "Delete" : "Discard changes"
      }
      tone="danger"
      busy={pending}
      closeOnConfirm={false}
      onConfirm={onConfirm}
    >
      <ul className="max-h-48 overflow-auto rounded-control border border-line bg-surface-sunken px-2.5 py-1.5 font-chrome text-ui-md">
        {target.entries.map((entry) => (
          <li key={entry.path} className="break-all">
            {entry.path}
          </li>
        ))}
      </ul>
      {pending && (
        <p role="status" className="text-ui-md text-text-muted">
          {completed} of {target.entries.length} files changed
        </p>
      )}
      {error && (
        <p role="alert" className="text-ui-md text-signal-failed">
          {completed > 0 && `${completed} of ${target.entries.length} files changed. `}
          {error} Refresh Changes before trying again.
        </p>
      )}
    </ConfirmDialog>
  );
}
