import { Button, cx } from "@/shared/ui/kit";
import {
  followThemeSetting,
  type ThemeSettingKey,
  type ThemeSettingSource,
} from "./settingsBridge";
import { SETTINGS } from "./settingsSchema";
import { DeviceHint, HintLead, SettingsRow, type RowIds } from "./SettingsRows";
import { useThemeSettingSources } from "./useThemeSettingSources";

/** A From theme or Custom marker first, then the row's own hint. */
function SourceHint({
  source,
  children,
}: {
  source: ThemeSettingSource;
  children?: React.ReactNode;
}) {
  return source === "custom" ? (
    <HintLead lead="Custom" variant="soft">
      {children}
    </HintLead>
  ) : (
    <HintLead lead="From theme">{children}</HintLead>
  );
}

/** Shown while the user's value wins. Drops it, so the theme's value applies. */
export function UseThemeButton({ settingKey }: { settingKey: ThemeSettingKey }) {
  return (
    <Button
      size="sm"
      variant="ghost"
      aria-label={`Use theme for ${SETTINGS[settingKey].label}`}
      onClick={() => followThemeSetting(settingKey)}
    >
      Use theme
    </Button>
  );
}

/**
 * The row of a setting a theme fills. Its name comes from the settings
 * registry. The hint starts with where the value comes from, then This
 * device for device settings. While the user's value wins, Use theme sits
 * beside the control. A reveal can land on the row by its key.
 */
export function ThemeSettingRow({
  settingKey,
  hint,
  textLabel,
  stacked,
  children,
}: {
  settingKey: ThemeSettingKey;
  hint?: React.ReactNode;
  /** As `SettingsRow`: for groups, steppers and selects. */
  textLabel?: boolean;
  /** As `SettingsRow`: the control under the text, for a tall control such as a font picker. */
  stacked?: boolean;
  children: (ids: RowIds) => React.ReactNode;
}) {
  const source = useThemeSettingSources()[settingKey];
  const device = SETTINGS[settingKey].scope === "device";
  return (
    <SettingsRow
      label={SETTINGS[settingKey].label}
      reveal={settingKey}
      textLabel={textLabel}
      stacked={stacked}
      hint={
        <SourceHint source={source}>{device ? <DeviceHint>{hint}</DeviceHint> : hint}</SourceHint>
      }
    >
      {(ids) => (
        <div className={cx("flex flex-wrap gap-2", stacked ? "items-start" : "items-center")}>
          {children(ids)}
          {source === "custom" && <UseThemeButton settingKey={settingKey} />}
        </div>
      )}
    </SettingsRow>
  );
}
