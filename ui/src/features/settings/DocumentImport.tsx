import { useRef, useState } from "react";
import { CircleAlert, TriangleAlert } from "lucide-react";
import type { UserDocumentName } from "@/protocol";
import { Button, ConfirmDialog, toast } from "@/shared/ui/kit";
import { importMessage, readImportFile, type ImportCandidate } from "./settingsImport";
import type { DocumentIssue } from "./settingsSchema";
import { useUserDocumentsStore } from "./userDocumentsStore";

const DOCUMENT_TITLES: Record<UserDocumentName, string> = {
  settings: "Settings",
  keybindings: "Keybindings",
};

function IssueList({ issues }: { issues: readonly DocumentIssue[] }) {
  if (issues.length === 0) return null;
  return (
    <ul className="max-h-48 space-y-1 overflow-y-auto overscroll-contain rounded-control border border-line bg-surface-sunken p-2.5">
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

/**
 * Import button with its file picker and confirm dialog.
 *
 * The file's shape says which document it is: an object is settings, an
 * array keybindings. `only` limits the import to one of them and names the
 * other file when it is picked. The dialog shows the count and the issues
 * before anything is saved. Keyboard shortcuts and Settings files each
 * render one, so both share this flow.
 */
export function DocumentImport({
  only,
  "aria-label": ariaLabel,
}: {
  only?: UserDocumentName;
  "aria-label"?: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const importRef = useRef<HTMLButtonElement>(null);
  const [candidate, setCandidate] = useState<ImportCandidate | null>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  const canImport = !!candidate?.name && candidate.check.valid;
  const message = candidate ? importMessage(candidate, only) : null;

  async function pick(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    // Cleared, so picking the same file again fires change again.
    event.target.value = "";
    if (!file) return;
    setImportError(null);
    setCandidate(await readImportFile(file, only));
  }

  async function confirmImport() {
    if (!candidate?.name || !candidate.check.valid) return;
    const { name, text } = candidate;
    setImporting(true);
    setImportError(null);
    const outcome = await useUserDocumentsStore.getState().save(name, text);
    setImporting(false);
    if (outcome === "saved" || outcome === "unchanged") {
      setCandidate(null);
      toast.success(`${DOCUMENT_TITLES[name]} imported`);
      return;
    }
    if (outcome === "conflict") {
      // The server copy is newer. Import again on top of it.
      useUserDocumentsStore.getState().dismissConflict(name);
      setImportError(
        `${DOCUMENT_TITLES[name]} changed in another browser just now. Import again to replace them.`,
      );
      return;
    }
    const reason = useUserDocumentsStore.getState().documents[name].lastError;
    setImportError(
      reason
        ? `Unable to import. ${reason}`
        : "Unable to import. Check your connection and try again.",
    );
  }

  return (
    <>
      <Button
        ref={importRef}
        size="sm"
        aria-label={ariaLabel}
        onClick={() => inputRef.current?.click()}
      >
        Import
      </Button>
      <input
        ref={inputRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={(event) => void pick(event)}
      />

      <ConfirmDialog
        open={candidate !== null && !!message}
        onOpenChange={(open) => {
          if (!open && !importing) setCandidate(null);
        }}
        // Opened from the file picker, not a trigger. Back to Import.
        finalFocus={importRef}
        title={message?.title}
        description={message?.description}
        cancelLabel={canImport ? "Cancel" : "Close"}
        confirmLabel={
          !canImport
            ? undefined
            : importing
              ? "Importing…"
              : candidate?.name === "settings"
                ? "Import settings"
                : "Import keybindings"
        }
        busy={importing}
        // Stay open while it saves, and on a failure.
        closeOnConfirm={false}
        onConfirm={() => void confirmImport()}
      >
        {candidate && <IssueList issues={candidate.check.issues} />}
        {importError && (
          <p role="alert" className="text-ui-md leading-5 text-signal-failed text-pretty">
            {importError}
          </p>
        )}
      </ConfirmDialog>
    </>
  );
}
