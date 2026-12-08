import { useEffect, useId, useState, type ReactNode } from "react";
import { KeyRound, Lock, RefreshCw, ShieldAlert, Ticket } from "lucide-react";
import { Button, ConfirmDialog, toast } from "@/shared/ui/kit";
import { fromHex } from "./bytes";
import { defaultKeystore } from "./keystore";
import { forgetMachinePin, resetDeviceKey, useMachineTrust } from "./machineTrust";
import { openInviteDialog } from "./inviteDialogStore";
import { MemoryKeystoreNote } from "./MemoryKeystoreNote";
import { openPairDialog, type PairTarget } from "./pairDialogStore";
import { UnsupportedScreen } from "./UnsupportedScreen";
import { formatFingerprint } from "./xwing";

interface MachineTrustScreenProps {
  /** The active machine. */
  target: PairTarget;
  /** Opens the machine's sockets again with the same pin. */
  onRetry: () => void;
  /** A retry is under way. */
  retrying?: boolean;
}

/**
 * Stands in for the workspace while the active machine is stopped for
 * trust: not paired, this browser unknown there, its key changed, or this
 * browser's own device key damaged. Holds
 * no pairing state itself, so a success outlives this screen.
 */
export function MachineTrustScreen({ target, onRetry, retrying = false }: MachineTrustScreenProps) {
  const trust = useMachineTrust(target.machineId);
  const titleId = useId();

  if (trust === "unsupported") {
    return (
      <div className="flex min-w-0 flex-1 overflow-y-auto bg-surface-base">
        <UnsupportedScreen />
      </div>
    );
  }

  const pair = () => openPairDialog(target);
  let body: ReactNode;
  if (trust === "key-changed") {
    body = <KeyChanged target={target} titleId={titleId} onRetry={onRetry} retrying={retrying} />;
  } else if (trust === "device-key") {
    body = <DeviceKeyDamaged titleId={titleId} onRetry={onRetry} retrying={retrying} />;
  } else if (trust === "unknown-device") {
    body = (
      <>
        <Lock aria-hidden className="size-7 text-text-muted" />
        <Title id={titleId}>{target.name} does not recognize this browser</Title>
        <Text>
          The machine removed this browser from its devices, or lost its device list. Pair again
          with a new code to open its sessions.
        </Text>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" icon={KeyRound} onClick={pair}>
            Pair this machine
          </Button>
          <Button icon={Ticket} onClick={openInviteDialog}>
            Use an invite code
          </Button>
          <Button icon={RefreshCw} loading={retrying} onClick={onRetry}>
            Try again
          </Button>
        </div>
      </>
    );
  } else {
    body = (
      <>
        <Lock aria-hidden className="size-7 text-text-muted" />
        <Title id={titleId}>{target.name} is not paired</Title>
        <Text>
          Sessions, files and changes open only in paired browsers. Pairing takes a one time code
          from the machine, or an invite code from another browser you paired already.
        </Text>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" icon={KeyRound} onClick={pair}>
            Pair this machine
          </Button>
          <Button icon={Ticket} onClick={openInviteDialog}>
            Use an invite code
          </Button>
        </div>
      </>
    );
  }

  return (
    <section
      aria-labelledby={titleId}
      className="flex min-w-0 flex-1 overflow-y-auto bg-surface-base font-chrome"
    >
      <div className="m-auto flex w-full max-w-lg flex-col items-start gap-4 px-6 py-10">
        {body}
        <MemoryKeystoreNote />
      </div>
    </section>
  );
}

function Title({ id, children }: { id: string; children: ReactNode }) {
  return (
    <h2 id={id} className="text-ui-xl font-semibold text-pretty text-text-strong">
      {children}
    </h2>
  );
}

function Text({ children }: { children: ReactNode }) {
  return <p className="font-sans text-ui-md text-pretty text-text-muted">{children}</p>;
}

function Command({ children }: { children: ReactNode }) {
  return (
    <code className="rounded bg-surface-sunken px-1 font-mono text-ui-sm break-all text-text">
      {children}
    </code>
  );
}

/**
 * The stored device key does not read back. Nothing on a machine is wrong.
 * A reset makes a new key, which every machine must pair again.
 */
function DeviceKeyDamaged({
  titleId,
  onRetry,
  retrying,
}: {
  titleId: string;
  onRetry: () => void;
  retrying: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const [resetting, setResetting] = useState(false);

  const reset = async () => {
    setResetting(true);
    try {
      await resetDeviceKey();
      setConfirming(false);
    } catch {
      toast.error("Could not reset the device key. Reload the page and try again.");
    } finally {
      setResetting(false);
    }
  };

  return (
    <>
      <ShieldAlert aria-hidden className="size-7 text-signal-failed" />
      <Title id={titleId}>This browser's device key is damaged</Title>
      <Text>
        The key this browser uses to prove itself to your machines no longer reads back from browser
        storage. Browser data may have been changed or partly cleared. No session data was sent.
      </Text>
      <Text>
        Resetting makes a new device key. No machine knows it yet, so you pair each machine again
        with a code from <Command>tmuxde pair</Command>.
      </Text>
      <div className="flex flex-wrap gap-2">
        <Button variant="danger" icon={KeyRound} onClick={() => setConfirming(true)}>
          Reset this device key
        </Button>
        <Button icon={RefreshCw} loading={retrying} onClick={onRetry}>
          Try again
        </Button>
      </div>
      <ConfirmDialog
        open={confirming}
        onOpenChange={(open) => {
          if (!open && !resetting) setConfirming(false);
        }}
        title="Reset this device key?"
        description="This browser gets a new device key. Every machine must be paired again before its sessions open here."
        confirmLabel={resetting ? "Resetting…" : "Reset device key"}
        tone="danger"
        busy={resetting}
        closeOnConfirm={false}
        onConfirm={() => void reset()}
      />
    </>
  );
}

interface PinView {
  fingerprint: string;
  pairedAt: number;
}

/**
 * The node did not prove the pinned key. The alert that says so is not
 * authenticated, so this names both causes and shows only the old key.
 */
function KeyChanged({
  target,
  titleId,
  onRetry,
  retrying,
}: {
  target: PairTarget;
  titleId: string;
  onRetry: () => void;
  retrying: boolean;
}) {
  // undefined while reading, null when no pin is stored.
  const [pin, setPin] = useState<PinView | null | undefined>(undefined);
  const [confirming, setConfirming] = useState(false);
  const [forgetting, setForgetting] = useState(false);

  useEffect(() => {
    let live = true;
    defaultKeystore()
      .pin(target.machineId)
      .then(
        (found) => {
          if (!live) return;
          setPin(
            found
              ? {
                  fingerprint: formatFingerprint(fromHex(found.fingerprint)),
                  pairedAt: found.pairedAt,
                }
              : null,
          );
        },
        () => {
          if (live) setPin(null);
        },
      );
    return () => {
      live = false;
    };
  }, [target.machineId]);

  const forget = async () => {
    setForgetting(true);
    try {
      await forgetMachinePin(target.machineId);
      setConfirming(false);
      openPairDialog(target);
    } catch {
      toast.error("Could not forget the pinned key. Reload the page and try again.");
    } finally {
      setForgetting(false);
    }
  };

  const host = target.local ? "the server's host" : target.host || "the machine";

  return (
    <>
      <ShieldAlert aria-hidden className="size-7 text-signal-failed" />
      <Title id={titleId}>Key changed for {target.name}</Title>
      <Text>
        {target.name} did not prove the key this browser pinned. Either its key changed, or
        something between this browser and the machine interfered. No session data was sent.
      </Text>
      <dl className="w-full space-y-1 rounded-control border border-line bg-surface-sunken px-3 py-2.5">
        <dt className="text-ui-sm text-text-muted">Pinned fingerprint</dt>
        <dd className="font-mono text-ui-lg break-all text-text-strong">
          {pin ? pin.fingerprint : pin === null ? "No pinned key found" : "Reading…"}
        </dd>
        {pin && (
          <dd className="text-ui-sm text-text-muted">
            Paired {new Date(pin.pairedAt).toLocaleDateString()}
          </dd>
        )}
      </dl>
      <div className="w-full space-y-2">
        <h3 className="text-ui-md font-semibold text-text-strong">What to do</h3>
        <ol className="list-decimal space-y-2 ps-5 font-sans text-ui-md text-pretty text-text">
          <li>
            Check the host. On {host}, run <Command>tmuxde pair</Command> and compare its
            Fingerprint line with the pinned one above.
          </li>
          <li>
            Same fingerprint: the key did not change, so something interfered with the connection.
            Do not pair again. Check the network and any proxy, then try again.
          </li>
          <li>
            Different fingerprint: the machine has a new key, for example after a reinstall or a new
            config folder. Only if you expected that, forget the pinned key and pair again with the
            code from step 1.
          </li>
        </ol>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="danger" icon={KeyRound} onClick={() => setConfirming(true)}>
          Forget pinned key and pair again
        </Button>
        <Button icon={RefreshCw} loading={retrying} onClick={onRetry}>
          Try again
        </Button>
      </div>
      <ConfirmDialog
        open={confirming}
        onOpenChange={(open) => {
          if (!open && !forgetting) setConfirming(false);
        }}
        title={`Forget the pinned key for ${target.name}?`}
        description="Do this only if the host shows a new fingerprint and you know why. The next pairing code decides which key this browser trusts."
        confirmLabel={forgetting ? "Forgetting…" : "Forget and pair again"}
        tone="danger"
        busy={forgetting}
        closeOnConfirm={false}
        onConfirm={() => void forget()}
      />
    </>
  );
}
