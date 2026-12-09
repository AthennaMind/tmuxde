import { useState } from "react";
import { readThemeJson, themeJson } from "@/features/theming/themeEditing";
import { Button, IssueList, TextArea } from "@/shared/ui/kit";
import { PanelIssues, panelHint, type PanelProps } from "./BuilderPanelFields";
import { panelIssues } from "./panelModel";

/**
 * The draft as JSON, as it saves. Edits here wait for Apply, which takes
 * the text only when it is one valid theme. Edited text stops following
 * other panels until it is applied or reset.
 */
export function BuilderPanelJson({ theme, draft, themes, issues, edit }: PanelProps) {
  // Null shows the draft. Text is kept while it differs.
  const [text, setText] = useState<string | null>(null);
  const shownText = text ?? themeJson(theme);
  const result =
    text === null
      ? null
      : readThemeJson(text, { currentId: theme.id, savedId: draft.savedId, themes });

  return (
    <div className="space-y-3">
      <PanelIssues issues={panelIssues(issues, "json")} />
      <p className={panelHint}>
        The theme as it is saved. Edit it here, then apply. Apply is one step, so Undo takes it
        back.
      </p>
      <TextArea
        aria-label="Theme JSON"
        rows={16}
        spellCheck={false}
        autoCapitalize="none"
        autoCorrect="off"
        className="w-full"
        value={shownText}
        onChange={(event) => setText(event.target.value)}
      />
      {result && <IssueList issues={result.issues} size="md" />}
      {result?.theme && <p className={panelHint}>The text is a valid theme. Apply to use it.</p>}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="primary"
          disabled={!result?.theme}
          onClick={() => {
            if (!result?.theme) return;
            const next = result.theme;
            edit(() => next);
            setText(null);
          }}
        >
          Apply
        </Button>
        <Button size="sm" variant="ghost" disabled={text === null} onClick={() => setText(null)}>
          Reset text
        </Button>
      </div>
    </div>
  );
}
