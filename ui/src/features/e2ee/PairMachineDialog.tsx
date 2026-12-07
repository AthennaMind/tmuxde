import { useId, useState, type ReactNode } from "react";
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
import { forgetMachinePin, pairMachine, useMachineTrust } from "./machineTrust";
import { parsePairCode } from "./pairCode";
import { defaultDeviceName } from "./pairing";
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
 */
export function PairMachineDialog() {
  const target = usePairDialogStore((s) => s.target);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <Dialog
        open={target !== null}
        onOpenChange={(open) => {
          if (!open && !busy) closePairDialog();
        }}
        size="md"
        busy={busy}
      >
        {target && <PairContent key={target.machineId} target={target} onBusyChange={setBusy} />}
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
}: {
  target: PairTarget;
  onBusyChange: (busy: boolean) => void;
}) {
  const codeId = useId();
  const nameId = useId();
  const trust = useMachineTrust(target.machineId);
  const [code, setCode] = useState("");
  const [deviceName, setDeviceName] = useState("");
  const [namePlaceholder] = useState(defaultDeviceName);
  const [busy, setBusy] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fingerprint, setFingerprint] = useState<string | null>(null);

  const working = (value: boolean) => {
    setBusy(value);
    onBusyChange(value);
  };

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
    working(true);
    try {
      const result = await pairMachine(target.machineId, typed, deviceName.trim() || undefined);
      setCode("");
      setFingerprint(result.fingerprint);
    } catch (cause) {
      const failure = describeFailure(cause, target.name);
      if (failure.code) setCodeError(failure.message);
      else setError(failure.message);
    } finally {
      working(false);
    }
  };

  // The fingerprint did not match the one the host printed. Drop the new
  // pin, so nothing connects until the user knows why.
  const reject = async () => {
    if (busy) return;
    working(true);
    try {
      await forgetMachinePin(target.machineId);
      closePairDialog();
      toast.warning(
        `Removed the key of ${target.name}. Pair again only once the fingerprints match.`,
      );
    } catch {
      setError("Could not remove the key. Reload the page and try again.");
    } finally {
      working(false);
    }
  };

  if (fingerprint) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>Paired with {target.name}</DialogTitle>
          <DialogDescription>This browser opens sessions on {target.name} now.</DialogDescription>
        </DialogHeader>
        <div className="space-y-1">
          <p className="font-chrome text-ui-sm text-text-muted">Machine fingerprint</p>
          <p className="font-mono text-ui-lg break-all text-text-strong">{fingerprint}</p>
        </div>
        <Callout tone="info">
          Check that it matches the Fingerprint line from <Command>tmuxde pair</Command>. If it does
          not, something between this browser and the machine interfered.
        </Callout>
        {error && <Callout tone="danger">{error}</Callout>}
        <DialogFooter align="between">
          <Button variant="danger" disabled={busy} onClick={() => void reject()}>
            It does not match
          </Button>
          <Button variant="primary" disabled={busy} onClick={closePairDialog}>
            Done
          </Button>
        </DialogFooter>
      </>
    );
  }

  const where = target.local
    ? "On the server's host"
    : target.host
      ? `On ${target.host}`
      : "On that machine";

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
        onChange={(event) => setDeviceName(event.target.value)}
        placeholder={namePlaceholder}
        maxLength={NAME_MAX}
        autoComplete="off"
        disabled={busy}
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
