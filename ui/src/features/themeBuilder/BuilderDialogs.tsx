import type { DocumentIssue } from "@/features/settings/settingsSchema";
import { ConfirmDialog, IssueList } from "@/shared/ui/kit";

/** A question the builder asks before it acts. */
export type BuilderConfirm =
  | { kind: "discard" }
  | { kind: "delete" }
  | { kind: "overwrite" }
  | { kind: "repair"; overwrite: boolean };

/** Parts of the stored themes file the hub refuses, which a save or delete drops. */
export function RepairList({
  issues,
  action,
}: {
  issues: readonly DocumentIssue[];
  /** What drops them. */
  action: "Saving" | "Deleting";
}) {
  return (
    <div className="space-y-2">
      <p className="text-ui-md leading-5 text-pretty text-text-muted">
        The themes file on the server has parts the hub refuses. They are ignored now. {action}{" "}
        writes the file without them.
      </p>
      <IssueList
        issues={issues}
        aria-label={action === "Deleting" ? "Parts the delete drops" : "Parts the save drops"}
      />
    </div>
  );
}

export interface BuilderDialogsProps {
  confirm: BuilderConfirm | null;
  onDismiss: () => void;
  /** Name of the active theme. */
  name: string;
  /** Names of the drafts whose saved theme changed elsewhere. Overwrite names them. */
  conflicts: readonly string[];
  /** The theme was never saved, so Discard returns to how it opened. */
  unsaved: boolean;
  /** The pair is open too, so Discard and Save cover both themes. */
  paired: boolean;
  /** Saved themes that extend the active one. */
  childCount: number;
  /** Parts of `themes.json` the hub refuses. */
  documentIssues: readonly DocumentIssue[];
  deleting: boolean;
  /** Another target waits for the user to drop unsaved work. */
  pendingOpen: boolean;
  onDiscard: () => void;
  onDelete: () => void;
  onSave: (options: { overwrite?: boolean; repair?: boolean }) => void;
  onConfirmOpen: () => void;
  onCancelOpen: () => void;
}

/** Confirm dialogs of the builder: discard, delete, overwrite, repair and open another theme. */
export function BuilderDialogs({
  confirm,
  onDismiss,
  name,
  conflicts,
  unsaved,
  paired,
  childCount,
  documentIssues,
  deleting,
  pendingOpen,
  onDiscard,
  onDelete,
  onSave,
  onConfirmOpen,
  onCancelOpen,
}: BuilderDialogsProps) {
  const both = paired ? `${name} and its pair go` : `${name} goes`;
  return (
    <>
      <ConfirmDialog
        open={confirm?.kind === "discard"}
        onOpenChange={(open) => !open && onDismiss()}
        title="Discard changes?"
        description={
          unsaved
            ? `${both} back to how they opened. Undo brings the changes back.`
            : `${both} back to how they were saved. Undo brings the changes back.`
        }
        confirmLabel="Discard changes"
        tone="danger"
        onConfirm={onDiscard}
      />
      <ConfirmDialog
        open={confirm?.kind === "delete"}
        onOpenChange={(open) => !open && !deleting && onDismiss()}
        title={`Delete ${name}?`}
        description={
          childCount > 0
            ? `It goes from your themes on every device. ${childCount === 1 ? "One theme extends it and loses" : `${childCount} themes extend it and lose`} what it sets.`
            : "It goes from your themes on every device. Devices that use it switch to another theme."
        }
        confirmLabel={deleting ? "Deleting…" : "Delete theme"}
        tone="danger"
        busy={deleting}
        closeOnConfirm={false}
        onConfirm={onDelete}
      >
        {documentIssues.length > 0 && <RepairList issues={documentIssues} action="Deleting" />}
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm?.kind === "overwrite"}
        onOpenChange={(open) => !open && onDismiss()}
        title="Replace the newer version?"
        description={`${conflicts.length > 0 ? conflicts.join(" and ") : name} changed in another browser after you opened it. Saving puts your version in its place.`}
        confirmLabel="Save mine"
        tone="danger"
        onConfirm={() => onSave({ overwrite: true })}
      />
      <ConfirmDialog
        open={confirm?.kind === "repair"}
        onOpenChange={(open) => !open && onDismiss()}
        title="Save without the broken parts?"
        confirmLabel="Save without them"
        tone="danger"
        onConfirm={() =>
          onSave({ overwrite: confirm?.kind === "repair" && confirm.overwrite, repair: true })
        }
      >
        <RepairList issues={documentIssues} action="Saving" />
      </ConfirmDialog>
      <ConfirmDialog
        open={pendingOpen}
        onOpenChange={(open) => !open && onCancelOpen()}
        title="Drop unsaved changes?"
        description={`Your changes to ${name} are not saved. Opening another theme drops them.`}
        confirmLabel="Drop changes"
        tone="danger"
        onConfirm={onConfirmOpen}
      />
    </>
  );
}
