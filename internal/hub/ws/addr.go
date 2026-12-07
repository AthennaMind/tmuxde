package ws

import (
	"bufio"
	"net"
	"net/http"
)

// hijackWriter keeps the connection that websocket.Accept hijacks. Closing
// it drops a socket at once, where a close handshake could wait seconds
// for a peer that never answers.
type hijackWriter struct {
	http.ResponseWriter
	conn net.Conn
}

func (w *hijackWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	conn, rw, err := http.NewResponseController(w.ResponseWriter).Hijack()
	if err == nil {
		w.conn = conn
	}
	return conn, rw, err
}

func (w *hijackWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}
