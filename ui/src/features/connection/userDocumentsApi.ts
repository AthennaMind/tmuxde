import { USER_DOCUMENT_MAX_BYTES, type HubResultFor, type UserDocumentName } from "@/protocol";
import {
  HUB_SIGNED_OUT,
  HubRequestError,
  hubRequest,
  type HubRequestFor,
  type HubRequestOptions,
} from "./hubSocket";

/**
 * Client for the hub's user documents, the `document:get` and
 * `document:put` hub requests on the hub socket.
 *
 * The hub keeps `settings.json`, `keybindings.json` and `themes.json` beside
 * its machine registry and serves them to every browser. Both calls return a
 * result instead of throwing, so the documents store can show each case.
 */

export type UserDocumentResult =
  | { kind: "ok"; text: string; etag: string }
  /** `STALE`. The `ifMatch` etag is stale. */
  | { kind: "conflict" }
  /** `INVALID_DOCUMENT` with the server's reason, or a request the server cannot take. */
  | { kind: "invalid"; message: string }
  | { kind: "unauthorized" }
  | { kind: "notFound" }
  /** `TOO_LARGE`. Over the hub's size limit. */
  | { kind: "tooLarge" }
  /** No answer, a lost connection, or a failure on the hub. `code` names it. */
  | { kind: "network"; message: string; code?: string };

export function getUserDocument(
  name: UserDocumentName,
  signal?: AbortSignal,
): Promise<UserDocumentResult> {
  return settle({ op: "document:get", name }, { signal }, (result) => ({
    kind: "ok",
    text: result.text,
    etag: result.etag,
  }));
}

export interface PutOptions {
  signal?: AbortSignal;
}

/**
 * Replace a document. `etag` goes into `ifMatch`. `*` overwrites any copy.
 *
 * While the hub socket is connected the request is handed to it before
 * this returns, so a save started right before sign-out or page hide still
 * goes out. A save that the socket lost before the answer resolves as
 * `network` and is never sent again.
 */
export function putUserDocument(
  name: UserDocumentName,
  text: string,
  etag: string,
  options: PutOptions = {},
): Promise<UserDocumentResult> {
  if (new TextEncoder().encode(text).length > USER_DOCUMENT_MAX_BYTES) {
    return Promise.resolve({ kind: "tooLarge" });
  }
  return settle(
    { op: "document:put", name, ifMatch: etag, text },
    { signal: options.signal },
    (result) => ({ kind: "ok", text, etag: result.etag }),
  );
}

async function settle<O extends "document:get" | "document:put">(
  request: HubRequestFor<O>,
  options: HubRequestOptions,
  ok: (result: HubResultFor<O>) => UserDocumentResult,
): Promise<UserDocumentResult> {
  try {
    return ok(await hubRequest(request, options));
  } catch (error) {
    return failure(error);
  }
}

function failure(error: unknown): UserDocumentResult {
  if (!(error instanceof HubRequestError)) {
    return { kind: "network", message: error instanceof Error ? error.message : "Request failed" };
  }
  switch (error.code) {
    case "STALE":
      return { kind: "conflict" };
    case "INVALID_DOCUMENT":
    case "INVALID_REQUEST":
      return { kind: "invalid", message: error.message || "Invalid document" };
    case "TOO_LARGE":
      return { kind: "tooLarge" };
    case "NOT_FOUND":
      return { kind: "notFound" };
    case HUB_SIGNED_OUT:
      return { kind: "unauthorized" };
    default:
      return { kind: "network", message: error.message, code: error.code };
  }
}
