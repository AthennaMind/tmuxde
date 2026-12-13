import { useMemo, useRef, useState } from "react";
import { USER_DOCUMENT_EMPTY } from "@/protocol";
import { Button, ConfirmDialog, cx, toast } from "@/shared/ui/kit";
import { DocumentImport } from "./DocumentImport";
import { exportUserDocument } from "./settingsExport";
import { settingsCount } from "./settingsSchema";
import { KEYBOARD_SHORTCUTS_SECTION, revealSettingsSection } from "./settingsReveal";
import { SettingsRow, SettingsSection, settingsFocus } from "./SettingsRows";
import {
  flushSettingsSave,
  flushThemesSave,
  readThemesText,
  useUserDocumentsStore,
} from "./userDocumentsStore";

/** Themes and device entries in the themes file. Null when it is broken. */
function themesCounts(text: string): { themes: number; devices: number } | null {
  const read = readThemesText(text);
  if (!read.valid) return null;
  return {
    themes: read.document.themes?.length ?? 0,
    devices: Object.keys(read.document.devices ?? {}).length,
  };
}

function plural(count: number, one: string, other: string): string {
  return count === 1 ? `1 ${one}` : `${count} ${other}`;
}

function settingsSummary(count: number | null): string {
  if (count === null) return "The settings file has errors.";
  return `The settings file has ${plural(count, "setting", "settings")}.`;
}

function themesSummary(counts: { themes: number; devices: number } | null): string {
  if (counts === null) return "The themes file has errors.";
  const themes = plural(counts.themes, "theme", "themes");
  if (counts.devices === 0) return `The themes file has ${themes}.`;
  const devices = plural(counts.devices, "device", "devices");
  return `The themes file has ${themes} and the theme choices of ${devices}.`;
}

type ResetTarget = "settings" | "themes";

/**
 * The synced documents as files: export, import and reset.
 *
 * Import a file takes any of them. Keyboard shortcuts has the same buttons
 * for the keybindings file, plus its own Reset all. The themes row imports
 * themes only, and merges them by id. This section keeps the files side by
 * side for moving them to another server.
 */
export function SettingsFilesSection() {
  const text = useUserDocumentsStore((s) => s.documents.settings.text);
  const themesText = useUserDocumentsStore((s) => s.documents.themes.text);
  return <SettingsFilesList text={text} themesText={themesText} />;
}

/**
 * The section for given settings and themes texts. Split out so tests
 * render it with fixed values: a server render reads only initial store
 * state.
 */
export function SettingsFilesList({
  text,
  themesText = USER_DOCUMENT_EMPTY.themes,
}: {
  text: string;
  themesText?: string;
}) {
  // Null when the file is broken. Reset still empties it.
  const count = useMemo(() => settingsCount(text), [text]);
  const themes = useMemo(() => themesCounts(themesText), [themesText]);
  // The target outlives the open state, so the closing dialog keeps its text.
  const [confirming, setConfirming] = useState(false);
  const [target, setTarget] = useState<ResetTarget>("settings");
  const [resetting, setResetting] = useState(false);
  const exportRef = useRef<HTMLButtonElement>(null);
  const resetRef = useRef<HTMLButtonElement>(null);
  const themesExportRef = useRef<HTMLButtonElement>(null);
  const themesResetRef = useRef<HTMLButtonElement>(null);
  const themesEmpty = themes !== null && themes.themes === 0 && themes.devices === 0;

  function confirmReset(next: ResetTarget) {
    setTarget(next);
    setConfirming(true);
  }

  async function reset() {
    setResetting(true);
    // A change still waiting for its save would land on top of the reset.
    await (target === "settings" ? flushSettingsSave() : flushThemesSave());
    const outcome = await useUserDocumentsStore
      .getState()
      .save(target, USER_DOCUMENT_EMPTY[target]);
    setResetting(false);
    setConfirming(false);
    if (outcome === "saved" || outcome === "unchanged") {
      toast.success(
        target === "settings"
          ? "All settings use their defaults again"
          : "Your themes are removed. Built in themes stay.",
      );
      return;
    }
    // The sync toasts conflicts and failed saves already.
    if (outcome === "conflict") useUserDocumentsStore.getState().dismissConflict(target);
  }

  const settingsDescription = `${settingsSummary(count)} Resetting empties it, and every browser uses the default settings again. Settings marked This device, keyboard shortcuts and themes stay as they are.`;
  const themesDescription = `${themesSummary(themes)} Resetting empties it on every browser. Devices that use one of these themes go back to the tmuxde theme. Settings and keyboard shortcuts stay as they are.`;

  return (
    <>
      <SettingsSection
        title="Settings files"
        description="Settings, keybindings and themes are JSON files on the server. Export them to keep a copy or to move them to another server."
      >
        <SettingsRow
          label="Settings"
          hint="Synced settings only. Settings marked This device are left out, and Reset keeps them."
          textLabel
        >
          {() => (
            <div className="flex flex-wrap gap-2">
              <Button ref={exportRef} size="sm" onClick={() => exportUserDocument("settings")}>
                Export settings
              </Button>
              {count !== 0 && (
                <Button ref={resetRef} size="sm" onClick={() => confirmReset("settings")}>
                  Reset settings
                </Button>
              )}
            </div>
          )}
        </SettingsRow>
        <SettingsRow
          label="Keybindings"
          hint={
            <>
              Your changes to the default shortcuts.{" "}
              <button
                type="button"
                className={cx(
                  "rounded-sm font-medium text-text underline underline-offset-2 hover:text-brand",
                  settingsFocus,
                )}
                onClick={() => revealSettingsSection(KEYBOARD_SHORTCUTS_SECTION)}
              >
                Keyboard shortcuts
              </button>{" "}
              has the same buttons and Reset all.
            </>
          }
          textLabel
        >
          {() => (
            <Button size="sm" onClick={() => exportUserDocument("keybindings")}>
              Export keybindings
            </Button>
          )}
        </SettingsRow>
        <SettingsRow
          label="Themes"
          hint="Your themes and the theme each device uses. Import adds themes and replaces those with the same id."
          textLabel
        >
          {() => (
            <div className="flex flex-wrap gap-2">
              <Button ref={themesExportRef} size="sm" onClick={() => exportUserDocument("themes")}>
                Export themes
              </Button>
              <DocumentImport only="themes" aria-label="Import themes" />
              {!themesEmpty && (
                <Button ref={themesResetRef} size="sm" onClick={() => confirmReset("themes")}>
                  Reset themes
                </Button>
              )}
            </div>
          )}
        </SettingsRow>
        <SettingsRow
          label="Import a file"
          hint="Replaces settings or keybindings with an exported file, or adds themes. You confirm first."
          textLabel
        >
          {() => <DocumentImport />}
        </SettingsRow>
      </SettingsSection>

      <ConfirmDialog
        open={confirming}
        onOpenChange={(open) => {
          if (!open && !resetting) setConfirming(false);
        }}
        // No trigger element. Reset is gone after a reset, so fall back to Export.
        finalFocus={() =>
          target === "themes"
            ? (themesResetRef.current ?? themesExportRef.current)
            : (resetRef.current ?? exportRef.current)
        }
        title={target === "themes" ? "Reset all themes?" : "Reset all settings?"}
        description={target === "themes" ? themesDescription : settingsDescription}
        confirmLabel={
          resetting ? "Resetting…" : target === "themes" ? "Reset themes" : "Reset settings"
        }
        busy={resetting}
        // Stay open while it saves.
        closeOnConfirm={false}
        onConfirm={() => void reset()}
      />
    </>
  );
}
