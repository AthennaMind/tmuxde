// Package filehttp serves GET /file: the sealed bytes of one file a
// browser opened with file:open on channel N. It also answers the
// file:ticket hub request that authorizes those reads.
//
// The hub never touches the file system and never sees a path, a file
// name, a file key or plaintext here. It checks the ticket, asks the
// machine's node.SealedFiles for the file ID and copies sealed chunks. The
// browser decrypts them with the key it got on N.
//
// GET /file?machine=<id>&id=<fileId>&ticket=<ticket> is handled in this
// order:
//
//  1. Anything but GET on exactly /file is 404 "Not found".
//  2. A missing, wrong or expired ticket, or one for another machine or
//     another file ID, is 403 "Forbidden". A ticket is the only
//     credential. No bearer header or token query counts. A malformed
//     file ID never has a ticket, so it gets 403 too.
//  3. Another query parameter or a repeated one is 400 "Invalid request".
//  4. A machine that is offline or unknown is 503 "Machine offline".
//  5. A file ID no live connection holds is 404 "File not found". A file
//     whose size, modification time or identity changed since file:open
//     is 409 "File changed". The browser then opens the file again.
//  6. A Range header gives 206 or 416 over the sealed bytes. Everything
//     else is 200.
//
// Every answer is application/octet-stream with Cache-Control no-store.
// Each read seals its chunks again with fresh nonces, so the handler
// reads whole chunks and a response never mixes two sealings of one
// chunk. Browsers ask for whole chunks: the bytes of one chunk from two
// responses do not fit together.
package filehttp

import (
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"tmuxde/internal/node"
	"tmuxde/internal/protocol"
	"tmuxde/internal/seal"
)

// Path is the only path this handler serves.
const Path = "/file"

// Bodies of the error answers.
const (
	bodyNotFound       = "Not found"
	bodyForbidden      = "Forbidden"
	bodyInvalid        = "Invalid request"
	bodyMachineOffline = "Machine offline"
	bodyFileNotFound   = "File not found"
	bodyFileChanged    = "File changed"
)

// readChunks is how many whole sealed chunks one read takes.
const readChunks = 8

// chunkWriteTimeout bounds the write of one sealed chunk. A client that
// stops reading, such as a paused media element, would otherwise hold the
// open file, and for a remote machine one of its agent streams, for as
// long as the connection lives. The browser asks again with a range.
// Tests shorten it.
var chunkWriteTimeout = 30 * time.Second

// Options configure New.
type Options struct {
	// Resolve returns the sealed files of a machine. "local" names the
	// local machine. It must not be nil.
	Resolve func(machine string) (node.SealedFiles, error)
	// Logger gets read failures. Nil means slog.Default(). It never gets a
	// ticket, a file ID or a query string.
	Logger *slog.Logger
	// Now is the ticket clock. Nil means time.Now. Tests move it.
	Now func() time.Time
}

// Handler serves GET /file and mints tickets. Create it with New.
type Handler struct {
	resolve func(string) (node.SealedFiles, error)
	log     *slog.Logger
	// ticketKey signs tickets. Fresh per process.
	ticketKey []byte
	now       func() time.Time
}

// New returns the handler. Mount it on Path and merge Ops into the hub
// operations. It panics when opts.Resolve is nil.
func New(opts Options) *Handler {
	if opts.Resolve == nil {
		panic("filehttp: Options.Resolve is nil")
	}
	logger := opts.Logger
	if logger == nil {
		logger = slog.Default()
	}
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	return &Handler{
		resolve:   opts.Resolve,
		log:       logger,
		ticketKey: newTicketKey(),
		now:       now,
	}
}

// query holds the three parameters of GET /file.
type query struct {
	machine, id, ticket string
}

// parseQuery reads machine, id and ticket. ok is false for any other
// parameter or a repeated one.
func parseQuery(r *http.Request) (q query, ok bool) {
	for key, values := range r.URL.Query() {
		if len(values) != 1 {
			return query{}, false
		}
		switch key {
		case "machine":
			q.machine = values[0]
		case "id":
			q.id = values[0]
		case "ticket":
			q.ticket = values[0]
		default:
			return query{}, false
		}
	}
	return q, true
}

// ServeHTTP answers one request. See the package doc for the order.
func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != http.MethodGet || r.URL.Path != Path {
		writeText(w, http.StatusNotFound, bodyNotFound)
		return
	}
	// The ticket check runs on the raw values first, so a caller without
	// a ticket learns nothing about the other parameters.
	values := r.URL.Query()
	if !h.ticketOK(values.Get("ticket"), values.Get("machine"), values.Get("id")) {
		writeText(w, http.StatusForbidden, bodyForbidden)
		return
	}
	q, ok := parseQuery(r)
	if !ok || !protocol.FileIDPattern.MatchString(q.id) {
		writeText(w, http.StatusBadRequest, bodyInvalid)
		return
	}
	files, err := h.resolve(q.machine)
	if err != nil || files == nil {
		writeText(w, http.StatusServiceUnavailable, bodyMachineOffline)
		return
	}
	f, err := files.OpenSealedFile(r.Context(), q.id)
	if err != nil {
		h.failed(w, q.machine, err)
		return
	}
	defer f.Close()
	h.serve(w, r, q.machine, f)
}

// failed maps an OpenSealedFile error to its answer.
func (h *Handler) failed(w http.ResponseWriter, machine string, err error) {
	switch {
	case errors.Is(err, node.ErrFileChanged):
		writeText(w, http.StatusConflict, bodyFileChanged)
	case errors.Is(err, node.ErrNotFound):
		writeText(w, http.StatusNotFound, bodyFileNotFound)
	default:
		h.log.Warn("sealed file unavailable", "machine", machine, "error", err)
		writeText(w, http.StatusNotFound, bodyFileNotFound)
	}
}

// serve writes the whole sealed file or one range of it.
func (h *Handler) serve(w http.ResponseWriter, r *http.Request, machine string, f node.SealedFile) {
	size := f.Size()
	status := http.StatusOK
	start, end := int64(0), size
	hdr := w.Header()
	if header := r.Header.Get("Range"); header != "" {
		s, e, valid, ok := parseRange(header, size)
		switch {
		case !valid:
			// A range this handler does not understand is ignored.
		case !ok:
			hdr.Set("Content-Range", "bytes */"+strconv.FormatInt(size, 10))
			writeText(w, http.StatusRequestedRangeNotSatisfiable, "")
			return
		default:
			status = http.StatusPartialContent
			start, end = s, e
		}
	}
	hdr.Set("Content-Type", "application/octet-stream")
	hdr.Set("Accept-Ranges", "bytes")
	hdr.Set("Content-Length", strconv.FormatInt(end-start, 10))
	if status == http.StatusPartialContent {
		hdr.Set("Content-Range", "bytes "+strconv.FormatInt(start, 10)+"-"+
			strconv.FormatInt(end-1, 10)+"/"+strconv.FormatInt(size, 10))
	}
	w.WriteHeader(status)
	rc := http.NewResponseController(w)
	// The server sets no write deadline of its own, so a kept alive
	// connection must not carry this one into its next request.
	defer func() { _ = rc.SetWriteDeadline(time.Time{}) }()
	out := &deadlineWriter{w: w, rc: rc}
	if err := copyChunks(out, f, start, end); err != nil {
		// Headers are out. The short body tells the browser, which opens
		// the file again on a changed file.
		h.log.Debug("sealed file copy stopped", "machine", machine, "error", err)
	}
}

// deadlineWriter writes at most one sealed chunk per call, each under its
// own write deadline. A writer without deadline support writes as it is.
type deadlineWriter struct {
	w  io.Writer
	rc *http.ResponseController
}

func (d *deadlineWriter) Write(p []byte) (int, error) {
	n := 0
	for n < len(p) {
		part := p[n:min(len(p), n+seal.SealedChunkSize)]
		if err := d.rc.SetWriteDeadline(time.Now().Add(chunkWriteTimeout)); err != nil && !errors.Is(err, http.ErrNotSupported) {
			return n, err
		}
		m, err := d.w.Write(part)
		n += m
		if err != nil {
			return n, err
		}
	}
	return n, nil
}

// copyChunks writes sealed bytes [start, end) of f to w. It reads whole
// chunks, up to readChunks per read, and writes the part of them inside
// the range.
func copyChunks(w io.Writer, f node.SealedFile, start, end int64) error {
	size := f.Size()
	buf := make([]byte, readChunks*seal.SealedChunkSize)
	for pos := start; pos < end; {
		base := pos - pos%seal.SealedChunkSize
		n := min(int64(len(buf)), size-base)
		read, err := f.ReadAt(buf[:n], base)
		if int64(read) != n {
			if err == nil {
				err = io.ErrUnexpectedEOF
			}
			return err
		}
		part := buf[pos-base : min(end-base, n)]
		if _, err := w.Write(part); err != nil {
			return err
		}
		pos += int64(len(part))
	}
	return nil
}

func writeText(w http.ResponseWriter, status int, body string) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(status)
	_, _ = io.WriteString(w, body)
}
