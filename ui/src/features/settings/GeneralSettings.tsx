import { useState } from "react";
import { Button, SegmentedControl, Select, Stepper, TextInput, cx } from "@/shared/ui/kit";
import {
  CURSOR_INACTIVE_STYLES,
  useTerminalStore,
  type CursorInactiveStyle,
} from "@/features/terminal/terminalStore";
import { InstallAppSection } from "@/features/pwa/InstallAppSection";
import { useDictationAvailable } from "@/features/dictation/useDictationAvailable";
import { UpdatesSection } from "@/features/updates/UpdatesSection";
import {
  EDITOR_CURSOR_BLINKING,
  EDITOR_CURSOR_STYLES,
  EDITOR_LINE_NUMBERS,
  EDITOR_TAB_SIZE_MAX,
  EDITOR_TAB_SIZE_MIN,
  EDITOR_WHITESPACE,
  GROUP_LABELS,
  useSettingsStore,
  type EditorSettings,
  type GestureSettings,
  type ToolbarKeyGroup,
} from "./settingsStore";
import { SETTINGS, type SettingKey } from "./settingsSchema";
import { DisconnectSection } from "./DisconnectSection";
import { DevicesSection } from "./DevicesSection";
import { KeyboardShortcutsSection } from "./KeyboardShortcutsSection";
import { SettingsFilesSection } from "./SettingsFilesSection";
import {
  DeviceHint,
  SettingsRow,
  SettingsSection,
  SwitchRow,
  settingsFocus,
  type RowIds,
} from "./SettingsRows";

/** Each option draws the cursor it picks, in the label's color. */
const CURSOR_OPTIONS = [
  { value: "block", label: "Block", mark: "h-3.5 w-2" },
  { value: "underline", label: "Underline", mark: "h-0.5 w-2 self-end" },
  { value: "bar", label: "Bar", mark: "h-3.5 w-0.5" },
] as const;

/** Names of the choices of each select below. */
const LINE_NUMBER_LABELS: Record<EditorSettings["lineNumbers"], string> = {
  on: "On",
  off: "Off",
  relative: "Relative",
};
const WHITESPACE_LABELS: Record<EditorSettings["renderWhitespace"], string> = {
  none: "None",
  boundary: "Boundary",
  selection: "In selection",
  trailing: "Trailing",
  all: "All",
};
const EDITOR_CURSOR_LABELS: Record<EditorSettings["cursorStyle"], string> = {
  line: "Line",
  block: "Block",
  underline: "Underline",
  "line-thin": "Thin line",
  "block-outline": "Block outline",
  "underline-thin": "Thin underline",
};
const CURSOR_BLINKING_LABELS: Record<EditorSettings["cursorBlinking"], string> = {
  blink: "Blink",
  smooth: "Smooth",
  phase: "Phase",
  expand: "Expand",
  solid: "Solid",
};
const INACTIVE_CURSOR_LABELS: Record<CursorInactiveStyle, string> = {
  outline: "Outline",
  block: "Block",
  bar: "Bar",
  underline: "Underline",
  none: "Hidden",
};

/** Contrast choices. 4.5:1 is the web text minimum and today's value. */
const CONTRAST_RATIOS = [1, 3, 4.5, 7, 21] as const;

function contrastLabel(ratio: number): string {
  return ratio === 1 ? "Off" : `${ratio}:1`;
}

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
 * The General tab of Settings: files, the editor, terminal, sessions, shortcuts,
 * microphone, phone keys and touch, settings files, updates, devices and
 * the connection. Touch means the phone layout. It adds the keyboard
 * toolbar, gestures, haptics and auto zoom. Pointer adds GPU rendering,
 * the one renderer choice that only exists there.
 *
 * SettingsPanel loads this module the first time the tab shows, so its
 * code stays out of the app's first load.
 */
export function GeneralSettings({ touch }: { touch: boolean }) {
  return (
    <>
      <FileEditingSection />
      <EditorSection />
      <TerminalSection touch={touch} />
      <SessionsSection />
      <KeyboardShortcutsSection touch={touch} />
      <MicrophoneSection />
      {touch && <KeyboardToolbarSection />}
      {touch && <TouchSection />}
      <SettingsFilesSection />
      <UpdatesSection />
      <DevicesSection />
      <DisconnectSection />
      <InstallAppSection />
    </>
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
            between recordings and is released when app hides or disconnects.
          </p>
        </div>
      </details>
    </SettingsSection>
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
  const inactiveStyle = useTerminalStore((s) => s.cursorInactiveStyle);
  const setInactiveStyle = useTerminalStore((s) => s.setCursorInactiveStyle);
  const contrast = useTerminalStore((s) => s.minimumContrastRatio);
  const setContrast = useTerminalStore((s) => s.setMinimumContrastRatio);
  const boldIsBright = useTerminalStore((s) => s.boldIsBright);
  const setBoldIsBright = useTerminalStore((s) => s.setBoldIsBright);
  // A ratio set in the file shows as a choice too.
  const ratios = (CONTRAST_RATIOS as readonly number[]).includes(contrast)
    ? CONTRAST_RATIOS
    : [...CONTRAST_RATIOS, contrast].sort((a, b) => a - b);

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
      <SettingsRow
        label={SETTINGS["terminal.cursorInactiveStyle"].label}
        reveal="terminal.cursorInactiveStyle"
        hint="While another part of the app has focus."
        textLabel
      >
        {(ids) => (
          <OptionSelect
            ids={ids}
            value={inactiveStyle}
            values={CURSOR_INACTIVE_STYLES}
            labels={INACTIVE_CURSOR_LABELS}
            onChange={setInactiveStyle}
          />
        )}
      </SettingsRow>
      <SettingsRow
        label={SETTINGS["terminal.minimumContrastRatio"].label}
        reveal="terminal.minimumContrastRatio"
        hint="Text colors move until they reach this contrast with their background. 4.5:1 is the usual minimum for text."
        textLabel
      >
        {(ids) => (
          <Select
            id={ids.controlId}
            aria-labelledby={`${ids.labelId} ${ids.controlId}`}
            aria-describedby={ids.hintId}
            size="sm"
            className="w-32"
            value={String(contrast)}
            onValueChange={(ratio) => setContrast(Number(ratio))}
            options={ratios.map((ratio) => ({ value: String(ratio), label: contrastLabel(ratio) }))}
          />
        )}
      </SettingsRow>
      <SwitchRow
        label={SETTINGS["terminal.boldIsBright"].label}
        reveal="terminal.boldIsBright"
        hint="Bold text in the first eight colors uses their bright versions."
        checked={boldIsBright}
        onChange={setBoldIsBright}
      />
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

/** One choice from a list of strings, named by `labels`. */
function OptionSelect<T extends string>({
  ids,
  value,
  values,
  labels,
  onChange,
}: {
  ids: RowIds;
  value: T;
  values: readonly T[];
  labels: Readonly<Record<T, string>>;
  onChange: (value: T) => void;
}) {
  return (
    <Select
      id={ids.controlId}
      aria-labelledby={`${ids.labelId} ${ids.controlId}`}
      aria-describedby={ids.hintId}
      size="sm"
      className="w-40"
      value={value}
      onValueChange={onChange}
      options={values.map((option) => ({ value: option, label: labels[option] }))}
    />
  );
}

/** Label of an `editor.*` row, from the settings registry. */
function editorLabel(field: keyof EditorSettings): string {
  return SETTINGS[`editor.${field}` as SettingKey].label;
}

/**
 * The file editor and the conflict diff: minimap, line numbers,
 * whitespace, cursor, scrolling, brackets, guides, sticky scroll and tab
 * size. The diff keeps its minimap off.
 */
function EditorSection() {
  const editor = useSettingsStore((state) => state.editor);
  const set = useSettingsStore((state) => state.setEditorSetting);
  const switchRow = (
    field: "minimap" | "smoothScrolling" | "bracketPairColors" | "indentGuides" | "stickyScroll",
    hint: string,
  ) => (
    <SwitchRow
      label={editorLabel(field)}
      reveal={`editor.${field}`}
      hint={hint}
      checked={editor[field]}
      onChange={(on) => set(field, on)}
    />
  );
  return (
    <SettingsSection title="Editor">
      <SettingsRow
        label={editorLabel("lineNumbers")}
        reveal="editor.lineNumbers"
        hint="Relative counts lines from the cursor."
        textLabel
      >
        {(ids) => (
          <OptionSelect
            ids={ids}
            value={editor.lineNumbers}
            values={EDITOR_LINE_NUMBERS}
            labels={LINE_NUMBER_LABELS}
            onChange={(value) => set("lineNumbers", value)}
          />
        )}
      </SettingsRow>
      <SettingsRow
        label={editorLabel("renderWhitespace")}
        reveal="editor.renderWhitespace"
        hint="Which spaces and tabs show as marks. Boundary skips single spaces between words."
        textLabel
      >
        {(ids) => (
          <OptionSelect
            ids={ids}
            value={editor.renderWhitespace}
            values={EDITOR_WHITESPACE}
            labels={WHITESPACE_LABELS}
            onChange={(value) => set("renderWhitespace", value)}
          />
        )}
      </SettingsRow>
      <SettingsRow label={editorLabel("cursorStyle")} reveal="editor.cursorStyle" textLabel>
        {(ids) => (
          <OptionSelect
            ids={ids}
            value={editor.cursorStyle}
            values={EDITOR_CURSOR_STYLES}
            labels={EDITOR_CURSOR_LABELS}
            onChange={(value) => set("cursorStyle", value)}
          />
        )}
      </SettingsRow>
      <SettingsRow
        label={editorLabel("cursorBlinking")}
        reveal="editor.cursorBlinking"
        hint="Solid does not blink."
        textLabel
      >
        {(ids) => (
          <OptionSelect
            ids={ids}
            value={editor.cursorBlinking}
            values={EDITOR_CURSOR_BLINKING}
            labels={CURSOR_BLINKING_LABELS}
            onChange={(value) => set("cursorBlinking", value)}
          />
        )}
      </SettingsRow>
      <SettingsRow
        label={editorLabel("tabSize")}
        reveal="editor.tabSize"
        hint="Columns a tab character takes. Files indented with spaces keep the width they use."
        textLabel
      >
        {(ids) => (
          <Stepper
            aria-labelledby={ids.labelId}
            aria-describedby={ids.hintId}
            noun="tab size"
            value={editor.tabSize}
            display={String(editor.tabSize)}
            min={EDITOR_TAB_SIZE_MIN}
            max={EDITOR_TAB_SIZE_MAX}
            onChange={(size) => set("tabSize", size)}
          />
        )}
      </SettingsRow>
      {switchRow("minimap", "A small map of the file beside the editor.")}
      {switchRow(
        "stickyScroll",
        "Keep the lines of the current scope at the top while you scroll.",
      )}
      {switchRow("bracketPairColors", "Each level of brackets gets its own color.")}
      {switchRow("indentGuides", "A line at each indent level.")}
      {switchRow("smoothScrolling", "Animate scrolling in the editor.")}
    </SettingsSection>
  );
}
