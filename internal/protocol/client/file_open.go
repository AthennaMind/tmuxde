package client

import (
	"errors"

	"tmuxde/internal/protocol"
)

var fileOpenTypes = map[string]func() Message{
	"file:open":  func() Message { return &FileOpen{} },
	"file:close": func() Message { return &FileClose{} },
}

// FileOpen asks the node to open a file for a sealed download. The node
// checks the path against its guards and answers file:opened with a file
// ID and key, or error. The path never leaves channel N.
type FileOpen struct {
	Type string `json:"type"`
	Path string `json:"path"`
}

func (*FileOpen) WireType() string { return "file:open" }

func (m *FileOpen) Validate() error {
	return protocol.Literal("type", m.Type, "file:open")
}

// FileClose releases a file ID before its connection ends. An unknown ID
// is ignored.
type FileClose struct {
	Type   string `json:"type"`
	FileID string `json:"fileId"`
}

func (*FileClose) WireType() string { return "file:close" }

func (m *FileClose) Validate() error {
	return errors.Join(
		protocol.Literal("type", m.Type, "file:close"),
		protocol.Pattern("fileId", m.FileID, protocol.FileIDPattern),
	)
}
