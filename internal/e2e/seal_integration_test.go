//go:build integration

package e2e

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/coder/websocket"

	"tmuxde/internal/protocol/server"
	"tmuxde/internal/seal"
)

// recorded is one WebSocket message the proxy saw.
type recorded struct {
	toHub bool
	typ   websocket.MessageType
	data  []byte
}

// recordingProxy sits between browser and hub, as Caddy or any TLS
// terminator does in production, and keeps every message it copies.
type recordingProxy struct {
	url string

	mu     sync.Mutex
	frames []recorded
}

func newRecordingProxy(t *testing.T, upstream string) *recordingProxy {
	t.Helper()
	p := &recordingProxy{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		in, err := websocket.Accept(w, r, &websocket.AcceptOptions{
			InsecureSkipVerify: true,
			CompressionMode:    websocket.CompressionDisabled,
		})
		if err != nil {
			return
		}
		defer in.CloseNow()
		in.SetReadLimit(clientReadLimit)
		target := upstream
		if r.URL.RawQuery != "" {
			target += "?" + r.URL.RawQuery
		}
		out, _, err := websocket.Dial(r.Context(), target, &websocket.DialOptions{
			HTTPHeader: http.Header{"Origin": r.Header.Values("Origin")},
		})
		if err != nil {
			in.Close(websocket.StatusInternalError, "upstream")
			return
		}
		defer out.CloseNow()
		out.SetReadLimit(clientReadLimit)
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		done := make(chan struct{}, 2)
		go func() { p.pipe(ctx, in, out, true); done <- struct{}{} }()
		go func() { p.pipe(ctx, out, in, false); done <- struct{}{} }()
		<-done
	}))
	t.Cleanup(srv.Close)
	p.url = "ws" + strings.TrimPrefix(srv.URL, "http") + "/_relay"
	return p
}

// pipe copies messages from src to dst until one side ends, then passes
// the close on.
func (p *recordingProxy) pipe(ctx context.Context, src, dst *websocket.Conn, toHub bool) {
	for {
		typ, data, err := src.Read(ctx)
		if err != nil {
			var ce websocket.CloseError
			if errors.As(err, &ce) {
				dst.Close(ce.Code, ce.Reason)
			} else {
				dst.CloseNow()
			}
			return
		}
		p.mu.Lock()
		p.frames = append(p.frames, recorded{toHub: toHub, typ: typ, data: bytes.Clone(data)})
		p.mu.Unlock()
		if err := dst.Write(ctx, typ, data); err != nil {
			src.CloseNow()
			return
		}
	}
}

func (p *recordingProxy) recorded() []recorded {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]recorded(nil), p.frames...)
}

func marker(t *testing.T, prefix string) string {
	t.Helper()
	b := make([]byte, 12)
	if _, err := rand.Read(b); err != nil {
		t.Fatal(err)
	}
	return prefix + hex.EncodeToString(b)
}

// TestIntegrationSealedWire runs a terminal and file session through a
// recording proxy. Random markers go into terminal input, pane output, a
// file name and file content. None of them may show up in any frame the
// proxy saw or in anything the hub logged. Every frame must be binary.
func TestIntegrationSealedWire(t *testing.T) {
	t.Parallel()
	s := newStack(t, false)
	proxy := newRecordingProxy(t, s.url)

	typed := marker(t, "typed")
	headPart, tailPart := marker(t, "head"), marker(t, "tail")
	echoed := headPart + tailPart
	fileName := marker(t, "name") + ".txt"
	content := marker(t, "content")
	markers := []string{typed, headPart, tailPart, echoed, fileName, content}

	a := s.dialURL("a", proxy.url)
	a.auth()

	a.send(`{"type":"session:create","name":"wire"}`)
	expect(a, waitLimit, "session:created", func(m *server.SessionCreated) bool { return m.Session.Name == "wire" })
	a.send(`{"type":"session:attach","name":"wire","size":{"cols":120,"rows":30}}`)
	expect(a, waitLimit, "session:attached", func(m *server.SessionAttached) bool { return m.Name == "wire" })
	// Input sent before the shell runs can be lost under load. Wait for
	// the first output and the attached client, as the plain e2e test does.
	expect(a, waitLimit, "terminal:output after the attach", func(*server.TerminalOutput) bool { return true })
	s.tmux.waitTmux("session_attached of wire", "1", func() string { return s.tmux.attachedClients("wire") })

	// The typed marker comes back as pane echo. The joined marker exists
	// only in pane output, since the shell joins the two halves. Both can
	// arrive in one frame, and a wait moves past the frame it matched, so
	// one wait covers both.
	a.send(`{"type":"terminal:input","data":": ` + typed + `; printf ` + headPart + `%s` + tailPart + `\r"}`)
	a.waitOutput(echoed)

	path := filepath.Join(s.home, fileName)
	a.send(frame(t, map[string]any{"type": "file:create", "path": path, "content": content}))
	opResult(a, "create", path, "")
	a.send(frame(t, map[string]any{"type": "file:read", "path": path}))
	got := expect(a, waitLimit, "file:content", func(m *server.FileContent) bool { return m.Path == path })
	if got.Content != content {
		t.Fatalf("file:content = %q, want %q", got.Content, content)
	}
	a.send(frame(t, map[string]any{"type": "file:list", "path": s.home}))
	list := expect(a, waitLimit, "file:list", func(m *server.FileList) bool { return m.Path == s.home })
	found := false
	for _, e := range list.Entries {
		found = found || e.Name == fileName
	}
	if !found {
		t.Fatalf("file:list of home has no %s", fileName)
	}
	a.ping(1)
	expect(a, waitLimit, "pong", func(*server.Pong) bool { return true })

	frames := proxy.recorded()
	var toHub, fromHub int
	for i, f := range frames {
		if f.typ != websocket.MessageBinary {
			t.Fatalf("frame %d is a text frame: %q", i, f.data)
		}
		h, _, err := seal.ParseFrame(f.data)
		if err != nil {
			t.Fatalf("frame %d does not parse: %v", i, err)
		}
		if h.Kind == seal.KindAlert {
			t.Fatalf("frame %d is an alert on channel %s", i, h.Channel)
		}
		if f.toHub {
			toHub++
		} else {
			fromHub++
		}
		for _, m := range markers {
			if bytes.Contains(f.data, []byte(m)) {
				t.Fatalf("frame %d (to hub %v, channel %s, %s) carries marker %q in plaintext", i, f.toHub, h.Channel, h.Kind, m)
			}
		}
	}
	if toHub < 8 || fromHub < 8 {
		t.Fatalf("proxy saw %d frames to the hub and %d back, want a full session", toHub, fromHub)
	}
	logs := s.hubLogs.String()
	if logs == "" {
		t.Fatal("hub logged nothing, so the log check proves nothing")
	}
	for _, m := range markers {
		if strings.Contains(logs, m) {
			t.Fatalf("hub log carries marker %q", m)
		}
	}
}

// ping sends a ping on H.
func (c *client) ping(ts int) {
	c.t.Helper()
	c.send(frame(c.t, map[string]any{"type": "ping", "timestamp": ts}))
}
