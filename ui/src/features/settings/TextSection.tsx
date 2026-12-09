import {
  THEME_LETTER_SPACING_MAX,
  THEME_LETTER_SPACING_MIN,
  THEME_LINE_HEIGHT_MAX,
  THEME_LINE_HEIGHT_MIN,
} from "@/protocol";
import type { FontSurface } from "@/shared/fontCatalog";
import { Select, Stepper, Switch } from "@/shared/ui/kit";
import { FontPicker } from "@/features/fonts/FontPicker";
import { useUploadedFontsStore } from "@/features/fonts/uploadedFonts";
import {
  CODE_ZOOM_MAX,
  CODE_ZOOM_MIN,
  CODE_ZOOM_STEP,
  LETTER_SPACING_STEP,
  LINE_HEIGHT_STEP,
  clampFontSize,
  clampLetterSpacing,
  clampLineHeight,
  useTerminalStore,
  type FontWeight,
} from "@/features/terminal/terminalStore";
import { DEFAULT_FONT_STACKS } from "@/features/theming/compileTheme";
import { useThemingStore } from "@/features/theming/themingStore";
import { DEFAULT_CODE_FONT } from "@/features/theming/typography";
import { useKeybindingsStore } from "@/features/keybindings/keybindingsStore";
import { shortcutLabel } from "@/features/keybindings/shortcutLabel";
import { useThemeMode } from "@/theme/useTheme";
import { followThemeSetting, setCompiledSetting } from "./settingsBridge";
import { SETTINGS } from "./settingsSchema";
import { WEIGHT_NAMES, weightChoices } from "./fontWeights";
import { DeviceHint, SettingsRow, SettingsSection, type RowIds } from "./SettingsRows";
import { ThemeSettingRow } from "./ThemeSettingRow";
import { useThemeSettingSources } from "./useThemeSettingSources";

/** Line height the stepper starts from while the code line height is Auto. */
const AUTO_LINE_HEIGHT = 1.5;

/**
 * Text on the Theming tab, in three sections: the terminal, code in files,
 * diffs and the editor, and the interface.
 *
 * Every row but the file and diff text size follows the active theme until
 * the user picks a value. Each says which applies and offers Use theme.
 * Sizes stay on this device.
 *
 * Fonts: each font row renders `FontFamilyField`, the shared font picker
 * with bundled fonts, fonts uploaded on this device and a typed list.
 * Weight rows offer the weights of the font in effect, so they follow a
 * pick at once.
 */
export function TextSection({ touch }: { touch: boolean }) {
  const keymap = useKeybindingsStore((s) => s.keymap);
  const zoomIn = shortcutLabel("terminal.zoomIn", keymap);
  const zoomOut = shortcutLabel("terminal.zoomOut", keymap);
  const zoomKeys = !touch && zoomIn && zoomOut ? `${zoomIn} and ${zoomOut}` : null;
  return (
    <>
      <TerminalText zoomKeys={zoomKeys} />
      <CodeText zoomKeys={zoomKeys} />
      <InterfaceText />
    </>
  );
}

function TerminalText({ zoomKeys }: { zoomKeys: string | null }) {
  const fontFamily = useTerminalStore((s) => s.fontFamily);
  const setFontFamily = useTerminalStore((s) => s.setFontFamily);
  const fontSize = useTerminalStore((s) => s.fontSize);
  const setFontSize = useTerminalStore((s) => s.setFontSize);
  const weight = useTerminalStore((s) => s.terminalWeight);
  const setWeight = useTerminalStore((s) => s.setTerminalWeight);
  const boldWeight = useTerminalStore((s) => s.terminalBoldWeight);
  const setBoldWeight = useTerminalStore((s) => s.setTerminalBoldWeight);
  const lineHeight = useTerminalStore((s) => s.terminalLineHeight);
  const setLineHeight = useTerminalStore((s) => s.setTerminalLineHeight);
  const letterSpacing = useTerminalStore((s) => s.terminalLetterSpacing);
  const setLetterSpacing = useTerminalStore((s) => s.setTerminalLetterSpacing);
  const custom = useThemeSettingSources()["terminal.fontFamily"] === "custom";

  return (
    <SettingsSection title="Terminal text">
      <ThemeSettingRow
        settingKey="terminal.fontFamily"
        hint="A bundled font, one uploaded on this device, or names installed here."
        textLabel
        stacked
      >
        {(ids) => (
          <FontFamilyField
            ids={ids}
            settingKey="terminal.fontFamily"
            value={custom ? fontFamily : ""}
            shown={fontFamily}
            onCommit={setFontFamily}
          />
        )}
      </ThemeSettingRow>
      <ThemeSettingRow
        settingKey="terminal.fontSize"
        hint={zoomKeys && `${zoomKeys} also work in the terminal.`}
        textLabel
      >
        {(ids) => (
          <Stepper
            aria-labelledby={ids.labelId}
            aria-describedby={ids.hintId}
            noun="terminal font size"
            value={fontSize}
            display={`${fontSize}px`}
            min={8}
            // The cap depends on the window. See `clampFontSize`.
            max={clampFontSize(Number.MAX_SAFE_INTEGER)}
            onChange={(size) => setFontSize(Math.round(size))}
          />
        )}
      </ThemeSettingRow>
      <ThemeSettingRow
        settingKey="terminal.fontWeight"
        hint="Keep it lighter than the bold weight, or bold output looks like the rest."
        textLabel
      >
        {(ids) => (
          <WeightSelect ids={ids} family={fontFamily} value={weight} onChange={setWeight} />
        )}
      </ThemeSettingRow>
      <ThemeSettingRow settingKey="terminal.boldWeight" hint="Bold terminal output." textLabel>
        {(ids) => (
          <WeightSelect ids={ids} family={fontFamily} value={boldWeight} onChange={setBoldWeight} />
        )}
      </ThemeSettingRow>
      <ThemeSettingRow
        settingKey="terminal.lineHeight"
        hint="A multiple of the font size."
        textLabel
      >
        {(ids) => (
          <LineHeightStepper
            ids={ids}
            noun="terminal line height"
            value={lineHeight}
            onChange={setLineHeight}
          />
        )}
      </ThemeSettingRow>
      <ThemeSettingRow
        settingKey="terminal.letterSpacing"
        hint="The terminal rounds it to whole pixels."
        textLabel
      >
        {(ids) => (
          <LetterSpacingStepper
            ids={ids}
            noun="terminal letter spacing"
            value={letterSpacing}
            onChange={setLetterSpacing}
          />
        )}
      </ThemeSettingRow>
    </SettingsSection>
  );
}

/** The compiled code font of the scheme on screen: the theme's, with the Code settings over it. */
function useCompiledCodeFont() {
  const { resolvedTheme } = useThemeMode();
  return useThemingStore((s) => s.compiled[resolvedTheme].fonts.code);
}

function CodeText({ zoomKeys }: { zoomKeys: string | null }) {
  const code = useCompiledCodeFont();
  const codeFamily = code.family ?? DEFAULT_CODE_FONT;
  const weight = useTerminalStore((s) => s.codeWeight);
  const setWeight = useTerminalStore((s) => s.setCodeWeight);
  const zoom = useTerminalStore((s) => s.codeZoom);
  const setZoom = useTerminalStore((s) => s.setCodeZoom);
  const custom = useThemeSettingSources()["editor.fontFamily"] === "custom";

  return (
    <SettingsSection title="Code text" description="Files, diffs and the editor.">
      <ThemeSettingRow
        settingKey="editor.fontFamily"
        hint="Names in the sidebar follow it, unless the theme or the interface font gives them their own."
        textLabel
        stacked
      >
        {(ids) => (
          <FontFamilyField
            ids={ids}
            settingKey="editor.fontFamily"
            value={custom ? codeFamily : ""}
            shown={codeFamily}
            onCommit={(css) => setCompiledSetting("editor.fontFamily", css)}
          />
        )}
      </ThemeSettingRow>
      <SettingsRow
        label="File and diff text size"
        reveal="editor.zoom"
        hint={<DeviceHint>{zoomKeys && `${zoomKeys} also work in a file or diff.`}</DeviceHint>}
        textLabel
      >
        {(ids) => (
          <Stepper
            aria-labelledby={ids.labelId}
            aria-describedby={ids.hintId}
            noun="file and diff text size"
            value={zoom}
            display={`${Math.round(zoom * 100)}%`}
            min={CODE_ZOOM_MIN}
            max={CODE_ZOOM_MAX}
            step={CODE_ZOOM_STEP}
            onChange={setZoom}
          />
        )}
      </SettingsRow>
      <ThemeSettingRow settingKey="editor.fontWeight" textLabel>
        {(ids) => (
          <WeightSelect ids={ids} family={codeFamily} value={weight} onChange={setWeight} />
        )}
      </ThemeSettingRow>
      <ThemeSettingRow
        settingKey="editor.lineHeight"
        hint="A multiple of the text size. Auto lets each view pick."
        textLabel
      >
        {(ids) => (
          <LineHeightStepper
            ids={ids}
            noun="code line height"
            value={code.lineHeight ?? null}
            onChange={(value) => setCompiledSetting("editor.lineHeight", clampLineHeight(value))}
          />
        )}
      </ThemeSettingRow>
      <ThemeSettingRow settingKey="editor.letterSpacing" textLabel>
        {(ids) => (
          <LetterSpacingStepper
            ids={ids}
            noun="code letter spacing"
            value={code.letterSpacing ?? 0}
            onChange={(value) =>
              setCompiledSetting("editor.letterSpacing", clampLetterSpacing(value))
            }
          />
        )}
      </ThemeSettingRow>
      <ThemeSettingRow
        settingKey="editor.ligatures"
        hint="Join characters such as -> and != in fonts that draw ligatures."
      >
        {(ids) => (
          <Switch
            id={ids.controlId}
            aria-labelledby={ids.labelId}
            aria-describedby={ids.hintId}
            checked={code.ligatures ?? true}
            onCheckedChange={(on) => setCompiledSetting("editor.ligatures", on)}
          />
        )}
      </ThemeSettingRow>
    </SettingsSection>
  );
}

function InterfaceText() {
  const custom = useThemeSettingSources()["appearance.fontFamily"] === "custom";
  const { resolvedTheme } = useThemeMode();
  const fonts = useThemingStore((s) => s.compiled[resolvedTheme].fonts);
  // The setting sets chrome and sans alike. While unset, the button shows
  // the chrome face, which follows the code face when the theme sets none.
  const value = custom ? (fonts.sans.family ?? "") : "";
  const shown = fonts.chrome.family ?? fonts.code.family ?? DEFAULT_FONT_STACKS.code;

  return (
    <SettingsSection title="Interface text">
      <ThemeSettingRow
        settingKey="appearance.fontFamily"
        hint="Names, labels, buttons and help text. The theme may use one font for names and another for help text."
        textLabel
        stacked
      >
        {(ids) => (
          <FontFamilyField
            ids={ids}
            settingKey="appearance.fontFamily"
            value={value}
            shown={shown}
            onCommit={(css) => setCompiledSetting("appearance.fontFamily", css)}
          />
        )}
      </ThemeSettingRow>
    </SettingsSection>
  );
}

/** Weights the font in effect draws: from the catalog or its uploaded files, else all nine. */
function WeightSelect({
  ids,
  family,
  value,
  onChange,
}: {
  ids: RowIds;
  /** The font list in effect for this weight. */
  family: string;
  value: FontWeight;
  onChange: (weight: FontWeight) => void;
}) {
  const uploads = useUploadedFontsStore((s) => s.fonts);
  return (
    <Select
      id={ids.controlId}
      aria-labelledby={`${ids.labelId} ${ids.controlId}`}
      aria-describedby={ids.hintId}
      size="sm"
      className="w-40"
      value={String(value)}
      onValueChange={(next) => onChange(Number(next) as FontWeight)}
      options={weightChoices(family, value, uploads).map((weight) => ({
        value: String(weight),
        label: `${WEIGHT_NAMES[weight]} ${weight}`,
      }))}
    />
  );
}

/** A line height from 1 to 2. Null shows Auto. */
function LineHeightStepper({
  ids,
  noun,
  value,
  onChange,
}: {
  ids: RowIds;
  noun: string;
  value: number | null;
  onChange: (value: number) => void;
}) {
  return (
    <Stepper
      aria-labelledby={ids.labelId}
      aria-describedby={ids.hintId}
      noun={noun}
      value={value ?? AUTO_LINE_HEIGHT}
      display={value === null ? "Auto" : value.toFixed(2)}
      min={THEME_LINE_HEIGHT_MIN}
      max={THEME_LINE_HEIGHT_MAX}
      step={LINE_HEIGHT_STEP}
      onChange={(next) => onChange(clampLineHeight(next))}
    />
  );
}

/** Letter spacing in em. */
function LetterSpacingStepper({
  ids,
  noun,
  value,
  onChange,
}: {
  ids: RowIds;
  noun: string;
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <Stepper
      aria-labelledby={ids.labelId}
      aria-describedby={ids.hintId}
      noun={noun}
      value={value}
      display={`${value.toFixed(2)} em`}
      min={THEME_LETTER_SPACING_MIN}
      max={THEME_LETTER_SPACING_MAX}
      step={LETTER_SPACING_STEP}
      onChange={(next) => onChange(clampLetterSpacing(next))}
    />
  );
}

/** The surface each font row's picker lists fonts for and builds its list for. */
const FONT_ROW_SURFACES = {
  "terminal.fontFamily": "terminal",
  "editor.fontFamily": "code",
  "appearance.fontFamily": "chrome",
} as const satisfies Record<string, FontSurface>;

type FontRowKey = keyof typeof FONT_ROW_SURFACES;

/**
 * The font of one Text row: the shared font picker. A pick applies at once.
 * A typed list applies on blur or Enter, and Escape drops it. The picker
 * reads the text as a font list in our own quoted form, so only font names
 * reach CSS, the terminal and the editor. An empty list follows the theme
 * again, as Use theme does.
 */
export function FontFamilyField({
  ids,
  settingKey,
  value,
  shown,
  onCommit,
}: {
  ids: RowIds;
  /** The setting an empty list drops, so the theme's font applies. It also names the surface. */
  settingKey: FontRowKey;
  /** The user's font list in our quoted form. Empty while the theme decides. */
  value: string;
  /** The font list in effect now. */
  shown: string;
  /** Gets the list in our quoted form. */
  onCommit: (css: string) => void;
}) {
  return (
    <FontPicker
      label={SETTINGS[settingKey].label}
      labelledBy={ids.labelId}
      describedBy={ids.hintId}
      surface={FONT_ROW_SURFACES[settingKey]}
      value={value}
      shown={shown}
      commit="blur"
      unsetLabel="From theme"
      onChange={(list) => (list === "" ? followThemeSetting(settingKey) : onCommit(list))}
      className="w-72 max-w-full"
    />
  );
}
