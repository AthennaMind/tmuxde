import { useEffect, useId, useState, type ReactNode } from "react";
import { KeyRound, Ticket } from "lucide-react";
import {
  Button,
  Callout,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  TextInput,
  toast,
} from "@/shared/ui/kit";
import { wipe } from "./bytes";
import { Alert, SealError } from "./frame";
import { type PendingPairing, pairMachine, useMachineTrust } from "./machineTrust";
import { parsePairCode } from "./pairCode";
import {
  DEVICE_NAME_INVALID,
  defaultDeviceName,
  deviceNameOk,
  nodeNameDiffers,
  shownMachineName,
} from "./pairing";
import { closePairDialog, usePairDialogStore, type PairTarget } from "./pairDialogStore";
import { InviteJoinDialog } from "./InviteJoinDialog";
import { openInviteDialog } from "./inviteDialogStore";

const NAME_MAX = 64;
const CODE_PLACEHOLDER = "XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX";
const MALFORMED = "This is not a pair code. A code has 30 letters and digits, in groups of five.";
const GENERIC = "Pairing failed. Run tmuxde pair for a new code and try again.";

/**
 * Pairs this browser with one machine. Mounted once in the workspace layout
 * and opened through `openPairDialog`. There is no way past a failed code.
 * The fingerprint compare closes only through its two buttons, so the key
 * is pinned only when the user says it matches.
 */
export function PairMachineDialog() {
  const target = usePairDialogStore((s) => s.target);
  const [busy, setBusy] = useState(false);
  const [comparing, setComparing] = useState(false);
  return (
    <>
      <Dialog
        open={target !== null}
        onOpenChange={(open) => {
          if (!open && !busy && !comparing) closePairDialog();
        }}
        size="md"
        busy={busy}
        closeButton={!comparing}
      >
        {target && (
          <PairContent
            key={target.machineId}
            target={target}
            onBusyChange={setBusy}
            onCompareChange={setComparing}
          />
        )}
      </Dialog>
      <InviteJoinDialog />
    </>
  );
}

/** Leaves the code form for the invite dialog. */
function switchToInvite() {
  closePairDialog();
  openInviteDialog();
}

interface Failure {
  message: string;
  /** The code is at fault, so the message goes under the code field. */
  code: boolean;
}

/** Plain words for a failed pairing. Alerts are hints only, never proof. */
function describeFailure(error: unknown, name: string): Failure {
  if (!(error instanceof SealError)) return { code: false, message: GENERIC };
  switch (error.reason) {
    case "bad-code":
      return {
        code: true,
        message:
          error.alert === Alert.badCode
            ? "The machine refused this code. It is wrong, expired or already used. Run tmuxde pair for a new one."
            : MALFORMED,
      };
    case "busy":
      return { code: false, message: "Too many attempts. Wait a few minutes, then try again." };
    case "connection":
      return {
        code: false,
        message: `Could not reach ${name}. Check that it is online, then try again.`,
      };
    case "timeout":
      return { code: false, message: `${name} did not answer in time. Try again.` };
    case "auth":
      return { code: false, message: "Your sign-in is no longer valid. Sign in again, then pair." };
    case "pin-conflict":
      return {
        code: false,
        message:
          "This browser already pins the same key for another machine. One key cannot belong to two machines.",
      };
    case "unsupported":
      return {
        code: false,
        message: "This browser cannot pair here. HTTPS or localhost required.",
      };
    case "version":
      return {
        code: false,
        message: `${name} runs another TmuxDE version. Update it, then try again.`,
      };
    case "device-key":
      return {
        code: false,
        message:
          "This browser cannot read its own device key. Close this dialog and reset the device key first.",
      };
    default:
      return { code: false, message: GENERIC };
  }
}

/** A command to type, set in the code face. */
function Command({ children }: { children: ReactNode }) {
  return (
    <code className="rounded bg-surface-sunken px-1 font-mono text-ui-sm break-all text-text">
      {children}
    </code>
  );
}

function PairContent({
  target,
  onBusyChange,
  onCompareChange,
}: {
  target: PairTarget;
  onBusyChange: (busy: boolean) => void;
  onCompareChange: (comparing: boolean) => void;
}) {
  const codeId = useId();
  const nameId = useId();
  const trust = useMachineTrust(target.machineId);
  const [code, setCode] = useState("");
  const [deviceName, setDeviceName] = useState("");
  const [namePlaceholder] = useState(defaultDeviceName);
  const [busy, setBusy] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingPairing | null>(null);
  const [rejected, setRejected] = useState<PendingPairing | null>(null);

  const working = (value: boolean) => {
    setBusy(value);
    onBusyChange(value);
  };

  // The compare step holds the dialog open until one of its buttons.
  const comparing = pending !== null;
  useEffect(() => {
    if (!comparing) return;
    onCompareChange(true);
    return () => onCompareChange(false);
  }, [comparing, onCompareChange]);

  const pair = async () => {
    if (busy) return;
    // A pasted line from the command keeps its "Code:" label.
    const typed = code.replace(/^\s*code:\s*/i, "").trim();
    setError(null);
    if (!typed) {
      setCodeError("Enter the code that tmuxde pair printed.");
      return;
    }
    const parsed = parsePairCode(typed);
    if (!parsed) {
      setCodeError(MALFORMED);
      return;
    }
    wipe(parsed.secret);
    setCodeError(null);
    if (!deviceNameOk(deviceName)) {
      setNameError(DEVICE_NAME_INVALID);
      return;
    }
    working(true);
    try {
      const result = await pairMachine(target.machineId, typed, deviceName.trim() || undefined);
      setCode("");
      setPending(result);
    } catch (cause) {
      const failure = describeFailure(cause, target.name);
      if (failure.code) setCodeError(failure.message);
      else setError(failure.message);
    } finally {
      working(false);
    }
  };

  // The user says the fingerprints match. Only now is the key pinned and
  // do the machine's sockets connect.
  const accept = async () => {
    if (busy || !pending) return;
    setError(null);
    working(true);
    try {
      await pending.confirm();
      closePairDialog();
      toast.success(`Paired with ${target.name}`);
    } catch (cause) {
      setError(describeFailure(cause, target.name).message);
    } finally {
      working(false);
    }
  };

  // The fingerprint did not match the one the host printed. Nothing was
  // pinned, so nothing connects. The node may list a new device anyway.
  const reject = () => {
    if (busy) return;
    setRejected(pending);
    setPending(null);
  };

  const where = target.local
    ? "On the server's host"
    : target.host
      ? `On ${target.host}`
      : "On that machine";

  if (rejected) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>Not paired with {target.name}</DialogTitle>
          <DialogDescription>
            This browser saved no key for {target.name} and does not connect to it.
          </DialogDescription>
        </DialogHeader>
        <Callout tone="warning">
          The machine may now list a device you do not know. {where}, run{" "}
          <Command>tmuxde devices list</Command> and revoke every device you do not recognize with{" "}
          <Command>tmuxde devices revoke &lt;id&gt;</Command>.
        </Callout>
        <p className="text-ui-sm text-pretty text-text-muted">
          This browser would be device <span className="font-mono">{rejected.deviceId}</span>. Pair
          again only once the fingerprints match.
        </p>
        <DialogFooter>
          <Button variant="primary" onClick={closePairDialog}>
            Close
          </Button>
        </DialogFooter>
      </>
    );
  }

  if (pending) {
    const nodeName = shownMachineName(pending.nodeName);
    return (
      <>
        <DialogHeader>
          <DialogTitle>Compare fingerprints</DialogTitle>
          <DialogDescription>
            This browser connects to {target.name} only after you confirm the fingerprint.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1">
          <p className="font-chrome text-ui-sm text-text-muted">Machine fingerprint</p>
          <p className="font-mono text-ui-lg break-all text-text-strong">{pending.fingerprint}</p>
          <p className="text-ui-sm text-pretty text-text-muted">
            {nodeName ? (
              <>
                This machine calls itself{" "}
                <span className="font-medium break-all text-text">{nodeName}</span>.
              </>
            ) : (
              "This machine sent no name."
            )}
          </p>
        </div>
        {nodeNameDiffers(pending.nodeName, target.name) && (
          <Callout tone="warning">
            The server lists it as {target.name}. If you meant another machine, choose It does not
            match.
          </Callout>
        )}
        <Callout tone="info">
          Check that it matches the Fingerprint line from <Command>tmuxde pair</Command>. If it does
          not, something between this browser and the machine interfered.
        </Callout>
        {error && <Callout tone="danger">{error}</Callout>}
        <DialogFooter align="between">
          <Button variant="danger" disabled={busy} onClick={reject}>
            It does not match
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void accept()}>
            It matches
          </Button>
        </DialogFooter>
      </>
    );
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void pair();
      }}
    >
      <DialogHeader>
        <DialogTitle>Pair {target.name}</DialogTitle>
        <DialogDescription>
          {trust === "unknown-device"
            ? `${target.name} no longer knows this browser. It was removed, or the machine lost its device list. Pair again with a new code.`
            : `This browser needs a code from ${target.name} once. After that it connects on its own.`}
        </DialogDescription>
      </DialogHeader>
      <ol className="list-decimal space-y-2 ps-5 text-ui-md text-text">
        <li>
          {where}, run <Command>tmuxde pair</Command> as the user that runs TmuxDE.
          <span className="mt-1 block text-text-muted">
            In Docker: <Command>docker exec &lt;container&gt; tmuxde pair</Command>
          </span>
        </li>
        <li>Enter the code it prints. A code works once, for 10 minutes.</li>
      </ol>
      <TextInput
        id={codeId}
        label="Pair code"
        value={code}
        onChange={(event) => {
          setCode(event.target.value);
          setCodeError(null);
        }}
        placeholder={CODE_PLACEHOLDER}
        autoComplete="off"
        autoCapitalize="characters"
        autoCorrect="off"
        spellCheck={false}
        disabled={busy}
        error={codeError}
      />
      <TextInput
        id={nameId}
        label="Device name"
        hint="Optional. The machine lists this browser under it."
        value={deviceName}
        onChange={(event) => {
          setDeviceName(event.target.value);
          setNameError(null);
        }}
        placeholder={namePlaceholder}
        maxLength={NAME_MAX}
        autoComplete="off"
        disabled={busy}
        error={nameError}
      />
      {error && <Callout tone="danger">{error}</Callout>}
      <p className="text-ui-sm text-pretty text-text-muted">
        Another browser of yours is paired already? It can add this one to all its machines with one
        invite code.
      </p>
      <DialogFooter align="between">
        <Button
          type="button"
          variant="ghost"
          icon={Ticket}
          disabled={busy}
          onClick={switchToInvite}
        >
          Use an invite code
        </Button>
        <div className="flex gap-2">
          <Button type="button" disabled={busy} onClick={closePairDialog}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" icon={KeyRound} loading={busy}>
            {busy ? "Pairing…" : "Pair"}
          </Button>
        </div>
      </DialogFooter>
    </form>
  );
}
