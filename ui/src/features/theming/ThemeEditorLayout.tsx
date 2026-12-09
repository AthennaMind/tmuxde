import { useState, useSyncExternalStore } from "react";
import { Plus, Trash2 } from "lucide-react";
import {
  THEME_BORDER_WIDTHS,
  THEME_FOCUS_WIDTH_MAX,
  THEME_FOCUS_WIDTH_MIN,
  THEME_RADIUS_MAX,
  THEME_RADIUS_MIN,
  THEME_SHADOW_LAYERS_MAX,
  THEME_UI_SCALE_MAX,
  THEME_UI_SCALE_MIN,
  type ThemeDensity,
  type ThemeFontWeight,
  type ThemeShadowLayer,
} from "@/protocol";
import { Button, IconButton, SegmentedControl, Stepper, TextInput } from "@/shared/ui/kit";
import {
  getThemeFontSources,
  subscribeThemeFontSources,
  type ThemeFontSettingKey,
} from "@/features/settings/settingsBridge";
import {
  HintLead,
  SettingsRow,
  SettingsSection,
  settingsHint,
  settingsName,
} from "@/features/settings/SettingsRows";
import { DEFAULT_FONT_STACKS } from "./compileTheme";
import { fontListReport, isFontAvailable } from "./fontAvailability";
import {
  DraftColorField,
  IntegerInput,
  ResetButton,
  type EditorSectionProps,
} from "./ThemeEditorFields";
import {
  issueAt,
  withFont,
  withLayout,
  withShadow,
  type FontSurfaceKey,
  type ShadowName,
} from "./themeEditing";

/** Weight the Text settings default to when neither the theme nor the user sets one. */
const DEFAULT_WEIGHT: ThemeFontWeight = 600;

const WEIGHTS: readonly { value: ThemeFontWeight; label: string }[] = [
  { value: 400, label: "Regular" },
  { value: 500, label: "Medium" },
  { value: 600, label: "Semibold" },
  { value: 700, label: "Bold" },
];

const WEIGHT_NAMES: Readonly<Record<ThemeFontWeight, string>> = {
  100: "Thin",
  200: "Extra light",
  300: "Light",
  400: "Regular",
  500: "Medium",
  600: "Semibold",
  700: "Bold",
  800: "Extra bold",
  900: "Black",
};

/** The four common weights, and the weight in effect when it is another one. */
function weightOptions(current: ThemeFontWeight) {
  const list = WEIGHTS.some((weight) => weight.value === current)
    ? WEIGHTS
    : [...WEIGHTS, { value: current, label: WEIGHT_NAMES[current] }].sort(
        (a, b) => a.value - b.value,
      );
  return list.map((weight) => ({
    value: weight.value,
    label: weight.label,
    mono: true,
    style: { fontWeight: weight.value },
  }));
}

const FAMILIES: readonly {
  key: FontSurfaceKey;
  label: string;
  hint: string;
  setting?: ThemeFontSettingKey;
}[] = [
  {
    key: "chrome",
    label: "Interface font",
    hint: "Titles, labels, buttons, tabs and the sidebar.",
  },
  { key: "sans", label: "Reading font", hint: "Help text and other prose." },
  { key: "code", label: "Code font", hint: "Files, diffs and the editor." },
  {
    key: "terminal",
    label: "Terminal font",
    hint: "Terminal text.",
    setting: "terminal.fontFamily",
  },
];

const WEIGHT_ROWS: readonly {
  key: "code" | "terminal";
  label: string;
  hint: string;
  setting: ThemeFontSettingKey;
}[] = [
  {
    key: "code",
    label: "Code weight",
    hint: "Files, diffs and the editor.",
    setting: "editor.fontWeight",
  },
  {
    key: "terminal",
    label: "Terminal weight",
    hint: "Terminal text.",
    setting: "terminal.fontWeight",
  },
];

/** Where each font setting comes from on this device. Renders only when one changes. */
function useFontSources() {
  return useSyncExternalStore(subscribeThemeFontSources, getThemeFontSources, getThemeFontSources);
}

/** Note for a row the user's own Text setting overrides on this device. */
const CUSTOM_WINS = "Your own Text setting wins on this device.";

/**
 * Font lists and weights. Each list is checked as it is typed, and the
 * names this device lacks are listed. Only installed or bundled fonts can
 * show.
 */
export function FontsSection({ theme, edit, parent, issues }: EditorSectionProps) {
  const sources = useFontSources();
  const inherited: Record<FontSurfaceKey, string> = {
    chrome:
      parent.fonts.chrome.family ??
      theme.fonts?.code?.family ??
      parent.fonts.code.family ??
      DEFAULT_FONT_STACKS.code,
    sans: parent.fonts.sans.family ?? DEFAULT_FONT_STACKS.sans,
    code: parent.fonts.code.family ?? DEFAULT_FONT_STACKS.code,
    terminal: parent.fonts.terminal.family ?? DEFAULT_FONT_STACKS.terminal,
  };

  return (
    <SettingsSection
      title="Fonts"
      description="Font names in order, separated by commas. The first one this device has shows."
    >
      {FAMILIES.map((family) => (
        <SettingsRow
          key={family.key}
          label={family.label}
          hint={
            family.setting && sources[family.setting] === "custom" ? (
              <HintLead lead={CUSTOM_WINS}>{family.hint}</HintLead>
            ) : (
              family.hint
            )
          }
          stacked
        >
          {(ids) => (
            <FontFamilyInput
              id={ids.controlId}
              hintId={ids.hintId}
              value={theme.fonts?.[family.key]?.family ?? ""}
              inherited={inherited[family.key]}
              issue={issueAt(issues, `fonts.${family.key}.family`)}
              onChange={(value) =>
                edit((current) => withFont(current, family.key, "family", value))
              }
            />
          )}
        </SettingsRow>
      ))}
      {WEIGHT_ROWS.map((row) => {
        const own = theme.fonts?.[row.key]?.weight;
        const from = parent.fonts[row.key].weight ?? DEFAULT_WEIGHT;
        const fromLabel = WEIGHT_NAMES[from];
        const hint =
          own === undefined ? `${row.hint} Now ${fromLabel}, from ${parent.name}.` : row.hint;
        return (
          <SettingsRow
            key={row.key}
            label={row.label}
            hint={
              sources[row.setting] === "custom" ? (
                <HintLead lead={CUSTOM_WINS}>{hint}</HintLead>
              ) : (
                hint
              )
            }
            textLabel
          >
            {(ids) => (
              <div className="flex flex-wrap items-center gap-2">
                <SegmentedControl
                  name={ids.controlId}
                  aria-labelledby={ids.labelId}
                  aria-describedby={ids.hintId}
                  value={own ?? from}
                  onChange={(weight) =>
                    edit((current) => withFont(current, row.key, "weight", weight))
                  }
                  options={weightOptions(own ?? from)}
                />
                {own !== undefined && (
                  <ResetButton
                    label={`Reset ${row.label}`}
                    onClick={() =>
                      edit((current) => withFont(current, row.key, "weight", undefined))
                    }
                  />
                )}
              </div>
            )}
          </SettingsRow>
        );
      })}
    </SettingsSection>
  );
}

/**
 * One font list. The theme takes the text as typed. A list that does not
 * read shows its problem once the field is left. Names this device lacks
 * are listed under it.
 */
function FontFamilyInput({
  id,
  hintId,
  value,
  inherited,
  issue,
  onChange,
}: {
  id: string;
  hintId: string | undefined;
  value: string;
  inherited: string;
  issue: string | undefined;
  onChange: (value: string) => void;
}) {
  const [left, setLeft] = useState(false);
  const report = fontListReport(value, isFontAvailable);
  const error = left ? (report.error ?? issue) : undefined;
  const statusId = `${id}-status`;
  const status = report.error
    ? null
    : report.missing.length > 0
      ? `Not on this device: ${report.missing.join(", ")}. The next font in the list shows.`
      : report.named
        ? "Every named font is on this device."
        : null;

  return (
    <div className="space-y-1">
      <TextInput
        id={id}
        aria-describedby={
          [hintId, status ? statusId : undefined].filter(Boolean).join(" ") || undefined
        }
        aria-invalid={error ? true : undefined}
        size="sm"
        className="w-full max-w-md"
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        maxLength={256}
        placeholder={inherited}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onBlur={() => setLeft(true)}
      />
      {error && (
        <p role="alert" className="text-ui-sm text-signal-failed">
          {error}
        </p>
      )}
      {status && (
        <p id={statusId} className={settingsHint}>
          {status}
        </p>
      )}
    </div>
  );
}

const DENSITIES: readonly { value: ThemeDensity; label: string }[] = [
  { value: "compact", label: "Compact" },
  { value: "default", label: "Default" },
  { value: "comfortable", label: "Comfortable" },
];

const BORDER_WIDTHS = THEME_BORDER_WIDTHS.map((width) => ({
  value: width,
  label: `${width}px`,
}));

const SCALE_STEP = 0.05;
const RADIUS_STEP = 0.1;

/** A stepper value on its step and in range. */
function stepped(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value * 100) / 100));
}

/**
 * Density, radius, border and focus widths and UI scale. Unset values come
 * from the theme it extends.
 */
export function LayoutSection({ theme, edit, parent }: EditorSectionProps) {
  const density = theme.layout?.density;
  const radius = theme.layout?.radius;
  const borderWidth = theme.layout?.borderWidth;
  const focusWidth = theme.layout?.focusWidth;
  const scale = theme.layout?.uiScale;
  const shownScale = scale ?? parent.layout.uiScale;
  const shownRadius = radius ?? parent.layout.radius;
  const shownFocus = focusWidth ?? parent.layout.focusWidth;
  const from = `From ${parent.name}.`;

  return (
    <SettingsSection title="Layout">
      <SettingsRow
        label="Density"
        hint={`${density === undefined ? `${from} ` : ""}Compact applies only with a mouse or trackpad. Touch targets stay 44px.`}
        textLabel
      >
        {(ids) => (
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl
              name={ids.controlId}
              aria-labelledby={ids.labelId}
              aria-describedby={ids.hintId}
              value={density ?? parent.layout.density}
              onChange={(value) => edit((current) => withLayout(current, "density", value))}
              options={DENSITIES}
            />
            {density !== undefined && (
              <ResetButton
                label="Reset density"
                onClick={() => edit((current) => withLayout(current, "density", undefined))}
              />
            )}
          </div>
        )}
      </SettingsRow>
      <SettingsRow
        label="Corners"
        hint={`${radius === undefined ? `${from} ` : ""}Radius of rows, buttons, fields and panels. 0% is square.`}
        textLabel
      >
        {(ids) => (
          <div className="flex flex-wrap items-center gap-2">
            <Stepper
              aria-labelledby={ids.labelId}
              aria-describedby={ids.hintId}
              noun="corner radius"
              value={shownRadius}
              display={`${Math.round(shownRadius * 100)}%`}
              min={THEME_RADIUS_MIN}
              max={THEME_RADIUS_MAX}
              step={RADIUS_STEP}
              onChange={(value) =>
                edit((current) =>
                  withLayout(current, "radius", stepped(value, THEME_RADIUS_MIN, THEME_RADIUS_MAX)),
                )
              }
            />
            {radius !== undefined && (
              <ResetButton
                label="Reset corners"
                onClick={() => edit((current) => withLayout(current, "radius", undefined))}
              />
            )}
          </div>
        )}
      </SettingsRow>
      <SettingsRow
        label="Border width"
        hint={`${borderWidth === undefined ? `${from} ` : ""}Width of every line and border.`}
        textLabel
      >
        {(ids) => (
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl
              name={ids.controlId}
              aria-labelledby={ids.labelId}
              aria-describedby={ids.hintId}
              value={borderWidth ?? parent.layout.borderWidth}
              onChange={(value) => edit((current) => withLayout(current, "borderWidth", value))}
              options={BORDER_WIDTHS}
            />
            {borderWidth !== undefined && (
              <ResetButton
                label="Reset border width"
                onClick={() => edit((current) => withLayout(current, "borderWidth", undefined))}
              />
            )}
          </div>
        )}
      </SettingsRow>
      <SettingsRow
        label="Focus width"
        hint={`${focusWidth === undefined ? `${from} ` : ""}Width of the keyboard focus outline.`}
        textLabel
      >
        {(ids) => (
          <div className="flex flex-wrap items-center gap-2">
            <Stepper
              aria-labelledby={ids.labelId}
              aria-describedby={ids.hintId}
              noun="focus width"
              value={shownFocus}
              display={`${shownFocus}px`}
              min={THEME_FOCUS_WIDTH_MIN}
              max={THEME_FOCUS_WIDTH_MAX}
              step={1}
              onChange={(value) =>
                edit((current) =>
                  withLayout(
                    current,
                    "focusWidth",
                    Math.round(stepped(value, THEME_FOCUS_WIDTH_MIN, THEME_FOCUS_WIDTH_MAX)),
                  ),
                )
              }
            />
            {focusWidth !== undefined && (
              <ResetButton
                label="Reset focus width"
                onClick={() => edit((current) => withLayout(current, "focusWidth", undefined))}
              />
            )}
          </div>
        )}
      </SettingsRow>
      <SettingsRow
        label="UI scale"
        hint={`${scale === undefined ? `${from} ` : ""}Size of interface text. Fields on a phone keep 16px text.`}
        textLabel
      >
        {(ids) => (
          <div className="flex flex-wrap items-center gap-2">
            <Stepper
              aria-labelledby={ids.labelId}
              aria-describedby={ids.hintId}
              noun="UI scale"
              value={shownScale}
              display={`${Math.round(shownScale * 100)}%`}
              min={THEME_UI_SCALE_MIN}
              max={THEME_UI_SCALE_MAX}
              step={SCALE_STEP}
              onChange={(value) =>
                edit((current) =>
                  withLayout(
                    current,
                    "uiScale",
                    stepped(value, THEME_UI_SCALE_MIN, THEME_UI_SCALE_MAX),
                  ),
                )
              }
            />
            {scale !== undefined && (
              <ResetButton
                label="Reset UI scale"
                onClick={() => edit((current) => withLayout(current, "uiScale", undefined))}
              />
            )}
          </div>
        )}
      </SettingsRow>
    </SettingsSection>
  );
}

const SHADOWS: readonly { name: ShadowName; label: string; hint: string; cssVar: string }[] = [
  {
    name: "ambient",
    label: "Ambient shadow",
    hint: "Soft shadow under cards.",
    cssVar: "--shadow-ambient",
  },
  {
    name: "float",
    label: "Float shadow",
    hint: "Deep shadow under menus and dialogs.",
    cssVar: "--shadow-float",
  },
];

const NEW_LAYER: ThemeShadowLayer = { x: 0, y: 8, blur: 24, spread: -8, color: "#00000066" };

/** Ambient and float shadows as layers of offsets, blur, spread and color. */
export function ShadowsSection({ theme, edit, compiled, parent, issues }: EditorSectionProps) {
  return (
    <SettingsSection
      title="Shadows"
      description="Each shadow is up to four layers. An empty list draws no shadow."
    >
      {SHADOWS.map((shadow) => {
        const layers = theme.shadows?.[shadow.name];
        const list = layers ?? [];
        const set = (next: ThemeShadowLayer[] | undefined) =>
          edit((current) => withShadow(current, shadow.name, next));
        return (
          <SettingsRow
            key={shadow.name}
            label={shadow.label}
            hint={
              layers === undefined
                ? `${shadow.hint} From ${parent.name}.`
                : layers.length === 0
                  ? `${shadow.hint} This theme draws none.`
                  : shadow.hint
            }
            stacked
            textLabel
          >
            {() => (
              <div className="space-y-3">
                <div
                  aria-hidden
                  className="h-10 w-28 rounded-panel border border-line bg-surface-raised"
                  // The compile's own shadow text, never text from a theme file.
                  style={{ boxShadow: compiled.vars[shadow.cssVar] }}
                />
                {list.map((layer, index) => (
                  <ShadowLayerRow
                    key={index}
                    label={`${shadow.label}, layer ${index + 1}`}
                    legend={`Layer ${index + 1}`}
                    layer={layer}
                    issue={issueAt(issues, `shadows.${shadow.name}`)}
                    onChange={(next) => set(list.map((other, at) => (at === index ? next : other)))}
                    onRemove={() => set(list.filter((_, at) => at !== index))}
                  />
                ))}
                <div className="flex flex-wrap gap-2">
                  {list.length < THEME_SHADOW_LAYERS_MAX && (
                    <Button
                      size="sm"
                      icon={Plus}
                      aria-label={`Add a layer to ${shadow.label}`}
                      onClick={() => set([...list, { ...NEW_LAYER }])}
                    >
                      Add layer
                    </Button>
                  )}
                  {layers === undefined && (
                    <Button size="sm" variant="ghost" onClick={() => set([])}>
                      No shadow
                    </Button>
                  )}
                  {layers !== undefined && (
                    <ResetButton label={`Reset ${shadow.label}`} onClick={() => set(undefined)} />
                  )}
                </div>
              </div>
            )}
          </SettingsRow>
        );
      })}
    </SettingsSection>
  );
}

function ShadowLayerRow({
  label,
  legend,
  layer,
  issue,
  onChange,
  onRemove,
}: {
  /** Names the remove button and the color picker. */
  label: string;
  /** Visible name of the layer. */
  legend: string;
  layer: ThemeShadowLayer;
  issue: string | undefined;
  onChange: (layer: ThemeShadowLayer) => void;
  onRemove: () => void;
}) {
  return (
    <fieldset className="space-y-2">
      <legend className={settingsName}>{legend}</legend>
      <div className="flex flex-wrap items-end gap-2">
        <IntegerInput
          label="X"
          className="w-16"
          value={layer.x}
          min={-64}
          max={64}
          onChange={(x) => onChange({ ...layer, x })}
        />
        <IntegerInput
          label="Y"
          className="w-16"
          value={layer.y}
          min={-64}
          max={64}
          onChange={(y) => onChange({ ...layer, y })}
        />
        <IntegerInput
          label="Blur"
          className="w-16"
          value={layer.blur}
          min={0}
          max={128}
          onChange={(blur) => onChange({ ...layer, blur })}
        />
        <IntegerInput
          label="Spread"
          className="w-16"
          value={layer.spread}
          min={-64}
          max={64}
          onChange={(spread) => onChange({ ...layer, spread })}
        />
        <IconButton icon={Trash2} label={`Remove ${label}`} size="sm" onClick={onRemove} />
      </div>
      <DraftColorField
        label="Color"
        pickerLabel={`${label} color picker`}
        value={layer.color}
        issue={issue}
        onChange={(color) => onChange({ ...layer, color })}
      />
    </fieldset>
  );
}
