import { useRef, useState } from "react";
import type { UserDocumentName } from "@/protocol";
import { Button, ConfirmDialog, IssueList, toast } from "@/shared/ui/kit";
import type { DocumentIssue } from "./settingsSchema";
import { importMessage, mergeThemes, readImportFile, type ImportCandidate } from "./settingsImport";
import {
  flushThemesSave,
  readThemesText,
  updateThemesDocument,
  useUserDocumentsStore,
  type SaveOutcome,
} from "./userDocumentsStore";

const DOCUMENT_TITLES: Record<UserDocumentName, string> = {
  settings: "Settings",
  keybindings: "Keybindings",
  themes: "Themes",
};

const CONFIRM_LABELS: Record<UserDocumentName, string> = {
  settings: "Import settings",
  keybindings: "Import keybindings",
  themes: "Import themes",
};

/**
 * The current themes: their ids, so the dialog can name those an import
 * replaces, and the parts of the file the hub refuses, which it drops.
 */
function currentThemes(): { ids: string[]; problems: DocumentIssue[] } {
  const { text } = useUserDocumentsStore.getState().documents.themes;
  const read = readThemesText(text);
  return {
    ids: read.document.themes?.map((theme) => theme.id) ?? [],
    // Text that is not an object cannot be repaired. The save says so.
    problems: read.valid ? read.issues : [],
  };
}

/**
 * Save an import. Settings and keybindings replace the file. Themes merge
 * by id into the newest server copy, sent at once. With `repair`, which
 * the dialog asked for by listing them, parts of the stored file the hub
 * refuses are dropped with it.
 */
function saveImport(
  candidate: ImportCandidate & { name: UserDocumentName },
  repair: boolean,
): Promise<SaveOutcome> {
  if (candidate.name !== "themes") {
    return useUserDocumentsStore.getState().save(candidate.name, candidate.text);
  }
  const themes = candidate.themes?.themes ?? [];
  const saved = updateThemesDocument((document) => mergeThemes(document, themes), {
    repair,
  });
  void flushThemesSave();
  return saved;
}

/**
 * Import button with its file picker and confirm dialog.
 *
 * The file's shape says which document it is: an object with themes fields
 * or a list of themes is themes, another object settings, another array
 * keybindings. `only` limits the import to one of them and names the other
 * file when it is picked. The dialog shows the count, the themes an import
 * replaces and the issues before anything is saved. Keyboard shortcuts and
 * Settings files render these, so all share this flow.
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
  const [storedProblems, setStoredProblems] = useState<DocumentIssue[]>([]);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  const canImport = !!candidate?.name && candidate.check.valid;
  // Parts of the stored themes file a themes import drops. The dialog lists them.
  const drops = canImport && candidate.name === "themes" ? storedProblems : [];
  const message = candidate ? importMessage(candidate, only, drops.length) : null;

  async function pick(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    // Cleared, so picking the same file again fires change again.
    event.target.value = "";
    if (!file) return;
    setImportError(null);
    const current = currentThemes();
    setStoredProblems(current.problems);
    setCandidate(await readImportFile(file, only, current.ids));
  }

  async function confirmImport() {
    if (!candidate?.name || !candidate.check.valid) return;
    const { name } = candidate;
    setImporting(true);
    setImportError(null);
    const outcome = await saveImport({ ...candidate, name }, drops.length > 0);
    setImporting(false);
    if (outcome === "saved" || outcome === "unchanged") {
      setCandidate(null);
      toast.success(`${DOCUMENT_TITLES[name]} imported`);
      return;
    }
    if (outcome === "conflict") {
      // The server copy is newer. Import again on top of it.
      useUserDocumentsStore.getState().dismissConflict(name);
      const again = name === "themes" ? "Import again." : "Import again to replace them.";
      setImportError(`${DOCUMENT_TITLES[name]} changed in another browser just now. ${again}`);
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
          !canImport || !candidate?.name
            ? undefined
            : importing
              ? "Importing…"
              : CONFIRM_LABELS[candidate.name]
        }
        busy={importing}
        // Stay open while it saves, and on a failure.
        closeOnConfirm={false}
        onConfirm={() => void confirmImport()}
      >
        {candidate && <IssueList issues={candidate.check.issues} />}
        <IssueList issues={drops} aria-label="Parts of your themes file the import drops" />
        {importError && (
          <p role="alert" className="text-ui-md leading-5 text-signal-failed text-pretty">
            {importError}
          </p>
        )}
      </ConfirmDialog>
    </>
  );
}
