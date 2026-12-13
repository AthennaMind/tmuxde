import { useState } from "react";
import { openThemeBuilder } from "@/features/settings/settingsViewStore";
import { hasUnsavedWork } from "@/features/themeBuilder/builderSession";
import { useThemeBuilderStore } from "@/features/themeBuilder/themeBuilderStore";
import { Button, Callout, ConfirmDialog } from "@/shared/ui/kit";
import { useThemingStore } from "./themingStore";

/**
 * Unsaved work in the theme builder, such as after a reload or after the
 * builder closed, with a way back into it and a way to drop it.
 */
export function ThemeDraftNotice() {
  const drafts = useThemeBuilderStore((s) => s.drafts);
  const active = useThemeBuilderStore((s) => s.active);
  const linked = useThemeBuilderStore((s) => s.linked);
  const themes = useThemingStore((s) => s.themes);
  const [confirming, setConfirming] = useState(false);
  if (!hasUnsavedWork({ drafts, active, linked }, themes)) return null;
  const name = drafts[active]?.theme.name.trim() || "a theme";

  return (
    <>
      <Callout tone="info">
        <div className="space-y-2">
          <p>Unsaved changes to {name} are waiting in the theme builder.</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => openThemeBuilder()}>
              Open in builder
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
        onConfirm={() => useThemeBuilderStore.getState().closeSession()}
      />
    </>
  );
}
