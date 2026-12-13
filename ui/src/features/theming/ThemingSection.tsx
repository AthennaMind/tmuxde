import { useRef, useState } from "react";
import { Monitor, Moon, Plus, Sun } from "lucide-react";
import { THEME_UI_SCALE_MAX, THEME_UI_SCALE_MIN, ThemeDensity, type ThemeScheme } from "@/protocol";
import { Button, Callout, IssueList, SegmentedControl, Select, Stepper } from "@/shared/ui/kit";
import { FontsSection } from "@/features/fonts/FontsSection";
import { DocumentImport } from "@/features/settings/DocumentImport";
import { setCompiledSetting } from "@/features/settings/settingsBridge";
import { exportUserDocument } from "@/features/settings/settingsExport";
import { THEMING_SECTION } from "@/features/settings/settingsReveal";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { openThemeBuilder } from "@/features/settings/settingsViewStore";
import { DeviceHint, SettingsRow, SettingsSection } from "@/features/settings/SettingsRows";
import { TextSection } from "@/features/settings/TextSection";
import { ThemeSettingRow } from "@/features/settings/ThemeSettingRow";
import type { ReduceMotion } from "@/theme/reduceMotion";
import { useThemeMode } from "@/theme/useTheme";
import type { ThemeLibrary } from "./compileTheme";
import { DevicesThemeList } from "./DevicesThemeList";
import { TerminalPaletteGrid } from "./TerminalPaletteGrid";
import { TerminalImportDialog, type TerminalImportOptions } from "./TerminalImportDialog";
import { terminalImportDraft, type ImportedPalette } from "./terminalImport";
import { ThemeDraftNotice } from "./ThemeDraftNotice";
import type { ThemeDraft } from "./themeDraft";
import { ThemeGallery } from "./ThemeGallery";
import { pairOffer, savedThemeLibrary } from "./themeChoices";
import { setThemeSelection, useThemingStore } from "./themingStore";

export interface ThemingSectionProps {
  /** Phone layout, as SettingsPanel's `touch`. */
  touch: boolean;
  /**
   * False while the page is hidden, such as the phone's Settings view behind
   * another view. The gallery, the terminal grid and the devices list
   * unmount then, since they compile and draw every theme.
   */
  visible: boolean;
  /**
   * Customize on the chosen built in card and Edit on a user theme card
   * open the theme builder. Gets the theme id. Null means the active theme
   * of the scheme on screen. A draft opens as a new unsaved theme, such as
   * one from imported terminal colors.
   */
  onEditTheme: (themeId: string | null, draft?: ThemeDraft) => void;
}

const DENSITY_LABELS: Record<ThemeDensity, string> = {
  compact: "Compact",
  default: "Default",
  comfortable: "Comfortable",
};

/** Step of the UI scale row, 5%. */
const UI_SCALE_STEP = 0.05;

const REDUCE_MOTION_OPTIONS: { value: ReduceMotion; label: string }[] = [
  { value: "system", label: "System" },
  { value: "on", label: "On" },
  { value: "off", label: "Off" },
];

/**
 * The Theming tab of Settings: mode, color themes, terminal colors, UI
 * scale and density, the choice of each device, text, fonts on this device,
 * motion and theme files.
 *
 * Sections read their stores field by field, as on the General tab. Theme
 * compiles are shared through `themeChoices.ts`.
 */
export function ThemingSection({ touch, visible, onEditTheme }: ThemingSectionProps) {
  const themes = useThemingStore((s) => s.themes);
  const library = savedThemeLibrary(themes);
  return (
    <div
      data-settings-section={THEMING_SECTION}
      tabIndex={-1}
      className="scroll-mt-6 space-y-8 outline-none"
    >
      <ThemeDraftNotice />
      <ThemesFileProblems />
      <AppearanceSection library={library} visible={visible} onEditTheme={onEditTheme} />
      {visible && <DevicesThemeList library={library} />}
      <TextSection touch={touch} />
      {/* After Text, whose font rows list these fonts under On this device. */}
      <FontsSection />
      <MotionSection />
      <ThemeFilesSection onEditTheme={onEditTheme} />
    </div>
  );
}

/**
 * Parts of the stored `themes.json` the hub refuses, such as from an edit in
 * a shell. They are ignored. A save, delete or import asks before it writes
 * the file without them.
 */
function ThemesFileProblems() {
  const issues = useThemingStore((s) => s.documentIssues);
  if (issues.length === 0) return null;
  return (
    <Callout tone="warning">
      <div className="space-y-2">
        <p>
          The themes file on the server has parts the hub refuses. They are ignored, and this device
          does not share its theme choice until they are gone. Fix the file on the server, or save a
          theme here and confirm to write the file without them.
        </p>
        <IssueList issues={issues} size="md" aria-label="Problems in the themes file" />
      </div>
    </Callout>
  );
}

function AppearanceSection({
  library,
  visible,
  onEditTheme,
}: {
  library: ThemeLibrary;
  visible: boolean;
  onEditTheme: (themeId: string | null) => void;
}) {
  const { theme, resolvedTheme, setTheme } = useThemeMode();
  const schemes: ThemeScheme[] = theme === "system" ? ["dark", "light"] : [resolvedTheme];

  return (
    <SettingsSection
      title="Appearance"
      action={
        <Button size="sm" icon={Plus} onClick={() => openThemeBuilder({ kind: "new" })}>
          New theme
        </Button>
      }
    >
      <SettingsRow
        label="Mode"
        hint={<DeviceHint>System follows your device.</DeviceHint>}
        textLabel
      >
        {(ids) => (
          <SegmentedControl
            name={ids.controlId}
            aria-labelledby={ids.labelId}
            aria-describedby={ids.hintId}
            value={theme}
            onChange={setTheme}
            options={[
              { value: "light", label: "Light", icon: <Sun className="h-3.5 w-3.5" aria-hidden /> },
              { value: "dark", label: "Dark", icon: <Moon className="h-3.5 w-3.5" aria-hidden /> },
              {
                value: "system",
                label: "System",
                icon: <Monitor className="h-3.5 w-3.5" aria-hidden />,
              },
            ]}
          />
        )}
      </SettingsRow>
      {visible &&
        schemes.map((scheme) => (
          <ThemeRow
            key={scheme}
            scheme={scheme}
            both={theme === "system"}
            library={library}
            onEditTheme={onEditTheme}
          />
        ))}
      {visible && library.issues.length > 0 && (
        <div className="px-4 py-3">
          <Callout tone="warning">
            <ul className="space-y-1">
              {library.issues.map((issue, index) => (
                <li key={`${index}:${issue.message}`}>{issue.message}</li>
              ))}
            </ul>
          </Callout>
        </div>
      )}
      {visible && <TerminalThemeRow library={library} scheme={resolvedTheme} />}
      <UiScaleRow scheme={resolvedTheme} />
      <DensityRow scheme={resolvedTheme} />
    </SettingsSection>
  );
}

/** Size of interface text on this device. The theme's scale until the user picks one. */
function UiScaleRow({ scheme }: { scheme: ThemeScheme }) {
  const scale = useThemingStore((s) => s.compiled[scheme].layout.uiScale);
  return (
    <ThemeSettingRow
      settingKey="appearance.uiScale"
      hint="Interface text and its line heights. Terminal and file text keep their own sizes."
      textLabel
    >
      {(ids) => (
        <Stepper
          aria-labelledby={ids.labelId}
          aria-describedby={ids.hintId}
          noun="UI scale"
          value={scale}
          display={`${Math.round(scale * 100)}%`}
          min={THEME_UI_SCALE_MIN}
          max={THEME_UI_SCALE_MAX}
          step={UI_SCALE_STEP}
          onChange={(next) =>
            setCompiledSetting(
              "appearance.uiScale",
              Math.min(
                THEME_UI_SCALE_MAX,
                Math.max(THEME_UI_SCALE_MIN, Math.round(next * 100) / 100),
              ),
            )
          }
        />
      )}
    </ThemeSettingRow>
  );
}

/** Height of rows, buttons and bars on this device. The theme's density until the user picks one. */
function DensityRow({ scheme }: { scheme: ThemeScheme }) {
  const density = useThemingStore((s) => s.compiled[scheme].layout.density);
  return (
    <ThemeSettingRow
      settingKey="appearance.density"
      hint="Rows, buttons and bars. Compact applies with a mouse only. Touch targets stay large."
      textLabel
    >
      {(ids) => (
        <SegmentedControl
          name={ids.controlId}
          aria-labelledby={ids.labelId}
          aria-describedby={ids.hintId}
          value={density}
          onChange={(next) => setCompiledSetting("appearance.density", next)}
          options={ThemeDensity.options.map((value) => ({ value, label: DENSITY_LABELS[value] }))}
        />
      )}
    </ThemeSettingRow>
  );
}

/** One gallery row. With mode System there is one per scheme. */
function ThemeRow({
  scheme,
  both,
  library,
  onEditTheme,
}: {
  scheme: ThemeScheme;
  /** Mode System shows a row for each scheme. */
  both: boolean;
  library: ThemeLibrary;
  onEditTheme: (themeId: string | null) => void;
}) {
  const field = scheme === "dark" ? "darkTheme" : "lightTheme";
  const value = useThemingStore((s) => s.selection[field]);
  const selection = useThemingStore((s) => s.selection);
  // The pair offer of the last pick in this row, while that pick stays.
  const [offered, setOffered] = useState<string | null>(null);
  const offer = offered === value ? pairOffer(library, value, selection) : null;
  // The engine's word on an id it could not use, such as a deleted theme.
  const problem = useThemingStore(
    (s) => s.issues.find((issue) => issue.path === field && !issue.themeId)?.message,
  );
  const label = both ? (scheme === "dark" ? "Dark theme" : "Light theme") : "Color theme";
  const hint = both
    ? `Shows while your device is ${scheme}.`
    : "Customize makes your own copy to change.";

  return (
    <SettingsRow label={label} hint={<DeviceHint>{hint}</DeviceHint>} stacked textLabel>
      {(ids) => (
        <div className="space-y-2">
          <ThemeGallery
            library={library}
            scheme={scheme}
            value={value}
            onChange={(id) => {
              setThemeSelection(scheme === "dark" ? { darkTheme: id } : { lightTheme: id });
              setOffered(id);
            }}
            onEditTheme={onEditTheme}
            name={ids.controlId}
            aria-labelledby={ids.labelId}
            aria-describedby={ids.hintId}
          />
          {problem && <Callout tone="warning">{problem}</Callout>}
          {offer && (
            <PairOfferNote
              theme={library.get(value)?.name ?? value}
              pair={library.get(offer.themeId)?.name ?? offer.themeId}
              scheme={offer.scheme}
              onAccept={() => {
                setThemeSelection(
                  offer.scheme === "dark"
                    ? { darkTheme: offer.themeId }
                    : { lightTheme: offer.themeId },
                );
                setOffered(null);
              }}
              onDismiss={() => setOffered(null)}
            />
          )}
        </div>
      )}
    </SettingsRow>
  );
}

/**
 * After a pick: the picked theme pairs with a theme of the other scheme,
 * which that scheme does not show. Mode System shows the pair together
 * once the other scheme uses it.
 */
export function PairOfferNote({
  theme,
  pair,
  scheme,
  onAccept,
  onDismiss,
}: {
  theme: string;
  pair: string;
  /** The scheme the pair is for. */
  scheme: ThemeScheme;
  onAccept: () => void;
  onDismiss: () => void;
}) {
  return (
    <Callout tone="info">
      <p>
        {`${theme} pairs with ${pair}. Use ${pair} as your ${scheme} theme too, so mode System shows them together.`}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" onClick={onAccept}>
          {`Use ${pair}`}
        </Button>
        <Button size="sm" variant="ghost" onClick={onDismiss}>
          Not now
        </Button>
      </div>
    </Callout>
  );
}

function TerminalThemeRow({ library, scheme }: { library: ThemeLibrary; scheme: ThemeScheme }) {
  const value = useThemingStore((s) => s.selection.terminalTheme);
  // The app theme's own palette, compiled from its terminal block or tokens.
  const appPalette = useThemingStore((s) => s.compiled[scheme].terminal);
  return (
    <SettingsRow
      label="Terminal theme"
      hint={<DeviceHint>Match app uses the terminal colors of the app theme.</DeviceHint>}
      stacked
      textLabel
    >
      {(ids) => (
        <TerminalPaletteGrid
          library={library}
          value={value}
          onChange={(key) => setThemeSelection({ terminalTheme: key })}
          appPalette={appPalette}
          name={ids.controlId}
          aria-labelledby={ids.labelId}
          aria-describedby={ids.hintId}
        />
      )}
    </SettingsRow>
  );
}

function MotionSection() {
  const reduceMotion = useSettingsStore((s) => s.reduceMotion);
  const setReduceMotion = useSettingsStore((s) => s.setReduceMotion);
  return (
    <SettingsSection title="Motion">
      <SettingsRow
        label="Reduce motion"
        hint={
          <DeviceHint>
            On turns animations off. System and Off follow the device setting.
          </DeviceHint>
        }
        textLabel
      >
        {(ids) => (
          <Select
            id={ids.controlId}
            aria-labelledby={`${ids.labelId} ${ids.controlId}`}
            aria-describedby={ids.hintId}
            size="sm"
            className="w-32"
            value={reduceMotion}
            onValueChange={setReduceMotion}
            options={REDUCE_MOTION_OPTIONS}
          />
        )}
      </SettingsRow>
    </SettingsSection>
  );
}

/**
 * Import and export of themes. Same flow and checks as Settings files on
 * General. Terminal colors from another app become a new theme that opens
 * in the theme builder, unsaved.
 */
function ThemeFilesSection({
  onEditTheme,
}: {
  onEditTheme: (themeId: string | null, draft?: ThemeDraft) => void;
}) {
  const [importing, setImporting] = useState(false);
  const importRef = useRef<HTMLButtonElement>(null);

  const openImported = (palette: ImportedPalette, { tint }: TerminalImportOptions) => {
    const { themes } = useThemingStore.getState();
    const draft = terminalImportDraft(palette, {
      tint,
      themes,
      library: savedThemeLibrary(themes),
    });
    setImporting(false);
    onEditTheme(draft.theme.extends ?? null, draft);
  };

  return (
    <>
      <SettingsSection
        title="Theme files"
        description="Themes are a JSON file on the server. Export them to keep a copy or to move them to another server."
      >
        <SettingsRow
          label="Themes"
          hint="Import takes a theme, a list of themes or a themes file, and replaces themes with the same id. You confirm first."
          textLabel
        >
          {() => (
            <div className="flex flex-wrap gap-2">
              <DocumentImport only="themes" aria-label="Import theme" />
              <Button size="sm" onClick={() => exportUserDocument("themes")}>
                Export themes
              </Button>
            </div>
          )}
        </SettingsRow>
        <SettingsRow
          label="Terminal colors"
          hint="Make a theme from a Windows Terminal, iTerm2 or base16 color scheme. It opens in the theme builder, and Save keeps it."
          textLabel
        >
          {() => (
            <Button ref={importRef} size="sm" onClick={() => setImporting(true)}>
              Import terminal colors
            </Button>
          )}
        </SettingsRow>
      </SettingsSection>
      <TerminalImportDialog
        open={importing}
        onOpenChange={setImporting}
        finalFocus={importRef}
        title="Import terminal colors"
        description="A new theme gets these terminal colors. It opens in the theme builder, unsaved."
        confirmLabel="Open in builder"
        offerTint
        onImport={openImported}
      />
    </>
  );
}
