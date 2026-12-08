import { StartUpdateSchema } from "@/protocol/updates";
import { hubRequest } from "./hubSocket";

/**
 * Manual updates through hub requests on the hub socket. Each call rejects
 * with `HubRequestError`, whose message is safe to show.
 */

/** Reads local state only. This never asks GitHub for a release. */
export async function getUpdateStatus(signal?: AbortSignal) {
  return (await hubRequest({ op: "updates:status" }, { signal })).status;
}

/** Call only from explicit Check for updates action. */
export async function checkForUpdates(signal?: AbortSignal) {
  return (await hubRequest({ op: "updates:check" }, { signal })).status;
}

/**
 * Start an update. Sent once. A lost answer rejects with `DISCONNECTED` and
 * is never sent again. Read the status to learn what happened.
 */
export async function startUpdate(
  id: string,
  snapshot: string,
  targets: string[],
  signal?: AbortSignal,
) {
  const selection = StartUpdateSchema.parse({ id, snapshot, targets });
  return (await hubRequest({ op: "updates:start", ...selection }, { signal })).job;
}

export async function cancelUpdate(id: string, signal?: AbortSignal) {
  return (await hubRequest({ op: "updates:cancel", id }, { signal })).status;
}
