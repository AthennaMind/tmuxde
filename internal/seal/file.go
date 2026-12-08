package seal

import (
	"bytes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
)

// File chunk sizes. Chunk i on the wire is nonce12 ‖ GCM(fileKey, nonce12,
// aad, plaintext) with aad = "tmuxde v2 file" ‖ fileId ‖ u64(i) ‖ u8(last)
// ‖ u64(size).
const (
	// FileChunkSize is the plaintext size of every chunk but the last.
	FileChunkSize = 65536
	// FileKeySize is the random per-file AES-256 key.
	FileKeySize = 32
	// FileIDSize is the random file ID.
	FileIDSize = 16
	// FileChunkOverhead is the nonce plus the tag.
	FileChunkOverhead = ivSize + TagSize
	// SealedChunkSize is a full sealed chunk.
	SealedChunkSize = FileChunkSize + FileChunkOverhead
)

// ErrFileChunk reports a chunk index or length that does not fit the file.
var ErrFileChunk = errors.New("seal: invalid file chunk")

// FileChunkCount returns n = max(1, ceil(size/65536)). An empty file is
// one empty chunk.
func FileChunkCount(size int64) int64 {
	if size <= 0 {
		return 1
	}
	return (size + FileChunkSize - 1) / FileChunkSize
}

// SealedFileSize returns size + 28n.
func SealedFileSize(size int64) int64 {
	return max(size, 0) + FileChunkOverhead*FileChunkCount(size)
}

// chunkPlainSize is the plaintext size of chunk i.
func chunkPlainSize(size, i int64) int64 {
	return min(size-i*FileChunkSize, FileChunkSize)
}

// FileCipher seals and opens the chunks of one file. It keeps no state
// between chunks.
type FileCipher struct {
	aead cipher.AEAD
	id   [FileIDSize]byte
	size int64
	n    int64
}

// NewFileCipher keys one file. size is the plaintext size. It is bound
// into every chunk.
func NewFileCipher(fileKey, fileID []byte, size int64) (*FileCipher, error) {
	if len(fileKey) != FileKeySize || len(fileID) != FileIDSize {
		return nil, fmt.Errorf("%w: want %d byte file key and %d byte file ID", ErrKey, FileKeySize, FileIDSize)
	}
	if size < 0 {
		return nil, fmt.Errorf("%w: negative file size", ErrFileChunk)
	}
	aead, err := newGCM(fileKey)
	if err != nil {
		return nil, err
	}
	return &FileCipher{aead: aead, id: [FileIDSize]byte(fileID), size: size, n: FileChunkCount(size)}, nil
}

// Chunks returns the chunk count.
func (f *FileCipher) Chunks() int64 { return f.n }

// Size returns the plaintext size.
func (f *FileCipher) Size() int64 { return f.size }

func (f *FileCipher) aad(i int64) []byte {
	b := make([]byte, 0, len(labelFile)+FileIDSize+8+1+8)
	b = append(b, labelFile...)
	b = append(b, f.id[:]...)
	b = binary.BigEndian.AppendUint64(b, uint64(i))
	last := byte(0)
	if i == f.n-1 {
		last = 1
	}
	b = append(b, last)
	return binary.BigEndian.AppendUint64(b, uint64(f.size))
}

func (f *FileCipher) check(i int64) error {
	if i < 0 || i >= f.n {
		return fmt.Errorf("%w: index %d of %d", ErrFileChunk, i, f.n)
	}
	return nil
}

// SealChunk seals chunk index with a random nonce. plaintext must be the
// whole chunk: 65536 bytes, or the rest of the file for the last chunk.
func (f *FileCipher) SealChunk(index int64, plaintext []byte) ([]byte, error) {
	var nonce [ivSize]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return nil, err
	}
	return f.sealChunk(index, plaintext, nonce)
}

func (f *FileCipher) sealChunk(index int64, plaintext []byte, nonce [ivSize]byte) ([]byte, error) {
	if err := f.check(index); err != nil {
		return nil, err
	}
	if want := chunkPlainSize(f.size, index); int64(len(plaintext)) != want {
		return nil, fmt.Errorf("%w: chunk %d is %d bytes, want %d", ErrFileChunk, index, len(plaintext), want)
	}
	out := make([]byte, ivSize, ivSize+len(plaintext)+TagSize)
	copy(out, nonce[:])
	return f.aead.Seal(out, nonce[:], plaintext, f.aad(index)), nil
}

// OpenChunk opens sealed chunk index.
func (f *FileCipher) OpenChunk(index int64, sealed []byte) ([]byte, error) {
	if err := f.check(index); err != nil {
		return nil, err
	}
	if want := chunkPlainSize(f.size, index) + FileChunkOverhead; int64(len(sealed)) != want {
		return nil, fmt.Errorf("%w: sealed chunk %d is %d bytes, want %d", ErrFileChunk, index, len(sealed), want)
	}
	nonce := bytes.Clone(sealed[:ivSize])
	plaintext, err := f.aead.Open(nil, nonce, sealed[ivSize:], f.aad(index))
	if err != nil {
		return nil, ErrDecrypt
	}
	return plaintext, nil
}

// ChunkSpan is a run of whole chunks that covers a byte range. Chunk
// nonces are random, so ranges always map to whole chunks.
type ChunkSpan struct {
	// First and Last are chunk indexes, both included.
	First, Last int64
	// SealedStart and SealedEnd bound the sealed bytes of those chunks,
	// end excluded.
	SealedStart, SealedEnd int64
	// Skip is the offset of the range start inside the first chunk, in
	// the unit of the input range: plaintext for PlainSpan, sealed bytes
	// for SealedSpan.
	Skip int64
}

func spanOf(size, first, last int64) ChunkSpan {
	return ChunkSpan{
		First:       first,
		Last:        last,
		SealedStart: first * SealedChunkSize,
		SealedEnd:   min((last+1)*SealedChunkSize, SealedFileSize(size)),
	}
}

// PlainSpan maps plaintext bytes [start, end) of a file of size bytes to
// whole chunks. It needs 0 <= start < end <= size.
func PlainSpan(size, start, end int64) (ChunkSpan, error) {
	if start < 0 || start >= end || end > size {
		return ChunkSpan{}, fmt.Errorf("%w: plaintext range %d-%d of %d", ErrFileChunk, start, end, size)
	}
	s := spanOf(size, start/FileChunkSize, (end-1)/FileChunkSize)
	s.Skip = start - s.First*FileChunkSize
	return s, nil
}

// SealedSpan maps sealed bytes [start, end) of a file of size plaintext
// bytes to whole chunks. It needs 0 <= start < end <= SealedFileSize(size).
func SealedSpan(size, start, end int64) (ChunkSpan, error) {
	if size < 0 || start < 0 || start >= end || end > SealedFileSize(size) {
		return ChunkSpan{}, fmt.Errorf("%w: sealed range %d-%d of file size %d", ErrFileChunk, start, end, size)
	}
	s := spanOf(size, start/SealedChunkSize, (end-1)/SealedChunkSize)
	s.Skip = start - s.SealedStart
	return s, nil
}
