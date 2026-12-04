import { useState } from "react";
import { Button, ConfirmDialog, toast } from "@/shared/ui/kit";
import { disconnectDevice } from "@/features/lock/signOut";
import { SettingsRow, SettingsSection } from "./SettingsRows";

/**
 * Sign this browser out of the machine.
 *
 * `disconnectDevice()` existed with nothing calling it, so the only way to
 * drop the token was "Erase this device", which needs a PIN first. A token
 * is all it takes to sign in again, but it may sit on a machine the user is
 * not at, so the button asks once.
 */
export function DisconnectSection() {
  const [confirming, setConfirming] = useState(false);
  const [leaving, setLeaving] = useState(false);

  async function disconnect() {
    setLeaving(true);
    try {
      // Navigates to /login when done.
      await disconnectDevice();
    } catch (err) {
      setLeaving(false);
      toast.error((err as Error).message || "Could not disconnect");
    }
  }

  return (
    <SettingsSection title="Connection">
      <SettingsRow
        label="Disconnect"
        hint="Signs this browser out. You sign in again with the relay token. Your tmux sessions keep running."
        textLabel
      >
        {() => (
          <Button size="sm" onClick={() => setConfirming(true)}>
            Disconnect
          </Button>
        )}
      </SettingsRow>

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
        onConfirm={() => void disconnect()}
      />
    </SettingsSection>
  );
}
