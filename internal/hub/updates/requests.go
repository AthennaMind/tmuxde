// Package updates answers the manual update hub requests on channel H.
// The socket proved AUTH_TOKEN in its hub handshake, and the origin was
// checked at the upgrade, so no request carries a token.
package updates

import (
	"context"
	"encoding/json"

	"tmuxde/internal/hub/ws"
	"tmuxde/internal/protocol"
	"tmuxde/internal/protocol/client"
	"tmuxde/internal/protocol/server"
	"tmuxde/internal/update"
)

// textNoJob answers updates:job for a job that is not the current one.
const textNoJob = "No such update job"

// Manager is what the requests use of update.Manager.
type Manager interface {
	// Status reads inventory and journals. It never asks GitHub.
	Status(context.Context) update.Status
	// Check looks up the latest stable release.
	Check(context.Context) error
	// Start begins a job from the checked snapshot.
	Start(context.Context, update.StartRequest) (*update.Job, error)
	// Cancel stops a job or cleans up an interrupted one.
	Cancel(context.Context, string) error
}

// Requests answers updates:status, updates:check, updates:start,
// updates:job and updates:cancel. Errors from the manager keep their text,
// as the HTTP routes sent it. That text names update state and never a
// secret.
type Requests struct {
	Manager Manager
}

// Ops returns the update operations. All of them are slow: status asks the
// speech service and the agents, check asks GitHub. They run one at a time
// in the socket's slow lane.
func (r *Requests) Ops() map[string]ws.Op {
	return map[string]ws.Op{
		protocol.HubOpUpdatesStatus: {Run: r.Status, Slow: true},
		protocol.HubOpUpdatesCheck:  {Run: r.Check, Slow: true},
		protocol.HubOpUpdatesStart:  {Run: r.Start, Slow: true},
		protocol.HubOpUpdatesJob:    {Run: r.Job, Slow: true},
		protocol.HubOpUpdatesCancel: {Run: r.Cancel, Slow: true},
	}
}

// Status answers the current status.
func (r *Requests) Status(ctx context.Context, req *client.HubRequest) (*server.HubOutcome, error) {
	return statusOutcome(req.Op, r.Manager.Status(ctx))
}

// Check runs the release lookup, then answers the status.
func (r *Requests) Check(ctx context.Context, req *client.HubRequest) (*server.HubOutcome, error) {
	if err := r.Manager.Check(ctx); err != nil {
		return nil, server.NewHubError(server.HubCodeCheckFailed, err.Error())
	}
	return statusOutcome(req.Op, r.Manager.Status(ctx))
}

// Start begins the job the request names and answers it. A request ID that
// is the current job answers that job again. The browser never sends a
// start twice on its own.
func (r *Requests) Start(ctx context.Context, req *client.HubRequest) (*server.HubOutcome, error) {
	start := update.StartRequest{ID: value(req.ID), Snapshot: value(req.Snapshot), Targets: req.Targets}
	job, err := r.Manager.Start(ctx, start)
	if err != nil {
		return nil, server.NewHubError(server.HubCodeRefused, err.Error())
	}
	return jobOutcome(req.Op, job)
}

// Job answers the current job when its ID matches.
func (r *Requests) Job(ctx context.Context, req *client.HubRequest) (*server.HubOutcome, error) {
	state := r.Manager.Status(ctx)
	if state.Job == nil || state.Job.ID != value(req.ID) {
		return nil, server.NewHubError(server.HubCodeNotFound, textNoJob)
	}
	return jobOutcome(req.Op, state.Job)
}

// Cancel cancels the job the request names, then answers the status.
func (r *Requests) Cancel(ctx context.Context, req *client.HubRequest) (*server.HubOutcome, error) {
	if err := r.Manager.Cancel(ctx, value(req.ID)); err != nil {
		return nil, server.NewHubError(server.HubCodeRefused, err.Error())
	}
	return statusOutcome(req.Op, r.Manager.Status(ctx))
}

func statusOutcome(op string, status update.Status) (*server.HubOutcome, error) {
	raw, err := json.Marshal(status)
	if err != nil {
		return nil, err
	}
	return &server.HubOutcome{Op: op, Status: raw}, nil
}

func jobOutcome(op string, job *update.Job) (*server.HubOutcome, error) {
	raw, err := json.Marshal(job)
	if err != nil {
		return nil, err
	}
	return &server.HubOutcome{Op: op, Job: raw}, nil
}

func value(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}
