//go:build integration

package machine

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/hex"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"tmuxde/internal/hub/filehttp"
	"tmuxde/internal/node"
	"tmuxde/internal/protocol/client"
	"tmuxde/internal/protocol/server"
	"tmuxde/internal/seal"
)

// sealedFileHandler serves GET /file for the machines of hub, as serve
// wires it.
func sealedFileHandler(hub *Hub) *filehttp.Handler {
	return filehttp.New(filehttp.Options{
		Resolve: func(id string) (node.SealedFiles, error) {
			_, files, _, _, err := hub.Resolve(id)
			return files, err
		},
	})
}

// openSealed sends file:open on conn and waits for file:opened.
func openSealed(t *testing.T, conn *browserConn, sink messageSink, path string) *server.FileOpened {
	t.Helper()
	if err := conn.Handle(t, &client.FileOpen{Type: "file:open", Path: path}); err != nil {
		t.Fatal(err)
	}
	return receive(t, sink, "file:opened").(*server.FileOpened)
}

// fetchSealedFull gets one file ID from /file with a fresh ticket for
// machine and id. It returns the status, the body and the headers.
func fetchSealedFull(t *testing.T, site *httptest.Server, files *filehttp.Handler, machine, id, rng string) (int, []byte, http.Header) {
	t.Helper()
	ticket, _ := files.Ticket(machine, id)
	query := url.Values{"machine": {machine}, "id": {id}, "ticket": {ticket}}
	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, site.URL+filehttp.Path+"?"+query.Encode(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if rng != "" {
		req.Header.Set("Range", rng)
	}
	res, err := site.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	return res.StatusCode, body, res.Header
}

// fetchSealed is fetchSealedFull without the headers.
func fetchSealed(t *testing.T, site *httptest.Server, files *filehttp.Handler, machine, id, rng string) (int, []byte) {
	t.Helper()
	code, body, _ := fetchSealedFull(t, site, files, machine, id, rng)
	return code, body
}

// openChunks decrypts whole sealed chunks, the first of them chunk first,
// with the key from file:opened, as the browser does.
func openChunks(t *testing.T, m *server.FileOpened, sealed []byte, first int64) []byte {
	t.Helper()
	key, err := base64.StdEncoding.DecodeString(m.Key)
	if err != nil {
		t.Fatal(err)
	}
	id, err := hex.DecodeString(m.FileID)
	if err != nil {
		t.Fatal(err)
	}
	c, err := seal.NewFileCipher(key, id, m.Size)
	if err != nil {
		t.Fatal(err)
	}
	var out []byte
	for i := first; len(sealed) > 0; i++ {
		n := min(len(sealed), seal.SealedChunkSize)
		plain, err := c.OpenChunk(i, sealed[:n])
		if err != nil {
			t.Fatalf("chunk %d: %v", i, err)
		}
		out = append(out, plain...)
		sealed = sealed[n:]
	}
	return out
}

// A remote file reaches the browser through hub HTTP as sealed chunks
// only. A proxy that records every byte between agent and hub finds no
// file name, path, content, file key or file ID, and neither do the HTTP
// answers. The browser side decrypts with the key it got on N.
func TestIntegrationRemoteSealedFile(t *testing.T) {
	hub := newTestHub(t)
	files := sealedFileHandler(hub)
	mux := http.NewServeMux()
	mux.Handle("/", hub)
	mux.Handle(filehttp.Path, files)
	site := httptest.NewServer(mux)
	t.Cleanup(site.Close)
	proxy := startProxy(t, site.Listener.Addr().String())

	n, root := realNode(t)
	const nameMarker = "name-marker-7a41.mp4"
	const contentMarker = "content-marker-c93e "
	payload := bytes.Repeat([]byte(contentMarker), 30000)
	path := filepath.Join(root, nameMarker)
	if err := os.WriteFile(path, payload, 0o600); err != nil {
		t.Fatal(err)
	}
	agent, record := newAgent(t, hub, proxy.URL(), "alpha")
	paired := sealedNode(t, hub, agent, n, "alpha")
	device, key := paired.device, paired.key
	stop := connectAgent(t, hub, site, agent, record.ID)
	paired.waitDevice(t)
	remote, _, _, _, err := hub.Resolve(record.ID)
	if err != nil {
		t.Fatal(err)
	}
	conn, sink := dialDevice(t, remote, 1, device, key)
	opened := openSealed(t, conn, sink, path)
	if opened.Size != int64(len(payload)) || opened.Path != path {
		t.Fatalf("file:opened = %+v", opened)
	}
	var bodies [][]byte

	// The whole file.
	code, body, header := fetchSealedFull(t, site, files, record.ID, opened.FileID, "")
	if code != http.StatusOK || int64(len(body)) != seal.SealedFileSize(opened.Size) {
		t.Fatalf("GET = %d, %d bytes", code, len(body))
	}
	if header.Get("Content-Type") != "application/octet-stream" || header.Get("Cache-Control") != "no-store" || header.Get("Content-Disposition") != "" {
		t.Fatalf("headers %v", header)
	}
	if !bytes.Equal(openChunks(t, opened, body, 0), payload) {
		t.Fatal("decrypted file differs")
	}
	bodies = append(bodies, body)

	// A range across chunk borders. Chunk 1 lies whole inside it, sealed
	// in one read.
	chunk := seal.SealedChunkSize
	code, body = fetchSealed(t, site, files, record.ID, opened.FileID, "bytes=65000-200000")
	if code != http.StatusPartialContent || len(body) != 135001 {
		t.Fatalf("range = %d, %d bytes", code, len(body))
	}
	from := chunk - 65000
	if got := openChunks(t, opened, body[from:from+chunk], 1); !bytes.Equal(got, payload[seal.FileChunkSize:2*seal.FileChunkSize]) {
		t.Fatal("chunk 1 differs")
	}
	bodies = append(bodies, body)

	// A changed file fails until the browser opens it again.
	if err := os.WriteFile(path, append(payload, "tail"...), 0o600); err != nil {
		t.Fatal(err)
	}
	if code, _ := fetchSealed(t, site, files, record.ID, opened.FileID, ""); code != http.StatusConflict {
		t.Fatalf("changed file = %d, want 409", code)
	}
	again := openSealed(t, conn, sink, path)
	code, body = fetchSealed(t, site, files, record.ID, again.FileID, "")
	if code != http.StatusOK || !bytes.Equal(openChunks(t, again, body, 0), append(payload, "tail"...)) {
		t.Fatalf("reopened = %d", code)
	}
	bodies = append(bodies, body)

	// file:close ends the ID.
	if err := conn.Handle(t, &client.FileClose{Type: "file:close", FileID: again.FileID}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		code, _ := fetchSealed(t, site, files, record.ID, again.FileID, "")
		return code == http.StatusNotFound
	})
	if conn.rawContains(nameMarker) || conn.rawContains(contentMarker) {
		t.Fatal("browser frames carried plaintext")
	}

	stop()
	waitFor(t, func() bool { return !linked(hub, record.ID) })
	proxy.close()

	markers := []string{nameMarker, contentMarker, root, opened.Key, again.Key, opened.FileID, again.FileID}
	for i, body := range bodies {
		for _, marker := range markers {
			if bytes.Contains(body, []byte(marker)) {
				t.Fatalf("HTTP body %d holds %q", i, marker)
			}
		}
	}
	proxy.mu.Lock()
	conns := proxy.conns
	proxy.mu.Unlock()
	var streams, frames int
	for _, rec := range conns {
		upHead, upBody := splitHTTP(rec.up.Bytes())
		_, downBody := splitHTTP(rec.down.Bytes())
		request, err := http.ReadRequest(bufio.NewReader(strings.NewReader(upHead + "\r\n\r\n")))
		if err != nil {
			t.Fatalf("recorded request: %v", err)
		}
		if request.URL.Path == StreamPath {
			streams++
		}
		for _, side := range []struct {
			name string
			raw  []byte
			msgs []wsMessage
		}{
			{"agent to hub", rec.up.Bytes(), wsMessages(upBody)},
			{"hub to agent", rec.down.Bytes(), wsMessages(downBody)},
		} {
			for _, marker := range markers {
				if bytes.Contains(side.raw, []byte(marker)) {
					t.Fatalf("%s %s: raw bytes hold %q", request.URL.Path, side.name, marker)
				}
			}
			for _, m := range side.msgs {
				if m.opcode >= 8 {
					continue
				}
				// Node frames on N, the control link on C, file streams on
				// the stream channel. Nothing else.
				if m.opcode != 2 || len(m.payload) < seal.HeaderSize || m.payload[0] != seal.Version || m.payload[1] < 1 || m.payload[1] > 3 {
					t.Fatalf("%s %s: unsealed message, opcode %d, %d bytes", request.URL.Path, side.name, m.opcode, len(m.payload))
				}
				frames++
			}
		}
	}
	// One node stream, and one file stream for each /file request.
	if streams < 5 || frames < 20 {
		t.Fatalf("recorded %d streams, %d sealed frames", streams, frames)
	}
}
