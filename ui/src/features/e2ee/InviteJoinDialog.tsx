import { useEffect, useId, useRef, useState } from "react";
import { Ticket } from "lucide-react";
import {
  Button,
  Callout,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  TextInput,
} from "@/shared/ui/kit";
import { hubRequest } from "@/features/connection/hubSocket";
import { wipe } from "./bytes";
import { describeJoinFailure, inviteTargets, joinMachine } from "./devices";
import { FanOutList } from "./FanOutList";
import { FanOut, type FanOutEntry, INVITE_TTL_MS } from "./invite";
import { closeInviteDialog, useInviteDialogStore } from "./inviteDialogStore";
import { pairMachineWithPsk } from "./machineTrust";
import { type PairCode, parsePairCode } from "./pairCode";
import { DEVICE_NAME_INVALID, defaultDeviceName, deviceNameOk } from "./pairing";

const NAME_MAX = 64;
const CODE_PLACEHOLDER = "XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX";
const MALFORMED =
  "This is not an invite code. A code has 30 letters and digits, in groups of five.";

/**
 * Adds this browser to every machine with one invite code from a trusted
 * device. Mounted beside the pairing dialog and opened through
 * `openInviteDialog`.
 */
export function InviteJoinDialog() {
  const open = useInviteDialogStore((s) => s.open);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) closeInviteDialog();
      }}
      size="md"
      busy={busy}
    >
      {open && <JoinContent onBusyChange={setBusy} />}
    </Dialog>
  );
}

function JoinContent({ onBusyChange }: { onBusyChange: (busy: boolean) => void }) {
  const codeId = useId();
  const nameId = useId();
  const [code, setCode] = useState("");
  const [deviceName, setDeviceName] = useState("");
  const [namePlaceholder] = useState(defaultDeviceName);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [entries, setEntries] = useState<FanOutEntry[] | null>(null);
  const [expired, setExpired] = useState(false);
  const run = useRef<{ invite: PairCode; fanOut: FanOut } | null>(null);
  const expiry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const live = useRef(true);

  const working = entries?.some((entry) => entry.state === "working") ?? false;
  useEffect(() => onBusyChange(loading || working), [loading, working, onBusyChange]);

  // The invite secret leaves memory with the dialog.
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      clearTimeout(expiry.current);
      wipe(run.current?.invite.secret);
      run.current = null;
    };
  }, []);

  const join = async () => {
    if (loading) return;
    setError(null);
    const typed = code.replace(/^\s*code:\s*/i, "").trim();
    if (!typed) {
      setCodeError("Enter the invite code from your other device.");
      return;
    }
    if (!deviceNameOk(deviceName)) {
      setNameError(DEVICE_NAME_INVALID);
      return;
    }
    const invite = parsePairCode(typed);
    if (!invite) {
      setCodeError(MALFORMED);
      return;
    }
    setCodeError(null);
    setLoading(true);
    let targets;
    try {
      targets = inviteTargets((await hubRequest({ op: "machines:list" })).machines);
    } catch {
      wipe(invite.secret);
      if (live.current) {
        setError("Could not read the machine list from the server. Try again.");
        setLoading(false);
      }
      return;
    }
    if (!live.current) {
      wipe(invite.secret);
      return;
    }
    setLoading(false);
    if (targets.length === 0) {
      wipe(invite.secret);
      setError("The server lists no machines.");
      return;
    }
    const name = deviceName.trim() || undefined;
    const fanOut = new FanOut({
      targets,
      run: (target) =>
        joinMachine(invite, target.id, (machineId, secret) =>
          pairMachineWithPsk(machineId, secret, name),
        ),
      describe: (cause, target) => describeJoinFailure(cause, target.name),
      onChange: (next) => {
        if (live.current) setEntries(next);
      },
    });
    run.current = { invite, fanOut };
    setCode("");
    setEntries(fanOut.entries);
    // The invite was made before it was typed, so it cannot work longer
    // than this.
    expiry.current = setTimeout(() => setExpired(true), INVITE_TTL_MS);
    await fanOut.start();
  };

  const retry = async (id: string) => {
    const current = run.current;
    if (!current) return;
    let online = true;
    try {
      const { machines } = await hubRequest({ op: "machines:list" });
      online = machines.some((machine) => machine.id === id && machine.online);
    } catch {
      // Try anyway. A failure says why.
    }
    await current.fanOut.retry(id, online);
  };

  if (entries) {
    const done = entries.filter((entry) => entry.state === "done").length;
    return (
      <>
        <DialogHeader>
          <DialogTitle>Joining with an invite</DialogTitle>
          <DialogDescription>
            {working
              ? "This browser pairs with each online machine now."
              : `This browser is paired with ${done} of ${entries.length} machines.`}
          </DialogDescription>
        </DialogHeader>
        <FanOutList
          entries={entries}
          doneText="Paired"
          canRetry={!expired}
          onRetry={(id) => void retry(id)}
        />
        {expired && (
          <Callout tone="neutral">
            The invite has expired. Make a new one on your other device for machines that are still
            missing.
          </Callout>
        )}
        <DialogFooter>
          <Button variant="primary" disabled={working} onClick={closeInviteDialog}>
            Done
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
        void join();
      }}
    >
      <DialogHeader>
        <DialogTitle>Use an invite code</DialogTitle>
        <DialogDescription>
          A browser that is already paired can add this one to all its machines at once.
        </DialogDescription>
      </DialogHeader>
      <ol className="list-decimal space-y-2 ps-5 text-ui-md text-text">
        <li>On the paired browser, open Settings, then Devices, then Add device.</li>
        <li>Enter the code it shows. A code works for 10 minutes.</li>
      </ol>
      <TextInput
        id={codeId}
        label="Invite code"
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
        disabled={loading}
        error={codeError}
      />
      <TextInput
        id={nameId}
        label="Device name"
        hint="Optional. Each machine lists this browser under it."
        value={deviceName}
        onChange={(event) => {
          setDeviceName(event.target.value);
          setNameError(null);
        }}
        placeholder={namePlaceholder}
        maxLength={NAME_MAX}
        autoComplete="off"
        disabled={loading}
        error={nameError}
      />
      {error && <Callout tone="danger">{error}</Callout>}
      <DialogFooter>
        <Button type="button" disabled={loading} onClick={closeInviteDialog}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" icon={Ticket} loading={loading}>
          {loading ? "Reading machines…" : "Join"}
        </Button>
      </DialogFooter>
    </form>
  );
}
