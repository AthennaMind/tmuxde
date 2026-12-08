import { useState } from "react";
import { Button, ConfirmDialog, toast } from "@/shared/ui/kit";
import { hubRequest } from "@/features/connection/hubSocket";
import { disconnectDevice } from "@/features/connection/signOut";
import { DeviceLink } from "@/features/e2ee/deviceLink";
import { type ForgetResult, forgetThisDevice } from "@/features/e2ee/devices";
import { defaultKeystore } from "@/features/e2ee/keystore";
import { SettingsRow, SettingsSection } from "./SettingsRows";

/**
 * Sign this browser out of the machine, or forget it everywhere.
 *
 * A token is all it takes to sign in again, but it may sit on a machine the
 * user is not at, so the button asks once. Sign out keeps the device key
 * and pins. Forget this device removes them.
 */
export function DisconnectSection() {
  const [confirming, setConfirming] = useState(false);
  const [leaving, setLeaving] = useState(false);

  function disconnect() {
    setLeaving(true);
    try {
      // Navigates to /login when done.
      disconnectDevice();
    } catch (err) {
      setLeaving(false);
      toast.error((err as Error).message || "Could not disconnect");
    }
  }

  return (
    <SettingsSection title="Connection">
      <SettingsRow
        label="Disconnect"
        hint="Signs this browser out. You sign in again with the relay token. Your tmux sessions keep running. This browser stays paired with its machines."
        textLabel
      >
        {() => (
          <Button size="sm" onClick={() => setConfirming(true)}>
            Disconnect
          </Button>
        )}
      </SettingsRow>
      <ForgetDeviceRow />

      <ConfirmDialog
        open={confirming}
        onOpenChange={(open) => {
          if (!open && !leaving) setConfirming(false);
        }}
        title="Disconnect this browser?"
        description="The relay token is removed from this browser. You need it to sign in again. Your tmux sessions keep running."
        confirmLabel={leaving ? "Disconnecting…" : "Disconnect"}
        busy={leaving}
        // Stay open while it runs. The page navigates away after.
        closeOnConfirm={false}
        onConfirm={disconnect}
      />
    </SettingsSection>
  );
}

/**
 * Removes this browser from every online paired machine, deletes its device
 * key and pins, then signs out. A machine that was offline keeps an entry
 * no key can use. The dialog names those machines before sign out.
 */
function ForgetDeviceRow() {
  const [confirming, setConfirming] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const [result, setResult] = useState<ForgetResult | null>(null);

  async function forget() {
    setForgetting(true);
    let done: ForgetResult;
    try {
      done = await forgetThisDevice({
        keystore: defaultKeystore(),
        machines: async () => (await hubRequest({ op: "machines:list" })).machines,
        link: (machineId) => new DeviceLink(machineId),
      });
    } catch {
      setForgetting(false);
      toast.error("Could not delete the device key. Reload the page and try again.");
      return;
    }
    if (done.outcomes.every((outcome) => outcome.removed)) {
      // Navigates to /login.
      disconnectDevice();
      return;
    }
    setForgetting(false);
    setResult(done);
  }

  const left = result?.outcomes.filter((outcome) => !outcome.removed) ?? [];

  return (
    <>
      <SettingsRow
        label="Forget this device"
        hint="Removes this browser from every paired machine that is online, deletes its device key and pins, then signs out. You pair it again from the start."
        textLabel
      >
        {() => (
          <Button size="sm" variant="danger" onClick={() => setConfirming(true)}>
            Forget this device
          </Button>
        )}
      </SettingsRow>
      <ConfirmDialog
        open={confirming}
        onOpenChange={(open) => {
          if (!open && !forgetting) {
            setConfirming(false);
            setResult(null);
          }
        }}
        title={result ? "This browser is forgotten" : "Forget this browser?"}
        description={
          result
            ? "Its device key and pins are deleted. These machines still list it, but no key can use that entry:"
            : "Every online machine removes this browser, then its device key and pins are deleted and it signs out. Your tmux sessions keep running."
        }
        confirmLabel={result ? "Sign out" : forgetting ? "Forgetting…" : "Forget this device"}
        cancelLabel={result ? "Stay signed in" : "Cancel"}
        tone={result ? "default" : "danger"}
        busy={forgetting}
        closeOnConfirm={false}
        onConfirm={() => {
          if (result) disconnectDevice();
          else void forget();
        }}
      >
        {result && (
          <div className="space-y-2">
            <ul className="list-disc space-y-1 ps-5 text-ui-md text-text">
              {left.map((outcome) => (
                <li key={outcome.id}>
                  {outcome.name}
                  {outcome.message && (
                    <span className="block text-ui-sm text-text-muted">{outcome.message}</span>
                  )}
                </li>
              ))}
            </ul>
            {result.deviceId && (
              <p className="text-ui-sm text-pretty text-text-muted">
                To remove it, run{" "}
                <code className="rounded bg-surface-sunken px-1 font-mono break-all text-text">
                  tmuxde devices revoke {result.deviceId}
                </code>{" "}
                on each of those hosts, or revoke it under Devices on another browser.
              </p>
            )}
          </div>
        )}
      </ConfirmDialog>
    </>
  );
}
