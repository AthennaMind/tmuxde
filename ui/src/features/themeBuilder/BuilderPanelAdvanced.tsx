import { useId, useState } from "react";
import { Link2, Plus, Trash2 } from "lucide-react";
import { THEME_MONACO_RULES_MAX, type ThemeMonacoRule } from "@/protocol";
import { savedThemeLibrary } from "@/features/theming/themeChoices";
import {
  baseThemeOptions,
  issueAt,
  monacoColorIdProblem,
  parentThemeId,
  withExtends,
  withMonacoColors,
  withMonacoRules,
} from "@/features/theming/themeEditing";
import { Button, IconButton, Select, Switch, TextInput, toast } from "@/shared/ui/kit";
import {
  ColorRoleRow,
  PanelHeading,
  PanelIssues,
  panelHint,
  type PanelProps,
} from "./BuilderPanelFields";
import { otherScheme, pairCandidates } from "./builderSession";
import { shownColor } from "./paletteEditing";
import { panelIssues } from "./panelModel";
import { useThemeBuilderStore } from "./themeBuilderStore";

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
 * The parent theme, a pair with a saved theme, and Monaco colors and
 * token rules behind a switch. Monaco values apply after the colors the
 * editor takes from tokens, and most themes need none.
 */
export function BuilderPanelAdvanced(props: PanelProps) {
  const { theme, shown, scheme, themes, issues, edit } = props;
  const [monaco, setMonaco] = useState(() => theme.monaco !== undefined);
  const switchId = useId();
  const baseId = useId();
  const options = baseThemeOptions(savedThemeLibrary(themes), shown);

  return (
    <div className="space-y-4">
      <PanelIssues issues={panelIssues(issues, "advanced")} />
      <div className="space-y-1.5">
        <span id={baseId} className="block font-chrome text-ui-md font-medium text-text">
          Based on
        </span>
        <Select
          aria-labelledby={baseId}
          size="sm"
          className="w-64 max-w-full"
          value={parentThemeId(shown)}
          onValueChange={(id) => edit((current) => withExtends(current, id))}
          options={options}
        />
        <p className={panelHint}>Everything this theme leaves unset comes from it.</p>
      </div>
      <PairWith scheme={scheme} themes={themes} shown={shown} />
      <div className="space-y-3 border-t border-line-subtle pt-3">
        <div className="flex items-center justify-between gap-3">
          <label htmlFor={switchId} className="font-chrome text-ui-md font-medium text-text">
            Monaco colors and rules
          </label>
          <Switch id={switchId} checked={monaco} onCheckedChange={setMonaco} />
        </div>
        <p className={panelHint}>
          Editor colors by Monaco id and token rules. They apply after the colors made from tokens.
        </p>
        {monaco && <MonacoColors {...props} />}
        {monaco && <MonacoRules {...props} />}
      </div>
    </div>
  );
}

/**
 * Pair the draft with a saved theme of the other scheme. Shown while the
 * draft has no partner open. Themes that pair with another theme are not
 * listed.
 */
function PairWith({ scheme, themes, shown }: Pick<PanelProps, "scheme" | "themes" | "shown">) {
  const other = useThemeBuilderStore((s) => s.drafts[otherScheme(scheme)]);
  const candidates = pairCandidates(themes, scheme, shown.id);
  const [choice, setChoice] = useState<string | null>(null);
  const labelId = useId();
  if (other || candidates.length === 0) return null;
  const chosen =
    choice !== null && candidates.some((entry) => entry.id === choice) ? choice : candidates[0]!.id;
  return (
    <div className="space-y-1.5">
      <span id={labelId} className="block font-chrome text-ui-md font-medium text-text">
        Pair with a saved theme
      </span>
      <div className="flex flex-wrap items-center gap-2">
        <Select
          aria-labelledby={labelId}
          size="sm"
          className="w-56 max-w-full"
          value={chosen}
          onValueChange={setChoice}
          options={candidates.map((entry) => ({ value: entry.id, label: entry.name }))}
        />
        <Button
          size="sm"
          icon={Link2}
          onClick={() => {
            const made = useThemeBuilderStore.getState().makePair({ with: chosen });
            if (made) toast.success("Paired. Save writes both themes.");
            else toast.error("Couldn't pair with that theme.");
          }}
        >
          Pair
        </Button>
      </div>
      <p className={panelHint}>
        Mode System then shows them together. The header&apos;s Make pair derives a new one instead.
      </p>
    </div>
  );
}

function MonacoColors({ theme, parent, compiled, issues, edit }: PanelProps) {
  const colors = theme.monaco?.colors ?? {};
  const [id, setId] = useState("");
  const [tried, setTried] = useState(false);
  const problem = monacoColorIdProblem(id.trim(), colors);

  const add = () => {
    setTried(true);
    if (problem) return;
    const key = id.trim();
    // A new id starts on the color the editor shows now, so it never sits empty.
    const start = parent.monaco.colors[key] ?? compiled.hex["surface.base"] ?? "#000000";
    edit((current) => withMonacoColors(current, { ...current.monaco?.colors, [key]: start }));
    setId("");
    setTried(false);
  };

  return (
    <div className="space-y-2">
      <PanelHeading>Editor colors</PanelHeading>
      <p className={panelHint}>Monaco color ids, such as editor.lineHighlightBackground.</p>
      {Object.entries(colors).map(([key, value]) => (
        <div key={key} className="flex items-start gap-1">
          <div className="min-w-0 flex-1">
            <ColorRoleRow
              label={key}
              token={`monaco.colors.${key}`}
              value={value}
              shown={shownColor(value, compiled.palette) ?? parent.monaco.colors[key]}
              palette={compiled.palette}
              required
              issue={issueAt(issues, `monaco.colors.${key}`)}
              onChange={(next, coalesceKey) =>
                edit(
                  (current) =>
                    withMonacoColors(current, { ...current.monaco?.colors, [key]: next }),
                  coalesceKey,
                )
              }
            />
          </div>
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
          size="sm"
          className="w-64 max-w-full"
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
        <p role="alert" className="text-ui-sm text-signal-failed">
          {problem}
        </p>
      )}
    </div>
  );
}

function MonacoRules({ theme, compiled, issues, edit }: PanelProps) {
  const rules = theme.monaco?.rules ?? [];
  const setRule = (index: number, change: Partial<ThemeMonacoRule>, key?: string) =>
    edit(
      (current) =>
        withMonacoRules(
          current,
          (current.monaco?.rules ?? []).map((rule, at) => {
            if (at !== index) return rule;
            const next = { ...rule, ...change };
            for (const field of ["foreground", "background", "fontStyle"] as const) {
              if (next[field] === undefined || next[field] === "") delete next[field];
            }
            return next;
          }),
        ),
      key,
    );

  return (
    <div className="space-y-2">
      <PanelHeading>Token rules</PanelHeading>
      <p className={panelHint}>
        Colors and styles for token scopes, such as comment or keyword. An empty token is the
        default rule.
      </p>
      {rules.map((rule, index) => (
        <fieldset key={index} className="space-y-2 rounded-panel border border-line p-3">
          <legend className="px-1 font-chrome text-ui-md font-medium text-text">
            Rule {index + 1}
          </legend>
          <div className="flex flex-wrap items-end gap-2">
            <TextInput
              label="Token"
              size="sm"
              className="w-44 max-w-full"
              placeholder="comment"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={rule.token}
              error={issueAt(issues, `monaco.rules[${index}].token`)}
              onChange={(event) =>
                setRule(index, { token: event.target.value }, `rule:${index}:token`)
              }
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
          {(["foreground", "background"] as const).map((field) => (
            <ColorRoleRow
              key={field}
              label={field === "foreground" ? "Text" : "Background"}
              token={`monaco.rules[${index}].${field}`}
              value={rule[field]}
              shown={shownColor(rule[field], compiled.palette)}
              palette={compiled.palette}
              issue={issueAt(issues, `monaco.rules[${index}].${field}`)}
              onChange={(text, key) => setRule(index, { [field]: text }, key)}
            />
          ))}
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
  );
}

function FontStyleSelect({
  value,
  onChange,
}: {
  value: string | undefined;
  onChange: (value: string | undefined) => void;
}) {
  const labelId = useId();
  const current = value?.trim() ? value.trim() : NO_STYLE;
  // A style from JSON that the list lacks stays choosable.
  const options: { value: string; label: string }[] = FONT_STYLES.some(
    (style) => style.value === current,
  )
    ? [...FONT_STYLES]
    : [...FONT_STYLES, { value: current, label: current }];
  return (
    <div className="flex flex-col gap-1.5">
      <span id={labelId} className="font-chrome text-ui-md font-medium text-text">
        Style
      </span>
      <Select
        aria-labelledby={labelId}
        size="sm"
        className="w-40"
        value={current}
        onValueChange={(next) => onChange(next === NO_STYLE ? undefined : next)}
        options={options}
      />
    </div>
  );
}
