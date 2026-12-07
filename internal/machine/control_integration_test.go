//go:build integration

package machine

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// recordingProxy sits between agent and hub as a plain TCP relay. It keeps
// every byte in both directions, per connection, so a test can decode the
// WebSocket frames on the wire.
type recordingProxy struct {
	ln     net.Listener
	target string
	wg     sync.WaitGroup
	mu     sync.Mutex
	conns  []*recorded
	open   []net.Conn
}

// recorded is one TCP connection: what the agent sent and what it got.
type recorded struct {
	up, down bytes.Buffer
}

func startProxy(t *testing.T, target string) *recordingProxy {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	p := &recordingProxy{ln: ln, target: target}
	p.wg.Add(1)
	go p.serve()
	return p
}

func (p *recordingProxy) URL() string { return "http://" + p.ln.Addr().String() }

func (p *recordingProxy) serve() {
	defer p.wg.Done()
	for {
		client, err := p.ln.Accept()
		if err != nil {
			return
		}
		server, err := net.Dial("tcp", p.target)
		if err != nil {
			client.Close()
			continue
		}
		rec := &recorded{}
		p.mu.Lock()
		p.conns = append(p.conns, rec)
		p.open = append(p.open, client, server)
		p.mu.Unlock()
		p.wg.Add(2)
		// Each buffer has one writer. Readers wait for close.
		pipe := func(dst, src net.Conn, keep *bytes.Buffer) {
			defer p.wg.Done()
			_, _ = io.Copy(io.MultiWriter(dst, keep), src)
			dst.Close()
			src.Close()
		}
		go pipe(server, client, &rec.up)
		go pipe(client, server, &rec.down)
	}
}

// close stops the proxy and waits until every relay ended. Relays still
// open after a grace period are cut.
func (p *recordingProxy) close() {
	p.ln.Close()
	done := make(chan struct{})
	go func() {
		p.wg.Wait()
		close(done)
	}()
	select {
	case <-done:
		return
	case <-time.After(5 * time.Second):
	}
	p.mu.Lock()
	for _, c := range p.open {
		c.Close()
	}
	p.mu.Unlock()
	<-done
}

// wsMessage is one WebSocket message decoded from the wire. Client frames
// are unmasked, so payloads are what the endpoints wrote.
type wsMessage struct {
	opcode  byte
	payload []byte
}

// splitHTTP returns the HTTP head and the bytes after it.
func splitHTTP(b []byte) (string, []byte) {
	head, rest, ok := bytes.Cut(b, []byte("\r\n\r\n"))
	if !ok {
		return string(b), nil
	}
	return string(head), rest
}

// wsMessages decodes WebSocket frames. Continuation frames join their
// message. A frame cut off by a closed connection ends the list.
func wsMessages(b []byte) []wsMessage {
	var out []wsMessage
	var cur *wsMessage
	for len(b) >= 2 {
		fin, op := b[0]&0x80 != 0, b[0]&0x0f
		masked, n, i := b[1]&0x80 != 0, uint64(b[1]&0x7f), 2
		switch n {
		case 126:
			if len(b) < 4 {
				return out
			}
			n, i = uint64(binary.BigEndian.Uint16(b[2:4])), 4
		case 127:
			if len(b) < 10 {
				return out
			}
			n, i = binary.BigEndian.Uint64(b[2:10]), 10
		}
		var mask []byte
		if masked {
			if len(b) < i+4 {
				return out
			}
			mask, i = b[i:i+4], i+4
		}
		if uint64(len(b)-i) < n {
			return out
		}
		payload := bytes.Clone(b[i : i+int(n)])
		for j := range payload {
			if masked {
				payload[j] ^= mask[j%4]
			}
		}
		b = b[i+int(n):]
		switch {
		case op >= 8:
			out = append(out, wsMessage{opcode: op, payload: payload})
		case op == 0 && cur != nil:
			cur.payload = append(cur.payload, payload...)
		default:
			cur = &wsMessage{opcode: op, payload: payload}
		}
		if fin && op < 8 && cur != nil {
			out = append(out, *cur)
			cur = nil
		}
	}
	return out
}

// The control link and update streams carry no plaintext: not the agent
// token, not the hostname from the hello and not the update archive. A
// proxy that records and unmasks every frame finds only sealed frames.
func TestIntegrationControlLinkRecordedProxy(t *testing.T) {
	hub := newTestHub(t)
	site := httptest.NewServer(hub)
	t.Cleanup(site.Close)
	proxy := startProxy(t, site.Listener.Addr().String())
	const hostMarker = "host-marker-5c1f"
	const archiveMarker = "archive-marker-9d27 "
	a, record := newAgent(t, hub, proxy.URL(), hostMarker)
	fixture := &updateFixture{}
	updateAgent(t, a, fixture)
	stop := connectAgent(t, hub, site, a, record.ID)
	infos, err := hub.List()
	if err != nil || len(infos) != 1 || infos[0].Hostname != hostMarker {
		t.Fatalf("inventory = %+v, %v", infos, err)
	}
	updateRoundTrip(t, hub, fixture, testArchive(archiveMarker))
	stop()
	waitFor(t, func() bool { return !linked(hub, record.ID) })
	proxy.close()

	markers := []string{a.Token, hostMarker, archiveMarker}
	proxy.mu.Lock()
	conns := proxy.conns
	proxy.mu.Unlock()
	var control, streams, sealed int
	for _, conn := range conns {
		upHead, upBody := splitHTTP(conn.up.Bytes())
		downHead, downBody := splitHTTP(conn.down.Bytes())
		request, err := http.ReadRequest(bufio.NewReader(strings.NewReader(upHead + "\r\n\r\n")))
		if err != nil {
			t.Fatalf("recorded request: %v", err)
		}
		if request.Header.Get("Authorization") != "" {
			t.Fatal("agent sent a bearer")
		}
		switch request.URL.Path {
		case AgentPath:
			control++
			if request.Header.Get(ticketHeader) != "" {
				t.Fatal("control upgrade carries a ticket")
			}
		case StreamPath:
			streams++
			if !validTicket(request.Header.Get(ticketHeader)) {
				t.Fatal("stream upgrade without its ticket")
			}
		default:
			t.Fatalf("unexpected request %s", request.URL.Path)
		}
		if !strings.HasPrefix(downHead, "HTTP/1.1 101") {
			t.Fatalf("upgrade answered %q", strings.SplitN(downHead, "\r\n", 2)[0])
		}
		for _, side := range []struct {
			name string
			raw  []byte
			msgs []wsMessage
		}{
			{"agent to hub", conn.up.Bytes(), wsMessages(upBody)},
			{"hub to agent", conn.down.Bytes(), wsMessages(downBody)},
		} {
			for _, marker := range markers {
				if bytes.Contains(side.raw, []byte(marker)) {
					t.Fatalf("%s %s: raw bytes hold %q", request.URL.Path, side.name, marker)
				}
			}
			for _, m := range side.msgs {
				for _, marker := range markers {
					if bytes.Contains(m.payload, []byte(marker)) {
						t.Fatalf("%s %s: frame holds %q", request.URL.Path, side.name, marker)
					}
				}
				if m.opcode >= 8 {
					continue
				}
				// Every data message is one seal frame of version 2 on the
				// control channel or an update stream channel.
				if m.opcode != 2 || len(m.payload) < 11 || m.payload[0] != 2 || (m.payload[1] != 2 && m.payload[1] != 3) {
					t.Fatalf("%s %s: unsealed message, opcode %d, %d bytes", request.URL.Path, side.name, m.opcode, len(m.payload))
				}
				sealed++
			}
		}
	}
	// One control link, and one update stream for each of status, apply
	// and stage.
	if control != 1 || streams != 3 || sealed < 10 {
		t.Fatalf("recorded %d control links, %d streams, %d sealed frames", control, streams, sealed)
	}
	if got := fixture.staged(); len(got) == 0 {
		t.Fatal("archive did not cross the proxy")
	}
}

// A plaintext marker in a frame the proxy records is found. This keeps
// the proxy test honest about unmasking and framing.
func TestIntegrationRecordedProxyFindsPlaintext(t *testing.T) {
	mux := http.NewServeMux()
	marker := "plain-marker-2b8e"
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		c, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer c.CloseNow()
		typ, b, err := c.Read(r.Context())
		if err == nil {
			_ = c.Write(r.Context(), typ, b)
		}
		_, _, _ = c.Read(r.Context())
	})
	site := httptest.NewServer(mux)
	t.Cleanup(site.Close)
	proxy := startProxy(t, site.Listener.Addr().String())
	ctx := t.Context()
	c, resp, err := websocket.Dial(ctx, "ws://"+proxy.ln.Addr().String()+"/", nil)
	if err != nil {
		t.Fatal(err)
	}
	if resp.Body != nil {
		resp.Body.Close()
	}
	if err := c.Write(ctx, websocket.MessageText, []byte(marker)); err != nil {
		t.Fatal(err)
	}
	if _, b, err := c.Read(ctx); err != nil || string(b) != marker {
		t.Fatalf("echo %q, %v", b, err)
	}
	c.CloseNow()
	proxy.close()
	if len(proxy.conns) != 1 {
		t.Fatalf("recorded %d connections", len(proxy.conns))
	}
	conn := proxy.conns[0]
	_, upBody := splitHTTP(conn.up.Bytes())
	_, downBody := splitHTTP(conn.down.Bytes())
	if bytes.Contains(conn.up.Bytes(), []byte(marker)) {
		t.Fatal("client frames were not masked")
	}
	found := 0
	for _, body := range [][]byte{upBody, downBody} {
		for _, m := range wsMessages(body) {
			if m.opcode == 1 && string(m.payload) == marker {
				found++
			}
		}
	}
	if found != 2 {
		t.Fatal("proxy did not decode the marker in both directions")
	}
}
