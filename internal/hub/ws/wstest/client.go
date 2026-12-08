// Package wstest is a Go stand in for the browser on /_relay, for tests.
// It speaks sealed frames: the hub handshake on channel H and device mode
// on channel N. Production code never imports it.
//
//	c, _ := wstest.Dial(ctx, url, nil)
//	_ = c.Login(ctx, token)              // H handshake, *seal.PeerAlert on an alert
//	_ = c.OpenNode(ctx, device, nodeKey) // N hello, the reply is read by Read
//	ch, msg, _ := c.Read(ctx)            // next H or N plaintext
//	_ = c.Send(ctx, seal.ChannelNode, []byte(`{"type":"session:list"}`))
//
// Read must run in one goroutine at a time. Send and WriteFrame may run in
// any number of goroutines. Each channel keeps its seal order on the wire.
package wstest

import (
	"context"
	"errors"
	"fmt"
	"sync"

	"github.com/coder/websocket"

	"tmuxde/internal/seal"
)

// Client is one browser socket.
type Client struct {
	// Conn is the WebSocket. Tests may read or write it directly to send
	// broken input.
	Conn *websocket.Conn

	// wmu orders seal and write, so sequence order is wire order.
	wmu  sync.Mutex
	hub  *seal.Session
	node *seal.Session
	// device is the pending device handshake. Only Read touches it after
	// OpenNode.
	device    *seal.Initiator
	nodeReady chan struct{}
}

// Dial opens a socket on url and returns a client that has sent nothing.
func Dial(ctx context.Context, url string, opts *websocket.DialOptions) (*Client, error) {
	conn, _, err := websocket.Dial(ctx, url, opts)
	if err != nil {
		return nil, err
	}
	return New(conn), nil
}

// New wraps an open socket.
func New(conn *websocket.Conn) *Client {
	return &Client{Conn: conn, nodeReady: make(chan struct{})}
}

// Login runs the hub handshake with AUTH_TOKEN. It reads the reply and the
// hub confirm itself, so call it before any Read. An alert from the hub
// comes back as *seal.PeerAlert.
func (c *Client) Login(ctx context.Context, token string) error {
	psk, err := seal.HubPSK(token)
	if err != nil {
		return err
	}
	defer clear(psk)
	in, err := seal.NewHubInitiator(psk)
	if err != nil {
		return err
	}
	defer in.Close()
	if err := c.WriteFrame(ctx, in.Hello()); err != nil {
		return err
	}
	reply, err := c.ReadFrame(ctx)
	if err != nil {
		return err
	}
	confirm, _, err := in.ReadReply(reply)
	if err != nil {
		return err
	}
	if err := c.WriteFrame(ctx, confirm); err != nil {
		return err
	}
	frame, err := c.ReadFrame(ctx)
	if err != nil {
		return err
	}
	sess, err := in.ReadConfirm(frame)
	if err != nil {
		return err
	}
	c.wmu.Lock()
	c.hub = sess
	c.wmu.Unlock()
	return nil
}

// OpenNode sends the device mode hello on N. Read handles the reply and
// sends the confirm. NodeReady closes once the channel is ready.
func (c *Client) OpenNode(ctx context.Context, device *seal.PrivateKey, node *seal.PublicKey) error {
	in, err := seal.NewDeviceInitiator(device, node)
	if err != nil {
		return err
	}
	c.wmu.Lock()
	c.device = in
	c.wmu.Unlock()
	return c.WriteFrame(ctx, in.Hello())
}

// NodeReady is closed once the device handshake is done.
func (c *Client) NodeReady() <-chan struct{} { return c.nodeReady }

// Read returns the next message plaintext and its channel. It answers the
// N reply on the way. An alert comes back as *seal.PeerAlert. Any other
// error is final.
func (c *Client) Read(ctx context.Context) (seal.Channel, []byte, error) {
	for {
		frame, err := c.ReadFrame(ctx)
		if err != nil {
			return 0, nil, err
		}
		h, payload, err := seal.ParseFrame(frame)
		if err != nil {
			return 0, nil, err
		}
		if h.Kind == seal.KindAlert {
			return h.Channel, nil, &seal.PeerAlert{Channel: h.Channel, Alert: seal.Alert(payload[0])}
		}
		switch h.Channel {
		case seal.ChannelHub:
			plaintext, err := c.OpenHub(frame)
			return h.Channel, plaintext, err
		case seal.ChannelNode:
			if h.Kind == seal.KindReply {
				if err := c.finishNode(ctx, frame); err != nil {
					return h.Channel, nil, err
				}
				continue
			}
			c.wmu.Lock()
			sess := c.node
			c.wmu.Unlock()
			if sess == nil {
				return 0, nil, fmt.Errorf("wstest: %s frame on N before the node keys", h.Kind)
			}
			plaintext, err := sess.Open(frame)
			return h.Channel, plaintext, err
		default:
			return h.Channel, nil, fmt.Errorf("wstest: frame on channel %s", h.Channel)
		}
	}
}

// finishNode checks the device reply and sends the confirm.
func (c *Client) finishNode(ctx context.Context, reply []byte) error {
	c.wmu.Lock()
	in := c.device
	c.device = nil
	c.wmu.Unlock()
	if in == nil {
		return errors.New("wstest: N reply without a hello")
	}
	defer in.Close()
	confirm, sess, err := in.ReadReply(reply)
	if err != nil {
		return err
	}
	c.wmu.Lock()
	defer c.wmu.Unlock()
	if err := c.Conn.Write(ctx, websocket.MessageBinary, confirm); err != nil {
		sess.Close()
		return err
	}
	c.node = sess
	close(c.nodeReady)
	return nil
}

// Send seals plaintext on ch and writes it.
func (c *Client) Send(ctx context.Context, ch seal.Channel, plaintext []byte) error {
	c.wmu.Lock()
	defer c.wmu.Unlock()
	sess := c.hub
	if ch == seal.ChannelNode {
		sess = c.node
	}
	if sess == nil {
		return fmt.Errorf("wstest: no keys on channel %s", ch)
	}
	frame, err := sess.Seal(plaintext)
	if err != nil {
		return err
	}
	return c.Conn.Write(ctx, websocket.MessageBinary, frame)
}

// WriteFrame writes a whole frame as it is.
func (c *Client) WriteFrame(ctx context.Context, frame []byte) error {
	c.wmu.Lock()
	defer c.wmu.Unlock()
	return c.Conn.Write(ctx, websocket.MessageBinary, frame)
}

// Close wipes the keys and drops the socket without a handshake.
func (c *Client) Close() {
	c.wmu.Lock()
	for _, s := range []*seal.Session{c.hub, c.node} {
		if s != nil {
			s.Close()
		}
	}
	if c.device != nil {
		c.device.Close()
		c.device = nil
	}
	c.wmu.Unlock()
	c.Conn.CloseNow()
}

// OpenHub opens one H data frame read with ReadFrame.
func (c *Client) OpenHub(frame []byte) ([]byte, error) {
	c.wmu.Lock()
	sess := c.hub
	c.wmu.Unlock()
	if sess == nil {
		return nil, errors.New("wstest: frame on H before the hub keys")
	}
	return sess.Open(frame)
}

// ReadFrame reads one whole frame without opening it. A text frame is an
// error.
func (c *Client) ReadFrame(ctx context.Context) ([]byte, error) {
	typ, data, err := c.Conn.Read(ctx)
	if err != nil {
		return nil, err
	}
	if typ != websocket.MessageBinary {
		return nil, fmt.Errorf("wstest: text frame of %d bytes", len(data))
	}
	return data, nil
}
