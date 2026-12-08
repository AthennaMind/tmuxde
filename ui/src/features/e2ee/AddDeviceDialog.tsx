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
import { fromHex } from "./bytes";
import { DeviceError, DeviceLink, createPairingCode } from "./deviceLink";
import { describeDeviceError } from "./devices";
import { defaultKeystore } from "./keystore";
import { SERVER_MACHINE } from "./nodeKeySync";
import { formatFingerprint } from "./xwing";

/**
 * Adds a new browser. The server makes one pairing code. The dialog shows
 * it with the server fingerprint this browser pinned, so the new browser
 * can check that it reached the same server. Pairing with the server opens
 * every machine it lists.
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
      {open && <AddDeviceContent onClose={onClose} />}
    </Dialog>
  );
}

interface ServerCode {
  code: string;
  expires: string;
  /** Display form of the pinned server fingerprint. */
  fingerprint: string;
}

/** Makes a pairing code on the server and reads the server pin. */
async function makeServerCode(): Promise<ServerCode> {
  const pin = await defaultKeystore().pin(SERVER_MACHINE);
  if (!pin) throw new DeviceError("UNPAIRED", "no pin for the server");
  const link = new DeviceLink(SERVER_MACHINE);
  try {
    const { code, expires } = await createPairingCode(link);
    return { code, expires, fingerprint: formatFingerprint(fromHex(pin.fingerprint)) };
  } finally {
    link.close();
  }
}

function AddDeviceContent({ onClose }: { onClose: () => void }) {
  const [made, setMade] = useState<ServerCode | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // A code is a change on the server. StrictMode mounts twice at once, so
    // wait a tick and let the first mount's cleanup cancel its code.
    let live = true;
    const timer = setTimeout(() => {
      makeServerCode().then(
        (next) => {
          if (live) setMade(next);
        },
        (cause: unknown) => {
          if (live) setError(describeDeviceError(cause));
        },
      );
    }, 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, []);

  const copy = async () => {
    if (!made) return;
    if (await copyText(made.code)) toast.success("Pairing code copied");
    else toast.error("Could not copy the code. Select it and copy it by hand.");
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Add a device</DialogTitle>
        <DialogDescription>
          One code pairs a new browser with the server. It then opens every machine the server
          lists.
        </DialogDescription>
      </DialogHeader>
      {error ? (
        <Callout tone="danger">{error}</Callout>
      ) : !made ? (
        <Spinner label="Making a pairing code" />
      ) : (
        <>
          <div className="space-y-1">
            <p className="font-chrome text-ui-sm text-text-muted">Pairing code</p>
            <div className="flex flex-wrap items-center gap-2">
              <p className="font-mono text-ui-lg break-all text-text-strong select-all">
                {made.code}
              </p>
              <Button size="sm" icon={Copy} onClick={() => void copy()}>
                Copy
              </Button>
            </div>
            <p className="text-ui-sm text-text-muted">
              Works once, until {formatTime(made.expires)}.
            </p>
          </div>
          <div className="space-y-1">
            <p className="font-chrome text-ui-sm text-text-muted">Server fingerprint</p>
            <p className="font-mono text-ui-lg break-all text-text-strong">{made.fingerprint}</p>
          </div>
          <ol className="list-decimal space-y-2 ps-5 text-ui-md text-text">
            <li>On the new browser, sign in to this server.</li>
            <li>Choose Pair with the server and enter the code above.</li>
            <li>
              Check that the fingerprint it shows matches the one above. If it does not, choose It
              does not match.
            </li>
          </ol>
          <Callout tone="info">Keep the code private. It lets one browser in.</Callout>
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

/** A server timestamp in local time, or as sent when it does not parse. */
function formatTime(value: string): string {
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) return value;
  return time.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
