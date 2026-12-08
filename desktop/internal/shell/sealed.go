package shell

// Sealed downloads. The server sends file bytes sealed with a per-file key
// that only the page knows. The page passes that key over the bridge, and
// the app opens each chunk before it writes it. This copies the chunk open
// side of internal/seal in the main module, which the desktop module cannot
// import. Chunk i on the wire is
//
//	nonce12 ‖ AES-256-GCM(fileKey, nonce12, aad, plaintext)
//	aad = "tmuxde v2 file" ‖ fileId ‖ u64(i) ‖ u8(last) ‖ u64(size)
//
// Every chunk holds 65536 plaintext bytes but the last. An empty file is one
// empty chunk. Tests check this against ui/src/protocol/fixtures/seal.

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
)

const (
	// FileKeySize is the per-file AES-256 key.
	FileKeySize = 32
	// FileIDSize is the random file ID.
	FileIDSize = 16
	// MaxSealedFileSize bounds the plaintext size a download may claim.
	MaxSealedFileSize = 1 << 40

	fileChunkSize     = 65536
	fileNonceSize     = 12
	fileTagSize       = 16
	fileChunkOverhead = fileNonceSize + fileTagSize
	fileLabel         = "tmuxde v2 file"
)

// SealedFile names one sealed server file: its key, its ID and its
// plaintext size.
type SealedFile struct {
	Key  []byte
	ID   []byte
	Size int64
}

// fileChunkCount is max(1, ceil(size/65536)).
func fileChunkCount(size int64) int64 {
	if size <= 0 {
		return 1
	}
	return (size + fileChunkSize - 1) / fileChunkSize
}

// sealedFileSize is size + 28 per chunk.
func sealedFileSize(size int64) int64 {
	return size + fileChunkOverhead*fileChunkCount(size)
}

// fileOpener opens the chunks of one file.
type fileOpener struct {
	aead cipher.AEAD
	id   []byte
	size int64
	n    int64
}

func newFileOpener(f SealedFile) (*fileOpener, error) {
	if len(f.Key) != FileKeySize || len(f.ID) != FileIDSize {
		return nil, errors.New("file key or file ID has the wrong length")
	}
	if f.Size < 0 || f.Size > MaxSealedFileSize {
		return nil, errors.New("file size is out of range")
	}
	block, err := aes.NewCipher(f.Key)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	return &fileOpener{aead: aead, id: bytes.Clone(f.ID), size: f.Size, n: fileChunkCount(f.Size)}, nil
}

// plainSize is the plaintext size of chunk i.
func (f *fileOpener) plainSize(i int64) int64 {
	return min(f.size-i*fileChunkSize, fileChunkSize)
}

func (f *fileOpener) aad(i int64) []byte {
	b := make([]byte, 0, len(fileLabel)+FileIDSize+8+1+8)
	b = append(b, fileLabel...)
	b = append(b, f.id...)
	b = binary.BigEndian.AppendUint64(b, uint64(i))
	last := byte(0)
	if i == f.n-1 {
		last = 1
	}
	b = append(b, last)
	return binary.BigEndian.AppendUint64(b, uint64(f.size))
}

// open opens sealed chunk i in place and returns its plaintext. The index,
// the last flag and the size are in the AAD, so a chunk from another
// place, another file or another size does not open.
func (f *fileOpener) open(i int64, sealed []byte) ([]byte, error) {
	if i < 0 || i >= f.n {
		return nil, fmt.Errorf("chunk %d is outside the file", i)
	}
	if int64(len(sealed)) != f.plainSize(i)+fileChunkOverhead {
		return nil, fmt.Errorf("chunk %d has the wrong length", i)
	}
	nonce := bytes.Clone(sealed[:fileNonceSize])
	body := sealed[fileNonceSize:]
	plain, err := f.aead.Open(body[:0], nonce, body, f.aad(i))
	if err != nil {
		return nil, errBadChunk
	}
	return plain, nil
}

var errBadChunk = errors.New("the file did not decrypt. It may have changed on the server. Start the download again")

// copyOpen reads every sealed chunk from r in order, opens it and writes
// the plaintext to w. The stream must end right after the last chunk.
func (f *fileOpener) copyOpen(w io.Writer, r io.Reader) error {
	buf := make([]byte, fileChunkSize+fileChunkOverhead)
	for i := range f.n {
		chunk := buf[:f.plainSize(i)+fileChunkOverhead]
		if _, err := io.ReadFull(r, chunk); err != nil {
			if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
				return errors.New("the download ended early. Start it again")
			}
			return err
		}
		plain, err := f.open(i, chunk)
		if err != nil {
			return err
		}
		if _, err := w.Write(plain); err != nil {
			return err
		}
	}
	var extra [1]byte
	switch n, err := io.ReadFull(r, extra[:]); {
	case n > 0:
		return errors.New("the server sent more data than the file holds")
	case errors.Is(err, io.EOF):
		return nil
	default:
		return err
	}
}

// DownloadSealed fetches the sealed bytes at rawURL and saves the opened
// file to dest. It writes through a temporary file next to dest, so a
// failure leaves neither sealed bytes nor part of the file under dest. The
// caller checks rawURL first, see ParseMessage. An error never holds
// rawURL, since its ticket must not reach a dialog or a log.
func DownloadSealed(ctx context.Context, client *http.Client, rawURL, dest string, file SealedFile) (err error) {
	defer func() { err = withoutURL(err) }()
	f, err := newFileOpener(file)
	if err != nil {
		return err
	}
	// The URL is checked, a redirect target is not.
	c := *client
	c.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return err
	}
	res, err := c.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("the server answered %s. Start the download again", res.Status)
	}
	if res.ContentLength >= 0 && res.ContentLength != sealedFileSize(f.size) {
		return errors.New("the file changed on the server. Start the download again")
	}
	return writeFile(dest, func(w io.Writer) error {
		return f.copyOpen(w, res.Body)
	})
}

// withoutURL drops the request URL from an HTTP client error. Its text
// would show the URL with the ticket.
func withoutURL(err error) error {
	var urlErr *url.Error
	if errors.As(err, &urlErr) {
		return urlErr.Err
	}
	return err
}
