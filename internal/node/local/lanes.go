package local

import (
	"context"
	"fmt"
	"runtime/debug"

	"tmuxde/internal/protocol/client"
)

// Lanes keep slow messages away from terminal input.
//
// The hub hands Handle one message of a connection at a time, and the next
// one waits until Handle returns. Terminal input, resizes, attaches and the
// tmux messages run right there, in arrival order. A file, repository or
// history search message can take seconds, and every key typed after it
// would wait as long. So Handle puts those on a lane of the connection and
// returns.
//
// A lane runs its tasks one at a time, in arrival order, beside the
// connection queue. Messages of one lane keep their order among
// themselves: a read sent after a save sees the save, two saves never swap
// and a repo:unwatch ends the watch sent before it. Terminal messages
// never move relative to each other. Only the order between a terminal
// message and a lane message is no longer fixed, and nothing the browser
// sends depends on it: a lane message that needs the attached session
// reads it on arrival.
//
// Repository reads and searches leave the file lane in turn, for their own
// goroutines with read slots, see spawnRead.

// lane names one ordered lane of a connection.
type lane uint8

const (
	// laneFiles runs file messages and repo:request.
	laneFiles lane = iota
	// laneWatch runs repo:watch and repo:unwatch. A watch start walks the
	// work tree and can take seconds, so file messages do not wait for it.
	laneWatch
	// laneSearch runs terminal:search, which captures pane history.
	laneSearch
	laneCount
)

const (
	// connLaneQueue bounds the lane tasks one connection has waiting or
	// running. Past it Handle waits, which holds the connection queue as
	// before lanes.
	connLaneQueue = 64
	// connRepoReads bounds the repository reads one connection runs at once.
	connRepoReads = 4
	// nodeRepoReads bounds them across connections.
	nodeRepoReads = 8
	// connRepoQueue bounds the reads one connection has waiting or running.
	// Past it the file lane waits.
	connRepoQueue = 64
)

// CodeHandlerError is the error code of a lane task that failed. The
// sealed endpoint answers an error Handle returns with the same code.
const CodeHandlerError = "HANDLER_ERROR"

// onLane queues run on lane l of c and returns without waiting for it. run
// starts once every earlier task of the lane has ended, under the
// connection context. An error it returns goes to the browser as
// HANDLER_ERROR with the error text, as the sealed endpoint answers an
// error from Handle. With connLaneQueue tasks waiting or running, onLane
// waits for room. That holds the connection queue, as before lanes.
func (n *Node) onLane(ctx context.Context, c *conn, l lane, kind string, run func(context.Context) error) error {
	select {
	case c.laneQueue <- struct{}{}:
	case <-ctx.Done():
		return ctx.Err()
	case <-c.ctx.Done():
		return nil
	}
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		<-c.laneQueue
		return nil
	}
	prev := c.tails[l]
	done := make(chan struct{})
	c.tails[l] = done
	// Under c.mu and before closed is set, so Close waits for this task.
	c.reads.Add(1)
	c.mu.Unlock()
	go func() {
		defer c.reads.Done()
		defer func() { <-c.laneQueue }()
		defer close(done)
		if prev != nil {
			select {
			case <-prev:
			case <-c.ctx.Done():
				return
			}
		}
		if c.ctx.Err() != nil {
			return
		}
		defer n.recoverTask(c, kind)
		if err := run(c.ctx); err != nil {
			n.taskFailed(c, kind, err)
		}
	}()
	return nil
}

// taskFailed answers a lane task's error with HANDLER_ERROR, as the sealed
// endpoint answers an error Handle returns. Nothing goes out once the
// connection is closing.
func (n *Node) taskFailed(c *conn, kind string, err error) {
	if c.ctx.Err() != nil {
		return
	}
	n.log.Error("message handler failed", "conn", c.id, "type", kind, "error", err)
	if err := c.sink.Send(c.ctx, errorMsg(CodeHandlerError, err.Error())); err != nil && c.ctx.Err() == nil {
		n.log.Debug("handler error not sent", "conn", c.id, "type", kind, "error", err)
	}
}

// recoverTask logs a panic of a task that runs beside the connection
// queue. The hub's queue recovers a panic of a message it runs, and a lane
// task must not take the process down either.
func (n *Node) recoverTask(c *conn, kind string) {
	if p := recover(); p != nil {
		n.log.Error("message handler panicked", "conn", c.id, "type", kind, "panic", fmt.Sprint(p), "stack", string(debug.Stack()))
	}
}

// track runs fn in a goroutine Close waits for. It takes one of the
// connection's connRepoQueue places first and waits while they are all
// taken. It reports false when the connection closed first. fn then never
// runs.
func (n *Node) track(c *conn, kind string, fn func()) bool {
	select {
	case c.repoQueue <- struct{}{}:
	case <-c.ctx.Done():
		return false
	}
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		<-c.repoQueue
		return false
	}
	// Under c.mu and before closed is set, so Close waits for this read.
	c.reads.Add(1)
	c.mu.Unlock()
	go func() {
		defer c.reads.Done()
		defer func() { <-c.repoQueue }()
		defer n.recoverTask(c, kind)
		fn()
	}()
	return true
}

// withSlots runs fn while it holds a read slot of the connection and one
// of the node. It reports false when ctx ended before both were free. fn
// then never runs.
func (n *Node) withSlots(ctx context.Context, c *conn, fn func()) bool {
	if !acquire(ctx, c.repoSlots) {
		return false
	}
	defer func() { <-c.repoSlots }()
	if !acquire(ctx, n.repoSlots) {
		return false
	}
	defer func() { <-n.repoSlots }()
	fn()
	return true
}

// spawnRead runs read in its own goroutine once read slots are free, see
// track and withSlots. It is for repository reads, which only read, may
// answer out of order and may take seconds.
func (n *Node) spawnRead(c *conn, kind string, read func()) bool {
	return n.track(c, kind, func() { n.withSlots(c.ctx, c, read) })
}

// acquire takes a slot of sem, or gives up when ctx ends first.
func acquire(ctx context.Context, sem chan struct{}) bool {
	select {
	case sem <- struct{}{}:
		return true
	case <-ctx.Done():
		return false
	}
}

// searchRun is a running filename or content search of a connection.
type searchRun struct {
	cancel context.CancelFunc
	// done is closed once the search answered and left its read slots.
	done chan struct{}
}

// search runs a filename or content search in its own goroutine with read
// slots. A newer search from the same connection cancels it, and it then
// answers "Request canceled". The browser shows the newest query only, so
// a stale scan never holds the repository service's one scan slot that the
// next query needs. The new search waits for the old one to end first, so
// it finds the scan slot free unless another connection holds it. Then it
// gets the busy answer, as before.
func (n *Node) search(c *conn, session string, m *client.RepoRequest) {
	ctx, cancel := context.WithCancel(c.ctx)
	run := &searchRun{cancel: cancel, done: make(chan struct{})}
	c.mu.Lock()
	prev := c.search
	c.search = run
	c.mu.Unlock()
	if prev != nil {
		prev.cancel()
	}
	finish := func() {
		c.mu.Lock()
		if c.search == run {
			c.search = nil
		}
		c.mu.Unlock()
		close(run.done)
		cancel()
	}
	started := n.track(c, m.WireType(), func() {
		defer finish()
		// Before the slots, so a chain of canceled searches cannot hold
		// every slot while the oldest waits for one.
		if prev != nil {
			select {
			case <-prev.done:
			case <-c.ctx.Done():
				return
			}
		}
		answer := func() {
			err := n.repoRequest(ctx, c, session, m)
			if err != nil && c.ctx.Err() == nil {
				n.log.Warn("repository search failed", "conn", c.id, "action", m.Action, "error", err)
			}
		}
		if ctx.Err() == nil && n.withSlots(ctx, c, answer) {
			return
		}
		// Canceled before it ran. It still answers, with the cancel.
		if c.ctx.Err() == nil {
			answer()
		}
	})
	if !started {
		finish()
	}
}
