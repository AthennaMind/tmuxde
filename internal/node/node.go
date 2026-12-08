// Package node is the machine side of tmuxde: tmux, ptys, the session
// monitor, files, repositories and path guards for one machine.
//
// Browsers reach a node on sealed channel N. The hub copies N frames to a
// Sealed endpoint and never decodes them. internal/node/sealed is that
// endpoint: it runs the device and pair handshakes, opens each frame and
// passes the decoded client message to the Node interface. Server messages
// come out through a bounded Sink and leave sealed. A node never sees HTTP
// requests, origins or tokens. It checks every path against its own guards
// and never trusts the hub for paths.
//
// Local nodes run beside the hub behind their own sealed endpoint. Remote
// nodes run it inside the agent, and the hub copies frames over the agent
// link. Neither transport assumes shared message state.
//
// Downloads work the same way. A browser opens a file with file:open on N
// and gets a random file ID and key. The hub then reads sealed chunks by
// that ID through SealedFiles. It has no way to read a file by path.
package node

import (
	"context"
	"errors"
	"io"
	"io/fs"

	"tmuxde/internal/protocol/client"
	"tmuxde/internal/protocol/server"
)

// ConnID names one browser connection. The hub assigns it.
type ConnID uint64

// Node is the one interface between hub and node.
type Node interface {
	// Open starts a connection. Every server message for it, replies and
	// broadcasts alike, goes to out until Close returns.
	Open(ctx context.Context, id ConnID, out Sink) error
	// Handle processes one client message for an open connection. Hub
	// owned types, such as ping, dictation and hub:request, never reach it.
	Handle(ctx context.Context, id ConnID, msg client.Message) error
	// Close ends a connection and releases its pty, watchers and state.
	Close(id ConnID)
}

// Sink takes server messages for one connection. It is bounded, so a slow
// browser slows the node down instead of growing memory.
type Sink interface {
	// Send queues msg. It blocks while the queue is full and returns
	// ctx.Err() when ctx ends first, or an error once the connection is
	// gone. A pty reader that blocks here stops reading, which is the
	// output backpressure.
	Send(ctx context.Context, msg server.Message) error
}

// FrameSink carries sealed frames from a node endpoint to one browser socket.
type FrameSink interface {
	// SendFrame writes one whole N frame. Ownership of frame passes to the
	// sink.
	SendFrame(ctx context.Context, frame []byte) error
	// Close asks the hub to drop the socket. The endpoint calls it for a
	// revoked device, a fatal handshake error or the end of a stream.
	Close()
}

// Sealed is a node endpoint that speaks channel N itself. The hub copies
// frames to it without decoding them.
type Sealed interface {
	// OpenSealed starts a connection. Every frame for it goes to out.
	OpenSealed(ctx context.Context, id ConnID, out FrameSink) error
	// HandleSealed takes one frame from the browser. The hub calls it
	// serially per id, in arrival order.
	HandleSealed(ctx context.Context, id ConnID, frame []byte) error
	// CloseSealed ends a connection and releases its state.
	CloseSealed(id ConnID)
}

// Stopper is a node that can stop the work of a connection at once. The
// sealed endpoint calls it when a device is revoked, before the hub has
// closed the socket.
type Stopper interface {
	// StopConn cancels connection id without waiting. Work the node took
	// but has not started never runs. Close still has to follow.
	StopConn(id ConnID)
}

// File is an open regular file. The node applies its path guards before it
// opens anything.
type File interface {
	io.ReadSeekCloser
	Stat() (fs.FileInfo, error)
}

// FileOpener opens files by path inside a node. The sealed endpoint uses
// it on its inner node for file:open. The hub never gets one: it reads
// files only by file ID, through SealedFiles.
type FileOpener interface {
	// OpenFile checks the path against the guards and opens it read only.
	// It returns ErrDenied, ErrNotFile or ErrNotFound.
	OpenFile(ctx context.Context, path string) (File, error)
}

// SealedFiles serves the files browsers opened with file:open, as sealed
// bytes. The hub serves GET /file through it. It knows a file only by its
// random ID and never sees the path, the name, the key or the plaintext.
type SealedFiles interface {
	// OpenSealedFile looks up an open file. It returns ErrNotFound for an
	// ID no live connection holds and ErrFileChanged when the file changed
	// since file:open.
	OpenSealedFile(ctx context.Context, fileID string) (SealedFile, error)
}

// SealedFile is one open file as sealed bytes: chunk after chunk in the
// file chunk format of internal/seal.
type SealedFile interface {
	// Size is the sealed size: the plaintext size plus 28 bytes per chunk.
	Size() int64
	// ReadAt reads sealed bytes. Every call seals the chunks it touches
	// again, each with a fresh random nonce. Bytes of one chunk from two
	// calls do not fit together, so read whole chunks. It returns
	// ErrFileChanged once the file changed since file:open.
	ReadAt(p []byte, off int64) (int, error)
	// Close releases this reader. The file stays open for its connection.
	Close() error
}

// Sentinel errors for OpenFile and OpenSealedFile.
var (
	// ErrDenied means the path is outside every allowed root or inside a
	// denied one.
	ErrDenied = errors.New("access denied")
	// ErrNotFile means the path exists but is not a regular file.
	ErrNotFile = errors.New("not a file")
	// ErrNotFound means the path does not exist, or no live connection
	// holds the file ID.
	ErrNotFound = errors.New("file not found")
	// ErrFileChanged means the file changed since file:open: its size,
	// its modification time or the file itself. The browser opens the file
	// again.
	ErrFileChanged = errors.New("file changed since it was opened")
)
