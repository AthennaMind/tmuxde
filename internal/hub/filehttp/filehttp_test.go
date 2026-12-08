package filehttp

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"tmuxde/internal/node"
	"tmuxde/internal/protocol"
	"tmuxde/internal/protocol/client"
	"tmuxde/internal/seal"
)

const (
	fileID      = "9f86d081884c7d659a2feaa0c55ad015"
	changedID   = "00000000000000000000000000000001"
	brokenID    = "00000000000000000000000000000002"
	midStreamID = "00000000000000000000000000000003"
)

// syncBuffer is a log sink that is safe across the server goroutine and
// the test.
type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// fakeFile is a sealed file with fixed bytes. It records every read and
// fails reads that do not start on a chunk border, since a real node seals
// a chunk again on every read.
type fakeFile struct {
	t      *testing.T
	data   []byte
	failAt int64 // a read at or past failAt fails, unless negative

	mu    sync.Mutex
	reads [][2]int64
}

func (f *fakeFile) Size() int64 { return int64(len(f.data)) }

func (f *fakeFile) Close() error { return nil }

func (f *fakeFile) ReadAt(p []byte, off int64) (int, error) {
	f.mu.Lock()
	f.reads = append(f.reads, [2]int64{off, int64(len(p))})
	f.mu.Unlock()
	if off%seal.SealedChunkSize != 0 {
		f.t.Errorf("read at %d is not on a chunk border", off)
	}
	if end := off + int64(len(p)); end != f.Size() && len(p)%seal.SealedChunkSize != 0 {
		f.t.Errorf("read of %d bytes at %d ends inside a chunk", len(p), off)
	}
	if f.failAt >= 0 && off >= f.failAt {
		return 0, errors.New("disk gone")
	}
	if off >= f.Size() {
		return 0, io.EOF
	}
	n := copy(p, f.data[off:])
	if n < len(p) {
		return n, io.EOF
	}
	return n, nil
}

// fakeMachine serves the files of one machine.
type fakeMachine struct {
	files map[string]*fakeFile
}

func (m *fakeMachine) OpenSealedFile(_ context.Context, id string) (node.SealedFile, error) {
	switch id {
	case changedID:
		return nil, node.ErrFileChanged
	case brokenID:
		return nil, errors.New("agent stream timeout")
	}
	f := m.files[id]
	if f == nil {
		return nil, node.ErrNotFound
	}
	return f, nil
}

type fixture struct {
	t      *testing.T
	h      *Handler
	srv    *httptest.Server
	file   *fakeFile
	logs   *syncBuffer
	now    time.Time
	nowMu  sync.Mutex
	client *http.Client
}

func (fx *fixture) clock() time.Time {
	fx.nowMu.Lock()
	defer fx.nowMu.Unlock()
	return fx.now
}

func (fx *fixture) advance(d time.Duration) {
	fx.nowMu.Lock()
	defer fx.nowMu.Unlock()
	fx.now = fx.now.Add(d)
}

// newFixture serves machine "local" with one file of three chunks and a
// short tail. Machine "laptop" is offline.
func newFixture(t *testing.T) *fixture {
	t.Helper()
	data := make([]byte, 3*seal.SealedChunkSize+100)
	if _, err := rand.Read(data); err != nil {
		t.Fatal(err)
	}
	file := &fakeFile{t: t, data: data, failAt: -1}
	big := &fakeFile{t: t, data: make([]byte, 20*seal.SealedChunkSize+5), failAt: 2 * seal.SealedChunkSize * readChunks}
	machine := &fakeMachine{files: map[string]*fakeFile{fileID: file, midStreamID: big}}
	fx := &fixture{t: t, file: file, logs: &syncBuffer{}, now: time.Unix(1_800_000_000, 0)}
	fx.h = New(Options{
		Resolve: func(id string) (node.SealedFiles, error) {
			if id == "local" {
				return machine, nil
			}
			return nil, errors.New("machine offline or not found")
		},
		Logger: slog.New(slog.NewTextHandler(fx.logs, &slog.HandlerOptions{Level: slog.LevelDebug})),
		Now:    fx.clock,
	})
	fx.srv = httptest.NewServer(fx.h)
	t.Cleanup(fx.srv.Close)
	fx.client = &http.Client{Timeout: 10 * time.Second}
	t.Cleanup(fx.client.CloseIdleConnections)
	return fx
}

// ticket asks the file:ticket op for a ticket to one file ID on machine.
func (fx *fixture) ticket(machine, id string) string {
	fx.t.Helper()
	out, err := fx.h.Ops()[protocol.HubOpFileTicket].Run(context.Background(), &client.HubRequest{
		Type: "hub:request", RequestID: "r1", Op: protocol.HubOpFileTicket, Machine: &machine, FileID: &id,
	})
	if err != nil {
		fx.t.Fatal(err)
	}
	if err := out.Validate(); err != nil {
		fx.t.Fatal(err)
	}
	return out.Ticket
}

type response struct {
	code   int
	header http.Header
	body   []byte
	err    error
}

func (fx *fixture) do(method, rawQuery, rng string, header http.Header) response {
	fx.t.Helper()
	req, err := http.NewRequest(method, fx.srv.URL+Path+"?"+rawQuery, nil)
	if err != nil {
		fx.t.Fatal(err)
	}
	for k, v := range header {
		req.Header[k] = v
	}
	if rng != "" {
		req.Header.Set("Range", rng)
	}
	resp, err := fx.client.Do(req)
	if err != nil {
		fx.t.Fatal(err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	return response{code: resp.StatusCode, header: resp.Header, body: body, err: err}
}

func fileQuery(machine, id, ticket string) string {
	return url.Values{"machine": {machine}, "id": {id}, "ticket": {ticket}}.Encode()
}

func TestServeWholeFile(t *testing.T) {
	fx := newFixture(t)
	r := fx.do(http.MethodGet, fileQuery("local", fileID, fx.ticket("local", fileID)), "", nil)
	if r.code != http.StatusOK || !bytes.Equal(r.body, fx.file.data) {
		t.Fatalf("GET = %d, %d bytes", r.code, len(r.body))
	}
	for key, want := range map[string]string{
		"Content-Type":   "application/octet-stream",
		"Cache-Control":  "no-store",
		"Accept-Ranges":  "bytes",
		"Content-Length": fmt.Sprint(len(fx.file.data)),
	} {
		if got := r.header.Get(key); got != want {
			t.Errorf("%s = %q, want %q", key, got, want)
		}
	}
	if r.header.Get("Content-Disposition") != "" || r.header.Get("Content-Range") != "" {
		t.Fatalf("unexpected headers %v", r.header)
	}
	// Reads take up to readChunks whole chunks.
	for _, read := range fx.file.reads {
		if read[1] > readChunks*seal.SealedChunkSize {
			t.Fatalf("read of %d bytes", read[1])
		}
	}
}

func TestServeRanges(t *testing.T) {
	fx := newFixture(t)
	ticket := fx.ticket("local", fileID)
	size := int64(len(fx.file.data))
	c := int64(seal.SealedChunkSize)
	for _, tt := range []struct {
		header     string
		start, end int64 // end excluded
	}{
		{"bytes=0-27", 0, 28},
		{"bytes=0-", 0, size},
		{fmt.Sprintf("bytes=%d-%d", c, 2*c-1), c, 2 * c},
		{fmt.Sprintf("bytes=%d-%d", c-10, c+9), c - 10, c + 10},
		{fmt.Sprintf("bytes=%d-%d", c-1, 3*c), c - 1, 3*c + 1},
		{fmt.Sprintf("bytes=%d-", 3*c+50), 3*c + 50, size},
		{"bytes=-10", size - 10, size},
		{fmt.Sprintf("bytes=-%d", size+100), 0, size},
		{fmt.Sprintf("bytes=10-%d", size+1000), 10, size},
		{"bytes=5-99999999999999999999999", 5, size},
		{"BYTES=1-1", 1, 2},
	} {
		r := fx.do(http.MethodGet, fileQuery("local", fileID, ticket), tt.header, nil)
		want := fmt.Sprintf("bytes %d-%d/%d", tt.start, tt.end-1, size)
		if r.code != http.StatusPartialContent || r.header.Get("Content-Range") != want || !bytes.Equal(r.body, fx.file.data[tt.start:tt.end]) {
			t.Errorf("%s = %d %q, %d bytes; want %q, %d bytes", tt.header, r.code, r.header.Get("Content-Range"), len(r.body), want, tt.end-tt.start)
		}
		if got := r.header.Get("Content-Length"); got != fmt.Sprint(tt.end-tt.start) {
			t.Errorf("%s: Content-Length %s", tt.header, got)
		}
	}
	for _, header := range []string{
		fmt.Sprintf("bytes=%d-", size),
		fmt.Sprintf("bytes=%d-%d", size+5, size+10),
		"bytes=-0",
	} {
		r := fx.do(http.MethodGet, fileQuery("local", fileID, ticket), header, nil)
		if r.code != http.StatusRequestedRangeNotSatisfiable || r.header.Get("Content-Range") != fmt.Sprintf("bytes */%d", size) {
			t.Errorf("%s = %d %q, want 416", header, r.code, r.header.Get("Content-Range"))
		}
	}
	// Ranges this handler does not understand are ignored.
	for _, header := range []string{"bytes=5-2", "bytes=0-1,4-5", "items=0-1", "bytes=a-b", "bytes", "bytes=-"} {
		r := fx.do(http.MethodGet, fileQuery("local", fileID, ticket), header, nil)
		if r.code != http.StatusOK || !bytes.Equal(r.body, fx.file.data) {
			t.Errorf("%s = %d, %d bytes, want the whole file", header, r.code, len(r.body))
		}
	}
}

func TestServeRefusals(t *testing.T) {
	fx := newFixture(t)
	unknownID := strings.Repeat("a", 32)
	ticket := fx.ticket("local", fileID)
	other := fx.ticket("laptop", fileID)
	// Tickets minted in Go, past the op's file ID check, show that GET
	// /file checks the ID on its own too.
	badID, _ := fx.h.Ticket("local", "../../etc/passwd")
	upperID, _ := fx.h.Ticket("local", strings.ToUpper(fileID))
	for _, tt := range []struct {
		name, method, query string
		header              http.Header
		code                int
		body                string
	}{
		{"post", http.MethodPost, fileQuery("local", fileID, ticket), nil, http.StatusNotFound, bodyNotFound},
		{"head", http.MethodHead, fileQuery("local", fileID, ticket), nil, http.StatusNotFound, ""},
		{"no ticket", http.MethodGet, "machine=local&id=" + fileID, nil, http.StatusForbidden, bodyForbidden},
		{"no ticket bad id", http.MethodGet, "machine=local&id=x", nil, http.StatusForbidden, bodyForbidden},
		{"bearer instead of ticket", http.MethodGet, "machine=local&id=" + fileID, http.Header{"Authorization": {"Bearer " + ticket}}, http.StatusForbidden, bodyForbidden},
		{"token query", http.MethodGet, "machine=local&id=" + fileID + "&token=" + ticket, nil, http.StatusForbidden, bodyForbidden},
		{"other machine", http.MethodGet, fileQuery("local", fileID, other), nil, http.StatusForbidden, bodyForbidden},
		{"other file", http.MethodGet, fileQuery("local", changedID, ticket), nil, http.StatusForbidden, bodyForbidden},
		{"no id", http.MethodGet, "machine=local&ticket=" + ticket, nil, http.StatusForbidden, bodyForbidden},
		{"ticket bad id", http.MethodGet, fileQuery("local", "../../etc/passwd", ticket), nil, http.StatusForbidden, bodyForbidden},
		{"no machine", http.MethodGet, "id=" + fileID + "&ticket=" + ticket, nil, http.StatusForbidden, bodyForbidden},
		{"tampered", http.MethodGet, fileQuery("local", fileID, tamper(ticket)), nil, http.StatusForbidden, bodyForbidden},
		{"respelled", http.MethodGet, fileQuery("local", fileID, respell(ticket)), nil, http.StatusForbidden, bodyForbidden},
		{"bad id", http.MethodGet, fileQuery("local", "../../etc/passwd", badID), nil, http.StatusBadRequest, bodyInvalid},
		{"upper case id", http.MethodGet, fileQuery("local", strings.ToUpper(fileID), upperID), nil, http.StatusBadRequest, bodyInvalid},
		{"path", http.MethodGet, fileQuery("local", fileID, ticket) + "&path=%2Fetc%2Fpasswd", nil, http.StatusBadRequest, bodyInvalid},
		{"download", http.MethodGet, fileQuery("local", fileID, ticket) + "&download=1", nil, http.StatusBadRequest, bodyInvalid},
		{"repeated id", http.MethodGet, fileQuery("local", fileID, ticket) + "&id=" + changedID, nil, http.StatusBadRequest, bodyInvalid},
		{"offline", http.MethodGet, fileQuery("laptop", fileID, other), nil, http.StatusServiceUnavailable, bodyMachineOffline},
		{"unknown id", http.MethodGet, fileQuery("local", unknownID, fx.ticket("local", unknownID)), nil, http.StatusNotFound, bodyFileNotFound},
		{"changed", http.MethodGet, fileQuery("local", changedID, fx.ticket("local", changedID)), nil, http.StatusConflict, bodyFileChanged},
		{"broken", http.MethodGet, fileQuery("local", brokenID, fx.ticket("local", brokenID)), nil, http.StatusNotFound, bodyFileNotFound},
	} {
		r := fx.do(tt.method, tt.query, "", tt.header)
		if r.code != tt.code || string(r.body) != tt.body {
			t.Errorf("%s = %d %q, want %d %q", tt.name, r.code, r.body, tt.code, tt.body)
		}
		if r.header.Get("Cache-Control") != "no-store" {
			t.Errorf("%s: Cache-Control %q", tt.name, r.header.Get("Cache-Control"))
		}
	}
}

func TestTicketExpiry(t *testing.T) {
	fx := newFixture(t)
	machine, id := "local", fileID
	out, err := fx.h.Ops()[protocol.HubOpFileTicket].Run(context.Background(), &client.HubRequest{
		Type: "hub:request", RequestID: "r1", Op: protocol.HubOpFileTicket, Machine: &machine, FileID: &id,
	})
	if err != nil {
		t.Fatal(err)
	}
	if want := fx.clock().Add(TicketTTL).UnixMilli(); out.Expires != want {
		t.Fatalf("expires = %d, want %d", out.Expires, want)
	}
	query := fileQuery("local", fileID, out.Ticket)
	// Reusable for its one file until it expires.
	for range 3 {
		if r := fx.do(http.MethodGet, query, "bytes=0-0", nil); r.code != http.StatusPartialContent {
			t.Fatalf("before expiry = %d", r.code)
		}
	}
	fx.advance(TicketTTL - time.Second)
	if r := fx.do(http.MethodGet, query, "bytes=0-0", nil); r.code != http.StatusPartialContent {
		t.Fatalf("just before expiry = %d", r.code)
	}
	fx.advance(time.Second)
	if r := fx.do(http.MethodGet, query, "bytes=0-0", nil); r.code != http.StatusForbidden {
		t.Fatalf("at expiry = %d", r.code)
	}

	// A ticket from another process does not open this one.
	other := New(Options{Resolve: func(string) (node.SealedFiles, error) { return nil, errors.New("no") }, Now: fx.clock})
	foreign, _ := other.Ticket("local", fileID)
	if fx.h.ticketOK(foreign, "local", fileID) {
		t.Fatal("foreign ticket accepted")
	}
}

// A ticket names exactly one machine and one file ID. Moving bytes from
// one ID to the other does not give a second valid pair.
func TestTicketBindsMachineAndFile(t *testing.T) {
	fx := newFixture(t)
	ticket, _ := fx.h.Ticket("local", fileID)
	if !fx.h.ticketOK(ticket, "local", fileID) {
		t.Fatal("own ticket refused")
	}
	for _, tt := range []struct{ machine, id string }{
		{"local", changedID},
		{"laptop", fileID},
		{"loca", "l" + fileID},
		{"local" + fileID[:1], fileID[1:]},
		{"local", ""},
		{"", fileID},
	} {
		if fx.h.ticketOK(ticket, tt.machine, tt.id) {
			t.Errorf("ticket opens machine %q file %q", tt.machine, tt.id)
		}
	}
}

func TestTicketOpRefusesBadRequest(t *testing.T) {
	fx := newFixture(t)
	good := fileID
	for _, tt := range []struct{ machine, id *string }{
		{nil, &good},
		{ptr(""), &good},
		{ptr("../x"), &good},
		{ptr("local"), nil},
		{ptr("local"), ptr("")},
		{ptr("local"), ptr("../x")},
		{ptr("local"), ptr(strings.ToUpper(fileID))},
	} {
		_, err := fx.h.Ops()[protocol.HubOpFileTicket].Run(context.Background(), &client.HubRequest{
			Type: "hub:request", RequestID: "r1", Op: protocol.HubOpFileTicket, Machine: tt.machine, FileID: tt.id,
		})
		if err == nil {
			t.Errorf("machine %v file %v accepted", tt.machine, tt.id)
		}
	}
}

func ptr[T any](v T) *T { return &v }

// tamper changes one character inside the MAC of a ticket.
func tamper(ticket string) string {
	c := "A"
	if ticket[30:31] == c {
		c = "B"
	}
	return ticket[:30] + c + ticket[31:]
}

// respell sets the unused low bits of the last character, so the ticket
// decodes to the same bytes in a lenient decoder.
func respell(ticket string) string {
	const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
	i := strings.IndexByte(alphabet, ticket[len(ticket)-1])
	return ticket[:len(ticket)-1] + string(alphabet[i|1])
}

func TestCopyStopsOnReadError(t *testing.T) {
	fx := newFixture(t)
	req, err := http.NewRequest(http.MethodGet, fx.srv.URL+Path+"?"+fileQuery("local", midStreamID, fx.ticket("local", midStreamID)), nil)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := fx.client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status %d", resp.StatusCode)
	}
	body, err := io.ReadAll(resp.Body)
	if err == nil || int64(len(body)) >= resp.ContentLength {
		t.Fatalf("read %d of %d bytes, err %v; want a short body", len(body), resp.ContentLength, err)
	}
}

// TestLogsHoldNoSecrets checks that no ticket, file ID or query reaches
// the log, failures included.
func TestLogsHoldNoSecrets(t *testing.T) {
	fx := newFixture(t)
	ticket := fx.ticket("local", fileID)
	broken := fx.ticket("local", brokenID)
	mid := fx.ticket("local", midStreamID)
	fx.do(http.MethodGet, fileQuery("local", fileID, ticket), "", nil)
	fx.do(http.MethodGet, fileQuery("local", brokenID, broken), "", nil)
	fx.do(http.MethodGet, fileQuery("local", midStreamID, mid), "", nil)
	fx.do(http.MethodGet, fileQuery("local", fileID, ticket)+"&path=%2Fhome%2Fsecret.txt", "", nil)
	logs := fx.logs.String()
	for _, secret := range []string{ticket, broken, mid, fileID, brokenID, midStreamID, "secret.txt", "ticket="} {
		if strings.Contains(logs, secret) {
			t.Errorf("log holds %q:\n%s", secret, logs)
		}
	}
	if !strings.Contains(logs, "sealed file unavailable") {
		t.Errorf("broken read not logged:\n%s", logs)
	}
}

func TestParseRange(t *testing.T) {
	const size = 100
	for _, tt := range []struct {
		header            string
		start, end        int64
		valid, satisfying bool
	}{
		{"bytes=0-0", 0, 1, true, true},
		{"bytes=0-99", 0, 100, true, true},
		{"bytes=0-100", 0, 100, true, true},
		{"bytes=99-", 99, 100, true, true},
		{"bytes=100-", 0, 0, true, false},
		{"bytes=-1", 99, 100, true, true},
		{"bytes=-100", 0, 100, true, true},
		{"bytes=-0", 0, 0, true, false},
		{" bytes = 3-4 ", 3, 5, true, true},
		{"bytes=4-3", 0, 0, false, false},
		{"bytes=1-2,3-4", 0, 0, false, false},
		{"bytes=x-1", 0, 0, false, false},
		{"bytes=1-x", 0, 0, false, false},
		{"bytes=+1-2", 0, 0, false, false},
		{"bytes=1", 0, 0, false, false},
		{"bits=1-2", 0, 0, false, false},
		{"", 0, 0, false, false},
	} {
		start, end, valid, ok := parseRange(tt.header, size)
		if valid != tt.valid || ok != tt.satisfying || (ok && (start != tt.start || end != tt.end)) {
			t.Errorf("parseRange(%q) = %d %d %v %v, want %d %d %v %v", tt.header, start, end, valid, ok, tt.start, tt.end, tt.valid, tt.satisfying)
		}
	}
}

func TestNewPanicsWithoutResolve(t *testing.T) {
	defer func() {
		if recover() == nil {
			t.Fatal("New did not panic")
		}
	}()
	New(Options{})
}

// endlessFile is a large sealed file of zero bytes that reports its close.
type endlessFile struct {
	size   int64
	once   sync.Once
	closed chan struct{}
}

func (f *endlessFile) Size() int64 { return f.size }

func (f *endlessFile) Close() error {
	f.once.Do(func() { close(f.closed) })
	return nil
}

func (f *endlessFile) ReadAt(p []byte, off int64) (int, error) {
	if off >= f.size {
		return 0, io.EOF
	}
	n := int(min(int64(len(p)), f.size-off))
	clear(p[:n])
	if n < len(p) {
		return n, io.EOF
	}
	return n, nil
}

type oneFile struct{ f node.SealedFile }

func (m oneFile) OpenSealedFile(context.Context, string) (node.SealedFile, error) { return m.f, nil }

// A client that stops reading is cut after the chunk write timeout. The
// open file goes free, and for a remote machine its agent stream with it.
func TestStalledClientIsCut(t *testing.T) {
	old := chunkWriteTimeout
	chunkWriteTimeout = 200 * time.Millisecond
	t.Cleanup(func() { chunkWriteTimeout = old })
	// Far more than the socket buffers of both ends hold.
	f := &endlessFile{size: 1024 * seal.SealedChunkSize, closed: make(chan struct{})}
	h := New(Options{
		Resolve: func(string) (node.SealedFiles, error) { return oneFile{f}, nil },
		Logger:  slog.New(slog.DiscardHandler),
	})
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	ticket, _ := h.Ticket("local", fileID)
	conn, err := net.Dial("tcp", srv.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	if _, err := fmt.Fprintf(conn, "GET /file?machine=local&id=%s&ticket=%s HTTP/1.1\r\nHost: tmuxde.test\r\n\r\n", fileID, ticket); err != nil {
		t.Fatal(err)
	}
	// The client reads nothing more.
	select {
	case <-f.closed:
	case <-time.After(10 * time.Second):
		t.Fatal("a stalled response kept the file open")
	}
}
