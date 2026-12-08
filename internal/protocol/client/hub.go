package client

import (
	"errors"
	"fmt"
	"log/slog"
	"regexp"

	"tmuxde/internal/protocol"
)

var hubTypes = map[string]func() Message{
	"hub:request": func() Message { return &HubRequest{} },
}

// HubRequest asks the hub for its own data, on channel H. Op picks the
// operation, see protocol.HubOps. Fields other than Type, RequestID and Op
// belong to some operations only, and Validate checks the ones Op needs.
// The hub answers with one server.HubResult carrying RequestID.
type HubRequest struct {
	Type      string `json:"type"`
	RequestID string `json:"requestId"`
	Op        string `json:"op"`
	// Name is the user document of document:get and document:put.
	Name *string `json:"name,omitempty"`
	// IfMatch is the ETag document:put expects, a list of them, or *.
	IfMatch *string `json:"ifMatch,omitempty"`
	// Text is the new document of document:put. The hub stores it as sent.
	Text *string `json:"text,omitempty"`
	// ID is the update job of updates:start, updates:job and
	// updates:cancel.
	ID *string `json:"id,omitempty"`
	// Snapshot is the checked release updates:start installs from.
	Snapshot *string `json:"snapshot,omitempty"`
	// Targets are the component IDs updates:start updates.
	Targets []string `json:"targets,omitempty"`
	// Machine is the machine ID a file:ticket opens /file on, "local" for
	// the local machine.
	Machine *string `json:"machine,omitempty"`
	// FileID is the one file ID a file:ticket opens, from file:opened.
	FileID *string `json:"fileId,omitempty"`
}

func (*HubRequest) WireType() string { return "hub:request" }

func (m *HubRequest) Validate() error {
	err := errors.Join(
		protocol.Literal("type", m.Type, "hub:request"),
		protocol.LengthBetween("requestId", m.RequestID, 1, protocol.HubRequestIDMax),
		protocol.OneOf("op", m.Op, protocol.HubOps...),
	)
	switch m.Op {
	case protocol.HubOpDocumentGet:
		err = errors.Join(err, documentName(m.Name))
	case protocol.HubOpDocumentPut:
		err = errors.Join(err, documentName(m.Name), required("text", m.Text))
		if m.IfMatch == nil {
			err = errors.Join(err, required("ifMatch", m.IfMatch))
		} else {
			err = errors.Join(err, protocol.LengthBetween("ifMatch", *m.IfMatch, 1, protocol.HubIfMatchMax))
		}
	case protocol.HubOpUpdatesStart:
		err = errors.Join(err, updateID("id", m.ID), updateID("snapshot", m.Snapshot), updateTargets(m.Targets))
	case protocol.HubOpUpdatesJob, protocol.HubOpUpdatesCancel:
		err = errors.Join(err, updateID("id", m.ID))
	case protocol.HubOpFileTicket:
		err = errors.Join(err, pattern("machine", m.Machine, protocol.MachineIDPattern),
			pattern("fileId", m.FileID, protocol.FileIDPattern))
	}
	return err
}

// LogValue keeps the document text out of logs.
func (m *HubRequest) LogValue() slog.Value {
	attrs := []slog.Attr{
		slog.String("type", m.Type),
		slog.String("requestId", m.RequestID),
		slog.String("op", m.Op),
	}
	if m.Name != nil {
		attrs = append(attrs, slog.String("name", *m.Name))
	}
	if m.Text != nil {
		attrs = append(attrs, slog.Int("textLength", len(*m.Text)))
	}
	return slog.GroupValue(attrs...)
}

func required[T any](field string, v *T) error {
	if v == nil {
		return &protocol.FieldError{Field: field, Reason: "required"}
	}
	return nil
}

// pattern requires a field and checks it against re.
func pattern(field string, v *string, re *regexp.Regexp) error {
	if v == nil {
		return required(field, v)
	}
	return protocol.Pattern(field, *v, re)
}

func documentName(name *string) error {
	if name == nil {
		return required("name", name)
	}
	return protocol.OneOf("name", *name, protocol.HubDocumentNames...)
}

func updateID(field string, id *string) error {
	if id == nil {
		return required(field, id)
	}
	return protocol.Pattern(field, *id, protocol.HubUpdateIDPattern)
}

// updateTargets mirrors the targets array of updates:start and the
// duplicate rule on ClientMessage.
func updateTargets(targets []string) error {
	if targets == nil {
		return &protocol.FieldError{Field: "targets", Reason: "required"}
	}
	if len(targets) == 0 {
		return &protocol.FieldError{Field: "targets", Reason: "must have at least 1 item"}
	}
	var errs []error
	errs = append(errs, protocol.MaxItems("targets", targets, protocol.HubUpdateTargetsMax))
	seen := make(map[string]bool, len(targets))
	duplicate := false
	for i, target := range targets {
		errs = append(errs, protocol.Pattern(fmt.Sprintf("targets[%d]", i), target, protocol.HubUpdateIDPattern))
		duplicate = duplicate || seen[target]
		seen[target] = true
	}
	if duplicate {
		errs = append(errs, &protocol.FieldError{Field: "targets", Reason: "must not repeat a component"})
	}
	return errors.Join(errs...)
}
