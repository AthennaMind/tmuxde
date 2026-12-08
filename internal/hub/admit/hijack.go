package admit

import (
	"bufio"
	"net"
	"net/http"
	"time"

	"github.com/coder/websocket"
)

// HijackWriter keeps the connection that websocket.Accept hijacks. Closing
// it drops a socket at once, where a close handshake could wait seconds
// for a peer that never answers.
type HijackWriter struct {
	http.ResponseWriter
	// Conn is the hijacked connection. It is nil until Accept succeeded.
	Conn net.Conn
}

func (w *HijackWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	conn, rw, err := http.NewResponseController(w.ResponseWriter).Hijack()
	if err == nil {
		w.Conn = conn
	}
	return conn, rw, err
}

func (w *HijackWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}

// CloseWithin sends a close frame with code and reason and waits at most
// grace for the peer to answer it. Then it drops raw, the connection a
// HijackWriter kept. The library alone waits up to 5 s to write the close
// and 5 s more for the answer. Without raw the socket drops at once.
func CloseWithin(c *websocket.Conn, raw net.Conn, grace time.Duration, code websocket.StatusCode, reason string) {
	if raw == nil {
		_ = c.CloseNow()
		return
	}
	timer := time.AfterFunc(grace, func() { _ = raw.Close() })
	defer timer.Stop()
	_ = c.Close(code, reason)
}
