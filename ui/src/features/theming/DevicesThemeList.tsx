import { useState, useSyncExternalStore } from "react";
import { Trash2 } from "lucide-react";
import type { DeviceAppearance } from "@/protocol";
import { Button, ConfirmDialog, TextInput, cx, toast } from "@/shared/ui/kit";
import {
  SettingsRow,
  SettingsSection,
  settingsHint,
  settingsName,
  type RowIds,
} from "@/features/settings/SettingsRows";
import { useUserDocumentsStore } from "@/features/settings/userDocumentsStore";
import { useThemeMode } from "@/theme/useTheme";
import type { ThemeLibrary } from "./compileTheme";
import { getDeviceIdentity, renameDevice, subscribeDeviceIdentity } from "./deviceIdentity";
import { adoptDeviceChoice, makeDefaultForNewDevices, removeDeviceEntry } from "./themeDevices";
import { themesFailureToast } from "./themeEditing";
import {
  compiledTheme,
  deviceChoiceSummary,
  deviceSchemes,
  otherDevices,
  sameDeviceChoice,
  updatedLabel,
} from "./themeChoices";
import { useThemingStore } from "./themingStore";

/**
 * Mode and themes per device. A browser with its own choice or name
 * publishes it to `themes.json`. This lists the others, so one press
 * reuses a choice here or removes a device that is gone, and makes this
 * device's choice the default for devices that have none.
 */
export function DevicesThemeList({ library }: { library: ThemeLibrary }) {
  const identity = useSyncExternalStore(
    subscribeDeviceIdentity,
    getDeviceIdentity,
    getDeviceIdentity,
  );
  const devices = useThemingStore((s) => s.devices);
  const others = otherDevices(devices, identity.id);
  // The device the confirm asks about. It stays while the dialog closes,
  // so the title does not change during the exit.
  const [target, setTarget] = useState<{ id: string; name: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const remove = async () => {
    if (!target || busy) return;
    setBusy(true);
    const outcome = await removeDeviceEntry(target.id);
    setBusy(false);
    setConfirming(false);
    if (outcome === "saved" || outcome === "unchanged") {
      toast.success(`Removed ${target.name}`);
      return;
    }
    const { lastError } = useUserDocumentsStore.getState().documents.themes;
    const { title, id } = themesFailureToast(outcome, lastError);
    toast.error(title, { id });
  };

  return (
    <>
      <SettingsSection
        title="Devices"
        description="Each device keeps its own mode and themes. Use another device's choice here, or make this one the default."
      >
        <SettingsRow label="This device" hint="Other devices list your choice under this name.">
          {(ids) => <DeviceNameInput key={identity.name} ids={ids} name={identity.name} />}
        </SettingsRow>
        {others.map(([id, entry]) => (
          <OtherDeviceRow
            key={id}
            id={id}
            entry={entry}
            library={library}
            onRemove={() => {
              setTarget({ id, name: entry.name });
              setConfirming(true);
            }}
          />
        ))}
        {others.length === 0 && (
          <p className={cx("px-4 py-3", settingsHint)}>
            Other devices show here once they pick their own theme or name.
          </p>
        )}
        <SettingsRow
          label="Default for new devices"
          hint="Devices that never chose use this device's mode, themes and terminal colors."
          textLabel
        >
          {() => (
            <Button
              size="sm"
              onClick={() => {
                makeDefaultForNewDevices();
                toast.success("New devices start with this device's theme");
              }}
            >
              Make default for new devices
            </Button>
          )}
        </SettingsRow>
      </SettingsSection>
      <ConfirmDialog
        open={confirming}
        onOpenChange={(open) => !open && !busy && setConfirming(false)}
        title={`Remove ${target?.name ?? "device"}?`}
        description="It goes from this list on every device. It comes back if that device opens TmuxDE again with its own theme or name."
        confirmLabel={busy ? "Removing…" : "Remove device"}
        tone="danger"
        busy={busy}
        closeOnConfirm={false}
        onConfirm={() => void remove()}
      />
    </>
  );
}

/**
 * Renames on blur or Enter. The draft exists only while the user edits.
 * Keyed by the stored name, so a rename elsewhere shows at once.
 */
function DeviceNameInput({ ids, name }: { ids: RowIds; name: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft !== null && draft.trim() !== name) renameDevice(draft);
    setDraft(null);
  };
  return (
    <TextInput
      id={ids.controlId}
      aria-describedby={ids.hintId}
      size="sm"
      className="w-56 max-w-full"
      maxLength={64}
      autoComplete="off"
      value={draft ?? name}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
        if (event.key === "Escape" && draft !== null) {
          event.preventDefault();
          setDraft(null);
        }
      }}
    />
  );
}

function OtherDeviceRow({
  id,
  entry,
  library,
  onRemove,
}: {
  id: string;
  entry: DeviceAppearance;
  library: ThemeLibrary;
  onRemove: () => void;
}) {
  const { theme: mode } = useThemeMode();
  const selection = useThemingStore((s) => s.selection);
  const current = sameDeviceChoice(entry, {
    mode,
    darkTheme: selection.darkTheme,
    lightTheme: selection.lightTheme,
    terminalTheme: selection.terminalTheme,
  });
  const summary = deviceChoiceSummary(entry, library);

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 px-4 py-3">
      <div className="flex min-w-0 flex-1 basis-56 items-start gap-3">
        <DeviceSwatches entry={entry} library={library} />
        <div className="min-w-0 space-y-0.5">
          <span className={settingsName}>{entry.name}</span>
          <p className={settingsHint}>
            {summary}. {updatedLabel(entry.updatedAt)}.
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {current ? (
          <p className={settingsHint}>Same as this device</p>
        ) : (
          <Button
            size="sm"
            aria-label={`Use on this device, the theme of ${entry.name}`}
            onClick={() => {
              if (adoptDeviceChoice(id)) toast.success(`Using the theme of ${entry.name}`);
            }}
          >
            Use on this device
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          icon={Trash2}
          aria-label={`Remove ${entry.name} from this list`}
          onClick={onRemove}
        >
          Remove
        </Button>
      </div>
    </div>
  );
}

/** Base and brand color of each theme the device shows, as small squares. */
function DeviceSwatches({ entry, library }: { entry: DeviceAppearance; library: ThemeLibrary }) {
  return (
    <span aria-hidden className="mt-0.5 flex shrink-0 gap-1">
      {deviceSchemes(entry.mode).map((scheme) => {
        const id = scheme === "dark" ? entry.darkTheme : entry.lightTheme;
        const hex = compiledTheme(library, id, scheme).hex;
        return (
          <span
            key={scheme}
            className="flex size-4 items-end justify-end overflow-hidden rounded-sm border border-line"
            style={{ backgroundColor: hex["surface.base"] }}
          >
            <span className="size-2 rounded-tl-sm" style={{ backgroundColor: hex.brand }} />
          </span>
        );
      })}
    </span>
  );
}
