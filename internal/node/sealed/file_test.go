package sealed

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"tmuxde/internal/node"
	"tmuxde/internal/protocol/client"
	"tmuxde/internal/protocol/server"
	"tmuxde/internal/seal"
	"tmuxde/internal/trust"
)

// fileNode is a fake inner node that opens files below root, with the
// same sentinel errors as the local node. With byPath set its files stat
// the path, not the open file.
type fileNode struct {
	*fakeNode
	root   string
	byPath bool
}

// pathFile is an open file whose Stat looks at the path again.
type pathFile struct {
	*os.File
	path string
}

func (f pathFile) Stat() (os.FileInfo, error) { return os.Stat(f.path) }

func (n *fileNode) OpenFile(_ context.Context, path string) (node.File, error) {
	if !strings.HasPrefix(path, n.root+string(filepath.Separator)) {
		return nil, node.ErrDenied
	}
	info, err := os.Stat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, node.ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, node.ErrNotFile
	}
	f, err := os.Open(path)
	if err != nil || !n.byPath {
		return f, err
	}
	return pathFile{File: f, path: path}, nil
}

// newFileWorld is newWorld with an inner node that opens files below a
// temporary root. It returns the root too.
func newFileWorld(t *testing.T) (*world, string) {
	t.Helper()
	return newFileWorldWith(t, false)
}

// newFileWorldWith is newFileWorld with files that stat their path when
// byPath is set.
func newFileWorldWith(t *testing.T, byPath bool) (*world, string) {
	t.Helper()
	store, err := trust.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	inner := &fileNode{fakeNode: newFakeNode(), root: root, byPath: byPath}
	ep := New(inner, store, WithName("test machine"), WithPollInterval(10*time.Millisecond))
	pk, err := ep.PublicKey()
	if err != nil {
		t.Fatal(err)
	}
	return &world{inner: inner.fakeNode, store: store, ep: ep, node: pk}, root
}

func randomBytes(t *testing.T, n int) []byte {
	t.Helper()
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		t.Fatal(err)
	}
	return b
}

func writeFile(t *testing.T, path string, data []byte) {
	t.Helper()
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
}

// openFile sends file:open and returns the answer.
func (b *browser) openFile(t *testing.T, path string) *server.FileOpened {
	t.Helper()
	if err := b.send(t, &client.FileOpen{Type: "file:open", Path: path}); err != nil {
		t.Fatal(err)
	}
	msg := b.receive(t)
	opened, ok := msg.(*server.FileOpened)
	if !ok {
		t.Fatalf("got %+v, want file:opened", msg)
	}
	return opened
}

// cipherFor builds the browser side cipher from file:opened.
func cipherFor(t *testing.T, m *server.FileOpened) *seal.FileCipher {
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
	return c
}

// decryptAll reads every sealed byte chunk by chunk and opens it.
func decryptAll(t *testing.T, f node.SealedFile, c *seal.FileCipher) []byte {
	t.Helper()
	var out []byte
	for i := range c.Chunks() {
		start := i * seal.SealedChunkSize
		buf := make([]byte, min(f.Size()-start, seal.SealedChunkSize))
		n, err := f.ReadAt(buf, start)
		if n != len(buf) || (err != nil && !errors.Is(err, io.EOF)) {
			t.Fatalf("chunk %d: read %d of %d: %v", i, n, len(buf), err)
		}
		plain, err := c.OpenChunk(i, buf)
		if err != nil {
			t.Fatalf("chunk %d: %v", i, err)
		}
		out = append(out, plain...)
	}
	return out
}

func TestFileOpenAndRead(t *testing.T) {
	w, root := newFileWorld(t)
	b := w.connect(t, 1, w.addDevice(t))
	for _, size := range []int{0, 1, seal.FileChunkSize, 2*seal.FileChunkSize + 100} {
		path := filepath.Join(root, "data.bin")
		data := randomBytes(t, size)
		writeFile(t, path, data)
		m := b.openFile(t, path)
		if m.Path != path || m.Size != int64(size) || m.ChunkSize != seal.FileChunkSize || len(m.FileID) != 32 {
			t.Fatalf("file:opened = %+v", m)
		}
		f, err := w.ep.OpenSealedFile(t.Context(), m.FileID)
		if err != nil {
			t.Fatal(err)
		}
		if f.Size() != seal.SealedFileSize(int64(size)) {
			t.Fatalf("size %d: sealed size %d, want %d", size, f.Size(), seal.SealedFileSize(int64(size)))
		}
		if got := decryptAll(t, f, cipherFor(t, m)); !bytes.Equal(got, data) {
			t.Fatalf("size %d: plaintext differs", size)
		}
		if err := f.Close(); err != nil {
			t.Fatal(err)
		}
	}
	select {
	case msg := <-w.inner.handled:
		t.Fatalf("inner node got %s", msg.WireType())
	default:
	}
}

func TestFileIDsAndKeysAreFresh(t *testing.T) {
	w, root := newFileWorld(t)
	b := w.connect(t, 1, w.addDevice(t))
	path := filepath.Join(root, "a.txt")
	writeFile(t, path, []byte("hello"))
	first, second := b.openFile(t, path), b.openFile(t, path)
	if first.FileID == second.FileID || first.Key == second.Key {
		t.Fatal("two opens share a file ID or key")
	}
}

func TestFileRangeAtChunkBorders(t *testing.T) {
	w, root := newFileWorld(t)
	b := w.connect(t, 1, w.addDevice(t))
	path := filepath.Join(root, "video.mp4")
	data := randomBytes(t, 3*seal.FileChunkSize+7)
	writeFile(t, path, data)
	m := b.openFile(t, path)
	c := cipherFor(t, m)
	f, err := w.ep.OpenSealedFile(t.Context(), m.FileID)
	if err != nil {
		t.Fatal(err)
	}
	total := f.Size()

	// A range from inside chunk 0 to inside chunk 2 holds chunk 1 whole,
	// sealed in the same call.
	off := int64(seal.SealedChunkSize - 5)
	buf := make([]byte, seal.SealedChunkSize+10)
	if n, err := f.ReadAt(buf, off); n != len(buf) || err != nil {
		t.Fatalf("read %d: %v", n, err)
	}
	plain, err := c.OpenChunk(1, buf[5:5+seal.SealedChunkSize])
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(plain, data[seal.FileChunkSize:2*seal.FileChunkSize]) {
		t.Fatal("chunk 1 differs")
	}

	// Two whole chunks in one call.
	buf = make([]byte, 2*seal.SealedChunkSize)
	if n, err := f.ReadAt(buf, 2*seal.SealedChunkSize); n != int(total-2*seal.SealedChunkSize) || !errors.Is(err, io.EOF) {
		t.Fatalf("tail read %d of %d: %v", n, total-2*seal.SealedChunkSize, err)
	}
	if plain, err := c.OpenChunk(3, buf[seal.SealedChunkSize:total-2*seal.SealedChunkSize]); err != nil || !bytes.Equal(plain, data[3*seal.FileChunkSize:]) {
		t.Fatalf("last chunk: %v", err)
	}

	// The end of the file.
	if n, err := f.ReadAt(make([]byte, 10), total-3); n != 3 || !errors.Is(err, io.EOF) {
		t.Fatalf("read past end = %d, %v", n, err)
	}
	if n, err := f.ReadAt(make([]byte, 10), total); n != 0 || !errors.Is(err, io.EOF) {
		t.Fatalf("read at end = %d, %v", n, err)
	}
	if _, err := f.ReadAt(make([]byte, 10), -1); err == nil {
		t.Fatal("negative offset accepted")
	}
	// A single byte in the middle of a chunk is still served.
	if n, err := f.ReadAt(make([]byte, 1), seal.SealedChunkSize+100); n != 1 || err != nil {
		t.Fatalf("one byte = %d, %v", n, err)
	}
}

func TestFileChanged(t *testing.T) {
	w, root := newFileWorld(t)
	b := w.connect(t, 1, w.addDevice(t))
	path := filepath.Join(root, "log.txt")
	writeFile(t, path, randomBytes(t, 2*seal.FileChunkSize))
	m := b.openFile(t, path)
	f, err := w.ep.OpenSealedFile(t.Context(), m.FileID)
	if err != nil {
		t.Fatal(err)
	}

	// Grown: the lookup and every read fail.
	out, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := out.Write([]byte("more")); err != nil {
		t.Fatal(err)
	}
	out.Close()
	if _, err := w.ep.OpenSealedFile(t.Context(), m.FileID); !errors.Is(err, node.ErrFileChanged) {
		t.Fatalf("open after growth = %v, want ErrFileChanged", err)
	}
	if _, err := f.ReadAt(make([]byte, seal.SealedChunkSize), 0); !errors.Is(err, node.ErrFileChanged) {
		t.Fatalf("read after growth = %v, want ErrFileChanged", err)
	}

	// Shrunk.
	if err := os.Truncate(path, 10); err != nil {
		t.Fatal(err)
	}
	if _, err := f.ReadAt(make([]byte, seal.SealedChunkSize), seal.SealedChunkSize); !errors.Is(err, node.ErrFileChanged) {
		t.Fatalf("read after shrink = %v, want ErrFileChanged", err)
	}

	// Opening again gives a new ID over the new size.
	again := b.openFile(t, path)
	if again.Size != 10 || again.FileID == m.FileID {
		t.Fatalf("reopen = %+v", again)
	}
	f2, err := w.ep.OpenSealedFile(t.Context(), again.FileID)
	if err != nil {
		t.Fatal(err)
	}
	if got := decryptAll(t, f2, cipherFor(t, again)); len(got) != 10 {
		t.Fatalf("reopened read %d bytes", len(got))
	}
}

func TestFileChangedSameSize(t *testing.T) {
	w, root := newFileWorld(t)
	b := w.connect(t, 1, w.addDevice(t))
	path := filepath.Join(root, "notes.txt")
	writeFile(t, path, randomBytes(t, 2*seal.FileChunkSize))
	m := b.openFile(t, path)
	f, err := w.ep.OpenSealedFile(t.Context(), m.FileID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.ReadAt(make([]byte, seal.SealedChunkSize), 0); err != nil {
		t.Fatalf("read before edit: %v", err)
	}

	// Same size edit in place. Only the modification time tells. Set it
	// apart, since a fast edit may land in the same clock tick.
	writeFile(t, path, randomBytes(t, 2*seal.FileChunkSize))
	later := time.Now().Add(time.Hour)
	if err := os.Chtimes(path, later, later); err != nil {
		t.Fatal(err)
	}
	if _, err := w.ep.OpenSealedFile(t.Context(), m.FileID); !errors.Is(err, node.ErrFileChanged) {
		t.Fatalf("open after edit = %v, want ErrFileChanged", err)
	}
	if _, err := f.ReadAt(make([]byte, seal.SealedChunkSize), seal.SealedChunkSize); !errors.Is(err, node.ErrFileChanged) {
		t.Fatalf("read after edit = %v, want ErrFileChanged", err)
	}
}

func TestFileReplacedSameSizeAndTime(t *testing.T) {
	w, root := newFileWorldWith(t, true)
	b := w.connect(t, 1, w.addDevice(t))
	path := filepath.Join(root, "notes.txt")
	writeFile(t, path, randomBytes(t, seal.FileChunkSize))
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	m := b.openFile(t, path)
	f, err := w.ep.OpenSealedFile(t.Context(), m.FileID)
	if err != nil {
		t.Fatal(err)
	}

	// Another file with the same size and time takes the path.
	next := filepath.Join(root, "next.txt")
	writeFile(t, next, randomBytes(t, seal.FileChunkSize))
	if err := os.Chtimes(next, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(next, path); err != nil {
		t.Fatal(err)
	}
	if _, err := w.ep.OpenSealedFile(t.Context(), m.FileID); !errors.Is(err, node.ErrFileChanged) {
		t.Fatalf("open after replace = %v, want ErrFileChanged", err)
	}
	if _, err := f.ReadAt(make([]byte, seal.SealedChunkSize), 0); !errors.Is(err, node.ErrFileChanged) {
		t.Fatalf("read after replace = %v, want ErrFileChanged", err)
	}
}

func TestFileDiesWithConnection(t *testing.T) {
	w, root := newFileWorld(t)
	b := w.connect(t, 1, w.addDevice(t))
	path := filepath.Join(root, "a.txt")
	writeFile(t, path, []byte("hello"))
	m := b.openFile(t, path)
	f, err := w.ep.OpenSealedFile(t.Context(), m.FileID)
	if err != nil {
		t.Fatal(err)
	}
	w.ep.CloseSealed(1)
	if _, err := w.ep.OpenSealedFile(t.Context(), m.FileID); !errors.Is(err, node.ErrNotFound) {
		t.Fatalf("open after close = %v, want ErrNotFound", err)
	}
	if _, err := f.ReadAt(make([]byte, 10), 0); !errors.Is(err, node.ErrNotFound) {
		t.Fatalf("read after close = %v, want ErrNotFound", err)
	}
	w.ep.filesMu.Lock()
	left := len(w.ep.files)
	w.ep.filesMu.Unlock()
	if left != 0 {
		t.Fatalf("%d files left open", left)
	}
}

// A revoked device loses its open files at once, not when the hub gets to
// CloseSealed. A read in flight fails, the ID reads as not found and the
// connection sends nothing more. This holds for a revoke by another device
// and for the sweep after a revoke from the CLI.
func TestFileClosesOnRevoke(t *testing.T) {
	for _, how := range []string{"message", "sweep"} {
		t.Run(how, func(t *testing.T) {
			w, root := newFileWorld(t)
			if how == "message" {
				// No sweep within the test, so only the message revokes.
				w.ep.interval = time.Hour
			}
			admin := w.connect(t, 1, w.addDevice(t))
			gone := w.addDevice(t)
			b := w.connect(t, 2, gone)
			path := filepath.Join(root, "a.txt")
			writeFile(t, path, []byte("hello"))
			m := b.openFile(t, path)
			f, err := w.ep.OpenSealedFile(t.Context(), m.FileID)
			if err != nil {
				t.Fatal(err)
			}
			id := gone.PublicKey().DeviceID()
			if how == "message" {
				if err := admin.send(t, &client.DeviceRevoke{Type: "device:revoke", ID: id}); err != nil {
					t.Fatal(err)
				}
				admin.wantDevices(t)
			} else if _, err := w.store.RevokeDevice(id); err != nil {
				t.Fatal(err)
			}
			b.out.waitClosed(t)
			// CloseSealed has not run. The files are gone anyway.
			if _, err := w.ep.OpenSealedFile(t.Context(), m.FileID); !errors.Is(err, node.ErrNotFound) {
				t.Fatalf("open after revoke = %v, want ErrNotFound", err)
			}
			if _, err := f.ReadAt(make([]byte, 10), 0); !errors.Is(err, node.ErrNotFound) {
				t.Fatalf("read after revoke = %v, want ErrNotFound", err)
			}
			if err := b.send(t, &client.FileOpen{Type: "file:open", Path: path}); err == nil {
				t.Fatal("revoked connection opened a file")
			}
			w.ep.filesMu.Lock()
			left := len(w.ep.files)
			w.ep.filesMu.Unlock()
			if left != 0 {
				t.Fatalf("%d files left open", left)
			}
			sink := w.inner.sink(t, 2)
			if err := sink.Send(t.Context(), &server.Error{Type: "error", Code: "TEST", Message: "late"}); !errors.Is(err, ErrClosed) {
				t.Fatalf("send after revoke = %v, want ErrClosed", err)
			}
		})
	}
}

func TestFileClose(t *testing.T) {
	w, root := newFileWorld(t)
	d := w.addDevice(t)
	a, other := w.connect(t, 1, d), w.connect(t, 2, d)
	path := filepath.Join(root, "a.txt")
	writeFile(t, path, []byte("hello"))
	mine, theirs := a.openFile(t, path), other.openFile(t, path)

	// Another connection's ID is ignored.
	if err := a.send(t, &client.FileClose{Type: "file:close", FileID: theirs.FileID}); err != nil {
		t.Fatal(err)
	}
	if _, err := w.ep.OpenSealedFile(t.Context(), theirs.FileID); err != nil {
		t.Fatalf("other connection's file closed: %v", err)
	}
	if err := a.send(t, &client.FileClose{Type: "file:close", FileID: mine.FileID}); err != nil {
		t.Fatal(err)
	}
	if _, err := w.ep.OpenSealedFile(t.Context(), mine.FileID); !errors.Is(err, node.ErrNotFound) {
		t.Fatalf("closed file = %v, want ErrNotFound", err)
	}
	// An unknown ID gets no answer and keeps the socket.
	if err := a.send(t, &client.FileClose{Type: "file:close", FileID: strings.Repeat("0", 32)}); err != nil {
		t.Fatal(err)
	}
	if a.out.isClosed() {
		t.Fatal("socket closed")
	}
}

func TestFileCap(t *testing.T) {
	w, root := newFileWorld(t)
	b := w.connect(t, 1, w.addDevice(t))
	path := filepath.Join(root, "a.txt")
	writeFile(t, path, []byte("hello"))
	ids := make([]string, maxOpenFiles)
	for i := range ids {
		ids[i] = b.openFile(t, path).FileID
	}
	// Using the first file makes the second the least recently used.
	if _, err := w.ep.OpenSealedFile(t.Context(), ids[0]); err != nil {
		t.Fatal(err)
	}
	extra := b.openFile(t, path).FileID
	if _, err := w.ep.OpenSealedFile(t.Context(), ids[1]); !errors.Is(err, node.ErrNotFound) {
		t.Fatalf("least recently used file = %v, want ErrNotFound", err)
	}
	for _, id := range append([]string{ids[0], extra}, ids[2:]...) {
		if _, err := w.ep.OpenSealedFile(t.Context(), id); err != nil {
			t.Fatalf("file %s: %v", id, err)
		}
	}
	w.ep.filesMu.Lock()
	open := len(w.ep.files)
	w.ep.filesMu.Unlock()
	if open != maxOpenFiles {
		t.Fatalf("%d files open, want %d", open, maxOpenFiles)
	}
}

func TestFileOpenErrors(t *testing.T) {
	w, root := newFileWorld(t)
	b := w.connect(t, 1, w.addDevice(t))
	for _, tt := range []struct {
		name, path, code, text string
	}{
		{"outside", "/etc/passwd", codeAccessDenied, textAccessDenied},
		{"relative", "a.txt", codeAccessDenied, textAccessDenied},
		{"directory", filepath.Join(root, "dir"), CodeHandlerError, textNotFile},
		{"missing", filepath.Join(root, "absent"), CodeHandlerError, textNotFound},
	} {
		if tt.name == "directory" {
			if err := os.Mkdir(tt.path, 0o700); err != nil {
				t.Fatal(err)
			}
		}
		if err := b.send(t, &client.FileOpen{Type: "file:open", Path: tt.path}); err != nil {
			t.Fatalf("%s: %v", tt.name, err)
		}
		if e := b.wantError(t, tt.code); e.Message != tt.text {
			t.Errorf("%s: message %q, want %q", tt.name, e.Message, tt.text)
		}
	}
	w.ep.filesMu.Lock()
	open := len(w.ep.files)
	w.ep.filesMu.Unlock()
	if open != 0 {
		t.Fatalf("%d files open after failures", open)
	}
}

func TestFileOpenWithoutFileAccess(t *testing.T) {
	w := newWorld(t)
	b := w.connect(t, 1, w.addDevice(t))
	if err := b.send(t, &client.FileOpen{Type: "file:open", Path: "/tmp/x"}); err != nil {
		t.Fatal(err)
	}
	if e := b.wantError(t, CodeHandlerError); e.Message != textFilesUnavailable {
		t.Fatalf("message %q", e.Message)
	}
}

func TestOpenSealedFileUnknownID(t *testing.T) {
	w, _ := newFileWorld(t)
	for _, id := range []string{"", "zz", strings.Repeat("a", 32), strings.Repeat("A", 32), "../../etc/passwd"} {
		if _, err := w.ep.OpenSealedFile(t.Context(), id); !errors.Is(err, node.ErrNotFound) {
			t.Errorf("%q: %v, want ErrNotFound", id, err)
		}
	}
}
