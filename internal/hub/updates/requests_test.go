package updates

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"tmuxde/internal/protocol"
	"tmuxde/internal/protocol/client"
	"tmuxde/internal/protocol/server"
	"tmuxde/internal/update"
)

// fakeManager records calls. Its errors pick the failure paths.
type fakeManager struct {
	status    update.Status
	checks    int
	starts    []update.StartRequest
	cancels   []string
	checkErr  error
	startErr  error
	cancelErr error
}

func (m *fakeManager) Status(context.Context) update.Status { return m.status }

func (m *fakeManager) Check(context.Context) error {
	m.checks++
	return m.checkErr
}

func (m *fakeManager) Start(_ context.Context, req update.StartRequest) (*update.Job, error) {
	m.starts = append(m.starts, req)
	if m.startErr != nil {
		return nil, m.startErr
	}
	return &update.Job{ID: req.ID, Snapshot: req.Snapshot, Items: []update.Item{}}, nil
}

func (m *fakeManager) Cancel(_ context.Context, id string) error {
	m.cancels = append(m.cancels, id)
	return m.cancelErr
}

func ptr(s string) *string { return &s }

func request(op string) *client.HubRequest {
	return &client.HubRequest{Type: "hub:request", RequestID: "r", Op: op}
}

func wantCode(t *testing.T, err error, code, message string) {
	t.Helper()
	var he *server.HubError
	if !errors.As(err, &he) || he.Code != code || he.Message != message {
		t.Fatalf("error %v, want %s %q", err, code, message)
	}
}

func decodeStatus(t *testing.T, out *server.HubOutcome) update.Status {
	t.Helper()
	if err := out.Validate(); err != nil {
		t.Fatalf("outcome does not validate: %v", err)
	}
	var status update.Status
	if err := json.Unmarshal(out.Status, &status); err != nil {
		t.Fatal(err)
	}
	return status
}

func newManager() *fakeManager {
	return &fakeManager{status: update.Status{Components: []update.Component{{ID: "server", Kind: "server"}}}}
}

// Status reads local state only. It never runs a release check.
func TestStatusNeverChecks(t *testing.T) {
	m := newManager()
	r := &Requests{Manager: m}
	out, err := r.Status(context.Background(), request(protocol.HubOpUpdatesStatus))
	if err != nil {
		t.Fatal(err)
	}
	if out.Op != protocol.HubOpUpdatesStatus || len(decodeStatus(t, out).Components) != 1 {
		t.Fatalf("status answered %+v", out)
	}
	var raw map[string]any
	if err := json.Unmarshal(out.Status, &raw); err != nil || raw["snapshot"] != nil || raw["job"] != nil {
		t.Fatalf("status %s, %v", out.Status, err)
	}
	if m.checks != 0 {
		t.Fatalf("status ran %d checks", m.checks)
	}
}

func TestCheck(t *testing.T) {
	m := newManager()
	r := &Requests{Manager: m}
	out, err := r.Check(context.Background(), request(protocol.HubOpUpdatesCheck))
	if err != nil || m.checks != 1 || out.Op != protocol.HubOpUpdatesCheck {
		t.Fatalf("check answered %+v, %v after %d checks", out, err, m.checks)
	}
	decodeStatus(t, out)

	m.checkErr = errors.New("release lookup failed")
	_, err = r.Check(context.Background(), request(protocol.HubOpUpdatesCheck))
	wantCode(t, err, server.HubCodeCheckFailed, "release lookup failed")
}

func TestStartPassesTheSelection(t *testing.T) {
	m := newManager()
	r := &Requests{Manager: m}
	req := request(protocol.HubOpUpdatesStart)
	req.ID, req.Snapshot, req.Targets = ptr("job-1"), ptr("snap"), []string{"laptop", "server"}
	out, err := r.Start(context.Background(), req)
	if err != nil {
		t.Fatal(err)
	}
	if err := out.Validate(); err != nil {
		t.Fatal(err)
	}
	var job update.Job
	if err := json.Unmarshal(out.Job, &job); err != nil || job.ID != "job-1" {
		t.Fatalf("job %s, %v", out.Job, err)
	}
	if len(m.starts) != 1 || m.starts[0].Snapshot != "snap" || len(m.starts[0].Targets) != 2 {
		t.Fatalf("starts %+v", m.starts)
	}

	m.startErr = errors.New("another update is running")
	_, err = r.Start(context.Background(), req)
	wantCode(t, err, server.HubCodeRefused, "another update is running")
}

func TestJobReadsOnlyTheCurrentJob(t *testing.T) {
	m := newManager()
	r := &Requests{Manager: m}
	req := request(protocol.HubOpUpdatesJob)
	req.ID = ptr("job-1")
	_, err := r.Job(context.Background(), req)
	wantCode(t, err, server.HubCodeNotFound, textNoJob)

	m.status.Job = &update.Job{ID: "job-2", Items: []update.Item{}}
	_, err = r.Job(context.Background(), req)
	wantCode(t, err, server.HubCodeNotFound, textNoJob)

	m.status.Job.ID = "job-1"
	out, err := r.Job(context.Background(), req)
	if err != nil || out.Op != protocol.HubOpUpdatesJob {
		t.Fatalf("job answered %+v, %v", out, err)
	}
	if err := out.Validate(); err != nil {
		t.Fatal(err)
	}
}

func TestCancel(t *testing.T) {
	m := newManager()
	r := &Requests{Manager: m}
	req := request(protocol.HubOpUpdatesCancel)
	req.ID = ptr("job-1")
	out, err := r.Cancel(context.Background(), req)
	if err != nil || len(m.cancels) != 1 || m.cancels[0] != "job-1" {
		t.Fatalf("cancel answered %+v, %v, cancels %v", out, err, m.cancels)
	}
	decodeStatus(t, out)

	m.cancelErr = errors.New("installation has already started")
	_, err = r.Cancel(context.Background(), req)
	wantCode(t, err, server.HubCodeRefused, "installation has already started")
}

// Every update op waits on other processes or the network, so all of them
// run in the slow lane.
func TestOpsAreSlow(t *testing.T) {
	ops := (&Requests{Manager: newManager()}).Ops()
	for _, op := range []string{
		protocol.HubOpUpdatesStatus, protocol.HubOpUpdatesCheck, protocol.HubOpUpdatesStart,
		protocol.HubOpUpdatesJob, protocol.HubOpUpdatesCancel,
	} {
		if ops[op].Run == nil || !ops[op].Slow {
			t.Errorf("%s: want a slow op", op)
		}
	}
	if len(ops) != 5 {
		t.Errorf("ops %v", ops)
	}
}

// The real manager satisfies Manager, and a fresh one reads status
// without a release check.
func TestRealManager(t *testing.T) {
	manager, err := update.NewManager(t.TempDir(), func() []update.Target { return nil })
	if err != nil {
		t.Fatal(err)
	}
	defer manager.Close()
	r := &Requests{Manager: manager}
	out, err := r.Status(context.Background(), request(protocol.HubOpUpdatesStatus))
	if err != nil {
		t.Fatal(err)
	}
	if status := decodeStatus(t, out); status.Snapshot != nil || status.Job != nil || status.Components == nil {
		t.Fatalf("status %+v", status)
	}
	req := request(protocol.HubOpUpdatesStart)
	req.ID, req.Snapshot, req.Targets = ptr("request"), ptr("snapshot"), []string{"server"}
	_, err = r.Start(context.Background(), req)
	wantCode(t, err, server.HubCodeRefused, "check for updates again before installing")
}
