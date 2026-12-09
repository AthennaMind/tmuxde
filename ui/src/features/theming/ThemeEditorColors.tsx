import { useMemo, useState } from "react";
import { Badge, Button } from "@/shared/ui/kit";
import { SettingsSection, settingsHint, settingsName } from "@/features/settings/SettingsRows";
import { contrastReport, formatRatio, pairRatio, type ContrastRow } from "./contrastReport";
import { DraftColorField, EditorDisclosure, type EditorSectionProps } from "./ThemeEditorFields";
import { compileWithout, issueAt, tokenFieldId, withColor } from "./themeEditing";
import { THEME_TOKENS, TOKEN_GROUPS, type TokenGroupId } from "./tokenRegistry";

const SEEDS = [
  {
    key: "background",
    label: "Background",
    hint: "Surfaces and lines are made from it.",
    token: "surface.base",
  },
  {
    key: "foreground",
    label: "Foreground",
    hint: "Text steps from it toward the background.",
    token: "text",
  },
  {
    key: "accent",
    label: "Accent",
    hint: "The brand fill. Brand text is adjusted until it reads.",
    token: "brand.fill",
  },
] as const;

/** Body text and brand text on the page, the two pairs seeds move most. */
const QUICK_PAIRS = [
  { foreground: "text", label: "Text on background" },
  { foreground: "brand", label: "Brand on background" },
] as const;

/** WCAG AA for body text. */
const AA_NORMAL = 4.5;

function PassBadge({ pass }: { pass: boolean }) {
  return (
    <Badge size="sm" tone={pass ? "neutral" : "warning"}>
      {pass ? "Pass" : "Low"}
    </Badge>
  );
}

/** Three seed colors that make a whole theme, with a word on how they read. */
export function QuickSection({ theme, edit, compiled, parent, issues }: EditorSectionProps) {
  return (
    <SettingsSection
      title="Quick colors"
      description="Three seeds make a whole theme. Tokens you set below win over them."
    >
      <div className="grid gap-x-4 gap-y-3 px-4 py-3 @lg:grid-cols-3">
        {SEEDS.map((seed) => (
          <DraftColorField
            key={seed.key}
            label={seed.label}
            hint={seed.hint}
            value={theme.seeds?.[seed.key] ?? ""}
            inherited={parent.hex[seed.token]}
            onChange={(value) => edit((current) => withColor(current, "seeds", seed.key, value))}
            onReset={() => edit((current) => withColor(current, "seeds", seed.key, ""))}
            resetLabel={`Reset ${seed.label}`}
            issue={issueAt(issues, `seeds.${seed.key}`)}
          />
        ))}
      </div>
      <ul className="space-y-1.5 px-4 py-3">
        {QUICK_PAIRS.map((pair) => {
          const ratio = pairRatio(compiled.colors, pair.foreground, "surface.base");
          if (ratio === null) return null;
          return (
            <li key={pair.foreground} className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className={settingsName}>{pair.label}</span>
              <span className={settingsHint}>
                {formatRatio(ratio)}, needs {AA_NORMAL}:1.
              </span>
              <PassBadge pass={ratio >= AA_NORMAL} />
            </li>
          );
        })}
      </ul>
    </SettingsSection>
  );
}

/**
 * Every pair of the contrast list with its ratio. Problems show first.
 * Each pair jumps to its text or mark token.
 */
export function ContrastSection({
  compiled,
  onJump,
}: Pick<EditorSectionProps, "compiled"> & { onJump: (key: string) => void }) {
  const report = useMemo(() => contrastReport(compiled.colors), [compiled]);
  const [all, setAll] = useState(false);
  const rows = all ? report.rows : report.rows.filter((row) => !row.pass);
  const total = report.rows.length;
  const description =
    report.failing === 0
      ? `All ${total} pairs reach their floor. Text needs 4.5:1. Hints, rings and lanes need 3:1.`
      : `${report.failing} of ${total} pairs are under their floor. You can still save. Text needs 4.5:1. Hints, rings and lanes need 3:1.`;

  return (
    <SettingsSection
      title="Contrast"
      description={description}
      action={
        <Button size="sm" variant="ghost" aria-pressed={all} onClick={() => setAll(!all)}>
          Show all pairs
        </Button>
      }
    >
      {rows.length > 0 &&
        rows.map((row) => (
          <ContrastLine
            key={`${row.foreground}:${row.background}`}
            row={row}
            hex={compiled.hex}
            onJump={onJump}
          />
        ))}
    </SettingsSection>
  );
}

function ContrastLine({
  row,
  hex,
  onJump,
}: {
  row: ContrastRow;
  hex: Readonly<Record<string, string>>;
  onJump: (key: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
      <span
        aria-hidden
        className="flex h-row w-10 shrink-0 items-center justify-center rounded-control border border-line font-chrome text-ui-md font-medium"
        // The compile's own hex, never text from a theme file.
        style={{ color: hex[row.foreground], backgroundColor: hex[row.background] }}
      >
        Aa
      </span>
      <div className="min-w-0 flex-1 basis-40">
        <p className={settingsName}>
          {row.foregroundLabel} on {row.backgroundLabel}
        </p>
        <p className={settingsHint}>
          {formatRatio(row.ratio)}, needs {row.minimum}:1
        </p>
      </div>
      <PassBadge pass={row.pass} />
      <Button
        size="sm"
        variant="ghost"
        aria-label={`Go to ${row.foregroundLabel}`}
        onClick={() => onJump(row.foreground)}
      >
        Go to
      </Button>
    </div>
  );
}

const TOKEN_GROUP_LIST = TOKEN_GROUPS.filter((group) => group.id !== "elevation");

/**
 * Every color token by registry group. Each group opens on its own, and
 * only open groups render their fields. An unset token shows what applies:
 * the seeds, then the parent theme.
 */
export function TokensSection({
  theme,
  edit,
  shown,
  themes,
  issues,
  open,
  onOpenChange,
  fieldPrefix,
}: EditorSectionProps & {
  open: ReadonlySet<TokenGroupId>;
  onOpenChange: (group: TokenGroupId, open: boolean) => void;
  /** Prefix of field ids, see `tokenFieldId`. */
  fieldPrefix: string;
}) {
  const anyOpen = open.size > 0;
  const inherited = useMemo(
    () => (anyOpen ? compileWithout(themes, shown, ["colors"]) : null),
    [anyOpen, themes, shown],
  );

  return (
    <SettingsSection
      title="Tokens"
      description="Every color of the app, by group. A token you set wins over the seeds and the theme it extends."
    >
      {TOKEN_GROUP_LIST.map((group) => {
        const tokens = THEME_TOKENS.filter(
          (token) => token.group === group.id && token.kind === "color",
        );
        const count = tokens.filter((token) => theme.colors?.[token.key]?.trim()).length;
        return (
          <EditorDisclosure
            key={group.id}
            label={group.label}
            hint={group.description}
            badge={count > 0 ? `${count} set` : undefined}
            open={open.has(group.id)}
            onOpenChange={(next) => onOpenChange(group.id, next)}
          >
            <div className="grid gap-x-4 gap-y-3 @lg:grid-cols-2">
              {tokens.map((token) => (
                <DraftColorField
                  key={token.key}
                  id={tokenFieldId(fieldPrefix, token.key)}
                  label={token.label}
                  hint={
                    <>
                      <code className="font-mono">{token.key}</code>. {token.description}
                    </>
                  }
                  pickerLabel={`${token.key} picker`}
                  value={theme.colors?.[token.key] ?? ""}
                  inherited={inherited?.hex[token.key]}
                  onChange={(value) =>
                    edit((current) => withColor(current, "colors", token.key, value))
                  }
                  onReset={() => edit((current) => withColor(current, "colors", token.key, ""))}
                  resetLabel={`Reset ${token.label}`}
                  issue={issueAt(issues, `colors.${token.key}`)}
                />
              ))}
            </div>
          </EditorDisclosure>
        );
      })}
    </SettingsSection>
  );
}
