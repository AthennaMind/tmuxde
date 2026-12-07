import { z } from "zod";

/**
 * Sealed file reads. `file:open` on channel N gives a random file ID and
 * key. The sealed bytes come from `GET /file` with a ticket from the
 * `file:ticket` hub request. The hub never sees the path, the name or the
 * key. Go mirrors this in internal/protocol/file_open.go.
 */

/** Plaintext size of every sealed chunk but the last. */
export const FILE_CHUNK_SIZE = 65536;

/** A file ID: 16 random bytes as lower case hex. */
export const FileId = z.string().regex(/^[0-9a-f]{32}$/);

/** A file key: 32 random bytes as standard base64. */
export const FileKey = z.string().regex(/^[A-Za-z0-9+/]{43}=$/);

/** A machine ID as `machines.ts` accepts it. The local machine is `local`. */
export const MachineId = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);

/** A `/file` ticket: URL safe base64 without padding. */
export const FileTicket = z.string().regex(/^[A-Za-z0-9_-]{1,256}$/);
