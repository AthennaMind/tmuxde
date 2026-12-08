//go:build integration

package e2e

import (
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"
	"testing"

	"tmuxde/internal/node/local"
	"tmuxde/internal/protocol/server"
	"tmuxde/internal/seal"
)

// ticket asks the hub for a /file ticket to one file ID on channel H.
func (c *client) ticket(requestID, machine, fileID string) *server.HubOutcome {
	c.t.Helper()
	c.send(frame(c.t, map[string]any{"type": "hub:request", "requestId": requestID, "op": "file:ticket", "machine": machine, "fileId": fileID}))
	res := expect(c, waitLimit, "hub:result "+requestID, func(m *server.HubResult) bool { return m.RequestID == requestID })
	if !res.OK || res.Result == nil || res.Result.Ticket == "" || res.Result.Expires <= 0 {
		c.t.Fatalf("%s: file:ticket = %+v", c.name, res)
	}
	return res.Result
}

// openFile sends file:open and waits for file:opened.
func (c *client) openFile(path string) *server.FileOpened {
	c.t.Helper()
	c.send(frame(c.t, map[string]any{"type": "file:open", "path": path}))
	return expect(c, waitLimit, "file:opened", func(m *server.FileOpened) bool { return m.Path == path })
}

// decrypt opens whole sealed chunks from chunk first on, as the browser
// does with the key from file:opened.
func decrypt(t *testing.T, m *server.FileOpened, sealed []byte, first int64) []byte {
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

// TestIntegrationFileDownload opens a local file on N, gets a ticket on H
// and reads the sealed chunks from GET /file on the same server. The hub
// sees the file ID only. The test decrypts with the key from N.
func TestIntegrationFileDownload(t *testing.T) {
	t.Parallel()
	s := newStack(t, false)
	data := make([]byte, 2*seal.FileChunkSize+77)
	if _, err := rand.Read(data); err != nil {
		t.Fatal(err)
	}
	const name = "pic-name-marker-41c2.png"
	img := filepath.Join(s.home, name)
	mustWrite(t, img, string(data), 0o644)
	mustMkdir(t, filepath.Join(s.home, ".ssh"))
	mustWrite(t, filepath.Join(s.home, ".ssh", "id_rsa"), "KEY", 0o600)
	outside := t.TempDir()
	mustWrite(t, filepath.Join(outside, "x.png"), "OUT", 0o644)

	c := s.dial("download")
	c.auth()
	opened := c.openFile(img)
	if opened.Size != int64(len(data)) || opened.ChunkSize != seal.FileChunkSize {
		t.Fatalf("file:opened = %+v", opened)
	}
	tk := c.ticket("t1", "local", opened.FileID)

	httpClient := &http.Client{Transport: &http.Transport{}, Timeout: waitLimit}
	t.Cleanup(httpClient.CloseIdleConnections)
	var bodies [][]byte
	get := func(query url.Values, rng string) (int, http.Header, []byte) {
		t.Helper()
		req, err := http.NewRequest(http.MethodGet, s.base+"/file?"+query.Encode(), nil)
		if err != nil {
			t.Fatal(err)
		}
		if rng != "" {
			req.Header.Set("Range", rng)
		}
		resp, err := httpClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		body, err := io.ReadAll(resp.Body)
		bodies = append(bodies, body)
		if err != nil {
			// A file closed while its body streams ends the body early.
			// Status 0 fails every exact check.
			return 0, resp.Header, body
		}
		return resp.StatusCode, resp.Header, body
	}
	query := func(machine, id, ticket string) url.Values {
		return url.Values{"machine": {machine}, "id": {id}, "ticket": {ticket}}
	}

	code, hdr, body := get(query("local", opened.FileID, tk.Ticket), "")
	if code != http.StatusOK || int64(len(body)) != seal.SealedFileSize(opened.Size) {
		t.Fatalf("GET = %d, %d bytes", code, len(body))
	}
	if hdr.Get("Content-Type") != "application/octet-stream" || hdr.Get("Cache-Control") != "no-store" ||
		hdr.Get("Accept-Ranges") != "bytes" || hdr.Get("Content-Disposition") != "" {
		t.Fatalf("headers %v", hdr)
	}
	if !bytes.Equal(decrypt(t, opened, body, 0), data) {
		t.Fatal("decrypted file differs")
	}
	// Chunk 1 by range, as the service worker asks.
	code, hdr, body = get(query("local", opened.FileID, tk.Ticket), "bytes=65564-131127")
	if want := fmt.Sprintf("bytes 65564-131127/%d", seal.SealedFileSize(opened.Size)); code != http.StatusPartialContent || hdr.Get("Content-Range") != want {
		t.Fatalf("range = %d %q", code, hdr.Get("Content-Range"))
	}
	if !bytes.Equal(decrypt(t, opened, body, 1), data[seal.FileChunkSize:2*seal.FileChunkSize]) {
		t.Fatal("chunk 1 differs")
	}

	unknown := c.ticket("t3", "local", strings.Repeat("0", 32))
	for _, tt := range []struct {
		name  string
		query url.Values
		code  int
		body  string
	}{
		{"no ticket", url.Values{"machine": {"local"}, "id": {opened.FileID}}, http.StatusForbidden, "Forbidden"},
		{"bad ticket", query("local", opened.FileID, "AAAA"), http.StatusForbidden, "Forbidden"},
		{"other machine", query("laptop", opened.FileID, tk.Ticket), http.StatusForbidden, "Forbidden"},
		{"path", url.Values{"machine": {"local"}, "id": {opened.FileID}, "ticket": {tk.Ticket}, "path": {img}}, http.StatusBadRequest, "Invalid request"},
		{"bad id", query("local", "x", tk.Ticket), http.StatusForbidden, "Forbidden"},
		{"other file", query("local", strings.Repeat("0", 32), tk.Ticket), http.StatusForbidden, "Forbidden"},
		{"unknown id", query("local", strings.Repeat("0", 32), unknown.Ticket), http.StatusNotFound, "File not found"},
	} {
		if code, _, body := get(tt.query, ""); code != tt.code || string(body) != tt.body {
			t.Errorf("%s: GET = %d %q, want %d %q", tt.name, code, body, tt.code, tt.body)
		}
	}
	// A ticket for an offline machine opens nothing.
	other := c.ticket("t2", "laptop", opened.FileID)
	if code, _, body := get(query("laptop", opened.FileID, other.Ticket), ""); code != http.StatusServiceUnavailable {
		t.Errorf("offline machine: GET = %d %q", code, body)
	}

	// The node checks the path. Refusals hold no path.
	for _, tt := range []struct {
		name, path, code, text string
	}{
		{"credential dir", filepath.Join(s.home, ".ssh", "id_rsa"), local.CodeAccessDenied, "Path outside allowed directories"},
		{"outside", filepath.Join(outside, "x.png"), local.CodeAccessDenied, "Path outside allowed directories"},
		{"directory", s.home, "HANDLER_ERROR", "Not a file"},
		{"missing", filepath.Join(s.home, "absent.png"), "HANDLER_ERROR", "No such file or directory"},
	} {
		c.send(frame(t, map[string]any{"type": "file:open", "path": tt.path}))
		c.expectError(tt.code, tt.text)
	}

	// file:close ends the ID. So does the end of the socket.
	c.send(frame(t, map[string]any{"type": "file:close", "fileId": opened.FileID}))
	second := c.openFile(img)
	if code, _, _ := get(query("local", opened.FileID, tk.Ticket), ""); code != http.StatusNotFound {
		t.Errorf("closed file = %d, want 404", code)
	}
	// The first ticket opens only the first file ID.
	if code, _, _ := get(query("local", second.FileID, tk.Ticket), "bytes=0-27"); code != http.StatusForbidden {
		t.Errorf("second file with first ticket = %d, want 403", code)
	}
	tk2 := c.ticket("t4", "local", second.FileID)
	if code, _, _ := get(query("local", second.FileID, tk2.Ticket), "bytes=0-27"); code != http.StatusPartialContent {
		t.Errorf("open file = %d, want 206", code)
	}
	c.ws.Close()
	if err := c.closed(); err == nil {
		t.Fatal("socket did not close")
	}
	eventually(t, "file ID released", func() bool {
		code, _, _ := get(query("local", second.FileID, tk2.Ticket), "bytes=0-27")
		return code == http.StatusNotFound
	})
	// Without a service worker the virtual media path is a 404.
	resp, err := httpClient.Get(s.base + "/_sealed/" + second.FileID + "/" + name)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Errorf("/_sealed/ = %d, want 404", resp.StatusCode)
	}

	// Neither HTTP answers nor hub logs hold the name, the plaintext or the
	// key. Logs hold no file ID or ticket either.
	for i, body := range bodies {
		for _, marker := range []string{name, opened.Key, second.Key, string(data[:32])} {
			if bytes.Contains(body, []byte(marker)) {
				t.Fatalf("HTTP body %d holds %q", i, marker)
			}
		}
	}
	logs := s.hubLogs.String()
	for _, marker := range []string{name, opened.FileID, second.FileID, opened.Key, tk.Ticket, tk2.Ticket, other.Ticket, unknown.Ticket} {
		if strings.Contains(logs, marker) {
			t.Errorf("hub log holds %q", marker)
		}
	}
}
