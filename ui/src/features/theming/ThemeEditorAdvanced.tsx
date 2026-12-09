import { useId, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { THEME_MONACO_RULES_MAX, type ThemeEntry, type ThemeMonacoRule } from "@/protocol";
import { Button, Field, IconButton, IssueList, Select, TextArea, TextInput } from "@/shared/ui/kit";
import {
  SettingsRow,
  SettingsSection,
  SwitchRow,
  settingsHint,
  settingsName,
} from "@/features/settings/SettingsRows";
import { DraftColorField, EditorDisclosure, type EditorSectionProps } from "./ThemeEditorFields";
import {
  issueAt,
  monacoColorIdProblem,
  readThemeJson,
  themeJson,
  withMonacoColors,
  withMonacoRules,
} from "./themeEditing";

const NO_STYLE = "none";

const FONT_STYLES = [
  { value: NO_STYLE, label: "Plain" },
  { value: "italic", label: "Italic" },
  { value: "bold", label: "Bold" },
  { value: "bold italic", label: "Bold italic" },
  { value: "underline", label: "Underline" },
  { value: "strikethrough", label: "Strikethrough" },
] as const;

/**
 * Monaco color ids and token rules, applied after the colors the editor
 * theme takes from tokens. Hidden until turned on, since most themes need
 * none.
 */
export function MonacoSection({ theme, edit, parent, issues }: EditorSectionProps) {
  const [shown, setShown] = useState(() => theme.monaco !== undefined);
  return (
    <SettingsSection
      title="Advanced"
      description="Monaco editor colors and token rules. They apply after the colors made from tokens. Most themes need none."
    >
      <SwitchRow label="Show Monaco options" checked={shown} onChange={setShown} />
      {shown && (
        <MonacoColors theme={theme} edit={edit} inherited={parent.monaco.colors} issues={issues} />
      )}
      {shown && <MonacoRules theme={theme} edit={edit} issues={issues} />}
    </SettingsSection>
  );
}

function MonacoColors({
  theme,
  edit,
  inherited,
  issues,
}: Pick<EditorSectionProps, "theme" | "edit" | "issues"> & {
  inherited: Readonly<Record<string, string>>;
}) {
  const colors = theme.monaco?.colors ?? {};
  const [id, setId] = useState("");
  const [tried, setTried] = useState(false);
  const problem = monacoColorIdProblem(id.trim(), colors);
  const errorId = useId();

  const add = () => {
    setTried(true);
    if (problem) return;
    const key = id.trim();
    edit((current) => withMonacoColors(current, { ...current.monaco?.colors, [key]: "" }));
    setId("");
    setTried(false);
  };

  return (
    <SettingsRow
      label="Editor colors"
      hint="Monaco color ids, such as editor.lineHighlightBackground."
      stacked
      textLabel
    >
      {() => (
        <div className="space-y-3">
          {Object.entries(colors).map(([key, value]) => (
            <div key={key} className="flex items-end gap-2">
              <DraftColorField
                className="min-w-0 flex-1"
                label={<code className="font-mono">{key}</code>}
                pickerLabel={`${key} picker`}
                value={value}
                inherited={inherited[key]}
                onChange={(next) =>
                  edit((current) =>
                    withMonacoColors(current, { ...current.monaco?.colors, [key]: next }),
                  )
                }
                issue={issueAt(issues, `monaco.colors.${key}`)}
              />
              <IconButton
                icon={Trash2}
                label={`Remove ${key}`}
                size="sm"
                onClick={() =>
                  edit((current) => {
                    const next = { ...current.monaco?.colors };
                    delete next[key];
                    return withMonacoColors(current, next);
                  })
                }
              />
            </div>
          ))}
          <div className="flex flex-wrap items-start gap-2">
            <TextInput
              aria-label="New Monaco color id"
              aria-describedby={tried && problem ? errorId : undefined}
              size="sm"
              className="w-72 max-w-full"
              placeholder="editor.background"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={id}
              error={tried ? (problem ?? undefined) : undefined}
              onChange={(event) => {
                setId(event.target.value);
                setTried(false);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") add();
              }}
            />
            <Button size="sm" icon={Plus} onClick={add}>
              Add color
            </Button>
          </div>
          {tried && problem && (
            <p id={errorId} role="alert" className="text-ui-sm text-signal-failed">
              {problem}
            </p>
          )}
        </div>
      )}
    </SettingsRow>
  );
}

function MonacoRules({
  theme,
  edit,
  issues,
}: Pick<EditorSectionProps, "theme" | "edit" | "issues">) {
  const rules = theme.monaco?.rules ?? [];
  const setRule = (index: number, change: Partial<ThemeMonacoRule>) =>
    edit((current) =>
      withMonacoRules(
        current,
        (current.monaco?.rules ?? []).map((rule, at) =>
          at === index ? { ...rule, ...change } : rule,
        ),
      ),
    );

  return (
    <SettingsRow
      label="Token rules"
      hint="Colors and styles for token scopes, such as comment or keyword. An empty token is the default rule."
      stacked
      textLabel
    >
      {() => (
        <div className="space-y-3">
          {rules.map((rule, index) => (
            <fieldset key={index} className="space-y-2">
              <legend className={settingsName}>Rule {index + 1}</legend>
              <div className="flex flex-wrap items-end gap-2">
                <TextInput
                  label="Token"
                  size="sm"
                  className="w-48 max-w-full"
                  placeholder="comment"
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  value={rule.token}
                  error={issueAt(issues, `monaco.rules[${index}].token`)}
                  onChange={(event) => setRule(index, { token: event.target.value })}
                />
                <FontStyleSelect
                  value={rule.fontStyle}
                  onChange={(fontStyle) => setRule(index, { fontStyle })}
                />
                <IconButton
                  icon={Trash2}
                  label={`Remove rule ${index + 1}`}
                  size="sm"
                  onClick={() =>
                    edit((current) =>
                      withMonacoRules(
                        current,
                        (current.monaco?.rules ?? []).filter((_, at) => at !== index),
                      ),
                    )
                  }
                />
              </div>
              <div className="grid gap-x-4 gap-y-2 @lg:grid-cols-2">
                <DraftColorField
                  label="Text"
                  pickerLabel={`Rule ${index + 1} text picker`}
                  value={rule.foreground ?? ""}
                  onChange={(foreground) => setRule(index, { foreground })}
                  issue={issueAt(issues, `monaco.rules[${index}].foreground`)}
                />
                <DraftColorField
                  label="Background"
                  pickerLabel={`Rule ${index + 1} background picker`}
                  value={rule.background ?? ""}
                  onChange={(background) => setRule(index, { background })}
                  issue={issueAt(issues, `monaco.rules[${index}].background`)}
                />
              </div>
            </fieldset>
          ))}
          {rules.length < THEME_MONACO_RULES_MAX && (
            <Button
              size="sm"
              icon={Plus}
              onClick={() =>
                edit((current) =>
                  withMonacoRules(current, [...(current.monaco?.rules ?? []), { token: "" }]),
                )
              }
            >
              Add rule
            </Button>
          )}
        </div>
      )}
    </SettingsRow>
  );
}

function FontStyleSelect({
  value,
  onChange,
}: {
  value: string | undefined;
  onChange: (value: string | undefined) => void;
}) {
  const fieldId = useId();
  const current = value?.trim() ? value.trim() : NO_STYLE;
  // A style from JSON that the list lacks stays choosable.
  const options: { value: string; label: string }[] = FONT_STYLES.some(
    (style) => style.value === current,
  )
    ? [...FONT_STYLES]
    : [...FONT_STYLES, { value: current, label: current }];
  return (
    <Field id={fieldId} label="Style">
      {({ controlId, labelId }) => (
        <Select
          id={controlId}
          aria-labelledby={`${labelId} ${controlId}`}
          size="sm"
          className="w-40"
          value={current}
          onValueChange={(next) => onChange(next === NO_STYLE ? undefined : next)}
          options={options}
        />
      )}
    </Field>
  );
}

/**
 * The theme as JSON. Edits here wait for Apply, which takes the text only
 * when it is one valid theme. Issues list under the field, as in imports.
 */
export function JsonSection({
  theme,
  savedId,
  themes,
  onApply,
}: Pick<EditorSectionProps, "theme" | "themes"> & {
  savedId: string | null;
  onApply: (theme: ThemeEntry) => void;
}) {
  const [open, setOpen] = useState(false);
  // Null shows the draft. Text is kept while it differs.
  const [text, setText] = useState<string | null>(null);
  const shownText = text ?? themeJson(theme);
  const result =
    text === null ? null : readThemeJson(text, { currentId: theme.id, savedId, themes });

  return (
    <SettingsSection
      title="JSON"
      description="The theme as it is saved. Edit it here, then apply. Edited text stops following changes made above until you apply or reset it."
    >
      <EditorDisclosure label="Edit JSON" open={open} onOpenChange={setOpen}>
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
        {result?.theme && (
          <p className={settingsHint}>The text is a valid theme. Apply to use it.</p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="primary"
            disabled={!result?.theme}
            onClick={() => {
              if (!result?.theme) return;
              onApply(result.theme);
              setText(null);
            }}
          >
            Apply
          </Button>
          <Button size="sm" variant="ghost" disabled={text === null} onClick={() => setText(null)}>
            Reset text
          </Button>
        </div>
      </EditorDisclosure>
    </SettingsSection>
  );
}
