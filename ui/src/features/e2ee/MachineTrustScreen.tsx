import { useEffect, useId, useState, type ReactNode } from "react";
import { KeyRound, Lock, RefreshCw, ShieldAlert } from "lucide-react";
import { Button, ConfirmDialog, toast } from "@/shared/ui/kit";
import { fromHex } from "./bytes";
import { describeDeviceError } from "./devices";
import { defaultKeystore } from "./keystore";
import { forgetMachinePin, resetDeviceKey, useMachineTrust } from "./machineTrust";
import { MemoryKeystoreNote } from "./MemoryKeystoreNote";
import { SERVER_MACHINE } from "./nodeKeySync";
import { openPairDialog } from "./pairDialogStore";
import { syncWithServer, useServerTrustStore } from "./serverTrust";
import { type TrustTarget, useTrustView } from "./trustView";
import { UnsupportedScreen } from "./UnsupportedScreen";
import { formatFingerprint } from "./xwing";

interface MachineTrustScreenProps {
  /** The active machine. */
  target: TrustTarget;
  /** Opens the machine's sockets again with the same pin. */
  onRetry: () => void;
  /** A retry is under way. */
  retrying?: boolean;
}

/**
 * Stands in for the workspace while the active machine is stopped for
 * trust: this browser is not paired with the server, the server has not
 * shared it with the machine yet, a key did not check out, or this
 * browser's own device key is damaged. Holds no pairing state itself, so a
 * success outlives this screen.
 */
export function MachineTrustScreen({ target, onRetry, retrying = false }: MachineTrustScreenProps) {
  const view = useTrustView(target.machineId);
  const titleId = useId();

  if (view === "unsupported") {
    return (
      <div className="flex min-w-0 flex-1 overflow-y-auto bg-surface-base">
        <UnsupportedScreen />
      </div>
    );
  }

  let body: ReactNode;
  switch (view) {
    case "server-key-changed":
      body = <ServerKeyChanged titleId={titleId} onRetry={onRetry} retrying={retrying} />;
      break;
    case "agent-key-changed":
      body = <AgentKeyChanged target={target} titleId={titleId} onRetry={onRetry} />;
      break;
    case "device-key":
      body = <DeviceKeyDamaged titleId={titleId} onRetry={onRetry} retrying={retrying} />;
      break;
    case "not-shared":
      body = <NotShared target={target} titleId={titleId} onRetry={onRetry} />;
      break;
    default:
      body = <PairServer titleId={titleId} />;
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
 * Asks the server for agent keys again, then reconnects the machine. A
 * failed sync says why and reconnects anyway.
 */
function useServerRetry(onRetry: () => void): { retry: () => void; busy: boolean } {
  const syncing = useServerTrustStore((s) => s.syncing > 0);
  const retry = () => {
    syncWithServer()
      .catch((cause: unknown) => {
        toast.error(describeDeviceError(cause));
      })
      .finally(onRetry);
  };
  return { retry, busy: syncing };
}

/**
 * This browser is not paired with the server, or the server no longer
 * knows it. One pairing opens every machine, so each machine says the same.
 */
function PairServer({ titleId }: { titleId: string }) {
  const serverTrust = useMachineTrust(SERVER_MACHINE);
  return (
    <>
      <Lock aria-hidden className="size-7 text-text-muted" />
      <Title id={titleId}>Pair this browser with the server</Title>
      {serverTrust === "unknown-device" && (
        <Text>The server no longer knows this browser. Pair again with a new code.</Text>
      )}
      <Button variant="primary" icon={KeyRound} onClick={openPairDialog}>
        Pair with the server
      </Button>
    </>
  );
}

/**
 * The server is paired but this agent does not open yet. Right after a
 * pairing the agent is retried on its own for a few seconds, so the screen
 * says so before it counts as final.
 */
function NotShared({
  target,
  titleId,
  onRetry,
}: {
  target: TrustTarget;
  titleId: string;
  onRetry: () => void;
}) {
  const { retry, busy } = useServerRetry(onRetry);
  const waiting = useServerTrustStore((s) => s.retrying[target.machineId] === true);
  return (
    <>
      <Lock aria-hidden className="size-7 text-text-muted" />
      <Title id={titleId}>{target.name} does not know this browser yet</Title>
      <Text>The server has not shared this browser with {target.name} yet.</Text>
      {waiting && (
        <p role="status" className="font-sans text-ui-md text-pretty text-text-muted">
          Retrying for a few seconds.
        </p>
      )}
      <Button icon={RefreshCw} loading={busy || waiting} onClick={retry}>
        Try again
      </Button>
    </>
  );
}

/**
 * The stored device key does not read back. Nothing on a machine is wrong.
 * A reset makes a new key, which the server must pair again.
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
      <Text>Browser storage may have been changed or cleared. No session data was sent.</Text>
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
        description="This browser gets a new device key and must pair with the server again."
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

/** The pin of one machine for display. undefined while reading, null when none. */
function usePinView(machineId: string): PinView | null | undefined {
  const [pin, setPin] = useState<PinView | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    defaultKeystore()
      .pin(machineId)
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
  }, [machineId]);
  return pin;
}

function PinnedFingerprint({ pin, label }: { pin: PinView | null | undefined; label: string }) {
  return (
    <dl className="w-full space-y-1 rounded-control border border-line bg-surface-sunken px-3 py-2.5">
      <dt className="text-ui-sm text-text-muted">{label}</dt>
      <dd className="font-mono text-ui-lg break-all text-text-strong">
        {pin ? pin.fingerprint : pin === null ? "No pinned key found" : "Reading…"}
      </dd>
      {pin && (
        <dd className="text-ui-sm text-text-muted">
          Pinned {new Date(pin.pairedAt).toLocaleDateString()}
        </dd>
      )}
    </dl>
  );
}

/**
 * An agent did not prove the key the server shared for it. The server's
 * list is the only source of agent keys, so there is no pin to forget here.
 * When the server still lists the same key, the key did not change and
 * something on the path interfered.
 */
function AgentKeyChanged({
  target,
  titleId,
  onRetry,
}: {
  target: TrustTarget;
  titleId: string;
  onRetry: () => void;
}) {
  const pin = usePinView(target.machineId);
  const vouched = useServerTrustStore((s) => s.vouched[target.machineId] === true);
  const { retry, busy } = useServerRetry(onRetry);
  // Only a sync after the report may say the key did not change.
  let check = "Check the network and any proxy, then try again.";
  if (vouched) {
    check = "The server still lists the same key, so the network or a proxy interfered.";
  } else if (busy) {
    check = "Checking the key with the server…";
  }
  return (
    <>
      <ShieldAlert aria-hidden className="size-7 text-signal-failed" />
      <Title id={titleId}>Key check failed for {target.name}</Title>
      <Text>
        {target.name} did not prove the key the server shared for it. No session data was sent.
      </Text>
      <Text>{check}</Text>
      <PinnedFingerprint pin={pin} label="Key the server shared" />
      <Button icon={RefreshCw} loading={busy} onClick={retry}>
        Try again
      </Button>
    </>
  );
}

/**
 * The server did not prove the pinned key. The alert that says so is not
 * authenticated, so this names both causes and shows only the old key.
 */
function ServerKeyChanged({
  titleId,
  onRetry,
  retrying,
}: {
  titleId: string;
  onRetry: () => void;
  retrying: boolean;
}) {
  const pin = usePinView(SERVER_MACHINE);
  const [confirming, setConfirming] = useState(false);
  const [forgetting, setForgetting] = useState(false);

  const forget = async () => {
    setForgetting(true);
    try {
      await forgetMachinePin(SERVER_MACHINE);
      setConfirming(false);
      openPairDialog();
    } catch {
      toast.error("Could not forget the pinned key. Reload the page and try again.");
    } finally {
      setForgetting(false);
    }
  };

  return (
    <>
      <ShieldAlert aria-hidden className="size-7 text-signal-failed" />
      <Title id={titleId}>Key changed for the server</Title>
      <Text>
        The server did not prove the key this browser pinned. Its key changed, or something on the
        network interfered. No session data was sent.
      </Text>
      <PinnedFingerprint pin={pin} label="Pinned fingerprint" />
      <div className="w-full space-y-2">
        <h3 className="text-ui-md font-semibold text-text-strong">What to do</h3>
        <ol className="list-decimal space-y-2 ps-5 font-sans text-ui-md text-pretty text-text">
          <li>
            On the server&apos;s host, run <Command>tmuxde pair</Command> and compare its
            Fingerprint line with the one above.
          </li>
          <li>
            Same fingerprint: something interfered. Do not pair again. Check the network and any
            proxy, then try again.
          </li>
          <li>
            Different fingerprint: the server has a new key. Only if you expected that, forget the
            pinned key and pair again.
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
        title="Forget the pinned key for the server?"
        description="Do this only if the host shows a new fingerprint you expected. The next pairing code decides which key this browser trusts."
        confirmLabel={forgetting ? "Forgetting…" : "Forget and pair again"}
        tone="danger"
        busy={forgetting}
        closeOnConfirm={false}
        onConfirm={() => void forget()}
      />
    </>
  );
}
