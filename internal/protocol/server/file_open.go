package server

import (
	"errors"
	"log/slog"

	"tmuxde/internal/protocol"
)

var fileOpenTypes = map[string]func() Message{
	"file:opened": func() Message { return &FileOpened{} },
}

// FileOpened answers file:open. FileID names the open file on GET /file.
// Key is the file key, standard base64 of 32 bytes. Size is the plaintext
// size in bytes and ChunkSize the plaintext chunk size, always
// protocol.FileChunkSize.
type FileOpened struct {
	Type      string `json:"type"`
	Path      string `json:"path"`
	FileID    string `json:"fileId"`
	Key       string `json:"key"`
	Size      int64  `json:"size"`
	ChunkSize int    `json:"chunkSize"`
}

func (*FileOpened) WireType() string { return "file:opened" }

func (m *FileOpened) Validate() error {
	err := errors.Join(
		protocol.Literal("type", m.Type, "file:opened"),
		protocol.Pattern("fileId", m.FileID, protocol.FileIDPattern),
		protocol.Pattern("key", m.Key, protocol.FileKeyPattern),
		protocol.Between("size", m.Size, 0, protocol.MaxSafeInteger),
	)
	if m.ChunkSize != protocol.FileChunkSize {
		err = errors.Join(err, &protocol.FieldError{Field: "chunkSize", Reason: "must be 65536"})
	}
	return err
}

// LogValue keeps the key and the file ID out of logs.
func (m *FileOpened) LogValue() slog.Value {
	return slog.GroupValue(
		slog.String("type", m.Type),
		slog.String("path", m.Path),
		slog.Int64("size", m.Size),
	)
}
