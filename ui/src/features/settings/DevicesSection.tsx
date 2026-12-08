import { useCallback, useEffect, useRef, useState } from "react";
import { KeyRound, Pencil, RefreshCw, Trash2, UserPlus } from "lucide-react";
import { Badge, Button, Callout, ConfirmDialog, Spinner, TextInput, toast } from "@/shared/ui/kit";
import type { DeviceInfo } from "@/protocol/devices";
import { DEVICE_NAME_MAX } from "@/protocol/devices";
import { AddDeviceDialog } from "@/features/e2ee/AddDeviceDialog";
import { DeviceLink, listDevices, renameDevice, revokeDevice } from "@/features/e2ee/deviceLink";
import { describeDeviceError } from "@/features/e2ee/devices";
import { MemoryKeystoreNote } from "@/features/e2ee/MemoryKeystoreNote";
import { SERVER_MACHINE } from "@/features/e2ee/nodeKeySync";
import { openPairDialog } from "@/features/e2ee/pairDialogStore";
import { useServerNeedsPairing } from "@/features/e2ee/trustView";
import { SettingsSection, settingsHint } from "./SettingsRows";

/**
 * The browsers paired with the server. Every machine the server lists
 * accepts them, so there is one list. It opens its own sealed socket to the
 * server while it is shown.
 */
export function DevicesSection() {
  const needsPairing = useServerNeedsPairing();
  const [adding, setAdding] = useState(false);

  return (
    <SettingsSection
      title="Devices"
      description="Browsers paired with the server. Each one opens every machine the server lists. Revoke one you no longer use."
      action={
        <Button size="sm" icon={UserPlus} disabled={needsPairing} onClick={() => setAdding(true)}>
          Add device
        </Button>
      }
    >
      <MemoryKeystoreNote className="m-3" />
      {needsPairing ? (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
          <p className={settingsHint}>This browser is not paired with the server yet.</p>
          <Button size="sm" variant="primary" icon={KeyRound} onClick={openPairDialog}>
            Pair with the server
          </Button>
        </div>
      ) : (
        <div className="px-4 py-3">
          <ServerDevices />
        </div>
      )}
      <AddDeviceDialog open={adding} onClose={() => setAdding(false)} />
    </SettingsSection>
  );
}

function ServerDevices() {
  const linkRef = useRef<DeviceLink | null>(null);
  const [devices, setDevices] = useState<DeviceInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [revoking, setRevoking] = useState<DeviceInfo | null>(null);

  /** The link of this list, made on first use and closed on unmount. */
  const getLink = useCallback(() => (linkRef.current ??= new DeviceLink(SERVER_MACHINE)), []);

  useEffect(
    () => () => {
      linkRef.current?.close();
      linkRef.current = null;
    },
    [],
  );

  useEffect(() => {
    let live = true;
    listDevices(getLink()).then(
      (list) => {
        if (live) setDevices(list);
      },
      (cause: unknown) => {
        if (live) setError(describeDeviceError(cause));
      },
    );
    return () => {
      live = false;
    };
  }, [getLink]);

  /** Runs one request. Only one runs at a time. */
  const act = async <T,>(work: (current: DeviceLink) => Promise<T>): Promise<T | undefined> => {
    if (busy) return undefined;
    setBusy(true);
    setError(null);
    try {
      return await work(getLink());
    } catch (cause) {
      setError(describeDeviceError(cause));
      return undefined;
    } finally {
      setBusy(false);
    }
  };

  const refresh = async () => {
    const list = await act(listDevices);
    if (list) setDevices(list);
  };

  const saveName = async () => {
    if (!editing) return;
    const list = await act((current) => renameDevice(current, editing.id, editing.name));
    if (list) {
      setDevices(list);
      setEditing(null);
    }
  };

  const revoke = async () => {
    const device = revoking;
    if (!device) return;
    const list = await act((current) => revokeDevice(current, device.id));
    setRevoking(null);
    if (!list) return;
    setDevices(list);
    toast.success(
      device.current
        ? "The server no longer knows this browser. Pair again to open your machines here."
        : `${device.name} can no longer open your machines.`,
    );
  };

  return (
    <div className="space-y-3">
      {devices === null && !error && <Spinner label="Reading devices of the server" />}
      {devices && (
        <ul className="divide-y divide-line-subtle rounded-control border border-line">
          {devices.length === 0 && (
            <li className={`px-3 py-2 ${settingsHint}`}>The server has no paired device.</li>
          )}
          {devices.map((device) => (
            <li key={device.id} className="space-y-2 px-3 py-2">
              {editing?.id === device.id ? (
                <form
                  className="flex flex-wrap items-end gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void saveName();
                  }}
                >
                  <TextInput
                    label="Device name"
                    size="sm"
                    className="min-w-0 flex-1 basis-48"
                    value={editing.name}
                    maxLength={DEVICE_NAME_MAX}
                    autoComplete="off"
                    disabled={busy}
                    onChange={(event) => setEditing({ id: device.id, name: event.target.value })}
                  />
                  <Button type="submit" size="sm" variant="primary" loading={busy}>
                    Save
                  </Button>
                  <Button type="button" size="sm" disabled={busy} onClick={() => setEditing(null)}>
                    Cancel
                  </Button>
                </form>
              ) : (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <div className="min-w-0 flex-1 basis-48">
                    <p className="flex flex-wrap items-center gap-2 font-chrome text-ui-md text-text">
                      <span className="truncate">{device.name}</span>
                      {device.current && <Badge size="sm">This browser</Badge>}
                    </p>
                    <p className="text-ui-sm text-pretty text-text-muted">
                      Added {formatTime(device.added)}
                      {device.addedBy ? `, ${device.addedBy}` : ""}
                    </p>
                    <p className="font-mono text-ui-xs break-all text-text-muted">{device.id}</p>
                  </div>
                  <div className="flex gap-1">
                    <Button
                      size="xs"
                      variant="ghost"
                      icon={Pencil}
                      disabled={busy}
                      onClick={() => setEditing({ id: device.id, name: device.name })}
                    >
                      Rename
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      icon={Trash2}
                      disabled={busy}
                      onClick={() => setRevoking(device)}
                    >
                      Revoke
                    </Button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {error && <Callout tone="danger">{error}</Callout>}
      <Button
        size="sm"
        variant="ghost"
        icon={RefreshCw}
        disabled={busy}
        onClick={() => void refresh()}
      >
        Refresh
      </Button>
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setRevoking(null);
        }}
        title={
          revoking?.current ? "Revoke this browser?" : `Revoke ${revoking?.name ?? "this device"}?`
        }
        description={
          revoking?.current
            ? "This browser can no longer open any machine until it pairs with the server again. Its open sessions close now."
            : `${revoking?.name ?? "The device"} can no longer open any machine. Its open sessions close now.`
        }
        confirmLabel={busy ? "Revoking…" : "Revoke"}
        tone="danger"
        busy={busy}
        closeOnConfirm={false}
        onConfirm={() => void revoke()}
      />
    </div>
  );
}

/** A server timestamp in local time, or as sent when it does not parse. */
function formatTime(value: string): string {
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) return value;
  return time.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}
