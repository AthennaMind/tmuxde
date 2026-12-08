package protocol

import "regexp"

// Sealed file reads, ported from ui/src/protocol/fileOpen.ts. A browser
// opens a file on the node with file:open and gets a random file ID and
// key back. It then fetches the sealed bytes from GET /file with a ticket
// from the file:ticket hub request for that file ID. The hub sees the file
// ID, never the path, the name or the key.

// FileChunkSize is the plaintext size of every sealed file chunk but the
// last. file:opened carries it as chunkSize.
const FileChunkSize = 65536

// FileIDPattern is a file ID: 16 random bytes as lower case hex.
var FileIDPattern = regexp.MustCompile(`^[0-9a-f]{32}$`)

// FileKeyPattern is a file key: 32 random bytes as standard base64.
var FileKeyPattern = regexp.MustCompile(`^[A-Za-z0-9+/]{43}=$`)

// MachineIDPattern is a machine ID as machines.ts accepts it, at most 64
// characters. The local machine is "local".
var MachineIDPattern = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`)

// FileTicketPattern is a file ticket: URL safe base64 without padding.
var FileTicketPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,256}$`)

// MaxSafeInteger is Number.MAX_SAFE_INTEGER. Sizes above it do not survive
// a JavaScript number.
const MaxSafeInteger = 1<<53 - 1
