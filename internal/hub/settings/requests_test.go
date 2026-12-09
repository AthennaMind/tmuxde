package settings

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"tmuxde/internal/protocol"
	"tmuxde/internal/protocol/client"
	"tmuxde/internal/protocol/server"
)

type requestFixture struct {
	store *Store
	notes chan string
	logs  *bytes.Buffer
	req   *Requests
}

func newRequests(t *testing.T) *requestFixture {
	t.Helper()
	f := &requestFixture{store: tempStore(t), notes: make(chan string, 16), logs: &bytes.Buffer{}}
	f.req = &Requests{
		Store:  f.store,
		Notify: func(name, etag string) { f.notes <- name + " " + etag },
		Logger: slog.New(slog.NewTextHandler(f.logs, &slog.HandlerOptions{Level: slog.LevelDebug})),
	}
	return f
}

func ptr(s string) *string { return &s }

func getReq(name string) *client.HubRequest {
	return &client.HubRequest{Type: "hub:request", RequestID: "r", Op: protocol.HubOpDocumentGet, Name: ptr(name)}
}

func putReq(name, ifMatch, text string) *client.HubRequest {
	return &client.HubRequest{Type: "hub:request", RequestID: "r", Op: protocol.HubOpDocumentPut,
		Name: ptr(name), IfMatch: ptr(ifMatch), Text: ptr(text)}
}

func (f *requestFixture) note(t *testing.T) string {
	t.Helper()
	select {
	case n := <-f.notes:
		return n
	case <-time.After(5 * time.Second):
		t.Fatal("no Notify call")
		return ""
	}
}

func (f *requestFixture) noNotes(t *testing.T) {
	t.Helper()
	select {
	case n := <-f.notes:
		t.Fatalf("unexpected Notify %s", n)
	case <-time.After(20 * time.Millisecond):
	}
}

func wantCode(t *testing.T, err error, code string) {
	t.Helper()
	var he *server.HubError
	if !errors.As(err, &he) || he.Code != code {
		t.Fatalf("error %v, want code %s", err, code)
	}
}

// Every outcome must pass the result schema, as the socket encodes it.
func wantValid(t *testing.T, out *server.HubOutcome) {
	t.Helper()
	if err := out.Validate(); err != nil {
		t.Fatalf("outcome %+v does not validate: %v", out, err)
	}
}

func TestGetMissingDocument(t *testing.T) {
	f := newRequests(t)
	for _, tt := range []struct{ name, text string }{
		{NameSettings, "{}"},
		{NameKeybindings, "[]"},
		{NameThemes, "{}"},
	} {
		out, err := f.req.Get(context.Background(), getReq(tt.name))
		if err != nil {
			t.Fatal(err)
		}
		wantValid(t, out)
		if out.Op != protocol.HubOpDocumentGet || out.Name != tt.name || *out.Text != tt.text || out.ETag != ETag([]byte(tt.text)) {
			t.Fatalf("%s answered %+v", tt.name, out)
		}
	}
	f.noNotes(t)
}

func TestPutThenGet(t *testing.T) {
	f := newRequests(t)
	body := "[\n  { \"key\": \"ctrl+shift+b\", \"command\": \"sidebar.toggle\" }\n]\n"
	out, err := f.req.Put(context.Background(), putReq(NameKeybindings, ETag([]byte("[]")), body))
	if err != nil {
		t.Fatal(err)
	}
	wantValid(t, out)
	if out.Op != protocol.HubOpDocumentPut || out.ETag != ETag([]byte(body)) || out.Text != nil {
		t.Fatalf("put answered %+v", out)
	}
	if got := f.note(t); got != NameKeybindings+" "+out.ETag {
		t.Fatalf("Notify %q", got)
	}
	got, err := f.req.Get(context.Background(), getReq(NameKeybindings))
	if err != nil || *got.Text != body || got.ETag != out.ETag {
		t.Fatalf("get after put %+v, %v", got, err)
	}

	// Star replaces whatever is stored.
	out, err = f.req.Put(context.Background(), putReq(NameSettings, "*", `{"a.b":1}`))
	if err != nil {
		t.Fatal(err)
	}
	if got := f.note(t); got != NameSettings+" "+out.ETag {
		t.Fatalf("Notify %q", got)
	}
}

func TestPutFailures(t *testing.T) {
	f := newRequests(t)
	if _, err := f.req.Put(context.Background(), putReq(NameSettings, "*", `{"a.b":1}`)); err != nil {
		t.Fatal(err)
	}
	f.note(t)
	stale := ETag([]byte("{}"))
	tests := []struct {
		name string
		req  *client.HubRequest
		code string
	}{
		{"unknown name", putReq("other", "*", "{}"), server.HubCodeNotFound},
		{"blank ifMatch", putReq(NameSettings, " ", `{"a.b":2}`), server.HubCodeInvalidRequest},
		{"missing ifMatch", &client.HubRequest{Op: protocol.HubOpDocumentPut, Name: ptr(NameSettings), Text: ptr("{}")}, server.HubCodeInvalidRequest},
		{"too large", putReq(NameSettings, "*", `{"a.b":"`+strings.Repeat("x", MaxBytes)+`"}`), server.HubCodeTooLarge},
		{"size before validation", putReq(NameSettings, stale, strings.Repeat("x", MaxBytes+1)), server.HubCodeTooLarge},
		{"invalid JSON", putReq(NameSettings, "*", `{`), server.HubCodeInvalidDocument},
		{"invalid key", putReq(NameSettings, "*", `{"Bad":1}`), server.HubCodeInvalidDocument},
		{"wrong document kind", putReq(NameKeybindings, "*", `{}`), server.HubCodeInvalidDocument},
		{"empty text", putReq(NameSettings, "*", ``), server.HubCodeInvalidDocument},
		{"validation before stale", putReq(NameSettings, stale, `[]`), server.HubCodeInvalidDocument},
		{"stale", putReq(NameSettings, stale, `{"a.b":2}`), server.HubCodeStale},
		{"weak tag", putReq(NameSettings, "W/"+ETag([]byte(`{"a.b":1}`)), `{"a.b":2}`), server.HubCodeStale},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			out, err := f.req.Put(context.Background(), tt.req)
			if out != nil {
				t.Fatalf("failed put answered %+v", out)
			}
			wantCode(t, err, tt.code)
		})
	}
	f.noNotes(t)
	stored, _, err := f.store.Load(NameSettings)
	if err != nil || string(stored) != `{"a.b":1}` {
		t.Fatalf("failed requests changed the document: %q, %v", stored, err)
	}
	if _, err := f.req.Get(context.Background(), getReq("other")); err == nil {
		t.Fatal("unknown name read")
	} else {
		wantCode(t, err, server.HubCodeNotFound)
	}
}

func TestBodyLimitAtBoundary(t *testing.T) {
	f := newRequests(t)
	prefix, suffix := `{"a.b":"`, `"}`
	body := prefix + strings.Repeat("x", MaxBytes-len(prefix)-len(suffix)) + suffix
	if _, err := f.req.Put(context.Background(), putReq(NameSettings, "*", body)); err != nil {
		t.Fatal(err)
	}
	f.note(t)
	_, err := f.req.Put(context.Background(), putReq(NameSettings, "*", body+" "))
	wantCode(t, err, server.HubCodeTooLarge)
	f.noNotes(t)
}

func TestStoreFailureIsUnavailable(t *testing.T) {
	f := newRequests(t)
	// A file in place of the config dir breaks every read and write.
	parent := t.TempDir()
	f.store.Dir = parent + "/file/config"
	if err := writeBlocker(parent + "/file"); err != nil {
		t.Fatal(err)
	}
	_, err := f.req.Get(context.Background(), getReq(NameSettings))
	wantCode(t, err, server.HubCodeUnavailable)
	_, err = f.req.Put(context.Background(), putReq(NameSettings, "*", `{}`))
	wantCode(t, err, server.HubCodeUnavailable)
	f.noNotes(t)
	logs := f.logs.String()
	if !strings.Contains(logs, "user document") {
		t.Fatalf("store errors not logged: %s", logs)
	}
	var he *server.HubError
	if errors.As(err, &he) && strings.Contains(he.Message, parent) {
		t.Fatalf("error message names a path: %q", he.Message)
	}
}

// A file edited by hand with bytes that are not UTF-8 still loads, with
// U+FFFD in the text and the ETag of the stored bytes.
func TestGetInvalidUTF8(t *testing.T) {
	f := newRequests(t)
	raw := []byte("{\"a.b\":\"\xff\"}")
	if err := os.MkdirAll(f.store.Dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(f.store.Dir, "settings.json"), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	out, err := f.req.Get(context.Background(), getReq(NameSettings))
	if err != nil {
		t.Fatal(err)
	}
	if *out.Text != "{\"a.b\":\"\uFFFD\"}" || out.ETag != ETag(raw) {
		t.Fatalf("got %q %s", *out.Text, out.ETag)
	}
}

func TestNilNotify(t *testing.T) {
	r := &Requests{Store: tempStore(t)}
	if _, err := r.Put(context.Background(), putReq(NameSettings, "*", `{}`)); err != nil {
		t.Fatal(err)
	}
}

func TestOpsAreQuick(t *testing.T) {
	ops := (&Requests{Store: tempStore(t)}).Ops()
	for _, op := range []string{protocol.HubOpDocumentGet, protocol.HubOpDocumentPut} {
		if ops[op].Run == nil || ops[op].Slow {
			t.Errorf("%s: %+v, want a quick op", op, ops[op])
		}
	}
	if len(ops) != 2 {
		t.Errorf("ops %v", ops)
	}
}
