import { useState } from "react";
import { Check, Monitor, Moon, Sun } from "lucide-react";
import { useTheme } from "@/theme/useTheme";
import { Button, SegmentedControl, Stepper, TextInput, cx } from "@/shared/ui/kit";
import {
  DEFAULT_TERMINAL_THEME,
  getTerminalTheme,
  terminalThemes,
  type ColorScheme,
} from "@/features/terminal/terminalThemes";
import {
  CODE_WEIGHTS,
  CODE_ZOOM_MAX,
  CODE_ZOOM_MIN,
  CODE_ZOOM_STEP,
  clampFontSize,
  useTerminalStore,
  type CodeWeight,
} from "@/features/terminal/terminalStore";
import {
  GROUP_LABELS,
  useSettingsStore,
  type GestureSettings,
  type ToolbarKeyGroup,
} from "./settingsStore";
import { LockSettings } from "@/features/lock/LockSettings";
import { DisconnectSection } from "./DisconnectSection";
import { InstallAppSection } from "@/features/pwa/InstallAppSection";
import { useDictationAvailable } from "@/features/dictation/useDictationAvailable";
import { useKeybindingsStore } from "@/features/keybindings/keybindingsStore";
import { shortcutLabel } from "@/features/keybindings/shortcutLabel";
import { KeyboardShortcutsSection } from "./KeyboardShortcutsSection";
import { SettingsFilesSection } from "./SettingsFilesSection";
import { UpdatesSection } from "@/features/updates/UpdatesSection";
import {
  SettingsRow,
  SettingsSection,
  SwitchRow,
  settingsFocus,
  settingsHint,
  settingsLabelFocus,
  type RowIds,
} from "./SettingsRows";

const WEIGHT_LABELS: Record<CodeWeight, string> = {
  400: "Regular",
  500: "Medium",
  600: "Semibold",
  700: "Bold",
};

/** Each option draws the cursor it picks, in the label's color. */
const CURSOR_OPTIONS = [
  { value: "block", label: "Block", mark: "h-3.5 w-2" },
  { value: "underline", label: "Underline", mark: "h-0.5 w-2 self-end" },
  { value: "bar", label: "Bar", mark: "h-3.5 w-0.5" },
] as const;

/** Agent keys first. They are the ones people come here for. */
const KEY_GROUPS: ToolbarKeyGroup[] = ["agent", "core", "edit", "nav", "symbol"];

/** Scrollback range the settings schema accepts. */
const SCROLLBACK_MIN = 100;
const SCROLLBACK_MAX = 100_000;

/** Only gestures the touch reducer reads. */
const GESTURES: [keyof GestureSettings, string][] = [
  ["swipeToSwitchSessions", "Swipe to switch sessions"],
  ["swipeToSwitchPanes", "Swipe to switch panes"],
  ["dragToScroll", "Drag to scroll history"],
  ["pinchToZoom", "Pinch to zoom"],
  ["longPressPaneMenu", "Long press a pane for options"],
];

/**
 * Every setting, as one page.
 *
 * Desktop shows it as a main-area tab, the phone as its Settings tab. Touch
 * adds the keyboard toolbar, gestures, haptics and auto zoom. Pointer adds
 * GPU rendering, the one renderer choice that only exists there.
 *
 * Most settings sync through the server. Font size, file text size and GPU
 * rendering stay on the device, and their rows say so.
 *
 * Sections read their stores field by field. The phone keeps this page
 * mounted while hidden, and a pinch writes `fontSize` many times a second.
 * Only the section showing font size should render for it.
 */
export function SettingsPanel({
  touch = true,
  className,
}: {
  touch?: boolean;
  className?: string;
}) {
  return (
    <div className={cx("@container overflow-y-auto overscroll-contain bg-surface-base", className)}>
      <div className="mx-auto w-full max-w-2xl space-y-8 px-4 pt-6 pb-16 @lg:px-8 @lg:pt-8">
        <header className="space-y-1">
          <h1 className="text-ui-xl text-balance">Settings</h1>
          <p className={settingsHint}>
            Settings sync through the server to every browser you sign in from. Terminal font size,
            file and diff text size and GPU rendering stay on this device.
          </p>
        </header>
        <AppearanceSection />
        <TextSection touch={touch} />
        <FileEditingSection />
        <TerminalSection touch={touch} />
        <SessionsSection />
        <KeyboardShortcutsSection touch={touch} />
        <MicrophoneSection />
        {touch && <KeyboardToolbarSection />}
        {touch && <TouchSection />}
        <SettingsFilesSection />
        <UpdatesSection />
        <LockSettings />
        <DisconnectSection />
        <InstallAppSection />
      </div>
    </div>
  );
}

function MicrophoneSection() {
  const available = useDictationAvailable();
  if (!available) return null;
  return (
    <SettingsSection
      title="Microphone"
      description="Audio is captured only while dictation is running."
    >
      <details className="px-4 py-1">
        <summary
          className={cx(
            "flex min-h-bar cursor-pointer items-center rounded-control font-chrome text-ui-md",
            "font-medium text-text",
            settingsFocus,
          )}
        >
          Remember microphone access
        </summary>
        <div className="space-y-2 pb-3 text-ui-sm leading-5 text-text-muted">
          <p>
            Browser controls permission for each site and device. To avoid repeated prompts, choose
            Allow for this site.
          </p>
          <p>iPhone Safari: Page Menu &gt; Website Settings &gt; Microphone &gt; Allow.</p>
          <p>Mac Safari: Settings &gt; Websites &gt; Microphone &gt; Allow.</p>
          <p>
            Chrome: site controls beside address bar &gt; Site settings &gt; Microphone &gt; Allow.
          </p>
          <p>
            Permission is reused between recordings while app stays open. Microphone stays muted
            between recordings and is released when app hides, locks, or disconnects.
          </p>
        </div>
      </details>
    </SettingsSection>
  );
}

function AppearanceSection() {
  const { theme, resolvedTheme, setTheme } = useTheme();
  const themeName = useTerminalStore((s) => s.themeName);
  const setThemeName = useTerminalStore((s) => s.setThemeName);

  return (
    <SettingsSection title="Appearance">
      <SettingsRow label="App theme" hint="System follows your device." textLabel>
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
      <SettingsRow label="Terminal theme" stacked textLabel>
        {(ids) => (
          <ThemeGrid
            ids={ids}
            value={themeName}
            onChange={setThemeName}
            scheme={resolvedTheme === "light" ? "light" : "dark"}
          />
        )}
      </SettingsRow>
    </SettingsSection>
  );
}

/** Terminal color schemes as native radios, each card a small preview. */
function ThemeGrid({
  ids,
  value,
  onChange,
  scheme,
}: {
  ids: RowIds;
  value: string;
  onChange: (name: string) => void;
  scheme: ColorScheme;
}) {
  const options = [
    // Follows App theme above, the way System follows the device. Previews
    // whichever tmuxde palette is showing now.
    {
      key: DEFAULT_TERMINAL_THEME,
      name: "Match app",
      theme: getTerminalTheme(DEFAULT_TERMINAL_THEME, scheme),
    },
    ...Object.entries(terminalThemes).map(([key, theme]) => ({
      key,
      name: theme.name,
      theme,
    })),
  ];
  return (
    <div
      role="radiogroup"
      aria-labelledby={ids.labelId}
      className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-2"
    >
      {options.map(({ key, name, theme }) => (
        <label
          key={key}
          className={cx(
            "group cursor-pointer rounded-panel border border-line bg-surface-base p-1",
            "transition-colors hover:border-line-strong",
            "has-[:checked]:border-brand has-[:checked]:ring-1 has-[:checked]:ring-brand",
            settingsLabelFocus,
          )}
        >
          <input
            type="radio"
            name={ids.controlId}
            value={key}
            checked={value === key}
            onChange={() => onChange(key)}
            className="sr-only"
          />
          {/* 4px inside an 8px card, so the preview takes 4px. */}
          <div
            aria-hidden
            className="space-y-1.5 rounded px-2.5 py-2 font-mono text-ui-sm"
            style={{ backgroundColor: theme.background, color: theme.foreground }}
          >
            <div className="truncate">
              <span style={{ color: theme.green }}>~</span>{" "}
              <span style={{ color: theme.blue }}>git</span> status
            </div>
            <div className="flex gap-1">
              {[theme.red, theme.yellow, theme.green, theme.cyan, theme.blue, theme.magenta].map(
                (color, index) => (
                  <span
                    key={index}
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: color }}
                  />
                ),
              )}
            </div>
          </div>
          <div className="flex items-center justify-between gap-2 px-1.5 pt-1.5 pb-0.5">
            <span className="font-chrome text-ui-md text-text">{name}</span>
            <Check
              aria-hidden
              className="h-3.5 w-3.5 shrink-0 text-brand opacity-0 group-has-[:checked]:opacity-100"
            />
          </div>
        </label>
      ))}
    </div>
  );
}

/** "This device." first, then the row's own hint. */
function DeviceHint({ children }: { children?: React.ReactNode }) {
  return (
    <>
      <span className="font-medium text-text">This device.</span>
      {children ? <> {children}</> : null}
    </>
  );
}

function TextSection({ touch }: { touch: boolean }) {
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

  return (
    <SettingsSection title="Text">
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
        hint="At Bold, bold output looks like the rest."
        textLabel
      >
        {(ids) => <WeightPicker ids={ids} value={terminalWeight} onChange={setTerminalWeight} />}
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
      <SettingsRow label="File and diff text weight" hint="Files, diffs and the editor." textLabel>
        {(ids) => <WeightPicker ids={ids} value={codeWeight} onChange={setCodeWeight} />}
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

function TerminalSection({ touch }: { touch: boolean }) {
  const cursorStyle = useTerminalStore((s) => s.cursorStyle);
  const setCursorStyle = useTerminalStore((s) => s.setCursorStyle);
  const cursorBlink = useTerminalStore((s) => s.cursorBlink);
  const setCursorBlink = useTerminalStore((s) => s.setCursorBlink);
  const copyOnSelect = useTerminalStore((s) => s.copyOnSelect);
  const setCopyOnSelect = useTerminalStore((s) => s.setCopyOnSelect);
  const gpuRendering = useTerminalStore((s) => s.gpuRendering);
  const setGpuRendering = useTerminalStore((s) => s.setGpuRendering);

  return (
    <SettingsSection title="Terminal">
      <SettingsRow label="Cursor" textLabel>
        {(ids) => (
          <SegmentedControl
            name={ids.controlId}
            aria-labelledby={ids.labelId}
            aria-describedby={ids.hintId}
            value={cursorStyle}
            onChange={setCursorStyle}
            options={CURSOR_OPTIONS.map((option) => ({
              value: option.value,
              label: option.label,
              icon: (
                <span aria-hidden className="flex h-3.5 w-2 justify-center">
                  <span className={cx("rounded-[1px] bg-current", option.mark)} />
                </span>
              ),
            }))}
          />
        )}
      </SettingsRow>
      <SwitchRow label="Blink the cursor" checked={cursorBlink} onChange={setCursorBlink} />
      <SwitchRow
        label="Copy on select"
        hint="Copy selected terminal text, including copies from tmux and terminal apps."
        checked={copyOnSelect}
        onChange={setCopyOnSelect}
      />
      <SettingsRow label="Scrollback lines" hint="How far back you can scroll. 100 to 100,000.">
        {(ids) => <ScrollbackInput ids={ids} />}
      </SettingsRow>
      {!touch && (
        <SwitchRow
          label="GPU rendering"
          hint={
            <DeviceHint>
              Faster with heavy output. Text looks softer. Applies after reload.
            </DeviceHint>
          }
          checked={gpuRendering}
          onChange={setGpuRendering}
        />
      )}
    </SettingsSection>
  );
}

/**
 * Pane grids: the Sessions panel or tab, the overview and the phone's pane
 * sheet. Every one of them reads this switch.
 */
function SessionsSection() {
  const showPaneIndexes = useSettingsStore((s) => s.showPaneIndexes);
  const setShowPaneIndexes = useSettingsStore((s) => s.setShowPaneIndexes);
  const terminalsFirst = useSettingsStore((s) => s.keepTerminalTabsFirst);
  const setTerminalsFirst = useSettingsStore((s) => s.setKeepTerminalTabsFirst);

  return (
    <SettingsSection title="Sessions">
      <SwitchRow
        label="Keep terminal tabs first"
        hint="Keep sessions before other tabs. New tabs open after last terminal. Reorder within each group."
        checked={terminalsFirst}
        onChange={setTerminalsFirst}
      />
      <SwitchRow
        label="Show pane indexes"
        hint="The number tmux gives each pane, in the corner of its box."
        checked={showPaneIndexes}
        onChange={setShowPaneIndexes}
      />
    </SettingsSection>
  );
}

/**
 * Commits on blur or Enter, so typing 10000 never passes through 1.
 *
 * The draft exists only while the user edits. Otherwise the field shows the
 * stored value, so it never needs copying back after a commit.
 */
function ScrollbackInput({ ids }: { ids: RowIds }) {
  const scrollback = useTerminalStore((s) => s.scrollback);
  const setScrollback = useTerminalStore((s) => s.setScrollback);
  const [draft, setDraft] = useState<string | null>(null);

  const commit = () => {
    const lines = Number(draft ?? scrollback);
    setScrollback(Math.max(SCROLLBACK_MIN, Math.min(SCROLLBACK_MAX, Math.round(lines) || 1000)));
    setDraft(null);
  };

  return (
    <TextInput
      id={ids.controlId}
      aria-describedby={ids.hintId}
      size="sm"
      align="end"
      className="w-28"
      type="number"
      inputMode="numeric"
      min={SCROLLBACK_MIN}
      max={SCROLLBACK_MAX}
      step={500}
      value={draft ?? String(scrollback)}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
      }}
    />
  );
}

function KeyboardToolbarSection() {
  const toolbarKeys = useSettingsStore((s) => s.toolbarKeys);
  const toggleToolbarKey = useSettingsStore((s) => s.toggleToolbarKey);
  const resetToolbarKeys = useSettingsStore((s) => s.resetToolbarKeys);

  return (
    <SettingsSection
      title="Pinned terminal keys"
      description="Choose keys shown in Controls > Keys > Pinned keys. Esc, Tab, Ctrl, Alt, and arrows stay beside terminal."
      action={
        <Button variant="ghost" size="sm" onClick={() => resetToolbarKeys()}>
          Reset keys
        </Button>
      }
    >
      {KEY_GROUPS.map((group) => {
        const keys = toolbarKeys.filter((k) => k.group === group && k.group !== "core");
        if (keys.length === 0) return null;
        return (
          <SettingsRow key={group} label={GROUP_LABELS[group]} stacked textLabel>
            {(ids) => (
              <div role="group" aria-labelledby={ids.labelId} className="flex flex-wrap gap-1.5">
                {keys.map((key) => (
                  <button
                    key={key.id}
                    type="button"
                    aria-pressed={key.visible}
                    aria-label={key.hint ? `${key.label}, ${key.hint}` : undefined}
                    title={key.hint}
                    onClick={() => toggleToolbarKey(key.id)}
                    className={cx(
                      "min-h-control rounded-control border px-2.5 font-chrome text-ui-md",
                      "transition-colors pointer-coarse:min-h-touch",
                      settingsFocus,
                      // Solid when shown, dashed when hidden. Not color alone.
                      key.visible
                        ? "border-brand bg-brand/10 text-text"
                        : "border-dashed border-line-strong text-text-muted hover:text-text",
                    )}
                  >
                    {key.label}
                  </button>
                ))}
              </div>
            )}
          </SettingsRow>
        );
      })}
    </SettingsSection>
  );
}

function TouchSection() {
  const gestures = useSettingsStore((s) => s.gestures);
  const setGesture = useSettingsStore((s) => s.setGesture);
  const autoZoom = useSettingsStore((s) => s.autoZoom);
  const setAutoZoom = useSettingsStore((s) => s.setAutoZoom);
  const hapticEnabled = useSettingsStore((s) => s.hapticEnabled);
  const setHapticEnabled = useSettingsStore((s) => s.setHapticEnabled);

  return (
    <SettingsSection title="Touch">
      {GESTURES.map(([key, label]) => (
        <SwitchRow
          key={key}
          label={label}
          checked={gestures[key]}
          onChange={(checked) => setGesture(key, checked)}
        />
      ))}
      <SwitchRow
        label="Zoom the active pane"
        hint="When you open a session or split a pane."
        checked={autoZoom}
        onChange={setAutoZoom}
      />
      <SwitchRow label="Vibrate on key press" checked={hapticEnabled} onChange={setHapticEnabled} />
    </SettingsSection>
  );
}

function FileEditingSection() {
  const autoSave = useSettingsStore((state) => state.autoSave);
  const setAutoSave = useSettingsStore((state) => state.setAutoSave);
  const wrap = useSettingsStore((state) => state.wrapLines);
  const setWrap = useSettingsStore((state) => state.setWrapLines);
  const rendered = useSettingsStore((state) => state.markdownPreview);
  const setRendered = useSettingsStore((state) => state.setMarkdownPreview);
  return (
    <SettingsSection title="File editing">
      <SwitchRow
        label="Autosave"
        hint="Save after one second without typing. Conflicts and connection loss pause autosave."
        checked={autoSave}
        onChange={setAutoSave}
      />
      <SwitchRow
        label="Wrap long lines"
        hint="Fit long lines to editor width in files and diffs."
        checked={wrap}
        onChange={setWrap}
      />
      <SwitchRow
        label="Render Markdown"
        hint="Show Markdown preview. Turn off to edit source."
        checked={rendered}
        onChange={setRendered}
      />
    </SettingsSection>
  );
}
