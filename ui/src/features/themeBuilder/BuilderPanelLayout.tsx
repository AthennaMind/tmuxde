import { useId } from "react";
import {
  THEME_BORDER_WIDTHS,
  THEME_FOCUS_WIDTH_MAX,
  THEME_FOCUS_WIDTH_MIN,
  THEME_RADIUS_MAX,
  THEME_RADIUS_MIN,
  THEME_UI_SCALE_MAX,
  THEME_UI_SCALE_MIN,
  type ThemeDensity,
} from "@/protocol";
import { useThemeSettingSources } from "@/features/settings/useThemeSettingSources";
import { RADIUS_PRESETS } from "@/features/theming/compileTheme";
import { withLayout, type LayoutValues } from "@/features/theming/themeEditing";
import { Button, SegmentedControl } from "@/shared/ui/kit";
import { Slider } from "@/shared/ui/kit/Slider";
import {
  PairWideNote,
  PanelIssues,
  ResetValue,
  panelHint,
  type PanelProps,
} from "./BuilderPanelFields";
import { panelIssues } from "./panelModel";

const DENSITIES: readonly { value: ThemeDensity; label: string }[] = [
  { value: "compact", label: "Compact" },
  { value: "default", label: "Default" },
  { value: "comfortable", label: "Comfortable" },
];

const PRESETS: readonly { value: number; label: string }[] = [
  { value: RADIUS_PRESETS.square, label: "Square" },
  { value: RADIUS_PRESETS.default, label: "Default" },
  { value: RADIUS_PRESETS.round, label: "Round" },
];

const CUSTOM_WINS = "Your own Appearance setting wins on this device.";

const FOCUS_WIDTHS = Array.from(
  { length: THEME_FOCUS_WIDTH_MAX - THEME_FOCUS_WIDTH_MIN + 1 },
  (_, index) => THEME_FOCUS_WIDTH_MIN + index,
);

/** A slider value on its step, inside its range. */
function stepped(value: number, min: number, max: number, step: number): number {
  const snapped = Math.round(value / step) * step;
  return Math.min(max, Math.max(min, Math.round(snapped * 1000) / 1000));
}

/**
 * Density, UI scale, corner radius, border width and focus width. Unset
 * values come from the parent theme. A linked pair takes each change on
 * both sides.
 */
export function BuilderPanelLayout({ theme, parent, issues, edit }: PanelProps) {
  const own = theme.layout ?? {};
  const shown = parent.layout;
  const densityId = useId();
  const borderId = useId();
  const focusId = useId();
  const from = `From ${parent.name}.`;
  const sources = useThemeSettingSources();
  // The user's own Appearance setting wins over the theme on this device.
  const customDensity = sources["appearance.density"] === "custom" ? `${CUSTOM_WINS} ` : "";
  const customScale = sources["appearance.uiScale"] === "custom" ? ` ${CUSTOM_WINS}` : "";
  const set = <K extends keyof LayoutValues>(
    key: K,
    value: LayoutValues[K] | undefined,
    coalesce = false,
  ) => edit((current) => withLayout(current, key, value), coalesce ? `layout:${key}` : undefined);
  const radius = own.radius ?? shown.radius;

  return (
    <div className="space-y-4">
      <PanelIssues issues={panelIssues(issues, "layout")} />
      <PairWideNote />
      <Row
        labelId={densityId}
        label="Density"
        hint={`${own.density === undefined ? `${from} ` : ""}${customDensity}Compact applies only with a mouse or trackpad. Touch targets stay 44px.`}
        onReset={own.density === undefined ? undefined : () => set("density", undefined)}
      >
        <SegmentedControl
          aria-labelledby={densityId}
          value={own.density ?? shown.density}
          onChange={(value) => set("density", value)}
          options={DENSITIES}
        />
      </Row>
      <div className="flex items-end gap-1">
        <Slider
          label={own.uiScale === undefined ? "UI scale, inherited" : "UI scale"}
          value={own.uiScale ?? shown.uiScale}
          min={THEME_UI_SCALE_MIN}
          max={THEME_UI_SCALE_MAX}
          step={0.05}
          format={(value) => `${Math.round(value * 100)}%`}
          hint={`Size of interface text. Fields on a phone keep 16px text.${customScale}`}
          onValueChange={(value) =>
            set("uiScale", stepped(value, THEME_UI_SCALE_MIN, THEME_UI_SCALE_MAX, 0.05), true)
          }
          className="min-w-0 flex-1"
        />
        {own.uiScale !== undefined && (
          <ResetValue label="Reset UI scale" onClick={() => set("uiScale", undefined)} />
        )}
      </div>
      <div className="space-y-2">
        <div className="flex items-end gap-1">
          <Slider
            label={own.radius === undefined ? "Corners, inherited" : "Corners"}
            value={radius}
            min={THEME_RADIUS_MIN}
            max={THEME_RADIUS_MAX}
            step={0.05}
            format={(value) => `${Math.round(value * 100)}%`}
            hint="Radius of rows, buttons, fields and panels. 0% is square."
            onValueChange={(value) =>
              set("radius", stepped(value, THEME_RADIUS_MIN, THEME_RADIUS_MAX, 0.05), true)
            }
            className="min-w-0 flex-1"
          />
          {own.radius !== undefined && (
            <ResetValue label="Reset corners" onClick={() => set("radius", undefined)} />
          )}
        </div>
        <div role="group" aria-label="Corner presets" className="flex flex-wrap gap-1.5">
          {PRESETS.map((preset) => (
            <Button
              key={preset.label}
              size="sm"
              variant="secondary"
              aria-pressed={radius === preset.value}
              onClick={() => set("radius", preset.value)}
            >
              {preset.label}
            </Button>
          ))}
        </div>
      </div>
      <Row
        labelId={borderId}
        label="Border width"
        hint={`${own.borderWidth === undefined ? `${from} ` : ""}Width of every line and border.`}
        onReset={own.borderWidth === undefined ? undefined : () => set("borderWidth", undefined)}
      >
        <SegmentedControl
          aria-labelledby={borderId}
          value={own.borderWidth ?? shown.borderWidth}
          onChange={(value) => set("borderWidth", value)}
          options={THEME_BORDER_WIDTHS.map((width) => ({ value: width, label: `${width}px` }))}
        />
      </Row>
      <Row
        labelId={focusId}
        label="Focus width"
        hint={`${own.focusWidth === undefined ? `${from} ` : ""}Width of the keyboard focus outline.`}
        onReset={own.focusWidth === undefined ? undefined : () => set("focusWidth", undefined)}
      >
        <SegmentedControl
          aria-labelledby={focusId}
          value={own.focusWidth ?? shown.focusWidth}
          onChange={(value) => set("focusWidth", value)}
          options={FOCUS_WIDTHS.map((width) => ({ value: width, label: `${width}px` }))}
        />
      </Row>
    </div>
  );
}

function Row({
  labelId,
  label,
  hint,
  onReset,
  children,
}: {
  labelId: string;
  label: string;
  hint: string;
  onReset?: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <span id={labelId} className="block font-chrome text-ui-md font-medium text-text">
        {label}
      </span>
      <div className="flex flex-wrap items-center gap-1">
        {children}
        {onReset && <ResetValue label={`Reset ${label.toLowerCase()}`} onClick={onReset} />}
      </div>
      <p className={panelHint}>{hint}</p>
    </div>
  );
}
