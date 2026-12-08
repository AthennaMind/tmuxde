package shell

import (
	"bytes"
	"cmp"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// hexBytes reads the lower case hex strings of the seal vector files.
type hexBytes []byte

func (h *hexBytes) UnmarshalJSON(data []byte) error {
	var s string
	if err := json.Unmarshal(data, &s); err != nil {
		return err
	}
	b, err := hex.DecodeString(s)
	*h = b
	return err
}

// fileVector is one entry of file.json. The Go generator is
// internal/seal/vectors_test.go in the main module.
type fileVector struct {
	Name    string   `json:"name"`
	FileKey hexBytes `json:"fileKey"`
	FileID  hexBytes `json:"fileId"`
	Size    int64    `json:"size"`
	Chunks  []struct {
		Index     int64    `json:"index"`
		Last      bool     `json:"last"`
		Nonce     hexBytes `json:"nonce"`
		Plaintext hexBytes `json:"plaintext"`
		Sealed    hexBytes `json:"sealed"`
	} `json:"chunks"`
}

// fileVectors reads ui/src/protocol/fixtures/seal/file.json. It walks up
// from the working directory like internal/protocol in the main module.
func fileVectors(t *testing.T) []fileVector {
	t.Helper()
	dir, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	for {
		path := filepath.Join(dir, "ui", "src", "protocol", "fixtures", "seal", "file.json")
		data, err := os.ReadFile(path)
		if err == nil {
			var vs []fileVector
			if err := json.Unmarshal(data, &vs); err != nil {
				t.Fatalf("%s: %v", path, err)
			}
			if len(vs) == 0 {
				t.Fatalf("%s holds no vectors", path)
			}
			return vs
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			t.Fatal("ui/src/protocol/fixtures/seal/file.json not found above the working directory")
		}
		dir = parent
	}
}

func (v fileVector) file() SealedFile {
	return SealedFile{Key: v.FileKey, ID: v.FileID, Size: v.Size}
}

func (v fileVector) sealed() []byte {
	var out []byte
	for _, c := range v.Chunks {
		out = append(out, c.Sealed...)
	}
	return out
}

func (v fileVector) plaintext() []byte {
	out := []byte{}
	for _, c := range v.Chunks {
		out = append(out, c.Plaintext...)
	}
	return out
}

func TestFileVectors(t *testing.T) {
	for _, v := range fileVectors(t) {
		f, err := newFileOpener(v.file())
		if err != nil {
			t.Fatalf("%s: %v", v.Name, err)
		}
		if int64(len(v.Chunks)) != fileChunkCount(v.Size) {
			t.Fatalf("%s: %d chunks, want %d", v.Name, len(v.Chunks), fileChunkCount(v.Size))
		}
		if got := int64(len(v.sealed())); got != sealedFileSize(v.Size) {
			t.Fatalf("%s: sealed size %d, want %d", v.Name, got, sealedFileSize(v.Size))
		}
		for i, c := range v.Chunks {
			if c.Index != int64(i) || c.Last != (i == len(v.Chunks)-1) {
				t.Fatalf("%s chunk %d: index %d last %v", v.Name, i, c.Index, c.Last)
			}
			if !bytes.Equal(c.Sealed[:fileNonceSize], c.Nonce) {
				t.Fatalf("%s chunk %d: sealed chunk does not start with its nonce", v.Name, i)
			}
			got, err := f.open(c.Index, bytes.Clone(c.Sealed))
			if err != nil || !bytes.Equal(got, c.Plaintext) {
				t.Fatalf("%s chunk %d: open = %x, %v", v.Name, i, got, err)
			}
		}
		var out bytes.Buffer
		if err := f.copyOpen(&out, bytes.NewReader(v.sealed())); err != nil || !bytes.Equal(out.Bytes(), v.plaintext()) {
			t.Fatalf("%s: stream open: %v", v.Name, err)
		}

		// Any other size, file ID or key must not open.
		last := int64(len(v.Chunks) - 1)
		sealed := v.Chunks[last].Sealed
		for name, other := range map[string]SealedFile{
			"size":    {Key: v.FileKey, ID: v.FileID, Size: v.Size + fileChunkSize},
			"file ID": {Key: v.FileKey, ID: flip(v.FileID), Size: v.Size},
			"key":     {Key: flip(v.FileKey), ID: v.FileID, Size: v.Size},
		} {
			o, err := newFileOpener(other)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := o.open(last, bytes.Clone(sealed)); err == nil {
				t.Errorf("%s: last chunk opened with another %s", v.Name, name)
			}
		}
		if _, err := f.open(last, flip(sealed)); err == nil {
			t.Errorf("%s: changed chunk opened", v.Name)
		}
		if _, err := f.open(last+1, bytes.Clone(sealed)); err == nil {
			t.Errorf("%s: chunk past the end opened", v.Name)
		}
	}
}

// flip returns b with its last bit changed.
func flip(b []byte) []byte {
	out := bytes.Clone(b)
	out[len(out)-1] ^= 1
	return out
}

// specChunk seals one chunk from the spec text, with the index, last flag
// and size given apart from the file.
func specChunk(t *testing.T, f SealedFile, index int64, last bool, size int64, plain []byte) []byte {
	t.Helper()
	block, err := aes.NewCipher(f.Key)
	if err != nil {
		t.Fatal(err)
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		t.Fatal(err)
	}
	aad := binary.BigEndian.AppendUint64(append([]byte("tmuxde v2 file"), f.ID...), uint64(index))
	flag := byte(0)
	if last {
		flag = 1
	}
	aad = binary.BigEndian.AppendUint64(append(aad, flag), uint64(size))
	nonce := make([]byte, fileNonceSize)
	_, _ = rand.Read(nonce)
	return aead.Seal(nonce, nonce, plain, aad)
}

// sealFile seals data the way a node does, with random nonces.
func sealFile(t *testing.T, f SealedFile, data []byte) []byte {
	t.Helper()
	n := fileChunkCount(f.Size)
	var out []byte
	for i := range n {
		start := i * fileChunkSize
		end := min(start+fileChunkSize, f.Size)
		out = append(out, specChunk(t, f, i, i == n-1, f.Size, data[start:end])...)
	}
	return out
}

func TestOpenChecksPlace(t *testing.T) {
	file, data := randomFile(t, fileChunkSize+10)
	o, err := newFileOpener(file)
	if err != nil {
		t.Fatal(err)
	}
	full, tail := data[:fileChunkSize], data[fileChunkSize:]
	if got, err := o.open(1, specChunk(t, file, 1, true, file.Size, tail)); err != nil || !bytes.Equal(got, tail) {
		t.Fatalf("right chunk: %v", err)
	}
	for name, sealed := range map[string][]byte{
		"last flag on chunk 0":    specChunk(t, file, 0, true, file.Size, full),
		"no last flag on chunk 1": specChunk(t, file, 1, false, file.Size, tail),
		"index 1 at 0":            specChunk(t, file, 1, false, file.Size, full),
		"other size":              specChunk(t, file, 1, true, file.Size+1, tail),
	} {
		index := int64(0)
		if len(sealed) == len(tail)+fileChunkOverhead {
			index = 1
		}
		if _, err := o.open(index, sealed); err == nil {
			t.Errorf("%s opened", name)
		}
	}
}

func randomFile(t *testing.T, size int64) (SealedFile, []byte) {
	t.Helper()
	f := SealedFile{Key: make([]byte, FileKeySize), ID: make([]byte, FileIDSize), Size: size}
	data := make([]byte, size)
	_, _ = rand.Read(f.Key)
	_, _ = rand.Read(f.ID)
	_, _ = rand.Read(data)
	return f, data
}

func TestDownloadSealed(t *testing.T) {
	file, data := randomFile(t, 2*fileChunkSize+100)
	sealed := sealFile(t, file, data)
	chunk := fileChunkSize + fileChunkOverhead
	swapped := append(append(bytes.Clone(sealed[chunk:2*chunk]), sealed[:chunk]...), sealed[2*chunk:]...)
	other, _ := randomFile(t, file.Size)
	vectors := fileVectors(t)
	vector := vectors[len(vectors)-1]

	var body []byte
	status := http.StatusOK
	// stream leaves Content-Length out, so only the chunks can tell a
	// wrong size.
	stream := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/file" || r.Header.Get("Authorization") != "" {
			http.NotFound(w, r)
			return
		}
		if status == http.StatusFound {
			http.Redirect(w, r, "/elsewhere", status)
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		if !stream {
			w.Header().Set("Content-Length", strconv.Itoa(len(body)))
		}
		w.WriteHeader(status)
		half := len(body) / 2
		_, _ = w.Write(body[:half])
		w.(http.Flusher).Flush()
		_, _ = w.Write(body[half:])
	}))
	defer srv.Close()
	ctx := context.Background()
	url := srv.URL + "/file?machine=local&id=" + hex.EncodeToString(file.ID) + "&ticket=t"

	dir := t.TempDir()
	dest := filepath.Join(dir, "a.bin")
	body = sealed
	for _, s := range []bool{false, true} {
		stream = s
		if err := DownloadSealed(ctx, srv.Client(), url, dest, file); err != nil {
			t.Fatalf("stream %v: %v", s, err)
		}
		if got, _ := os.ReadFile(dest); !bytes.Equal(got, data) {
			t.Fatalf("stream %v: saved %d bytes that differ from the file", s, len(got))
		}
	}
	body, stream = vector.sealed(), false
	if err := DownloadSealed(ctx, srv.Client(), url, dest, vector.file()); err != nil {
		t.Fatalf("vector %s: %v", vector.Name, err)
	}
	if got, _ := os.ReadFile(dest); !bytes.Equal(got, vector.plaintext()) {
		t.Fatalf("vector %s: saved bytes differ", vector.Name)
	}
	if info, err := os.Stat(dest); err != nil || info.Mode().Perm() != 0o644 {
		t.Fatalf("saved file mode = %v, %v", info.Mode(), err)
	}
	if err := os.Remove(dest); err != nil {
		t.Fatal(err)
	}

	smaller := file
	smaller.Size--
	for _, tc := range []struct {
		name   string
		body   []byte
		file   SealedFile
		status int
		stream bool
		want   string
	}{
		{name: "truncated", body: sealed[:len(sealed)-1], file: file, stream: true, want: "ended early"},
		{name: "short length", body: sealed[:len(sealed)-1], file: file, want: "changed on the server"},
		{name: "extra byte", body: append(bytes.Clone(sealed), 0), file: file, stream: true, want: "more data"},
		{name: "swapped chunks", body: swapped, file: file, stream: true, want: "did not decrypt"},
		{name: "wrong size", body: sealed, file: smaller, stream: true, want: "did not decrypt"},
		{name: "wrong key", body: sealed, file: SealedFile{Key: other.Key, ID: file.ID, Size: file.Size}, stream: true, want: "did not decrypt"},
		{name: "plaintext", body: data, file: file, stream: true},
		{name: "not found", body: sealed, file: file, status: http.StatusNotFound, want: "404"},
		{name: "gone", body: sealed, file: file, status: http.StatusGone, want: "410"},
		{name: "redirect", body: sealed, file: file, status: http.StatusFound, want: "302"},
	} {
		body, stream, status = tc.body, tc.stream, cmp.Or(tc.status, http.StatusOK)
		err := DownloadSealed(ctx, srv.Client(), url, dest, tc.file)
		if err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: err = %v, want %q", tc.name, err, tc.want)
		}
		if entries, _ := os.ReadDir(dir); len(entries) != 0 {
			t.Fatalf("%s: left files behind: %v", tc.name, entries)
		}
	}

	bad := file
	bad.Key = bad.Key[:16]
	if err := DownloadSealed(ctx, srv.Client(), url, dest, bad); err == nil {
		t.Error("short key accepted")
	}
}

// A failed request names no URL, since the URL holds the ticket and the
// error reaches a dialog.
func TestDownloadSealedHidesURL(t *testing.T) {
	file, _ := randomFile(t, 10)
	srv := httptest.NewServer(http.NotFoundHandler())
	gone := srv.URL
	srv.Close()
	rawURL := gone + "/file?machine=local&id=" + hex.EncodeToString(file.ID) + "&ticket=secret-ticket"
	dir := t.TempDir()
	err := DownloadSealed(context.Background(), NewClient(), rawURL, filepath.Join(dir, "a.bin"), file)
	if err == nil {
		t.Fatal("download from a closed server worked")
	}
	for _, leak := range []string{"secret-ticket", "/file", "machine=", gone} {
		if strings.Contains(err.Error(), leak) {
			t.Errorf("error %q holds %q", err, leak)
		}
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("left files behind: %v", entries)
	}
}

func TestParseDownloadSealed(t *testing.T) {
	server := "https://dev.example.com"
	page := ServerPage
	key := bytes.Repeat([]byte{0xfb}, FileKeySize)
	fileID := "00112233445566778899aabbccddeeff"
	fileURL := server + "/file?machine=local&id=" + fileID + "&ticket=1765000000.abc_DEF-123"
	msg := func(edit func(map[string]any)) string {
		m := map[string]any{
			"type":   TypeDownloadSealed,
			"url":    fileURL,
			"name":   "../notes.txt",
			"key":    base64.StdEncoding.EncodeToString(key),
			"fileId": fileID,
			"size":   70000,
		}
		if edit != nil {
			edit(m)
		}
		data, err := json.Marshal(m)
		if err != nil {
			t.Fatal(err)
		}
		return Prefix + string(data)
	}
	set := func(field string, value any) func(map[string]any) {
		return func(m map[string]any) { m[field] = value }
	}

	m, ok, err := ParseMessage(msg(nil), page, server)
	if !ok || err != nil {
		t.Fatalf("ParseMessage = %v, %v", ok, err)
	}
	if m.Sealed == nil || !bytes.Equal(m.Sealed.Key, key) || hex.EncodeToString(m.Sealed.ID) != fileID || m.Sealed.Size != 70000 {
		t.Fatalf("Sealed = %+v", m.Sealed)
	}
	if m.Name != "notes.txt" || m.URL != fileURL {
		t.Fatalf("name %q url %q", m.Name, m.URL)
	}
	for name, edit := range map[string]func(map[string]any){
		"empty file":     set("size", 0),
		"largest size":   set("size", MaxSealedFileSize),
		"other order":    set("url", server+"/file?ticket=t&id="+fileID+"&machine=0f3a9c"),
		"default port":   set("url", "https://DEV.example.com:443/file?machine=local&id="+fileID+"&ticket=t"),
		"base64 ticket":  set("url", server+"/file?machine=local&id="+fileID+"&ticket=a%2Bb%2Fc%3D"),
		"no name":        set("name", ""),
		"sealed ignored": set("Sealed", map[string]any{"Key": "AAAA"}),
	} {
		if _, ok, err := ParseMessage(msg(edit), page, server); !ok || err != nil {
			t.Errorf("%s: ok=%v err=%v", name, ok, err)
		}
	}

	for _, from := range []Sender{StartPage, Unknown} {
		if _, ok, err := ParseMessage(msg(nil), from, server); !ok || err == nil {
			t.Errorf("sender %v: ok=%v err=%v, want error", from, ok, err)
		}
	}
	upper := strings.ToUpper(fileID)
	for name, edit := range map[string]func(map[string]any){
		"other origin":        set("url", "https://evil.test/file?machine=local&id="+fileID+"&ticket=t"),
		"other port":          set("url", "https://dev.example.com:8443/file?machine=local&id="+fileID+"&ticket=t"),
		"relative":            set("url", "/file?machine=local&id="+fileID+"&ticket=t"),
		"user info":           set("url", "https://u:p@dev.example.com/file?machine=local&id="+fileID+"&ticket=t"),
		"other path":          set("url", server+"/files?machine=local&id="+fileID+"&ticket=t"),
		"trailing slash":      set("url", server+"/file/?machine=local&id="+fileID+"&ticket=t"),
		"escaped path":        set("url", server+"/%66ile?machine=local&id="+fileID+"&ticket=t"),
		"fragment":            set("url", fileURL+"#x"),
		"path param":          set("url", fileURL+"&path=%2Fetc%2Fpasswd"),
		"token param":         set("url", fileURL+"&token=x"),
		"download param":      set("url", fileURL+"&download=1"),
		"no ticket":           set("url", server+"/file?machine=local&id="+fileID),
		"empty ticket":        set("url", server+"/file?machine=local&id="+fileID+"&ticket="),
		"ticket with space":   set("url", server+"/file?machine=local&id="+fileID+"&ticket=a+b"),
		"no machine":          set("url", server+"/file?id="+fileID+"&ticket=t&x=1"),
		"empty machine":       set("url", server+"/file?machine=&id="+fileID+"&ticket=t"),
		"two ids":             set("url", server+"/file?machine=local&id="+fileID+"&id="+fileID+"&ticket=t"),
		"semicolon":           set("url", server+"/file?machine=local;id="+fileID+"&ticket=t"),
		"other file":          set("url", server+"/file?machine=local&id=ffeeddccbbaa99887766554433221100&ticket=t"),
		"upper case file ID":  set("fileId", upper),
		"short file ID":       set("fileId", fileID[:30]),
		"no file ID":          set("fileId", ""),
		"short key":           set("key", base64.StdEncoding.EncodeToString(key[:31])),
		"url safe key":        set("key", base64.URLEncoding.EncodeToString(key)),
		"unpadded key":        set("key", base64.RawStdEncoding.EncodeToString(key)),
		"key with newline":    set("key", base64.StdEncoding.EncodeToString(key)[:20]+"\n"+base64.StdEncoding.EncodeToString(key)[20:]),
		"no key":              set("key", ""),
		"negative size":       set("size", -1),
		"huge size":           set("size", MaxSealedFileSize+1),
		"fractional size":     set("size", 1.5),
		"string size":         set("size", "10"),
		"plain download type": set("type", TypeDownload),
	} {
		if _, ok, err := ParseMessage(msg(edit), page, server); !ok || err == nil {
			t.Errorf("%s: ok=%v err=%v, want error", name, ok, err)
		}
	}

	// The plain download refuses every URL, sealed /file ones included.
	for _, raw := range []string{fileURL, server + "/file?path=%2Fa&ticket=t", server + "/other"} {
		plain := Prefix + `{"type":"download","url":"` + raw + `","name":"a.txt"}`
		if _, ok, err := ParseMessage(plain, page, server); !ok || !errors.Is(err, ErrPlainDownload) {
			t.Errorf("download %s: ok=%v err=%v, want ErrPlainDownload", raw, ok, err)
		}
	}
}
