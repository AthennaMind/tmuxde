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

// controlLimit bounds every control link frame the hub reads, and every
// frame the agent reads until the welcome. The handshake frames, the agent
// hello and the welcome are all smaller, so the token check never reads a
// large frame. Device lists are larger: the agent raises its limit to
// maxFrame after the handshake.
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

// agentHello is the first sealed data frame from the agent: its token,
// its node key and the hello. NodeKey is pk_A in standard base64. The hub
// pins it, then answers with a sealed hello, the welcome.
type agentHello struct {
	Token   string `json:"token"`
	NodeKey string `json:"nodeKey"`
	hello
}

// invitation asks the agent to open a stream of Kind with Ticket.
type invitation struct {
	Ticket string `json:"ticket"`
	Kind   string `json:"kind"`
}

// kindDevices marks a device list among the hub messages.
const kindDevices = "devices"

// deviceList carries the devices paired with the server, the devices every
// agent trusts. The hub sends one after the welcome, before any
// invitation, and another after each change.
type deviceList struct {
	Kind    string        `json:"kind"`
	Devices []deviceEntry `json:"devices"`
}

// deviceEntry is one paired device. ID is device_id(pk_D) in lower case
// hex. PublicKey is pk_D in standard base64.
type deviceEntry struct {
	ID        string `json:"id"`
	PublicKey string `json:"publicKey"`
}

// controlMessage is one hub message after the welcome, as the agent reads
// it: an invitation, or a device list when Kind is kindDevices. Devices is
// a pointer, so a list that is null or missing is told from an empty one.
type controlMessage struct {
	Ticket  string         `json:"ticket"`
	Kind    string         `json:"kind"`
	Devices *[]deviceEntry `json:"devices"`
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
