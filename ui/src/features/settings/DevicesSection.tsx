import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Copy,
  KeyRound,
  Pencil,
  RefreshCw,
  Trash2,
  UserPlus,
} from "lucide-react";
import { Badge, Button, Callout, ConfirmDialog, Spinner, TextInput, toast } from "@/shared/ui/kit";
import { copyText } from "@/shared/clipboard";
import type { DeviceInfo } from "@/protocol/devices";
import { DEVICE_NAME_MAX } from "@/protocol/devices";
import { useMachineStore } from "@/features/connection/machineStore";
import { AddDeviceDialog } from "@/features/e2ee/AddDeviceDialog";
import {
  DeviceLink,
  createPairingCode,
  listDevices,
  renameDevice,
  revokeDevice,
} from "@/features/e2ee/deviceLink";
import { describeDeviceError, pairedMachines } from "@/features/e2ee/devices";
import type { FanOutTarget } from "@/features/e2ee/invite";
import { defaultKeystore } from "@/features/e2ee/keystore";
import { useTrustStore } from "@/features/e2ee/machineTrust";
import { MemoryKeystoreNote } from "@/features/e2ee/MemoryKeystoreNote";
import { SettingsSection, settingsHint, settingsName } from "./SettingsRows";

/**
 * The browsers paired with each machine this browser is paired with.
 * A machine opens its own sealed socket only while its list is shown.
 */
export function DevicesSection() {
  const machines = useMachineStore((s) => s.machines);
  const pinRevision = useTrustStore((s) => s.pinRevision);
  const [targets, setTargets] = useState<FanOutTarget[] | null>(null);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    let live = true;
    pairedMachines(defaultKeystore(), machines).then(
      (found) => {
        if (live) setTargets(found);
      },
      () => {
        if (live) setTargets([]);
      },
    );
    return () => {
      live = false;
    };
  }, [machines, pinRevision]);

  return (
    <SettingsSection
      title="Devices"
      description="Browsers that may open each machine. Revoke one you no longer use. Add device makes one code that pairs a new browser with every machine below."
      action={
        <Button
          size="sm"
          icon={UserPlus}
          disabled={!targets?.some((target) => target.online)}
          onClick={() => setAdding(true)}
        >
          Add device
        </Button>
      }
    >
      <MemoryKeystoreNote className="m-3" />
      {targets === null ? (
        <div className="px-4 py-3">
          <Spinner label="Reading paired machines" />
        </div>
      ) : targets.length === 0 ? (
        <p className={`px-4 py-3 ${settingsHint}`}>
          This browser is not paired with any machine yet.
        </p>
      ) : (
        targets.map((target) => <MachineRow key={target.id} target={target} />)
      )}
      <AddDeviceDialog open={adding} onClose={() => setAdding(false)} />
    </SettingsSection>
  );
}

function MachineRow({ target }: { target: FanOutTarget }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <div className="space-y-3 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-40 space-y-0.5">
          <span className={settingsName}>{target.name}</span>
          <p className={settingsHint}>{target.online ? "Online" : "Offline"}</p>
        </div>
        <Button
          size="sm"
          icon={open ? ChevronDown : ChevronRight}
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          disabled={!open && !target.online}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? "Hide devices" : "Show devices"}
        </Button>
      </div>
      {open && (
        <div id={panelId}>
          <MachineDevices target={target} />
        </div>
      )}
    </div>
  );
}

interface PairCodeView {
  code: string;
  expires: string;
}

function MachineDevices({ target }: { target: FanOutTarget }) {
  const linkRef = useRef<DeviceLink | null>(null);
  const [devices, setDevices] = useState<DeviceInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [revoking, setRevoking] = useState<DeviceInfo | null>(null);
  const [code, setCode] = useState<PairCodeView | null>(null);

  /** The link of this panel, made on first use and closed on unmount. */
  const getLink = useCallback(() => (linkRef.current ??= new DeviceLink(target.id)), [target.id]);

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
        if (live) setError(describeDeviceError(cause, target.name));
      },
    );
    return () => {
      live = false;
    };
  }, [getLink, target.name]);

  /** Runs one request. Only one runs at a time. */
  const act = async <T,>(work: (current: DeviceLink) => Promise<T>): Promise<T | undefined> => {
    if (busy) return undefined;
    setBusy(true);
    setError(null);
    try {
      return await work(getLink());
    } catch (cause) {
      setError(describeDeviceError(cause, target.name));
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
        ? `${target.name} no longer knows this browser. Pair again to open it here.`
        : `${device.name} can no longer open ${target.name}.`,
    );
  };

  const makeCode = async () => {
    const made = await act(createPairingCode);
    if (made) setCode(made);
  };

  const copy = async () => {
    if (!code) return;
    if (await copyText(code.code)) toast.success("Pairing code copied");
    else toast.error("Could not copy the code. Select it and copy it by hand.");
  };

  return (
    <div className="space-y-3">
      {devices === null && !error && <Spinner label={`Reading devices of ${target.name}`} />}
      {devices && (
        <ul className="divide-y divide-line-subtle rounded-control border border-line">
          {devices.length === 0 && (
            <li className={`px-3 py-2 ${settingsHint}`}>{target.name} has no paired device.</li>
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
      {code && (
        <Callout tone="info">
          <span className="block">Pairing code for {target.name}, works once:</span>
          <span className="block font-mono text-ui-lg break-all text-text-strong select-all">
            {code.code}
          </span>
          <span className="block">
            Valid until {formatTime(code.expires)}. Enter it on the new browser under Pair this
            machine.
          </span>
        </Callout>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" icon={KeyRound} disabled={busy} onClick={() => void makeCode()}>
          Create pairing code
        </Button>
        {code && (
          <Button size="sm" icon={Copy} onClick={() => void copy()}>
            Copy code
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          icon={RefreshCw}
          disabled={busy}
          onClick={() => void refresh()}
        >
          Refresh
        </Button>
      </div>
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setRevoking(null);
        }}
        title={
          revoking?.current
            ? `Revoke this browser on ${target.name}?`
            : `Revoke ${revoking?.name ?? "this device"}?`
        }
        description={
          revoking?.current
            ? `This browser can no longer open ${target.name} until it pairs again. Its open sessions there close now.`
            : `${revoking?.name ?? "The device"} can no longer open ${target.name}. Its open sessions there close now.`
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

/** A node timestamp in local time, or as sent when it does not parse. */
function formatTime(value: string): string {
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) return value;
  return time.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}
