package local

import (
	"context"
	"slices"

	"tmuxde/internal/node/tmux"
	"tmuxde/internal/protocol"
	"tmuxde/internal/protocol/server"
)

// outboxLimit caps the broadcasts waiting for one connection. A browser
// that falls this far behind has stopped reading. The hub drops such a
// socket once a write times out, so the cap is rarely reached.
const outboxLimit = 256

// dropper is a sink that can end its connection. The sealed endpoint's
// sink is one: Drop asks the hub to close the socket, and the browser
// connects again and reads the state afresh.
type dropper interface{ Drop() }

// broadcast queues for each connection in list the messages build returns
// for it, in order, and returns at once. build may return nil to skip a
// connection. Each connection sends its broadcasts from its own goroutine,
// one batch after the other, see post. So a stalled browser holds up
// neither the sender, whose own messages and typing go on, nor the other
// browsers.
func (n *Node) broadcast(list []*conn, build func(*conn) []server.Message) {
	for _, c := range list {
		if msgs := build(c); len(msgs) > 0 {
			n.post(c, msgs)
		}
	}
}

// post adds msgs to the outbox of c. A goroutine sends the outbox in order
// under the connection context and ends when it is empty, so Close waits
// for it and ends a send that waits on the browser. An outbox at its cap
// means the browser stopped reading. Its state is lost then, so the
// connection is dropped and takes nothing more.
func (n *Node) post(c *conn, msgs []server.Message) {
	c.mu.Lock()
	if c.closed || c.dropped {
		c.mu.Unlock()
		return
	}
	if len(c.outbox) >= outboxLimit {
		c.outbox = nil
		c.dropped = true
		c.mu.Unlock()
		n.log.Warn("connection too far behind on broadcasts, dropping it", "conn", c.id, "type", msgs[0].WireType())
		if d, ok := c.sink.(dropper); ok {
			d.Drop()
		}
		return
	}
	c.outbox = append(c.outbox, msgs)
	if c.delivering {
		c.mu.Unlock()
		return
	}
	c.delivering = true
	// Under c.mu and before closed is set, so Close waits for the sender.
	c.reads.Add(1)
	c.mu.Unlock()
	go n.deliver(c)
}

// deliver sends the outbox of c until it is empty or the connection
// closes.
func (n *Node) deliver(c *conn) {
	defer c.reads.Done()
	for {
		c.mu.Lock()
		if len(c.outbox) == 0 || c.closed || c.dropped {
			c.outbox = nil
			c.delivering = false
			c.mu.Unlock()
			return
		}
		msgs := c.outbox[0]
		c.outbox[0] = nil
		c.outbox = c.outbox[1:]
		c.mu.Unlock()
		if err := c.send(c.ctx, msgs...); err != nil && c.ctx.Err() == nil {
			n.log.Debug("broadcast not delivered", "conn", c.id, "type", msgs[0].WireType(), "error", err)
		}
	}
}

// attachedTo builds the same messages for connections attached to session
// and nothing for the rest.
func attachedTo(session string, msgs ...server.Message) func(*conn) []server.Message {
	return func(c *conn) []server.Message {
		if c.attachedSession() != session {
			return nil
		}
		return msgs
	}
}

// announceLayout publishes the window list and the panes of the window
// tmux shows: window:changed then pane:changed, to the sender first and
// then to every other connection attached to the same session. tmux state
// is shared, so a second viewer that missed a window switch would draw a
// stale tab strip. It returns the id of the window tmux shows.
func (n *Node) announceLayout(ctx context.Context, c *conn, session string) (string, error) {
	windows, err := n.tmux.ListWindows(ctx, session)
	if err != nil {
		return "", err
	}
	// The window tmux reports, not a guess from pane_active. That flag is
	// per window, and the guess always picked the first window.
	wid, panes, err := n.tmux.CurrentWindowPanes(ctx, session)
	if err != nil {
		return "", err
	}
	wmsg := &server.WindowChanged{Type: "window:changed", Windows: orEmpty(windows), SessionName: session}
	pmsg := &server.PaneChanged{Type: "pane:changed", Panes: orEmpty(panes), WindowID: wid}
	if err := c.send(ctx, wmsg, pmsg); err != nil {
		return "", err
	}
	n.broadcast(n.others(c), attachedTo(session, wmsg, pmsg))
	return wid, nil
}

// watched lists the sessions some connection is attached to. The monitor
// polls windows of those only.
func (n *Node) watched() []string {
	seen := map[string]bool{}
	for _, c := range n.others(nil) {
		if s := c.attachedSession(); s != "" {
			seen[s] = true
		}
	}
	names := make([]string, 0, len(seen))
	for s := range seen {
		names = append(names, s)
	}
	slices.Sort(names)
	return names
}

// sessionExited tells every connection not attached to name that it is
// gone. The attached one learns from its own pty exit, with the code.
func (n *Node) sessionExited(name string) {
	if tmux.IsClone(name) {
		return
	}
	msg := &server.SessionExited{Type: "session:exited", Name: name}
	n.broadcast(n.others(nil), func(c *conn) []server.Message {
		if c.attachedSession() == name {
			return nil
		}
		return []server.Message{msg}
	})
}

// followRename moves every connection attached to oldName over to newName.
// The tmux client behind each pty stays on the session whatever it is
// called. Without this, window and pane messages and the monitor's window
// poll kept using the old name and failed until the browser attached again.
// The router calls it for a rename made in a browser, the monitor for one
// made anywhere else. Two renames inside one session poll can name a
// middle name no connection holds. The browser follows by session id and
// attaches again under the new name, which mends that too.
func (n *Node) followRename(oldName, newName string) {
	if oldName == "" || newName == "" || oldName == newName {
		return
	}
	for _, c := range n.others(nil) {
		if c.renameAttached(oldName, newName) {
			n.log.Debug("connection follows session rename", "conn", c.id, "oldName", oldName, "newName", newName)
		}
	}
}

// sessionsChanged sends the session list to every connection. The monitor
// calls it when the name, window count or attached flag of any session
// moved, so a window opened or closed anywhere shows in the session list.
func (n *Node) sessionsChanged(all []protocol.SessionInfo) {
	visible := make([]protocol.SessionInfo, 0, len(all))
	for _, s := range all {
		if !tmux.IsClone(s.Name) {
			visible = append(visible, s)
		}
	}
	msg := &server.SessionList{Type: "session:list", Sessions: visible}
	n.broadcast(n.others(nil), func(*conn) []server.Message { return []server.Message{msg} })
}

// sessionCreated tells every connection about a new session.
func (n *Node) sessionCreated(s protocol.SessionInfo) {
	if tmux.IsClone(s.Name) {
		return
	}
	msg := &server.SessionCreated{Type: "session:created", Session: s}
	n.broadcast(n.others(nil), func(*conn) []server.Message { return []server.Message{msg} })
}

// windowsChanged pushes a window change made outside the browser to the
// connections attached to name. The pane layout goes with it: only a pane
// listing says which pane is active and which one is zoomed, and sending
// the window half alone left a pane drawn as zoomed after an unzoom on the
// machine. A failed pane listing is dropped. The session may have died
// between the poll and the listing, and the exit path covers that.
func (n *Node) windowsChanged(ctx context.Context, name string, windows []protocol.WindowInfo) {
	if tmux.IsClone(name) {
		return
	}
	var recipients []*conn
	for _, c := range n.others(nil) {
		if c.attachedSession() == name {
			recipients = append(recipients, c)
		}
	}
	if len(recipients) == 0 {
		return
	}
	msgs := []server.Message{&server.WindowChanged{Type: "window:changed", Windows: orEmpty(windows), SessionName: name}}
	if n.tmux != nil {
		if wid, panes, err := n.tmux.CurrentWindowPanes(ctx, name); err == nil {
			msgs = append(msgs, &server.PaneChanged{Type: "pane:changed", Panes: orEmpty(panes), WindowID: wid})
		} else {
			n.log.Debug("pane listing after a window change failed", "session", name, "error", err)
		}
	}
	n.broadcast(recipients, attachedTo(name, msgs...))
}
