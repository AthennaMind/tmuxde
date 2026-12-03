import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { SettingsRow, SettingsSection, SwitchRow } from "@/features/settings/settings-rows";
import {
  changeServerInShell,
  checkForUpdatesInShell,
  type DesktopState,
  desktopVersion,
  hasOverlayTitleBar,
  onDesktopState,
  requestDesktopState,
  setAutoUpdateInShell,
  setNativeTitleBar,
} from "@/shared/desktop";

/**
 * Settings of the TmuxDE desktop app, shown only inside it. The app keeps
 * them in its own settings file; the app, View and Server menus reach the
 * same ones. Update rows wait for the app to report its state, so older app
 * versions without updates never show them.
 */
export function DesktopAppSection() {
  const [native, setNative] = useState(() => !hasOverlayTitleBar());
  const [state, setState] = useState<DesktopState | null>(null);
  const mac = typeof navigator !== "undefined" && navigator.userAgent.includes("Macintosh");
  const version = state?.version ?? desktopVersion();

  useEffect(() => {
    const stop = onDesktopState(setState);
    requestDesktopState();
    return stop;
  }, []);

  return (
    <SettingsSection title="Desktop app">
      {mac && (
        <SwitchRow
          label="Native title bar"
          hint="Shows the macOS title bar above TmuxDE. Off puts tabs next to the window buttons. The window reopens to apply, and sessions keep running."
          checked={native}
          onChange={(checked) => {
            setNative(checked);
            setNativeTitleBar(checked);
          }}
        />
      )}
      <SettingsRow label="Server" hint={window.location.origin} textLabel>
        {() => (
          <Button variant="outline" size="sm" onClick={() => changeServerInShell()}>
            Change server
          </Button>
        )}
      </SettingsRow>
      {state?.updates && (
        <>
          <SwitchRow
            label="Check for updates automatically"
            hint="Asks GitHub for a new version once a day. Off by default, so the app makes no requests outside your server by itself."
            checked={state.autoUpdate}
            onChange={(checked) => {
              setState({ ...state, autoUpdate: checked });
              setAutoUpdateInShell(checked);
            }}
          />
          <SettingsRow
            label="Updates"
            hint="Looks for a newer release and installs it after you confirm."
            textLabel
          >
            {() => (
              <Button variant="outline" size="sm" onClick={() => checkForUpdatesInShell()}>
                Check now
              </Button>
            )}
          </SettingsRow>
        </>
      )}
      {version && <SettingsRow label="App version" hint={version} />}
    </SettingsSection>
  );
}
