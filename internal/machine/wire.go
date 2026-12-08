package machine

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/coder/websocket"

	"tmuxde/internal/buildinfo"
	"tmuxde/internal/seal"
)

const ProtocolVersion = buildinfo.ProtocolVersion
const AgentPath = "/_agent"
const StreamPath = "/_agent/stream"

// maxFrame bounds one stream message: the largest sealed node frame. File
// and update streams send less.
const maxFrame = seal.MaxFrameSize
const chunkSize = 64 << 10
const maxStreams = 64
const operationTimeout = 15 * time.Second

// controlLimit bounds every control link frame in both directions. The
// handshake frames, the agent hello and invitations are all smaller, so
// the token check never reads a large frame.
const controlLimit = 16<<10 + seal.Overhead

// handshakeTimeout covers the control handshake and the token check, from
// the upgrade on. A real agent needs about two round trips. A socket that
// sends no hello holds a handshake slot no longer than this.
const handshakeTimeout = 3 * time.Second

// closeGrace is how long a refused or replaced control link waits for the
// agent to answer its close before the hub drops the connection.
const closeGrace = 250 * time.Millisecond

// ticketHeader names the stream ticket on /_agent/stream upgrades.
const ticketHeader = "X-Tmuxde-Ticket"

// hello negotiates protocol before accepting any machine operations.
type hello struct {
	Protocol int  `json:"protocol"`
	Info     Info `json:"info"`
}

// agentHello is the first sealed data frame from the agent: its token
// plus the hello. The hub answers with a sealed hello, the welcome.
type agentHello struct {
	Token string `json:"token"`
	hello
}

type invitation struct {
	Ticket string `json:"ticket"`
	Kind   string `json:"kind"`
}

// fileRequest opens a file stream with FileID, then asks for sealed bytes
// with Offset and Length. The hub sends it sealed on the file stream. No
// path, name or key ever crosses the agent link.
type fileRequest struct {
	FileID string `json:"fileId,omitempty"`
	Offset int64  `json:"offset,omitempty"`
	Length int    `json:"length,omitempty"`
}

// fileReply answers the FileID request with the sealed size, or with
// Error: fileNotFound or fileChanged.
type fileReply struct {
	Size  int64  `json:"size,omitempty"`
	Error string `json:"error,omitempty"`
}

// File stream errors.
const (
	fileNotFound = "not-found"
	fileChanged  = "changed"
)

// A read reply is one sealed frame: a status byte, then the sealed bytes
// when the status is fileOK.
const (
	fileOK byte = iota
	fileReadNotFound
	fileReadChanged
	fileReadFailed
)

// maxFileRead bounds one read on a file stream: whole sealed chunks that
// fit one agent to hub frame with the status byte.
const maxFileRead = (seal.MaxC2SPlaintext - 1) / seal.SealedChunkSize * seal.SealedChunkSize

func writeJSON(ctx context.Context, c *websocket.Conn, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, operationTimeout)
	defer cancel()
	return c.Write(ctx, websocket.MessageText, b)
}

// writeSealed seals v as JSON into one binary frame. Seal and write run
// under the session lock, so sequence order is wire order. A failed write
// stops the session, since the peer would see a gap.
func writeSealed(ctx context.Context, c *websocket.Conn, s *seal.Session, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	defer clear(b)
	ctx, cancel := context.WithTimeout(ctx, operationTimeout)
	defer cancel()
	return s.SealTo(b, func(frame []byte) error {
		return c.Write(ctx, websocket.MessageBinary, frame)
	})
}

// readSealed reads one binary frame, opens it and decodes the JSON.
func readSealed(ctx context.Context, c *websocket.Conn, s *seal.Session, v any) error {
	frame, err := readBinary(ctx, c)
	if err != nil {
		return err
	}
	b, err := s.Open(frame)
	if err != nil {
		return err
	}
	defer clear(b)
	return json.Unmarshal(b, v)
}

// readBinary reads one frame and refuses text.
func readBinary(ctx context.Context, c *websocket.Conn) ([]byte, error) {
	typ, b, err := c.Read(ctx)
	if err != nil {
		return nil, err
	}
	if typ != websocket.MessageBinary {
		return nil, errors.New("expected binary frame")
	}
	return b, nil
}
