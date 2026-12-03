import { useState } from "react";
import {
  Button,
  Callout,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  RadioList,
  Spinner,
  toast,
} from "@/shared/ui/kit";
import { Fingerprint, ShieldAlert } from "lucide-react";
import { addFactor, enrollPin } from "./lockStore";
import { duringCeremony } from "./lockController";
import { enrollPasskeyFactor, prfSupport } from "./passkeyPrf";
import { wipe } from "./lockEnvelope";
import { PinPad } from "./PinPad";

/**
 * Choose a PIN, then optionally add a passkey.
 *
 * ## Where the recovery copy goes
 *
 * Above the PIN entry, before the first keystroke — not in a toast afterwards.
 * There is no recovery, by construction, and tmuxde is the rare product where
 * that is fine: signing in again takes only the relay token. Someone
 * needs to know that *while deciding*, not after they have forgotten the PIN.
 *
 * ## Why the entropy numbers are on the buttons
 *
 * Because they are unflattering and true. A 6-digit PIN behind PBKDF2-600k
 * exhausts in about a minute on one consumer GPU. It stops a person holding
 * your unlocked phone — which is the realistic threat and the reason to have
 * it — and does not stop someone who copies the database. Saying "secure" here
 * instead of a number would be selling the wrong thing.
 */

const PIN_LENGTHS = [
  { digits: 4, note: "10,000 combinations — about a second offline" },
  { digits: 6, note: "1,000,000 — about a minute offline" },
  { digits: 8, note: "100,000,000 — a couple of hours offline" },
] as const;

type Step = "pin" | "confirm" | "passkey";

export function LockEnrollDialog({
  open,
  onOpenChange,
  onEnrolled,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onEnrolled?: () => void;
}) {
  const [length, setLength] = useState(6);
  const [step, setStep] = useState<Step>("pin");
  const [pin, setPin] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const support = prfSupport();

  function reset() {
    setStep("pin");
    setPin("");
    setConfirm("");
    setBusy(false);
  }

  async function commit(confirmed: string) {
    if (confirmed !== pin) {
      toast.error("Those did not match. Try again.");
      setConfirm("");
      return;
    }
    setBusy(true);
    try {
      await enrollPin(pin);
      setStep("passkey");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function addPasskey() {
    setBusy(true);
    try {
      // The visibility events fired by the platform's own prompt must not be
      // read as "the user backgrounded the app".
      const result = await duringCeremony(() => enrollPasskeyFactor("tmuxde device lock"));
      if (result.ok) {
        await addFactor("passkey", result.secret, { label: "Passkey" });
        wipe(result.secret);
        toast.success("Passkey added.");
        finish();
        return;
      }
      if (result.reason === "no-prf") {
        // There is no API to delete a credential that was just created. Saying
        // so is the only honest option — the alternative is a stray passkey
        // the user cannot explain.
        toast.error(
          "That authenticator cannot derive a key. The passkey it just created is unused — you will have to remove it from your device's settings yourself. Your PIN still works.",
        );
      } else if (result.reason === "unsupported") {
        toast.error("This browser or origin cannot use passkeys.");
      }
      finish();
    } catch (err) {
      toast.error((err as Error).message);
      setBusy(false);
    }
  }

  function finish() {
    setBusy(false);
    onEnrolled?.();
    onOpenChange(false);
    reset();
  }

  return (
    <Dialog
      open={open}
      size="md"
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      {step === "pin" && (
        <>
          <DialogHeader>
            <DialogTitle>Lock this device</DialogTitle>
            <DialogDescription>
              Your keys are encrypted with this PIN and only decrypted while you are using them.
            </DialogDescription>
          </DialogHeader>

          <Callout tone="warning" icon={ShieldAlert}>
            <strong className="font-semibold">There is no way to reset this PIN.</strong> Forget it
            and this browser has to sign in again with the relay token. Nothing on the machine is
            lost.
          </Callout>

          <RadioList
            aria-label="PIN length"
            value={length}
            onChange={(digits) => {
              setLength(digits);
              setPin("");
            }}
            options={PIN_LENGTHS.map((option) => ({
              value: option.digits,
              label: `${option.digits} digits`,
              description: option.note,
            }))}
          />

          <PinPad
            length={length}
            value={pin}
            onChange={setPin}
            onComplete={() => setStep("confirm")}
            label="Choose a PIN"
            autoFocus
          />
        </>
      )}

      {step === "confirm" && (
        <>
          <DialogHeader>
            <DialogTitle>Type it again</DialogTitle>
            <DialogDescription>So a slip now does not lock you out later.</DialogDescription>
          </DialogHeader>
          <PinPad
            length={length}
            value={confirm}
            onChange={setConfirm}
            onComplete={(value) => void commit(value)}
            disabled={busy}
            label="Confirm your PIN"
            autoFocus
          />
          {busy && (
            <p className="flex items-center justify-center gap-2 text-ui-md text-text-muted">
              <Spinner />
              Encrypting your keys…
            </p>
          )}
        </>
      )}

      {step === "passkey" && (
        <>
          <DialogHeader>
            <DialogTitle>Add a passkey too?</DialogTitle>
            <DialogDescription>
              A PIN stops someone picking up your phone. A passkey is the only factor that also
              stops someone who copies this browser&apos;s storage and takes it away — its secret
              has 256 bits of entropy and never leaves your device.
            </DialogDescription>
          </DialogHeader>

          {support === "available" ? (
            <>
              <Callout>
                <strong className="font-semibold">You will be asked twice.</strong> Creating the
                passkey and reading its key are two separate prompts — that is how the standard
                works, not a bug.
              </Callout>
              <DialogFooter align="between">
                <Button variant="ghost" onClick={finish} disabled={busy}>
                  Not now
                </Button>
                <Button
                  variant="primary"
                  icon={Fingerprint}
                  loading={busy}
                  disabled={busy}
                  onClick={() => void addPasskey()}
                >
                  Add a passkey
                </Button>
              </DialogFooter>
            </>
          ) : (
            <>
              <p className="text-ui-md text-text-muted">
                {support === "insecure-context"
                  ? "Passkeys need HTTPS. Open your local HTTPS address to add one."
                  : "This browser does not support passkeys."}{" "}
                Your PIN is set and working.
              </p>
              <DialogFooter>
                <Button variant="primary" onClick={finish}>
                  Done
                </Button>
              </DialogFooter>
            </>
          )}
        </>
      )}
    </Dialog>
  );
}
