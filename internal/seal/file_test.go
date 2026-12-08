package seal

import (
	"bytes"
	"errors"
	"testing"
)

func newFileCipher(t testing.TB, size int64) *FileCipher {
	t.Helper()
	f, err := NewFileCipher(detBytes("file key", FileKeySize), detBytes("file id", FileIDSize), size)
	if err != nil {
		t.Fatal(err)
	}
	return f
}

func TestFileSizes(t *testing.T) {
	cases := []struct{ size, chunks int64 }{
		{0, 1}, {1, 1}, {65535, 1}, {65536, 1}, {65537, 2}, {131072, 2}, {131073, 3},
	}
	for _, tc := range cases {
		if got := FileChunkCount(tc.size); got != tc.chunks {
			t.Errorf("FileChunkCount(%d) = %d, want %d", tc.size, got, tc.chunks)
		}
		if got := SealedFileSize(tc.size); got != tc.size+28*tc.chunks {
			t.Errorf("SealedFileSize(%d) = %d", tc.size, got)
		}
	}
}

func TestFileRoundTrip(t *testing.T) {
	for _, size := range []int64{0, 13, 65535, 65536, 65537, 200000} {
		f := newFileCipher(t, size)
		data := detBytes("file data", int(size))
		var sealed []byte
		for i := range f.Chunks() {
			start := i * FileChunkSize
			chunk, err := f.SealChunk(i, data[start:min(start+FileChunkSize, size)])
			if err != nil {
				t.Fatal(err)
			}
			sealed = append(sealed, chunk...)
		}
		if int64(len(sealed)) != SealedFileSize(size) {
			t.Fatalf("size %d: sealed %d bytes, want %d", size, len(sealed), SealedFileSize(size))
		}
		var back []byte
		for i := range f.Chunks() {
			start := i * SealedChunkSize
			plain, err := f.OpenChunk(i, sealed[start:min(start+SealedChunkSize, int64(len(sealed)))])
			if err != nil {
				t.Fatalf("size %d chunk %d: %v", size, i, err)
			}
			back = append(back, plain...)
		}
		if !bytes.Equal(back, data) {
			t.Fatalf("size %d did not round trip", size)
		}
	}
}

func TestFileChunkRejects(t *testing.T) {
	size := int64(65536 + 100)
	f := newFileCipher(t, size)
	data := detBytes("file data", int(size))
	c0, err := f.SealChunk(0, data[:65536])
	if err != nil {
		t.Fatal(err)
	}
	c1, err := f.SealChunk(1, data[65536:])
	if err != nil {
		t.Fatal(err)
	}
	again, _ := f.SealChunk(0, data[:65536])
	if bytes.Equal(again[:ivSize], c0[:ivSize]) {
		t.Fatal("chunk nonce repeated")
	}

	if _, err := f.SealChunk(0, data[:100]); !errors.Is(err, ErrFileChunk) {
		t.Errorf("short first chunk: %v", err)
	}
	if _, err := f.SealChunk(2, nil); !errors.Is(err, ErrFileChunk) {
		t.Errorf("index past end: %v", err)
	}
	if _, err := f.SealChunk(-1, nil); !errors.Is(err, ErrFileChunk) {
		t.Errorf("negative index: %v", err)
	}

	flipped := bytes.Clone(c1)
	flipped[len(flipped)-1] ^= 1
	nonceFlipped := bytes.Clone(c1)
	nonceFlipped[0] ^= 1
	otherID, _ := NewFileCipher(detBytes("file key", FileKeySize), detBytes("other id", FileIDSize), size)
	otherSize := newFileCipher(t, size+1)
	otherKey, _ := NewFileCipher(detBytes("other key", FileKeySize), detBytes("file id", FileIDSize), size)
	cases := []struct {
		name  string
		f     *FileCipher
		index int64
		chunk []byte
		want  error
	}{
		{"tampered tag", f, 1, flipped, ErrDecrypt},
		{"tampered nonce", f, 1, nonceFlipped, ErrDecrypt},
		{"wrong file ID", otherID, 1, c1, ErrDecrypt},
		{"wrong size", otherSize, 1, c1, ErrFileChunk},
		{"wrong key", otherKey, 1, c1, ErrDecrypt},
		{"swapped index", f, 0, append(bytes.Clone(c1), make([]byte, 65436)...), ErrDecrypt},
		{"truncated", f, 1, c1[:len(c1)-1], ErrFileChunk},
		{"past end", f, 2, c1, ErrFileChunk},
	}
	for _, tc := range cases {
		if _, err := tc.f.OpenChunk(tc.index, tc.chunk); !errors.Is(err, tc.want) {
			t.Errorf("%s: got %v, want %v", tc.name, err, tc.want)
		}
	}

	// The last flag is bound: a one chunk file cannot pass as the first of
	// two chunks.
	one := newFileCipher(t, 65536)
	whole, _ := one.SealChunk(0, data[:65536])
	if _, err := f.OpenChunk(0, whole); !errors.Is(err, ErrDecrypt) {
		t.Errorf("last chunk accepted as first: %v", err)
	}

	if _, err := NewFileCipher(make([]byte, 16), make([]byte, FileIDSize), 1); !errors.Is(err, ErrKey) {
		t.Errorf("short key: %v", err)
	}
	if _, err := NewFileCipher(make([]byte, FileKeySize), make([]byte, FileIDSize), -1); !errors.Is(err, ErrFileChunk) {
		t.Errorf("negative size: %v", err)
	}
}

func TestFileSpans(t *testing.T) {
	const sc = SealedChunkSize
	size := int64(3*65536 + 10)
	end := SealedFileSize(size)
	cases := []struct {
		name       string
		sealed     bool
		start, end int64
		want       ChunkSpan
	}{
		{"first byte", false, 0, 1, ChunkSpan{0, 0, 0, sc, 0}},
		{"inside chunk 1", false, 65540, 65600, ChunkSpan{1, 1, sc, 2 * sc, 4}},
		{"across chunks", false, 65535, 65537, ChunkSpan{0, 1, 0, 2 * sc, 65535}},
		{"tail", false, 3 * 65536, size, ChunkSpan{3, 3, 3 * sc, end, 0}},
		{"whole", false, 0, size, ChunkSpan{0, 3, 0, end, 0}},
		{"sealed probe", true, 0, 2, ChunkSpan{0, 0, 0, sc, 0}},
		{"sealed aligned", true, sc, 2 * sc, ChunkSpan{1, 1, sc, 2 * sc, 0}},
		{"sealed unaligned", true, sc + 5, 2*sc + 1, ChunkSpan{1, 2, sc, 3 * sc, 5}},
		{"sealed tail", true, end - 1, end, ChunkSpan{3, 3, 3 * sc, end, end - 1 - 3*sc}},
	}
	for _, tc := range cases {
		span := PlainSpan
		if tc.sealed {
			span = SealedSpan
		}
		got, err := span(size, tc.start, tc.end)
		if err != nil || got != tc.want {
			t.Errorf("%s: got %+v %v, want %+v", tc.name, got, err, tc.want)
		}
	}
	for _, r := range [][2]int64{{-1, 1}, {5, 5}, {6, 5}, {0, size + 1}} {
		if _, err := PlainSpan(size, r[0], r[1]); !errors.Is(err, ErrFileChunk) {
			t.Errorf("PlainSpan %v: %v", r, err)
		}
	}
	if _, err := SealedSpan(size, 0, end+1); !errors.Is(err, ErrFileChunk) {
		t.Errorf("SealedSpan past end: %v", err)
	}
	if got, err := SealedSpan(0, 0, 28); err != nil || got != (ChunkSpan{0, 0, 0, 28, 0}) {
		t.Errorf("empty file: %+v %v", got, err)
	}
}
