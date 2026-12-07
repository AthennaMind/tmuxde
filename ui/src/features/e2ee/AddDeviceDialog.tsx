import { useEffect, useState } from "react";
import { Copy } from "lucide-react";
import {
  Button,
  Callout,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Spinner,
  toast,
} from "@/shared/ui/kit";
import { copyText } from "@/shared/clipboard";
import { useMachineStore } from "@/features/connection/machineStore";
import { wipe } from "./bytes";
import { DeviceLink } from "./deviceLink";
import { describeDeviceError, pairedMachines, registerInvite } from "./devices";
import { FanOutList } from "./FanOutList";
import { FanOut, type FanOutEntry, INVITE_TTL_MS, createInvite, inviteText } from "./invite";
import { defaultKeystore } from "./keystore";

/**
 * Makes one invite code that adds a new browser to every paired machine.
 * Registers the invite on each online machine and shows how that went.
 * Offline or failed machines get a retry while the invite works. The
 * secret leaves memory with the dialog.
 */
export function AddDeviceDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      size="md"
    >
      {open && <InviteContent onClose={onClose} />}
    </Dialog>
  );
}

interface Invite {
  text: string;
  expires: number;
  fanOut: FanOut;
  secret: Uint8Array;
}

function InviteContent({ onClose }: { onClose: () => void }) {
  const [invite, setInvite] = useState<Invite | null>(null);
  const [entries, setEntries] = useState<FanOutEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    // A cleanup before the machine list arrives makes no invite. StrictMode
    // runs this twice and keeps the second.
    let live = true;
    let made: Invite | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void (async () => {
      const targets = await pairedMachines(
        defaultKeystore(),
        useMachineStore.getState().machines,
      ).catch(() => null);
      if (!live) return;
      if (!targets) {
        setError("Could not read the machines this browser is paired with.");
        return;
      }
      if (targets.length === 0) {
        setError("This browser is not paired with any machine yet. Pair one first.");
        return;
      }
      const code = createInvite();
      const fanOut = new FanOut({
        targets,
        run: async (target) => {
          // The secret is wiped once the dialog closes.
          if (!live) throw new Error("invite closed");
          const link = new DeviceLink(target.id);
          try {
            await registerInvite(link, code);
          } finally {
            link.close();
          }
        },
        describe: (cause, target) => describeDeviceError(cause, target.name),
        onChange: (next) => {
          if (live) setEntries(next);
        },
      });
      made = {
        text: inviteText(code),
        expires: Date.now() + INVITE_TTL_MS,
        fanOut,
        secret: code.secret,
      };
      setInvite(made);
      setEntries(fanOut.entries);
      timer = setTimeout(() => setExpired(true), INVITE_TTL_MS);
      await fanOut.start();
    })();
    return () => {
      live = false;
      clearTimeout(timer);
      wipe(made?.secret);
    };
  }, []);

  const retry = (id: string) => {
    const machine = useMachineStore.getState().machines.find((item) => item.id === id);
    void invite?.fanOut.retry(id, machine?.online ?? false);
  };

  const copy = async () => {
    if (!invite) return;
    if (await copyText(invite.text)) toast.success("Invite code copied");
    else toast.error("Could not copy the code. Select it and copy it by hand.");
  };

  const ready = entries.filter((entry) => entry.state === "done").length;
  const working = entries.some((entry) => entry.state === "working");

  return (
    <>
      <DialogHeader>
        <DialogTitle>Add a device</DialogTitle>
        <DialogDescription>
          One code adds a new browser to every machine this browser is paired with.
        </DialogDescription>
      </DialogHeader>
      {error ? (
        <Callout tone="danger">{error}</Callout>
      ) : !invite ? (
        <Spinner label="Making an invite" />
      ) : (
        <>
          <div className="space-y-1">
            <p className="font-chrome text-ui-sm text-text-muted">Invite code</p>
            <div className="flex flex-wrap items-center gap-2">
              <p className="font-mono text-ui-lg break-all text-text-strong select-all">
                {invite.text}
              </p>
              <Button size="sm" icon={Copy} onClick={() => void copy()}>
                Copy
              </Button>
            </div>
            <p className="text-ui-sm text-text-muted">
              {expired
                ? "This invite has expired."
                : `Works once per machine until ${new Date(invite.expires).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`}
            </p>
          </div>
          <ol className="list-decimal space-y-2 ps-5 text-ui-md text-text">
            <li>On the new browser, sign in to this server.</li>
            <li>Open a machine, choose Pair this machine, then Use an invite code.</li>
            <li>Enter the code above. Keep it private: it lets one browser in.</li>
          </ol>
          <FanOutList
            entries={entries}
            doneText="Invite ready"
            canRetry={!expired}
            onRetry={retry}
          />
          {!working && ready === 0 && (
            <Callout tone="warning">
              No machine took the invite yet. The new browser can join only machines marked Invite
              ready.
            </Callout>
          )}
        </>
      )}
      <DialogFooter>
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      </DialogFooter>
    </>
  );
}
