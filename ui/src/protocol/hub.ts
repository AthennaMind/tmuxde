import { z } from "zod";
import { FileTicket } from "./fileOpen";
import { MachineListSchema } from "./machines";
import { UpdateJobSchema, UpdateStatusSchema } from "./updates";
import { UserDocumentName } from "./userDocuments";

/**
 * Hub requests on channel H. The browser asks the hub for its own data with
 * `hub:request` and gets one `hub:result` with the same `requestId`. The
 * message schemas live in clientMessages.ts and serverMessages.ts. This
 * file holds the parts they share. Go mirrors it in internal/protocol.
 */

/** Operations of `hub:request`, in union order. */
export const HUB_OPS = [
  "machines:list",
  "document:get",
  "document:put",
  "updates:status",
  "updates:check",
  "updates:start",
  "updates:job",
  "updates:cancel",
  "file:ticket",
] as const;
export type HubOp = (typeof HUB_OPS)[number];

export const HubRequestId = z.string().min(1).max(128);

/** ETag of a user document: quoted lower case hex SHA-256. */
export const DocumentETag = z.string().min(1).max(80);

/**
 * Why a hub request failed. `message` is safe to show. Hub codes are
 * `INVALID_REQUEST`, `UNSUPPORTED`, `BUSY`, `INTERNAL`, `TOO_LARGE`,
 * `UNAVAILABLE`, `STALE`, `INVALID_DOCUMENT`, `REFUSED`, `CHECK_FAILED` and
 * `NOT_FOUND`.
 */
export const HubErrorSchema = z.object({
  code: z.string().min(1).max(64),
  message: z.string(),
});
export type HubError = z.infer<typeof HubErrorSchema>;

/** Body of a successful `hub:result`, one shape per operation. */
export const HubResultBody = z.discriminatedUnion("op", [
  z.object({ op: z.literal("machines:list"), machines: MachineListSchema }),
  z.object({
    op: z.literal("document:get"),
    name: UserDocumentName,
    text: z.string(),
    etag: DocumentETag,
  }),
  z.object({ op: z.literal("document:put"), name: UserDocumentName, etag: DocumentETag }),
  z.object({ op: z.literal("updates:status"), status: UpdateStatusSchema }),
  z.object({ op: z.literal("updates:check"), status: UpdateStatusSchema }),
  z.object({ op: z.literal("updates:start"), job: UpdateJobSchema }),
  z.object({ op: z.literal("updates:job"), job: UpdateJobSchema }),
  z.object({ op: z.literal("updates:cancel"), status: UpdateStatusSchema }),
  /** `expires` is the ticket expiry in Unix milliseconds, hub clock. */
  z.object({
    op: z.literal("file:ticket"),
    ticket: FileTicket,
    expires: z.number().int().positive(),
  }),
]);
export type HubResultBody = z.infer<typeof HubResultBody>;

/** The result body of one operation. */
export type HubResultFor<O extends HubOp> = Extract<HubResultBody, { op: O }>;
