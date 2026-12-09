import { useState, useSyncExternalStore } from "react";
import { Button, Callout, ConfirmDialog } from "@/shared/ui/kit";
import { updatedLabel } from "./themeChoices";
import {
  adoptStoredDraft,
  clearStoredDraft,
  getStoredDraft,
  subscribeStoredDraft,
} from "./themeDraft";

function noDraft() {
  return null;
}

/**
 * A theme draft left unsaved, such as before a reload, with a way back
 * into the editor and a way to drop it.
 */
export function ThemeDraftNotice({ onOpen }: { onOpen: (themeId: string | null) => void }) {
  const stored = useSyncExternalStore(subscribeStoredDraft, getStoredDraft, noDraft);
  const [confirming, setConfirming] = useState(false);
  if (!stored) return null;
  const name = stored.draft.theme.name.trim() || "a theme";

  return (
    <>
      <Callout tone="info">
        <div className="space-y-2">
          <p>
            Unsaved changes to {name} are waiting. {updatedLabel(stored.updatedAt)}.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => onOpen(adoptStoredDraft(stored))}>
              Open in editor
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(true)}>
              Drop changes
            </Button>
          </div>
        </div>
      </Callout>
      <ConfirmDialog
        open={confirming}
        onOpenChange={(open) => !open && setConfirming(false)}
        title="Drop unsaved changes?"
        description={`Your unsaved changes to ${name} are gone for good.`}
        confirmLabel="Drop changes"
        tone="danger"
        onConfirm={clearStoredDraft}
      />
    </>
  );
}
