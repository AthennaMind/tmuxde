package machine

import (
	"context"
	"errors"
	"io"
	"sync"

	"github.com/coder/websocket"

	"tmuxde/internal/node"
	"tmuxde/internal/protocol"
	"tmuxde/internal/seal"
)

// remote is one machine behind an agent, as one browser socket sees it.
// It copies sealed frames between the socket and an agent node stream. It
// never decodes them: the keys of channel N live on the agent.
type remote struct {
	link  *link
	mu    sync.Mutex
	conns map[node.ConnID]*stream
}

var (
	_ node.Sealed      = (*remote)(nil)
	_ node.SealedFiles = (*remote)(nil)
)

// OpenSealed opens a node stream and copies every frame the agent sends to
// out. The end of the stream closes out, unless CloseSealed came first.
func (n *remote) OpenSealed(ctx context.Context, id node.ConnID, out node.FrameSink) error {
	s, err := n.link.open(ctx, "node")
	if err != nil {
		return err
	}
	n.mu.Lock()
	if n.conns[id] != nil {
		n.mu.Unlock()
		s.close()
		return errors.New("connection already open")
	}
	n.conns[id] = s
	n.mu.Unlock()
	go func() {
		select {
		case <-ctx.Done():
			s.close()
		case <-s.done:
		}
	}()
	go func() {
		defer func() {
			s.close()
			n.mu.Lock()
			live := n.conns[id] == s
			n.mu.Unlock()
			if live {
				out.Close()
			}
		}()
		for {
			typ, b, err := s.ws.Read(ctx)
			if err != nil || typ != websocket.MessageBinary || !nodeFrame(b) {
				return
			}
			if err := out.SendFrame(ctx, b); err != nil {
				return
			}
		}
	}()
	return nil
}

// nodeFrame checks only the version and channel bytes. An agent can never
// put a frame on another channel of the browser socket.
func nodeFrame(b []byte) bool {
	return len(b) >= seal.HeaderSize && b[0] == seal.Version && b[1] == byte(seal.ChannelNode)
}

// HandleSealed writes one browser frame to the agent as it is. A failed
// write ends the stream, since the agent would see a sequence gap.
func (n *remote) HandleSealed(ctx context.Context, id node.ConnID, frame []byte) error {
	n.mu.Lock()
	s := n.conns[id]
	n.mu.Unlock()
	if s == nil {
		return errors.New("connection not open")
	}
	ctx, cancel := context.WithTimeout(ctx, operationTimeout)
	defer cancel()
	if err := s.ws.Write(ctx, websocket.MessageBinary, frame); err != nil {
		s.close()
		return err
	}
	return nil
}

func (n *remote) CloseSealed(id node.ConnID) {
	n.mu.Lock()
	s := n.conns[id]
	delete(n.conns, id)
	n.mu.Unlock()
	if s != nil {
		s.close()
	}
}

func (n *remote) Done(id node.ConnID) <-chan struct{} {
	n.mu.Lock()
	defer n.mu.Unlock()
	if s := n.conns[id]; s != nil {
		return s.done
	}
	done := make(chan struct{})
	close(done)
	return done
}

// OpenSealedFile opens a file stream to the agent for one file ID. The
// stream is sealed with keys from the control link, so the file ID and
// errors stay hidden on the wire. Replies carry sealed chunks only.
func (n *remote) OpenSealedFile(ctx context.Context, fileID string) (node.SealedFile, error) {
	if !protocol.FileIDPattern.MatchString(fileID) {
		return nil, node.ErrNotFound
	}
	s, err := n.link.open(ctx, "file")
	if err != nil {
		return nil, err
	}
	ok := false
	defer func() {
		if !ok {
			s.close()
		}
	}()
	sess, err := n.link.sess.StreamSession(s.ticket)
	if err != nil {
		return nil, err
	}
	defer func() {
		if !ok {
			sess.Close()
		}
	}()
	// The request context ends the stream, so a browser that goes away
	// frees the agent side at once.
	stop := context.AfterFunc(ctx, s.close)
	defer func() {
		if !ok {
			stop()
		}
	}()
	rctx, cancel := context.WithTimeout(ctx, operationTimeout)
	defer cancel()
	if err := writeSealed(rctx, s.ws, sess, fileRequest{FileID: fileID}); err != nil {
		return nil, err
	}
	var reply fileReply
	if err := readSealed(rctx, s.ws, sess, &reply); err != nil {
		return nil, err
	}
	switch reply.Error {
	case "":
	case fileChanged:
		return nil, node.ErrFileChanged
	default:
		return nil, node.ErrNotFound
	}
	if reply.Size < seal.FileChunkOverhead {
		return nil, errors.New("invalid sealed file size")
	}
	ok = true
	return &remoteFile{stream: s, sess: sess, ctx: ctx, size: reply.Size, stop: stop}, nil
}

// remoteFile reads sealed bytes over one file stream, one request at a
// time.
type remoteFile struct {
	stream *stream
	sess   *seal.Session
	ctx    context.Context
	size   int64
	stop   func() bool

	mu sync.Mutex
}

func (f *remoteFile) Size() int64 { return f.size }

func (f *remoteFile) Close() error {
	f.stop()
	f.stream.close()
	f.sess.Close()
	return nil
}

// ReadAt splits a read at chunk borders into requests of up to
// maxFileRead bytes. The agent seals the chunks of each request in one go,
// so no chunk is split over two requests.
func (f *remoteFile) ReadAt(p []byte, off int64) (int, error) {
	if off < 0 {
		return 0, errors.New("negative offset")
	}
	if off >= f.size {
		return 0, io.EOF
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	end := min(off+int64(len(p)), f.size)
	n := 0
	for pos := off; pos < end; {
		limit := pos - pos%seal.SealedChunkSize + maxFileRead
		part := min(end, limit) - pos
		if err := f.read(p[n:n+int(part)], pos); err != nil {
			return n, err
		}
		n += int(part)
		pos += part
	}
	if n < len(p) {
		return n, io.EOF
	}
	return n, nil
}

// read asks the agent for len(p) sealed bytes at off and checks that the
// reply holds exactly that many.
func (f *remoteFile) read(p []byte, off int64) error {
	ctx, cancel := context.WithTimeout(f.ctx, operationTimeout)
	defer cancel()
	if err := writeSealed(ctx, f.stream.ws, f.sess, fileRequest{Offset: off, Length: len(p)}); err != nil {
		return err
	}
	frame, err := readBinary(ctx, f.stream.ws)
	if err != nil {
		return err
	}
	// Sealed chunks may end in zero bytes, so they are opened raw.
	b, err := f.sess.OpenRaw(frame)
	if err != nil {
		return err
	}
	if len(b) == 0 {
		return errors.New("empty file reply")
	}
	switch b[0] {
	case fileOK:
	case fileReadChanged:
		return node.ErrFileChanged
	case fileReadNotFound:
		return node.ErrNotFound
	default:
		return errors.New("agent file read failed")
	}
	if len(b)-1 != len(p) {
		return errors.New("invalid file reply length")
	}
	copy(p, b[1:])
	return nil
}
