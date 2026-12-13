import { KeyRound, Lock } from "lucide-react";
import { Button } from "@/shared/ui/kit";
import { openPairDialog } from "./pairDialogStore";
import { useServerNeedsPairing } from "./trustView";

/**
 * One prompt for the whole machine list while this browser is not paired
 * with the server. One pairing opens every machine, so the list says it
 * once instead of once per machine.
 */
export function ServerPairNotice() {
  const needed = useServerNeedsPairing();
  if (!needed) return null;
  return (
    <div className="flex flex-col items-start gap-3 border-b border-line/60 px-3 py-4">
      <Lock aria-hidden className="h-5 w-5 text-text-muted" />
      <p className="text-sm font-medium">Pair this browser with the server</p>
      <Button size="sm" variant="primary" icon={KeyRound} onClick={openPairDialog}>
        Pair with the server
      </Button>
    </div>
  );
}
