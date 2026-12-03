import { useSyncExternalStore } from "react";
import { useRelayClient } from "@/features/connection/useWebsocket";
import { photoHistory } from "./photoHistory";

export function usePhotoHistory() {
  const client = useRelayClient();
  const paths = useSyncExternalStore(
    photoHistory.subscribe,
    () => photoHistory.get(client),
    () => photoHistory.get(null),
  );
  return { client, paths, scope: photoHistory.scope(client) };
}
