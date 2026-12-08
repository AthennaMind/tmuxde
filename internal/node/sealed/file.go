package sealed

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"sync"

	"tmuxde/internal/node"
	"tmuxde/internal/protocol"
	"tmuxde/internal/protocol/client"
	"tmuxde/internal/protocol/server"
	"tmuxde/internal/seal"
)

// Sealed file reads. file:open opens the path through the inner node's
// guarded node.FileOpener and keeps the open file under a random file ID
// and key. The hub reads sealed chunks by that ID through OpenSealedFile.
// It never learns the path, the name, the key or the plaintext. A file ID
// belongs to the connection that opened it and closes with it.

// maxOpenFiles caps the open files of one connection. Opening one more
// closes the one used least recently. Its ID then reads as not found, and
// the browser opens the file again.
const maxOpenFiles = 64

// Error code and texts of a failed file:open. They match file:read.
const (
	codeAccessDenied     = "ACCESS_DENIED"
	textAccessDenied     = "Path outside allowed directories"
	textNotFile          = "Not a file"
	textNotFound         = "No such file or directory"
	textOpenFailed       = "Open failed"
	textFilesUnavailable = "File access is not available"
)

var _ node.SealedFiles = (*Endpoint)(nil)

// openFile is one file a connection opened with file:open.
type openFile struct {
	id     string
	conn   *conn
	file   node.File
	cipher *seal.FileCipher
	// size is the plaintext size at file:open. A read fails once the file
	// has another size.
	size int64
	// info is the file's stat at file:open. A read fails once the file
	// has another modification time or is another file.
	info fs.FileInfo
	// at reads without moving the file offset. Nil means Seek and Read
	// under mu.
	at io.ReaderAt

	// used orders files for eviction. Endpoint.filesMu guards it.
	used uint64

	mu     sync.Mutex
	closed bool
}

func (f *openFile) close() {
	f.mu.Lock()
	defer f.mu.Unlock()
	if !f.closed {
		f.closed = true
		_ = f.file.Close()
	}
}

func (f *openFile) isClosed() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.closed
}

// check fails when the file closed or changed since file:open. A change
// is another size, another modification time or another file. So a hub
// that keeps old sealed chunks cannot mix them with chunks of an edit, and
// an edit during a read fails instead of tearing the file.
func (f *openFile) check() error {
	if f.isClosed() {
		return node.ErrNotFound
	}
	info, err := f.file.Stat()
	if err != nil {
		return readError(err)
	}
	if info.Size() != f.size || !info.ModTime().Equal(f.info.ModTime()) || !os.SameFile(info, f.info) {
		return node.ErrFileChanged
	}
	return nil
}

// readPlain fills buf with plaintext from off. A short read means the
// file shrank.
func (f *openFile) readPlain(buf []byte, off int64) error {
	if len(buf) == 0 {
		return nil
	}
	if f.at != nil {
		n, err := f.at.ReadAt(buf, off)
		if n == len(buf) {
			return nil
		}
		if err == nil || errors.Is(err, io.EOF) {
			return node.ErrFileChanged
		}
		return readError(err)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.closed {
		return node.ErrNotFound
	}
	if _, err := f.file.Seek(off, io.SeekStart); err != nil {
		return readError(err)
	}
	if _, err := io.ReadFull(f.file, buf); err != nil {
		if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
			return node.ErrFileChanged
		}
		return readError(err)
	}
	return nil
}

// readError turns a read on a file closed in between into ErrNotFound.
func readError(err error) error {
	if errors.Is(err, os.ErrClosed) {
		return node.ErrNotFound
	}
	return err
}

// sealedReader is the hub's view of one open file.
type sealedReader struct{ f *openFile }

func (r sealedReader) Size() int64 { return seal.SealedFileSize(r.f.size) }

func (r sealedReader) Close() error { return nil }

// ReadAt seals every chunk that p touches and copies its part of them.
// It checks the file after reading, so a file that changed in between
// fails as well.
func (r sealedReader) ReadAt(p []byte, off int64) (int, error) {
	f := r.f
	total := seal.SealedFileSize(f.size)
	if off < 0 {
		return 0, fmt.Errorf("sealed: negative offset %d", off)
	}
	if off >= total {
		return 0, io.EOF
	}
	if len(p) == 0 {
		return 0, nil
	}
	end := min(off+int64(len(p)), total)
	span, err := seal.SealedSpan(f.size, off, end)
	if err != nil {
		return 0, err
	}
	plain := make([]byte, min(f.size, seal.FileChunkSize))
	defer clear(plain)
	n := 0
	for i := span.First; i <= span.Last; i++ {
		start := i * seal.FileChunkSize
		buf := plain[:min(f.size-start, seal.FileChunkSize)]
		if err := f.readPlain(buf, start); err != nil {
			return 0, err
		}
		chunk, err := f.cipher.SealChunk(i, buf)
		if err != nil {
			return 0, err
		}
		base := i * seal.SealedChunkSize
		lo := max(off, base) - base
		hi := min(end, base+int64(len(chunk))) - base
		n += copy(p[n:], chunk[lo:hi])
	}
	if err := f.check(); err != nil {
		return 0, err
	}
	if n < len(p) {
		return n, io.EOF
	}
	return n, nil
}

// OpenSealedFile looks up a file by ID across the live connections. It
// fails with node.ErrNotFound for an unknown ID and node.ErrFileChanged
// when the file changed since file:open.
func (e *Endpoint) OpenSealedFile(_ context.Context, fileID string) (node.SealedFile, error) {
	if !protocol.FileIDPattern.MatchString(fileID) {
		return nil, node.ErrNotFound
	}
	e.filesMu.Lock()
	f := e.files[fileID]
	if f != nil {
		e.fileClock++
		f.used = e.fileClock
	}
	e.filesMu.Unlock()
	if f == nil {
		return nil, node.ErrNotFound
	}
	if err := f.check(); err != nil {
		return nil, err
	}
	return sealedReader{f}, nil
}

// addFile registers f for its connection. At the cap it closes the file
// the connection used least recently.
func (e *Endpoint) addFile(f *openFile) error {
	e.filesMu.Lock()
	defer e.filesMu.Unlock()
	c := f.conn
	// A revoked connection opens nothing more. revoke closes the files
	// under filesMu after it marks the connection, so a file added before
	// the mark is closed there.
	if c.isClosed() || c.isRevoked() {
		return ErrClosed
	}
	if c.files == nil {
		c.files = make(map[string]*openFile)
	}
	if len(c.files) >= maxOpenFiles {
		var oldest *openFile
		for _, o := range c.files {
			if oldest == nil || o.used < oldest.used {
				oldest = o
			}
		}
		delete(c.files, oldest.id)
		delete(e.files, oldest.id)
		oldest.close()
	}
	e.fileClock++
	f.used = e.fileClock
	c.files[f.id] = f
	e.files[f.id] = f
	return nil
}

// closeFile closes one file of c. An ID of another connection or an
// unknown one is ignored.
func (e *Endpoint) closeFile(c *conn, fileID string) {
	e.filesMu.Lock()
	f := c.files[fileID]
	if f != nil {
		delete(c.files, fileID)
		delete(e.files, fileID)
	}
	e.filesMu.Unlock()
	if f != nil {
		f.close()
	}
}

// closeFiles closes every file of c. Its IDs read as not found from then.
func (e *Endpoint) closeFiles(c *conn) {
	e.filesMu.Lock()
	files := c.files
	c.files = nil
	for id := range files {
		delete(e.files, id)
	}
	e.filesMu.Unlock()
	for _, f := range files {
		f.close()
	}
}

// openFile answers file:open. Every guard of the inner node applies, and
// the endpoint never opens a path itself.
func (c *conn) openFile(ctx context.Context, m *client.FileOpen) error {
	opener, ok := c.e.inner.(node.FileOpener)
	if !ok {
		return c.reply(ctx, CodeHandlerError, textFilesUnavailable)
	}
	file, err := opener.OpenFile(ctx, m.Path)
	if err != nil {
		return c.openFailed(ctx, err)
	}
	info, err := file.Stat()
	if err == nil && !info.Mode().IsRegular() {
		err = node.ErrNotFile
	}
	if err != nil {
		_ = file.Close()
		return c.openFailed(ctx, err)
	}
	key := make([]byte, seal.FileKeySize)
	defer clear(key)
	id := make([]byte, seal.FileIDSize)
	if _, err := rand.Read(key); err != nil {
		_ = file.Close()
		return err
	}
	if _, err := rand.Read(id); err != nil {
		_ = file.Close()
		return err
	}
	cipher, err := seal.NewFileCipher(key, id, info.Size())
	if err != nil {
		_ = file.Close()
		return err
	}
	f := &openFile{id: hex.EncodeToString(id), conn: c, file: file, cipher: cipher, size: info.Size(), info: info}
	if at, ok := file.(io.ReaderAt); ok {
		f.at = at
	}
	if err := c.e.addFile(f); err != nil {
		_ = file.Close()
		return err
	}
	return sink{c}.Send(ctx, &server.FileOpened{
		Type:      "file:opened",
		Path:      m.Path,
		FileID:    f.id,
		Key:       base64.StdEncoding.EncodeToString(key),
		Size:      f.size,
		ChunkSize: protocol.FileChunkSize,
	})
}

// openFailed answers a failed file:open as file:read answers a failed
// read. The text never holds the path.
func (c *conn) openFailed(ctx context.Context, err error) error {
	switch {
	case errors.Is(err, node.ErrDenied):
		return c.reply(ctx, codeAccessDenied, textAccessDenied)
	case errors.Is(err, node.ErrNotFile):
		return c.reply(ctx, CodeHandlerError, textNotFile)
	case errors.Is(err, node.ErrNotFound):
		return c.reply(ctx, CodeHandlerError, textNotFound)
	}
	// The error may name the path, so it stays out of the log.
	c.e.logger.Debug("file open failed", "conn", uint64(c.id))
	return c.reply(ctx, CodeHandlerError, textOpenFailed)
}
