package machine

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/coder/websocket"

	"tmuxde/internal/seal"
	"tmuxde/internal/update"
)

type updateRequest struct {
	Operation string         `json:"operation"`
	ID        string         `json:"id"`
	Package   update.Package `json:"package"`
}

type updateReply struct {
	Error    string        `json:"error"`
	Result   update.Result `json:"result"`
	NotFound bool          `json:"notFound,omitempty"`
}

// outdatedReason is the update state of a machine whose agent speaks an
// older protocol than the hub.
const outdatedReason = "Agent is older than this server and cannot connect. Upgrade it by hand and reissue its credential"

type updateTarget struct {
	hub  *Hub
	id   string
	name string
}

// UpdateTargets includes old and offline agents so Settings explains each one.
func (h *Hub) UpdateTargets() []update.Target {
	infos, err := h.List()
	if err != nil {
		return nil
	}
	targets := []update.Target{}
	for _, info := range infos {
		if info.ID != "local" {
			targets = append(targets, &updateTarget{hub: h, id: info.ID, name: info.Name})
		}
	}
	return targets
}

func (t *updateTarget) Info(_ context.Context) update.Component {
	t.hub.mu.Lock()
	defer t.hub.mu.Unlock()
	info := update.Component{
		ID:     t.id,
		Name:   t.name,
		Kind:   "agent",
		Reason: "Agent offline",
	}
	if t.hub.links[t.id] == nil && t.hub.isOutdated(t.id) {
		// The agent tries to connect with an older protocol. In-app update
		// cannot reach it, so the reason says what to do instead.
		info.Reason = outdatedReason
	}
	if link := t.hub.links[t.id]; link != nil {
		info.Name = link.info.Name
		info.Version = link.info.Version
		info.OS = link.info.Platform
		info.Online = true
		info.Reason = "Manual upgrade required to enable updates"
		if link.info.Update != nil && slices.Contains(link.info.Features, update.Feature) {
			info.Arch = link.info.Update.Arch
			info.Reason = link.info.Update.Reason
		}
	}
	return info
}

func (t *updateTarget) request(ctx context.Context, request updateRequest) (update.Result, error) {
	timeout := 30 * time.Second
	if request.Operation == "stage" {
		timeout = 20 * time.Minute
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	t.hub.mu.Lock()
	link := t.hub.links[t.id]
	t.hub.mu.Unlock()
	if link == nil || !slices.Contains(link.info.Features, update.Feature) {
		return update.Result{}, errors.New("agent is unavailable for updates")
	}
	stream, err := link.open(ctx, "update")
	if err != nil {
		return update.Result{}, err
	}
	defer stream.close()
	// Both directions are sealed with keys from the control link and the
	// ticket, archive chunks included. The agent is the initiator.
	sess, err := link.sess.StreamSession(stream.ticket)
	if err != nil {
		return update.Result{}, err
	}
	defer sess.Close()
	if err := writeSealed(ctx, stream.ws, sess, request); err != nil {
		return update.Result{}, err
	}
	var reply updateReply
	if err := readSealed(ctx, stream.ws, sess, &reply); err != nil {
		return update.Result{}, err
	}
	if reply.Error != "" {
		if reply.NotFound {
			return reply.Result, os.ErrNotExist
		}
		return reply.Result, errors.New(reply.Error)
	}
	if request.Operation == "stage" {
		archive, err := os.Open(request.Package.Archive)
		if err != nil {
			return update.Result{}, err
		}
		defer archive.Close()
		buffer := make([]byte, chunkSize)
		for {
			n, err := archive.Read(buffer)
			if n > 0 {
				writeCtx, cancel := context.WithTimeout(ctx, operationTimeout)
				writeErr := sess.SealTo(buffer[:n], func(frame []byte) error {
					return stream.ws.Write(writeCtx, websocket.MessageBinary, frame)
				})
				cancel()
				if writeErr != nil {
					return update.Result{}, writeErr
				}
			}
			if errors.Is(err, io.EOF) {
				break
			}
			if err != nil {
				return update.Result{}, err
			}
		}
		if err := readSealed(ctx, stream.ws, sess, &reply); err != nil {
			return update.Result{}, err
		}
	}
	if reply.Error != "" {
		return reply.Result, errors.New(reply.Error)
	}
	return reply.Result, nil
}

func (t *updateTarget) Stage(ctx context.Context, id string, pkg update.Package) error {
	_, err := t.request(ctx, updateRequest{Operation: "stage", ID: id, Package: pkg})
	return err
}

func (t *updateTarget) Apply(ctx context.Context, id string) error {
	_, err := t.request(ctx, updateRequest{Operation: "apply", ID: id})
	return err
}

func (t *updateTarget) Status(ctx context.Context, id string) (update.Result, error) {
	return t.request(ctx, updateRequest{Operation: "status", ID: id})
}

func (t *updateTarget) Cancel(ctx context.Context, id string) error {
	_, err := t.request(ctx, updateRequest{Operation: "cancel", ID: id})
	return err
}

// serveUpdate answers one update stream. s seals it both ways. A request
// holds at most 2 MiB, the hub to agent plaintext limit.
func (a *Agent) serveUpdate(ctx context.Context, c *websocket.Conn, s *seal.Session) {
	if a.Updater == nil {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Minute)
	defer cancel()
	c.SetReadLimit(seal.MaxFrameSize)
	var request updateRequest
	if err := readSealed(ctx, c, s, &request); err != nil {
		return
	}
	reply := updateReply{}
	var err error
	switch request.Operation {
	case "stage":
		// One stage at a time: an archive is received and verified before
		// another can start, so the hub cannot make the agent hold several.
		if !a.staging.CompareAndSwap(false, true) {
			err = errors.New("another update is staging")
			break
		}
		defer a.staging.Store(false)
		var archive string
		if archive, err = a.receiveArchive(ctx, c, s, request.Package); err != nil {
			break
		}
		defer os.Remove(archive)
		request.Package.Archive = archive
		err = a.Updater.Stage(ctx, request.ID, request.Package)
	case "apply":
		err = a.Updater.Apply(ctx, request.ID)
	case "status":
		reply.Result, err = a.Updater.Status(ctx, request.ID)
	case "cancel":
		err = a.Updater.Cancel(ctx, request.ID)
	default:
		err = errors.New("unknown update operation")
	}
	if err != nil {
		reply.Error = err.Error()
		reply.NotFound = errors.Is(err, os.ErrNotExist)
	}
	_ = writeSealed(ctx, c, s, reply)
}

// receiveArchive takes the archive of a stage request into a temporary
// file in the update directory and returns its name. Before the first byte
// it checks the size and the release signature. It hashes the bytes as it
// writes them and keeps the file only when they match the signed checksum.
// On any failure the file is gone. After success the caller removes it.
func (a *Agent) receiveArchive(ctx context.Context, c *websocket.Conn, s *seal.Session, p update.Package) (name string, err error) {
	if p.Asset.Size <= 0 || p.Asset.Size > 1<<30 {
		return "", errors.New("invalid update archive size")
	}
	if err := update.Verify(p); err != nil {
		return "", err
	}
	digest := signedDigest
	if a.digest != nil {
		digest = a.digest
	}
	want, err := digest(p)
	if err != nil {
		return "", err
	}
	dir, err := a.updateDir()
	if err != nil {
		return "", err
	}
	f, err := os.CreateTemp(dir, receivePattern)
	if err != nil {
		return "", err
	}
	defer func() {
		if closeErr := f.Close(); err == nil && closeErr != nil {
			err = closeErr
		}
		if err != nil {
			os.Remove(f.Name())
			name = ""
		}
	}()
	// An empty reply asks the hub for the archive.
	if err := writeSealed(ctx, c, s, updateReply{}); err != nil {
		return "", err
	}
	c.SetReadLimit(chunkSize + seal.Overhead)
	hash := sha256.New()
	for remaining := p.Asset.Size; remaining > 0; {
		readCtx, stop := context.WithTimeout(ctx, operationTimeout)
		frame, err := readBinary(readCtx, c)
		stop()
		if err != nil {
			return "", err
		}
		// Archive bytes may end in zeros, so they are opened raw.
		b, err := s.OpenRaw(frame)
		if err != nil {
			return "", err
		}
		if len(b) == 0 || int64(len(b)) > remaining {
			return "", errors.New("invalid update archive chunk")
		}
		hash.Write(b)
		if _, err := f.Write(b); err != nil {
			return "", err
		}
		remaining -= int64(len(b))
	}
	if hex.EncodeToString(hash.Sum(nil)) != want {
		return "", errors.New("update archive checksum mismatch")
	}
	return f.Name(), nil
}

// signedDigest returns the SHA-256 of the asset from the checksums file
// that update.Verify checked.
func signedDigest(p update.Package) (string, error) { return update.Digest(p) }

// receivePattern names the temporary archive files of receiveArchive.
const receivePattern = ".receive-*"

// updateDir is where update archives arrive: the directory update.Host
// stages in, next to the agent binary. It is made with mode 0700 when
// missing. Anything but a directory there is refused. Callers hold
// a.staging, so any receive file already there is left by an agent that
// stopped mid receive. Those are removed.
func (a *Agent) updateDir() (string, error) {
	dir := a.stageDir
	if dir == "" {
		host, ok := a.Updater.(*update.Host)
		if !ok || !filepath.IsAbs(host.Binary) {
			return "", errors.New("no update directory")
		}
		dir = host.Directory()
	}
	if err := os.Mkdir(dir, 0o700); err != nil && !errors.Is(err, os.ErrExist) {
		return "", err
	}
	info, err := os.Lstat(dir)
	if err != nil {
		return "", err
	}
	if !info.IsDir() {
		return "", errors.New("unsafe update directory")
	}
	stale, _ := filepath.Glob(filepath.Join(dir, receivePattern))
	for _, name := range stale {
		if info, err := os.Lstat(name); err == nil && info.Mode().IsRegular() {
			_ = os.Remove(name)
		}
	}
	return dir, nil
}
