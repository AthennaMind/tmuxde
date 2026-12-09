import { useId, useState } from "react";
import {
  THEME_FONT_SIZE_MAX,
  THEME_FONT_SIZE_MIN,
  THEME_LETTER_SPACING_MAX,
  THEME_LETTER_SPACING_MIN,
  THEME_LINE_HEIGHT_MAX,
  THEME_LINE_HEIGHT_MIN,
  type ThemeEntry,
  type ThemeFontWeight,
} from "@/protocol";
import { fontByFamily, type FontSurface } from "@/shared/fontCatalog";
import type { ThemeSettingKey } from "@/features/settings/settingsBridge";
import { useThemeSettingSources } from "@/features/settings/useThemeSettingSources";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { DEFAULT_FONT_STACKS } from "@/features/theming/compileTheme";
import { issueAt, withFont, type ThemeFontFields } from "@/features/theming/themeEditing";
import { FONT_SURFACE_FIELDS, type CompiledFont } from "@/features/theming/typography";
import { Button, SegmentedControl, Select, TextInput, toast } from "@/shared/ui/kit";
import { Disclosure } from "@/shared/ui/kit/Disclosure";
import { Slider } from "@/shared/ui/kit/Slider";
import { FontPicker } from "@/features/fonts/FontPicker";
import { leadFamily } from "@/features/fonts/fontChoices";
import {
  PairWideNote,
  PanelIssues,
  ResetValue,
  panelHint,
  type PanelProps,
} from "./BuilderPanelFields";
import {
  FEATURE_LIMIT,
  capFeatures,
  featureValue,
  pickFamily,
  setFamilyText,
  setFeature,
  weightChoices,
  weightName,
} from "./fontPicking";
import { panelIssues } from "./panelModel";
import { AUTO_START, unsetFont } from "./typographyDefaults";

const SURFACES: readonly {
  surface: FontSurface;
  label: string;
  font: string;
  hint: string;
}[] = [
  {
    surface: "chrome",
    label: "Interface",
    font: "Interface font",
    hint: "Titles, labels, buttons, tabs and the sidebar.",
  },
  { surface: "sans", label: "Reading", font: "Reading font", hint: "Help text and other prose." },
  { surface: "code", label: "Code", font: "Code font", hint: "Files, diffs and the editor." },
  { surface: "terminal", label: "Terminal", font: "Terminal font", hint: "Terminal text." },
];

/** Text settings a user can set, which then win over the theme on this device. */
const SETTINGS: Readonly<
  Record<FontSurface, Partial<Record<keyof CompiledFont, ThemeSettingKey>>>
> = {
  chrome: { family: "appearance.fontFamily" },
  sans: { family: "appearance.fontFamily" },
  code: {
    family: "editor.fontFamily",
    weight: "editor.fontWeight",
    lineHeight: "editor.lineHeight",
    letterSpacing: "editor.letterSpacing",
    ligatures: "editor.ligatures",
  },
  terminal: {
    family: "terminal.fontFamily",
    size: "terminal.fontSize",
    weight: "terminal.fontWeight",
    boldWeight: "terminal.boldWeight",
    lineHeight: "terminal.lineHeight",
    letterSpacing: "terminal.letterSpacing",
  },
};

const CUSTOM_WINS = "Your own Text setting wins on this device.";

/**
 * Typography per surface: the font, its weight, size, line height,
 * letter spacing, ligatures and OpenType features. Unset values come from
 * the parent theme, else what the app draws without one, see `unsetFont`.
 * Picking a font writes its features
 * too, so another face's defaults never leak. A linked pair takes each
 * change on both sides.
 */
export function BuilderPanelTypography(props: PanelProps) {
  const [open, setOpen] = useState<ReadonlySet<FontSurface>>(() => new Set(["chrome"]));
  return (
    <div className="space-y-2">
      <PanelIssues issues={panelIssues(props.issues, "typography")} />
      <PairWideNote />
      <div className="-mx-2">
        {SURFACES.map((entry) => (
          <Disclosure
            key={entry.surface}
            variant="group"
            level={4}
            title={entry.label}
            open={open.has(entry.surface)}
            onOpenChange={(next) =>
              setOpen((current) => {
                const updated = new Set(current);
                if (next) updated.add(entry.surface);
                else updated.delete(entry.surface);
                return updated;
              })
            }
          >
            <SurfaceFonts {...props} {...entry} />
          </Disclosure>
        ))}
      </div>
    </div>
  );
}

/** One surface's rows. Exported for tests, since the panel opens only Interface at first. */
export function SurfaceFonts({
  theme,
  compiled,
  parent,
  issues,
  edit,
  surface,
  font: fontLabel,
  hint,
}: PanelProps & { surface: FontSurface; font: string; hint: string }) {
  const sources = useThemeSettingSources();
  const codeZoom = useTerminalStore((s) => s.codeZoom);
  const ligaturesId = useId();
  const ligaturesNoteId = useId();
  const familyNoteId = useId();
  const own = (theme.fonts?.[surface] ?? {}) as ThemeFontFields;
  const from = parent.fonts[surface];
  const fields = FONT_SURFACE_FIELDS[surface];
  const takes = (field: keyof CompiledFont) => fields.includes(field);
  const set = <K extends keyof ThemeFontFields>(
    field: K,
    value: ThemeFontFields[K] | undefined,
    coalesce = false,
  ) =>
    edit(
      (current) => withFont(current, surface, field, value),
      coalesce ? `font:${surface}:${field}` : undefined,
    );
  const custom = (field: keyof CompiledFont) => {
    const key = SETTINGS[surface][field];
    return key !== undefined && sources[key] === "custom";
  };
  const note = (field: keyof CompiledFont, ...texts: (string | undefined)[]) =>
    [custom(field) ? CUSTOM_WINS : null, ...texts].filter(Boolean).join(" ") || undefined;
  // File and diff text size scales code text on this device, and the scene shows it so.
  const zoomNote =
    surface === "code" && codeZoom !== 1
      ? `File and diff text size draws it at ${String(Math.round(codeZoom * 100))}% on this device.`
      : undefined;
  // The list in effect now. Chrome falls back to the code face, as the compile does.
  const shownFamily =
    compiled.fonts[surface].family ??
    (surface === "chrome" ? compiled.fonts.code.family : undefined) ??
    DEFAULT_FONT_STACKS[surface === "chrome" ? "code" : surface];
  const family = leadFamily(own.family) ?? leadFamily(shownFamily);

  // What applies now: the theme's own value, else its parents', else what the app draws.
  const unset = unsetFont(surface);
  const weight = own.weight ?? from.weight ?? unset.weight;
  const boldWeight = own.boldWeight ?? from.boldWeight ?? unset.boldWeight;
  // Null is Auto: each view picks its own.
  const size = own.size ?? from.size ?? unset.size;
  const lineHeight = own.lineHeight ?? from.lineHeight ?? unset.lineHeight;
  const letterSpacing = own.letterSpacing ?? from.letterSpacing ?? unset.letterSpacing;

  return (
    <div className="space-y-4">
      <p className={panelHint}>{hint}</p>
      <FontPicker
        surface={surface}
        label={fontLabel}
        value={own.family ?? ""}
        shown={shownFamily}
        describedBy={custom("family") ? familyNoteId : undefined}
        issue={issueAt(issues, `fonts.${surface}.family`)}
        onChange={(list, picked) => {
          if (picked !== null) {
            edit((current: ThemeEntry) => pickFamily(current, surface, picked) ?? current);
          } else {
            edit((current) => setFamilyText(current, surface, list), `font:${surface}:family`);
          }
        }}
      />
      {custom("family") && (
        <p id={familyNoteId} className={panelHint}>
          {CUSTOM_WINS}
        </p>
      )}
      <WeightRow
        label="Weight"
        value={own.weight}
        shown={weight}
        family={family}
        hint={note("weight")}
        onChange={(value) => set("weight", value)}
      />
      {takes("boldWeight") && (
        <WeightRow
          label="Bold weight"
          value={own.boldWeight}
          shown={boldWeight}
          family={family}
          hint={note("boldWeight")}
          onChange={(value) => set("boldWeight", value)}
        />
      )}
      {takes("size") && (
        <NumberRow
          label="Size"
          value={size ?? AUTO_START.size}
          auto={size === null}
          own={own.size !== undefined}
          min={THEME_FONT_SIZE_MIN}
          max={THEME_FONT_SIZE_MAX}
          step={0.5}
          format={(value) => `${value}px`}
          hint={note(
            "size",
            size === null
              ? "Unset. Each view keeps its own size."
              : own.size === undefined && surface === "terminal" && from.size === undefined
                ? "Unset. Each device keeps its own size."
                : undefined,
            zoomNote,
          )}
          onChange={(value) => set("size", value, true)}
          onReset={() => set("size", undefined)}
        />
      )}
      {takes("lineHeight") && (
        <NumberRow
          label="Line height"
          value={lineHeight ?? AUTO_START.lineHeight}
          auto={lineHeight === null}
          own={own.lineHeight !== undefined}
          min={THEME_LINE_HEIGHT_MIN}
          max={THEME_LINE_HEIGHT_MAX}
          step={0.01}
          format={(value) => value.toFixed(2)}
          hint={note("lineHeight", lineHeight === null ? "Auto lets each view pick." : undefined)}
          onChange={(value) => set("lineHeight", Math.round(value * 1000) / 1000, true)}
          onReset={() => set("lineHeight", undefined)}
        />
      )}
      <NumberRow
        label="Letter spacing"
        value={letterSpacing}
        own={own.letterSpacing !== undefined}
        min={THEME_LETTER_SPACING_MIN}
        max={THEME_LETTER_SPACING_MAX}
        step={0.005}
        format={(value) => `${(Math.round(value * 1000) / 1000).toFixed(3)}em`}
        hint={note("letterSpacing")}
        onChange={(value) => set("letterSpacing", Math.round(value * 1000) / 1000, true)}
        onReset={() => set("letterSpacing", undefined)}
      />
      {takes("ligatures") && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span id={ligaturesId} className="font-chrome text-ui-md font-medium text-text">
            Ligatures
          </span>
          <SegmentedControl
            aria-labelledby={ligaturesId}
            aria-describedby={custom("ligatures") ? ligaturesNoteId : undefined}
            value={own.ligatures === undefined ? "inherit" : own.ligatures ? "on" : "off"}
            onChange={(value) => set("ligatures", value === "inherit" ? undefined : value === "on")}
            options={[
              { value: "inherit", label: "Inherit" },
              { value: "on", label: "On" },
              { value: "off", label: "Off" },
            ]}
          />
          {custom("ligatures") && (
            <p id={ligaturesNoteId} className={`${panelHint} basis-full`}>
              {CUSTOM_WINS}
            </p>
          )}
        </div>
      )}
      {takes("features") && (
        <FeaturePicker
          surface={surface}
          family={family}
          own={own.features}
          inherited={from.features}
          onChange={(features) => set("features", features)}
        />
      )}
    </div>
  );
}

function WeightRow({
  label,
  value,
  shown,
  family,
  hint,
  onChange,
}: {
  label: string;
  value: ThemeFontWeight | undefined;
  /** The weight Inherit gives. Null while each element keeps its own. */
  shown: ThemeFontWeight | null;
  family: string | null;
  hint?: string;
  onChange: (value: ThemeFontWeight | undefined) => void;
}) {
  const choices = weightChoices(family);
  const options = [
    {
      value: "inherit",
      label: `Inherit, ${shown === null ? "as each element sets it" : `${weightName(shown)} ${shown}`}`,
    },
    ...choices.map((choice) => ({
      value: String(choice.value),
      label: choice.native
        ? `${choice.label} ${choice.value}`
        : `${choice.label} ${choice.value}, drawn by the browser`,
    })),
  ];
  return (
    <div className="flex flex-col gap-1.5">
      <span className="font-chrome text-ui-md font-medium text-text">{label}</span>
      <Select
        aria-label={label}
        size="sm"
        value={value === undefined ? "inherit" : String(value)}
        onValueChange={(next) =>
          onChange(next === "inherit" ? undefined : (Number(next) as ThemeFontWeight))
        }
        options={options}
      />
      {hint && <p className={panelHint}>{hint}</p>}
    </div>
  );
}

function NumberRow({
  label,
  value,
  auto = false,
  own,
  min,
  max,
  step,
  format,
  hint,
  onChange,
  onReset,
}: {
  label: string;
  /** Where the thumb sits: the value in effect, else where Auto starts. */
  value: number;
  /** No single value applies. Shows Auto, and a first move starts at `value`. */
  auto?: boolean;
  /** The theme sets it itself. */
  own: boolean;
  min: number;
  max: number;
  step: number;
  format: (value: number) => string;
  hint?: string;
  onChange: (value: number) => void;
  onReset: () => void;
}) {
  return (
    <div className="flex items-end gap-1">
      <Slider
        label={own ? label : `${label}, inherited`}
        value={value}
        min={min}
        max={max}
        step={step}
        format={auto ? () => "Auto" : format}
        hint={hint}
        onValueChange={onChange}
        className="min-w-0 flex-1"
      />
      {own && <ResetValue label={`Reset ${label.toLowerCase()}`} onClick={onReset} />}
    </div>
  );
}

/**
 * OpenType features of the surface's font: the named ones the catalog
 * lists for it, and any other tags. At most 16. An empty list turns off
 * the surface's default features. Inherit takes the parent's list.
 */
function FeaturePicker({
  surface,
  family,
  own,
  inherited,
  onChange,
}: {
  surface: FontSurface;
  family: string | null;
  own: readonly string[] | undefined;
  inherited: readonly string[] | undefined;
  onChange: (features: string[] | undefined) => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const offered = family ? (fontByFamily(family)?.features ?? []) : [];
  const list = own ?? [];
  const full = list.length >= FEATURE_LIMIT;
  const offeredTags = new Set(offered.map((feature) => feature.tag));
  const others = list.filter((text) => !offeredTags.has(text.split("=")[0]!));
  const otherText = typed ?? others.join(" ");

  const set = (tag: string, value: number) => {
    const next = setFeature(list, tag, value);
    if (next === null) {
      toast.warning(`A font takes at most ${FEATURE_LIMIT} features. Turn one off first.`);
      return;
    }
    onChange(next);
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-chrome text-ui-md font-medium text-text">Features</span>
        <span className={panelHint}>
          {own === undefined
            ? `Inherited: ${inherited && inherited.length > 0 ? inherited.join(", ") : "the default set"}`
            : `${list.length} of ${FEATURE_LIMIT}`}
        </span>
      </div>
      {offered.length > 0 ? (
        <div role="group" aria-label={`Features of ${family}`} className="flex flex-wrap gap-1.5">
          {offered.map((feature) => {
            const value = featureValue(list, feature.tag);
            if (feature.max && feature.max > 1) {
              return (
                <Select
                  key={feature.tag}
                  aria-label={`${feature.label}, ${feature.tag}`}
                  size="sm"
                  className="w-44 max-w-full"
                  value={String(value)}
                  onValueChange={(next) => set(feature.tag, Number(next))}
                  options={[
                    { value: "0", label: `${feature.label}: off` },
                    ...Array.from({ length: feature.max }, (_, index) => ({
                      value: String(index + 1),
                      label: `${feature.label}: ${index + 1}`,
                    })),
                  ]}
                />
              );
            }
            return (
              <Button
                key={feature.tag}
                size="sm"
                variant="secondary"
                aria-pressed={value > 0}
                disabled={value === 0 && full}
                title={feature.tag}
                onClick={() => set(feature.tag, value > 0 ? 0 : 1)}
              >
                {feature.label}
              </Button>
            );
          })}
        </div>
      ) : (
        <p className={panelHint}>
          {family
            ? `The catalog lists no named features for ${family}.`
            : "Pick a font to see its features."}
        </p>
      )}
      <TextInput
        label="Other tags"
        size="sm"
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        placeholder="ss01 cv02=3"
        hint="OpenType tags, four letters or digits each, such as zero or cv02=3."
        value={otherText}
        onChange={(event) => {
          const text = event.target.value;
          setTyped(text);
          const parts = text.split(/[\s,]+/).filter(Boolean);
          const parsed = capFeatures(parts);
          if (parsed.length !== parts.length) return;
          const named = list.filter((entry) => offeredTags.has(entry.split("=")[0]!));
          onChange(capFeatures([...named, ...parsed]));
        }}
        onBlur={() => setTyped(null)}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="ghost"
          disabled={own !== undefined && own.length === 0}
          onClick={() => onChange([])}
        >
          None
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={own === undefined}
          onClick={() => onChange(undefined)}
        >
          Inherit
        </Button>
      </div>
      <p className={panelHint}>
        {surface === "code"
          ? "None turns off the slashed zero and other defaults of the code face."
          : "None turns off the default features of the interface faces."}
      </p>
    </div>
  );
}
