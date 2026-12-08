package ws

import (
	"context"
	"encoding/json"
	"errors"
	"runtime"

	"github.com/coder/websocket"

	"tmuxde/internal/hub/accesslog"
	"tmuxde/internal/hub/conns"
	"tmuxde/internal/hub/dictation"
	"tmuxde/internal/hub/useragent"
	"tmuxde/internal/node"
	"tmuxde/internal/protocol"
	"tmuxde/internal/protocol/client"
	"tmuxde/internal/protocol/server"
	"tmuxde/internal/seal"
)

// handleFrame runs the per frame steps after the idle clock is touched:
// rate limit, frame check, then the handshake or routing by channel. Logs
// name channel, kind and size, never content.
func (k *socket) handleFrame(typ websocket.MessageType, data []byte) {
	ph := k.getPhase()
	if ph == phaseFailed {
		// The close is queued. Nothing said now counts.
		return
	}
	if !k.limiter.allow(k.srv.opts.Now()) && !k.holdNodeFrame(ph, typ, data) {
		k.overLimit(ph, typ, data)
		return
	}
	if typ != websocket.MessageBinary {
		k.log.Info("text frame refused", "size", len(data))
		k.fail(websocket.StatusUnsupportedData, reasonBinaryOnly)
		return
	}
	h, _, err := seal.ParseFrame(data)
	if err != nil {
		k.log.Info("malformed frame", "size", len(data), "error", err)
		// A wrong version gets its alert while H has no keys yet, so a
		// stale page knows to reload.
		if alert, ok := seal.AlertFor(err); ok && ph < phaseAuthing {
			k.failAlert(alert)
			return
		}
		k.fail(websocket.StatusProtocolError, reasonProtocol)
		return
	}
	switch {
	case h.Channel == seal.ChannelHub && ph == phaseHello:
		k.readHello(data)
	case h.Channel == seal.ChannelHub && ph == phaseConfirm:
		k.readConfirm(data)
	case h.Channel == seal.ChannelHub:
		k.readHub(data)
	case h.Channel == seal.ChannelNode && ph == phaseAuthed && k.node != nil:
		k.enqueue(func(ctx context.Context) { k.forward(ctx, data) })
	default:
		// N before the hub confirm, N on a socket without a machine, or a
		// channel that never travels here.
		k.log.Info("frame refused", "channel", h.Channel, "kind", h.Kind, "size", len(data), "phase", int(ph))
		k.fail(websocket.StatusPolicyViolation, reasonProtocol)
	}
}

// holdNodeFrame slows an N frame past the rate limit instead of closing.
// The hub cannot drop a sealed N frame, and a burst of terminal input is
// normal use. The reader waits for the next window, so the browser feels
// backpressure. It reports whether the frame may go on.
func (k *socket) holdNodeFrame(ph phase, typ websocket.MessageType, data []byte) bool {
	if ph != phaseAuthed || typ != websocket.MessageBinary || k.node == nil {
		return false
	}
	h, _, err := seal.ParseFrame(data)
	if err != nil || h.Channel != seal.ChannelNode {
		return false
	}
	wait := k.limiter.start.Add(k.limiter.window).Sub(k.srv.opts.Now())
	if wait <= 0 || wait > k.limiter.window {
		wait = k.limiter.window
	}
	k.srv.opts.Wait(wait)
	return k.limiter.allow(k.srv.opts.Now())
}

// overLimit handles a frame past the rate limit. Sealed frames cannot be
// dropped, since the next one would break the sequence. An H message after
// the handshake is opened and dropped with RATE_LIMITED, as before. A hub
// request gets its own answer, BUSY, so the browser does not wait for a
// timeout. An N frame is held first, see holdNodeFrame. Any other frame
// closes the socket.
func (k *socket) overLimit(ph phase, typ websocket.MessageType, data []byte) {
	if ph == phaseAuthed && typ == websocket.MessageBinary {
		if h, _, err := seal.ParseFrame(data); err == nil && h.Channel == seal.ChannelHub {
			if plaintext, ok := k.openHub(data); ok {
				if id, ok := hubRequestID(plaintext); ok {
					k.reply(hubFailure(id, server.HubCodeBusy, textRateLimited))
				} else {
					k.reply(errorMessage(CodeRateLimited, textRateLimited))
				}
			}
			return
		}
	}
	k.log.Info("rate limited, closing", "size", len(data))
	k.fail(websocket.StatusPolicyViolation, textRateLimited)
}

// readHello answers the hub hello. A hello that does not parse gets the
// alert the responder names.
func (k *socket) readHello(data []byte) {
	r, err := seal.NewHubResponder(k.srv.psk)
	if err != nil {
		k.log.Error("hub responder", "error", err)
		k.fail(websocket.StatusInternalError, reasonInternal)
		return
	}
	reply, err := r.ReadHello(data)
	if err != nil {
		r.Close()
		alert, _ := seal.AlertFor(err)
		k.log.Info("hub hello refused", "alert", alert, "size", len(data), "error", err)
		k.failAlert(alert)
		return
	}
	if !k.advance(phaseHello, phaseConfirm) {
		// The auth timer won.
		r.Close()
		return
	}
	k.hello = r
	if err := k.sendFrame(context.Background(), reply); err != nil {
		k.log.Debug("hub reply not queued", "error", err)
	}
}

// readConfirm checks the browser confirm, which proves AUTH_TOKEN. It
// stops the auth timer whatever the outcome. A failure gets alert auth and
// closes. Success queues the hub confirm and welcomes the socket.
func (k *socket) readConfirm(data []byte) {
	k.mu.Lock()
	if k.phase != phaseConfirm {
		k.mu.Unlock()
		return
	}
	k.phase = phaseAuthing
	k.authTimer.Stop()
	k.mu.Unlock()
	k.leaveHandshake()

	r := k.hello
	k.hello = nil
	defer r.Close()
	confirm, sess, err := r.ReadConfirm(data)
	if err != nil {
		if sess != nil {
			sess.Close()
		}
		k.log.Info("auth failed", "reason", "Invalid token")
		k.failAlert(seal.AlertAuth)
		return
	}
	k.hub.Store(sess)
	// The token is proved, so full frames may come now. Only the reader
	// reads, and it is here, so no frame is read under the old limit.
	k.ws.SetReadLimit(MaxFrame)
	if err := k.sendFrame(context.Background(), confirm); err != nil {
		k.log.Debug("hub confirm not queued", "error", err)
	}
	k.welcome()
}

// authTimedOut fires AuthTimeout after admission unless the hub handshake
// reached its confirm first.
func (k *socket) authTimedOut() {
	k.mu.Lock()
	if k.phase != phaseHello && k.phase != phaseConfirm {
		k.mu.Unlock()
		return
	}
	k.phase = phaseFailed
	k.mu.Unlock()
	k.leaveHandshake()
	k.log.Info("auth timeout")
	k.queueClose(websocket.StatusPolicyViolation, reasonAuthTimeout)
}

// welcome admits a socket whose confirm verified. It binds the socket to
// its machine first. A machine that does not resolve gets MACHINE_OFFLINE
// on H and a close, and the socket fails: it never counts as
// authenticated, the access log gets no line and later frames are
// dropped. Then it follows the relay's order: mark it authenticated, which
// notifies registry listeners, log the connect, send auth:success and
// server:info, then start liveness. The sealed endpoint is opened after
// the two replies are queued, so the browser has them before any N frame.
//
// Close hooks run in the order they are added. Dictation is added before
// the node, so a removed connection ends its dictation first, as the
// relay's removeConnection did.
func (k *socket) welcome() {
	offerDictation := k.srv.opts.DictationAvailable()
	info := server.ServerInfo{
		Type:     "server:info",
		Hostname: k.srv.opts.Hostname(),
		Platform: runtime.GOOS,
	}
	if p := k.srv.opts.DefaultPath; p != "" {
		info.DefaultPath = &p
	}
	features := Features(offerDictation)
	if resolve := k.srv.opts.Resolve; resolve != nil {
		target, err := resolve(k.machineID)
		if err != nil {
			// Failed before the reply is queued, so nothing read after
			// this frame is routed.
			k.setPhase(phaseFailed)
			k.log.Info("machine not resolved", "machine", k.machineID, "error", err)
			k.replyThenClose(errorMessage("MACHINE_OFFLINE", "Machine offline or unavailable"),
				websocket.StatusTryAgainLater, "Machine offline")
			return
		}
		k.node = target.Node
		info = target.Info
		features = append([]string{}, target.Features...)
		if offerDictation {
			features = append(features, FeatureDictation)
		}
	}
	// The uptime is the hub's. A resolver only describes the machine, so
	// a target that leaves it out gets it here.
	if info.Uptime == 0 {
		info.Uptime = k.srv.opts.Uptime()
	}

	label := useragent.Describe(k.ua)
	if label == "" {
		label = conns.FallbackLabel
	}
	if !k.conn.Authenticate(label) {
		// Disconnect removed the connection while auth ran. Its close is
		// on the way. Nothing was logged or sent, so nothing is owed.
		k.setPhase(phaseFailed)
		return
	}
	k.setPhase(phaseAuthed)
	k.log.Info("authenticated", "label", label)

	// The relay logged the grant label, which is null for the machine
	// token. The user agent stays out of the log.
	k.srv.opts.AccessLog.Record(accesslog.Event{
		At:        k.srv.opts.Now(),
		Kind:      accesslog.Connected,
		Transport: accesslog.Transport(k.conn.RemoteAddr()),
	})

	k.reply(&server.AuthSuccess{
		Type:          "auth:success",
		ServerVersion: ServerVersion,
		Capabilities:  &server.Capabilities{ReadOnly: false, Files: "write", Scope: "all"},
		Features:      features,
	})
	k.reply(&info)

	// A closed tab must not keep a speech service slot.
	k.conn.OnClose(k.closeDictation)

	if k.node == nil {
		k.workers.Add(1)
		go k.keepAlive()
		return
	}
	id := k.nodeID()
	if err := k.node.OpenSealed(k.conn.Context(), id, frameSink{k}); err != nil {
		k.log.Error("node open failed", "error", err)
		// Queued, so the close does not overtake the two replies.
		k.fail(websocket.StatusInternalError, reasonInternal)
		return
	}
	k.conn.OnClose(func() { k.node.CloseSealed(id) })
	if remote, ok := k.node.(interface {
		Done(node.ConnID) <-chan struct{}
	}); ok {
		k.workers.Add(1)
		go k.watchMachine(remote.Done(id))
	}

	k.workers.Add(1)
	go k.keepAlive()
}

// watchMachine closes the socket when the link to its machine ends. It is
// a worker, so it must also return when writing stops. finish waits for
// the workers before it removes the connection, and only the removal
// cancels the connection context and closes the machine link. Waiting on
// those two alone kept every closed browser socket of a remote machine
// in the registry for good.
func (k *socket) watchMachine(done <-chan struct{}) {
	defer k.workers.Done()
	select {
	case <-done:
		k.queueClose(websocket.StatusTryAgainLater, reasonMachineEnd)
	case <-k.done:
	case <-k.conn.Context().Done():
	}
}

func (k *socket) nodeID() node.ConnID {
	return node.ConnID(k.conn.Seq())
}

// enqueue closes an overloaded connection so the browser sees pending
// requests fail instead of silently losing mutations.
func (k *socket) enqueue(work func(ctx context.Context)) {
	accepted := k.conn.Enqueue(func(ctx context.Context) error {
		work(ctx)
		return nil
	})
	if !accepted && !k.conn.Closing() {
		k.conn.SetClosing()
		k.setPhase(phaseFailed)
		k.closeAsync(websocket.StatusTryAgainLater, "Too many pending requests")
	}
}

// openHub opens one H data frame. Any failure is final for the session,
// so the socket closes.
func (k *socket) openHub(data []byte) ([]byte, bool) {
	plaintext, err := k.hub.Load().Open(data)
	if err != nil {
		k.log.Info("hub frame failed", "size", len(data), "error", err)
		k.fail(websocket.StatusProtocolError, reasonProtocol)
		return nil, false
	}
	return plaintext, true
}

// readHub opens and decodes one H message after the handshake and queues
// it. A message that does not decode gets INVALID_MESSAGE at once, as
// before.
func (k *socket) readHub(data []byte) {
	plaintext, ok := k.openHub(data)
	if !ok {
		return
	}
	msg, err := client.Decode(plaintext)
	if err != nil {
		// A hub request that names its ID gets its answer, so the browser
		// does not wait for a timeout. The decode error names fields,
		// never values.
		if id, ok := hubRequestID(plaintext); ok {
			k.reply(hubFailure(id, server.HubCodeInvalidRequest, err.Error()))
			return
		}
		// An unknown type fails here too, as it failed the relay's schema.
		// That covers dropped types such as auth. Node types such as
		// device:list decode and get WRONG_CHANNEL in dispatch.
		k.reply(errorMessage(CodeInvalidMessage, err.Error()))
		return
	}
	k.enqueue(func(ctx context.Context) { k.dispatch(ctx, msg) })
}

// dispatch answers one H message. H carries ping, dictation and hub
// requests only. Any other message is refused here and never reaches a
// node.
func (k *socket) dispatch(ctx context.Context, msg client.Message) {
	switch m := msg.(type) {
	case *client.Ping:
		k.answer(ctx, &server.Pong{Type: "pong", Timestamp: m.Timestamp})
	case *client.DictationStart, *client.DictationAudio, *client.DictationStop, *client.DictationCancel:
		k.dictation(ctx, msg)
	case *client.HubRequest:
		k.hubRequest(ctx, m)
	default:
		if k.node == nil {
			k.answer(ctx, errorMessage(CodeMachineRequired, textMachineRequired))
			return
		}
		k.answer(ctx, errorMessage(CodeWrongChannel, textWrongChannel))
	}
}

// hubRequest answers one hub:request through its operation. A quick
// operation runs here, in the connection queue, so it keeps its order with
// the other H messages. A slow one moves on to the slow lane. A full lane
// answers BUSY at once.
func (k *socket) hubRequest(ctx context.Context, req *client.HubRequest) {
	op, ok := k.srv.opts.Ops[req.Op]
	if !ok || op.Run == nil {
		k.answer(ctx, hubFailure(req.RequestID, server.HubCodeUnsupported, textUnsupported))
		return
	}
	if !op.Slow {
		k.runOp(ctx, op, req)
		return
	}
	if !k.slowLane(func(ctx context.Context) { k.runOp(ctx, op, req) }) {
		k.answer(ctx, hubFailure(req.RequestID, server.HubCodeBusy, textBusy))
	}
}

// runOp runs one operation and sends its hub:result. A result too large
// for one frame answers TOO_LARGE instead. A result that does not encode
// is a hub bug: it is logged and answers INTERNAL.
func (k *socket) runOp(ctx context.Context, op Op, req *client.HubRequest) {
	outcome, err := op.Run(ctx, req)
	var res *server.HubResult
	switch {
	case err != nil:
		res = k.opFailure(req, err)
	case outcome == nil:
		k.log.Error("hub request without a result", "op", req.Op)
		res = hubFailure(req.RequestID, server.HubCodeInternal, textInternal)
	default:
		res = &server.HubResult{Type: "hub:result", RequestID: req.RequestID, OK: true, Result: outcome}
	}
	err = k.send(ctx, res)
	if err == nil || errors.Is(err, ErrClosed) || ctx.Err() != nil {
		return
	}
	code, text := server.HubCodeInternal, textInternal
	if errors.Is(err, errTooLarge) {
		code, text = server.HubCodeTooLarge, textTooLarge
	} else {
		k.log.Error("hub result not sent", "op", req.Op, "error", err)
	}
	k.answer(ctx, hubFailure(req.RequestID, code, text))
}

// opFailure turns an operation error into a hub:result. A HubError keeps
// its code and message. Anything else stays in the log.
func (k *socket) opFailure(req *client.HubRequest, err error) *server.HubResult {
	var he *server.HubError
	if errors.As(err, &he) {
		return hubFailure(req.RequestID, he.Code, he.Message)
	}
	k.log.Error("hub request failed", "op", req.Op, "error", err)
	return hubFailure(req.RequestID, server.HubCodeInternal, textInternal)
}

// slowLane queues task for the socket's slow lane and reports whether it
// was taken. The lane runs one task at a time, in order, beside the
// connection queue. Its context ends when the socket stops writing.
func (k *socket) slowLane(task func(context.Context)) bool {
	k.slowMu.Lock()
	defer k.slowMu.Unlock()
	if k.slowClosed {
		return false
	}
	select {
	case <-k.done:
		return false
	default:
	}
	if k.slowJobs == nil {
		k.slowJobs = make(chan func(context.Context), SlowLaneSize)
		k.slowWG.Add(1)
		go k.runSlowLane(k.slowJobs)
	}
	select {
	case k.slowJobs <- task:
		return true
	default:
		return false
	}
}

// runSlowLane is the slow lane worker. Tasks still queued when the socket
// stops are dropped. Nobody is left to answer.
func (k *socket) runSlowLane(jobs <-chan func(context.Context)) {
	defer k.slowWG.Done()
	for {
		select {
		case <-k.done:
			return
		case task := <-jobs:
			task(k.slowCtx)
		}
	}
}

// closeSlowLane refuses new slow tasks and waits for the worker. finish
// calls it after the slow context is cancelled.
func (k *socket) closeSlowLane() {
	k.slowMu.Lock()
	k.slowClosed = true
	k.slowMu.Unlock()
	k.slowWG.Wait()
}

// hubRequestID returns the request ID of a plaintext that names
// hub:request, when the ID itself is usable. It reads only those two
// fields, so it works on a message that did not decode.
func hubRequestID(plaintext []byte) (string, bool) {
	var head struct {
		Type      *string `json:"type"`
		RequestID *string `json:"requestId"`
	}
	if json.Unmarshal(plaintext, &head) != nil || head.Type == nil || head.RequestID == nil {
		return "", false
	}
	id := *head.RequestID
	if *head.Type != "hub:request" || protocol.LengthBetween("requestId", id, 1, protocol.HubRequestIDMax) != nil {
		return "", false
	}
	return id, true
}

func hubFailure(requestID, code, text string) *server.HubResult {
	return &server.HubResult{
		Type:      "hub:result",
		RequestID: requestID,
		Error:     server.NewHubError(code, text),
	}
}

// forward hands one N frame to the sealed endpoint, in arrival order. An
// error means the channel is broken, so the socket closes.
func (k *socket) forward(ctx context.Context, frame []byte) {
	err := k.node.HandleSealed(ctx, k.nodeID(), frame)
	if err == nil {
		return
	}
	if ctx.Err() != nil || k.conn.Closing() {
		// The connection is gone. Nobody is left to tell.
		k.log.Debug("node frame ended with the connection", "size", len(frame), "error", err)
		return
	}
	k.log.Info("node channel failed, closing", "size", len(frame), "error", err)
	k.fail(websocket.StatusTryAgainLater, reasonMachineEnd)
}

// dictation hands a dictation message to the connection's session. What
// the speech service says later goes out through dictationSend. Audio and
// stop for a dictation that does not run get NOT_FOUND here, in order with
// the other replies. Cancel never gets an answer.
func (k *socket) dictation(ctx context.Context, msg client.Message) {
	sess := k.dictationSession()
	if sess == nil {
		// The connection is gone. Nobody is left to tell.
		return
	}
	switch m := msg.(type) {
	case *client.DictationStart:
		sess.Start(ctx, m.ID, k.dictationSend)
	case *client.DictationAudio:
		// The schema allowed only the base64 alphabet, so this decodes
		// as Node did and does not fail.
		pcm, err := dictation.DecodePCM(m.PCM)
		if err != nil {
			k.answer(ctx, errorMessage(CodeInvalidMessage, err.Error()))
			return
		}
		k.answerIf(ctx, sess.Audio(m.ID, pcm))
	case *client.DictationStop:
		k.answerIf(ctx, sess.Stop(m.ID))
	case *client.DictationCancel:
		sess.Cancel(m.ID, false)
	}
}

// dictationSession returns the connection's dictation session and makes
// it on first use. It returns nil once the connection is removed.
func (k *socket) dictationSession() *dictation.Session {
	k.dictMu.Lock()
	defer k.dictMu.Unlock()
	if k.dictClosed {
		return nil
	}
	if k.dict == nil {
		k.dict = k.srv.opts.Dictation.NewSession()
	}
	return k.dict
}

// closeDictation ends the running dictation quietly and keeps the slot
// closed. It is a close hook.
func (k *socket) closeDictation() {
	k.dictMu.Lock()
	sess := k.dict
	k.dict = nil
	k.dictClosed = true
	k.dictMu.Unlock()
	if sess != nil {
		sess.Close()
	}
}

// dictationSend is how a dictation talks to the browser: on H, behind
// every reply queued before. The session holds its lock while it sends,
// so the wait for room in the queue ends when the connection is removed,
// before the close hooks run.
func (k *socket) dictationSend(msg server.Message) error {
	return k.send(k.conn.Context(), msg)
}

// answer sends a reply from queued work. It waits for room in the queue
// like a node frame would.
func (k *socket) answer(ctx context.Context, msg server.Message) {
	if err := k.send(ctx, msg); err != nil && !errors.Is(err, ErrClosed) && ctx.Err() == nil {
		k.log.Error("reply failed", "type", msg.WireType(), "error", err)
	}
}

// answerIf sends msg unless it is nil.
func (k *socket) answerIf(ctx context.Context, msg server.Message) {
	if msg != nil {
		k.answer(ctx, msg)
	}
}

func errorMessage(code, text string) *server.Error {
	return &server.Error{Type: "error", Code: code, Message: text}
}

// frameSink is the sealed endpoint's view of a socket: one bounded queue,
// shared with the hub's own H messages, so order holds across both.
type frameSink struct{ k *socket }

// errNotNodeFrame refuses a frame from a node that is not on channel N. A
// node must never speak for the hub.
var errNotNodeFrame = errors.New("ws: node sent a frame outside channel N")

// SendFrame queues one N frame as it is. Only the header is read.
func (s frameSink) SendFrame(ctx context.Context, frame []byte) error {
	h, _, err := seal.ParseFrame(frame)
	if err != nil {
		return err
	}
	if h.Channel != seal.ChannelNode {
		return errNotNodeFrame
	}
	return s.k.sendFrame(ctx, frame)
}

// Close drops the socket behind the frames already queued, so a last
// message such as pair:done still goes out. It does not block.
func (s frameSink) Close() {
	k := s.k
	k.setPhase(phaseFailed)
	go k.queueClose(websocket.StatusTryAgainLater, reasonMachineEnd)
}
