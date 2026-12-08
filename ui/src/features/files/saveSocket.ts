import { machineId } from "@/features/connection/machineContext";
import { resolveRelayWsUrl } from "@/features/connection/relayUrl";
import { RelayClient } from "@/features/connection/wsClient";
import { uploadReply } from "./fileUpload";
import { getStoredToken } from "./fileUrl";

/**
 * Saves from this size on travel on a socket of their own. A big frame on
 * the terminal socket sits ahead of every key typed after it, until it has
 * crossed the hub and the machine has opened it.
 */
const SAVE_SOCKET_BYTES = 64 * 1024;

/** Past this no save fits a message, so no socket is opened for it. */
const MESSAGE_LIMIT = 1_048_576;
/** Room for the other fields of the save message. */
const MESSAGE_OVERHEAD = 8 * 1024;

/** True when a save of this text belongs on its own socket. */
export function needsSaveSocket(content: string): boolean {
  if (content.length < SAVE_SOCKET_BYTES) return false;
  // An oversized save is refused where it is sent, without a socket. The
  // size that counts is the JSON text in bytes, as on the wire.
  const bytes = new TextEncoder().encode(JSON.stringify(content)).byteLength;
  return bytes + MESSAGE_OVERHEAD <= MESSAGE_LIMIT;
}

/**
 * Opens a socket to the machine for one save, runs it and closes the socket.
 * The save is never retried: a lost socket rejects, and the caller keeps the
 * text.
 */
export async function onSaveSocket<T>(
  run: (client: RelayClient) => Promise<T>,
  target = machineId(),
): Promise<T> {
  const token = getStoredToken();
  if (!token) throw new Error("Sign in to save files");
  const client = new RelayClient({
    url: resolveRelayWsUrl(target),
    token,
    machineId: target,
    reconnect: false,
  });
  const opening = new AbortController();
  try {
    // auth:success reaches handlers once both channels are open.
    await uploadReply(
      client,
      (msg) => msg.type === "auth:success",
      opening.signal,
      () => client.connect(),
    ).catch(() => {
      throw new Error("Could not open a connection to save. Your edits are kept.");
    });
    return await run(client);
  } finally {
    opening.abort();
    client.disconnect();
  }
}
