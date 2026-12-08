import { Callout } from "@/shared/ui/kit";
import { defaultKeystore } from "./keystore";

/**
 * Warns when this browser keeps its device key and pins in page memory
 * only, because it offers no IndexedDB. A reload then loses them, and each
 * machine keeps listing a device that no longer exists.
 */
export function MemoryKeystoreNote({ className }: { className?: string }) {
  if (!defaultKeystore().inMemory) return null;
  return (
    <Callout tone="warning" className={className}>
      This browser cannot store keys. A reload loses this device key and its pairings, so each
      machine must be paired again after one.
    </Callout>
  );
}
