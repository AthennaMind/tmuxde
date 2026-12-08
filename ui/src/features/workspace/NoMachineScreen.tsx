import { Server } from "lucide-react";
import { EmptyState } from "@/shared/ui/kit";
import { useMachineStore } from "@/features/connection/machineStore";

/**
 * Stands in for the workspace when the server runs no machine of its own
 * and no agent is online. The workspace moves to the first agent that
 * comes online.
 */
export function NoMachineScreen() {
  const listed = useMachineStore((s) => s.machines.length > 0);
  return (
    <section
      aria-label="No machine online"
      className="flex min-w-0 flex-1 overflow-y-auto bg-surface-base"
    >
      <EmptyState
        className="m-auto max-w-md"
        icon={Server}
        title="No machine online"
        body={
          listed
            ? "This server runs no local tmux. Sessions open here once one of its agents connects."
            : "This server runs no local tmux. Sessions open here once an agent connects. Add one with tmuxde machine add on the server's host."
        }
      />
    </section>
  );
}
