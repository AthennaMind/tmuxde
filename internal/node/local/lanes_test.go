package local

import (
	"context"
	"slices"
	"sync"
	"testing"
	"time"

	"tmuxde/internal/node"
	"tmuxde/internal/protocol"
	"tmuxde/internal/protocol/client"
	"tmuxde/internal/protocol/server"
)

// holdRepo makes the fake repository hold the named actions until the
// returned release runs, or until the request's context ends.
func holdRepo(fh *fileHarness, actions ...string) (release func()) {
	hold := make(chan struct{})
	fh.repo.mu.Lock()
	fh.repo.hold = hold
	fh.repo.holdFor = map[string]bool{}
	for _, a := range actions {
		fh.repo.holdFor[a] = true
	}
	fh.repo.mu.Unlock()
	var once sync.Once
	return func() { once.Do(func() { close(hold) }) }
}

// inService waits until the fake repository got n requests of action.
func inService(t *testing.T, fh *fileHarness, action string, n int) {
	t.Helper()
	waitUntil(t, action+" in the service", func() bool {
		got := 0
		for _, call := range fh.repo.called() {
			if call.req.Action == action {
				got++
			}
		}
		return got == n
	})
}

// repoAnswer returns the repo:result for id, nil when none came yet.
func repoAnswer(msgs []server.Message, id string) *server.RepoResult {
	for _, m := range msgs {
		if r, ok := m.(*server.RepoResult); ok && r.RequestID == id {
			return r
		}
	}
	return nil
}

func answered(id string) func([]server.Message) bool {
	return func(msgs []server.Message) bool { return repoAnswer(msgs, id) != nil }
}

// typingHarness is a file harness with connection 1 attached to work
// through a pty. Pane %1 of work is in /w.
func typingHarness(t *testing.T) (*fileHarness, *fakeSink, *fakeBridge) {
	t.Helper()
	fh := newFileHarness(t)
	sink := fh.open(1)
	fh.tm.set(func(f *fakeTmux) { f.panes = []protocol.PaneInfo{paneAt("%1", "/w")} })
	b := fh.attachReady(1, sink, "work", nil)
	sink.reset()
	return fh, sink, b
}

// handleNow runs msg through Handle as the hub does and fails when Handle
// does not return, as it would while a slow message held the queue.
func handleNow(t *testing.T, h *harness, id node.ConnID, msg client.Message) {
	t.Helper()
	done := make(chan error, 1)
	go func() { done <- h.n.Handle(context.Background(), id, msg) }()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("Handle %s: %v", msg.WireType(), err)
		}
	case <-time.After(waitTimeout):
		t.Fatalf("Handle %s waited for a slow message", msg.WireType())
	}
}

func repoReq(id, action string) *client.RepoRequest {
	return &client.RepoRequest{Type: "repo:request", RequestID: id, ID: "%1", Action: action, Query: ptr("needle"), File: ptr("a"), Scope: ptr("unstaged")}
}

// TestSlowRequestsDoNotHoldUpTyping: a file, repository or history search
// message that takes long holds neither terminal:input nor the replies of
// terminal messages sent after it. It still answers once it is done.
func TestSlowRequestsDoNotHoldUpTyping(t *testing.T) {
	tests := []struct {
		name string
		// slow sends the slow message and waits until it runs. It returns
		// what releases it and what tells that it answered.
		slow func(t *testing.T, fh *fileHarness, sink *fakeSink) (release func(), done func([]server.Message) bool)
	}{
		{name: "repo stage", slow: repoSlow("stage")},
		{name: "repo search", slow: repoSlow("search")},
		{name: "repo content-search", slow: repoSlow("content-search")},
		{name: "repo status", slow: repoSlow("status")},
		{name: "file:list", slow: func(t *testing.T, fh *fileHarness, sink *fakeSink) (func(), func([]server.Message) bool) {
			hold := make(chan struct{})
			entered := make(chan struct{})
			var once sync.Once
			sink.setGate(func(m server.Message) <-chan struct{} {
				if m.WireType() != "file:list" {
					return nil
				}
				once.Do(func() { close(entered) })
				return hold
			})
			handleNow(t, fh.harness, 1, &client.FileList{Type: "file:list", Path: fh.root})
			<-entered
			return func() { close(hold) }, hasType("file:list")
		}},
		{name: "terminal:search", slow: func(t *testing.T, fh *fileHarness, sink *fakeSink) (func(), func([]server.Message) bool) {
			hold := make(chan struct{})
			fh.tm.set(func(f *fakeTmux) { f.searchHold = hold })
			handleNow(t, fh.harness, 1, &client.TerminalSearch{Type: "terminal:search", RequestID: "ts", Query: "needle"})
			waitUntil(t, "search running", func() bool { return len(fh.tm.called("SearchHistory")) == 1 })
			return func() { close(hold) }, hasType("terminal:search:result")
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			fh, sink, b := typingHarness(t)
			unblock, done := tt.slow(t, fh, sink)
			var once sync.Once
			release := func() { once.Do(unblock) }
			defer release()

			handleNow(t, fh.harness, 1, &client.TerminalInput{Type: "terminal:input", Data: "x"})
			if writes, _, _ := b.snapshot(); !slices.Contains(writes, "x") {
				t.Fatalf("pty writes = %q, want the key", writes)
			}
			handleNow(t, fh.harness, 1, &client.TmuxScrollState{Type: "tmux:scroll-state"})
			sink.waitFor(hasType("tmux:scroll-state"))
			if done(sink.all()) {
				t.Fatal("the slow message answered before it was released")
			}

			release()
			sink.waitFor(done)
		})
	}
}

func repoSlow(action string) func(t *testing.T, fh *fileHarness, sink *fakeSink) (func(), func([]server.Message) bool) {
	return func(t *testing.T, fh *fileHarness, sink *fakeSink) (func(), func([]server.Message) bool) {
		release := holdRepo(fh, action)
		handleNow(t, fh.harness, 1, repoReq("slow", action))
		inService(t, fh, action, 1)
		return release, answered("slow")
	}
}

// TestLaneKeepsFileOrder: file messages and repository mutations keep
// their order. A save sent after a held mutation waits for it, and a read
// sent after the save sees it.
func TestLaneKeepsFileOrder(t *testing.T) {
	fh, sink, _ := typingHarness(t)
	target := fh.path("b.txt")
	writeFile(t, target, "old")
	release := holdRepo(fh, "stage")
	defer release()

	handleNow(t, fh.harness, 1, repoReq("stage", "stage"))
	inService(t, fh, "stage", 1)
	handleNow(t, fh.harness, 1, &client.FileWrite{Type: "file:write", Path: target, Content: "new"})
	handleNow(t, fh.harness, 1, &client.FileRead{Type: "file:read", Path: target})
	// A repository read leaves the lane only once the mutation is done.
	handleNow(t, fh.harness, 1, repoReq("status", "status"))
	time.Sleep(20 * time.Millisecond)
	if got := readFile(t, target); got != "old" {
		t.Fatalf("save ran before the mutation sent ahead of it: %q", got)
	}
	if got := sink.all(); len(got) != 0 {
		t.Fatalf("answers before the mutation: %v", typesOf(got))
	}
	release()
	fh.settle()
	if got, want := typesOf(sink.all()), []string{"repo:result", "file:write:result", "file:content", "repo:result"}; !slices.Equal(got, want) {
		t.Fatalf("answers = %v, want %v", got, want)
	}
	msgs := sink.all()
	if msgs[0].(*server.RepoResult).RequestID != "stage" || msgs[3].(*server.RepoResult).RequestID != "status" {
		t.Fatalf("repo answers out of order: %+v %+v", msgs[0], msgs[3])
	}
	if got := msgs[2].(*server.FileContent).Content; got != "new" {
		t.Fatalf("read after the save = %q, want new", got)
	}
}

// TestNewerSearchCancelsTheOlder: a newer filename or content search of a
// connection cancels its older one, which answers "Request canceled"
// before the newer one answers. A search of another connection is left
// alone.
func TestNewerSearchCancelsTheOlder(t *testing.T) {
	fh, sink, _ := typingHarness(t)
	other := fh.open(2)
	fh.setAttached(2, "work")
	release := holdRepo(fh, "search", "content-search")
	defer release()

	handleNow(t, fh.harness, 1, repoReq("s1", "search"))
	inService(t, fh, "search", 1)
	handleNow(t, fh.harness, 1, repoReq("s2", "content-search"))
	msgs := sink.waitFor(answered("s1"))
	if e, ok := repoAnswer(msgs, "s1").Result.(*protocol.RepoError); !ok || e.Message != "Request canceled" {
		t.Fatalf("older search answered %+v, want Request canceled", repoAnswer(msgs, "s1").Result)
	}
	inService(t, fh, "content-search", 1)

	handleNow(t, fh.harness, 2, repoReq("s3", "search"))
	inService(t, fh, "search", 2)
	if answered("s2")(sink.all()) || answered("s3")(other.all()) {
		t.Fatal("a search of another connection canceled one")
	}

	release()
	fh.settle()
	for _, got := range []*server.RepoResult{repoAnswer(sink.all(), "s2"), repoAnswer(other.all(), "s3")} {
		if got == nil {
			t.Fatal("a search did not answer")
		}
		if _, isErr := got.Result.(*protocol.RepoError); isErr {
			t.Fatalf("search %s answered an error: %+v", got.RequestID, got.Result)
		}
	}
	if got := typesOf(sink.all()); len(got) != 2 {
		t.Fatalf("connection 1 got %v, want two answers", got)
	}
	fh.repo.mu.Lock()
	canceled := fh.repo.canceled
	fh.repo.mu.Unlock()
	if canceled != 1 {
		t.Fatalf("canceled searches = %d, want 1", canceled)
	}
}

// TestSearchCanceledBeforeItRuns: searches sent while every read slot of
// the connection is taken still answer, the stale ones with the cancel,
// and only the newest one reaches the service.
func TestSearchCanceledBeforeItRuns(t *testing.T) {
	fh, sink, _ := typingHarness(t)
	release := holdRepo(fh, "status")
	defer release()
	for i := range connRepoReads {
		handleNow(t, fh.harness, 1, repoReq("status-"+string(rune('a'+i)), "status"))
	}
	inService(t, fh, "status", connRepoReads)
	for _, id := range []string{"q1", "q2", "q3"} {
		handleNow(t, fh.harness, 1, repoReq(id, "search"))
	}
	msgs := sink.waitFor(func(m []server.Message) bool { return answered("q1")(m) && answered("q2")(m) })
	for _, id := range []string{"q1", "q2"} {
		if e, ok := repoAnswer(msgs, id).Result.(*protocol.RepoError); !ok || e.Message != "Request canceled" {
			t.Fatalf("stale search %s answered %+v", id, repoAnswer(msgs, id).Result)
		}
	}
	release()
	sink.waitFor(answered("q3"))
	if got := len(fh.repo.called()); got != connRepoReads+1 {
		t.Fatalf("service calls = %d, want the reads and the newest search", got)
	}
}

// TestRepoReadSlotsHold: one connection runs at most connRepoReads reads
// at once, and the rest wait for a slot.
func TestRepoReadSlotsHold(t *testing.T) {
	fh, sink, _ := typingHarness(t)
	release := holdRepo(fh, "status")
	defer release()
	for i := range connRepoReads + 2 {
		handleNow(t, fh.harness, 1, repoReq("r"+string(rune('a'+i)), "status"))
	}
	inService(t, fh, "status", connRepoReads)
	time.Sleep(20 * time.Millisecond)
	if got := len(fh.repo.called()); got != connRepoReads {
		t.Fatalf("reads in the service = %d, want %d", got, connRepoReads)
	}
	release()
	sink.waitCount(connRepoReads + 2)
}

// TestLaneQueueCap: with connLaneQueue lane tasks waiting or running,
// Handle waits for room, and goes on once the lane moves.
func TestLaneQueueCap(t *testing.T) {
	fh, sink, _ := typingHarness(t)
	target := fh.path("b.txt")
	writeFile(t, target, "b")
	release := holdRepo(fh, "stage")
	defer release()
	handleNow(t, fh.harness, 1, repoReq("stage", "stage"))
	inService(t, fh, "stage", 1)
	for range connLaneQueue - 1 {
		handleNow(t, fh.harness, 1, &client.FileStat{Type: "file:stat", Path: target})
	}
	done := make(chan error, 1)
	go func() {
		done <- fh.n.Handle(context.Background(), 1, &client.FileStat{Type: "file:stat", Path: target})
	}()
	select {
	case err := <-done:
		t.Fatalf("Handle past the lane cap returned at once: %v", err)
	case <-time.After(50 * time.Millisecond):
	}
	release()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(waitTimeout):
		t.Fatal("Handle still waits after the lane moved")
	}
	fh.settle()
	if got := len(sink.all()); got != connLaneQueue+1 {
		t.Fatalf("answers = %d, want %d", got, connLaneQueue+1)
	}
}

// TestCloseWaitsForLaneTasks: Close cancels a held lane task, waits for it
// and drops the tasks queued behind it. A save queued behind never runs.
func TestCloseWaitsForLaneTasks(t *testing.T) {
	fh, sink, _ := typingHarness(t)
	target := fh.path("b.txt")
	writeFile(t, target, "old")
	release := holdRepo(fh, "stage")
	defer release()
	handleNow(t, fh.harness, 1, repoReq("stage", "stage"))
	inService(t, fh, "stage", 1)
	handleNow(t, fh.harness, 1, &client.FileWrite{Type: "file:write", Path: target, Content: "new"})

	fh.n.Close(1)
	fh.repo.mu.Lock()
	canceled := fh.repo.canceled
	fh.repo.mu.Unlock()
	if canceled != 1 {
		t.Fatalf("Close returned with %d canceled tasks, want 1", canceled)
	}
	if got := readFile(t, target); got != "old" {
		t.Fatalf("queued save ran after Close: %q", got)
	}
	if got := sink.all(); slices.ContainsFunc(got, func(m server.Message) bool { return m.WireType() == "file:write:result" }) {
		t.Fatalf("queued save answered after Close: %v", typesOf(got))
	}
}

// TestStopDropsQueuedLaneTasks: StopConn, which a revoke calls, cancels the
// running task and keeps a queued save from ever starting, without
// waiting for Close.
func TestStopDropsQueuedLaneTasks(t *testing.T) {
	fh, sink, _ := typingHarness(t)
	target := fh.path("b.txt")
	writeFile(t, target, "old")
	release := holdRepo(fh, "stage")
	defer release()
	handleNow(t, fh.harness, 1, repoReq("stage", "stage"))
	inService(t, fh, "stage", 1)
	handleNow(t, fh.harness, 1, &client.FileWrite{Type: "file:write", Path: target, Content: "new"})

	c := fh.conn(1)
	fh.n.StopConn(1)
	c.reads.Wait()
	if got := readFile(t, target); got != "old" {
		t.Fatalf("queued save ran after StopConn: %q", got)
	}
	if got := sink.all(); slices.ContainsFunc(got, func(m server.Message) bool { return m.WireType() == "file:write:result" }) {
		t.Fatalf("queued save answered after StopConn: %v", typesOf(got))
	}
	// A message after StopConn is dropped, and Close still works.
	handleNow(t, fh.harness, 1, &client.FileWrite{Type: "file:write", Path: target, Content: "late"})
	fh.n.Close(1)
	if got := readFile(t, target); got != "old" {
		t.Fatalf("save after StopConn ran: %q", got)
	}
	fh.n.StopConn(1)
}

// TestCloseWaitIsBounded: Close gives up waiting for work that ignores
// the cancel, such as a delete of a big tree, after closeWait.
func TestCloseWaitIsBounded(t *testing.T) {
	fh, _, _ := typingHarness(t)
	fh.n.closeWait = 20 * time.Millisecond
	c := fh.conn(1)
	started := make(chan struct{})
	hold := make(chan struct{})
	if err := fh.n.onLane(context.Background(), c, laneFiles, "file:delete", func(context.Context) error {
		close(started)
		<-hold
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	<-started
	closed := make(chan struct{})
	go func() {
		fh.n.Close(1)
		close(closed)
	}()
	select {
	case <-closed:
	case <-time.After(5 * time.Second):
		t.Fatal("Close waited for work that ignores the cancel")
	}
	close(hold)
	c.reads.Wait()
}

// TestLaneTaskAfterClose: a lane message that reaches Handle after Close
// is refused and leaves nothing running.
func TestLaneTaskAfterClose(t *testing.T) {
	fh, _, _ := typingHarness(t)
	c := fh.conn(1)
	fh.n.Close(1)
	if err := fh.n.onLane(context.Background(), c, laneFiles, "file:stat", func(context.Context) error {
		t.Error("lane task ran after Close")
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	c.reads.Wait()
}

// TestLaneTaskErrorAnswersHandlerError: an error a lane task returns goes
// to the browser as HANDLER_ERROR, as the sealed endpoint answers one
// Handle returns. A panic is logged and the lane goes on.
func TestLaneTaskErrorAnswersHandlerError(t *testing.T) {
	fh, sink, _ := typingHarness(t)
	c := fh.conn(1)
	if err := fh.n.onLane(context.Background(), c, laneFiles, "file:list", func(context.Context) error {
		return errBoom
	}); err != nil {
		t.Fatal(err)
	}
	if err := fh.n.onLane(context.Background(), c, laneFiles, "file:list", func(context.Context) error {
		panic("lane task broke")
	}); err != nil {
		t.Fatal(err)
	}
	fh.must(1, &client.FileStat{Type: "file:stat", Path: fh.root})
	msgs := sink.all()
	if len(msgs) != 2 {
		t.Fatalf("answers = %v, want the error and the stat", typesOf(msgs))
	}
	wantError(t, msgs[0], CodeHandlerError, "boom")
	if msgs[1].WireType() != "file:stat" {
		t.Fatalf("lane stopped after a panic: %v", typesOf(msgs))
	}
}
