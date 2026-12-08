package machine

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"log/slog"
	"math/rand/v2"
	"net/http"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"

	"tmuxde/internal/node"
	"tmuxde/internal/protocol"
	"tmuxde/internal/seal"
	"tmuxde/internal/trust"
	"tmuxde/internal/update"
)

// maxBackoff is the longest wait between reconnects. A hub that refuses
// the credential or the hub key gets it at once.
const maxBackoff = 30 * time.Second

// Agent connects a local node to one hub. Each data stream is independent.
type Agent struct {
	OnReady func()
	Updater update.Target
	URL     string
	// Token is the agent token. It travels only inside the sealed control
	// link, after the hub proved HubKey.
	Token string
	// HubKey is the hub key pinned by the agent credential.
	HubKey *seal.PublicKey
	CAFile string
	Info   Info
	// Node is the sealed endpoint in front of the local node. Node streams
	// carry channel N frames straight into it. File streams read sealed
	// chunks from it by file ID when it is also node.SealedFiles.
	Node node.Sealed
	// NodeKey is the public node key of Node. The agent hello carries it.
	// The hub pins it on the first connect and lists it for browsers.
	NodeKey *seal.PublicKey
	// Devices receives the devices paired with the server. Node trusts
	// these and no others. The hub sends a new list after every change,
	// and the list empties when the link ends. Nil drops the lists.
	Devices *trust.DeviceSet
	Logger  *slog.Logger
	seq     atomic.Uint64

	// staging is set while an update archive is received and staged. One
	// stage runs at a time, see serveUpdate.
	staging atomic.Bool
	// stageDir receives update archives. Empty means the update directory
	// of an *update.Host updater. Tests set it.
	stageDir string
	// digest returns the SHA-256 an update archive must have, in lower case
	// hex. Nil means the line for the asset in the signed checksums. Tests
	// set it, since no signed release asset is small enough for a test.
	digest func(update.Package) (string, error)
}

func (a *Agent) Run(ctx context.Context) error {
	client, err := a.httpClient()
	if err != nil {
		return err
	}
	if a.OnReady != nil {
		a.OnReady()
	}
	defer client.CloseIdleConnections()
	delay := time.Second
	for ctx.Err() == nil {
		started := time.Now()
		err := a.connect(ctx, client)
		if ctx.Err() != nil {
			return nil
		}
		if time.Since(started) > time.Minute {
			delay = time.Second
		}
		var refused *refusedError
		if errors.As(err, &refused) {
			// Retrying soon changes nothing until someone acts.
			delay = maxBackoff
			if a.Logger != nil {
				a.Logger.Error("hub refused agent", "cause", refused.cause, "error", refused.err)
			}
		} else if a.Logger != nil {
			a.Logger.Warn("agent disconnected", "error", err)
		}
		timer := time.NewTimer(delay + time.Duration(rand.Int64N(int64(delay/2))))
		select {
		case <-ctx.Done():
			timer.Stop()
			return nil
		case <-timer.C:
		}
		delay = min(delay*2, maxBackoff)
	}
	return nil
}

func (a *Agent) httpClient() (*http.Client, error) {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	transport.TLSClientConfig = &tls.Config{MinVersion: tls.VersionTLS12}
	if a.CAFile != "" {
		roots, err := x509.SystemCertPool()
		if err != nil {
			roots = x509.NewCertPool()
		}
		b, err := os.ReadFile(a.CAFile)
		if err != nil {
			return nil, err
		}
		if !roots.AppendCertsFromPEM(b) {
			return nil, errors.New("CA file contains no certificates")
		}
		transport.TLSClientConfig.RootCAs = roots
	}
	return &http.Client{
		Transport: transport,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}, nil
}

// dial opens a socket to the hub. Upgrades carry no credential. A stream
// upgrade carries its ticket only.
func (a *Agent) dial(ctx context.Context, httpClient *http.Client, path, ticket string) (*websocket.Conn, error) {
	headers := http.Header{}
	if ticket != "" {
		headers.Set(ticketHeader, ticket)
	}
	dialCtx, cancel := context.WithTimeout(ctx, operationTimeout)
	defer cancel()
	c, resp, err := websocket.Dial(dialCtx, strings.TrimRight(a.URL, "/")+path, &websocket.DialOptions{HTTPClient: httpClient, HTTPHeader: headers})
	if err != nil {
		if resp != nil && resp.Body != nil {
			resp.Body.Close()
		}
		if resp != nil {
			return nil, &upgradeError{status: resp.StatusCode}
		}
		return nil, errors.New("agent connection failed")
	}
	c.SetReadLimit(maxFrame)
	return c, nil
}

// upgradeError is an HTTP answer instead of a WebSocket upgrade.
type upgradeError struct{ status int }

func (e *upgradeError) Error() string {
	return fmt.Sprintf("agent connection failed: HTTP %d", e.status)
}

// controlUpgradeError names the cause of a control upgrade the hub did not
// take. This hub answers 503 over its handshake cap. A hub before wire
// version 2 answers 401 to an upgrade without a bearer token.
func controlUpgradeError(err error) error {
	var up *upgradeError
	if !errors.As(err, &up) {
		return err
	}
	switch up.status {
	case http.StatusUnauthorized:
		return &refusedError{"hub refused the upgrade. A hub older than this agent wants a bearer token: upgrade server and agent together", err}
	case http.StatusServiceUnavailable:
		return fmt.Errorf("hub has too many agent handshakes waiting: %w", err)
	}
	return err
}

// refusedError is a hub answer that a quick retry does not change, such
// as a wrong hub key or a rejected token. cause says what to do.
type refusedError struct {
	cause string
	err   error
}

func (e *refusedError) Error() string { return e.cause + ": " + e.err.Error() }

func (e *refusedError) Unwrap() error { return e.err }

// handshakeError names the cause of a failed control handshake. Alerts
// are unauthenticated hints, so they only steer the log and the backoff.
func handshakeError(err error) error {
	var alert *seal.PeerAlert
	if errors.As(err, &alert) {
		switch alert.Alert {
		case seal.AlertNodeKey:
			return &refusedError{"hub key does not match the agent credential. Reissue it with tmuxde machine rotate on the server", err}
		case seal.AlertVersion:
			return &refusedError{"hub speaks another wire version. Upgrade server and agent together", err}
		case seal.AlertBusy:
			return fmt.Errorf("hub is busy: %w", err)
		}
		return fmt.Errorf("hub refused the handshake: %w", err)
	}
	if errors.Is(err, seal.ErrConfirm) {
		return &refusedError{"hub failed to prove the pinned hub key", err}
	}
	var closed websocket.CloseError
	if errors.As(err, &closed) {
		switch {
		case closed.Reason == reasonCredential:
			return &refusedError{"hub rejected the agent token. Reissue the credential with tmuxde machine rotate on the server", err}
		case strings.HasPrefix(closed.Reason, "Agent protocol"):
			return &refusedError{"hub speaks another agent protocol. Upgrade server and agent together", err}
		case closed.Reason == reasonKeyInUse:
			return &refusedError{"hub refused the node key, the server or another machine has the same key. Give each agent its own TMUXDE_CONFIG_DIR", err}
		case strings.HasPrefix(closed.Reason, reasonKeyChanged):
			return &refusedError{"hub pinned another node key for this machine. If the key changed on purpose, run tmuxde machine forget-key on the server", err}
		case closed.Reason != "":
			return fmt.Errorf("hub closed the link: %w", err)
		}
	}
	return err
}

// handshake runs the control handshake as initiator. The agent checks the
// pinned hub key before it sends its token.
func (a *Agent) handshake(ctx context.Context, c *websocket.Conn) (*seal.Session, hello, error) {
	if a.HubKey == nil {
		return nil, hello{}, &refusedError{"agent credential has no hub key", errors.New("missing hub key")}
	}
	if a.NodeKey == nil {
		return nil, hello{}, &refusedError{"agent has no node key", errors.New("missing node key")}
	}
	ctx, cancel := context.WithTimeout(ctx, handshakeTimeout)
	defer cancel()
	ini, err := seal.NewControlInitiator(a.HubKey)
	if err != nil {
		return nil, hello{}, err
	}
	defer ini.Close()
	if err := c.Write(ctx, websocket.MessageBinary, ini.Hello()); err != nil {
		return nil, hello{}, err
	}
	frame, err := readBinary(ctx, c)
	if err != nil {
		return nil, hello{}, handshakeError(err)
	}
	confirm, sess, err := ini.ReadReply(frame)
	if err != nil {
		return nil, hello{}, handshakeError(err)
	}
	var welcome hello
	err = c.Write(ctx, websocket.MessageBinary, confirm)
	if err == nil {
		err = writeSealed(ctx, c, sess, agentHello{Token: a.Token, NodeKey: encodeKey(a.NodeKey), hello: hello{Protocol: ProtocolVersion, Info: a.Info}})
	}
	if err == nil {
		err = readSealed(ctx, c, sess, &welcome)
	}
	if err == nil && welcome.Protocol != ProtocolVersion {
		err = &refusedError{"hub speaks another agent protocol. Upgrade server and agent together", fmt.Errorf("welcome protocol %d", welcome.Protocol)}
	}
	if err != nil {
		sess.Close()
		return nil, hello{}, handshakeError(err)
	}
	return sess, welcome, nil
}

func (a *Agent) connect(ctx context.Context, httpClient *http.Client) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	c, err := a.dial(ctx, httpClient, AgentPath, "")
	if err != nil {
		return controlUpgradeError(err)
	}
	defer c.CloseNow()
	c.SetReadLimit(controlLimit)
	sess, welcome, err := a.handshake(ctx, c)
	if err != nil {
		return err
	}
	defer sess.Close()
	if a.Logger != nil {
		a.Logger.Info("agent connected", "machine", welcome.Info.ID)
	}
	// Device lists are larger than any handshake frame.
	c.SetReadLimit(maxFrame)
	go agentHeartbeat(ctx, c, cancel)
	var wg sync.WaitGroup
	defer func() {
		cancel()
		wg.Wait()
		// No stream is left, so no browser loses a device it uses.
		a.clearDevices()
	}()
	slots := make(chan struct{}, maxStreams)
	for {
		var msg controlMessage
		if err := readSealed(ctx, c, sess, &msg); err != nil {
			return err
		}
		if msg.Kind == kindDevices {
			if err := a.takeDevices(msg); err != nil {
				return err
			}
			continue
		}
		req := invitation{Ticket: msg.Ticket, Kind: msg.Kind}
		if msg.Devices != nil || !validTicket(req.Ticket) {
			return errors.New("invalid stream invitation")
		}
		switch req.Kind {
		case "node", "file":
		case "update":
			if a.Updater == nil {
				return errors.New("update stream is unavailable")
			}
		default:
			return errors.New("invalid stream invitation")
		}
		select {
		case slots <- struct{}{}:
		default:
			// A recently closed stream may still be cleaning up. Let this
			// invitation expire without disconnecting other browsers.
			continue
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() { <-slots }()
			a.serveStream(ctx, httpClient, req, sess)
		}()
	}
}

func (a *Agent) serveStream(ctx context.Context, httpClient *http.Client, req invitation, control *seal.Session) {
	var sealed *seal.Session
	if req.Kind == "update" || req.Kind == "file" {
		// Update and file streams are sealed with keys from the control
		// link and the ticket. The hub derives the same keys.
		var err error
		if sealed, err = control.StreamSession(req.Ticket); err != nil {
			return
		}
		defer sealed.Close()
	}
	c, err := a.dial(ctx, httpClient, StreamPath, req.Ticket)
	if err != nil {
		return
	}
	defer c.CloseNow()
	stop := context.AfterFunc(ctx, func() { c.CloseNow() })
	defer stop()
	switch req.Kind {
	case "update":
		a.serveUpdate(ctx, c, sealed)
		return
	case "file":
		a.serveFile(ctx, c, sealed)
		return
	}
	id := node.ConnID(a.seq.Add(1))
	if err := a.Node.OpenSealed(ctx, id, agentFrames{c}); err != nil {
		return
	}
	defer a.Node.CloseSealed(id)
	for {
		typ, b, err := c.Read(ctx)
		if err != nil || typ != websocket.MessageBinary {
			return
		}
		// An error is fatal. The endpoint has closed the stream by then.
		if err := a.Node.HandleSealed(ctx, id, b); err != nil {
			return
		}
	}
}

// agentFrames sends sealed frames of one node stream to the hub.
type agentFrames struct{ c *websocket.Conn }

func (s agentFrames) SendFrame(ctx context.Context, frame []byte) error {
	ctx, cancel := context.WithTimeout(ctx, operationTimeout)
	defer cancel()
	return s.c.Write(ctx, websocket.MessageBinary, frame)
}

// Close ends the stream with a close handshake, so frames written before
// it still arrive. It does not wait, since the endpoint may call it from
// the goroutine that reads the stream.
func (s agentFrames) Close() {
	go func() { _ = s.c.Close(websocket.StatusNormalClosure, "") }()
}

// serveFile answers one file stream. s seals it both ways. The first
// request names a file ID. Each later one asks for whole sealed chunks,
// and the reply is one frame: a status byte, then the bytes. The agent
// reads them from its sealed endpoint, which checked the path at
// file:open.
func (a *Agent) serveFile(ctx context.Context, c *websocket.Conn, s *seal.Session) {
	files, ok := a.Node.(node.SealedFiles)
	var req fileRequest
	if err := readSealed(ctx, c, s, &req); err != nil {
		return
	}
	var f node.SealedFile
	err := errors.New("file reads unavailable")
	if ok && protocol.FileIDPattern.MatchString(req.FileID) {
		f, err = files.OpenSealedFile(ctx, req.FileID)
	}
	if err != nil {
		code := fileNotFound
		if errors.Is(err, node.ErrFileChanged) {
			code = fileChanged
		}
		_ = writeSealed(ctx, c, s, fileReply{Error: code})
		return
	}
	defer f.Close()
	size := f.Size()
	if err := writeSealed(ctx, c, s, fileReply{Size: size}); err != nil {
		return
	}
	buf := make([]byte, 1+maxFileRead)
	for {
		var read fileRequest
		if err := readSealed(ctx, c, s, &read); err != nil {
			return
		}
		if read.FileID != "" || read.Offset < 0 || read.Length < 1 || read.Length > maxFileRead || read.Offset > size-int64(read.Length) {
			return
		}
		out := buf[:1+read.Length]
		n, err := f.ReadAt(out[1:], read.Offset)
		out[0] = fileOK
		if n != read.Length {
			out = out[:1]
			switch {
			case errors.Is(err, node.ErrFileChanged):
				out[0] = fileReadChanged
			case errors.Is(err, node.ErrNotFound):
				out[0] = fileReadNotFound
			default:
				out[0] = fileReadFailed
			}
		}
		status := out[0]
		send, cancel := context.WithTimeout(ctx, operationTimeout)
		err = s.SealTo(out, func(frame []byte) error {
			return c.Write(send, websocket.MessageBinary, frame)
		})
		cancel()
		if err != nil || status != fileOK {
			return
		}
	}
}

// agentHeartbeat detects a silent hub or broken route without waiting for TCP.
func agentHeartbeat(ctx context.Context, c *websocket.Conn, cancel context.CancelFunc) {
	ticker := time.NewTicker(20 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			probe, stop := context.WithTimeout(ctx, 10*time.Second)
			err := c.Ping(probe)
			stop()
			if err != nil {
				cancel()
				return
			}
		}
	}
}
