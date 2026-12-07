package settings

import (
	"context"
	"errors"
	"log/slog"
	"strings"

	"tmuxde/internal/hub/ws"
	"tmuxde/internal/protocol"
	"tmuxde/internal/protocol/client"
	"tmuxde/internal/protocol/server"
)

// Messages of failed requests. They are fixed and never echo input.
const (
	textNotFound    = "Unknown document"
	textNoIfMatch   = "ifMatch required"
	textTooLarge    = "Document too large"
	textInvalid     = "Invalid document"
	textStale       = "Document changed"
	textUnavailable = "Settings unavailable"
)

// Requests answers the document:get and document:put hub requests on
// channel H. The socket proved AUTH_TOKEN in its hub handshake, and the
// origin was checked at the upgrade, so no request carries a token.
//
// Checks of a put run in this order: a blank ifMatch, then size,
// validation and the ETag compare in Store.Save.
type Requests struct {
	// Store holds the documents. It must not be nil.
	Store *Store
	// Notify runs once after each successful put, in its own goroutine, so
	// a stalled browser socket never holds up the answer. Nil skips it.
	Notify func(name, etag string)
	// Logger gets store errors. Nil means slog.Default(). Document text
	// never reaches it.
	Logger *slog.Logger
}

// Ops returns the hub operations of the documents. Both are quick and run
// in the connection queue, so a put and a get from one socket keep their
// order.
func (r *Requests) Ops() map[string]ws.Op {
	return map[string]ws.Op{
		protocol.HubOpDocumentGet: {Run: r.Get},
		protocol.HubOpDocumentPut: {Run: r.Put},
	}
}

// Get answers document:get with the stored text and its ETag. A missing
// file answers its empty value. Bytes that are not UTF-8 become U+FFFD in
// the text, as a browser decoding the old HTTP body did. The ETag stays the
// one of the stored bytes.
func (r *Requests) Get(_ context.Context, req *client.HubRequest) (*server.HubOutcome, error) {
	name := value(req.Name)
	body, etag, err := r.Store.Load(name)
	if errors.Is(err, ErrUnknownName) {
		return nil, server.NewHubError(server.HubCodeNotFound, textNotFound)
	}
	if err != nil {
		r.logger().Error("user document read failed", "name", name, "error", err)
		return nil, server.NewHubError(server.HubCodeUnavailable, textUnavailable)
	}
	text := strings.ToValidUTF8(string(body), "\uFFFD")
	return &server.HubOutcome{Op: protocol.HubOpDocumentGet, Name: name, Text: &text, ETag: etag}, nil
}

// Put answers document:put. It stores the text unchanged when ifMatch is
// * or the current ETag and answers the new ETag. Then Notify runs.
func (r *Requests) Put(_ context.Context, req *client.HubRequest) (*server.HubOutcome, error) {
	name := value(req.Name)
	ifMatch := value(req.IfMatch)
	if strings.TrimSpace(ifMatch) == "" {
		return nil, server.NewHubError(server.HubCodeInvalidRequest, textNoIfMatch)
	}
	etag, err := r.Store.Save(name, []byte(value(req.Text)), ifMatch)
	switch {
	case err == nil:
	case errors.Is(err, ErrUnknownName):
		return nil, server.NewHubError(server.HubCodeNotFound, textNotFound)
	case errors.Is(err, ErrTooLarge):
		return nil, server.NewHubError(server.HubCodeTooLarge, textTooLarge)
	case errors.Is(err, ErrInvalid):
		return nil, server.NewHubError(server.HubCodeInvalidDocument, textInvalid)
	case errors.Is(err, ErrStale):
		return nil, server.NewHubError(server.HubCodeStale, textStale)
	default:
		r.logger().Error("user document write failed", "name", name, "error", err)
		return nil, server.NewHubError(server.HubCodeUnavailable, textUnavailable)
	}
	if r.Notify != nil {
		go r.Notify(name, etag)
	}
	return &server.HubOutcome{Op: protocol.HubOpDocumentPut, Name: name, ETag: etag}, nil
}

func (r *Requests) logger() *slog.Logger {
	if r.Logger == nil {
		return slog.Default()
	}
	return r.Logger
}

func value(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}
