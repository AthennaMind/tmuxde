import { useId, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, RotateCcw } from "lucide-react";
import type { ThemeEntry, ThemeScheme } from "@/protocol";
import type { DocumentIssue } from "@/features/settings/settingsSchema";
import type { CompiledScheme } from "@/features/theming/compileTheme";
import { formatColorReference } from "@/features/theming/palette";
import type { ThemeDraft } from "@/features/theming/themeDraft";
import { toHex, type Oklch } from "@/shared/color";
import { Button, ColorField, IconButton, IssueList } from "@/shared/ui/kit";
import { Slider } from "@/shared/ui/kit/Slider";
import { Swatch } from "@/shared/ui/kit/Swatch";
import type { BuilderLayout } from "./builderTypes";
import { inkOn, normalizeColorText, orderedPaletteKeys } from "./paletteEditing";
import { readRoleValue, roleLabel } from "./panelModel";
import { useThemeBuilderStore } from "./themeBuilderStore";

/** What every panel gets from the column. */
export interface PanelProps {
  layout: BuilderLayout;
  scheme: ThemeScheme;
  draft: ThemeDraft;
  /** The draft as typed. Empty text means unset. */
  theme: ThemeEntry;
  /** The draft clean and named, as it previews. */
  shown: ThemeEntry;
  compiled: CompiledScheme;
  /** The parent, for values unset fields inherit. */
  parent: CompiledScheme;
  issues: DocumentIssue[];
  themes: readonly ThemeEntry[];
  /** Change the draft through the store. Edits with one key inside 400 ms are one undo step. */
  edit: (change: (theme: ThemeEntry) => ThemeEntry, coalesceKey?: string) => void;
}

/** Help text under a heading or a field. */
export const panelHint = "text-ui-sm leading-5 text-text-muted text-pretty";

/** A heading inside a panel. */
export function PanelHeading({ children }: { children: ReactNode }) {
  return <h4 className="font-chrome text-ui-md font-medium text-text">{children}</h4>;
}

/** A panel's own problems, when it has any. */
export function PanelIssues({ issues }: { issues: readonly DocumentIssue[] }) {
  if (issues.length === 0) return null;
  return <IssueList issues={issues} />;
}

/** Says that a panel changes both themes of a linked pair. Nothing shows for one theme. */
export function PairWideNote() {
  const linked = useThemeBuilderStore((s) => s.linked);
  if (!linked) return null;
  return <p className={panelHint}>Changes here apply to both the dark and the light theme.</p>;
}

/** A small Reset for a value the theme sets itself. */
export function ResetValue({ label, onClick }: { label: string; onClick: () => void }) {
  return <IconButton size="sm" icon={RotateCcw} label={label} onClick={onClick} />;
}

/**
 * A color field that writes only parsed values. Text that does not parse
 * stays in the field and marks it invalid until it does, and goes once the
 * field is left. Empty text unsets.
 */
export function ColorText({
  label,
  hideLabel,
  value,
  inherited,
  onChange,
  issue,
  pickerLabel,
  className,
}: {
  label: ReactNode;
  hideLabel?: boolean;
  /** The value as stored. */
  value: string;
  /** Hex of what shows while unset. */
  inherited?: string;
  /** Normalized text, or empty to unset. */
  onChange: (text: string) => void;
  issue?: string;
  pickerLabel?: string;
  className?: string;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const text = typed ?? value;
  const bad = typed !== null && typed.trim() !== "" && normalizeColorText(typed) === null;
  return (
    <ColorField
      label={label}
      hideLabel={hideLabel}
      size="sm"
      value={text}
      inherited={inherited}
      pickerLabel={pickerLabel}
      error={
        bad ? "Not a color. Use hex, rgb(), hsl(), oklch() or a palette name like $accent." : issue
      }
      onChange={(next) => {
        setTyped(next);
        if (next.trim() === "") onChange("");
        else {
          const normal = normalizeColorText(next);
          if (normal !== null) onChange(normal);
        }
      }}
      onBlur={() => setTyped(null)}
      className={className}
    />
  );
}

export interface ColorRoleRowProps {
  /** Visible name of the value. */
  label: string;
  /** Key for reveals and the inspector, such as `surface.panel` or `terminal.red`. */
  token: string;
  /** The value as stored. Empty or undefined is unset. */
  value: string | undefined;
  /** Hex of the color that shows now. */
  shown: string | undefined;
  /** The palette merged over the parents. */
  palette: Readonly<Record<string, Oklch>>;
  /** Normalized text, or empty to unset. The key groups drags into one undo step. */
  onChange: (text: string, coalesceKey?: string) => void;
  /** A value that cannot be unset, such as a shadow color. */
  required?: boolean;
  hint?: ReactNode;
  issue?: string;
}

export interface ColorRoleEditorProps {
  /** Visible name of the value, for the labels of its controls. */
  label: string;
  /** Key of the value, such as `surface.panel`. Drags of one key make one undo step. */
  token: string;
  /** The value as stored. Empty or undefined is unset. */
  value: string | undefined;
  /** Hex the custom field shows while it is empty. */
  inherited: string | undefined;
  /** The palette merged over the parents. */
  palette: Readonly<Record<string, Oklch>>;
  /** Normalized text, or empty to unset. The key groups drags into one undo step. */
  onChange: (text: string, coalesceKey?: string) => void;
  /** A value that cannot be unset, such as a shadow color. */
  required?: boolean;
  /** Shown in place of the tiles while the palette is empty. */
  emptyPalette?: ReactNode;
}

/**
 * The remap of one color role: the palette as tiles, an alpha slider for a
 * palette color, and a field for a custom color. A panel row opens it, and
 * the inspector shows it under each token of the picked part.
 */
export function ColorRoleEditor({
  label,
  token,
  value,
  inherited,
  palette,
  onChange,
  required = false,
  emptyPalette,
}: ColorRoleEditorProps) {
  const role = readRoleValue(value);
  const keys = orderedPaletteKeys(palette);
  const alpha = role.kind === "palette" ? role.alpha : 100;
  return (
    // A container, so a narrow column such as the desktop inspector gets
    // three wider tiles. Roles rows keep four.
    <div className="@container space-y-3">
      {keys.length > 0 ? (
        <div
          role="group"
          aria-label={`Palette color of ${label}`}
          className="grid grid-cols-3 gap-1.5 @2xs:grid-cols-4"
        >
          {keys.map((key) => (
            <Swatch
              key={key}
              size="tile"
              color={toHex(palette[key]!, palette[key]!.alpha < 1)}
              textColor={inkOn(palette[key]!)}
              label={`$${key}`}
              // A tile can cut a long key. The tooltip shows all of it.
              title={`$${key}`}
              selected={role.kind === "palette" && role.key === key}
              onClick={() => onChange(formatColorReference(key, alpha))}
              className="w-full"
            >
              {key}
            </Swatch>
          ))}
        </div>
      ) : (
        (emptyPalette ?? (
          <p className={panelHint}>The palette is empty. Add colors in the Palette panel.</p>
        ))
      )}
      {role.kind === "palette" && (
        <Slider
          label={
            <>
              Alpha of ${role.key}
              <span className="sr-only">, {label}</span>
            </>
          }
          value={role.alpha}
          min={0}
          max={100}
          step={1}
          format={(percent) => `${Math.round(percent)}%`}
          onValueChange={(percent) =>
            onChange(formatColorReference(role.key, percent), `role:${token}:alpha`)
          }
        />
      )}
      <ColorText
        label={
          <>
            Custom color<span className="sr-only"> of {label}</span>
          </>
        }
        value={role.kind === "custom" ? role.text : ""}
        inherited={inherited}
        pickerLabel={`${label} picker`}
        onChange={(text) => {
          if (text === "" && required) return;
          onChange(text, `role:${token}:custom`);
        }}
      />
    </div>
  );
}

/**
 * One color role: a palette color with alpha, or a custom color. The row
 * shows the color in effect, and what sets it. Open, it shows the
 * `ColorRoleEditor`. An unset value shows what it inherits.
 */
export function ColorRoleRow({
  label,
  token,
  value,
  shown,
  palette,
  onChange,
  required = false,
  hint,
  issue,
}: ColorRoleRowProps) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const role = readRoleValue(value);
  return (
    <div data-builder-token={token} className="min-w-0">
      <div className="flex items-center gap-1.5">
        <Swatch color={shown ?? null} label={label} size="sm" inherited={role.kind === "unset"} />
        <Button
          variant="ghost"
          size="sm"
          justify="start"
          icon={open ? ChevronDown : ChevronRight}
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={() => setOpen(!open)}
          className="min-w-0 flex-1"
        >
          <span className="min-w-0 flex-1 truncate text-start">{label}</span>
          <span className="max-w-[45%] shrink-0 truncate font-mono text-ui-sm text-text-muted">
            {roleLabel(role)}
            {role.kind === "unset" && shown ? ` ${shown}` : ""}
          </span>
        </Button>
        {!required && role.kind !== "unset" && (
          <ResetValue label={`Reset ${label}`} onClick={() => onChange("")} />
        )}
      </div>
      {issue && (
        <p role="alert" className="ps-7 text-ui-sm text-signal-failed">
          {issue}
        </p>
      )}
      {open && (
        <div id={panelId} className="space-y-3 pt-2 pb-3 ps-7">
          {hint && <p className={panelHint}>{hint}</p>}
          <ColorRoleEditor
            label={label}
            token={token}
            value={value}
            inherited={shown}
            palette={palette}
            onChange={onChange}
            required={required}
          />
        </div>
      )}
    </div>
  );
}
