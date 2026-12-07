package machine

import (
	"context"
	"errors"
	"io"
	"os"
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
		if request.Package.Asset.Size <= 0 || request.Package.Asset.Size > 1<<30 {
			err = errors.New("invalid update archive size")
			break
		}
		if err = update.Verify(request.Package); err != nil {
			break
		}
		archive, createErr := os.CreateTemp("", "tmuxde-update-*")
		if createErr != nil {
			err = createErr
			break
		}
		defer os.Remove(archive.Name())
		defer archive.Close()
		if err := writeSealed(ctx, c, s, reply); err != nil {
			return
		}
		c.SetReadLimit(chunkSize + seal.Overhead)
		remaining := request.Package.Asset.Size
		for remaining > 0 {
			readCtx, stop := context.WithTimeout(ctx, operationTimeout)
			frame, readErr := readBinary(readCtx, c)
			stop()
			if readErr != nil {
				return
			}
			// Archive bytes may end in zeros, so they are opened raw.
			bytes, openErr := s.OpenRaw(frame)
			if openErr != nil || len(bytes) == 0 || int64(len(bytes)) > remaining {
				return
			}
			if _, err := archive.Write(bytes); err != nil {
				return
			}
			remaining -= int64(len(bytes))
		}
		request.Package.Archive = archive.Name()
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
