import { useId, useState, useSyncExternalStore } from "react";
import { Button, SegmentedControl, Stepper, TextInput } from "@/shared/ui/kit";
import {
  CODE_WEIGHTS,
  CODE_ZOOM_MAX,
  CODE_ZOOM_MIN,
  CODE_ZOOM_STEP,
  clampFontSize,
  useTerminalStore,
  type CodeWeight,
} from "@/features/terminal/terminalStore";
import { parseFontFamily } from "@/features/theming/fontFamily";
import { useKeybindingsStore } from "@/features/keybindings/keybindingsStore";
import { shortcutLabel } from "@/features/keybindings/shortcutLabel";
import {
  followThemeFont,
  getThemeFontSources,
  subscribeThemeFontSources,
  type ThemeFontSettingKey,
  type ThemeFontSource,
} from "./settingsBridge";
import { DeviceHint, HintLead, SettingsRow, SettingsSection, type RowIds } from "./SettingsRows";

const WEIGHT_LABELS: Record<CodeWeight, string> = {
  400: "Regular",
  500: "Medium",
  600: "Semibold",
  700: "Bold",
};

const RESET_LABELS: Record<ThemeFontSettingKey, string> = {
  "terminal.fontFamily": "Use the theme's terminal font",
  "terminal.fontWeight": "Use the theme's terminal weight",
  "editor.fontWeight": "Use the theme's file and diff weight",
};

/** Where each font setting comes from now. Renders only when one changes. */
function useFontSources() {
  return useSyncExternalStore(subscribeThemeFontSources, getThemeFontSources, getThemeFontSources);
}

/** "From theme." or "Custom." first, then the row's own hint. */
function SourceHint({ source, children }: { source: ThemeFontSource; children?: React.ReactNode }) {
  return <HintLead lead={source === "custom" ? "Custom." : "From theme."}>{children}</HintLead>;
}

/** Shown while the user's value wins. Drops it, so the theme's value applies. */
function ResetToTheme({ settingKey }: { settingKey: ThemeFontSettingKey }) {
  return (
    <Button
      size="sm"
      variant="ghost"
      aria-label={`Reset to theme. ${RESET_LABELS[settingKey]}`}
      onClick={() => followThemeFont(settingKey)}
    >
      Reset to theme
    </Button>
  );
}

/**
 * Terminal and code text: font, sizes and weights.
 *
 * Font and weights follow the active theme until the user picks one. Each
 * of those rows says which applies and resets to the theme. Sizes stay on
 * this device.
 */
export function TextSection({ touch }: { touch: boolean }) {
  const keymap = useKeybindingsStore((s) => s.keymap);
  const zoomIn = shortcutLabel("terminal.zoomIn", keymap);
  const zoomOut = shortcutLabel("terminal.zoomOut", keymap);
  const zoomKeys = !touch && zoomIn && zoomOut ? `${zoomIn} and ${zoomOut}` : null;
  const fontSize = useTerminalStore((s) => s.fontSize);
  const setFontSize = useTerminalStore((s) => s.setFontSize);
  const terminalWeight = useTerminalStore((s) => s.terminalWeight);
  const setTerminalWeight = useTerminalStore((s) => s.setTerminalWeight);
  const codeWeight = useTerminalStore((s) => s.codeWeight);
  const setCodeWeight = useTerminalStore((s) => s.setCodeWeight);
  const codeZoom = useTerminalStore((s) => s.codeZoom);
  const setCodeZoom = useTerminalStore((s) => s.setCodeZoom);
  const sources = useFontSources();

  return (
    <SettingsSection title="Text">
      <SettingsRow
        label="Terminal font"
        hint={
          <SourceHint source={sources["terminal.fontFamily"]}>
            Font names in order, separated by commas. Installed or bundled fonts only.
          </SourceHint>
        }
      >
        {(ids) => (
          <div className="flex flex-wrap items-start gap-2">
            <TerminalFontInput ids={ids} />
            {sources["terminal.fontFamily"] === "custom" && (
              <ResetToTheme settingKey="terminal.fontFamily" />
            )}
          </div>
        )}
      </SettingsRow>
      <SettingsRow
        label="Terminal font size"
        hint={<DeviceHint>{zoomKeys && `${zoomKeys} also work in the terminal.`}</DeviceHint>}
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
            onChange={setFontSize}
          />
        )}
      </SettingsRow>
      <SettingsRow
        label="Terminal font weight"
        hint={
          <SourceHint source={sources["terminal.fontWeight"]}>
            At Bold, bold output looks like the rest.
          </SourceHint>
        }
        textLabel
      >
        {(ids) => (
          <div className="flex flex-wrap items-center gap-2">
            <WeightPicker ids={ids} value={terminalWeight} onChange={setTerminalWeight} />
            {sources["terminal.fontWeight"] === "custom" && (
              <ResetToTheme settingKey="terminal.fontWeight" />
            )}
          </div>
        )}
      </SettingsRow>
      <SettingsRow
        label="File and diff text size"
        hint={
          <DeviceHint>
            {zoomKeys ? `${zoomKeys} also work in a file or diff.` : "Files, diffs and the editor."}
          </DeviceHint>
        }
        textLabel
      >
        {(ids) => (
          <Stepper
            aria-labelledby={ids.labelId}
            aria-describedby={ids.hintId}
            noun="file and diff text size"
            value={codeZoom}
            display={`${Math.round(codeZoom * 100)}%`}
            min={CODE_ZOOM_MIN}
            max={CODE_ZOOM_MAX}
            step={CODE_ZOOM_STEP}
            onChange={setCodeZoom}
          />
        )}
      </SettingsRow>
      <SettingsRow
        label="File and diff text weight"
        hint={
          <SourceHint source={sources["editor.fontWeight"]}>
            Files, diffs and the editor.
          </SourceHint>
        }
        textLabel
      >
        {(ids) => (
          <div className="flex flex-wrap items-center gap-2">
            <WeightPicker ids={ids} value={codeWeight} onChange={setCodeWeight} />
            {sources["editor.fontWeight"] === "custom" && (
              <ResetToTheme settingKey="editor.fontWeight" />
            )}
          </div>
        )}
      </SettingsRow>
    </SettingsSection>
  );
}

function WeightPicker({
  ids,
  value,
  onChange,
}: {
  ids: RowIds;
  value: CodeWeight;
  onChange: (weight: CodeWeight) => void;
}) {
  return (
    <SegmentedControl
      name={ids.controlId}
      aria-labelledby={ids.labelId}
      aria-describedby={ids.hintId}
      value={value}
      onChange={onChange}
      options={CODE_WEIGHTS.map((weight) => ({
        value: weight,
        label: WEIGHT_LABELS[weight],
        // Each label previews its own weight in the code face.
        mono: true,
        style: { fontWeight: weight },
      }))}
    />
  );
}

/**
 * Commits on blur or Enter. Empty follows the theme again. The text is
 * read as a font list and stored in our own quoted form, so only font
 * names reach the terminal.
 */
function TerminalFontInput({ ids }: { ids: RowIds }) {
  const fontFamily = useTerminalStore((s) => s.fontFamily);
  const setFontFamily = useTerminalStore((s) => s.setFontFamily);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();

  const commit = () => {
    if (draft === null) return;
    const text = draft.trim();
    if (text === "") {
      followThemeFont("terminal.fontFamily");
      setDraft(null);
      setError(null);
      return;
    }
    const parsed = parseFontFamily(text);
    if (!parsed.ok) {
      setError(`${parsed.reason}.`);
      return;
    }
    if (parsed.value.css !== fontFamily) setFontFamily(parsed.value.css);
    setDraft(null);
    setError(null);
  };

  return (
    <div className="w-72 max-w-full space-y-1">
      <TextInput
        id={ids.controlId}
        aria-describedby={
          [ids.hintId, error ? errorId : undefined].filter(Boolean).join(" ") || undefined
        }
        error={error ?? undefined}
        size="sm"
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        maxLength={256}
        value={draft ?? fontFamily}
        onChange={(event) => {
          setDraft(event.target.value);
          setError(null);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
          if (event.key === "Escape" && draft !== null) {
            event.preventDefault();
            setDraft(null);
            setError(null);
          }
        }}
      />
      {error && (
        <p id={errorId} role="alert" className="text-ui-sm text-signal-failed">
          {error}
        </p>
      )}
    </div>
  );
}
