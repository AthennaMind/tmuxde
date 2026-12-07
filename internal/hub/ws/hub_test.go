package ws

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/coder/websocket"

	"tmuxde/internal/protocol"
	"tmuxde/internal/protocol/client"
	"tmuxde/internal/protocol/server"
	"tmuxde/internal/seal"
)

// opRecorder is a set of hub operations that record what reaches them.
type opRecorder struct {
	mu    sync.Mutex
	calls []*client.HubRequest
	count atomic.Int64
}

func (r *opRecorder) record(req *client.HubRequest) {
	r.count.Add(1)
	r.mu.Lock()
	r.calls = append(r.calls, req)
	r.mu.Unlock()
}

func (r *opRecorder) at(i int) *client.HubRequest {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.calls[i]
}

func (r *opRecorder) last(t *testing.T) *client.HubRequest {
	t.Helper()
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.calls) == 0 {
		t.Fatal("no operation ran")
	}
	return r.calls[len(r.calls)-1]
}

// echoOps answers every operation with its own op and the request ID as
// the document name, so a test can tell which request reached which op.
func (r *opRecorder) echoOps() map[string]Op {
	ops := map[string]Op{}
	for _, op := range protocol.HubOps {
		ops[op] = Op{Run: func(_ context.Context, req *client.HubRequest) (*server.HubOutcome, error) {
			r.record(req)
			return outcomeFor(req.Op), nil
		}}
	}
	return ops
}

// outcomeFor builds a valid result body for op.
func outcomeFor(op string) *server.HubOutcome {
	text := "{}"
	etag := `"e"`
	switch op {
	case protocol.HubOpMachinesList:
		return &server.HubOutcome{Op: op, Machines: json.RawMessage(`[]`)}
	case protocol.HubOpDocumentGet:
		return &server.HubOutcome{Op: op, Name: "settings", Text: &text, ETag: etag}
	case protocol.HubOpDocumentPut:
		return &server.HubOutcome{Op: op, Name: "settings", ETag: etag}
	case protocol.HubOpUpdatesStart, protocol.HubOpUpdatesJob:
		return &server.HubOutcome{Op: op, Job: json.RawMessage(`{"id":"j"}`)}
	case protocol.HubOpFileTicket:
		return &server.HubOutcome{Op: op, Ticket: "dGlja2V0", Expires: 1}
	default:
		return &server.HubOutcome{Op: op, Status: json.RawMessage(`{"components":[]}`)}
	}
}

// hubResult decodes one hub:result.
func hubResult(t *testing.T, data string) *server.HubResult {
	t.Helper()
	msg, err := server.Decode([]byte(data))
	if err != nil {
		t.Fatalf("decode %s: %v", data, err)
	}
	res, ok := msg.(*server.HubResult)
	if !ok {
		t.Fatalf("got %s, want hub:result", data)
	}
	return res
}

func (c *wsClient) request(fields map[string]any) {
	c.t.Helper()
	msg := map[string]any{"type": "hub:request"}
	for k, v := range fields {
		msg[k] = v
	}
	c.send(msg)
}

func wantFailure(t *testing.T, res *server.HubResult, id, code string) {
	t.Helper()
	if res.RequestID != id || res.OK || res.Error == nil || res.Error.Code != code {
		t.Fatalf("result %+v error %+v, want %s failing with %s", res, res.Error, id, code)
	}
}

// Every operation reaches its handler with the decoded request and comes
// back as one hub:result under the same request ID.
func TestHubRequestsReachTheirOps(t *testing.T) {
	rec := &opRecorder{}
	h := newHarness(t, func(o *Options) { o.Ops = rec.echoOps() })
	c := h.dial(t, nil)
	c.login()

	requests := []map[string]any{
		{"requestId": "r1", "op": "machines:list"},
		{"requestId": "r2", "op": "document:get", "name": "keybindings"},
		{"requestId": "r3", "op": "document:put", "name": "settings", "ifMatch": "*", "text": `{"a.b":1}`},
		{"requestId": "r4", "op": "updates:status"},
		{"requestId": "r5", "op": "updates:check"},
		{"requestId": "r6", "op": "updates:start", "id": "job", "snapshot": "snap", "targets": []string{"server"}},
		{"requestId": "r7", "op": "updates:job", "id": "job"},
		{"requestId": "r8", "op": "updates:cancel", "id": "job"},
	}
	for _, fields := range requests {
		c.request(fields)
		res := hubResult(t, c.read())
		if !res.OK || res.RequestID != fields["requestId"] || res.Result.Op != fields["op"] {
			t.Fatalf("%v answered %+v", fields, res)
		}
		got := rec.last(t)
		if got.RequestID != fields["requestId"] || got.Op != fields["op"] {
			t.Fatalf("op got %+v for %v", got, fields)
		}
	}
	put := rec.at(2)
	if *put.Name != "settings" || *put.IfMatch != "*" || *put.Text != `{"a.b":1}` {
		t.Fatalf("document:put fields %+v", put)
	}
	start := rec.at(5)
	if *start.ID != "job" || *start.Snapshot != "snap" || len(start.Targets) != 1 {
		t.Fatalf("updates:start fields %+v", start)
	}
}

// A HubError keeps its code and message. Any other error answers INTERNAL
// with a fixed text, so its detail stays in the hub.
func TestHubRequestErrors(t *testing.T) {
	const secret = "/home/user/.config/tmuxde/secret-detail"
	h := newHarness(t, func(o *Options) {
		o.Ops = map[string]Op{
			protocol.HubOpDocumentGet: {Run: func(context.Context, *client.HubRequest) (*server.HubOutcome, error) {
				return nil, server.NewHubError(server.HubCodeStale, "Document changed")
			}},
			protocol.HubOpUpdatesStatus: {Run: func(context.Context, *client.HubRequest) (*server.HubOutcome, error) {
				return nil, errors.New(secret)
			}},
			protocol.HubOpMachinesList: {Run: func(context.Context, *client.HubRequest) (*server.HubOutcome, error) {
				return nil, nil
			}},
		}
	})
	c := h.dial(t, nil)
	c.login()

	c.request(map[string]any{"requestId": "a", "op": "document:get", "name": "settings"})
	res := hubResult(t, c.read())
	wantFailure(t, res, "a", server.HubCodeStale)
	if res.Error.Message != "Document changed" {
		t.Fatalf("message %q", res.Error.Message)
	}

	c.request(map[string]any{"requestId": "b", "op": "updates:status"})
	data := c.read()
	if strings.Contains(data, "secret-detail") {
		t.Fatalf("error detail reached the browser: %s", data)
	}
	wantFailure(t, hubResult(t, data), "b", server.HubCodeInternal)

	c.request(map[string]any{"requestId": "c", "op": "machines:list"})
	wantFailure(t, hubResult(t, c.read()), "c", server.HubCodeInternal)

	// No op registered for check.
	c.request(map[string]any{"requestId": "d", "op": "updates:check"})
	wantFailure(t, hubResult(t, c.read()), "d", server.HubCodeUnsupported)
}

// A hub request that does not decode still gets its own answer when it
// names a usable request ID. Without one it gets INVALID_MESSAGE.
func TestHubRequestInvalid(t *testing.T) {
	rec := &opRecorder{}
	h := newHarness(t, func(o *Options) { o.Ops = rec.echoOps() })
	c := h.dial(t, nil)
	c.login()

	c.request(map[string]any{"requestId": "x1", "op": "document:get"})
	res := hubResult(t, c.read())
	wantFailure(t, res, "x1", server.HubCodeInvalidRequest)
	if !strings.Contains(res.Error.Message, "name") {
		t.Fatalf("message %q does not name the field", res.Error.Message)
	}

	c.request(map[string]any{"requestId": "x2", "op": "machines:delete"})
	wantFailure(t, hubResult(t, c.read()), "x2", server.HubCodeInvalidRequest)

	c.request(map[string]any{"requestId": "", "op": "machines:list"})
	var msg struct {
		Type string `json:"type"`
		Code string `json:"code"`
	}
	if err := json.Unmarshal([]byte(c.read()), &msg); err != nil || msg.Type != "error" || msg.Code != CodeInvalidMessage {
		t.Fatalf("empty request ID answered %+v, %v", msg, err)
	}
	if n := rec.count.Load(); n != 0 {
		t.Fatalf("%d invalid requests reached an op", n)
	}
}

// A slow operation runs beside the connection queue. Ping and quick
// operations answer while it waits, and slow ones run in arrival order.
func TestSlowHubRequestDoesNotBlockPing(t *testing.T) {
	release := make(chan struct{})
	started := make(chan string, 4)
	var order []string
	var mu sync.Mutex
	slow := func(ctx context.Context, req *client.HubRequest) (*server.HubOutcome, error) {
		started <- req.RequestID
		select {
		case <-release:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
		mu.Lock()
		order = append(order, req.RequestID)
		mu.Unlock()
		return outcomeFor(req.Op), nil
	}
	rec := &opRecorder{}
	ops := rec.echoOps()
	ops[protocol.HubOpUpdatesCheck] = Op{Run: slow, Slow: true}
	ops[protocol.HubOpUpdatesStatus] = Op{Run: slow, Slow: true}
	h := newHarness(t, func(o *Options) { o.Ops = ops })
	c := h.dial(t, nil)
	c.login()

	c.request(map[string]any{"requestId": "slow-1", "op": "updates:check"})
	c.request(map[string]any{"requestId": "slow-2", "op": "updates:status"})
	if got := receive(t, "slow op start", started); got != "slow-1" {
		t.Fatalf("first slow op %s", got)
	}
	c.ping(7)
	c.expect(pong(7))
	c.request(map[string]any{"requestId": "quick", "op": "machines:list"})
	if res := hubResult(t, c.read()); !res.OK || res.RequestID != "quick" {
		t.Fatalf("quick op answered %+v", res)
	}
	select {
	case id := <-started:
		t.Fatalf("%s started before slow-1 finished", id)
	default:
	}
	close(release)
	for _, want := range []string{"slow-1", "slow-2"} {
		if res := hubResult(t, c.read()); !res.OK || res.RequestID != want {
			t.Fatalf("got %+v, want %s", res, want)
		}
	}
	mu.Lock()
	defer mu.Unlock()
	if strings.Join(order, ",") != "slow-1,slow-2" {
		t.Fatalf("slow ops ran in order %v", order)
	}
}

// A full slow lane answers BUSY at once. Closing the socket cancels the
// running slow operation, so the close path does not wait on it.
func TestSlowLaneBusyAndCancel(t *testing.T) {
	started := make(chan struct{}, 1)
	cancelled := make(chan struct{})
	var once sync.Once
	ops := map[string]Op{
		protocol.HubOpUpdatesCheck: {Slow: true, Run: func(ctx context.Context, req *client.HubRequest) (*server.HubOutcome, error) {
			select {
			case started <- struct{}{}:
			default:
			}
			<-ctx.Done()
			once.Do(func() { close(cancelled) })
			return nil, ctx.Err()
		}},
	}
	h := newHarness(t, func(o *Options) { o.Ops = ops })
	c := h.dial(t, nil)
	c.login()

	// One runs, SlowLaneSize wait, the next is refused.
	c.request(map[string]any{"requestId": "running", "op": "updates:check"})
	receive(t, "slow op start", started)
	for i := range SlowLaneSize {
		c.request(map[string]any{"requestId": fmt.Sprintf("wait-%d", i), "op": "updates:check"})
	}
	c.request(map[string]any{"requestId": "refused", "op": "updates:check"})
	wantFailure(t, hubResult(t, c.read()), "refused", server.HubCodeBusy)

	c.Close()
	receive(t, "slow op cancel", cancelled)
}

// A result too large for one frame answers TOO_LARGE.
func TestHubResultTooLarge(t *testing.T) {
	big := strings.Repeat("x", seal.MaxS2CPlaintext)
	h := newHarness(t, func(o *Options) {
		o.Ops = map[string]Op{
			protocol.HubOpDocumentGet: {Run: func(_ context.Context, req *client.HubRequest) (*server.HubOutcome, error) {
				return &server.HubOutcome{Op: req.Op, Name: "settings", Text: &big, ETag: `"e"`}, nil
			}},
		}
	})
	c := h.dial(t, nil)
	c.login()
	c.request(map[string]any{"requestId": "big", "op": "document:get", "name": "settings"})
	wantFailure(t, hubResult(t, c.read()), "big", server.HubCodeTooLarge)
}

// Only a socket whose hub confirm verified reaches an operation. A wrong
// token never gets keys to send one, and an H data frame in place of the
// confirm is a failed confirm.
func TestHubRequestsNeedTheHubHandshake(t *testing.T) {
	rec := &opRecorder{}
	h := newHarness(t, func(o *Options) { o.Ops = rec.echoOps() })

	wrong := h.dial(t, nil)
	wrong.expectAlert("wrong-token-0123456789", seal.AlertAuth)

	// A data frame with a request as plaintext, sealed with nothing, sent
	// before any hello.
	raw := h.dial(t, nil)
	plain := []byte(`{"type":"hub:request","requestId":"r","op":"machines:list"}`)
	raw.writeFrame(append(seal.Header{Channel: seal.ChannelHub, Kind: seal.KindData}.Append(nil), plain...))
	if h, _ := raw.nextFrame(); h.Kind != seal.KindAlert {
		t.Fatalf("request before hello got %s, want an alert", h.Kind)
	}
	raw.expectClose(websocket.StatusPolicyViolation, reasonHandshake)

	// Hello, then the request in place of the confirm.
	early := h.dial(t, nil)
	psk, err := seal.HubPSK(testToken)
	if err != nil {
		t.Fatal(err)
	}
	in, err := seal.NewHubInitiator(psk)
	if err != nil {
		t.Fatal(err)
	}
	defer in.Close()
	early.writeFrame(in.Hello())
	early.nextFrame()
	early.writeFrame(append(seal.Header{Channel: seal.ChannelHub, Kind: seal.KindData}.Append(nil), plain...))
	if h, frame := early.nextFrame(); h.Kind != seal.KindAlert || frame[len(frame)-1] != byte(seal.AlertAuth) {
		t.Fatalf("early request got %s %x, want alert auth", h.Kind, frame)
	}

	// A logged in socket on the same server does reach the op, so the
	// ones above were refused, not lost.
	ok := h.dial(t, nil)
	ok.login()
	ok.request(map[string]any{"requestId": "ok", "op": "machines:list"})
	if res := hubResult(t, ok.read()); !res.OK {
		t.Fatalf("logged in request answered %+v", res)
	}
	if n := rec.count.Load(); n != 1 {
		t.Fatalf("%d requests reached an op, want only the logged in one", n)
	}
}

// Requests past the rate limit get BUSY under their own ID.
func TestHubRequestRateLimited(t *testing.T) {
	rec := &opRecorder{}
	h := newHarness(t, func(o *Options) {
		o.Ops = rec.echoOps()
		o.RateLimit = 5
		o.RateWindow = waitLimit * 10
	})
	c := h.dial(t, nil)
	c.login()
	// The handshake used two frames of the window.
	for i := range 4 {
		c.request(map[string]any{"requestId": fmt.Sprintf("q%d", i), "op": "machines:list"})
	}
	var busy *server.HubResult
	for range 4 {
		res := hubResult(t, c.read())
		if !res.OK {
			busy = res
		}
	}
	if busy == nil {
		t.Fatal("no request was refused")
	}
	wantFailure(t, busy, busy.RequestID, server.HubCodeBusy)
}
