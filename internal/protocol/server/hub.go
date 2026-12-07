package server

import (
	"bytes"
	"encoding/json"
	"errors"
	"log/slog"

	"tmuxde/internal/protocol"
)

var hubTypes = map[string]func() Message{
	"hub:result": func() Message { return &HubResult{} },
}

// Codes of a failed hub request. Messages are fixed or come from hub
// logic, never from a browser, and carry no secret.
const (
	// HubCodeInvalidRequest answers a hub:request that does not decode or
	// lacks a field its operation needs.
	HubCodeInvalidRequest = "INVALID_REQUEST"
	// HubCodeUnsupported answers an operation this hub does not serve.
	HubCodeUnsupported = "UNSUPPORTED"
	// HubCodeBusy answers when too many slow requests wait on one socket.
	HubCodeBusy = "BUSY"
	// HubCodeInternal answers any failure without its own code. Details
	// stay in the hub log.
	HubCodeInternal = "INTERNAL"
	// HubCodeTooLarge answers a document above the size limit, or a result
	// too large for one frame.
	HubCodeTooLarge = "TOO_LARGE"
	// HubCodeUnavailable answers when the hub cannot read or write its
	// state.
	HubCodeUnavailable = "UNAVAILABLE"
	// HubCodeStale answers document:put with an ifMatch that no longer
	// matches.
	HubCodeStale = "STALE"
	// HubCodeInvalidDocument answers document:put with text that is not a
	// valid document.
	HubCodeInvalidDocument = "INVALID_DOCUMENT"
	// HubCodeRefused answers an update start or cancel the manager refused.
	HubCodeRefused = "REFUSED"
	// HubCodeCheckFailed answers updates:check when the release lookup
	// failed.
	HubCodeCheckFailed = "CHECK_FAILED"
	// HubCodeNotFound answers updates:job for a job that is not current.
	HubCodeNotFound = "NOT_FOUND"
)

// HubResult answers one hub:request with the same RequestID. OK true
// carries Result, OK false carries Error.
type HubResult struct {
	Type      string      `json:"type"`
	RequestID string      `json:"requestId"`
	OK        bool        `json:"ok"`
	Result    *HubOutcome `json:"result,omitempty"`
	Error     *HubError   `json:"error,omitempty"`
}

func (*HubResult) WireType() string { return "hub:result" }

func (m *HubResult) Validate() error {
	err := errors.Join(
		protocol.Literal("type", m.Type, "hub:result"),
		protocol.LengthBetween("requestId", m.RequestID, 1, protocol.HubRequestIDMax),
	)
	switch {
	case m.OK && m.Result == nil:
		return errors.Join(err, &protocol.FieldError{Field: "result", Reason: "required"})
	case m.OK:
		return errors.Join(err, protocol.Nested("result", m.Result))
	case m.Error == nil:
		return errors.Join(err, &protocol.FieldError{Field: "error", Reason: "required"})
	default:
		return errors.Join(err, protocol.Nested("error", m.Error))
	}
}

// LogValue logs the request, the operation and the error code. Document
// text and inventory stay out of logs.
func (m *HubResult) LogValue() slog.Value {
	attrs := []slog.Attr{
		slog.String("type", m.Type),
		slog.String("requestId", m.RequestID),
		slog.Bool("ok", m.OK),
	}
	if m.Result != nil {
		attrs = append(attrs, slog.String("op", m.Result.Op))
	}
	if m.Error != nil {
		attrs = append(attrs, slog.String("code", m.Error.Code))
	}
	return slog.GroupValue(attrs...)
}

// HubOutcome is the body of a successful hub request. Op names the
// operation, and the fields it carries depend on Op:
//
//   - machines:list: Machines, the inventory array of machines.ts.
//   - document:get: Name, Text and ETag.
//   - document:put: Name and the new ETag.
//   - updates:status, updates:check, updates:cancel: Status, the
//     UpdateStatus object of updates.ts.
//   - updates:start, updates:job: Job, the UpdateJob object of updates.ts.
//   - file:ticket: Ticket and Expires, the expiry in Unix milliseconds.
//
// Machines, Status and Job are JSON the hub encodes from its own types.
// internal/machine and internal/update check those types against the
// payload fixtures.
type HubOutcome struct {
	Op       string          `json:"op"`
	Machines json.RawMessage `json:"machines,omitempty"`
	Name     string          `json:"name,omitempty"`
	Text     *string         `json:"text,omitempty"`
	ETag     string          `json:"etag,omitempty"`
	Status   json.RawMessage `json:"status,omitempty"`
	Job      json.RawMessage `json:"job,omitempty"`
	Ticket   string          `json:"ticket,omitempty"`
	Expires  int64           `json:"expires,omitempty"`
}

func (o *HubOutcome) Validate() error {
	err := protocol.OneOf("op", o.Op, protocol.HubOps...)
	switch o.Op {
	case protocol.HubOpMachinesList:
		err = errors.Join(err, jsonKind("machines", o.Machines, '['))
	case protocol.HubOpDocumentGet:
		err = errors.Join(err, protocol.OneOf("name", o.Name, protocol.HubDocumentNames...),
			protocol.LengthBetween("etag", o.ETag, 1, protocol.HubETagMax))
		if o.Text == nil {
			err = errors.Join(err, &protocol.FieldError{Field: "text", Reason: "required"})
		}
	case protocol.HubOpDocumentPut:
		err = errors.Join(err, protocol.OneOf("name", o.Name, protocol.HubDocumentNames...),
			protocol.LengthBetween("etag", o.ETag, 1, protocol.HubETagMax))
	case protocol.HubOpUpdatesStatus, protocol.HubOpUpdatesCheck, protocol.HubOpUpdatesCancel:
		err = errors.Join(err, jsonKind("status", o.Status, '{'))
	case protocol.HubOpUpdatesStart, protocol.HubOpUpdatesJob:
		err = errors.Join(err, jsonKind("job", o.Job, '{'))
	case protocol.HubOpFileTicket:
		err = errors.Join(err, protocol.Pattern("ticket", o.Ticket, protocol.FileTicketPattern),
			protocol.Between("expires", o.Expires, 1, protocol.MaxSafeInteger))
	}
	return err
}

// jsonKind checks that raw is present and starts an array or an object.
func jsonKind(field string, raw json.RawMessage, open byte) error {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return &protocol.FieldError{Field: field, Reason: "required"}
	}
	if trimmed[0] != open {
		reason := "must be an object"
		if open == '[' {
			reason = "must be an array"
		}
		return &protocol.FieldError{Field: field, Reason: reason}
	}
	return nil
}

// HubError says why a hub request failed. Code is one of the HubCode
// constants. Message is safe to show. A HubError is also an error, so hub
// request handlers return it to pick the code.
type HubError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// NewHubError returns a failure with code and message.
func NewHubError(code, message string) *HubError {
	return &HubError{Code: code, Message: message}
}

func (e *HubError) Error() string { return e.Code + ": " + e.Message }

func (e *HubError) Validate() error {
	return protocol.LengthBetween("code", e.Code, 1, protocol.HubErrorCodeMax)
}
