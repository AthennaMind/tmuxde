import { useEffect, useId, useState, type ReactNode } from "react";
import { KeyRound } from "lucide-react";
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
import { useMachineStore } from "@/features/connection/machineStore";
import { wipe } from "./bytes";
import { Alert, SealError } from "./frame";
import { type PendingPairing, pairMachine, useMachineTrust } from "./machineTrust";
import { SERVER_MACHINE } from "./nodeKeySync";
import { parsePairCode } from "./pairCode";
import {
  DEVICE_NAME_INVALID,
  defaultDeviceName,
  deviceNameOk,
  nodeNameDiffers,
  shownMachineName,
} from "./pairing";
import { closePairDialog, usePairDialogStore } from "./pairDialogStore";

const NAME_MAX = 64;
const CODE_PLACEHOLDER = "XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX";
const MALFORMED = "Not a pair code. A code has 30 letters and digits.";
const GENERIC = "Pairing failed. Get a new code and try again.";

/**
 * Pairs this browser with the server. The server then shares it with every
 * machine it lists. Mounted once in the workspace layout and opened through
 * `openPairDialog`. There is no way past a failed code. The fingerprint
 * compare closes only through its two buttons, so the key is pinned only
 * when the user says it matches.
 */
export function PairMachineDialog() {
  const open = usePairDialogStore((s) => s.open);
  const [busy, setBusy] = useState(false);
  const [comparing, setComparing] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy && !comparing) closePairDialog();
      }}
      size="md"
      busy={busy}
      closeButton={!comparing}
    >
      {open && <PairContent onBusyChange={setBusy} onCompareChange={setComparing} />}
    </Dialog>
  );
}

interface Failure {
  message: string;
  /** The code is at fault, so the message goes under the code field. */
  code: boolean;
}

/** Plain words for a failed pairing. Alerts are hints only, never proof. */
function describeFailure(error: unknown): Failure {
  if (!(error instanceof SealError)) return { code: false, message: GENERIC };
  switch (error.reason) {
    case "bad-code":
      return {
        code: true,
        message:
          error.alert === Alert.badCode
            ? "The server refused this code. It is wrong, expired or already used."
            : MALFORMED,
      };
    case "busy":
      return { code: false, message: "Too many attempts. Wait a few minutes, then try again." };
    case "connection":
      return {
        code: false,
        message: "Could not reach the server. Try again.",
      };
    case "timeout":
      return { code: false, message: "The server did not answer in time. Try again." };
    case "auth":
      return { code: false, message: "Your sign-in is no longer valid. Sign in again, then pair." };
    case "pin-conflict":
      return {
        code: false,
        message: "This browser already pins this key for another machine.",
      };
    case "unsupported":
      return {
        code: false,
        message: "This browser cannot pair here. HTTPS or localhost required.",
      };
    case "version":
      return {
        code: false,
        message: "The server runs another TmuxDE version. Reload the page, then try again.",
      };
    case "device-key":
      return {
        code: false,
        message: "This browser cannot read its device key. Close this dialog and reset it.",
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
  onBusyChange,
  onCompareChange,
}: {
  onBusyChange: (busy: boolean) => void;
  onCompareChange: (comparing: boolean) => void;
}) {
  const codeId = useId();
  const nameId = useId();
  const trust = useMachineTrust(SERVER_MACHINE);
  // The hub's label for its own node, when it lists one.
  const serverLabel = useMachineStore(
    (s) => s.machines.find((machine) => machine.id === SERVER_MACHINE)?.name,
  );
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
      setCodeError("Enter a pair code.");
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
      const result = await pairMachine(SERVER_MACHINE, typed, deviceName.trim() || undefined);
      setCode("");
      setPending(result);
    } catch (cause) {
      const failure = describeFailure(cause);
      if (failure.code) setCodeError(failure.message);
      else setError(failure.message);
    } finally {
      working(false);
    }
  };

  // The user says the fingerprints match. Only now is the key pinned and
  // do the server's sockets connect. The server then shares its machines.
  const accept = async () => {
    if (busy || !pending) return;
    setError(null);
    working(true);
    try {
      await pending.confirm();
      closePairDialog();
      toast.success("Paired with the server");
    } catch (cause) {
      setError(describeFailure(cause).message);
    } finally {
      working(false);
    }
  };

  // The fingerprint did not match the one the host printed. Nothing was
  // pinned, so nothing connects. The server may list a new device anyway.
  const reject = () => {
    if (busy) return;
    setRejected(pending);
    setPending(null);
  };

  if (rejected) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>Not paired with the server</DialogTitle>
          <DialogDescription>This browser saved no key and does not connect.</DialogDescription>
        </DialogHeader>
        <Callout tone="warning">
          The server may now list a device you do not know. On the server&apos;s host, run{" "}
          <Command>tmuxde devices list</Command> and revoke unknown devices with{" "}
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
        </DialogHeader>
        <div className="space-y-1">
          <p className="font-chrome text-ui-sm text-text-muted">Server fingerprint</p>
          <p className="font-mono text-ui-lg break-all text-text-strong">{pending.fingerprint}</p>
          {nodeName && (
            <p className="text-ui-sm text-pretty text-text-muted">
              The server calls itself{" "}
              <span className="font-medium break-all text-text">{nodeName}</span>.
            </p>
          )}
        </div>
        {serverLabel && nodeNameDiffers(pending.nodeName, serverLabel) && (
          <Callout tone="warning">
            The machine list names the server {serverLabel}. If you meant another server, choose It
            does not match.
          </Callout>
        )}
        <Callout tone="info">
          Check that it matches the fingerprint from <Command>tmuxde pair</Command> or Add device. A
          mismatch means something interfered.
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
        <DialogTitle>Pair with the server</DialogTitle>
        {trust === "unknown-device" && (
          <DialogDescription>
            The server no longer knows this browser. Pair again with a new code.
          </DialogDescription>
        )}
      </DialogHeader>
      <p className="text-ui-md text-pretty text-text">
        On the server&apos;s host, run <Command>tmuxde pair</Command> as the user that runs TmuxDE.
        <span className="mt-1 block text-text-muted">
          In Docker: <Command>docker exec &lt;container&gt; tmuxde pair</Command>
        </span>
      </p>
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
        hint="Works once, for 10 minutes."
        error={codeError}
      />
      <TextInput
        id={nameId}
        label="Device name"
        hint="Optional"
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
        A paired browser also makes codes under Settings, Devices, Add device.
      </p>
      <DialogFooter>
        <Button type="button" disabled={busy} onClick={closePairDialog}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" icon={KeyRound} loading={busy}>
          {busy ? "Pairing…" : "Pair"}
        </Button>
      </DialogFooter>
    </form>
  );
}
